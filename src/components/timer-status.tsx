// Small pieces shared by the Timer page and the full-screen timer: the save badge, the automatic
// publishing switch and its status, and the "bring back workouts saved only on this device" card.
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { AutoState, RescueItem, SaveState } from "@/hooks/use-timer-bridge";

export function SaveBadge({ state }: { state: SaveState }) {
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

function autoText(on: boolean, s: AutoState): { text: string; warn: boolean } {
  if (!on) return { text: "Automatic publishing is off", warn: false };
  switch (s.kind) {
    case "waiting":
      return { text: "Publishing to the athletes in a moment…", warn: false };
    case "publishing":
      return { text: "Publishing to the athletes…", warn: false };
    case "done": {
      const t = s.at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const extra = [
        s.unplaced ? `${s.unplaced} name${s.unplaced === 1 ? "" : "s"} missing week/day` : "",
        s.missing ? `${s.missing} lift${s.missing === 1 ? "" : "s"} with no max name match` : "",
      ].filter(Boolean);
      return {
        text: `Published to the athletes at ${t}${extra.length ? ` · ${extra.join(" · ")}` : ""}`,
        warn: extra.length > 0,
      };
    }
    case "error":
      return { text: `Couldn't publish: ${s.message}`, warn: true };
    default:
      return { text: "Saves go to the athletes automatically", warn: false };
  }
}

export function AutoPublishControl({
  on,
  onChange,
  state,
  className,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  state: AutoState;
  className?: string;
}) {
  const { text, warn } = autoText(on, state);
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-sm", className)}>
      <Switch
        checked={on}
        onCheckedChange={onChange}
        aria-label="Publish to the athletes automatically"
      />
      <span className="font-medium">Publish automatically</span>
      <span
        className={cn(
          "text-xs",
          warn ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
        )}
      >
        {text}
      </span>
    </div>
  );
}

export function RescueCard({
  items,
  onBringBack,
  onSkip,
}: {
  items: RescueItem[];
  onBringBack: () => void;
  onSkip: () => void;
}) {
  return (
    <Card className="space-y-3 border-amber-500/60 p-4">
      <div className="text-base font-semibold">
        {items.length} workout{items.length === 1 ? " was" : "s were"} saved only on this device
      </div>
      <p className="text-sm text-muted-foreground">
        These are not in the database yet, probably from a timer opened on its own. If you open the
        timer now they will be replaced. Bring them back first.
      </p>
      <ul className="max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm">
        {items.map((i) => (
          <li key={i.id}>
            {i.name}
            {i.program ? <span className="text-muted-foreground"> · {i.program}</span> : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onBringBack}>Bring them back</Button>
        <Button variant="outline" onClick={onSkip}>
          No, open the timer without them
        </Button>
      </div>
    </Card>
  );
}
