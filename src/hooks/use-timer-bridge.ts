// The connection between the Platform Timer (public/platform-timer.html, running in an iframe) and
// the database. Used by the Timer page and by the full-screen "own tab" timer, so both save the
// same way.
//
// The timer finds this connection as window.RAIDER (the same bridge the AHS app uses). It hands
// over its whole workout list on every change; this saves only what changed to timer_workouts.
// A short while after saving, the programs that changed are published to the athletes (copied into
// the Hub's own workout rows and program days, see timer-publish.ts) unless the coach turned
// automatic publishing off.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { exercisesQO } from "@/lib/queries";
import { useCurrentOrgId } from "@/hooks/use-current-org";
import { toUserMessage } from "@/lib/db-errors";
import { fingerprint, type TimerWorkout } from "@/lib/timer-workout";
import { loadTimerRows, publishProgram, type TimerRowDb } from "@/lib/timer-publish";

type Bridge = {
  ok: boolean;
  workouts: TimerWorkout[];
  save: (workouts: TimerWorkout[], currentId?: string) => void;
};
declare global {
  interface Window {
    RAIDER?: Bridge;
  }
}

export type SaveState = "saved" | "saving" | "error" | "offline";
export type AutoState =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "publishing" }
  | { kind: "done"; at: Date; unplaced: number; missing: number }
  | { kind: "error"; message: string };

export type RescueItem = { id: string; name: string; program: string };

const RETRY_MS = 10_000;
const AUTO_DELAY_MS = 4_000;
const TIMER_STORAGE_KEY = "platform-timer.v1"; // the timer's own copy in this browser
const ORG_MARK = "sl.timerOrg";
const AUTO_KEY = "sl.timerAutoPublish";

const progOf = (w: { program?: unknown }) => String(w.program ?? "").trim();

function readAutoSetting(): boolean {
  try {
    return window.localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Workouts saved only in this browser (not in the database): worth offering to bring back. */
function localOnlyWorkouts(dbIds: Set<string>): TimerWorkout[] {
  try {
    const raw = window.localStorage.getItem(TIMER_STORAGE_KEY);
    if (!raw) return [];
    const list = (JSON.parse(raw) as { workouts?: TimerWorkout[] }).workouts ?? [];
    return list.filter(
      (w) =>
        w &&
        w.id &&
        !dbIds.has(String(w.id)) &&
        // an empty "New workout" is not worth rescuing
        (w.rows ?? []).some((r) => String(r.exercise ?? "").trim()),
    );
  } catch {
    return [];
  }
}

export function useTimerBridge() {
  const qc = useQueryClient();
  const orgId = useCurrentOrgId();
  const { data: library = [] } = useQuery(exercisesQO);
  const libraryRef = useRef(library);
  libraryRef.current = library;

  // Load once. Refetching would fight the timer, which owns the workouts while it is open.
  const loadQ = useQuery({
    queryKey: ["timer-workouts-for-timer", orgId],
    enabled: !!orgId,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: 2,
    queryFn: async () => (await loadTimerRows(orgId!)).map((r) => r.data),
  });
  // Publish status per workout: refreshed after every save and publish.
  const statusQ = useQuery({
    queryKey: ["timer-status", orgId],
    enabled: !!orgId,
    queryFn: () => loadTimerRows(orgId!),
  });

  const [workouts, setWorkouts] = useState<TimerWorkout[]>([]);
  const [currentId, setCurrentId] = useState<string | undefined>();
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [ready, setReady] = useState(false);
  const [rescue, setRescue] = useState<TimerWorkout[] | null>(null);
  const [auto, setAutoState] = useState<boolean>(true);
  const [autoState, setAutoStatus] = useState<AutoState>({ kind: "idle" });
  const lastSaved = useRef(new Map<string, string>());
  const pending = useRef<TimerWorkout[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushing = useRef<Promise<boolean> | null>(null);
  const autoRef = useRef(true);
  const autoQueue = useRef(new Set<string>());
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRunning = useRef(false);
  const readyForCatchUp = useRef(false);
  const rescueStep = useRef<"unchecked" | "asking" | "done">("unchecked");

  useEffect(() => {
    const on = readAutoSetting();
    autoRef.current = on;
    setAutoState(on);
  }, []);

  const refreshAfterPublish = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["timer-status", orgId] });
    for (const k of [
      "programs",
      "program_workouts",
      "workouts",
      "workout_exercises",
      "workout_sets",
    ]) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  }, [qc, orgId]);

  // Publish whatever programs changed, a few seconds after the last change.
  const runAuto = useCallback(async () => {
    if (autoRunning.current) return;
    autoRunning.current = true;
    try {
      while (autoQueue.current.size) {
        const programs = [...autoQueue.current];
        autoQueue.current.clear();
        setAutoStatus({ kind: "publishing" });
        let unplaced = 0;
        let missing = 0;
        for (const p of programs) {
          const r = await publishProgram(p, libraryRef.current, {
            onlyChanged: true,
            allowEmpty: true,
          });
          unplaced += r.unplaced.length;
          missing += r.missingLifts.length;
        }
        refreshAfterPublish();
        setAutoStatus({ kind: "done", at: new Date(), unplaced, missing });
      }
    } catch (e) {
      console.error(e);
      const message = toUserMessage(e);
      setAutoStatus({ kind: "error", message });
      toast.error(`Couldn't publish to the athletes: ${message}`);
    } finally {
      autoRunning.current = false;
    }
  }, [refreshAfterPublish]);

  const queueAuto = useCallback(
    (programs: string[]) => {
      // The timer makes a throwaway "Sample" workout the first time it opens: never auto-publish it.
      const names = programs.map((p) => p.trim()).filter((p) => p && p.toLowerCase() !== "sample");
      if (!names.length || !autoRef.current) return;
      for (const n of names) autoQueue.current.add(n);
      setAutoStatus({ kind: "waiting" });
      if (autoTimer.current) clearTimeout(autoTimer.current);
      autoTimer.current = setTimeout(() => void runAuto(), AUTO_DELAY_MS);
    },
    [runAuto],
  );

  // When the page opens, publish any program with workouts that were never published or changed
  // since (for example workouts built before automatic publishing, or brought back from a device).
  const catchUpDone = useRef(false);
  useEffect(() => {
    if (catchUpDone.current || !statusQ.data || !readyForCatchUp.current) return;
    catchUpDone.current = true;
    const stale = statusQ.data.filter(
      (r) => !r.hub_workout_id || r.published_hash !== fingerprint(r.data),
    );
    queueAuto([...new Set(stale.map((r) => r.program))]);
  });

  const setAuto = useCallback((on: boolean) => {
    autoRef.current = on;
    setAutoState(on);
    try {
      window.localStorage.setItem(AUTO_KEY, on ? "on" : "off");
    } catch {
      /* storage blocked: the switch still works until reload */
    }
    if (!on) {
      autoQueue.current.clear();
      if (autoTimer.current) clearTimeout(autoTimer.current);
      setAutoStatus({ kind: "idle" });
    }
  }, []);

  // Writes only what changed: new or edited workouts are saved, workouts deleted in the timer are
  // deleted here. (Published Hub workouts stay: kids' logged sets and schedules hang off them.)
  const flush = useCallback(async (): Promise<boolean> => {
    if (!orgId) return false;
    if (flushing.current) await flushing.current;
    const list = pending.current;
    if (!list) return true;
    pending.current = null;
    const run = (async () => {
      const ids = new Set(list.map((w) => String(w.id)));
      const changed = list.filter((w) => lastSaved.current.get(String(w.id)) !== JSON.stringify(w));
      const gone = [...lastSaved.current.keys()].filter((id) => !ids.has(id));
      if (!changed.length && !gone.length) {
        setSaveState("saved");
        return true;
      }
      setSaveState("saving");
      try {
        // Programs that need publishing afterwards: where a workout changed, and where one went.
        const touched = new Set<string>(changed.map(progOf));
        for (const id of gone) {
          touched.add(progOf(JSON.parse(lastSaved.current.get(id) ?? "{}") as TimerWorkout));
        }
        // Re-importing a program from Excel ("Replace") gives every workout a new id. A new
        // workout with the same program + name takes over the old one's Hub workout, so what was
        // published, its logged sets and its schedule all stay.
        const key = (w: TimerWorkout) =>
          `${w.program ?? ""}|${String(w.name ?? "")
            .trim()
            .toLowerCase()}`;
        const fresh = new Map(
          list
            .filter((w) => !lastSaved.current.has(String(w.id)))
            .map((w) => [key(w), String(w.id)]),
        );
        const carry = new Map<string, string | null>(); // new timer id -> Hub workout id
        if (gone.length && fresh.size) {
          const { data, error } = await supabase
            .from("timer_workouts" as never)
            .select("id, hub_workout_id")
            .eq("organization_id", orgId)
            .in("id", gone);
          if (error) throw error;
          const hub = new Map(
            (data as unknown as { id: string; hub_workout_id: string | null }[]).map((r) => [
              r.id,
              r.hub_workout_id,
            ]),
          );
          for (const id of gone) {
            const old = JSON.parse(lastSaved.current.get(id) ?? "{}") as TimerWorkout;
            const to = fresh.get(key(old));
            if (to && hub.get(id)) carry.set(to, hub.get(id) ?? null);
          }
        }
        if (changed.length) {
          const stamp = new Date().toISOString();
          const { error } = await supabase.from("timer_workouts" as never).upsert(
            changed.map((w) => ({
              organization_id: orgId,
              id: String(w.id),
              name: String(w.name ?? ""),
              program: String(w.program ?? ""),
              data: w,
              updated_at: stamp,
              ...(carry.has(String(w.id)) ? { hub_workout_id: carry.get(String(w.id)) } : {}),
            })) as never,
            { onConflict: "organization_id,id" },
          );
          if (error) throw error;
          for (const w of changed) lastSaved.current.set(String(w.id), JSON.stringify(w));
        }
        if (gone.length) {
          const { error } = await supabase
            .from("timer_workouts" as never)
            .delete()
            .eq("organization_id", orgId)
            .in("id", gone);
          if (error) throw error;
          for (const id of gone) lastSaved.current.delete(id);
        }
        setSaveState("saved");
        void qc.invalidateQueries({ queryKey: ["timer-status", orgId] });
        queueAuto([...touched]);
        return true;
      } catch (e) {
        console.error(e);
        // Keep the newest list waiting and try again; the browser copy is safe meanwhile.
        if (!pending.current) pending.current = list;
        setSaveState("error");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void flush(), RETRY_MS);
        return false;
      }
    })();
    flushing.current = run;
    const ok = await run;
    flushing.current = null;
    return ok;
  }, [orgId, qc, queueAuto]);

  // Hand the bridge to the timer BEFORE its frame loads.
  useLayoutEffect(() => {
    if (!orgId || loadQ.isLoading) return;
    // The timer keeps a copy in this browser. If another organization was open last, drop it, so
    // that organization's workouts can't be uploaded into this one.
    let sameOrg = false;
    try {
      if (window.localStorage.getItem(ORG_MARK) !== orgId) {
        window.localStorage.removeItem(TIMER_STORAGE_KEY);
        window.localStorage.setItem(ORG_MARK, orgId);
      } else {
        sameOrg = true;
      }
    } catch {
      /* storage blocked: the timer still works */
    }
    const fromDb = loadQ.data ?? [];
    lastSaved.current = new Map(fromDb.map((w) => [String(w.id), JSON.stringify(w)]));
    setWorkouts(fromDb);
    if (loadQ.isError) setSaveState("offline");
    window.RAIDER = {
      ok: !loadQ.isError,
      workouts: fromDb,
      save: (list, cur) => {
        setWorkouts(list);
        setCurrentId(cur);
        if (loadQ.isError) return; // database unreachable: browser copy only
        pending.current = list;
        if (timer.current) clearTimeout(timer.current);
        setSaveState("saving");
        timer.current = setTimeout(() => void flush(), 800);
      },
    };
    // Workouts saved only in this browser (the timer opened on its own can't reach the database)
    // would be replaced by the database copy as soon as the timer opens. Ask first.
    if (rescueStep.current === "unchecked") {
      rescueStep.current = "done";
      if (!loadQ.isError && sameOrg) {
        const lost = localOnlyWorkouts(new Set(fromDb.map((w) => String(w.id))));
        if (lost.length) {
          rescueStep.current = "asking";
          setRescue(lost);
        }
      }
    }
    if (rescueStep.current !== "asking") setReady(true);
    readyForCatchUp.current = rescueStep.current !== "asking";
    return () => {
      delete window.RAIDER;
    };
  }, [orgId, loadQ.isLoading, loadQ.isError, loadQ.data, flush]);

  /** Bring back the workouts that were only in this browser, then open the timer. */
  const rescueNow = useCallback(async () => {
    if (!orgId || !rescue) return;
    try {
      const stamp = new Date().toISOString();
      const { error } = await supabase.from("timer_workouts" as never).upsert(
        rescue.map((w) => ({
          organization_id: orgId,
          id: String(w.id),
          name: String(w.name ?? ""),
          program: String(w.program ?? ""),
          data: w,
          updated_at: stamp,
        })) as never,
        { onConflict: "organization_id,id" },
      );
      if (error) throw error;
      toast.success(`Brought back ${rescue.length} workout${rescue.length === 1 ? "" : "s"}.`);
      // Reload so the timer opens with them (and publishes them if automatic publishing is on).
      window.location.reload();
    } catch (e) {
      toast.error(toUserMessage(e));
    }
  }, [orgId, rescue]);

  /** Skip them: the timer opens with the database copy, and the browser copy is replaced. */
  const skipRescue = useCallback(() => {
    rescueStep.current = "done";
    setRescue(null);
    setReady(true);
  }, []);

  // Leaving the page: save what's waiting, and warn if it can't.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (pending.current) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      void flush();
    };
  }, [flush]);

  const rescueItems: RescueItem[] | null = rescue
    ? rescue.map((w) => ({
        id: String(w.id),
        name: String(w.name ?? "Workout"),
        program: progOf(w),
      }))
    : null;

  return {
    workouts,
    currentId,
    saveState,
    ready,
    flush,
    library,
    statusRows: (statusQ.data ?? []) as TimerRowDb[],
    auto,
    setAuto,
    autoState,
    refreshAfterPublish,
    rescue: rescueItems,
    rescueNow,
    skipRescue,
  };
}
