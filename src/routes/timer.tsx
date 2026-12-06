// Timer: the Platform Timer, where programs are built and run. The timer itself is
// public/platform-timer.html (the same file the AHS Raiders Strength app uses). It saves its
// workouts here through the window.RAIDER bridge set below, and keeps a copy in the browser.
//
// Saving only keeps a DRAFT (table timer_workouts). "Publish program" copies the program's
// workouts into the Hub's own workout rows and puts them in the program by their C1.W2.D1 names,
// which is what puts them on the athletes' Training View and card. See src/lib/timer-publish.ts.
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Send, TriangleAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { exercisesQO } from "@/lib/queries";
import { useCurrentOrgId } from "@/hooks/use-current-org";
import { toUserMessage } from "@/lib/db-errors";
import { fingerprint, placeInProgram, type TimerWorkout } from "@/lib/timer-workout";
import { loadTimerRows, publishProgram, type PublishReport } from "@/lib/timer-publish";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/timer")({
  head: () => ({ meta: [{ title: "Timer — Catamounts Strength" }] }),
  component: TimerPage,
});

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

type SaveState = "saved" | "saving" | "error" | "offline";
const RETRY_MS = 10_000;
const TIMER_STORAGE_KEY = "platform-timer.v1"; // the timer's own browser copy
const ORG_MARK = "sl.timerOrg";

function TimerPage() {
  const qc = useQueryClient();
  const orgId = useCurrentOrgId();
  const { data: library = [] } = useQuery(exercisesQO);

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
  const lastSaved = useRef(new Map<string, string>());
  const pending = useRef<TimerWorkout[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushing = useRef<Promise<boolean> | null>(null);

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
  }, [orgId, qc]);

  // Hand the bridge to the timer BEFORE its frame loads.
  useLayoutEffect(() => {
    if (!orgId || loadQ.isLoading) return;
    // The timer keeps a copy in this browser. If another organization was open last, drop it, so
    // that organization's workouts can't be uploaded into this one.
    try {
      if (window.localStorage.getItem(ORG_MARK) !== orgId) {
        window.localStorage.removeItem(TIMER_STORAGE_KEY);
        window.localStorage.setItem(ORG_MARK, orgId);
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
    setReady(true);
    return () => {
      delete window.RAIDER;
    };
  }, [orgId, loadQ.isLoading, loadQ.isError, loadQ.data, flush]);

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

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Timer"
        description={
          <span className="hidden sm:inline">
            Build and run your programs here. Publish a program to put it on the athletes' Training
            View and card.
          </span>
        }
        actions={
          <>
            <SaveBadge state={saveState} />
            <a
              href="/platform-timer.html"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              title="Opens the timer by itself in a new tab. It still saves here while this tab stays open."
            >
              Open timer in its own tab <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </>
        }
        className="mb-0"
      />
      {saveState === "offline" && (
        <div className="rounded-md border border-destructive/60 bg-destructive/10 px-3 py-2 text-sm">
          Couldn't reach the database. The timer still works, but workouts are only saved on this
          computer and can't be published.{" "}
          <button className="underline" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      )}
      <PublishBar
        workouts={workouts}
        currentId={currentId}
        statusRows={statusQ.data ?? []}
        flush={flush}
        library={library}
        disabled={saveState === "offline"}
        onPublished={() => {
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
        }}
      />
      {ready ? (
        <iframe
          title="Platform Timer"
          src="/platform-timer.html"
          allow="fullscreen; screen-wake-lock; autoplay"
          className="h-[calc(100vh-17rem)] min-h-[640px] w-full rounded-lg border border-border bg-black"
        />
      ) : (
        <Card className="grid h-96 place-items-center text-muted-foreground">
          Loading workouts…
        </Card>
      )}
    </div>
  );
}

function SaveBadge({ state }: { state: SaveState }) {
  const map: Record<SaveState, [string, string]> = {
    saved: ["Saved", "bg-emerald-600/25 text-emerald-600 dark:text-emerald-300"],
    saving: ["Saving…", "bg-secondary text-muted-foreground"],
    error: ["Not saved yet, retrying", "bg-destructive/20 text-destructive"],
    offline: ["This computer only", "bg-destructive/20 text-destructive"],
  };
  const [label, cls] = map[state];
  return (
    <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", cls)}>{label}</span>
  );
}

function PublishBar({
  workouts,
  currentId,
  statusRows,
  flush,
  library,
  disabled,
  onPublished,
}: {
  workouts: TimerWorkout[];
  currentId: string | undefined;
  statusRows: { id: string; hub_workout_id: string | null; published_hash: string | null }[];
  flush: () => Promise<boolean>;
  library: { id: string; name: string }[];
  disabled: boolean;
  onPublished: () => void;
}) {
  const programs = useMemo(
    () =>
      [...new Set(workouts.map((w) => String(w.program ?? "").trim()).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [workouts],
  );
  const noProgram = workouts.filter((w) => !String(w.program ?? "").trim()).length;
  const currentProgram = String(
    workouts.find((w) => String(w.id) === currentId)?.program ?? "",
  ).trim();
  const [pick, setPick] = useState<string>("");
  const program = programs.includes(pick)
    ? pick
    : programs.includes(currentProgram)
      ? currentProgram
      : (programs[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<PublishReport | null>(null);

  const inProgram = workouts.filter((w) => String(w.program ?? "").trim() === program);
  const statusById = new Map(statusRows.map((r) => [r.id, r]));
  const changed = inProgram.filter((w) => {
    const s = statusById.get(String(w.id));
    // Not in the database yet counts as changed too: it will be saved just before publishing.
    return !s || !s.hub_workout_id || s.published_hash !== fingerprint(w);
  }).length;
  const { unplaced } = placeInProgram(
    inProgram.map((w) => ({ key: String(w.id), name: String(w.name ?? "") })),
  );

  async function publish() {
    if (!program || busy) return;
    setBusy(true);
    try {
      const saved = await flush();
      if (!saved)
        throw new Error("The latest changes couldn't be saved yet. Try again in a moment.");
      const r = await publishProgram(program, library);
      setReport(r);
      onPublished();
    } catch (e) {
      toast.error(toUserMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-wrap items-center gap-3 p-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Send className="h-4 w-4 text-primary" /> Publish to athletes
      </div>
      {programs.length === 0 ? (
        <span className="text-sm text-muted-foreground">
          Put a program name on your workouts in the timer, then publish it here.
        </span>
      ) : (
        <>
          <Select value={program} onValueChange={setPick}>
            <SelectTrigger className="h-9 w-56" aria-label="Program to publish">
              <SelectValue placeholder="Program" />
            </SelectTrigger>
            <SelectContent>
              {programs.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-sm text-muted-foreground">
            {inProgram.length} workout{inProgram.length === 1 ? "" : "s"}
            {changed > 0 ? ` · ${changed} new or changed since last publish` : " · up to date"}
          </span>
          {unplaced.length > 0 && (
            <span
              className="inline-flex items-center gap-1 text-sm text-amber-600 dark:text-amber-400"
              title={unplaced.join(", ")}
            >
              <TriangleAlert className="h-4 w-4" /> {unplaced.length} name
              {unplaced.length === 1 ? "" : "s"} missing week/day (like C1.W2.D1)
            </span>
          )}
          <Button
            className="ml-auto gap-1.5"
            onClick={() => void publish()}
            disabled={disabled || busy || !program || inProgram.length === 0}
          >
            <Send className="h-4 w-4" /> {busy ? "Publishing…" : "Publish program"}
          </Button>
        </>
      )}
      {noProgram > 0 && programs.length > 0 && (
        <span className="basis-full text-xs text-muted-foreground">
          {noProgram} workout{noProgram === 1 ? " has" : "s have"} no program name, so{" "}
          {noProgram === 1 ? "it" : "they"} can't be published.
        </span>
      )}
      <ReportDialog report={report} onClose={() => setReport(null)} />
    </Card>
  );
}

function ReportDialog({ report, onClose }: { report: PublishReport | null; onClose: () => void }) {
  return (
    <Dialog open={!!report} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {report && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-500" /> Published {report.program}
              </DialogTitle>
              <DialogDescription>
                {report.programCreated
                  ? "A new program was made with this name."
                  : "This updated the Hub program with this name."}
              </DialogDescription>
            </DialogHeader>
            <ul className="space-y-1.5 text-sm">
              <li>
                {report.published} workout{report.published === 1 ? "" : "s"} copied (
                {report.created} new, {report.updated} updated). Kids' logged sets were kept.
              </li>
              <li>
                {report.placed} placed in the program by week and day, so kids can pick them in
                Training View.
              </li>
              {report.unplaced.length > 0 && (
                <li className="text-amber-600 dark:text-amber-400">
                  Not in the program's week/day list (rename like C1.W2.D1):{" "}
                  {report.unplaced.join(", ")}
                </li>
              )}
              {report.missingLifts.length > 0 && (
                <li className="text-amber-600 dark:text-amber-400">
                  No exercise with exactly this name, so a % can't find a max for it until one
                  exists on the Exercises page: {report.missingLifts.join(", ")}
                </li>
              )}
            </ul>
            <div className="flex justify-end">
              <Button onClick={onClose}>Done</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
