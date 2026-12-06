import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Minus, Plus, Trophy, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  acctAdjustmentsQO,
  acctRackAthletesQO,
  acctRacksQO,
  acctSeasonsQO,
  acctTeamAthletesQO,
  acctTeamsQO,
  athleteDisplayName,
  athletesQO,
  attendanceQO,
  type AcctAdjustment,
  type AcctSeason,
  type AcctTeam,
  type Athlete,
} from "@/lib/queries";
import { useMyPermissions } from "@/hooks/use-permissions";
import { getScopedIds } from "@/lib/scoped-insert";
import { toUserMessage } from "@/lib/db-errors";
import { easternToday } from "@/lib/weigh-ins";
import { useActivePeriod } from "@/hooks/use-active-period";
import { normPeriod } from "@/lib/class-period-clear";
import {
  adjustmentsByAthlete,
  adjustmentsByTeam,
  attendancePointsByAthlete,
  classPeriods,
  formatAvg,
  formatPoints,
  rankTeams,
  teamScore,
  thisWeekStart,
  viewRange,
  type BoardView,
} from "@/lib/accountability";
import { PageHeader, EmptyState } from "@/components/page-header";
import {
  AdjustDialog,
  type AdjustTarget,
  RacksDialog,
  TEAM_COLORS,
  TeamsDialog,
  addAdjustment,
} from "@/components/accountability-dialogs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/accountability")({
  head: () => ({
    meta: [
      { title: "Accountability Board — Catamounts Strength" },
      {
        name: "description",
        content:
          "Teams inside each class period compete on average points per kid: attendance, lifts, and your plus/minus.",
      },
    ],
  }),
  component: AccountabilityPage,
});

const VIEWS: { value: BoardView; label: string }[] = [
  { value: "season", label: "Season" },
  { value: "week", label: "This week" },
  { value: "today", label: "Today" },
];

function pointsClass(n: number) {
  return n > 0 ? "text-emerald-500" : n < 0 ? "text-red-500" : "text-muted-foreground";
}

function AccountabilityPage() {
  const qc = useQueryClient();
  const { data: perms, isLoading: permsLoading } = useMyPermissions();
  const roles = perms?.roles ?? [];
  const canView = roles.some((r) =>
    ["owner", "administrator", "admin", "coach", "assistant_coach", "sport_coach"].includes(r),
  );
  const isOwner = roles.includes("owner");

  const { data: athletes = [] } = useQuery(athletesQO);
  const { data: attendance = [] } = useQuery(attendanceQO);
  const {
    data: seasons = [],
    isLoading: seasonsLoading,
    isError: seasonsError,
  } = useQuery(acctSeasonsQO);
  const { data: teams = [] } = useQuery(acctTeamsQO);
  const { data: teamAthletes = [] } = useQuery(acctTeamAthletesQO);
  const { data: racks = [] } = useQuery(acctRacksQO);
  const { data: rackAthletes = [] } = useQuery(acctRackAthletesQO);
  const { data: adjustments = [] } = useQuery(acctAdjustmentsQO);

  const season = seasons.find((s) => !s.ended_at) ?? null;
  const periods = useMemo(() => classPeriods(athletes), [athletes]);
  // The board shows one class period at a time. It follows the picker at the top of the page;
  // with "All periods" picked it keeps the last period chosen here (or the first one).
  const [globalPeriod, setGlobalPeriod] = useActivePeriod();
  const [periodPick, setPeriodPick] = useState<string>("");
  const fromTop = globalPeriod
    ? periods.find((p) => normPeriod(p) === normPeriod(globalPeriod))
    : undefined;
  const period = fromTop ?? (periods.includes(periodPick) ? periodPick : (periods[0] ?? ""));
  const [view, setView] = useState<BoardView>("season");

  const [teamsOpen, setTeamsOpen] = useState(false);
  const [racksOpen, setRacksOpen] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<AdjustTarget | null>(null);
  const [endOpen, setEndOpen] = useState(false);

  const today = easternToday();
  const weekStart = thisWeekStart(today);
  const athleteById = useMemo(() => new Map(athletes.map((a) => [a.id, a])), [athletes]);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["acct"] });

  const quick = useMutation({
    mutationFn: async ({ team, points }: { team: AcctTeam; points: number }) => {
      if (!season) throw new Error("There is no season running.");
      await addAdjustment(season.id, team.id, points, null);
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const undo = useMutation({
    mutationFn: async (adj: AcctAdjustment) => {
      const { data } = await supabase.auth.getUser();
      const { error } = await supabase
        .from("acct_point_adjustments" as never)
        .update({ voided_at: new Date().toISOString(), voided_by: data.user?.id ?? null } as never)
        .eq("id", adj.id);
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      toast.success("Undone");
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const endSeason = useMutation({
    mutationFn: async () => {
      if (!season) return;
      const { error } = await supabase
        .from("acct_seasons" as never)
        .update({ ended_at: new Date().toISOString() } as never)
        .eq("id", season.id);
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      setEndOpen(false);
      toast.success("Season ended. Its scores are kept.");
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  // Everything the cards need, for the chosen period and time view.
  const cards = useMemo(() => {
    if (!season) return [];
    const range = viewRange(view, season.start_date, today);
    const periodTeams = teams.filter((t) => t.season_id === season.id && t.class_period === period);
    const seasonLinks = teamAthletes.filter((ta) => ta.season_id === season.id);
    const attendancePts = attendancePointsByAthlete(
      attendance,
      seasonLinks.map((l) => l.athlete_id),
      range,
    );
    const seasonAdjustments = adjustments.filter((a) => a.season_id === season.id);
    const coach = adjustmentsByTeam(seasonAdjustments, range);
    const awards = adjustmentsByAthlete(seasonAdjustments, range);
    const built = periodTeams.map((team) => {
      const kids = seasonLinks
        .filter((l) => l.team_id === team.id)
        .map((l) => athleteById.get(l.athlete_id))
        .filter((a): a is Athlete => !!a);
      // A kid's points are attendance plus whatever the coach gave or took for them.
      const kidPts = new Map(
        kids.map((k) => [k.id, (attendancePts.get(k.id) ?? 0) + (awards.get(k.id) ?? 0)]),
      );
      const kidPoints = kids.map((k) => kidPts.get(k.id) ?? 0);
      const score = teamScore(kidPoints, coach.get(team.id) ?? 0, kids.length);
      const attendanceTotal = kids.reduce((s, k) => s + (attendancePts.get(k.id) ?? 0), 0);
      const awardsTotal = kids.reduce((s, k) => s + (awards.get(k.id) ?? 0), 0);
      const teamRacks = racks
        .filter((r) => r.team_id === team.id && r.week_start === weekStart)
        .sort((a, b) => a.rack_number - b.rack_number);
      const rackOf = new Map(
        rackAthletes
          .filter((ra) => ra.week_start === weekStart)
          .map((ra) => [ra.athlete_id, ra.rack_id]),
      );
      const groups = teamRacks.map((r) => ({
        id: r.id,
        label: `Rack ${r.rack_number}`,
        kids: kids.filter((k) => rackOf.get(k.id) === r.id),
      }));
      const placed = new Set(groups.flatMap((g) => g.kids.map((k) => k.id)));
      const noRack = kids.filter((k) => !placed.has(k.id));
      const history = adjustments.filter((a) => a.team_id === team.id && !a.voided_at).slice(0, 3);
      return {
        team,
        name: team.name,
        avg: score.avg,
        score,
        attendanceTotal,
        awardsTotal,
        kids,
        groups,
        noRack,
        kidPts,
        history,
        kidNames: new Map(kids.map((k) => [k.id, athleteDisplayName(k)])),
      };
    });
    return rankTeams(built);
  }, [
    season,
    view,
    today,
    teams,
    teamAthletes,
    attendance,
    adjustments,
    period,
    athleteById,
    racks,
    rackAthletes,
    weekStart,
  ]);

  if (permsLoading || seasonsLoading) {
    return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  }
  if (!canView) {
    return (
      <EmptyState
        icon={Trophy}
        title="Coaches only"
        description="Ask the owner to give you a coach role to see the Accountability Board."
      />
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Tracking"
        title="Accountability Board"
        description="Teams in each class period compete on average points per kid. Points come from attendance, lifts, and your plus/minus."
      />

      {seasonsError ? (
        <EmptyState
          icon={Trophy}
          title="The board isn't available yet"
          description="It arrives with the latest database update. Try again after the sync finishes."
        />
      ) : !season ? (
        <StartSeason isOwner={isOwner} onStarted={refresh} />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="rounded-md border bg-card px-3 py-1.5 text-sm font-medium">
              {season.name}
              <span className="ml-2 text-xs text-muted-foreground">since {season.start_date}</span>
            </span>
            <Select
              value={period}
              onValueChange={(v) => {
                setPeriodPick(v);
                setGlobalPeriod(v);
              }}
            >
              <SelectTrigger className="h-9 w-40">
                <SelectValue placeholder="Class period" />
              </SelectTrigger>
              <SelectContent>
                {periods.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p} period
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex rounded-lg border bg-card p-0.5">
              {VIEWS.map((v) => (
                <button
                  key={v.value}
                  type="button"
                  onClick={() => setView(v.value)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-sm",
                    view === v.value
                      ? "bg-primary font-semibold text-primary-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRacksOpen(true)}
              disabled={!period}
            >
              Racks this week
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setTeamsOpen(true)}
              disabled={!period}
            >
              Teams &amp; kids
            </Button>
            {isOwner && (
              <Button size="sm" className="ml-auto" onClick={() => setEndOpen(true)}>
                End season
              </Button>
            )}
          </div>

          {!periods.length ? (
            <EmptyState
              icon={Trophy}
              title="No class periods yet"
              description="Athletes need a class period (like 3rd) before they can be put on a team. Set it on each athlete."
            />
          ) : cards.length === 0 ? (
            <EmptyState
              icon={Trophy}
              title={`No teams in ${period} period yet`}
              description="Make a few teams, then put each kid on one."
              action={<Button onClick={() => setTeamsOpen(true)}>Teams &amp; kids</Button>}
            />
          ) : (
            <div className="grid items-start gap-3 lg:grid-cols-2">
              {cards.map((c) => (
                <TeamCard
                  key={c.team.id}
                  card={c}
                  view={view}
                  onQuick={(points) => quick.mutate({ team: c.team, points })}
                  onOther={() => setAdjustTarget({ team: c.team })}
                  onKid={(kid) => setAdjustTarget({ team: c.team, athlete: kid })}
                  onUndo={(a) => undo.mutate(a)}
                  busy={quick.isPending || undo.isPending}
                />
              ))}
            </div>
          )}
          <p className="mt-4 text-[11px] text-muted-foreground">
            Tap a kid’s name to give or take points for just them. Team score = (kids’ points + the
            team’s plus/minus) ÷ kids on the team, so a bigger team has no edge. Attendance: present
            +1, late 0, excused 0, unexcused absence −1. Lifts and beating your last result are
            added next.
          </p>

          <TeamsDialog
            open={teamsOpen}
            onOpenChange={setTeamsOpen}
            season={season}
            period={period}
            teams={teams}
            teamAthletes={teamAthletes}
            athletes={athletes}
          />
          <RacksDialog
            open={racksOpen}
            onOpenChange={setRacksOpen}
            weekStart={weekStart}
            period={period}
            teams={teams}
            teamAthletes={teamAthletes}
            racks={racks}
            rackAthletes={rackAthletes}
            athletes={athletes}
            season={season}
          />
          <AdjustDialog
            target={adjustTarget}
            season={season}
            open={!!adjustTarget}
            onOpenChange={(v) => !v && setAdjustTarget(null)}
          />
          <AlertDialog open={endOpen} onOpenChange={setEndOpen}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>End {season.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  The scores are kept. You can start a fresh season right after. Teams and kids
                  start over in the new season.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(e) => {
                    e.preventDefault();
                    endSeason.mutate();
                  }}
                  disabled={endSeason.isPending}
                >
                  {endSeason.isPending ? "Ending…" : "End season"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}

function StartSeason({ isOwner, onStarted }: { isOwner: boolean; onStarted: () => void }) {
  const [name, setName] = useState("");
  const [start, setStart] = useState(easternToday());
  const create = useMutation({
    mutationFn: async () => {
      const nm = name.trim();
      if (!nm) throw new Error("Give the season a name, like Fall Season 1.");
      const { organization_id, user_id } = await getScopedIds();
      const { error } = await supabase
        .from("acct_seasons" as never)
        .insert({ organization_id, name: nm, start_date: start, created_by: user_id } as never);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Season started");
      onStarted();
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });
  if (!isOwner) {
    return (
      <EmptyState
        icon={Trophy}
        title="No season is running"
        description="Only the owner can start a season. Ask them to start one, then you can run the teams."
      />
    );
  }
  return (
    <Card>
      <CardContent className="grid max-w-md gap-3 p-5">
        <div>
          <div className="text-lg font-semibold">Start a season</div>
          <p className="text-sm text-muted-foreground">
            A season is one competition. Points count from the start date, and each season keeps its
            own scores.
          </p>
        </div>
        <div>
          <Label>Name</Label>
          <Input
            className="mt-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Fall Season 1"
          />
        </div>
        <div>
          <Label>Start date</Label>
          <Input
            className="mt-1"
            type="date"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </div>
        <Button onClick={() => create.mutate()} disabled={create.isPending}>
          {create.isPending ? "Starting…" : "Start season"}
        </Button>
      </CardContent>
    </Card>
  );
}

type BoardCard = {
  team: AcctTeam;
  name: string;
  avg: number | null;
  rank: number | null;
  score: ReturnType<typeof teamScore>;
  attendanceTotal: number;
  /** Points the coach gave or took for kids on this team. */
  awardsTotal: number;
  kids: Athlete[];
  groups: { id: string; label: string; kids: Athlete[] }[];
  noRack: Athlete[];
  /** Each kid's points: attendance plus the coach's awards. */
  kidPts: Map<string, number>;
  history: AcctAdjustment[];
  kidNames: Map<string, string>;
};

function TeamCard({
  card,
  view,
  onQuick,
  onOther,
  onKid,
  onUndo,
  busy,
}: {
  card: BoardCard;
  view: BoardView;
  onQuick: (points: number) => void;
  onOther: () => void;
  onKid: (kid: Athlete) => void;
  onUndo: (a: AcctAdjustment) => void;
  busy: boolean;
}) {
  const color = TEAM_COLORS[card.team.color ?? ""]?.hex ?? "#64748b";
  const leading = card.rank === 1 && card.avg != null;
  const kidChip = (k: Athlete) => {
    const n = card.kidPts.get(k.id) ?? 0;
    return (
      <button
        type="button"
        key={k.id}
        onClick={() => onKid(k)}
        aria-label={`Give or take points for ${athleteDisplayName(k)}`}
        title="Tap to give or take points"
        className="m-0.5 inline-flex min-h-9 items-center gap-1.5 rounded-md border bg-background px-2.5 py-0.5 text-sm hover:border-primary/60 hover:bg-primary/5 active:scale-95"
      >
        {athleteDisplayName(k)}
        <b className={cn("tabular-nums", pointsClass(n))}>{formatPoints(n)}</b>
      </button>
    );
  };
  return (
    <Card
      className={cn(leading && "ring-2 ring-amber-400")}
      style={{ borderLeft: `4px solid ${color}` }}
    >
      <CardContent className="p-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "grid h-9 w-9 place-items-center rounded-full bg-muted text-sm font-extrabold",
              leading && "bg-amber-400 text-black",
            )}
          >
            {card.rank ?? "–"}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xl font-extrabold">
              {card.name}
              {leading && <Crown className="h-5 w-5 text-amber-400" />}
            </div>
            <div className="text-xs text-muted-foreground">
              {card.score.kidCount} kid{card.score.kidCount === 1 ? "" : "s"}
              {view === "week" ? " · this week" : view === "today" ? " · today" : ""}
            </div>
          </div>
          <div className="ml-auto text-right">
            <div className="text-4xl font-extrabold leading-none tabular-nums">
              {formatAvg(card.avg)}
            </div>
            <div className="text-[11px] text-muted-foreground">avg points per kid</div>
          </div>
        </div>

        <div className="my-3 flex flex-wrap gap-1.5 text-xs">
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
            Attendance <b className="text-foreground">{formatPoints(card.attendanceTotal)}</b>
          </span>
          {card.awardsTotal !== 0 && (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
              Kid awards{" "}
              <b className={pointsClass(card.awardsTotal)}>{formatPoints(card.awardsTotal)}</b>
            </span>
          )}
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
            Team plus/minus{" "}
            <b className={pointsClass(card.score.coachPoints)}>
              {formatPoints(card.score.coachPoints)}
            </b>
          </span>
          {card.score.kidCount > 0 && (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
              {card.score.total} pts ÷ {card.score.kidCount} kids
            </span>
          )}
        </div>

        <div className="mb-3 flex items-center gap-2">
          <Button
            variant="outline"
            className="h-10 w-12 text-red-500"
            aria-label={`Take 1 point from ${card.name}`}
            disabled={busy}
            onClick={() => onQuick(-1)}
          >
            <Minus className="h-5 w-5" />
          </Button>
          <Button
            variant="outline"
            className="h-10 w-12 text-emerald-500"
            aria-label={`Give 1 point to ${card.name}`}
            disabled={busy}
            onClick={() => onQuick(1)}
          >
            <Plus className="h-5 w-5" />
          </Button>
          <Button variant="outline" size="sm" onClick={onOther}>
            Other amount + note…
          </Button>
        </div>

        {card.score.kidCount === 0 ? (
          <p className="text-sm text-muted-foreground">
            No kids on this team yet. Use Teams &amp; kids.
          </p>
        ) : (
          <div className="space-y-1.5">
            {card.groups.map((g) => (
              <div key={g.id} className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {g.label} · this week
                </div>
                {g.kids.length ? (
                  g.kids.map(kidChip)
                ) : (
                  <span className="text-xs text-muted-foreground">Empty</span>
                )}
              </div>
            ))}
            {card.noRack.length > 0 && (
              <div className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {card.groups.length ? "No rack yet this week" : "Kids"}
                </div>
                {card.noRack.map(kidChip)}
              </div>
            )}
          </div>
        )}

        {card.history.length > 0 && (
          <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
            {card.history.map((a) => (
              <div key={a.id} className="flex items-center gap-2">
                <b className={cn("tabular-nums", pointsClass(a.points))}>
                  {formatPoints(a.points)}
                </b>
                <span className="min-w-0 flex-1 truncate">
                  {a.athlete_id && card.kidNames.get(a.athlete_id)
                    ? `${card.kidNames.get(a.athlete_id)} · `
                    : ""}
                  {a.note ? `${a.note} · ` : ""}
                  {a.created_by_name ?? "Coach"} ·{" "}
                  {new Date(a.created_at).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                  onClick={() => onUndo(a)}
                >
                  <Undo2 className="h-3 w-3" /> Undo
                </button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
