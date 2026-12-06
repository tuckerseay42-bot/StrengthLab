import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  acctAdjustmentsQO,
  acctSeasonsQO,
  acctTeamAthletesQO,
  acctTeamsQO,
  athleteDisplayName,
  athleteTeamsQO,
  athletesQO,
  attendanceQO,
  liftsQO,
  programsQO,
  teamsQO,
  testsQO,
  weighInsQO,
  workoutAssignmentsQO,
  workoutsQO,
} from "@/lib/queries";
import { emptyFilters, filterAthletes } from "@/components/filters";
import { ProgramIssueTag } from "@/components/program-issue-tag";
import { TEAM_COLORS } from "@/components/accountability-dialogs";
import { useActiveTeamId } from "@/hooks/use-active-team";
import { useActivePeriod } from "@/hooks/use-active-period";
import { testTypeMeta } from "@/lib/domain";
import { easternToday, weekStartOf } from "@/lib/weigh-ins";
import { isChecked, programIssues } from "@/lib/program-check";
import { formatAvg, seasonStandings, viewRange } from "@/lib/accountability";
import { formatDelta, formatValue } from "@/lib/metric-grid";
import {
  attendanceToday,
  notWeighedThisWeek,
  runningPrograms,
  weekText,
  weeklyPrs,
} from "@/lib/today";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/today")({
  head: () => ({ meta: [{ title: "Today — Catamounts Strength" }] }),
  component: TodayPage,
});

function Tile({
  label,
  value,
  sub,
  tone,
  children,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "red" | "alert";
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border bg-card p-4",
        tone === "red" && "border-primary/70 bg-primary/10",
      )}
    >
      <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
        {label}
      </div>
      <div
        className={cn(
          "mt-1 font-display text-5xl font-extrabold leading-none tabular-nums",
          tone === "alert" && "text-red-500",
        )}
      >
        {value}
      </div>
      {sub && <div className="mt-1.5 text-sm text-muted-foreground">{sub}</div>}
      {children}
    </div>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
          {title}
        </h2>
        {action && <div className="ml-auto text-xs">{action}</div>}
      </div>
      {children}
    </section>
  );
}

const Row = ({ children }: { children: React.ReactNode }) => (
  <div className="flex items-center gap-2 border-t border-border/60 py-1.5 first:border-t-0">
    {children}
  </div>
);

function TodayPage() {
  const today = easternToday();
  const weekStart = weekStartOf(today);
  const [activeTeamId] = useActiveTeamId();
  const [activePeriod] = useActivePeriod();

  const { data: athletes = [] } = useQuery(athletesQO);
  const { data: athleteTeams = [] } = useQuery(athleteTeamsQO);
  const { data: teams = [] } = useQuery(teamsQO);
  const { data: attendance = [] } = useQuery(attendanceQO);
  const { data: weighIns = [] } = useQuery(weighInsQO);
  const { data: tests = [] } = useQuery(testsQO);
  const { data: lifts = [] } = useQuery(liftsQO);
  const { data: programs = [] } = useQuery(programsQO);
  const { data: assignments = [] } = useQuery(workoutAssignmentsQO);
  const { data: workouts = [] } = useQuery(workoutsQO);
  const { data: seasons = [] } = useQuery(acctSeasonsQO);
  const { data: acctTeams = [] } = useQuery(acctTeamsQO);
  const { data: acctLinks = [] } = useQuery(acctTeamAthletesQO);
  const { data: acctAdjustments = [] } = useQuery(acctAdjustmentsQO);

  const teamsByAthlete = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const row of athleteTeams) {
      if (!row.athlete_id || !row.team_id) continue;
      const set = m.get(row.athlete_id) ?? new Set<string>();
      set.add(row.team_id);
      m.set(row.athlete_id, set);
    }
    return m;
  }, [athleteTeams]);

  // Who the page is about: active kids, narrowed by the team and class period pickers.
  const roster = useMemo(
    () =>
      filterAthletes(
        athletes.filter((a) => isChecked(a)),
        emptyFilters,
        activeTeamId,
        teamsByAthlete,
        activePeriod,
      ),
    [athletes, activeTeamId, teamsByAthlete, activePeriod],
  );
  const rosterIds = useMemo(() => new Set(roster.map((a) => a.id)), [roster]);
  const nameOf = useMemo(
    () => new Map(athletes.map((a) => [a.id, athleteDisplayName(a)])),
    [athletes],
  );
  const teamName = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);

  const att = useMemo(
    () => attendanceToday(roster, attendance, today),
    [roster, attendance, today],
  );
  const notWeighed = useMemo(
    () => notWeighedThisWeek(roster, weighIns, weekStart, today),
    [roster, weighIns, weekStart, today],
  );
  const issues = useMemo(
    () => programIssues(roster, programs, teamName, teamsByAthlete),
    [roster, programs, teamName, teamsByAthlete],
  );
  const issueRows = useMemo(
    () =>
      roster
        .filter((a) => issues.has(a.id))
        .sort((a, b) => athleteDisplayName(a).localeCompare(athleteDisplayName(b))),
    [roster, issues],
  );
  const noProgram = issueRows.filter((a) => issues.get(a.id)?.kind === "no_program").length;

  const prs = useMemo(
    () =>
      weeklyPrs({
        tests,
        lifts,
        athleteIds: rosterIds,
        from: weekStart,
        to: today,
        testMeta: testTypeMeta,
      }),
    [tests, lifts, rosterIds, weekStart, today],
  );

  // Workouts: ones scheduled for today, plus the programs the roster is running.
  const workoutName = useMemo(() => new Map(workouts.map((w) => [w.id, w.name])), [workouts]);
  const scheduled = useMemo(() => {
    const rows: { id: string; name: string; who: string; kids: number }[] = [];
    for (const a of assignments) {
      if (a.scheduled_date !== today) continue;
      let kids = 0;
      let who = "";
      if (a.athlete_id) {
        kids = rosterIds.has(a.athlete_id) ? 1 : 0;
        who = nameOf.get(a.athlete_id) ?? "one athlete";
      } else if (a.team_id) {
        kids = roster.filter(
          (k) => k.team_id === a.team_id || (teamsByAthlete.get(k.id)?.has(a.team_id!) ?? false),
        ).length;
        who = teamName.get(a.team_id) ?? "a team";
      } else {
        kids = roster.length;
        who = "everyone";
      }
      if (kids > 0)
        rows.push({ id: a.id, name: workoutName.get(a.workout_id) ?? "Workout", who, kids });
    }
    return rows;
  }, [assignments, today, rosterIds, roster, nameOf, teamName, teamsByAthlete, workoutName]);
  const running = useMemo(
    () => runningPrograms(roster, programs, today),
    [roster, programs, today],
  );

  // Accountability: leaders of the picked class period (or the leader of each period).
  const season = seasons.find((s) => !s.ended_at) ?? null;
  const standings = useMemo(() => {
    if (!season) return [];
    return seasonStandings({
      seasonId: season.id,
      teams: acctTeams,
      teamAthletes: acctLinks,
      attendance,
      adjustments: acctAdjustments,
      range: viewRange("season", season.start_date, today),
    });
  }, [season, acctTeams, acctLinks, attendance, acctAdjustments, today]);
  const periodNorm = (activePeriod ?? "").trim().toLowerCase();
  const standingsShown = useMemo(() => {
    const inPeriod = periodNorm
      ? standings.filter((s) => s.classPeriod.trim().toLowerCase() === periodNorm)
      : standings.filter((s) => s.rank === 1);
    return inPeriod.sort(
      (a, b) =>
        a.classPeriod.localeCompare(b.classPeriod, undefined, { numeric: true }) ||
        (a.rank ?? 99) - (b.rank ?? 99),
    );
  }, [standings, periodNorm]);

  const scope = [
    activePeriod ? `${activePeriod} period` : null,
    activeTeamId ? teamName.get(activeTeamId) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const longDate = new Date(`${today}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  const workoutCount = scheduled.length + running.length;

  return (
    <div>
      <div className="mb-5">
        <h1 className="font-display text-4xl font-extrabold uppercase tracking-tight sm:text-5xl">
          Today
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {longDate}
          {scope ? ` · ${scope}` : " · everyone"}
        </p>
      </div>

      <div className="mb-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          tone="red"
          label="Checked in"
          value={
            <>
              {att.checkedIn}{" "}
              <span className="text-xl font-bold text-muted-foreground">of {att.total}</span>
            </>
          }
          sub={att.unmarked ? `${att.unmarked} not marked yet` : "everyone is marked"}
        >
          <Link
            to="/attendance"
            className="mt-3 inline-block rounded-lg bg-primary px-4 py-2 text-sm font-extrabold text-primary-foreground hover:opacity-90"
          >
            Open check-in board
          </Link>
        </Tile>
        <Tile
          label="Not weighed this week"
          value={notWeighed.length}
          sub={notWeighed.length ? "listed below" : "everyone has weighed in"}
        />
        <Tile
          label="Workouts today"
          value={workoutCount}
          sub={
            [...scheduled.map((s) => s.name), ...running.map((r) => r.name)]
              .slice(0, 2)
              .join(" · ") || "nothing scheduled"
          }
        />
        <Tile
          tone={issueRows.length ? "alert" : undefined}
          label="Needs attention"
          value={issueRows.length}
          sub={
            issueRows.length
              ? `${noProgram} with no program · ${issueRows.length - noProgram} on another team's program`
              : "every program looks right"
          }
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
        <Panel
          title="Attendance today"
          action={
            <Link to="/attendance" className="text-primary hover:underline">
              Open board
            </Link>
          }
        >
          <div className="grid grid-cols-4 gap-2">
            {[
              { n: att.present, l: "Present", c: "text-emerald-500" },
              { n: att.late, l: "Late", c: "text-amber-500" },
              { n: att.excused, l: "Excused", c: "text-sky-500" },
              { n: att.absent, l: "Absent", c: "text-red-500" },
            ].map((b) => (
              <div key={b.l} className="rounded-lg bg-muted/50 p-2.5 text-center">
                <div className={cn("font-display text-3xl font-extrabold tabular-nums", b.c)}>
                  {b.n}
                </div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {b.l}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {att.unmarked ? `${att.unmarked} not marked yet. ` : ""}Tap a kid on the check-in board
            to mark late, excused or weigh in.
          </p>
        </Panel>

        <Panel
          title="Needs attention"
          action={
            issueRows.length > 0 && (
              <Link
                to="/athletes"
                search={{ check: "attention" }}
                className="text-primary hover:underline"
              >
                See all {issueRows.length}
              </Link>
            )
          }
        >
          {issueRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Every active kid has a program that matches their team.
            </p>
          ) : (
            issueRows.slice(0, 5).map((a) => (
              <Row key={a.id}>
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {athleteDisplayName(a)}
                </span>
                <ProgramIssueTag issue={issues.get(a.id)!} />
              </Row>
            ))
          )}
          {issueRows.length > 5 && (
            <p className="mt-1 text-xs text-muted-foreground">+ {issueRows.length - 5} more</p>
          )}
        </Panel>

        <Panel title="New PRs this week">
          {prs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No new PRs yet this week.</p>
          ) : (
            prs.slice(0, 6).map((p, i) => (
              <Row key={`${p.athleteId}-${p.label}-${i}`}>
                <span className="min-w-0 flex-1 truncate">
                  <b>{nameOf.get(p.athleteId) ?? "Athlete"}</b>{" "}
                  <span className="text-muted-foreground">{p.label}</span>
                </span>
                <span className="font-bold tabular-nums text-emerald-500">
                  {formatValue(p.value, p.unit)}{" "}
                  <span className="text-xs">
                    {formatDelta(p.lowerIsBetter ? -p.improvement : p.improvement, p.unit)}
                  </span>
                </span>
              </Row>
            ))
          )}
        </Panel>

        <Panel
          title="Today's workouts"
          action={
            <Link to="/training/assigned" className="text-primary hover:underline">
              Schedule
            </Link>
          }
        >
          {workoutCount === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing is scheduled for today and no kid is on a program. Use the Schedule page to
              put a workout on a day.
            </p>
          ) : (
            <>
              {scheduled.map((s) => (
                <Row key={s.id}>
                  <span className="min-w-0 flex-1 truncate">
                    <b>{s.name}</b> <span className="text-muted-foreground">for {s.who}</span>
                  </span>
                  <span className="font-bold tabular-nums">
                    {s.kids} kid{s.kids === 1 ? "" : "s"}
                  </span>
                </Row>
              ))}
              {running.map((r) => (
                <Row key={r.programId}>
                  <span className="min-w-0 flex-1 truncate">
                    <b>{r.name}</b> <span className="text-muted-foreground">{weekText(r)}</span>
                  </span>
                  <span className="font-bold tabular-nums">
                    {r.kids} kid{r.kids === 1 ? "" : "s"}
                  </span>
                </Row>
              ))}
            </>
          )}
        </Panel>

        <Panel
          title="Not weighed this week"
          action={
            <Link to="/weight" className="text-primary hover:underline">
              Weight
            </Link>
          }
        >
          {notWeighed.length === 0 ? (
            <p className="text-sm text-muted-foreground">Everyone has weighed in this week.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {notWeighed.slice(0, 14).map((a) => (
                <span key={a.id} className="rounded-full bg-muted px-3 py-1 text-sm">
                  {athleteDisplayName(a)}
                </span>
              ))}
              {notWeighed.length > 14 && (
                <span className="px-1 py-1 text-sm text-muted-foreground">
                  + {notWeighed.length - 14} more
                </span>
              )}
            </div>
          )}
        </Panel>

        <Panel
          title={activePeriod ? `Accountability · ${activePeriod}` : "Accountability"}
          action={
            <Link to="/accountability" className="text-primary hover:underline">
              Open board
            </Link>
          }
        >
          {!season ? (
            <p className="text-sm text-muted-foreground">No season is running.</p>
          ) : standingsShown.length === 0 ? (
            <p className="text-sm text-muted-foreground">No teams yet for this class period.</p>
          ) : (
            standingsShown.map((t) => (
              <Row key={t.teamId}>
                <span
                  className="h-3 w-3 shrink-0 rounded-full"
                  style={{ background: TEAM_COLORS[t.color ?? ""]?.hex ?? "#64748b" }}
                />
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {t.rank ?? "–"} {t.name}
                  {!activePeriod && (
                    <span className="font-normal text-muted-foreground"> · {t.classPeriod}</span>
                  )}
                </span>
                <span className="font-display text-xl font-extrabold tabular-nums">
                  {formatAvg(t.avg)}
                </span>
              </Row>
            ))
          )}
          {season && (
            <p className="mt-1 text-xs text-muted-foreground">
              Average points per kid, {season.name}.
            </p>
          )}
        </Panel>
      </div>
    </div>
  );
}
