// The timer by itself, full screen, for running on a TV or building on a second screen. It has its
// own connection to the database (src/hooks/use-timer-bridge.ts), so everything built here is saved
// and goes to the athletes, same as on the Timer page.
//
// Why this page exists: opening public/platform-timer.html directly has NO connection to the
// database, so anything built there stayed in that browser only (and was lost the next time the
// Timer page opened).
import { createFileRoute } from "@tanstack/react-router";
import { useTimerBridge } from "@/hooks/use-timer-bridge";
import { AutoPublishControl, RescueCard, SaveBadge } from "@/components/timer-status";
import { Card } from "@/components/ui/card";

export const Route = createFileRoute("/timer-window")({
  head: () => ({
    meta: [{ title: "Timer — Catamounts Strength" }, { name: "robots", content: "noindex" }],
  }),
  component: TimerWindowPage,
});

function TimerWindowPage() {
  const t = useTimerBridge();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 px-1">
        <h1 className="font-display text-lg uppercase tracking-wide">Timer</h1>
        <SaveBadge state={t.saveState} />
        <AutoPublishControl on={t.auto} onChange={t.setAuto} state={t.autoState} />
        {t.saveState === "offline" && (
          <span className="text-sm text-destructive">
            Couldn't reach the database: this is saved on this computer only.{" "}
            <button className="underline" onClick={() => window.location.reload()}>
              Try again
            </button>
          </span>
        )}
      </div>
      {t.rescue ? (
        <RescueCard items={t.rescue} onBringBack={() => void t.rescueNow()} onSkip={t.skipRescue} />
      ) : t.ready ? (
        <iframe
          title="Platform Timer"
          src="/platform-timer.html"
          allow="fullscreen; screen-wake-lock; autoplay"
          className="h-[calc(100vh-7rem)] min-h-[560px] w-full rounded-lg border border-border bg-black"
        />
      ) : (
        <Card className="grid h-96 place-items-center text-muted-foreground">
          Loading workouts…
        </Card>
      )}
    </div>
  );
}
