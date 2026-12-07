// Timer: the Platform Timer, where programs are built and run. The timer itself is
// public/platform-timer.html (the same file the AHS Raiders Strength app uses). It saves its
// workouts here through the window.RAIDER bridge (src/hooks/use-timer-bridge.ts).
//
// Saving keeps a DRAFT (table timer_workouts) and, a few seconds later, publishes the program to
// the athletes (copies it into the Hub's own workout rows and program days, which is what puts it
// on the athletes' Training View and card, see src/lib/timer-publish.ts). "Publish program" does
// the same on demand for the whole program.
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Send, TriangleAlert } from "lucide-react";
import { toUserMessage } from "@/lib/db-errors";
import { fingerprint, placeInProgram, type TimerWorkout } from "@/lib/timer-workout";
import { publishProgram, type PublishReport } from "@/lib/timer-publish";
import { useTimerBridge } from "@/hooks/use-timer-bridge";
import { AutoPublishControl, RescueCard, SaveBadge } from "@/components/timer-status";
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

export const Route = createFileRoute("/timer")({
  head: () => ({ meta: [{ title: "Timer — Catamounts Strength" }] }),
  component: TimerPage,
});

function TimerPage() {
  const t = useTimerBridge();
  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Timer"
        description={
          <span className="hidden sm:inline">
            Build and run your programs here. They go to the athletes' Training View and card.
          </span>
        }
        actions={
          <>
            <SaveBadge state={t.saveState} />
            <a
              href="/timer-window"
              target="_blank"
              rel="noopener"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              title="Opens the timer by itself in a new tab, still saving to the database."
            >
              Open timer in its own tab <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </>
        }
        className="mb-0"
      />
      {t.saveState === "offline" && (
        <div className="rounded-md border border-destructive/60 bg-destructive/10 px-3 py-2 text-sm">
          Couldn't reach the database. The timer still works, but workouts are only saved on this
          computer and can't be published.{" "}
          <button className="underline" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      )}
      <PublishBar
        workouts={t.workouts}
        currentId={t.currentId}
        statusRows={t.statusRows}
        flush={t.flush}
        library={t.library}
        disabled={t.saveState === "offline"}
        onPublished={t.refreshAfterPublish}
        auto={<AutoPublishControl on={t.auto} onChange={t.setAuto} state={t.autoState} />}
      />
      {t.rescue ? (
        <RescueCard items={t.rescue} onBringBack={() => void t.rescueNow()} onSkip={t.skipRescue} />
      ) : t.ready ? (
        <iframe
          title="Platform Timer"
          src="/platform-timer.html"
          allow="fullscreen; screen-wake-lock; autoplay"
          className="h-[calc(100vh-19rem)] min-h-[640px] w-full rounded-lg border border-border bg-black"
        />
      ) : (
        <Card className="grid h-96 place-items-center text-muted-foreground">
          Loading workouts…
        </Card>
      )}
    </div>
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
  auto,
}: {
  workouts: TimerWorkout[];
  currentId: string | undefined;
  statusRows: { id: string; hub_workout_id: string | null; published_hash: string | null }[];
  flush: () => Promise<boolean>;
  library: { id: string; name: string }[];
  disabled: boolean;
  onPublished: () => void;
  auto: React.ReactNode;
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
        <Send className="h-4 w-4 text-primary" /> Athletes
      </div>
      {programs.length === 0 ? (
        <span className="text-sm text-muted-foreground">
          Put a program name on your workouts in the timer and they go to the athletes.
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
            variant="outline"
            className="ml-auto gap-1.5"
            onClick={() => void publish()}
            disabled={disabled || busy || !program || inProgram.length === 0}
          >
            <Send className="h-4 w-4" /> {busy ? "Publishing…" : "Publish program now"}
          </Button>
        </>
      )}
      <div className="basis-full">{auto}</div>
      {noProgram > 0 && programs.length > 0 && (
        <span className="basis-full text-xs text-muted-foreground">
          {noProgram} workout{noProgram === 1 ? " has" : "s have"} no program name, so{" "}
          {noProgram === 1 ? "it" : "they"} can't go to the athletes.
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
