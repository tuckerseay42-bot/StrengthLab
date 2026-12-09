// The attendance board's activity log: one line per thing that happened, with the time. The events
// are recorded by the database (see supabase/migrations/20261209120000_attendance_activity_log.sql);
// this turns them into words and times for the status bar and the download.

export type AttendanceEvent = {
  id: string;
  organization_id: string;
  athlete_id: string | null;
  athlete_name: string;
  session_date: string;
  kind: "status" | "removed" | "reopened" | "weigh_in" | "weigh_in_changed" | "weigh_in_removed";
  from_status: string | null;
  to_status: string | null;
  weight: number | null;
  from_weight: number | null;
  source: string;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string;
};

const TZ = "America/New_York";

/** "2:14:07 PM", Eastern time, the school's clock (the same day rule as weigh-ins). */
export function eventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(d);
}

/** "Dec 9, 2:14:07 PM" for a log that spans more than one day. */
export function eventDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    month: "short",
    day: "numeric",
  }).format(d);
  return `${day}, ${eventTime(iso)}`;
}

const lb = (n: number | null | undefined) =>
  n == null ? "" : `${Number(n).toFixed(1).replace(/\.0$/, "")} lb`;

/** What happened, in plain words. */
export function describeEvent(e: AttendanceEvent): string {
  switch (e.kind) {
    case "status": {
      switch (e.to_status) {
        case "present":
          return e.from_status === "late" || e.from_status === "excused"
            ? `Marked present (was ${e.from_status})`
            : e.from_status === "absent"
              ? "Marked present (was absent)"
              : "Checked in";
        case "late":
          return "Marked late";
        case "excused":
          return "Marked excused";
        case "absent":
          return e.from_status && e.from_status !== "absent"
            ? `Marked absent (was ${e.from_status})`
            : "Marked absent";
        default:
          return "Attendance changed";
      }
    }
    case "removed":
      return `Cleared (was ${e.from_status ?? "marked"})`;
    case "reopened":
      return "Put back on the kiosk check-in list";
    case "weigh_in":
      return `Weighed in: ${lb(e.weight)}`;
    case "weigh_in_changed":
      return `Weight corrected: ${lb(e.from_weight)} to ${lb(e.weight)}`;
    case "weigh_in_removed":
      return `Weigh-in deleted (${lb(e.weight)})`;
    default:
      return "Changed";
  }
}

/** Where it came from: a coach's name, or the kiosk. */
export function describeSource(e: AttendanceEvent): string {
  if (e.source === "kiosk") return "at the kiosk";
  if (e.source === "import") return e.actor_name ? `import by ${e.actor_name}` : "import";
  return e.actor_name ? `by ${e.actor_name}` : "by a coach";
}

/** Newest first. Same-second events keep their recorded order. */
export function newestFirst(events: AttendanceEvent[]): AttendanceEvent[] {
  return [...events].sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
  );
}

/** The rows for the downloaded file, oldest first so it reads like the day happened. */
export function eventsToCsvRows(events: AttendanceEvent[]): Record<string, unknown>[] {
  return [...events]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((e) => ({
      date: e.session_date,
      time: eventTime(e.created_at),
      athlete: e.athlete_name,
      what_happened: describeEvent(e),
      from: e.from_status ?? "",
      to: e.to_status ?? "",
      weight_lb: e.weight ?? "",
      by: e.source === "kiosk" ? "kiosk" : (e.actor_name ?? ""),
      source: e.source,
    }));
}
