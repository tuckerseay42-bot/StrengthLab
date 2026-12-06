// The numbers on the Today page: who is here, who has not weighed in, this week's new PRs, and
// which programs are running. Everything reads data the hub already has; nothing is written.
import { addDays } from "@/lib/weigh-ins";

// ---- attendance ------------------------------------------------------------------------------
export type AttendanceBucket = "present" | "late" | "excused" | "absent";

type AttRow = {
  athlete_id: string;
  session_date: string;
  present: boolean;
  status?: string | null;
};

/** Which box a day's attendance record goes in. Late counts as here; excused is out with a reason. */
export function attendanceBucket(row: Pick<AttRow, "present" | "status">): AttendanceBucket {
  const status = (row.status ?? "").toLowerCase();
  if (status === "excused" || status === "injured") return "excused";
  if (status === "late") return "late";
  return row.present ? "present" : "absent";
}

export type AttendanceToday = {
  total: number;
  present: number;
  late: number;
  excused: number;
  absent: number;
  /** On the roster but not marked either way yet. */
  unmarked: number;
  /** Here today: present plus late. */
  checkedIn: number;
};

export function attendanceToday(
  roster: { id: string }[],
  rows: AttRow[],
  today: string,
): AttendanceToday {
  const ids = new Set(roster.map((a) => a.id));
  const byKid = new Map<string, AttendanceBucket>();
  for (const r of rows) {
    if (r.session_date !== today || !ids.has(r.athlete_id)) continue;
    byKid.set(r.athlete_id, attendanceBucket(r));
  }
  const out: AttendanceToday = {
    total: roster.length,
    present: 0,
    late: 0,
    excused: 0,
    absent: 0,
    unmarked: 0,
    checkedIn: 0,
  };
  for (const a of roster) {
    const b = byKid.get(a.id);
    if (!b) out.unmarked += 1;
    else out[b] += 1;
  }
  out.checkedIn = out.present + out.late;
  return out;
}

// ---- weight ---------------------------------------------------------------------------------
/** Kids with no weigh-in on any day from the start of this week through today. */
export function notWeighedThisWeek<T extends { id: string }>(
  roster: T[],
  weighIns: { athlete_id: string; log_date: string }[],
  weekStart: string,
  today: string,
): T[] {
  const weighed = new Set<string>();
  for (const w of weighIns) {
    if (w.log_date >= weekStart && w.log_date <= today) weighed.add(w.athlete_id);
  }
  return roster.filter((a) => !weighed.has(a.id));
}

// ---- PRs --------------------------------------------------------------------------------------
export type PrItem = {
  athleteId: string;
  label: string;
  value: number;
  unit: string;
  /** How much better than the athlete's previous best (always positive). */
  improvement: number;
  date: string;
  lowerIsBetter: boolean;
};

type TestLike = { athlete_id: string; test_type: string; value: number; test_date: string };
type LiftLike = {
  athlete_id: string;
  exercise: string;
  load: number | null;
  reps: number | null;
  lift_date: string;
};

/**
 * Results inside the window that beat everything the athlete had before. A first-ever result is
 * not a PR (there was nothing to beat). Same-day attempts count as one result, the best of the day.
 */
export function weeklyPrs(args: {
  tests: TestLike[];
  lifts: LiftLike[];
  athleteIds: Set<string>;
  from: string;
  to: string;
  testMeta: (testType: string) => { label: string; unit: string; lowerIsBetter: boolean };
}): PrItem[] {
  const { tests, lifts, athleteIds, from, to, testMeta } = args;
  const out: PrItem[] = [];

  const scan = (
    series: Map<string, { date: string; value: number }[]>,
    describe: (key: string) => {
      athleteId: string;
      label: string;
      unit: string;
      lowerIsBetter: boolean;
    },
  ) => {
    for (const [key, points] of series) {
      const d = describe(key);
      // Best of each day, oldest first.
      const perDay = new Map<string, number>();
      for (const p of points) {
        const cur = perDay.get(p.date);
        if (cur == null || (d.lowerIsBetter ? p.value < cur : p.value > cur))
          perDay.set(p.date, p.value);
      }
      const days = Array.from(perDay.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      let best: number | null = null;
      for (const [date, value] of days) {
        if (best != null && (d.lowerIsBetter ? value < best : value > best)) {
          if (date >= from && date <= to) {
            out.push({
              athleteId: d.athleteId,
              label: d.label,
              value,
              unit: d.unit,
              improvement: Math.abs(value - best),
              date,
              lowerIsBetter: d.lowerIsBetter,
            });
          }
        }
        if (best == null || (d.lowerIsBetter ? value < best : value > best)) best = value;
      }
    }
  };

  const testSeries = new Map<string, { date: string; value: number }[]>();
  for (const t of tests) {
    if (!athleteIds.has(t.athlete_id)) continue;
    const key = `${t.athlete_id}|${t.test_type}`;
    const list = testSeries.get(key) ?? [];
    list.push({ date: t.test_date, value: Number(t.value) });
    testSeries.set(key, list);
  }
  scan(testSeries, (key) => {
    const [athleteId, testType] = key.split("|");
    const m = testMeta(testType);
    return { athleteId, label: m.label, unit: m.unit, lowerIsBetter: m.lowerIsBetter };
  });

  // Lifts: best load for the same exercise and the same number of reps (1 to 5).
  const liftSeries = new Map<string, { date: string; value: number }[]>();
  for (const l of lifts) {
    if (!athleteIds.has(l.athlete_id) || l.load == null || !l.reps || l.reps < 1 || l.reps > 5)
      continue;
    const key = `${l.athlete_id}|${l.exercise.trim()}|${l.reps}`;
    const list = liftSeries.get(key) ?? [];
    list.push({ date: l.lift_date, value: Number(l.load) });
    liftSeries.set(key, list);
  }
  scan(liftSeries, (key) => {
    const [athleteId, exercise, reps] = key.split("|");
    return {
      athleteId,
      label: Number(reps) > 1 ? `${exercise} ${reps}RM` : exercise,
      unit: "lb",
      lowerIsBetter: false,
    };
  });

  return out.sort((a, b) => b.date.localeCompare(a.date) || b.improvement - a.improvement);
}

// ---- programs --------------------------------------------------------------------------------
/** Which week of a program a kid is in today (1 = the week they started), or null with no start date. */
export function programWeek(
  startDate: string | null | undefined,
  today: string,
  weeks: number | null | undefined,
): number | null {
  if (!startDate || startDate > today) return null;
  let n = 0;
  let d = startDate;
  while (addDays(d, 7) <= today && n < 400) {
    d = addDays(d, 7);
    n += 1;
  }
  const week = n + 1;
  return weeks && weeks > 0 ? Math.min(week, weeks) : week;
}

export type RunningProgram = {
  programId: string;
  name: string;
  kids: number;
  minWeek: number | null;
  maxWeek: number | null;
};

/** Programs the roster is on today, with how many kids and which week(s) they are in. */
export function runningPrograms(
  roster: { program_id: string | null; program_start_date: string | null }[],
  programs: { id: string; name: string; weeks: number | null }[],
  today: string,
): RunningProgram[] {
  const byId = new Map(programs.map((p) => [p.id, p]));
  const out = new Map<string, RunningProgram>();
  for (const a of roster) {
    if (!a.program_id) continue;
    const p = byId.get(a.program_id);
    if (!p) continue;
    const week = programWeek(a.program_start_date, today, p.weeks);
    const cur = out.get(p.id) ?? {
      programId: p.id,
      name: p.name,
      kids: 0,
      minWeek: null,
      maxWeek: null,
    };
    cur.kids += 1;
    if (week != null) {
      cur.minWeek = cur.minWeek == null ? week : Math.min(cur.minWeek, week);
      cur.maxWeek = cur.maxWeek == null ? week : Math.max(cur.maxWeek, week);
    }
    out.set(p.id, cur);
  }
  return Array.from(out.values()).sort((a, b) => b.kids - a.kids || a.name.localeCompare(b.name));
}

export function weekText(p: Pick<RunningProgram, "minWeek" | "maxWeek">): string {
  if (p.minWeek == null || p.maxWeek == null) return "";
  return p.minWeek === p.maxWeek ? `Week ${p.minWeek}` : `Weeks ${p.minWeek}–${p.maxWeek}`;
}
