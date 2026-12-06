// The Platform Timer keeps each workout whole, in its own format. This file works out what the
// Hub stores for one when it is PUBLISHED: the rows Training View, set logging, maxes and the
// Accountability Board read (workout blocks, exercises, sets), and where it sits in its program.
//
// The reading rules match the AHS Raiders Strength app (src/lib/workout.ts there) so the two apps
// read a timer workout the same way: rows are grouped by station number, the warm-up station comes
// first, the rest are lettered A, B, C, and "rest" / "spot" rows are left out.
//
// Which program a workout belongs to is the timer's own program field. Which week and day it is
// comes from its NAME: C1.W2.D1 is cycle 1, week 2, day 1.

export type TimerRow = {
  station?: number | string;
  exercise?: string;
  color?: string;
  reps?: (string | number | null)[];
  note1?: string;
  note2?: string;
};

export type TimerWorkout = {
  id?: string;
  name?: string;
  program?: string;
  mode?: string;
  sets?: number | string;
  stSets?: Record<string, number | string>;
  together?: Record<string, boolean>;
  wuStation?: number | string | null;
  wuSets?: number | string;
  rows?: TimerRow[];
  [key: string]: unknown;
};

const FILLER = /^(rest|spot)$/i;
const stationNo = (r: TimerRow) => {
  const v = parseInt(String(r.station ?? ""), 10);
  return Number.isNaN(v) ? 1 : v;
};
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** "75%", "5@75%", "5 x 3 @ 72.5 %" -> 75 / 72.5. Takes the last % in the text. */
export function percentIn(text: string): number | null {
  const all = [...String(text).matchAll(/(\d+(?:\.\d+)?)\s*%/g)];
  if (!all.length) return null;
  const p = Number(all[all.length - 1][1]);
  return p > 0 && p <= 150 ? p : null;
}

/** "5 @ 75%" -> "5". A cell that is only a percent gives "". */
export function stripPercent(cell: string): string {
  return cell.replace(/\s*@?\s*\d+(?:\.\d+)?\s*%/, "").trim();
}

// ---------------------------------------------------------------------------------------------
// Week and day from the workout name
// ---------------------------------------------------------------------------------------------

export type WorkoutSlot = { cycle: number; week: number; day: number };

/**
 * "C1.W2.D1" -> cycle 1, week 2, day 1. Capital or small letters; the dots can also be spaces or
 * dashes, or missing ("C1W2D1"); more words after it are fine ("C1.W2.D1 Lower Body"). Null when
 * the name doesn't say.
 */
export function parseWorkoutName(name: string): WorkoutSlot | null {
  const m = /(?:^|[^a-z0-9])c(\d+)[\s._-]*w(?:k)?(\d+)[\s._-]*d(?:ay)?(\d+)(?!\d)/i.exec(
    String(name ?? ""),
  );
  if (!m) return null;
  const [cycle, week, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!cycle || !week || !day) return null;
  return { cycle, week, day };
}

export type Placement = { key: string; week: number; day: number; position: number };

/**
 * Where each workout sits in its program. Weeks are counted across the whole program: a cycle
 * starts after the weeks of the cycles before it (its length is the highest week named in it), so
 * C1 with W1-W4 makes C2.W1 program week 5. That is the number the Training View picker and
 * "today's workout" use. Workouts whose name doesn't say are returned in `unplaced`.
 */
export function placeInProgram(items: { key: string; name: string }[]): {
  placed: Placement[];
  unplaced: string[];
} {
  const parsed = items.map((it) => ({ ...it, slot: parseWorkoutName(it.name) }));
  const slotted = parsed.filter((p) => p.slot) as ((typeof parsed)[number] & {
    slot: WorkoutSlot;
  })[];
  const unplaced = parsed.filter((p) => !p.slot).map((p) => p.key);

  const length = new Map<number, number>();
  for (const p of slotted) {
    length.set(p.slot.cycle, Math.max(length.get(p.slot.cycle) ?? 0, p.slot.week));
  }
  const start = new Map<number, number>();
  let running = 0;
  for (const c of [...length.keys()].sort((a, b) => a - b)) {
    start.set(c, running);
    running += length.get(c) ?? 0;
  }

  const sorted = [...slotted].sort(
    (a, b) =>
      a.slot.cycle - b.slot.cycle ||
      a.slot.week - b.slot.week ||
      a.slot.day - b.slot.day ||
      a.name.localeCompare(b.name),
  );
  const seen = new Map<string, number>();
  const placed = sorted.map((p) => {
    const week = (start.get(p.slot.cycle) ?? 0) + p.slot.week;
    const id = `${week}|${p.slot.day}`;
    const position = seen.get(id) ?? 0;
    seen.set(id, position + 1);
    return { key: p.key, week, day: p.slot.day, position };
  });
  return { placed, unplaced };
}

// ---------------------------------------------------------------------------------------------
// What a published workout looks like
// ---------------------------------------------------------------------------------------------

export type DesiredSet = { reps: string | null; percent: number | null };
export type DesiredExercise = {
  /** Same block + same name + same turn in the workout = same exercise when publishing again. */
  key: string;
  block: string;
  name: string;
  sets: DesiredSet[];
  notes: string | null;
  superset: string | null;
};
export type DesiredWorkout = { name: string; blocks: string[]; exercises: DesiredExercise[] };

export function desiredFromTimer(w: TimerWorkout): DesiredWorkout {
  const rows = (w.rows ?? []).filter(
    (r) => (r.exercise ?? "").trim() && !FILLER.test((r.exercise ?? "").trim()),
  );
  const ids = [...new Set(rows.map(stationNo))].sort((a, b) => a - b);
  const wu = w.wuStation != null && w.wuStation !== "" ? Number(w.wuStation) : null;
  const baseSets = Math.max(1, parseInt(String(w.sets ?? 1), 10) || 1);
  const setsFor = (id: number) => {
    if (id === wu) return Math.max(1, parseInt(String(w.wuSets ?? 1), 10) || 1);
    const own = parseInt(String(w.stSets?.[id] ?? ""), 10);
    const usesOwn = w.mode === "single" || !!w.together?.[id];
    return usesOwn && own > 0 ? own : baseSets;
  };
  const order = [...ids.filter((id) => id === wu), ...ids.filter((id) => id !== wu)];

  const blocks: string[] = [];
  const exercises: DesiredExercise[] = [];
  const turns = new Map<string, number>();
  let letter = 0;
  for (const id of order) {
    const warmup = id === wu;
    const S = setsFor(id);
    const label = warmup ? "Warm-up" : String.fromCharCode(65 + letter++);
    blocks.push(label);
    const inStation = rows.filter((r) => stationNo(r) === id);
    for (const r of inStation) {
      const name = String(r.exercise ?? "").trim();
      const cells = (r.reps ?? []).slice(0, S).map((x) => String(x ?? "").trim());
      const notes = [r.note1, r.note2].map((n) => String(n ?? "").trim()).filter(Boolean);
      const notePct = notes.map(percentIn).find((p) => p != null) ?? null;
      let sets: DesiredSet[] = cells.map((c) => ({
        reps: stripPercent(c) || null,
        percent: percentIn(c) ?? notePct,
      }));
      // No rep cells at all: one set row, so a note-only % (or a plain note) still has a home.
      if (!cells.some(Boolean)) sets = [{ reps: null, percent: notePct }];
      const base = `${label}|${norm(name)}`;
      const turn = turns.get(base) ?? 0;
      turns.set(base, turn + 1);
      exercises.push({
        key: `${base}|${turn}`,
        block: label,
        name,
        sets,
        notes: notes.length ? notes.join(" · ") : null,
        superset: inStation.length > 1 ? label : null,
      });
    }
  }
  return { name: String(w.name ?? "").trim() || "Workout", blocks, exercises };
}

// ---------------------------------------------------------------------------------------------
// Publishing again: update in place, never delete and re-add
// ---------------------------------------------------------------------------------------------

export type ExistingBlock = { id: string; name: string; position: number };
export type ExistingExercise = {
  id: string;
  block_name: string;
  exercise_name: string;
  position: number;
  sets: { id: string; position: number }[];
};

export type SetPlan = {
  updates: { id: string; position: number; set: DesiredSet }[];
  inserts: { position: number; set: DesiredSet }[];
  deleteIds: string[];
};
export type SyncPlan = {
  blocks: { label: string; position: number; existingId: string | null }[];
  deleteBlockIds: string[];
  exercises: {
    desired: DesiredExercise;
    position: number;
    existingId: string | null;
    setPlan: SetPlan;
  }[];
  deleteExerciseIds: string[];
};

/**
 * A kid's logged sets point at the exercise rows, and deleting an exercise row deletes them. So
 * publishing again matches each exercise to the one already there (same block, same name, same
 * turn) and updates it. Only an exercise that was removed or renamed in the timer is deleted.
 */
export function planWorkoutSync(
  desired: DesiredWorkout,
  existingBlocks: ExistingBlock[],
  existingExercises: ExistingExercise[],
): SyncPlan {
  const blockByName = new Map(existingBlocks.map((b) => [norm(b.name), b]));
  const blocks = desired.blocks.map((label, position) => ({
    label,
    position,
    existingId: blockByName.get(norm(label))?.id ?? null,
  }));
  const keep = new Set(blocks.map((b) => b.existingId).filter(Boolean) as string[]);
  const deleteBlockIds = existingBlocks.filter((b) => !keep.has(b.id)).map((b) => b.id);

  const turns = new Map<string, number>();
  const existingByKey = new Map<string, ExistingExercise>();
  for (const ex of [...existingExercises].sort((a, b) => a.position - b.position)) {
    const base = `${norm(ex.block_name)}|${norm(ex.exercise_name)}`;
    const turn = turns.get(base) ?? 0;
    turns.set(base, turn + 1);
    existingByKey.set(`${base}|${turn}`, ex);
  }

  const used = new Set<string>();
  const exercises = desired.exercises.map((d, position) => {
    const lookup = `${norm(d.block)}|${norm(d.name)}|${d.key.split("|").pop()}`;
    const found = existingByKey.get(lookup) ?? null;
    if (found) used.add(found.id);
    const have = [...(found?.sets ?? [])].sort((a, b) => a.position - b.position);
    const setPlan: SetPlan = {
      updates: [],
      inserts: [],
      deleteIds: have.slice(d.sets.length).map((s) => s.id),
    };
    d.sets.forEach((set, i) => {
      const old = have[i];
      if (old) setPlan.updates.push({ id: old.id, position: i, set });
      else setPlan.inserts.push({ position: i, set });
    });
    return { desired: d, position, existingId: found?.id ?? null, setPlan };
  });
  const deleteExerciseIds = existingExercises.filter((e) => !used.has(e.id)).map((e) => e.id);
  return { blocks, deleteBlockIds, exercises, deleteExerciseIds };
}

/**
 * The exercise library entry for each exercise name, by EXACT name only (capitals ignored). A
 * lift is never matched to a longer or shorter name, so "Front Squat" never borrows the Squat max.
 * `missing` lists the names with no library entry; those are still published by name.
 */
export function matchLibrary(
  names: string[],
  library: { id: string; name: string }[],
): { ids: Map<string, string>; missing: string[] } {
  const byName = new Map(library.map((l) => [norm(l.name), l.id]));
  const ids = new Map<string, string>();
  const missing: string[] = [];
  for (const n of new Set(names)) {
    const id = byName.get(norm(n));
    if (id) ids.set(norm(n), id);
    else missing.push(n);
  }
  return { ids, missing };
}

export { norm as normName };

/** A short fingerprint of a workout, to tell "changed since it was published". */
export function fingerprint(w: unknown): string {
  const s = JSON.stringify(w ?? null);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + s.length;
}
