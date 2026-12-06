// The numbers behind the Accountability Board: teams inside a class period compete on
// AVERAGE points per kid. Points come from attendance, lifts logged and beating your own
// last result, plus the coach's plus/minus on the team.
//
// Rules the coach chose (Nov 2026):
//   attendance  present +1 · late 0 · excused 0 · unexcused absence -1
//   lifts       +1 per lift logged, per kid          (added in the next piece)
//   metrics     +1 each time a kid beats their own last result, only for the metrics
//               picked for the season                  (added in the next piece)
//   coach       a plus/minus on a team, with a note; it joins the team's total, and the total
//               is divided by the number of kids on the team
import { addDays, easternToday, weekStartOf } from "@/lib/weigh-ins";

export type AttendanceLike = {
  athlete_id: string;
  session_date: string;
  present: boolean;
  status?: string | null;
};

/**
 * Points for one attendance record.
 * The table has both `present` and `status`, and older screens only wrote `present`, so a
 * row with present = false can still carry the default status "present". That is why the
 * rule is: excused or injured = 0, late = 0, otherwise present = +1 and not present = -1.
 */
export function attendancePoints(row: AttendanceLike): number {
  const status = (row.status ?? "").toLowerCase();
  if (status === "excused" || status === "injured") return 0;
  if (status === "late") return 0;
  return row.present ? 1 : -1;
}

export type DateRange = { from: string; to: string };

export type BoardView = "season" | "week" | "today";

/** The days a board view covers, never starting before the season does. */
export function viewRange(view: BoardView, seasonStart: string, today: string): DateRange {
  const from = view === "today" ? today : view === "week" ? weekStartOf(today) : seasonStart;
  return { from: from < seasonStart ? seasonStart : from, to: today };
}

/** Attendance points per kid inside a date range. */
export function attendancePointsByAthlete(
  rows: AttendanceLike[],
  athleteIds: Iterable<string>,
  range: DateRange,
): Map<string, number> {
  const ids = new Set(athleteIds);
  const out = new Map<string, number>();
  for (const id of ids) out.set(id, 0);
  for (const r of rows) {
    if (!ids.has(r.athlete_id)) continue;
    if (r.session_date < range.from || r.session_date > range.to) continue;
    out.set(r.athlete_id, (out.get(r.athlete_id) ?? 0) + attendancePoints(r));
  }
  return out;
}

export type Adjustment = {
  team_id: string;
  /** Empty for a plus/minus given to the whole team. */
  athlete_id?: string | null;
  points: number;
  created_at: string;
  voided_at: string | null;
};

/**
 * Coach plus/minus given to a WHOLE team inside a date range (Eastern days). Points given
 * to one kid are counted by adjustmentsByAthlete instead, so nothing is counted twice.
 * Voided ones are ignored.
 */
export function adjustmentsByTeam(
  adjustments: Adjustment[],
  range: DateRange,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of adjustments) {
    if (a.voided_at || a.athlete_id) continue;
    const day = easternToday(new Date(a.created_at));
    if (day < range.from || day > range.to) continue;
    out.set(a.team_id, (out.get(a.team_id) ?? 0) + a.points);
  }
  return out;
}

/** Points the coach gave or took for one kid inside a date range. They count in the kid's team. */
export function adjustmentsByAthlete(
  adjustments: Adjustment[],
  range: DateRange,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of adjustments) {
    if (a.voided_at || !a.athlete_id) continue;
    const day = easternToday(new Date(a.created_at));
    if (day < range.from || day > range.to) continue;
    out.set(a.athlete_id, (out.get(a.athlete_id) ?? 0) + a.points);
  }
  return out;
}

export type TeamScore = {
  kidPoints: number;
  coachPoints: number;
  total: number;
  kidCount: number;
  /** Average points per kid. Null for a team with no kids. */
  avg: number | null;
};

/** A team's score: kids' points plus the coach plus/minus, divided by the kids on the team. */
export function teamScore(kidPoints: number[], coachPoints: number, kidCount: number): TeamScore {
  const kids = kidPoints.reduce((s, n) => s + n, 0);
  const total = kids + coachPoints;
  return {
    kidPoints: kids,
    coachPoints,
    total,
    kidCount,
    avg: kidCount > 0 ? total / kidCount : null,
  };
}

/**
 * Ranks teams by average, best first. Teams with the same average share a rank (1, 1, 3),
 * and teams with no kids go last with no rank. Only rank 1 is "winning".
 */
export function rankTeams<T extends { avg: number | null; name: string }>(
  teams: T[],
): (T & { rank: number | null })[] {
  const withKids = teams
    .filter((t) => t.avg != null)
    .sort((a, b) => b.avg! - a.avg! || a.name.localeCompare(b.name));
  const out: (T & { rank: number | null })[] = [];
  withKids.forEach((t, i) => {
    const prev = out[i - 1];
    const rank = prev && prev.avg === t.avg ? prev.rank : i + 1;
    out.push({ ...t, rank });
  });
  for (const t of teams.filter((x) => x.avg == null).sort((a, b) => a.name.localeCompare(b.name))) {
    out.push({ ...t, rank: null });
  }
  return out;
}

export function formatPoints(n: number): string {
  if (n === 0) return "0";
  return n > 0 ? `+${n}` : `−${Math.abs(n)}`;
}

/** One decimal, like the board shows ("12.8"). A blank for a team with no kids. */
export function formatAvg(avg: number | null): string {
  if (avg == null) return "—";
  // Round half away from zero, so -0.25 reads -0.3 (Math.round would give -0.2).
  const r = (Math.sign(avg) * Math.round(Math.abs(avg) * 10)) / 10;
  return r.toFixed(1);
}

/** The class periods in the roster, in a natural order (1st, 2nd, ... 10th). */
export function classPeriods(athletes: { class_period: string | null }[]): string[] {
  const set = new Set<string>();
  for (const a of athletes) {
    const p = (a.class_period ?? "").trim();
    if (p) set.add(p);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Monday of the current week and the Mondays around it, for the racks-this-week screen. */
export function thisWeekStart(today: string): string {
  return weekStartOf(today);
}
export function weekLabelStarts(today: string, back = 3): string[] {
  const current = weekStartOf(today);
  return Array.from({ length: back + 1 }, (_, i) => addDays(current, -7 * i));
}

export type TeamStanding = {
  teamId: string;
  name: string;
  classPeriod: string;
  color: string | null;
  kidCount: number;
  avg: number | null;
  /** 1 = leading its class period. Null for a team with no kids. */
  rank: number | null;
};

/** Every team's average and rank inside its class period, for one season and date range. */
export function seasonStandings(args: {
  seasonId: string;
  teams: {
    id: string;
    name: string;
    class_period: string;
    color: string | null;
    season_id: string;
  }[];
  teamAthletes: { team_id: string; athlete_id: string; season_id: string }[];
  attendance: AttendanceLike[];
  adjustments: (Adjustment & { season_id: string })[];
  range: DateRange;
}): TeamStanding[] {
  const { seasonId, range } = args;
  const teams = args.teams.filter((t) => t.season_id === seasonId);
  const links = args.teamAthletes.filter((l) => l.season_id === seasonId);
  const seasonAdj = args.adjustments.filter((a) => a.season_id === seasonId);
  const att = attendancePointsByAthlete(
    args.attendance,
    links.map((l) => l.athlete_id),
    range,
  );
  const coach = adjustmentsByTeam(seasonAdj, range);
  const awards = adjustmentsByAthlete(seasonAdj, range);

  const scored = teams.map((t) => {
    const kids = links.filter((l) => l.team_id === t.id).map((l) => l.athlete_id);
    const kidPoints = kids.map((id) => (att.get(id) ?? 0) + (awards.get(id) ?? 0));
    const score = teamScore(kidPoints, coach.get(t.id) ?? 0, kids.length);
    return { team: t, name: t.name, avg: score.avg, kidCount: kids.length };
  });

  const periods = Array.from(new Set(scored.map((s) => s.team.class_period)));
  const out: TeamStanding[] = [];
  for (const period of periods) {
    const ranked = rankTeams(scored.filter((s) => s.team.class_period === period));
    for (const r of ranked) {
      out.push({
        teamId: r.team.id,
        name: r.team.name,
        classPeriod: period,
        color: r.team.color,
        kidCount: r.kidCount,
        avg: r.avg,
        rank: r.rank,
      });
    }
  }
  return out;
}
