import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  leaderboardsQO, customMetricsQO, athletesQO, testsQO, liftsQO, attendanceQO, teamsQO, testTypesQO,
  athleteTeamsQO,
  exercisesQO,
  athleteDisplayName, type Leaderboard, type CustomMetric,
  type LiftRow, type AttendanceRow, type CustomTestType, type AthleteTeam,
} from "@/lib/queries";
import {
  SPORTS, GRADES, GENDERS, GENDER_LABELS, downloadCSV, mergedTestTypes, type TestTypeOption,
} from "@/lib/domain";
import { boardRangeLabel, formatLeaderValue, computeBoardRows } from "@/lib/leaderboard-utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Plus, Trash2, Trophy, Download, Pencil, Crown, Radio } from "lucide-react";
import { useActivePeriod } from "@/hooks/use-active-period";
import { filterAthletes, emptyFilters } from "@/components/filters";
import { toast } from "sonner";
import { getScopedOrgId } from "@/lib/scoped-insert";
import { toUserMessage } from "@/lib/db-errors";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { LeaderboardLiveView } from "@/components/leaderboard-live-view";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/leaderboards")({
  head: () => ({ meta: [{ title: "Leaderboards — Catamounts Strength" }] }),
  component: LeaderboardsPage,
});

const PRESET_PREFIX = "test:";
const LIFT_PREFIX = "lift:";

// How an exercise is measured -> the metric setup it needs.
const LIFT_SETUP = {
  load: { measurement: "load", unit: "lb", lower: false },
  seconds: { measurement: "time", unit: "s", lower: true },
  inches: { measurement: "height", unit: "in", lower: false },
  mph: { measurement: "speed", unit: "mph", lower: false },
} as const;
const liftUnit = (mt: string) => LIFT_SETUP[mt as keyof typeof LIFT_SETUP].unit;

type RangeKind = "all" | "today" | "week" | "month" | "3month" | "custom";
type FormState = {
  name: string; metric_id: string; team_id: string;
  sport: string; grade: string; position: string; gender: string; row_limit: string;
  range: RangeKind; date_from: string; date_to: string;
};
const EMPTY: FormState = {
  name: "", metric_id: "", team_id: "", sport: "", grade: "", position: "", gender: "", row_limit: "10",
  range: "all", date_from: "", date_to: "",
};

const RANGE_LABELS: Record<RangeKind, string> = {
  all: "All time", today: "Today", week: "Last 7 days",
  month: "Last 30 days", "3month": "Last 90 days", custom: "Custom range",
};

function rangeToWindow(f: { range: RangeKind; date_from: string; date_to: string }): { since_days: number | null; date_from: string | null; date_to: string | null } {
  if (f.range === "all") return { since_days: null, date_from: null, date_to: null };
  if (f.range === "today") return { since_days: 1, date_from: null, date_to: null };
  if (f.range === "week") return { since_days: 7, date_from: null, date_to: null };
  if (f.range === "month") return { since_days: 30, date_from: null, date_to: null };
  if (f.range === "3month") return { since_days: 90, date_from: null, date_to: null };
  return { since_days: null, date_from: f.date_from || null, date_to: f.date_to || null };
}

function LeaderboardsPage() {
  const qc = useQueryClient();
  const { data: boards = [], isLoading: boardsLoading } = useQuery(leaderboardsQO);
  const { data: metrics = [] } = useQuery(customMetricsQO);
  const { data: allAthletes = [] } = useQuery(athletesQO);
  // Only the class period picked at the top of the page (or everyone).
  const [activePeriod] = useActivePeriod();
  const athletes = useMemo(
    () => filterAthletes(allAthletes, emptyFilters, null, undefined, activePeriod),
    [allAthletes, activePeriod],
  );
  const { data: tests = [] } = useQuery(testsQO);
  const { data: lifts = [] } = useQuery(liftsQO);
  const { data: exercises = [] } = useQuery(exercisesQO);
  const { data: attendance = [] } = useQuery(attendanceQO);
  const { data: teams = [] } = useQuery(teamsQO);
  const { data: customTypes = [] } = useQuery(testTypesQO);
  const { data: athleteTeams = [] } = useQuery(athleteTeamsQO);

  const teamsByAthlete = useMemo(() => {
    const m = new Map<string, Set<string>>();
    (athleteTeams as AthleteTeam[]).forEach((r) => {
      if (!m.has(r.athlete_id)) m.set(r.athlete_id, new Set());
      m.get(r.athlete_id)!.add(r.team_id);
    });
    return m;
  }, [athleteTeams]);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Leaderboard | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [deleteTarget, setDeleteTarget] = useState<Leaderboard | null>(null);
  const [liveBoardId, setLiveBoardId] = useState<string | null>(null);

  // Every leaderboard already recomputes from whatever's in the query cache
  // — this is the push side: a realtime subscription on the tables that
  // feed a leaderboard's numbers, so a score logged anywhere (Kiosk, Log a
  // test, attendance) shows up here within the second, no refresh needed.
  // Also tracks which athlete just moved, for a brief highlight on the row.
  const [recentIds, setRecentIds] = useState<Set<string>>(new Set());
  const flashTimers = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const timers = flashTimers.current;
    const flash = (id?: string) => {
      if (!id) return;
      setRecentIds((prev) => new Set(prev).add(id));
      const prevTimer = timers.get(id);
      if (prevTimer) window.clearTimeout(prevTimer);
      const timer = window.setTimeout(() => {
        setRecentIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        timers.delete(id);
      }, 6000);
      timers.set(id, timer);
    };
    const channel = supabase
      .channel("leaderboards-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "tests" }, (payload) => {
        qc.invalidateQueries({ queryKey: ["tests"] });
        flash((payload.new as { athlete_id?: string } | null)?.athlete_id);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "lifts" }, (payload) => {
        qc.invalidateQueries({ queryKey: ["lifts"] });
        flash((payload.new as { athlete_id?: string } | null)?.athlete_id);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance" }, () => {
        qc.invalidateQueries({ queryKey: ["attendance"] });
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
    };
  }, [qc]);

  const metricById = useMemo(() => new Map(metrics.map((m) => [m.id, m])), [metrics]);

  // The preset tests (Vertical Jump, sprints, Bench 1RM, ...) and the coach's own test
  // types are not saved metrics, so they used to be missing from the picker. They are
  // listed here under their own group, and a saved metric is made for one the first time
  // it is picked. A test that already has a saved metric is left out so it is not listed twice.
  const presetTests = useMemo(() => {
    const covered = new Set(metrics.filter((m) => m.kind === "test_value" && m.test_type).map((m) => m.test_type));
    return mergedTestTypes(customTypes, metrics).filter((t) => t.group !== "Metrics" && !covered.has(t.value));
  }, [customTypes, metrics]);
  const presetGroups = useMemo(() => Array.from(new Set(presetTests.map((t) => t.group))), [presetTests]);
  // Lifts: the exercises that are marked as metrics or that have been logged. They get a
  // saved metric the first time one is picked, same as the preset tests. An exercise that
  // already has a saved metric is left out so it is not listed twice.
  const liftOptions = useMemo(() => {
    const covered = new Set(
      metrics
        .filter((m) => m.kind === "lift_max" && m.exercise_name)
        .map((m) => m.exercise_name!.trim().toLowerCase()),
    );
    const logged = new Set(lifts.map((l) => (l.exercise ?? "").trim().toLowerCase()));
    return exercises.filter(
      (e) =>
        e.measurement_type in LIFT_SETUP &&
        (e.is_metric || logged.has(e.name.trim().toLowerCase())) &&
        !covered.has(e.name.trim().toLowerCase()),
    );
  }, [exercises, metrics, lifts]);
  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

  const save = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error("Name is required");
      if (!form.metric_id) throw new Error("Pick a metric");
      const win = rangeToWindow(form);
      let metricId = form.metric_id;
      if (metricId.startsWith(PRESET_PREFIX)) {
        const testType = metricId.slice(PRESET_PREFIX.length);
        const existing = metrics.find((m) => m.kind === "test_value" && m.test_type === testType);
        if (existing) metricId = existing.id;
        else {
          const preset = presetTests.find((t) => t.value === testType);
          if (!preset) throw new Error("That test is not available any more. Pick it again.");
          const org = await getScopedOrgId();
          const { data: made, error: mkErr } = await supabase
            .from("custom_metrics")
            .insert({
              organization_id: org,
              name: preset.label,
              description: null,
              kind: "test_value",
              test_type: preset.value,
              numerator_test: null,
              denominator_test: null,
              exercise_name: null,
              since_days: null,
              formula: null,
              variables: [],
              lower_is_better: preset.lowerIsBetter,
              unit: preset.unit || null,
              measurement: "load",
            })
            .select("id")
            .single();
          if (mkErr) throw mkErr;
          metricId = (made as { id: string }).id;
          qc.invalidateQueries({ queryKey: ["custom_metrics"] });
        }
      }
      if (metricId.startsWith(LIFT_PREFIX)) {
        const ex = liftOptions.find((e) => e.id === metricId.slice(LIFT_PREFIX.length));
        if (!ex) throw new Error("That lift is not available any more. Pick it again.");
        const org = await getScopedOrgId();
        const setup = LIFT_SETUP[ex.measurement_type as keyof typeof LIFT_SETUP];
        const { data: made, error: mkErr } = await supabase
          .from("custom_metrics")
          .insert({
            organization_id: org,
            name: ex.name,
            description: null,
            kind: "lift_max",
            test_type: null,
            numerator_test: null,
            denominator_test: null,
            exercise_name: ex.name,
            since_days: null,
            formula: null,
            variables: [],
            lower_is_better: setup.lower,
            unit: setup.unit,
            measurement: setup.measurement,
          })
          .select("id")
          .single();
        if (mkErr) throw mkErr;
        metricId = (made as { id: string }).id;
        qc.invalidateQueries({ queryKey: ["custom_metrics"] });
      }
      const payload = {
        name: form.name.trim(),
        metric_id: metricId,
        team_id: form.team_id || null,
        sport: form.sport || null,
        grade: form.grade ? Number(form.grade) : null,
        position: form.position.trim() || null,
        gender: form.gender || null,
        row_limit: Math.max(1, Math.min(200, Number(form.row_limit) || 10)),
        since_days: win.since_days,
        date_from: win.date_from,
        date_to: win.date_to,
      };
      if (editing) {
        const { error } = await supabase.from("leaderboards").update(payload).eq("id", editing.id);
        if (error) throw error;
      } else {
        const organization_id = await getScopedOrgId();
        const { error } = await supabase.from("leaderboards").insert({ ...payload, organization_id });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leaderboards"] });
      toast.success(editing ? "Leaderboard updated" : "Leaderboard added");
      setOpen(false); setEditing(null); setForm(EMPTY);
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const del = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("leaderboards").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["leaderboards"] }); toast.success("Removed"); },
  });

  const openEdit = (b: Leaderboard) => {
    setEditing(b);
    const range: RangeKind = b.since_days === 1 ? "today"
      : b.since_days === 7 ? "week"
      : b.since_days === 30 ? "month"
      : b.since_days === 90 ? "3month"
      : (b.date_from || b.date_to) ? "custom" : "all";
    setForm({
      name: b.name, metric_id: b.metric_id, team_id: b.team_id ?? "",
      sport: b.sport ?? "", grade: b.grade != null ? String(b.grade) : "",
      position: b.position ?? "", gender: b.gender ?? "", row_limit: String(b.row_limit),
      range, date_from: b.date_from ?? "", date_to: b.date_to ?? "",
    });
    setOpen(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold sm:text-3xl">Leaderboards</h1>
          <p className="text-sm text-muted-foreground">{boards.length} saved · updated live from athlete data</p>
        </div>
        <Button size="sm" onClick={() => { setEditing(null); setForm(EMPTY); setOpen(true); }}>
          <Plus className="h-4 w-4" /> New leaderboard
        </Button>
      </div>

      {boardsLoading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <Card key={i} className="animate-pulse">
              <CardHeader className="space-y-2">
                <div className="h-4 w-1/3 rounded bg-muted" />
                <div className="h-3 w-1/4 rounded bg-muted" />
              </CardHeader>
              <CardContent className="space-y-2">
                {[0, 1, 2].map((j) => <div key={j} className="h-8 rounded bg-muted/60" />)}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : boards.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          No leaderboards yet. Create one to rank athletes by any metric with team, sport, grade, or position filters.
        </CardContent></Card>
      ) : (
      <div className="grid gap-4 lg:grid-cols-2">
        {boards.map((b) => {
          const metric = metricById.get(b.metric_id);
          return (
            <BoardCard
              key={b.id} board={b} metric={metric}
              teamName={b.team_id ? teamById.get(b.team_id)?.name : undefined}
              athletes={athletes} tests={tests} lifts={lifts} attendance={attendance}
              customTypes={customTypes}
              teamsByAthlete={teamsByAthlete}
              recentIds={recentIds}
              onEdit={() => openEdit(b)}
              onDelete={() => setDeleteTarget(b)}
              onGoLive={() => setLiveBoardId(b.id)}
            />
          );
        })}
      </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing ? "Edit leaderboard" : "New leaderboard"}</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Varsity Football — Relative Squat" /></div>
            <div>
              <Label>Metric *</Label>
              <Select value={form.metric_id} onValueChange={(v) => setForm({ ...form, metric_id: v })}>
                <SelectTrigger><SelectValue placeholder="Choose metric…" /></SelectTrigger>
                <SelectContent>
                  {metrics.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Your metrics</SelectLabel>
                      {metrics.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {liftOptions.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Lifts</SelectLabel>
                      {liftOptions.map((e) => (
                        <SelectItem key={e.id} value={`${LIFT_PREFIX}${e.id}`}>
                          {e.name} ({liftUnit(e.measurement_type)})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {presetGroups.map((g) => (
                    <SelectGroup key={g}>
                      <SelectLabel>{g}</SelectLabel>
                      {presetTests
                        .filter((t: TestTypeOption) => t.group === g)
                        .map((t) => (
                          <SelectItem key={t.value} value={`${PRESET_PREFIX}${t.value}`}>
                            {t.label} ({t.unit})
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Team</Label>
                <Select value={form.team_id || "any"} onValueChange={(v) => setForm({ ...form, team_id: v === "any" ? "" : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any team</SelectItem>
                    {teams.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Sport</Label>
                <Select value={form.sport || "any"} onValueChange={(v) => setForm({ ...form, sport: v === "any" ? "" : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any sport</SelectItem>
                    {SPORTS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Grade</Label>
                <Select value={form.grade || "any"} onValueChange={(v) => setForm({ ...form, grade: v === "any" ? "" : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any grade</SelectItem>
                    {GRADES.map((g) => <SelectItem key={g} value={String(g)}>{g}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Position</Label><Input value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} placeholder="Optional" /></div>
              <div>
                <Label>Gender</Label>
                <Select value={form.gender || "any"} onValueChange={(v) => setForm({ ...form, gender: v === "any" ? "" : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any gender</SelectItem>
                    {GENDERS.map((g) => <SelectItem key={g} value={g}>{GENDER_LABELS[g]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Date range</Label>
                <Select value={form.range} onValueChange={(v) => setForm({ ...form, range: v as RangeKind })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(RANGE_LABELS) as RangeKind[]).map((k) => (
                      <SelectItem key={k} value={k}>{RANGE_LABELS[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Show top</Label><Input type="number" min={1} max={200} value={form.row_limit} onChange={(e) => setForm({ ...form, row_limit: e.target.value })} /></div>
            </div>
            {form.range === "custom" && (
              <div className="grid grid-cols-2 gap-3">
                <div><Label>From</Label><Input type="date" value={form.date_from} onChange={(e) => setForm({ ...form, date_from: e.target.value })} /></div>
                <div><Label>To</Label><Input type="date" value={form.date_to} onChange={(e) => setForm({ ...form, date_to: e.target.value })} /></div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>{editing ? "Save" : "Add"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`Delete "${deleteTarget?.name}"?`}
        description="This permanently removes the leaderboard configuration. This can't be undone."
        onConfirm={() => { if (deleteTarget) del.mutate(deleteTarget.id); setDeleteTarget(null); }}
        pending={del.isPending}
      />

      {(() => {
        const liveBoard = liveBoardId ? boards.find((b) => b.id === liveBoardId) : undefined;
        if (!liveBoard) return null;
        const liveMetric = metricById.get(liveBoard.metric_id);
        const { rows: liveRows, teamAverage: liveAverage } = computeBoardRows(
          liveBoard, liveMetric, athletes, tests, lifts, attendance, customTypes, teamsByAthlete,
        );
        return (
          <LeaderboardLiveView
            board={liveBoard}
            metric={liveMetric}
            teamName={liveBoard.team_id ? teamById.get(liveBoard.team_id)?.name : undefined}
            rows={liveRows}
            teamAverage={liveAverage}
            recentIds={recentIds}
            onClose={() => setLiveBoardId(null)}
          />
        );
      })()}
    </div>
  );
}

function BoardCard({
  board, metric, teamName, athletes, tests, lifts, attendance, customTypes, teamsByAthlete, recentIds, onEdit, onDelete, onGoLive,
}: {
  board: Leaderboard;
  metric: CustomMetric | undefined;
  teamName: string | undefined;
  athletes: any[];
  tests: any[];
  lifts: LiftRow[];
  attendance: AttendanceRow[];
  customTypes: CustomTestType[];
  teamsByAthlete: Map<string, Set<string>>;
  recentIds: Set<string>;
  onEdit: () => void;
  onDelete: () => void;
  onGoLive: () => void;
}) {
  const { allRows, rows, teamAverage } = useMemo(
    () =>
      computeBoardRows(board, metric, athletes, tests, lifts, attendance, customTypes, teamsByAthlete),
    [board, metric, athletes, tests, lifts, attendance, customTypes, teamsByAthlete],
  );

  const filterBadges = [
    boardRangeLabel(board),
    teamName && `Team: ${teamName}`,
    board.sport && `Sport: ${board.sport}`,
    board.grade != null && `Grade ${board.grade}`,
    board.position && `Pos: ${board.position}`,
    board.gender && `Gender: ${board.gender}`,
  ].filter(Boolean) as string[];

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between space-y-0 gap-2">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Trophy className="h-4 w-4 text-primary" />{board.name}
          </CardTitle>
          <div className="mt-1 text-xs text-muted-foreground">
            {metric ? metric.name : <span className="text-destructive">Metric deleted</span>}
          </div>
          {filterBadges.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {filterBadges.map((b) => <Badge key={b} variant="outline" className="text-[10px]">{b}</Badge>)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 gap-1">
          <Button size="icon" variant="ghost" onClick={onGoLive} title="Go live" aria-label="Go live">
            <Radio className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" onClick={() => downloadCSV(
            `${board.name}.csv`,
            rows.map((r, i) => ({ rank: i + 1, athlete: athleteDisplayName(r.athlete), value: r.value, breakdown: r.breakdown ?? "", date: r.date })),
          )}><Download className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" onClick={onEdit}><Pencil className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" onClick={onDelete}><Trash2 className="h-4 w-4 text-destructive" /></Button>
        </div>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No qualifying athletes yet.</p>
        ) : (
          <ol className="space-y-1">
            {rows.map((r, i) => (
              <li
                key={r.athlete.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded border px-3 py-1.5 text-sm transition-colors duration-150 hover:bg-muted/40",
                  i === 0 && "border-primary/30 bg-primary/5",
                  recentIds.has(r.athlete.id) && "ring-2 ring-[color:var(--color-success)]",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {i === 0 ? (
                    <Crown className="h-3.5 w-3.5 shrink-0 text-primary" />
                  ) : (
                    <span className="w-3.5 shrink-0" />
                  )}
                  <span className="w-5 text-right font-mono text-xs text-muted-foreground">{i + 1}</span>
                  <Link to="/athletes/$id" params={{ id: r.athlete.id }} className="truncate font-medium hover:underline">
                    {athleteDisplayName(r.athlete)}
                  </Link>
                  {r.athlete.grade && <Badge variant="outline" className="text-[10px]">G{r.athlete.grade}</Badge>}
                </div>
                <div className="text-right">
                  <div className="font-mono text-sm">
                    {formatLeaderValue(r.value, metric?.unit)}{metric?.unit ? ` ${metric.unit}` : ""}
                  </div>
                  {r.breakdown && <div className="text-[10px] text-muted-foreground">{r.breakdown}</div>}
                </div>
              </li>
            ))}
          </ol>
        )}
        {teamAverage != null && (
          <div className="mt-3 flex items-center justify-between border-t border-border/60 px-1 pt-2 text-xs text-muted-foreground">
            <span>Team average · {allRows.length} qualifying athlete{allRows.length === 1 ? "" : "s"}</span>
            <span className="font-mono font-semibold text-foreground">
              {formatLeaderValue(teamAverage, metric?.unit)}{metric?.unit ? ` ${metric.unit}` : ""}
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
