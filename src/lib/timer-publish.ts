// Publishing a program from the Platform Timer: copies the timer's workouts into the Hub's own
// workout rows and puts them in the program, so Training View, set logging, maxes and the
// Accountability Board all read them. The pure rules live in timer-workout.ts.
//
// Safety rules:
//  - Publishing again UPDATES the rows already there. Kids' logged sets hang off the exercise
//    rows, so nothing is deleted and re-added.
//  - Only program_workouts rows for timer workouts are touched. Programs and workouts built
//    before the timer (or anywhere else) are left alone.
//  - A program name that matches a Hub program (same spelling, capitals ignored) uses it. A new
//    name makes a new program. Nothing is guessed.
import { supabase } from "@/integrations/supabase/client";
import { getScopedOrgId } from "@/lib/scoped-insert";
import {
  desiredFromTimer,
  fingerprint,
  matchLibrary,
  normName,
  placeInProgram,
  planWorkoutSync,
  type ExistingBlock,
  type ExistingExercise,
  type TimerWorkout,
} from "@/lib/timer-workout";

export type TimerRowDb = {
  id: string;
  name: string;
  program: string;
  data: TimerWorkout;
  hub_workout_id: string | null;
  published_at: string | null;
  published_hash: string | null;
};

export type PublishReport = {
  program: string;
  programCreated: boolean;
  /** Workouts copied (new + updated). */
  published: number;
  created: number;
  updated: number;
  /** Workouts placed in the program by their C1.W2.D1 name. */
  placed: number;
  /** Workout names that don't say cycle, week and day, so they are not in the program's list. */
  unplaced: string[];
  /** Exercises with no exact match in the exercise library (still published by name). */
  missingLifts: string[];
};

// A small helper so a big program doesn't take a round trip per row, one after another.
async function inGroups<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
  }
}

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return (res.data ?? ([] as unknown)) as T;
}

export async function loadTimerRows(orgId: string): Promise<TimerRowDb[]> {
  const res = await supabase
    .from("timer_workouts" as never)
    .select("id, name, program, data, hub_workout_id, published_at, published_hash")
    .eq("organization_id", orgId)
    .order("updated_at");
  return must<TimerRowDb[]>(res as never, "Couldn't load the timer workouts");
}

export type PublishOptions = {
  /** Skip workouts that were already published and haven't changed since (automatic publishing). */
  onlyChanged?: boolean;
  /** A program with no timer workouts left is not an error; its day list is tidied and that's it. */
  allowEmpty?: boolean;
};

export async function publishProgram(
  programName: string,
  library: { id: string; name: string }[],
  opts: PublishOptions = {},
): Promise<PublishReport> {
  const program = programName.trim();
  if (!program) {
    throw new Error("Give the workouts a program name in the timer first.");
  }
  const orgId = await getScopedOrgId();
  const all = await loadTimerRows(orgId);
  const rows = all
    .filter((r) => r.program === programName)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!rows.length) {
    if (opts.allowEmpty) {
      return {
        program,
        programCreated: false,
        published: 0,
        created: 0,
        updated: 0,
        placed: 0,
        unplaced: [],
        missingLifts: [],
      };
    }
    throw new Error(`No timer workouts are in the program "${program}".`);
  }

  // Exercise library match, by exact name only.
  const desiredById = new Map(rows.map((r) => [r.id, desiredFromTimer(r.data)]));
  const allExercises = [...desiredById.values()].flatMap((d) => d.exercises);
  const { ids: libIds } = matchLibrary(
    allExercises.map((e) => e.name),
    library,
  );
  // Only a lift prescribed as a % needs a max, so only those are worth warning about.
  const { missing } = matchLibrary(
    allExercises.filter((e) => e.sets.some((s) => s.percent != null)).map((e) => e.name),
    library,
  );

  // Which linked Hub workouts still exist.
  const linked = rows.map((r) => r.hub_workout_id).filter(Boolean) as string[];
  const alive = new Set<string>();
  if (linked.length) {
    const res = await supabase.from("workouts").select("id").in("id", linked);
    for (const w of must<{ id: string }[]>(res as never, "Couldn't check the Hub workouts")) {
      alive.add(w.id);
    }
  }

  let created = 0;
  let updated = 0;
  const hubIdFor = new Map<string, string>(); // timer id -> Hub workout id

  let processed = 0;
  for (const r of rows) {
    const desired = desiredById.get(r.id)!;
    let hubId = r.hub_workout_id && alive.has(r.hub_workout_id) ? r.hub_workout_id : null;
    if (opts.onlyChanged && hubId && r.published_hash === fingerprint(r.data)) {
      hubIdFor.set(r.id, hubId); // already published and unchanged: nothing to copy
      continue;
    }
    processed++;
    if (!hubId) {
      const res = await supabase
        .from("workouts")
        .insert({
          name: desired.name,
          organization_id: orgId,
          team_id: null,
          description: null,
          notes: null,
        } as never)
        .select("id")
        .single();
      hubId = must<{ id: string }>(res as never, `Couldn't create "${desired.name}"`).id;
      created++;
    } else {
      const res = await supabase.from("workouts").update({ name: desired.name }).eq("id", hubId);
      must(res as never, `Couldn't update "${desired.name}"`);
      updated++;
    }
    hubIdFor.set(r.id, hubId);

    // What is already there for this workout.
    const [bRes, eRes] = await Promise.all([
      supabase.from("workout_blocks").select("id, name, position").eq("workout_id", hubId),
      supabase
        .from("workout_exercises")
        .select("id, block_id, exercise_name, position")
        .eq("workout_id", hubId),
    ]);
    const blocks = must<ExistingBlock[]>(bRes as never, "Couldn't read the blocks");
    const exs = must<
      { id: string; block_id: string | null; exercise_name: string; position: number }[]
    >(eRes as never, "Couldn't read the exercises");
    const setsByEx = new Map<string, { id: string; position: number }[]>();
    if (exs.length) {
      const sRes = await supabase
        .from("workout_sets")
        .select("id, workout_exercise_id, position")
        .in(
          "workout_exercise_id",
          exs.map((e) => e.id),
        );
      for (const s of must<{ id: string; workout_exercise_id: string; position: number }[]>(
        sRes as never,
        "Couldn't read the sets",
      )) {
        const list = setsByEx.get(s.workout_exercise_id) ?? [];
        list.push({ id: s.id, position: s.position });
        setsByEx.set(s.workout_exercise_id, list);
      }
    }
    const blockName = new Map(blocks.map((b) => [b.id, b.name]));
    const existing: ExistingExercise[] = exs.map((e) => ({
      id: e.id,
      block_name: e.block_id ? (blockName.get(e.block_id) ?? "") : "",
      exercise_name: e.exercise_name,
      position: e.position,
      sets: setsByEx.get(e.id) ?? [],
    }));
    const plan = planWorkoutSync(desired, blocks, existing);

    // Exercises that went away first, then blocks that went away.
    if (plan.deleteExerciseIds.length) {
      must(
        (await supabase
          .from("workout_exercises")
          .delete()
          .in("id", plan.deleteExerciseIds)) as never,
        "Couldn't remove an old exercise",
      );
    }
    if (plan.deleteBlockIds.length) {
      must(
        (await supabase.from("workout_blocks").delete().in("id", plan.deleteBlockIds)) as never,
        "Couldn't remove an old block",
      );
    }

    // Blocks.
    const blockId = new Map<string, string>();
    for (const b of plan.blocks) {
      if (b.existingId) {
        must(
          (await supabase
            .from("workout_blocks")
            .update({ name: b.label, position: b.position })
            .eq("id", b.existingId)) as never,
          "Couldn't update a block",
        );
        blockId.set(normName(b.label), b.existingId);
      } else {
        const res = await supabase
          .from("workout_blocks")
          .insert({ workout_id: hubId, name: b.label, position: b.position } as never)
          .select("id")
          .single();
        blockId.set(
          normName(b.label),
          must<{ id: string }>(res as never, "Couldn't add a block").id,
        );
      }
    }

    // Exercises and their sets. Percent is per set; the timer is the source of truth, so any
    // load or percent typed in the Hub's own editor earlier is cleared.
    await inGroups(plan.exercises, 6, async (ex) => {
      const d = ex.desired;
      const payload = {
        workout_id: hubId!,
        block_id: blockId.get(normName(d.block)) ?? null,
        exercise_id: libIds.get(normName(d.name)) ?? null,
        exercise_name: d.name,
        position: ex.position,
        sets: d.sets.length,
        reps: d.sets[0]?.reps ?? null,
        load: null,
        percent: null,
        percent_of_exercise_id: null,
        notes: d.notes,
        superset_group: d.superset,
      };
      let exId = ex.existingId;
      if (exId) {
        must(
          (await supabase
            .from("workout_exercises")
            .update(payload as never)
            .eq("id", exId)) as never,
          `Couldn't update ${d.name}`,
        );
      } else {
        const res = await supabase
          .from("workout_exercises")
          .insert(payload as never)
          .select("id")
          .single();
        exId = must<{ id: string }>(res as never, `Couldn't add ${d.name}`).id;
      }
      const setRow = (position: number, s: { reps: string | null; percent: number | null }) => ({
        position,
        sets: 1,
        reps: s.reps,
        percent: s.percent,
        percent_of_exercise_id: null,
        load: null,
        rm_reps: null,
      });
      for (const u of ex.setPlan.updates) {
        must(
          (await supabase
            .from("workout_sets")
            .update(setRow(u.position, u.set) as never)
            .eq("id", u.id)) as never,
          `Couldn't update a set of ${d.name}`,
        );
      }
      if (ex.setPlan.inserts.length) {
        must(
          (await supabase.from("workout_sets").insert(
            ex.setPlan.inserts.map((i) => ({
              workout_exercise_id: exId,
              ...setRow(i.position, i.set),
            })) as never,
          )) as never,
          `Couldn't add the sets of ${d.name}`,
        );
      }
      if (ex.setPlan.deleteIds.length) {
        must(
          (await supabase.from("workout_sets").delete().in("id", ex.setPlan.deleteIds)) as never,
          `Couldn't remove a set of ${d.name}`,
        );
      }
    });

    must(
      (await supabase
        .from("timer_workouts" as never)
        .update({
          hub_workout_id: hubId,
          published_at: new Date().toISOString(),
          published_hash: fingerprint(r.data),
        } as never)
        .eq("organization_id", orgId)
        .eq("id", r.id)) as never,
      "Couldn't note that it was published",
    );
  }

  // The program: same name = same program, new name = new program.
  const { placed, unplaced } = placeInProgram(
    rows.map((r) => ({ key: r.id, name: String(r.data.name ?? r.name ?? "") })),
  );
  const weeks = placed.reduce((m, p) => Math.max(m, p.week), 0);
  const progRes = await supabase
    .from("programs")
    .select("id, name, weeks")
    .eq("organization_id", orgId);
  const programs = must<{ id: string; name: string; weeks: number | null }[]>(
    progRes as never,
    "Couldn't read the programs",
  );
  let prog = programs.find((p) => normName(p.name) === normName(program)) ?? null;
  let programCreated = false;
  if (!prog) {
    const res = await supabase
      .from("programs")
      .insert({
        name: program,
        organization_id: orgId,
        team_id: null,
        description: null,
        weeks: weeks || null,
      } as never)
      .select("id, name, weeks")
      .single();
    prog = must<{ id: string; name: string; weeks: number | null }>(
      res as never,
      "Couldn't create the program",
    );
    programCreated = true;
  } else if (weeks && (prog.weeks ?? 0) < weeks) {
    must(
      (await supabase.from("programs").update({ weeks }).eq("id", prog.id)) as never,
      "Couldn't update the program length",
    );
  }

  // The program's list of days: only rows for timer workouts are managed here.
  const ownHubIds = new Set(rows.map((r) => hubIdFor.get(r.id)!));
  const elsewhere = new Set(
    all
      .filter((r) => r.program !== programName && r.hub_workout_id)
      .map((r) => r.hub_workout_id as string),
  );
  const pwRes = await supabase
    .from("program_workouts")
    .select("id, workout_id, week, day, position")
    .eq("program_id", prog.id);
  const have = must<
    { id: string; workout_id: string; week: number; day: number; position: number }[]
  >(pwRes as never, "Couldn't read the program's days");
  const want = new Map(placed.map((p) => [hubIdFor.get(p.key)!, p]));
  const removeIds: string[] = [];
  const seenWorkouts = new Set<string>();
  for (const h of have) {
    const w = want.get(h.workout_id);
    const managed = ownHubIds.has(h.workout_id) || elsewhere.has(h.workout_id);
    if (!managed) continue; // built before the timer: leave it
    if (!w || seenWorkouts.has(h.workout_id)) {
      removeIds.push(h.id);
      continue;
    }
    seenWorkouts.add(h.workout_id);
    if (h.week !== w.week || h.day !== w.day || h.position !== w.position) {
      must(
        (await supabase
          .from("program_workouts")
          .update({ week: w.week, day: w.day, position: w.position })
          .eq("id", h.id)) as never,
        "Couldn't move a day",
      );
    }
  }
  if (removeIds.length) {
    must(
      (await supabase.from("program_workouts").delete().in("id", removeIds)) as never,
      "Couldn't tidy the program's days",
    );
  }
  const inserts = [...want.entries()]
    .filter(([hubId]) => !seenWorkouts.has(hubId))
    .map(([hubId, p]) => ({
      program_id: prog!.id,
      workout_id: hubId,
      week: p.week,
      day: p.day,
      position: p.position,
    }));
  if (inserts.length) {
    must(
      (await supabase.from("program_workouts").insert(inserts as never)) as never,
      "Couldn't add the program's days",
    );
  }

  const nameOf = new Map(rows.map((r) => [r.id, String(r.data.name ?? r.name ?? "Workout")]));
  return {
    program: prog.name,
    programCreated,
    published: processed,
    created,
    updated,
    placed: placed.length,
    unplaced: unplaced.map((k) => nameOf.get(k) ?? k),
    missingLifts: missing,
  };
}
