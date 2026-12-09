// The status bar on the Check-in page: a live line-by-line record of everything that happens on the
// board for the day shown (checked in, late, excused, absent, cleared, weights, kiosk check-ins),
// each with the time and who did it. The events are recorded by the database, so kiosks and QR
// check-ins show up too. Tap "Show all" for the whole day, or download it.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Radio } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { attendanceEventsQO } from "@/lib/queries";
import { downloadCSV } from "@/lib/domain";
import {
  describeEvent,
  describeSource,
  eventTime,
  eventsToCsvRows,
  newestFirst,
  type AttendanceEvent,
} from "@/lib/attendance-events";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const SHOWN = 4;

function tone(e: AttendanceEvent): string {
  if (e.kind === "status") {
    if (e.to_status === "present") return "bg-emerald-500";
    if (e.to_status === "late") return "bg-amber-500";
    if (e.to_status === "excused") return "bg-sky-500";
    if (e.to_status === "absent") return "bg-red-500";
  }
  if (e.kind === "removed" || e.kind === "weigh_in_removed") return "bg-red-500/70";
  return "bg-muted-foreground/60";
}

export function AttendanceActivity({ sessionDate }: { sessionDate: string }) {
  const qc = useQueryClient();
  const { data, isError, isLoading } = useQuery({
    ...attendanceEventsQO(sessionDate),
    // Realtime does the live part; this is the safety net if it is off or drops.
    refetchInterval: 20_000,
  });
  const events = newestFirst(data ?? []);
  const [all, setAll] = useState(false);

  useEffect(() => {
    const channel = supabase
      .channel(`attendance-events-${sessionDate}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "attendance_events" },
        () => void qc.invalidateQueries({ queryKey: ["attendance_events"] }),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [qc, sessionDate]);

  const shown = all ? events : events.slice(0, SHOWN);

  return (
    <Card className="p-3" aria-label="Activity log">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
          </span>
          Activity
        </span>
        <span className="text-xs text-muted-foreground">
          {isError
            ? "not available yet"
            : isLoading
              ? "loading…"
              : events.length === 0
                ? "nothing recorded for this day"
                : `${events.length} thing${events.length === 1 ? "" : "s"} recorded · last at ${eventTime(events[0].created_at)}`}
        </span>
        <span className="ml-auto flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
          <Radio className="h-3 w-3" /> Live
        </span>
        {events.length > SHOWN && (
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setAll((v) => !v)}>
            {all ? "Show less" : `Show all ${events.length}`}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2"
          disabled={!events.length}
          onClick={() => downloadCSV(`attendance-log-${sessionDate}.csv`, eventsToCsvRows(events))}
        >
          <Download className="h-3.5 w-3.5" /> CSV
        </Button>
      </div>
      {isError && (
        <p className="mt-2 text-xs text-muted-foreground">
          The activity log isn't turned on yet: the database update that records it hasn't been
          applied.
        </p>
      )}
      {shown.length > 0 && (
        <ul
          className={cn(
            "mt-2 divide-y divide-border/60 text-sm",
            all && "max-h-96 overflow-y-auto",
          )}
        >
          {shown.map((e) => (
            <li key={e.id} className="flex items-center gap-3 py-1.5">
              <span className={cn("h-2 w-2 shrink-0 rounded-full", tone(e))} aria-hidden />
              <span className="w-24 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {eventTime(e.created_at)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{e.athlete_name || "Athlete"}</span>
                {" — "}
                <span>{describeEvent(e)}</span>
              </span>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                {describeSource(e)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
