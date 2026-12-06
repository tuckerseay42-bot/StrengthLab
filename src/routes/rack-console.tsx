import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  athletesQO,
  teamsQO,
  workoutsQO,
  workoutExercisesQO,
  workoutSetsQO,
  programsQO,
  programWorkoutsQO,
  repMaxesForAthleteQO,
  scheduleRepMaxRollupAfterLog,
  exercisesQO,
  athleteDisplayName,
  workoutAssignmentsQO,
  athleteTeamsQO,
  programPhasesQO,
  programCyclesQO,
  programSessionsQO,
  programPhasesAllQO,
  programCyclesAllQO,
  programSessionsAllQO,
  athleteInjuriesQO,
  type Athlete,
  type Team,
  type Workout,
  type WorkoutExercise,
  type WorkoutSet,
  type RepMax,
  type Program,
  type ProgramWorkout,
} from "@/lib/queries";
import { MOVEMENT_PATTERN_LABEL } from "@/lib/movement-patterns";
import { notifyParent } from "@/lib/notify-parent";
import { implausibleJump } from "@/lib/validation";
import {
  resolveAthleteWorkout,
  buildPrescribedSets,
  collapseToBestSet,
  countDoneEntries,
  exerciseLabels,
} from "@/lib/training-resolver";
import { Card } from "@/components/ui/card";
import { mergeProgramWorkouts, sessionsAsProgramWorkouts } from "@/lib/program-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { RackAssignmentBoard } from "@/components/rack-assignment-board";
import { RackDisplayBoard } from "@/components/rack-display-board";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { toast } from "sonner";
import { getScopedOrgId } from "@/lib/scoped-insert";
import { toUserMessage } from "@/lib/db-errors";
import {
  Search,
  X,
  Maximize2,
  Minimize2,
  Users,
  Grid2X2,
  Grid3X3,
  LayoutGrid,
  CalendarCheck,
  ChevronLeft,
  Check,
  MoreVertical,
  Trophy,
  StickyNote,
  RotateCcw,
  ArrowRightLeft,
  UserRound,
  Rows3,
  Columns2,
  Timer,
  ChevronDown,
  ChevronRight,
  Radio,
  Tv,
  FolderKanban,
  Layers,
  CalendarDays,
  Dumbbell,
  Star,
  History,
  BookOpen,
  Replace,
  HeartPulse,
  RotateCw,
  List,
  AlertTriangle,
  SlidersHorizontal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { suggestLoad } from "@/lib/prescription";
import { useOrg1RMFormula } from "@/hooks/use-1rm-formula";

// ============================================================================
// Constants
// ============================================================================

const today = () => new Date().toISOString().slice(0, 10);
const RECENT_KEY = "training-view:recent-athletes";
const LAYOUT_KEY = "training-view:layout";
const VIEW_MODE_KEY = "training-view:viewmode";
const RECENT_MAX = 10;
const FLASH_MS = 5000;
// How long an athlete can go without logging a set (while their workout
// isn't finished) before the "Who's up" list flags them as Behind.
const BEHIND_MS = 5 * 60_000;

type LayoutSize = 2 | 4 | 6 | 8;
type ViewMode = "list" | "grid";

const LAYOUT_GRID: Record<LayoutSize, string> = {
  2: "grid-cols-2",
  4: "grid-cols-2 lg:grid-cols-4",
  6: "grid-cols-2 md:grid-cols-3",
  8: "grid-cols-2 md:grid-cols-4",
};

const SUPERSET_ACCENT: Record<string, string> = {
  A: "bg-sky-500",
  B: "bg-amber-500",
  C: "bg-violet-500",
  D: "bg-emerald-500",
  E: "bg-pink-500",
  F: "bg-teal-500",
};

// ============================================================================
// Types
// ============================================================================

type RackSession = {
  id: string;
  team_id: string;
  rack_number: number;
  workout_id: string | null;
  session_date: string;
  athlete_ids: string[];
  active_athlete_id: string | null;
  status: string;
};

type RackSetLog = {
  id: string;
  rack_session_id: string;
  athlete_id: string;
  workout_exercise_id: string;
  set_position: number;
  load: number | null;
  reps: number | null;
  avg_velocity: number | null;
  peak_velocity: number | null;
  rpe: number | null;
  rir: number | null;
  time_seconds: number | null;
  distance_in: number | null;
  notes: string | null;
  status: string;
  completed_at: string;
  approval_status: string;
  validation_status: string;
  override_status: string | null;
  review_reason: string | null;
  rest_seconds: number | null;
};

type RackAthleteOverride = {
  id: string;
  rack_session_id: string;
  athlete_id: string;
  workout_exercise_id: string;
  substitute_exercise_id: string | null;
  substitute_exercise_name: string;
  reason: string | null;
};

type Measurement = "load" | "seconds" | "inches" | "reps" | "mph";

// Parse a sprint distance from an exercise name, returning inches or null.
// Recognizes "40y", "20 yd", "10 yard", "10m", and "15/10 fly" (uses fly leg).
function parseDistanceIn(name: string | null | undefined): number | null {
  if (!name) return null;
  const n = name.toLowerCase();
  const fly = n.match(/(\d+)\s*(?:\/\s*(\d+))?\s*fly/);
  if (fly) {
    const yd = Number(fly[2] ?? fly[1]);
    if (Number.isFinite(yd) && yd > 0) return yd * 36;
  }
  const yd = n.match(/(\d+(?:\.\d+)?)\s*(?:y|yd|yard|yards)\b/);
  if (yd) return Number(yd[1]) * 36;
  const m = n.match(/(\d+(?:\.\d+)?)\s*(?:m|meter|meters)\b/);
  if (m) return Number(m[1]) * (100 / 2.54);
  return null;
}
function mphToSeconds(mph: number, distanceIn: number): number {
  if (mph <= 0) return 0;
  const miles = distanceIn / 63360;
  return (miles / mph) * 3600;
}

// Prescribed sets in order — shared by AthleteTile (per-set logging) and the
// "Who's up" list (which only needs the total/count, not the full form).
// ============================================================================
// Small hooks
// ============================================================================

function useNow(interval = 1000) {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setN(Date.now()), interval);
    return () => window.clearInterval(id);
  }, [interval]);
  return n;
}

/**
 * Freeze a value for the lifetime of a "session key".
 * Prescribed loads are computed from rep maxes; logging a set writes new rep
 * maxes, which would otherwise re-price the rest of the day mid-workout.
 * We snapshot the rep maxes when the athlete's workout opens and keep them.
 */
function useFrozen<T>(value: T, key: string, ready: boolean): T {
  const ref = useRef<{ key: string; value: T; frozen: boolean } | null>(null);
  if (!ref.current || ref.current.key !== key) {
    // New session key: start pending — keep tracking `value` until ready.
    ref.current = { key, value, frozen: false };
  } else if (!ref.current.frozen) {
    // Keep refreshing until the underlying data has actually loaded, then
    // freeze. The first ready snapshot sticks; later changes (e.g. rep maxes
    // written by logging a set) don't re-price the rest of the workout.
    ref.current = { key, value, frozen: ready };
  }
  return ref.current.value;
}

// State that survives an iPad refresh for the rest of TODAY (a new day starts clean):
// who is on the screen and which day each kid picked.
function useDayState<T>(name: string, initial: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const key = `sl.tv.${name}.${today()}`;
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage can be blocked; the screen still works */
    }
  }, [key, value]);
  return [value, setValue];
}

function useLocalStorage<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setV(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
    [key],
  );
  return [v, set];
}

// ============================================================================
// Route
// ============================================================================

export const Route = createFileRoute("/rack-console")({
  head: () => ({
    meta: [
      { title: "Training View — Catamounts Strength" },
      {
        name: "description",
        content:
          "Command center for weight room training — supervise up to eight athletes, log sets in real time, and track PRs.",
      },
    ],
  }),
  component: TrainingView,
});

// ============================================================================
// Main component
// ============================================================================

function TrainingView() {
  const qc = useQueryClient();

  // Data
  const { data: athletes = [] } = useQuery(athletesQO);
  const { data: teams = [] } = useQuery(teamsQO);
  const { data: workouts = [] } = useQuery(workoutsQO);
  const { data: workoutExercises = [] } = useQuery(workoutExercisesQO);
  const { data: workoutSets = [] } = useQuery(workoutSetsQO);
  const { data: programs = [] } = useQuery(programsQO);
  const { data: programWorkouts = [] } = useQuery(programWorkoutsQO);
  const { data: workoutAssignments = [] } = useQuery(workoutAssignmentsQO);
  const { data: athleteTeams = [] } = useQuery(athleteTeamsQO);
  const { data: exerciseLib = [] } = useQuery(exercisesQO);

  const measurementByExId = useMemo(() => {
    const m = new Map<string, Measurement>();
    for (const e of exerciseLib) m.set(e.id, (e.measurement_type ?? "load") as Measurement);
    return m;
  }, [exerciseLib]);

  // Kids log ONE set (their best) for each lifting exercise. Jumps, sprints, carries
  // and tests keep logging set by set.
  const isBestSetExercise = useCallback(
    (ex: WorkoutExercise) => (measurementByExId.get(ex.exercise_id ?? "") ?? "load") === "load",
    [measurementByExId],
  );

  // UI state
  const [mode, setMode] = useState<"assign" | "live" | "display">("live");
  const [layoutSize, setLayoutSize] = useLocalStorage<LayoutSize>(LAYOUT_KEY, 4);
  // "list" (default) is the shared-tablet workflow: a tappable roster with
  // status, one athlete logs full-screen at a time. "grid" is the old
  // all-tiles-at-once console, still useful when watching many racks.
  const [viewMode, setViewMode] = useLocalStorage<ViewMode>(VIEW_MODE_KEY, "list");
  const [selectedIds, setSelectedIds] = useDayState<string[]>("athletes", []);

  // Only the kids on screen need their rep maxes (a few rows each), not the whole
  // roster's history, so weights show up fast even with a big roster. Each kid is
  // cached on their own, so adding someone only fetches that one.
  const repMaxQueries = useQueries({
    queries: selectedIds.map((id) => repMaxesForAthleteQO(id)),
  });
  const repMaxesKey = repMaxQueries.map((q) => q.dataUpdatedAt).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const repMaxes = useMemo(() => repMaxQueries.flatMap((q) => q.data ?? []), [repMaxesKey]);
  const repMaxesFetching = repMaxQueries.some((q) => q.isFetching);

  // Tap-to-expand: one athlete takes over the screen so numbers are readable.
  const [focusId, setFocusId] = useState<string | null>(null);

  const [workoutByAthlete, setWorkoutByAthlete] = useDayState<Record<string, string | null>>(
    "picks",
    {},
  );
  const [compact, setCompact] = useState(false);
  const [rackMode, setRackMode] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const [recent, setRecent] = useLocalStorage<string[]>(RECENT_KEY, []);
  const [flashById, setFlashById] = useState<
    Record<string, { at: number; kind: "set" | "pr" | "flag" }>
  >({});

  // Fullscreen wiring
  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  };

  const selectedAthletes = useMemo(
    () => selectedIds.map((id) => athletes.find((a) => a.id === id)).filter(Boolean) as Athlete[],
    [selectedIds, athletes],
  );

  // Anchor timestamp per athlete for the "Behind" flag — set once when they
  // first appear in this session, so someone just added isn't instantly
  // flagged. Cleared when they're removed.
  const [addedAtById, setAddedAtById] = useState<Record<string, number>>({});
  useEffect(() => {
    setAddedAtById((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of selectedIds) {
        if (next[id] == null) {
          next[id] = Date.now();
          changed = true;
        }
      }
      for (const id of Object.keys(next)) {
        if (!selectedIds.includes(id)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedIds]);
  const now = useNow(5000);

  // Resolve assigned workouts
  const resolvedByAthlete = useMemo(() => {
    const m = new Map<string, ReturnType<typeof resolveAthleteWorkout>>();
    for (const a of selectedAthletes) {
      m.set(
        a.id,
        resolveAthleteWorkout(a, today(), {
          assignments: workoutAssignments,
          programs,
          programWorkouts,
          athleteTeams,
        }),
      );
    }
    return m;
  }, [selectedAthletes, workoutAssignments, programs, programWorkouts, athleteTeams]);

  const effectiveWorkoutFor = useCallback(
    (athleteId: string): string | null => {
      // Nothing loads on its own: the athlete picks a week, then a day (or taps Today).
      return workoutByAthlete[athleteId] ?? null;
    },
    [workoutByAthlete],
  );

  // Session (single row keyed on team + date)
  const sessionTeamId = selectedAthletes[0]?.team_id ?? teams[0]?.id ?? null;
  const sessionQ = useQuery({
    queryKey: ["training-view-session", sessionTeamId ?? "none", today()],
    enabled: !!sessionTeamId,
    queryFn: async (): Promise<RackSession> => {
      const { data: found, error: findErr } = await supabase
        .from("rack_sessions")
        .select("*")
        .eq("team_id", sessionTeamId!)
        .eq("rack_number", 1)
        .eq("session_date", today())
        .maybeSingle();
      if (findErr) throw findErr;
      if (found) return found as unknown as RackSession;
      const team = teams.find((t) => t.id === sessionTeamId!);
      const organization_id = team?.organization_id ?? (await getScopedOrgId());
      const { data: created, error: insErr } = await supabase
        .from("rack_sessions")
        .insert({
          organization_id,
          team_id: sessionTeamId!,
          rack_number: 1,
          session_date: today(),
          athlete_ids: [],
        })
        .select("*")
        .single();
      if (insErr) throw insErr;
      return created as unknown as RackSession;
    },
  });
  const sessionId = sessionQ.data?.id;

  // Today's logs (for selected session + all today's logs for leader/PR calc)
  const logsQ = useQuery({
    queryKey: ["training-view-logs", sessionId ?? "none"],
    enabled: !!sessionId,
    queryFn: async (): Promise<RackSetLog[]> => {
      const { data, error } = await supabase
        .from("rack_set_logs")
        .select("*")
        .eq("rack_session_id", sessionId!);
      if (error) throw error;
      return (data ?? []) as unknown as RackSetLog[];
    },
    refetchInterval: 30_000,
  });
  const logs = logsQ.data ?? [];

  // Realtime + flash
  const prevLogIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prev = prevLogIdsRef.current;
    const next = new Set<string>();
    const now = Date.now();
    for (const l of logs) {
      next.add(l.id);
      if (!prev.has(l.id)) {
        const kind: "pr" | "flag" | "set" =
          l.override_status === "pr" || l.review_reason === "pr"
            ? "pr"
            : l.approval_status === "pending" ||
                l.validation_status === "flagged" ||
                l.validation_status === "review"
              ? "flag"
              : "set";
        setFlashById((p) => ({ ...p, [l.athlete_id]: { at: now, kind } }));
      }
    }
    prevLogIdsRef.current = next;
  }, [logs]);
  useEffect(() => {
    if (!sessionId) return;
    const ch = supabase
      .channel(`training-view-${sessionId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "rack_set_logs",
          filter: `rack_session_id=eq.${sessionId}`,
        },
        () => qc.invalidateQueries({ queryKey: ["training-view-logs", sessionId] }),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
  }, [sessionId, qc]);

  // Per-athlete exercise substitutions for this rack session
  const overridesQ = useQuery({
    queryKey: ["training-view-overrides", sessionId ?? "none"],
    enabled: !!sessionId,
    queryFn: async (): Promise<RackAthleteOverride[]> => {
      const { data, error } = await supabase
        .from("rack_athlete_exercise_overrides")
        .select(
          "id, rack_session_id, athlete_id, workout_exercise_id, substitute_exercise_id, substitute_exercise_name, reason",
        )
        .eq("rack_session_id", sessionId!);
      if (error) throw error;
      return (data ?? []) as RackAthleteOverride[];
    },
  });
  const overrides = overridesQ.data ?? [];
  const overridesByAthlete = useMemo(() => {
    const m = new Map<string, Map<string, RackAthleteOverride>>();
    for (const o of overrides) {
      let am = m.get(o.athlete_id);
      if (!am) {
        am = new Map();
        m.set(o.athlete_id, am);
      }
      am.set(o.workout_exercise_id, o);
    }
    return m;
  }, [overrides]);

  const swapMutation = useMutation({
    mutationFn: async (input: {
      athlete_id: string;
      workout_exercise_id: string;
      substitute_exercise_id: string | null;
      substitute_exercise_name: string;
      reason: string | null;
    }) => {
      if (!sessionId) throw new Error("No active session");
      const athlete = athletes.find((a) => a.id === input.athlete_id);
      const organization_id = athlete?.organization_id ?? (await getScopedOrgId());
      const { error } = await supabase.from("rack_athlete_exercise_overrides").upsert(
        {
          rack_session_id: sessionId,
          athlete_id: input.athlete_id,
          workout_exercise_id: input.workout_exercise_id,
          substitute_exercise_id: input.substitute_exercise_id,
          substitute_exercise_name: input.substitute_exercise_name,
          reason: input.reason,
          organization_id,
        },
        { onConflict: "rack_session_id,athlete_id,workout_exercise_id" },
      );
      if (error) throw error;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["training-view-overrides", sessionId] });
      toast.success("Exercise swapped for this session");
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const clearSwapMutation = useMutation({
    mutationFn: async (input: { athlete_id: string; workout_exercise_id: string }) => {
      if (!sessionId) throw new Error("No active session");
      const { error } = await supabase
        .from("rack_athlete_exercise_overrides")
        .delete()
        .eq("rack_session_id", sessionId)
        .eq("athlete_id", input.athlete_id)
        .eq("workout_exercise_id", input.workout_exercise_id);
      if (error) throw error;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["training-view-overrides", sessionId] });
      toast.success("Reverted to prescribed exercise");
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const markInjuredMutation = useMutation({
    mutationFn: async (input: { athlete_id: string; reason: string }) => {
      const athlete = athletes.find((a) => a.id === input.athlete_id);
      const organization_id = athlete?.organization_id ?? (await getScopedOrgId());
      const { error } = await supabase.from("attendance").upsert(
        {
          athlete_id: input.athlete_id,
          session_date: today(),
          present: false,
          status: input.reason,
          notes: `Marked ${input.reason} from Training View`,
          organization_id,
        },
        { onConflict: "athlete_id,session_date" },
      );
      if (error) throw error;
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["attendance"] });
      toast.success(`Athlete marked ${vars.reason} for today`);
      void notifyParent(vars.athlete_id, "injury", {
        description: `Marked ${vars.reason} from Training View`,
        severity: "moderate",
      });
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  // Persist per-athlete slot rows
  useEffect(() => {
    if (!sessionId || selectedAthletes.length === 0) return;
    const rows = selectedAthletes.map((a, idx) => {
      const r = resolvedByAthlete.get(a.id);
      const active = effectiveWorkoutFor(a.id);
      const isOverride =
        workoutByAthlete[a.id] !== undefined && workoutByAthlete[a.id] !== r?.workoutId;
      return {
        rack_session_id: sessionId,
        athlete_id: a.id,
        quadrant: idx + 1,
        source_team_id: r?.teamId ?? a.team_id ?? null,
        assigned_workout_id: r?.workoutId ?? null,
        active_workout_id: active,
        override_reason: isOverride ? "manual_workout" : "assigned",
      };
    });
    void supabase
      .from("rack_session_athletes")
      .upsert(rows, { onConflict: "rack_session_id,athlete_id" });
    void supabase
      .from("rack_sessions")
      .update({ athlete_ids: selectedAthletes.map((a) => a.id) })
      .eq("id", sessionId);
  }, [sessionId, selectedAthletes, resolvedByAthlete, workoutByAthlete, effectiveWorkoutFor]);

  // ---- Selection helpers ----
  const bumpRecent = (id: string) => {
    const next = [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX);
    setRecent(next);
  };
  const toggleAthlete = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (viewMode === "grid" && prev.length >= layoutSize) {
        toast.error(`Layout is set to ${layoutSize} athletes — remove one or expand the grid.`);
        return prev;
      }
      bumpRecent(id);
      return [...prev, id];
    });
  };
  const removeAthlete = (id: string) => setSelectedIds((prev) => prev.filter((x) => x !== id));
  const clearSelection = () => setSelectedIds([]);

  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

  // Rack sessions today (for "By Rack" selection + rack mode grouping)
  const rackSessionsQ = useQuery({
    queryKey: ["training-view-rack-sessions", today()],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("rack_sessions")
        .select("*")
        .eq("session_date", today())
        .order("rack_number");
      if (error) throw error;
      return (data ?? []) as unknown as RackSession[];
    },
    refetchInterval: 30_000,
  });
  // Only today's racks. Reading every assignment ever made hits the 1000-row
  // limit after a few weeks and silently drops some of today's athletes.
  const todayRackSessionIds = useMemo(
    () => (rackSessionsQ.data ?? []).map((r) => r.id),
    [rackSessionsQ.data],
  );
  const rackSessionAthletesQ = useQuery({
    queryKey: ["training-view-rsa", todayRackSessionIds.join(",")],
    enabled: todayRackSessionIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("rack_session_athletes")
        .select("rack_session_id, athlete_id, quadrant")
        .in("rack_session_id", todayRackSessionIds);
      if (error) throw error;
      return (data ?? []) as { rack_session_id: string; athlete_id: string; quadrant: number }[];
    },
    refetchInterval: 30_000,
  });
  const rackAthletesByRack = useMemo(() => {
    const sessions = rackSessionsQ.data ?? [];
    const rsa = rackSessionAthletesQ.data ?? [];
    const m = new Map<number, string[]>();
    for (const s of sessions) {
      const ids = rsa.filter((r) => r.rack_session_id === s.id).map((r) => r.athlete_id);
      if (ids.length > 0) m.set(s.rack_number, [...(m.get(s.rack_number) ?? []), ...ids]);
    }
    return m;
  }, [rackSessionsQ.data, rackSessionAthletesQ.data]);

  // ---- Today's leaders (per exercise: top load) ----
  const todayLeaderByExercise = useMemo(() => {
    const map = new Map<string, { athleteId: string; load: number }>();
    for (const l of logs) {
      if (l.status !== "completed" || l.load == null) continue;
      const cur = map.get(l.workout_exercise_id);
      if (!cur || l.load > cur.load)
        map.set(l.workout_exercise_id, { athleteId: l.athlete_id, load: l.load });
    }
    return map;
  }, [logs]);

  // ---- Per-athlete progress for the "Who's up" list ----
  type AthleteStatus = {
    totalSets: number;
    completedCount: number;
    finished: boolean;
    lastCompletedAt: number | null;
    workout: Workout | null;
  };
  const athleteStatus = useMemo(() => {
    const m = new Map<string, AthleteStatus>();
    for (const a of selectedAthletes) {
      const workoutId = effectiveWorkoutFor(a.id);
      const workout = workoutId ? (workouts.find((w) => w.id === workoutId) ?? null) : null;
      // One entry per lift (the best set), set-by-set for everything else.
      const prescribed = collapseToBestSet(
        buildPrescribedSets(workout, workoutExercises, workoutSets),
        isBestSetExercise,
      );
      const athleteLogs = logs.filter((l) => l.athlete_id === a.id);
      const totalSets = prescribed.length;
      const completedCount = countDoneEntries(prescribed, athleteLogs, isBestSetExercise);
      const finished = totalSets > 0 && completedCount >= totalSets;
      let lastCompletedAt: number | null = null;
      for (const l of athleteLogs) {
        if (l.status !== "completed") continue;
        const t = new Date(l.completed_at).getTime();
        if (lastCompletedAt == null || t > lastCompletedAt) lastCompletedAt = t;
      }
      m.set(a.id, { totalSets, completedCount, finished, lastCompletedAt, workout });
    }
    return m;
  }, [
    selectedAthletes,
    effectiveWorkoutFor,
    workouts,
    workoutExercises,
    workoutSets,
    logs,
    isBestSetExercise,
  ]);

  // ---- Log mutation ----
  const logMutation = useMutation({
    mutationFn: async (
      payload: Record<string, unknown> & {
        athlete_id: string;
        workout_exercise_id: string;
        set_position: number;
      },
    ) => {
      if (!sessionId) throw new Error("No session");
      const row = {
        ...payload,
        rack_session_id: sessionId,
        completed_at: new Date().toISOString(),
      };
      const { error } = await supabase.from("rack_set_logs").upsert(row as never, {
        onConflict: "rack_session_id,athlete_id,workout_exercise_id,set_position",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["training-view-logs", sessionId] });
      scheduleRepMaxRollupAfterLog(qc);
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const activeCount = selectedAthletes.length;

  return (
    <div className="flex h-[calc(100dvh-4rem)] min-h-[560px] flex-col gap-3 pb-[env(safe-area-inset-bottom)]">
      <Tabs value={mode} onValueChange={(v) => setMode(v as "assign" | "live" | "display")}>
        <TabsList>
          <TabsTrigger value="live" className="gap-1.5">
            <Radio className="h-3.5 w-3.5" />
            Live Training
          </TabsTrigger>
          <TabsTrigger value="assign" className="gap-1.5">
            <Users className="h-3.5 w-3.5" />
            Assign Racks
          </TabsTrigger>
          {/* The Display (TV) tab is hidden for now: the coach is adding another tool for that. */}
        </TabsList>
      </Tabs>

      {mode === "assign" ? (
        <div className="min-h-0 flex-1">
          <RackAssignmentBoard />
        </div>
      ) : mode === "display" ? (
        <div className="min-h-0 flex-1">
          <RackDisplayBoard />
        </div>
      ) : (
        <div className="hud-grid flex min-h-0 flex-1 gap-3">
          {/* ---------------- Workspace ---------------- */}
          <section className="flex min-w-0 flex-1 flex-col gap-3">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/60 px-2.5 py-2 shadow-sm">
              <div className="flex items-center gap-1">
                <ToolbarToggle
                  active={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                  icon={<List className="h-3.5 w-3.5" />}
                  label="List"
                />
                <ToolbarToggle
                  active={viewMode === "grid"}
                  onClick={() => setViewMode("grid")}
                  icon={<LayoutGrid className="h-3.5 w-3.5" />}
                  label="Grid"
                />
                {viewMode === "grid" && (
                  <>
                    <div className="mx-1 h-5 w-px bg-border/60" />
                    <span className="hidden pr-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:inline">
                      Layout
                    </span>
                    {([2, 4, 6, 8] as LayoutSize[]).map((n) => (
                      <button
                        key={n}
                        onClick={() => setLayoutSize(n)}
                        className={cn(
                          "flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium tabular-nums transition-colors",
                          layoutSize === n
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:bg-muted",
                        )}
                      >
                        {n === 2 && <Columns2 className="h-3.5 w-3.5" />}
                        {n === 4 && <Grid2X2 className="h-3.5 w-3.5" />}
                        {n === 6 && <Grid3X3 className="h-3.5 w-3.5" />}
                        {n === 8 && <LayoutGrid className="h-3.5 w-3.5" />}
                        {n}
                      </button>
                    ))}
                  </>
                )}
                {activeCount > 0 && (
                  <button
                    onClick={clearSelection}
                    className="ml-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted"
                  >
                    Clear ({activeCount})
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1">
                <ToolbarToggle
                  active={fullscreen}
                  onClick={toggleFullscreen}
                  icon={
                    fullscreen ? (
                      <Minimize2 className="h-3.5 w-3.5" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5" />
                    )
                  }
                  label="Fullscreen"
                />
              </div>
            </div>

            {/* "Who's up" roster — default shared-tablet workflow: tap your name,
            log full-screen, hand it back. */}
            {viewMode === "list" ? (
              <AthleteStatusList
                athletes={selectedAthletes}
                teamById={teamById}
                status={athleteStatus}
                addedAtById={addedAtById}
                now={now}
                behindMs={BEHIND_MS}
                onSelect={(id) => setFocusId(id)}
                onRemove={removeAthlete}
                allAthletes={athletes}
                selectedIds={selectedIds}
                recentIds={recent}
                onAdd={toggleAthlete}
              />
            ) : rackMode && activeCount > 0 ? (
              <div className="flex-1 space-y-4 overflow-y-auto pr-1">
                {groupByRack(selectedAthletes, rackAthletesByRack).map(({ rackNo, list }) => (
                  <div key={rackNo ?? "unassigned"} className="space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <span className="rounded-md bg-muted px-2 py-0.5 text-foreground">
                        {rackNo != null ? `Rack ${rackNo}` : "Unassigned"}
                      </span>
                      <span className="tabular-nums">
                        {list.length} athlete{list.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div
                      className={cn(
                        "grid auto-rows-min content-start gap-3",
                        LAYOUT_GRID[layoutSize],
                      )}
                    >
                      {list.map((a) => renderTile(a))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div
                className={cn(
                  "grid flex-1 auto-rows-min content-start gap-3 overflow-y-auto overscroll-contain pb-6 pr-1",
                  LAYOUT_GRID[layoutSize],
                )}
              >
                {/* Only the kids who are up, plus one add button (not a wall of empty boxes). */}
                {Array.from({ length: Math.min(layoutSize, selectedAthletes.length + 1) }).map(
                  (_, i) => {
                    const a = selectedAthletes[i];
                    if (a) return renderTile(a);
                    return (
                      <SlotPicker
                        key={`slot-${i}`}
                        index={i + 1}
                        athletes={athletes}
                        teamById={teamById}
                        selectedIds={selectedIds}
                        recentIds={recent}
                        onPick={(id) => toggleAthlete(id)}
                      />
                    );
                  },
                )}
              </div>
            )}

            {/* Focused athlete — full-screen so the numbers are readable from the floor */}
            {focusId && selectedAthletes.some((a) => a.id === focusId) && (
              <div className="fixed inset-0 z-[100] flex flex-col bg-background">
                <div className="safe-top flex items-center justify-between gap-2 border-b bg-background px-3 py-2">
                  <div className="min-w-0 truncate text-base font-bold">
                    {athleteDisplayName(selectedAthletes.find((a) => a.id === focusId)!)}
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => setFocusId(null)}>
                    <Minimize2 className="h-4 w-4" />{" "}
                    {viewMode === "list" ? "Back to list" : "Back to grid"}
                  </Button>
                </div>
                <div className="flex-1 overflow-y-auto overscroll-contain p-3">
                  <div className="mx-auto max-w-2xl">
                    {renderTile(
                      selectedAthletes.find((a) => a.id === focusId)!,
                      true,
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );

  function renderTile(a: Athlete, focused = false) {
    const workoutId = effectiveWorkoutFor(a.id);
    const workout = workoutId ? (workouts.find((w) => w.id === workoutId) ?? null) : null;
    const team = teamById.get(a.team_id ?? "") ?? null;
    const athleteLogs = logs.filter((l) => l.athlete_id === a.id);
    const flash = flashById[a.id];
    return (
      <AthleteTile
        key={a.id + (focused ? ":focus" : "")}
        focused={focused}
        onToggleFocus={() => setFocusId((p) => (p === a.id ? null : a.id))}
        selfService={focused && viewMode === "list"}
        athlete={a}

        team={team}
        workout={workout}
        workouts={workouts}
        programs={programs}
        programWorkouts={programWorkouts}
        todayWorkoutId={resolvedByAthlete.get(a.id)?.workoutId ?? null}
        workoutExercises={workoutExercises}
        workoutSets={workoutSets}
        exercises={exerciseLib}
        measurementByExId={measurementByExId}
        isBestSetExercise={isBestSetExercise}
        repMaxes={repMaxes}
        repMaxesSettled={!repMaxesFetching}
        logs={athleteLogs}
        allLogs={logs}
        flash={flash}
        compact={compact}
        onRemove={() => removeAthlete(a.id)}
        onSetWorkout={(wid) => setWorkoutByAthlete((p) => ({ ...p, [a.id]: wid }))}
        overrides={overridesByAthlete.get(a.id) ?? new Map()}
        onSwapExercise={(input) => swapMutation.mutate({ athlete_id: a.id, ...input })}
        onClearSwap={(workout_exercise_id) =>
          clearSwapMutation.mutate({ athlete_id: a.id, workout_exercise_id })
        }
        onMarkOut={(reason) => {
          markInjuredMutation.mutate({ athlete_id: a.id, reason });
          removeAthlete(a.id);
        }}
        quadrant={selectedIds.indexOf(a.id) + 1}
        todayLeaderByExercise={todayLeaderByExercise}
        onLog={(payload) =>
          logMutation.mutate({
            ...payload,
            athlete_id: a.id,
            quadrant: selectedIds.indexOf(a.id) + 1,
          })
        }
      />
    );
  }
}

function groupByRack(list: Athlete[], byRack: Map<number, string[]>) {
  const inv = new Map<string, number>();
  for (const [rack, ids] of byRack) for (const id of ids) if (!inv.has(id)) inv.set(id, rack);
  const groups = new Map<number | null, Athlete[]>();
  for (const a of list) {
    const r = inv.get(a.id) ?? null;
    const arr = groups.get(r) ?? [];
    arr.push(a);
    groups.set(r, arr);
  }
  return [...groups.entries()]
    .sort((x, y) => (x[0] ?? 999) - (y[0] ?? 999))
    .map(([rackNo, list]) => ({ rackNo, list }));
}

// ============================================================================
// Slot picker — compact empty block that opens a full-screen athlete search
// ============================================================================

// Shared search dialog behind both SlotPicker (grid) and AddAthleteInline
// (list) — picks an athlete not already in the session.
function AthletePickerDialog({
  open,
  onOpenChange,
  title,
  athletes,
  teamById,
  selectedIds,
  recentIds,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  athletes: Athlete[];
  teamById: Map<string, Team>;
  selectedIds: string[];
  recentIds: string[];
  onPick: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  useEffect(() => {
    if (open) setQ("");
  }, [open]);

  const available = useMemo(
    () =>
      athletes
        .filter((a) => !selectedIds.includes(a.id))
        .sort((a, b) => athleteDisplayName(a).localeCompare(athleteDisplayName(b))),
    [athletes, selectedIds],
  );

  // Most-recently-picked athletes (across the whole session), most recent
  // first — a one-tap way to re-add someone you just removed instead of
  // retyping their name.
  const recentAvailable = useMemo(() => {
    const byId = new Map(athletes.map((a) => [a.id, a]));
    return recentIds
      .map((id) => byId.get(id))
      .filter((a): a is Athlete => !!a && !selectedIds.includes(a.id));
  }, [athletes, recentIds, selectedIds]);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return available;
    return available.filter((a) => {
      const name = athleteDisplayName(a).toLowerCase();
      const team = teamById.get(a.team_id ?? "")?.name.toLowerCase() ?? "";
      return name.includes(needle) || team.includes(needle);
    });
  }, [available, q, teamById]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-3 p-0">
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {available.length} available · search by name or team
          </DialogDescription>
        </DialogHeader>
        <div className="relative px-4">
          <Search className="pointer-events-none absolute left-6 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search athlete or team"
            className="h-10 pl-8"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
          {!q.trim() && recentAvailable.length > 0 && (
            <>
              <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Recent
              </div>
              {recentAvailable.map((a) => (
                <SlotPickerRow
                  key={`recent-${a.id}`}
                  athlete={a}
                  team={teamById.get(a.team_id ?? "") ?? null}
                  onPick={() => {
                    onPick(a.id);
                    onOpenChange(false);
                  }}
                />
              ))}
              <div className="px-2 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                All athletes
              </div>
            </>
          )}
          {results.map((a) => (
            <SlotPickerRow
              key={a.id}
              athlete={a}
              team={teamById.get(a.team_id ?? "") ?? null}
              onPick={() => {
                onPick(a.id);
                onOpenChange(false);
              }}
            />
          ))}
          {results.length === 0 && (
            <div className="px-2 py-6 text-center text-sm text-muted-foreground">
              No athletes match.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SlotPicker({
  index,
  athletes,
  teamById,
  selectedIds,
  recentIds,
  onPick,
}: {
  index: number;
  athletes: Athlete[];
  teamById: Map<string, Team>;
  selectedIds: string[];
  recentIds: string[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 bg-muted/10 p-4 text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted/30 hover:text-foreground"
      >
        <Users className="h-5 w-5 opacity-60" />
        <span className="text-sm font-semibold">Click here to add athlete</span>
        <span className="text-[10px] font-semibold uppercase tracking-wide opacity-60">
          Slot {index}
        </span>
      </button>
      <AthletePickerDialog
        open={open}
        onOpenChange={setOpen}
        title={`Add athlete to slot ${index}`}
        athletes={athletes}
        teamById={teamById}
        selectedIds={selectedIds}
        recentIds={recentIds}
        onPick={onPick}
      />
    </>
  );
}

// Same search dialog as SlotPicker, but as an inline button for the "Who's
// up" list view, which has no fixed slots.
function AddAthleteInline({
  athletes,
  teamById,
  selectedIds,
  recentIds,
  onPick,
}: {
  athletes: Athlete[];
  teamById: Map<string, Team>;
  selectedIds: string[];
  recentIds: string[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() => setOpen(true)}
      >
        <Users className="h-3.5 w-3.5" /> Add athlete
      </Button>
      <AthletePickerDialog
        open={open}
        onOpenChange={setOpen}
        title="Add athlete"
        athletes={athletes}
        teamById={teamById}
        selectedIds={selectedIds}
        recentIds={recentIds}
        onPick={onPick}
      />
    </>
  );
}

type AthleteStatusMap = Map<
  string,
  {
    totalSets: number;
    completedCount: number;
    finished: boolean;
    lastCompletedAt: number | null;
    workout: Workout | null;
  }
>;

type StatusCategory = "no-workout" | "done" | "behind" | "in-progress" | "not-started";

// Shared by the per-row badge and the completion summary — one place that
// decides what "behind" means so the two can't drift apart.
function categorizeAthleteStatus(
  athleteId: string,
  status: AthleteStatusMap,
  addedAtById: Record<string, number>,
  now: number,
  behindMs: number,
): StatusCategory {
  const s = status.get(athleteId);
  if (!s?.workout) return "no-workout";
  if (s.finished) return "done";
  const anchor = s.lastCompletedAt ?? addedAtById[athleteId] ?? now;
  const behind = s.totalSets > 0 && now - anchor > behindMs;
  if (behind) return "behind";
  if (s.completedCount > 0) return "in-progress";
  return "not-started";
}

// "Who's up" — the default Live Training view for a shared tablet: a
// tappable roster instead of several cramped logging forms at once. Tap a
// name to log full-screen (via the existing focused AthleteTile); the
// status pill tells the coach who's behind without anyone leaving their rack.
function AthleteStatusList({
  athletes,
  teamById,
  status,
  addedAtById,
  now,
  behindMs,
  onSelect,
  onRemove,
  allAthletes,
  selectedIds,
  recentIds,
  onAdd,
}: {
  athletes: Athlete[];
  teamById: Map<string, Team>;
  status: AthleteStatusMap;
  addedAtById: Record<string, number>;
  now: number;
  behindMs: number;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  allAthletes: Athlete[];
  selectedIds: string[];
  recentIds: string[];
  onAdd: (id: string) => void;
}) {
  // Not-finished athletes first (by name); finished athletes settle to the
  // bottom. Stable — doesn't reshuffle every tick the way a live "behind"
  // rank would.
  const sorted = useMemo(() => {
    return [...athletes].sort((a, b) => {
      const fa = status.get(a.id)?.finished ? 1 : 0;
      const fb = status.get(b.id)?.finished ? 1 : 0;
      if (fa !== fb) return fa - fb;
      return athleteDisplayName(a).localeCompare(athleteDisplayName(b));
    });
  }, [athletes, status]);

  // One place for "how's today going" — glanceable while practice is still
  // running, and the same numbers answer "did everyone log" once it's done.
  const counts = useMemo(() => {
    const c = { done: 0, behind: 0, "in-progress": 0, "not-started": 0, "no-workout": 0 };
    for (const a of athletes) {
      c[categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs)]++;
    }
    return c;
  }, [athletes, status, addedAtById, now, behindMs]);
  const notDone = useMemo(
    () =>
      sorted.filter((a) => {
        const cat = categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs);
        return cat === "behind" || cat === "not-started" || cat === "in-progress";
      }),
    [sorted, status, addedAtById, now, behindMs],
  );
  const [recapOpen, setRecapOpen] = useState(false);
  const [notifying, setNotifying] = useState(false);

  return (
    <div className="flex-1 overflow-y-auto overscroll-contain pb-6 pr-1">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {athletes.length} athlete{athletes.length === 1 ? "" : "s"}
          </span>
          {athletes.length > 0 && (
            <span className="flex items-center gap-2 text-xs tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400">{counts.done} done</span>
              {counts.behind > 0 && (
                <span className="font-semibold text-red-600 dark:text-red-400">
                  {counts.behind} behind
                </span>
              )}
              {counts["not-started"] > 0 && (
                <span className="text-muted-foreground">{counts["not-started"]} not started</span>
              )}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {athletes.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={() => setRecapOpen(true)}>
              End of practice
            </Button>
          )}
          <AddAthleteInline
            athletes={allAthletes}
            teamById={teamById}
            selectedIds={selectedIds}
            recentIds={recentIds}
            onPick={onAdd}
          />
        </div>
      </div>

      <Dialog open={recapOpen} onOpenChange={setRecapOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>End of practice</DialogTitle>
            <DialogDescription>
              {notDone.length === 0
                ? "Everyone logged a complete session today."
                : `${notDone.length} athlete${notDone.length === 1 ? "" : "s"} to check on before they leave.`}
            </DialogDescription>
          </DialogHeader>
          {notDone.length > 0 && (
            <>
              <ul className="max-h-80 space-y-1 overflow-y-auto">
                {notDone.map((a) => {
                  const cat = categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs);
                  const s = status.get(a.id);
                  return (
                    <li
                      key={a.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-sm"
                    >
                      <span className="font-medium">{athleteDisplayName(a)}</span>
                      <span className="text-xs text-muted-foreground">
                        {cat === "behind" && "Behind"}
                        {cat === "not-started" && "Never logged a set"}
                        {cat === "in-progress" &&
                          `${s?.completedCount ?? 0}/${s?.totalSets ?? 0} sets`}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {notDone.some(
                (a) =>
                  categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs) ===
                  "not-started",
              ) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={notifying}
                  onClick={async () => {
                    setNotifying(true);
                    const neverLogged = notDone.filter(
                      (a) =>
                        categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs) ===
                        "not-started",
                    );
                    await Promise.all(
                      neverLogged.map((a) =>
                        notifyParent(a.id, "missed_session", {
                          date: new Date().toISOString().slice(0, 10),
                          reason: "No session logged by the end of practice today.",
                        }),
                      ),
                    );
                    setNotifying(false);
                    toast.success(
                      `Checked in with parents of ${neverLogged.length} athlete${neverLogged.length === 1 ? "" : "s"} (only sends if enabled in Settings)`,
                    );
                  }}
                >
                  {notifying ? "Sending…" : "Notify parents of never-logged athletes"}
                </Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {sorted.length === 0 ? (
        <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 bg-muted/10 p-6 text-center text-muted-foreground">
          <Users className="h-6 w-6 opacity-60" />
          <p className="text-sm font-medium">No athletes yet</p>
          <p className="text-xs">Add athletes to start today's session.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {sorted.map((a) => {
            const team = teamById.get(a.team_id ?? "") ?? null;
            const s = status.get(a.id);
            const totalSets = s?.totalSets ?? 0;
            const completedCount = s?.completedCount ?? 0;
            const finished = s?.finished ?? false;
            const cat = categorizeAthleteStatus(a.id, status, addedAtById, now, behindMs);
            const behind = cat === "behind";
            const pct = totalSets > 0 ? Math.round((completedCount / totalSets) * 100) : 0;

            const statusLabel =
              cat === "no-workout"
                ? "No workout"
                : cat === "done"
                  ? "Done"
                  : cat === "behind"
                    ? "Behind"
                    : cat === "in-progress"
                      ? "In progress"
                      : "Not started";
            const statusClass =
              cat === "done"
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : cat === "behind"
                  ? "bg-red-500/15 text-red-600 dark:text-red-400"
                  : cat === "in-progress"
                    ? "bg-primary/10 text-primary"
                    : "bg-muted text-muted-foreground";

            return (
              <li
                key={a.id}
                className={cn(
                  "flex items-center gap-1 rounded-xl border bg-card/60 p-1 shadow-sm",
                  behind ? "border-red-500/50" : "border-border/60",
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelect(a.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-muted/40"
                >
                  <Avatar name={athleteDisplayName(a)} color={team?.color ?? null} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-base font-bold">{athleteDisplayName(a)}</span>
                      <span
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide",
                          statusClass,
                        )}
                      >
                        {behind && <AlertTriangle className="h-3 w-3" />}
                        {statusLabel}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 truncate text-xs text-muted-foreground">
                      {team && <span className="truncate">{team.name}</span>}
                      {s?.workout && <span className="truncate">· {s.workout.name}</span>}
                      {totalSets > 0 && (
                        <span className="shrink-0 tabular-nums">
                          · {completedCount}/{totalSets} sets
                        </span>
                      )}
                    </div>
                  </div>
                  {totalSets > 0 && (
                    <div className="hidden h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                      <div
                        className={cn(
                          "h-full rounded-full",
                          finished ? "bg-emerald-500" : behind ? "bg-red-500" : "bg-primary",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                  onClick={() => onRemove(a.id)}
                  title="Remove from session"
                >
                  <X className="h-4 w-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SlotPickerRow({
  athlete,
  team,
  onPick,
}: {
  athlete: Athlete;
  team: Team | null;
  onPick: () => void;
}) {
  return (
    <button
      onClick={onPick}
      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted"
    >
      <Avatar name={athleteDisplayName(athlete)} color={team?.color ?? null} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{athleteDisplayName(athlete)}</div>
        <div className="truncate text-[11px] text-muted-foreground">{team?.name ?? "—"}</div>
      </div>
    </button>
  );
}

// ============================================================================
// Toolbar toggle
// ============================================================================

function ToolbarToggle({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
        active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted",
      )}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

// ============================================================================
// Avatar
// ============================================================================

function Avatar({
  name,
  color,
  size = "md",
}: {
  name: string;
  color?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const p = name.trim().split(/\s+/);
  const initials = ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase() || "?";
  const dim =
    size === "sm" ? "h-6 w-6 text-[10px]" : size === "lg" ? "h-10 w-10 text-sm" : "h-8 w-8 text-xs";
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
        dim,
      )}
      style={{ backgroundColor: color || "var(--primary)" }}
    >
      {initials}
    </div>
  );
}

// ============================================================================
// Athlete Tile — the core in-card logging surface
// ============================================================================

type TileLogPayload = {
  workout_exercise_id: string;
  set_position: number;
  load: number | null;
  reps: number | null;
  avg_velocity: number | null;
  time_seconds: number | null;
  distance_in: number | null;
  rpe: number | null;
  notes: string | null;
  status: "completed" | "skipped";
  active_workout_id: string | null;
  review_reason: string | null;
};

function AthleteTile(props: {
  athlete: Athlete;
  team: Team | null;
  workout: Workout | null;
  workouts: Workout[];
  programs: Program[];
  programWorkouts: ProgramWorkout[];
  /** The workout the calendar says is today's, for the Today button. */
  todayWorkoutId: string | null;
  workoutExercises: WorkoutExercise[];
  workoutSets: WorkoutSet[];
  exercises: {
    id: string;
    name?: string;
    measurement_type?: string | null;
    movement_patterns?: string[];
  }[];
  measurementByExId: Map<string, Measurement>;
  isBestSetExercise: (ex: WorkoutExercise) => boolean;
  repMaxes: RepMax[];
  /** True once the rep max list has finished loading (not just a cached copy). */
  repMaxesSettled: boolean;
  logs: RackSetLog[];
  allLogs: RackSetLog[];
  flash: { at: number; kind: "set" | "pr" | "flag" } | undefined;
  compact: boolean;
  focused?: boolean;
  onToggleFocus?: () => void;
  // True when an athlete opened this tile themselves from the shared-tablet
  // "Who's up" list — strips out everything that's really a coach's tool
  // (swap exercise, mark injured, the full multi-exercise sheet) and makes
  // logging a prescribed set a single tap instead of re-typing it.
  selfService?: boolean;
  quadrant: number;

  todayLeaderByExercise: Map<string, { athleteId: string; load: number }>;
  overrides: Map<string, RackAthleteOverride>;
  onRemove: () => void;
  onSetWorkout: (wid: string | null) => void;
  onSwapExercise: (input: {
    workout_exercise_id: string;
    substitute_exercise_id: string | null;
    substitute_exercise_name: string;
    reason: string | null;
  }) => void;
  onClearSwap: (workout_exercise_id: string) => void;
  onMarkOut: (reason: string) => void;
  onLog: (payload: TileLogPayload) => void;
}) {
  const {
    athlete,
    team,
    workout,
    workouts,
    programs,
    programWorkouts,
    todayWorkoutId,
    workoutExercises,
    workoutSets,
    exercises: exerciseLib,
    measurementByExId,
    isBestSetExercise,
    repMaxes,
    repMaxesSettled,
    logs,
    flash,
    compact,
    focused = false,
    onToggleFocus,
    selfService = false,

    todayLeaderByExercise,
    overrides,
    onRemove,
    onSetWorkout,
    onSwapExercise,
    onClearSwap,
    onMarkOut,
    onLog,
  } = props;
  const now = useNow(1000);

  // Several kids share the screen: pack each card tight (sets on one line per lift). The
  // full-screen Expand view and the kid's own tablet screen keep the roomier table.
  const compactCard = !focused && !selfService;

  const pickedWeekDay = useMemo(() => {
    if (!workout) return null;
    // Prefer the kid's own program when the same workout sits in several programs.
    const matches = programWorkouts.filter((pw) => pw.workout_id === workout.id);
    return matches.find((pw) => pw.program_id === athlete.program_id) ?? matches[0] ?? null;
  }, [workout, programWorkouts, athlete.program_id]);

  // Prescribed sets in order
  // Every set, for showing the whole workout.
  const prescribedAll = useMemo(
    () => buildPrescribedSets(workout, workoutExercises, workoutSets),
    [workout, workoutExercises, workoutSets],
  );
  // What actually gets logged: one best set per lift, every set for the rest.
  const prescribed = useMemo(
    () => collapseToBestSet(prescribedAll, isBestSetExercise),
    [prescribedAll, isBestSetExercise],
  );
  // The set position that carries a lift's best-set log.
  const bestPosByEx = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of prescribed)
      if (isBestSetExercise(p.exercise)) m.set(p.exercise.id, p.setPosition);
    return m;
  }, [prescribed, isBestSetExercise]);

  const doneKey = (exId: string, pos: number) => `${exId}:${pos}`;
  const doneMap = useMemo(() => {
    const m = new Map<string, RackSetLog>();
    // A lift's log counts for its best-set entry even if it was saved at another
    // set position earlier in the day.
    for (const l of logs) {
      const pos = bestPosByEx.get(l.workout_exercise_id) ?? l.set_position;
      const key = doneKey(l.workout_exercise_id, pos);
      const prev = m.get(key);
      if (!prev || new Date(l.completed_at) >= new Date(prev.completed_at)) m.set(key, l);
    }
    return m;
  }, [logs, bestPosByEx]);

  const totalSets = prescribed.length;
  const completedCount = countDoneEntries(prescribed, logs, isBestSetExercise);
  const pct = totalSets > 0 ? Math.round((completedCount / totalSets) * 100) : 0;
  const finished = totalSets > 0 && completedCount >= totalSets;

  // Cursor = first unlogged set
  const isUndone = (p: (typeof prescribed)[number]) =>
    !doneMap.has(doneKey(p.exercise.id, p.setPosition));
  // Lifts log inline under their own sets, so the cursor (which drives the big log
  // panel) waits on the first unfinished jump/sprint/etc., and only falls back to a
  // lift when nothing else is left.
  const autoCursor = (() => {
    // A kid on the shared tablet sees one exercise at a time, in workout order.
    if (selfService) return prescribed.findIndex(isUndone);
    const nonLift = prescribed.findIndex((p) => !isBestSetExercise(p.exercise) && isUndone(p));
    return nonLift >= 0 ? nonLift : prescribed.findIndex(isUndone);
  })();
  const [cursorOverride, setCursorOverride] = useState<number | null>(null);
  // Reopen (from FinishScreen) needs to actually swap the view back to the
  // sheet — `finished` alone can't do that since it stays true once every
  // set is logged, so it gates the FinishScreen render alongside it.
  const [reopened, setReopened] = useState(false);
  const [showExtra, setShowExtra] = useState(false);
  // Athletes only need the exercise they're on right now in front of them —
  // everything else collapses to a one-line "done / up next" summary. A
  // coach who wants the whole printed sheet can still expand it.
  // Show the whole workout by default: kids need every exercise and weight in view.
  const [sheetExpanded, setSheetExpanded] = useState(true);
  // Self-service: a prescribed set shows as a plain readout the athlete can
  // confirm in one tap; "Edit" reveals the input boxes only when the number
  // actually needs to change.
  const [editingValues, setEditingValues] = useState(false);

  const cursor =
    cursorOverride ?? (autoCursor >= 0 ? autoCursor : Math.max(0, prescribed.length - 1));
  const current = prescribed[cursor];

  const currentOverride = current ? (overrides.get(current.exercise.id) ?? null) : null;
  const currentExerciseName =
    currentOverride?.substitute_exercise_name ?? current?.exercise.exercise_name ?? "";
  const currentMeasurement: Measurement = current
    ? (measurementByExId.get(
        currentOverride?.substitute_exercise_id ?? current.exercise.exercise_id ?? "",
      ) ?? "load")
    : "load";

  // Flag a conflict between the current exercise and any of this athlete's
  // active (unresolved) injury restrictions — so the coach doesn't have to
  // remember every athlete's limitations while running the whole rack.
  const { data: allInjuries = [] } = useQuery(athleteInjuriesQO);
  const restrictionConflict = useMemo(() => {
    if (!current) return null;
    const exId = currentOverride?.substitute_exercise_id ?? current.exercise.exercise_id ?? null;
    const patterns = exId ? (exerciseLib.find((e) => e.id === exId)?.movement_patterns ?? []) : [];
    if (patterns.length === 0) return null;
    for (const inj of allInjuries) {
      if (inj.athlete_id !== athlete.id || inj.resolved_on) continue;
      const hit = inj.restricted_patterns.find((p) => patterns.includes(p));
      if (hit) return { injury: inj, pattern: hit };
    }
    return null;
  }, [current, currentOverride, exerciseLib, allInjuries, athlete.id]);

  const prescribedLoad = current?.setRow?.load ?? current?.exercise.load ?? null;
  const prescribedReps = current?.setRow?.reps ?? current?.exercise.reps ?? null;

  // Snapshot rep maxes when this athlete's workout opens. Logging a set writes
  // new rep maxes; without freezing, every remaining set would get re-priced
  // mid-session (e.g. a 365 log bumping later sets off a 195 opener).
  const formula = useOrg1RMFormula();
  // Wait for a finished load before freezing: freezing the cached copy from an
  // earlier visit would lock in out-of-date maxes for the whole workout, and an
  // athlete whose max arrived since would show no weight.
  const frozenRepMaxes = useFrozen(
    repMaxes,
    `${athlete.id}:${workout?.id ?? "none"}`,
    repMaxes.length > 0 && repMaxesSettled,
  );

  const suggested = useMemo(() => {
    if (!current) return null;
    const referenceExerciseId =
      current.setRow?.percent_of_exercise_id ?? current.exercise.percent_of_exercise_id;
    const s = suggestLoad({
      athleteId: athlete.id,
      exercise: current.exercise,
      setRow: current.setRow,
      repMaxes: frozenRepMaxes,
      referenceExerciseName: referenceExerciseId
        ? (exerciseLib.find((e) => e.id === referenceExerciseId)?.name ?? null)
        : null,
      formula,
    });
    return s && s.basis !== "explicit" ? s : null;
  }, [current, athlete.id, frozenRepMaxes, exerciseLib, formula]);

  const [form, setForm] = useState({
    load: "",
    reps: "",
    avg_velocity: "",
    time: "",
    distance: "",
    timeUnit: "s" as "s" | "mph",
    rpe: "",
    notes: "",
  });
  const formKey = `${current?.exercise.id}:${current?.setPosition}`;
  const exerciseDistanceIn = useMemo(
    () => parseDistanceIn(current?.exercise.exercise_name),
    [current?.exercise.exercise_name],
  );
  const autoLoad =
    prescribedLoad != null ? String(prescribedLoad) : suggested ? String(suggested.load) : "";
  const autoLoadRef = useRef(autoLoad);
  autoLoadRef.current = autoLoad;
  const prescribedRepsRef = useRef(prescribedReps);
  prescribedRepsRef.current = prescribedReps;
  // Reset only when the coach moves to a different set — never because new
  // rep-max data landed while they were typing.
  useEffect(() => {
    setForm((prev) => ({
      load: autoLoadRef.current,
      reps: prescribedRepsRef.current != null ? String(prescribedRepsRef.current) : "",
      avg_velocity: "",
      time: "",
      // For mph exercises the distance field holds yards; prefill from the name.
      distance:
        currentMeasurement === "mph" && exerciseDistanceIn != null
          ? String(+(exerciseDistanceIn / 36).toFixed(2))
          : "",
      timeUnit: prev.timeUnit,
      rpe: "",
      notes: "",
    }));
    setEditingValues(false);
  }, [formKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Late-arriving prescription data fills a still-empty field, nothing more.
  useEffect(() => {
    if (!autoLoad) return;
    setForm((prev) => (prev.load === "" ? { ...prev, load: autoLoad } : prev));
  }, [autoLoad]);

  const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

  // Rest timer from last completed set
  const lastCompleted = useMemo(() => {
    let latest: RackSetLog | null = null;
    for (const l of logs) {
      if (l.status !== "completed") continue;
      if (!latest || new Date(l.completed_at).getTime() > new Date(latest.completed_at).getTime())
        latest = l;
    }
    return latest;
  }, [logs]);
  const restSec = lastCompleted
    ? Math.max(0, Math.floor((now - new Date(lastCompleted.completed_at).getTime()) / 1000))
    : null;
  const prescribedRest = current?.exercise.rest_seconds ?? null;
  const restOver = prescribedRest != null && restSec != null && restSec > prescribedRest;

  // PR / leader / flag state
  const isLeader =
    current && todayLeaderByExercise.get(current.exercise.id)?.athleteId === athlete.id;
  const flashActive = !!flash && now - flash.at < FLASH_MS;
  const isPr = flash?.kind === "pr" && flashActive;
  const isFlag = flash?.kind === "flag" && flashActive;
  const isNewSet = flash?.kind === "set" && flashActive;

  // Grouped exercise list for collapsible view
  const exGroups = useMemo(() => {
    const seen = new Map<
      string,
      { ex: WorkoutExercise; sets: Array<{ pos: number; log: RackSetLog | null }> }
    >();
    for (const p of prescribed) {
      let g = seen.get(p.exercise.id);
      if (!g) {
        g = { ex: p.exercise, sets: [] };
        seen.set(p.exercise.id, g);
      }
      g.sets.push({
        pos: p.setPosition,
        log: doneMap.get(doneKey(p.exercise.id, p.setPosition)) ?? null,
      });
    }
    return [...seen.values()];
  }, [prescribed, doneMap]);

  // Flat printed "workout sheet" — every exercise + every set visible at once.
  const sheet = useMemo(() => {
    const out: Array<{
      ex: WorkoutExercise;
      label: string;
      max: number | null;
      rows: Array<{
        pos: number;
        reps: string | number | null;
        load: number | null;
        percent: number | null;
        vel: number | null;
        log: RackSetLog | null;
        idx: number;
        /** The one set a kid logs for this lift (its top set). */
        best: boolean;
      }>;
    }> = [];
    const byEx = new Map<string, number>();
    const liftLabels = exerciseLabels(
      Array.from(new Map(prescribedAll.map((p) => [p.exercise.id, p.exercise])).values()),
    );
    prescribedAll.forEach((p) => {
      let gi = byEx.get(p.exercise.id);
      if (gi == null) {
        gi = out.length;
        byEx.set(p.exercise.id, gi);
        const pb = personalBestFor(frozenRepMaxes, athlete.id, p.exercise);
        out.push({
          ex: p.exercise,
          label: liftLabels.get(p.exercise.id) ?? "",
          max: pb?.load ?? null,
          rows: [],
        });
      }
      const s = suggestLoad({
        athleteId: athlete.id,
        exercise: p.exercise,
        setRow: p.setRow,
        repMaxes: frozenRepMaxes,
        referenceExerciseName:
          (p.setRow?.percent_of_exercise_id ?? p.exercise.percent_of_exercise_id)
            ? (exerciseLib.find(
                (e) =>
                  e.id === (p.setRow?.percent_of_exercise_id ?? p.exercise.percent_of_exercise_id),
              )?.name ?? null)
            : null,
        formula,
      });
      out[gi]!.rows.push({
        pos: p.setPosition,
        reps: p.setRow?.reps ?? p.exercise.reps ?? null,
        load: s ? s.load : null,
        percent: p.setRow?.percent ?? p.exercise.percent ?? null,
        vel: p.setRow?.target_velocity_min ?? null,
        log: doneMap.get(doneKey(p.exercise.id, p.setPosition)) ?? null,
        // Tapping any row of a lift jumps to that lift's single log entry.
        idx: Math.max(
          0,
          prescribed.findIndex(
            (u) =>
              u.exercise.id === p.exercise.id &&
              (bestPosByEx.has(p.exercise.id) || u.setPosition === p.setPosition),
          ),
        ),
        best: bestPosByEx.get(p.exercise.id) === p.setPosition,
      });
    });
    return out;
  }, [
    prescribedAll,
    prescribed,
    bestPosByEx,
    doneMap,
    frozenRepMaxes,
    athlete.id,
    exerciseLib,
    formula,
  ]);

  const letter = current?.exercise.superset_group ?? null;
  const exNum = current ? exGroups.findIndex((g) => g.ex.id === current.exercise.id) + 1 : 0;
  const exLabel = current ? `${letter ?? String.fromCharCode(64 + exNum)}${exNum}` : "";

  // Log a lift's one best set (every lift on the card has its own box).
  const logBest = (
    g: { ex: WorkoutExercise },
    load: number | null,
    reps: number | null,
    status: "completed" | "skipped",
  ) => {
    const bestPos = bestPosByEx.get(g.ex.id);
    if (!workout || bestPos == null) return;
    const ov = overrides.get(g.ex.id) ?? null;
    const name = ov?.substitute_exercise_name ?? g.ex.exercise_name;
    const priorBest = personalBestFor(repMaxes, athlete.id, g.ex);
    const isPr = status === "completed" && load != null && !!priorBest && load > priorBest.load;
    onLog({
      workout_exercise_id: g.ex.id,
      set_position: bestPos,
      load: status === "completed" ? load : null,
      reps: status === "completed" ? reps : null,
      avg_velocity: null,
      time_seconds: null,
      distance_in: null,
      rpe: null,
      notes: null,
      status,
      active_workout_id: workout.id,
      review_reason: isPr ? "pr" : null,
    });
    if (isPr && load != null) {
      void notifyParent(athlete.id, "pr", { exercise_name: name, load, reps: reps ?? 0 });
    }
  };

  const doLog = (status: "completed" | "skipped") => {
    if (!current || !workout) return;
    let timeSec: number | null = null;
    let distIn: number | null = null;
    if (currentMeasurement === "seconds") {
      const raw = numOrNull(form.time);
      if (raw != null) {
        timeSec =
          form.timeUnit === "mph" && exerciseDistanceIn
            ? mphToSeconds(raw, exerciseDistanceIn)
            : raw;
      }
    } else if (currentMeasurement === "mph") {
      // Store canonically: distance (in) + elapsed seconds derived from the mph entry.
      const yd =
        numOrNull(form.distance) ?? (exerciseDistanceIn != null ? exerciseDistanceIn / 36 : null);
      distIn = yd != null ? yd * 36 : null;
      const mph = numOrNull(form.time);
      if (mph != null && distIn) timeSec = mphToSeconds(mph, distIn);
    } else if (currentMeasurement === "inches") {
      distIn = numOrNull(form.distance);
    }
    // A completed load-based set beats the athlete's stored rep-max load: real
    // PR, flag it via review_reason (override_status's CHECK constraint
    // doesn't allow 'pr' — review_reason is free text and is already read as
    // an equally-valid PR signal by the flash/confetti/FinishScreen logic).
    const loggedLoad = currentMeasurement === "load" ? numOrNull(form.load) : null;
    const priorBest = personalBestFor(repMaxes, athlete.id, current.exercise);
    const isPr =
      status === "completed" && loggedLoad != null && !!priorBest && loggedLoad > priorBest.load;
    onLog({
      workout_exercise_id: current.exercise.id,
      set_position: current.setPosition,
      load: loggedLoad,
      reps: numOrNull(form.reps),
      avg_velocity: currentMeasurement === "load" ? numOrNull(form.avg_velocity) : null,
      time_seconds: timeSec,
      distance_in: distIn,
      rpe: numOrNull(form.rpe),
      notes: form.notes.trim() || null,
      status,
      active_workout_id: workout.id,
      review_reason: isPr ? "pr" : null,
    });
    if (isPr && loggedLoad != null) {
      void notifyParent(athlete.id, "pr", {
        exercise_name: currentExerciseName,
        load: loggedLoad,
        reps: numOrNull(form.reps) ?? 0,
      });
    }
    setCursorOverride(null);
  };

  const isLive = !!workout && !finished && completedCount > 0;

  // Logging panel for the current set — rendered inline under its exercise row.
  const focusPanel = (() => {
    if (!current) return null;
    const lastResult = latestLogFor(logs, current.exercise.id, current.setPosition);
    const priorSame = priorLogFor(logs, current.exercise.id, current.setPosition, lastResult?.id);
    const pb = personalBestFor(repMaxes, athlete.id, current.exercise);
    const remainingInEx = current.setTotal - (current.setPosition - 1);
    const btnLabel = bestPosByEx.has(current.exercise.id)
      ? "Log best set"
      : remainingInEx === 1
        ? "Log last set"
        : `Log set ${current.setPosition}`;
    return (
      <div className="border-t border-primary/30 bg-primary/[0.04] px-2.5 py-2">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {bestPosByEx.has(current.exercise.id)
              ? "Log your best set"
              : `Set ${current.setPosition} of ${current.setTotal}`}
          </span>
          {restSec != null && (
            <div
              className={cn(
                "ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums",
                restOver
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <Timer className="h-3 w-3" />
              {formatDuration(restSec)}
              {prescribedRest != null && (
                <span className="opacity-60">/{formatDuration(prescribedRest)}</span>
              )}
            </div>
          )}
        </div>

        {restrictionConflict && (
          <div className="mb-2 flex items-start gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>
                {MOVEMENT_PATTERN_LABEL[restrictionConflict.pattern] ?? restrictionConflict.pattern}
              </strong>{" "}
              is restricted ({restrictionConflict.injury.description}) —{" "}
              {selfService
                ? "check with your coach before doing this set."
                : "swap this exercise from the ⋮ menu above."}
            </span>
          </div>
        )}

        {/* Only say the target weight/reps here if the table row above didn't
            already say it — no need for a third restatement before the
            input boxes below say it a fourth time. */}
        {(prescribedLoad == null && prescribedReps == null) || priorSame || pb ? (
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
            {prescribedLoad == null && prescribedReps == null && (
              <span className="text-base font-bold tabular-nums text-foreground">
                {suggested ? `~${suggested.load} lb` : "Coach's call"}
              </span>
            )}
            {priorSame && (
              <span>
                Last: {priorSame.load ?? "—"}
                {priorSame.load != null ? " lb" : ""}
                {priorSame.reps != null ? ` × ${priorSame.reps}` : ""}
              </span>
            )}
            {pb && (
              <span>
                Best: {pb.load} lb{pb.reps > 1 ? ` × ${pb.reps}` : ""}
              </span>
            )}
          </div>
        ) : null}

        {/* Inputs — only what's needed to log this set. Self-service shows a
            plain readout of the prescribed weight/reps with one "Edit" link
            instead of two input boxes already pre-filled with the same
            numbers — one tap to confirm, not a retype. */}
        <div className="mt-2 grid grid-cols-2 gap-2">
          {currentMeasurement === "load" &&
            (selfService && !editingValues && form.load !== "" && form.reps !== "" ? (
              <div className="col-span-2 flex items-center justify-between gap-2 rounded-md bg-background/60 px-3 py-2">
                <span className="text-4xl font-bold tabular-nums">
                  {form.load} lb × {form.reps}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingValues(true)}
                  className="shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  Edit
                </button>
              </div>
            ) : (
              <>
                <NumInput
                  label="Weight"
                  value={form.load}
                  onChange={(v) => setForm({ ...form, load: v })}
                  suffix="lb"
                  size="lg"
                />
                <NumInput
                  label="Reps"
                  value={form.reps}
                  onChange={(v) => setForm({ ...form, reps: v })}
                  size="lg"
                />
              </>
            ))}
          {currentMeasurement === "seconds" && (
            <div className="col-span-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Time
                </span>
                {exerciseDistanceIn != null && (
                  <div className="inline-flex overflow-hidden rounded border border-border/60 text-[9px] font-semibold uppercase">
                    <button
                      type="button"
                      className={cn(
                        "px-2 py-1",
                        form.timeUnit === "s"
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted/30 text-muted-foreground",
                      )}
                      onClick={() => setForm({ ...form, timeUnit: "s" })}
                    >
                      s
                    </button>
                    <button
                      type="button"
                      className={cn(
                        "px-2 py-1",
                        form.timeUnit === "mph"
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted/30 text-muted-foreground",
                      )}
                      onClick={() => setForm({ ...form, timeUnit: "mph" })}
                    >
                      mph
                    </button>
                  </div>
                )}
              </div>
              <NumInput
                label=""
                value={form.time}
                onChange={(v) => setForm({ ...form, time: v })}
                suffix={form.timeUnit}
                size="lg"
              />
            </div>
          )}
          {currentMeasurement === "inches" && (
            <div className="col-span-2">
              <NumInput
                label="Distance"
                value={form.distance}
                onChange={(v) => setForm({ ...form, distance: v })}
                suffix="in"
                size="lg"
              />
            </div>
          )}
          {currentMeasurement === "mph" && (
            <>
              <NumInput
                label="Speed"
                value={form.time}
                onChange={(v) => setForm({ ...form, time: v })}
                suffix="mph"
                size="lg"
              />
              <NumInput
                label="Dist"
                value={form.distance}
                onChange={(v) => setForm({ ...form, distance: v })}
                suffix="yd"
                size="lg"
              />
            </>
          )}
          {currentMeasurement === "reps" && (
            <div className="col-span-2">
              {selfService && !editingValues && form.reps !== "" ? (
                <div className="flex items-center justify-between gap-2 rounded-md bg-background/60 px-3 py-2">
                  <span className="text-4xl font-bold tabular-nums">{form.reps} reps</span>
                  <button
                    type="button"
                    onClick={() => setEditingValues(true)}
                    className="shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Edit
                  </button>
                </div>
              ) : (
                <NumInput
                  label="Reps"
                  value={form.reps}
                  onChange={(v) => setForm({ ...form, reps: v })}
                  size="lg"
                />
              )}
            </div>
          )}
        </div>

        {/* RPE/velocity extras are a coach's analysis tool, not something an
            athlete logging their own set needs to see. */}
        {!selfService && (
          <>
            <button
              type="button"
              onClick={() => setShowExtra(!showExtra)}
              className="mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {showExtra ? "Hide extras" : "Add RPE / more"}
            </button>
            {showExtra && (
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                {currentMeasurement === "load" && (
                  <NumInput
                    label="Vel"
                    value={form.avg_velocity}
                    onChange={(v) => setForm({ ...form, avg_velocity: v })}
                    suffix="m/s"
                  />
                )}
                {currentMeasurement !== "reps" && (
                  <NumInput
                    label="Reps"
                    value={form.reps}
                    onChange={(v) => setForm({ ...form, reps: v })}
                  />
                )}
                <NumInput
                  label="RPE"
                  value={form.rpe}
                  onChange={(v) => setForm({ ...form, rpe: v })}
                />
              </div>
            )}
          </>
        )}
        {currentMeasurement === "seconds" &&
          form.timeUnit === "mph" &&
          exerciseDistanceIn != null &&
          form.time && (
            <div className="mt-1 text-[10px] text-muted-foreground">
              ≈ {mphToSeconds(Number(form.time), exerciseDistanceIn).toFixed(2)}s over{" "}
              {(exerciseDistanceIn / 36).toFixed(0)}y
            </div>
          )}
        {currentMeasurement === "mph" && form.time && Number(form.distance) > 0 && (
          <div className="mt-1 text-[10px] text-muted-foreground">
            ≈ {mphToSeconds(Number(form.time), Number(form.distance) * 36).toFixed(2)}s over{" "}
            {Number(form.distance)}y
          </div>
        )}

        <div className="mt-2 flex items-center gap-1.5">
          <Button
            className="h-11 flex-1 gap-1.5 text-sm font-semibold shadow-[0_0_0_1px_color-mix(in_oklab,var(--neon-primary)_35%,transparent),0_0_18px_-2px_color-mix(in_oklab,var(--neon-primary)_55%,transparent)] hover:shadow-[0_0_0_1px_color-mix(in_oklab,var(--neon-primary)_55%,transparent),0_0_26px_-2px_color-mix(in_oklab,var(--neon-primary)_75%,transparent)] transition-shadow"
            onClick={() => doLog("completed")}
          >
            <Check className="h-4 w-4" /> {btnLabel}
          </Button>
          <Button
            variant="outline"
            className="h-11 w-11 p-0"
            onClick={() => doLog("skipped")}
            title="Skip / miss"
          >
            <X className="h-4 w-4" />
          </Button>
          <NotePopover value={form.notes} onChange={(v) => setForm({ ...form, notes: v })} />
        </div>

        {current.exercise.notes && (
          <div className="mt-1.5 rounded-md border border-border/40 bg-muted/30 px-2 py-1 text-[10px] text-muted-foreground">
            <span className="font-semibold text-foreground">Coach:</span> {current.exercise.notes}
          </div>
        )}
      </div>
    );
  })();

  return (
    <Card
      className={cn(
        "relative flex flex-col overflow-y-auto overscroll-contain border transition-all duration-200",
        focused ? "max-h-none" : "max-h-[calc(100dvh-9rem)]",
        "shadow-[0_1px_2px_rgba(0,0,0,0.05),0_8px_24px_-12px_rgba(0,0,0,0.25)]",
        compact && !focused ? "gap-1.5" : "gap-2",

        // Neon HUD state layering — PR (violet) beats flag beats new-set beats live.
        isPr && "neon-pr",
        isFlag && "border-red-500 ring-2 ring-red-500/40",
        isNewSet && !isPr && !isFlag && "border-primary/60 bg-primary/[0.04]",
        !isPr && !isFlag && isLive && "neon-live",
        !isPr && !isFlag && !isNewSet && !isLive && "border-border/60",
      )}
    >
      {/* Live indicator — top-left, only when a set has been logged and workout isn't done */}
      {isLive && !isPr && !isFlag && (
        <div className="pointer-events-none absolute left-2 top-2 z-10 flex items-center gap-1 rounded-md bg-background/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-primary backdrop-blur-sm">
          <span className="live-dot" aria-hidden />
          Live
        </div>
      )}

      {/* Flash overlay label */}
      {flashActive && (
        <div
          className={cn(
            "pointer-events-none absolute right-2 top-2 z-10 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider animate-fade-in",
            isPr
              ? "bg-[var(--neon-accent)] text-white shadow-[0_0_18px_-2px_var(--neon-accent)]"
              : isFlag
                ? "bg-red-500 text-white"
                : "bg-primary text-primary-foreground",
          )}
        >
          {isPr ? "PR!" : isFlag ? "Review" : "New set"}
        </div>
      )}
      {isPr && <ConfettiBurst />}

      {/* Header — self-service drops the coach's tools (swap/injure) and the
          redundant expand/back control, since the outer "Back to list"
          button already covers leaving this screen. */}
      <header
        className={cn("flex items-start justify-between gap-2 px-3", compact ? "pt-2" : "pt-3")}
      >
        {selfService ? (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Avatar name={athleteDisplayName(athlete)} color={team?.color ?? null} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h3 className="truncate text-xl font-bold tracking-tight">
                  {athleteDisplayName(athlete)}
                </h3>
                {isLeader && (
                  <Trophy className="h-3.5 w-3.5 text-amber-500" aria-label="Top load today" />
                )}
              </div>
              <div className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                {workout && <span className="truncate">{workout.name}</span>}
              </div>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={onToggleFocus}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              title={focused ? "Back to grid" : "Expand this athlete"}
            >
              <Avatar
                name={athleteDisplayName(athlete)}
                color={team?.color ?? null}
                size={compact && !focused ? "md" : "lg"}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <h3
                    className={cn(
                      "truncate font-bold tracking-tight",
                      focused
                        ? "text-xl"
                        : compactCard
                          ? "text-lg leading-tight"
                          : compact
                            ? "text-base"
                            : "text-lg",
                    )}
                  >
                    {athleteDisplayName(athlete)}
                  </h3>
                  {isLeader && (
                    <Trophy className="h-3.5 w-3.5 text-amber-500" aria-label="Top load today" />
                  )}
                </div>
                <div className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                  {!compactCard && team && <span className="truncate">{team.name}</span>}
                  {!compactCard && workout && <span className="truncate">· {workout.name}</span>}
                  {lastCompleted && (
                    <span className="whitespace-nowrap">
                      · {relTime(new Date(lastCompleted.completed_at).getTime(), now)} ago
                    </span>
                  )}
                </div>
              </div>
              <span
                className={cn(
                  "ml-1 flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold",
                  focused
                    ? "bg-muted text-foreground"
                    : "bg-primary/10 text-primary ring-1 ring-primary/30",
                )}
              >
                {focused ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" />{" "}
                    <span className="hidden sm:inline">Back</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" />
                    {!compactCard && <span className="hidden sm:inline"> Expand</span>}
                  </>
                )}
              </span>
            </button>

            <TileActions
              onRemove={onRemove}
              onSwapWorkout={onSetWorkout}
              workouts={workouts}
              programs={programs}
              athleteProgramId={athlete.program_id}
              athleteId={athlete.id}
              athleteName={athleteDisplayName(athlete)}
              currentWorkoutId={workout?.id ?? null}
              currentExerciseId={current?.exercise.id ?? null}
              currentExerciseLabel={currentExerciseName}
              hasOverride={!!currentOverride}
              exerciseLib={exerciseLib as { id: string; name: string }[]}
              onSwapExercise={(sub) => {
                if (!current) return;
                onSwapExercise({
                  workout_exercise_id: current.exercise.id,
                  substitute_exercise_id: sub.id,
                  substitute_exercise_name: sub.name,
                  reason: sub.reason ?? null,
                });
              }}
              onClearSwap={() => current && onClearSwap(current.exercise.id)}
              onMarkOut={onMarkOut}
            />
          </>
        )}
      </header>

      {/* Progress */}
      <div className="px-3">
        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
          <span className="tabular-nums">
            {completedCount}/{totalSets} logged · {pct}%
          </span>
          {!finished && !compactCard && totalSets - completedCount > 0 && (
            <span className="tabular-nums">
              ~{estimateRemaining(prescribed, completedCount)}m left
            </span>
          )}
        </div>
        <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-all",
              finished ? "bg-emerald-500" : "bg-primary",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {workout && (
        <div className="flex items-center gap-2 px-3 text-[11px] text-muted-foreground">
          {pickedWeekDay && (
            <span className="font-semibold text-foreground">
              Wk {pickedWeekDay.week} · Day {pickedWeekDay.day}
            </span>
          )}
          <button
            type="button"
            onClick={() => onSetWorkout(null)}
            className="ml-auto font-semibold uppercase tracking-wide underline-offset-2 hover:text-foreground hover:underline"
          >
            Change day
          </button>
        </div>
      )}

      {/* Body */}
      {!workout ? (
        <WeekDayPicker
          athlete={athlete}
          programWorkouts={programWorkouts}
          workouts={workouts}
          programs={programs}
          todayWorkoutId={todayWorkoutId}
          onPick={onSetWorkout}
        />
      ) : finished && !reopened ? (
        <FinishScreen
          athlete={athlete}
          logs={logs}
          onReopen={() => {
            setCursorOverride(prescribed.length - 1);
            setReopened(true);
          }}
        />
      ) : (
        /* Focus view — only the current exercise prints its full set table;
           everything else is a tappable one-line "done / up next" summary. */
        <div className="px-2 pb-2">
          {/* Self-service only ever shows the exercise in front of the
              athlete right now — the cursor already auto-advances, so
              there's nothing else worth tapping into. */}
          {!selfService && !compactCard && sheet.length > 1 && (
            <button
              type="button"
              onClick={() => setSheetExpanded((v) => !v)}
              className="mb-1 ml-auto block text-[10px] font-medium text-muted-foreground hover:text-foreground"
            >
              {sheetExpanded ? "Show current exercise only" : "Show full workout sheet"}
            </button>
          )}
          {sheet.map((g) => {
            const isActive = current?.exercise.id === g.ex.id;
            const ov = overrides.get(g.ex.id) ?? null;
            const name = ov?.substitute_exercise_name ?? g.ex.exercise_name;
            const showVel = g.rows.some((r) => r.vel != null);
            const doneCount = g.rows.filter((r) => r.log?.status === "completed").length;
            const allDone = doneCount === g.rows.length;
            const badgeClass = cn(
              "grid h-4 w-6 shrink-0 place-items-center rounded-[3px] text-[9px] font-bold text-white",
              allDone ? "bg-emerald-500" : (SUPERSET_ACCENT[g.label[0]!] ?? "bg-slate-500"),
            );

            if (!isActive && selfService) return null;

            if (!isActive && !sheetExpanded) {
              return (
                <button
                  key={g.ex.id}
                  type="button"
                  onClick={() =>
                    setCursorOverride(
                      g.rows.find((r) => r.log?.status !== "completed")?.idx ?? g.rows[0].idx,
                    )
                  }
                  className="mt-1.5 flex w-full items-center gap-1.5 rounded-md border border-border/50 bg-muted/20 px-1.5 py-1.5 text-left hover:bg-muted/40"
                >
                  <span className={badgeClass}>{g.label}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] font-semibold uppercase tracking-tight text-muted-foreground">
                    {name}
                  </span>
                  <span className="shrink-0 text-[10px] font-medium tabular-nums text-muted-foreground">
                    {doneCount}/{g.rows.length}
                  </span>
                  {allDone && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />}
                </button>
              );
            }

            return (
              <div
                key={g.ex.id}
                className="mt-1.5 overflow-hidden rounded-md border border-border/50"
              >
                <div
                  className={cn(
                    "flex items-center gap-1.5 px-1.5 py-1",
                    isActive ? "bg-primary/10" : "bg-muted/40",
                  )}
                >
                  <span className={badgeClass}>{g.label}</span>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold uppercase tracking-tight">
                    {name}
                  </span>
                  {g.max != null && (
                    <span className="shrink-0 text-[9px] font-semibold uppercase tabular-nums text-muted-foreground">
                      Max {g.max}
                    </span>
                  )}
                </div>

                {compactCard ? (
                  <div className="flex flex-wrap gap-1 px-2 py-1.5">
                    {g.rows.map((r) => {
                      const done = r.log?.status === "completed";
                      const skipped = r.log?.status === "skipped";
                      const wt = done ? (r.log?.load ?? "—") : (r.load ?? "—");
                      const reps = done ? (r.log?.reps ?? "—") : (r.reps ?? "—");
                      return (
                        <span
                          key={r.pos}
                          className={cn(
                            "rounded-md border px-1.5 py-0.5 text-sm font-semibold tabular-nums",
                            r.best
                              ? "border-primary bg-primary/15 text-foreground"
                              : "border-border/50 bg-muted/30 text-muted-foreground",
                            done &&
                              "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                            skipped && "line-through opacity-60",
                          )}
                        >
                          {reps}
                          <span className="px-0.5 text-[10px] font-normal opacity-60">×</span>
                          {wt}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <table className="w-full table-fixed border-collapse text-sm tabular-nums">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        <th className="w-16 px-1.5 py-1 text-left font-medium">Set</th>
                        <th className="px-1 py-0.5 text-left font-medium">Reps</th>
                        <th className="px-1 py-0.5 text-left font-medium">Wt</th>
                        {showVel && <th className="w-12 px-1 py-0.5 text-left font-medium">Vel</th>}
                        <th className="w-8 px-1 py-0.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {g.rows.map((r) => {
                        const done = r.log?.status === "completed";
                        const skipped = r.log?.status === "skipped";
                        const isCurrent =
                          current?.exercise.id === g.ex.id &&
                          (bestPosByEx.has(g.ex.id) ? r.best : current.setPosition === r.pos);
                        return (
                          <tr
                            key={r.pos}
                            onClick={() => setCursorOverride(r.idx)}
                            className={cn(
                              "cursor-pointer border-t border-border/30",
                              done && "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                              skipped && "text-muted-foreground line-through",
                              isCurrent && !done && "bg-primary/10 font-semibold",
                            )}
                          >
                            <td className="px-1.5 py-1.5">
                              {r.pos}
                              {r.best && g.rows.length > 1 && (
                                <span className="ml-1 rounded bg-primary/20 px-1 text-[9px] font-bold uppercase text-primary">
                                  Best
                                </span>
                              )}
                            </td>
                            <td className="px-1.5 py-1.5">
                              {done ? (r.log?.reps ?? "—") : (r.reps ?? "—")}
                            </td>
                            <td className="px-1.5 py-1.5 font-semibold">
                              {done ? (r.log?.load ?? "—") : (r.load ?? "—")}
                            </td>
                            {showVel && (
                              <td className="px-1 py-1">
                                {done
                                  ? (r.log?.avg_velocity ?? "—")
                                  : r.vel != null
                                    ? `${r.vel}`
                                    : "—"}
                              </td>
                            )}
                            <td className="px-1.5 py-1.5 text-right">
                              {done ? (
                                <Check className="ml-auto h-4 w-4" />
                              ) : isCurrent ? (
                                <span className="ml-auto block h-1.5 w-1.5 rounded-full bg-primary" />
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                {bestPosByEx.has(g.ex.id)
                  ? (() => {
                      const top = g.rows.find((r) => r.best) ?? g.rows[g.rows.length - 1];
                      return (
                        <BestSetRow
                          // Start over if the planned weight shows up late (e.g. a late max).
                          key={`${g.ex.id}:${top?.load ?? "none"}:${top?.reps ?? "none"}`}
                          compact={compactCard}
                          planLoad={top?.load ?? null}
                          planReps={top?.reps ?? null}
                          log={top?.log ?? null}
                          onLog={(load, reps, status) => logBest(g, load, reps, status)}
                        />
                      );
                    })()
                  : isActive && focusPanel}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ============================================================================
// Tile helpers — data lookups
// ============================================================================

function latestLogFor(logs: RackSetLog[], exId: string, setPos: number): RackSetLog | null {
  return logs.find((l) => l.workout_exercise_id === exId && l.set_position === setPos) ?? null;
}

function priorLogFor(
  logs: RackSetLog[],
  exId: string,
  setPos: number,
  excludeId?: string,
): RackSetLog | null {
  // Look for the same set position from a prior session — currently we only have today's logs,
  // so fall back to the previous set of the same exercise if today has no prior log.
  const forEx = logs
    .filter((l) => l.workout_exercise_id === exId && l.id !== excludeId && l.status === "completed")
    .sort((a, b) => b.set_position - a.set_position);
  return forEx.find((l) => l.set_position < setPos) ?? forEx[0] ?? null;
}

function personalBestFor(
  repMaxes: RepMax[],
  athleteId: string,
  ex: WorkoutExercise,
): { load: number; reps: number } | null {
  const candidates = repMaxes.filter(
    (r) =>
      r.athlete_id === athleteId &&
      ((ex.exercise_id && r.exercise_id === ex.exercise_id) ||
        r.exercise_name?.toLowerCase() === ex.exercise_name.toLowerCase()),
  );
  if (candidates.length === 0) return null;
  const best = candidates.reduce((a, b) => (b.load > a.load ? b : a));
  return { load: best.load, reps: best.reps };
}

function estimateRemaining(prescribed: Array<{ exercise: WorkoutExercise }>, done: number): number {
  const remaining = prescribed.slice(done);
  const totalSec = remaining.reduce((sum, p) => sum + (p.exercise.rest_seconds ?? 90) + 30, 0);
  return Math.max(1, Math.round(totalSec / 60));
}

// ============================================================================
// Tile helpers
// ============================================================================

/**
 * What a kid sees after adding themselves: pick the PROGRAM, then the WEEKS are
 * listed, then the DAYS are listed, or tap Today. Their own program is listed
 * first and marked, and this week / today's day are outlined as a hint, but
 * nothing loads until the kid taps a day.
 */
function WeekDayPicker({
  athlete,
  programWorkouts: legacyRows,
  workouts,
  programs,
  todayWorkoutId,
  onPick,
}: {
  athlete: Athlete;
  programWorkouts: ProgramWorkout[];
  workouts: Workout[];
  programs: Program[];
  todayWorkoutId: string | null;
  onPick: (workoutId: string | null) => void;
}) {
  // Programs built in the Programs page keep their workouts in sessions, not in the old flat
  // table, so both are read. Otherwise those programs never showed up here.
  const { data: phasesAll = [] } = useQuery(programPhasesAllQO);
  const { data: cyclesAll = [] } = useQuery(programCyclesAllQO);
  const { data: sessionsAll = [] } = useQuery(programSessionsAllQO);
  const programWorkouts = useMemo(
    () =>
      mergeProgramWorkouts(
        legacyRows,
        sessionsAsProgramWorkouts(phasesAll, cyclesAll, sessionsAll),
      ),
    [legacyRows, phasesAll, cyclesAll, sessionsAll],
  );
  const [programId, setProgramId] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const workoutName = (id: string) => workouts.find((w) => w.id === id)?.name ?? "Workout";

  // Every program is listed: the kid's own first, then the ones with workouts. A program with no
  // workouts yet is shown dimmed so the coach can see it exists.
  const withWorkouts = useMemo(
    () => new Set(programWorkouts.map((pw) => pw.program_id)),
    [programWorkouts],
  );
  const choices = useMemo(
    () =>
      [...programs].sort(
        (a, b) =>
          Number(b.id === athlete.program_id) - Number(a.id === athlete.program_id) ||
          Number(withWorkouts.has(b.id)) - Number(withWorkouts.has(a.id)) ||
          a.name.localeCompare(b.name),
      ),
    [programs, withWorkouts, athlete.program_id],
  );

  const rows = useMemo(
    () =>
      programWorkouts
        .filter((pw) => pw.program_id === programId)
        .sort((a, b) => a.week - b.week || a.day - b.day || a.position - b.position),
    [programWorkouts, programId],
  );
  const weeks = useMemo(() => Array.from(new Set(rows.map((r) => r.week))), [rows]);
  const todayRow = todayWorkoutId
    ? (rows.find((r) => r.workout_id === todayWorkoutId) ?? null)
    : null;
  const program = programs.find((p) => p.id === programId) ?? null;

  const step = (n: number, text: string) => (
    <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
      {n} · {text}
    </div>
  );
  const row =
    "flex min-h-12 w-full items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-left transition-colors hover:bg-muted/50 active:scale-[0.99]";
  const crumb = (label: string, onBack: () => void) => (
    <button
      type="button"
      onClick={onBack}
      className="mb-2 flex max-w-full items-center gap-1 truncate rounded-md bg-muted/40 px-2 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
    >
      <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );

  // Nothing to pick from: fall back to the full program browser.
  if (choices.length === 0) {
    return (
      <div className="space-y-2 px-3 pb-3 pt-2 text-center">
        <p className="text-xs text-muted-foreground">No program has workouts yet.</p>
        <HierarchicalWorkoutPickerTrigger
          programs={programs}
          workouts={workouts}
          athleteProgramId={athlete.program_id}
          currentWorkoutId={null}
          onPick={onPick}
          trigger={
            <Button size="sm" variant="outline" className="h-9 w-full gap-1.5 text-xs">
              <BookOpen className="h-3.5 w-3.5" /> Choose workout
            </Button>
          }
        />
      </div>
    );
  }

  // Step 1: program (with the Today shortcut)
  if (programId == null) {
    return (
      <div className="space-y-3 px-3 pb-3 pt-2">
        {todayWorkoutId ? (
          <Button
            className="h-12 w-full gap-1.5 text-base font-semibold"
            onClick={() => onPick(todayWorkoutId)}
          >
            <CalendarCheck className="h-4 w-4" /> Today
            <span className="font-normal opacity-80">· {workoutName(todayWorkoutId)}</span>
          </Button>
        ) : (
          <div className="rounded-md bg-muted/40 px-3 py-2 text-center text-xs text-muted-foreground">
            Nothing is scheduled for today. Pick a program, week and day.
          </div>
        )}
        <div>
          {step(1, "Pick your program")}
          <div className="space-y-1.5">
            {choices.map((p) => {
              const empty = !withWorkouts.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={empty}
                  onClick={() => {
                    setProgramId(p.id);
                    setWeek(null);
                  }}
                  className={cn(row, empty && "cursor-not-allowed opacity-50 hover:bg-muted/20")}
                >
                  <span className="truncate text-base font-bold">{p.name}</span>
                  {empty ? (
                    <span className="shrink-0 text-[10px] font-semibold uppercase text-muted-foreground">
                      No workouts yet
                    </span>
                  ) : (
                    p.id === athlete.program_id && (
                      <span className="shrink-0 rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-primary">
                        Your program
                      </span>
                    )
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // Step 2: weeks are listed
  if (week == null) {
    return (
      <div className="px-3 pb-3 pt-2">
        {crumb(program?.name ?? "Program", () => setProgramId(null))}
        {step(2, "Pick your week")}
        <div className="space-y-1.5">
          {weeks.map((w) => {
            const count = rows.filter((r) => r.week === w).length;
            return (
              <button
                key={w}
                type="button"
                onClick={() => setWeek(w)}
                className={cn(row, todayRow?.week === w && "ring-1 ring-primary/60")}
              >
                <span className="text-base font-bold">Week {w}</span>
                <span className="text-xs text-muted-foreground">
                  {count} day{count === 1 ? "" : "s"}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Step 3: days are listed
  return (
    <div className="px-3 pb-3 pt-2">
      {crumb(`${program?.name ?? "Program"} · Week ${week}`, () => setWeek(null))}
      {step(3, "Pick your day")}
      <div className="space-y-1.5">
        {rows
          .filter((r) => r.week === week)
          .map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onPick(r.workout_id)}
              className={cn(row, todayRow?.id === r.id && "ring-1 ring-primary/60")}
            >
              <span className="text-base font-bold">Day {r.day}</span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {workoutName(r.workout_id)}
              </span>
            </button>
          ))}
      </div>
    </div>
  );
}

/**
 * The ONE thing logged for a lifting exercise: the athlete's best set. Weight and
 * reps start from the planned top set; a wild weight asks "log anyway?" first.
 * Every lift on the card has its own, so the whole workout is visible at once.
 */
function BestSetRow({
  compact = false,
  planLoad,
  planReps,
  log,
  onLog,
}: {
  compact?: boolean;
  planLoad: number | null;
  planReps: string | number | null;
  log: RackSetLog | null;
  onLog: (load: number | null, reps: number | null, status: "completed" | "skipped") => void;
}) {
  const planRepsText = planReps != null ? (String(planReps).match(/\d+/)?.[0] ?? "") : "";
  const [load, setLoad] = useState(planLoad != null ? String(planLoad) : "");
  const [reps, setReps] = useState(planRepsText);
  const [editing, setEditing] = useState(false);
  const [warn, setWarn] = useState<number | null>(null);
  const done = log?.status === "completed";
  const skipped = log?.status === "skipped";

  const submit = () => {
    const loadNum = load.trim() === "" ? null : Number(load);
    const repsNum = reps.trim() === "" ? null : Number(reps);
    if (warn == null && loadNum != null && planLoad) {
      const jump = implausibleJump(loadNum, planLoad, false);
      if (jump != null) {
        setWarn(jump);
        return;
      }
    }
    setWarn(null);
    setEditing(false);
    onLog(loadNum, repsNum, "completed");
  };

  if ((done || skipped) && !editing) {
    return (
      <div
        className={cn(
          "flex items-center gap-2 border-t px-2.5",
          compact ? "py-1.5" : "py-2",
          done ? "border-emerald-500/30 bg-emerald-500/10" : "border-border/40 bg-muted/30",
        )}
      >
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          Best set
        </span>
        {done ? (
          <>
            <Check className="h-4 w-4 text-emerald-500" />
            <span className="text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              {log?.load ?? "—"} lb × {log?.reps ?? "—"}
            </span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">Skipped</span>
        )}
        <button
          type="button"
          onClick={() => {
            setLoad(log?.load != null ? String(log.load) : load);
            setReps(log?.reps != null ? String(log.reps) : reps);
            setEditing(true);
          }}
          className="ml-auto text-[11px] font-semibold uppercase tracking-wide text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Edit
        </button>
      </div>
    );
  }

  if (compact) {
    // Tight one-line version for the shared screen: lb, reps, Log, skip.
    return (
      <div className="border-t border-primary/30 bg-primary/[0.04] px-2 py-1.5">
        <div className="flex items-center gap-1.5">
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
            <NumInput
              label="Weight (lb)"
              placeholder="lb"
              value={load}
              onChange={(v) => {
                setLoad(v);
                setWarn(null);
              }}
              size="sm"
            />
            <NumInput label="Reps" placeholder="reps" value={reps} onChange={setReps} size="sm" />
          </div>
          <Button className="h-10 shrink-0 gap-1 px-3 font-semibold" onClick={submit}>
            <Check className="h-4 w-4" /> {warn != null ? "Anyway" : "Log"}
          </Button>
          {!done && (
            <Button
              variant="outline"
              className="h-10 w-9 shrink-0 p-0"
              onClick={() => onLog(null, null, "skipped")}
              title="Skip / miss"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
        {warn != null && (
          <div className="mt-1 flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {Math.round(Math.abs(warn) * 100)}% {warn > 0 ? "above" : "below"} plan. Check it, then
            tap Anyway.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="border-t border-primary/30 bg-primary/[0.04] px-2.5 py-2">
      <div className="flex items-end gap-2">
        <span className="mb-3 w-12 shrink-0 text-[10px] font-bold uppercase leading-tight tracking-wider text-muted-foreground">
          Best set
        </span>
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
          <NumInput
            label="Weight"
            value={load}
            onChange={(v) => {
              setLoad(v);
              setWarn(null);
            }}
            suffix="lb"
            size="md"
          />
          <NumInput label="Reps" value={reps} onChange={setReps} size="md" />
        </div>
        <Button className="h-12 shrink-0 gap-1 px-3 font-semibold" onClick={submit}>
          <Check className="h-4 w-4" /> {warn != null ? "Log anyway" : "Log"}
        </Button>
        {!done && (
          <Button
            variant="outline"
            className="h-12 w-10 shrink-0 p-0"
            onClick={() => onLog(null, null, "skipped")}
            title="Skip / miss"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
      {warn != null && (
        <div className="mt-1.5 flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-600 dark:text-amber-400">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          That is {Math.round(Math.abs(warn) * 100)}% {warn > 0 ? "above" : "below"} the plan. Check
          the weight, then tap Log anyway.
        </div>
      )}
    </div>
  );
}

function NumInput({
  label,
  value,
  onChange,
  suffix,
  size = "md",
  placeholder = "—",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suffix?: string;
  placeholder?: string;
  // "lg" is for the set actually being logged — readable at a glance from a
  // few feet off the rack. "md" (default) stays compact for the RPE/
  // velocity extras, which are a coach's own follow-up, not a mid-lift read.
  size?: "sm" | "md" | "lg";
}) {
  return (
    <label className="relative flex min-w-0 flex-col">
      {size !== "sm" && (
        <span
          className={cn(
            "mb-0.5 truncate font-semibold uppercase tracking-wide text-muted-foreground",
            size === "lg" ? "text-xs" : "text-[10px]",
          )}
        >
          {label}
          {suffix && <span className="ml-1 opacity-70">({suffix})</span>}
        </span>
      )}
      <Input
        value={value}
        onChange={(e) => onChange(sanitizeNumInput(e.target.value))}
        inputMode="decimal"
        placeholder={placeholder}
        aria-label={label}
        className={cn(
          "w-full min-w-0 px-1 text-center font-mono font-bold tabular-nums",
          size === "lg" ? "h-20 text-4xl" : size === "sm" ? "h-10 text-lg" : "h-12 text-lg",
        )}
      />
    </label>
  );
}

// Digits + at most one decimal point, no sign — a mid-set weight/rep/time
// entry is never negative, and a stray "-" or second "." typo shouldn't
// reach the DB.
function sanitizeNumInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  const firstDot = cleaned.indexOf(".");
  if (firstDot === -1) return cleaned;
  return cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "");
}

function NotePopover({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="h-8 px-2" title="Coach note">
          <StickyNote className={cn("h-3.5 w-3.5", value && "text-primary")} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-2">
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Coach note for this set"
          className="min-h-[80px] text-xs"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TileActions({
  onRemove,
  onSwapWorkout,
  workouts,
  programs,
  athleteProgramId,
  athleteId,
  athleteName,
  currentWorkoutId,
  currentExerciseId,
  currentExerciseLabel,
  hasOverride,
  exerciseLib,
  onSwapExercise,
  onClearSwap,
  onMarkOut,
}: {
  onRemove: () => void;
  onSwapWorkout: (wid: string | null) => void;
  workouts: Workout[];
  programs: Program[];
  athleteProgramId: string | null;
  athleteId: string;
  athleteName: string;
  currentWorkoutId: string | null;
  currentExerciseId: string | null;
  currentExerciseLabel: string;
  hasOverride: boolean;
  exerciseLib: { id: string; name: string }[];
  onSwapExercise: (sub: { id: string | null; name: string; reason?: string | null }) => void;
  onClearSwap: () => void;
  onMarkOut: (reason: string) => void;
}) {
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapSearch, setSwapSearch] = useState("");
  const [swapReason, setSwapReason] = useState("injury");
  const [customName, setCustomName] = useState("");
  const [confirmReason, setConfirmReason] = useState<"injured" | "excused" | null>(null);

  return (
    <div className="flex items-center gap-0.5">
      <HierarchicalWorkoutPickerTrigger
        programs={programs}
        workouts={workouts}
        athleteProgramId={athleteProgramId}
        currentWorkoutId={currentWorkoutId}
        onPick={onSwapWorkout}
        trigger={
          <Button size="icon" variant="ghost" className="h-8 w-8" title="Change workout">
            <BookOpen className="h-4 w-4" />
          </Button>
        }
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" className="h-8 w-8">
            <MoreVertical className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem asChild>
            <Link to="/athletes/$id" params={{ id: athleteId }} className="cursor-pointer">
              <UserRound className="mr-2 h-3.5 w-3.5" /> Open profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/leaderboards" className="cursor-pointer">
              <Trophy className="mr-2 h-3.5 w-3.5" /> Leaderboards
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!currentExerciseId} onClick={() => setSwapOpen(true)}>
            <Replace className="mr-2 h-3.5 w-3.5" /> Swap exercise…
          </DropdownMenuItem>
          {hasOverride && (
            <DropdownMenuItem onClick={onClearSwap}>
              <RotateCw className="mr-2 h-3.5 w-3.5" /> Revert to prescribed
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setConfirmReason("injured")}>
            <HeartPulse className="mr-2 h-3.5 w-3.5" /> Mark injured (remove)
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setConfirmReason("excused")}>
            <HeartPulse className="mr-2 h-3.5 w-3.5" /> Mark excused / out
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onRemove}>
            <ArrowRightLeft className="mr-2 h-3.5 w-3.5" /> Remove from grid
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={!!confirmReason} onOpenChange={(open) => !open && setConfirmReason(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Mark {athleteName} {confirmReason === "injured" ? "injured" : "excused"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This logs today's attendance as {confirmReason} and removes {athleteName} from the
              grid. You can re-add them from an empty slot afterward if this was a mistake.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmReason) onMarkOut(confirmReason);
                setConfirmReason(null);
              }}
            >
              {confirmReason === "injured" ? "Mark injured" : "Mark excused"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={swapOpen} onOpenChange={setSwapOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Swap exercise</DialogTitle>
            <DialogDescription>
              Replace <span className="font-medium text-foreground">{currentExerciseLabel}</span>{" "}
              for this athlete in this session only.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Reason</Label>
              <select
                className="mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm"
                value={swapReason}
                onChange={(e) => setSwapReason(e.target.value)}
              >
                <option value="injury">Injury / modification</option>
                <option value="equipment">Equipment unavailable</option>
                <option value="coach">Coach decision</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Substitute from library</Label>
              <Command className="mt-1 rounded-md border">
                <CommandInput
                  placeholder="Search exercises…"
                  value={swapSearch}
                  onValueChange={setSwapSearch}
                />
                <CommandList className="max-h-48">
                  <CommandEmpty>No matches.</CommandEmpty>
                  <CommandGroup>
                    {exerciseLib.slice(0, 200).map((e) => (
                      <CommandItem
                        key={e.id}
                        value={e.name}
                        onSelect={() => {
                          onSwapExercise({ id: e.id, name: e.name, reason: swapReason });
                          setSwapOpen(false);
                          setSwapSearch("");
                          setCustomName("");
                        }}
                      >
                        {e.name}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </div>
            <div>
              <Label className="text-xs">Or custom name</Label>
              <div className="mt-1 flex gap-2">
                <Input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="e.g. Belt Squat"
                />
                <Button
                  size="sm"
                  disabled={!customName.trim()}
                  onClick={() => {
                    onSwapExercise({ id: null, name: customName.trim(), reason: swapReason });
                    setSwapOpen(false);
                    setSwapSearch("");
                    setCustomName("");
                  }}
                >
                  Use
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSwapOpen(false)}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ============================================================================
// Hierarchical workout picker — Program → Phase → Cycle → Workout
// ============================================================================

function HierarchicalWorkoutPickerTrigger({
  programs,
  workouts,
  athleteProgramId,
  currentWorkoutId,
  onPick,
  trigger,
}: {
  programs: Program[];
  workouts: Workout[];
  athleteProgramId: string | null;
  currentWorkoutId: string | null;
  onPick: (workoutId: string) => void;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const scoped = useMemo(() => {
    if (browseAll || !athleteProgramId) return programs;
    const assigned = programs.find((p) => p.id === athleteProgramId);
    return assigned ? [assigned] : programs;
  }, [browseAll, programs, athleteProgramId]);
  const isScoped = !browseAll && !!athleteProgramId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between border-b border-border/50 px-2 py-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {isScoped ? "Assigned program" : "All programs"}
          </span>
          {athleteProgramId && (
            <button
              onClick={() => setBrowseAll((v) => !v)}
              className="text-[10px] font-medium text-primary hover:underline"
            >
              {browseAll ? "← Assigned only" : "Browse all programs"}
            </button>
          )}
        </div>
        <div className="max-h-96 overflow-y-auto p-1">
          {scoped.length === 0 && (
            <div className="p-3 text-center text-xs text-muted-foreground">
              No programs available.
            </div>
          )}
          {scoped.map((p) => (
            <ProgramPickerNode
              key={p.id}
              program={p}
              workouts={workouts}
              currentWorkoutId={currentWorkoutId}
              defaultOpen={scoped.length === 1}
              onPick={(wid) => {
                onPick(wid);
                setOpen(false);
              }}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ProgramPickerNode({
  program,
  workouts,
  currentWorkoutId,
  defaultOpen,
  onPick,
}: {
  program: Program;
  workouts: Workout[];
  currentWorkoutId: string | null;
  defaultOpen: boolean;
  onPick: (wid: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { data: phases = [] } = useQuery({ ...programPhasesQO(program.id), enabled: open });
  const { data: cycles = [] } = useQuery({ ...programCyclesQO(program.id), enabled: open });
  const { data: sessions = [] } = useQuery({ ...programSessionsQO(program.id), enabled: open });
  const hasHierarchy = phases.length > 0;

  return (
    <div className="mb-0.5">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs font-semibold hover:bg-muted"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <FolderKanban className="h-3 w-3 text-muted-foreground" />
        <span className="truncate">{program.name}</span>
      </button>
      {open && (
        <div className="ml-3 border-l border-border/40 pl-1">
          {hasHierarchy ? (
            phases.map((phase) => (
              <PhasePickerNode
                key={phase.id}
                phase={phase}
                cycles={cycles.filter((c) => c.phase_id === phase.id)}
                sessions={sessions}
                onPick={onPick}
                currentWorkoutId={currentWorkoutId}
              />
            ))
          ) : (
            <FlatWorkoutsForProgram
              programId={program.id}
              teamId={program.team_id}
              workouts={workouts}
              onPick={onPick}
              currentWorkoutId={currentWorkoutId}
            />
          )}
        </div>
      )}
    </div>
  );
}

function PhasePickerNode({
  phase,
  cycles,
  sessions,
  onPick,
  currentWorkoutId,
}: {
  phase: { id: string; name: string; color: string | null };
  cycles: { id: string; name: string; phase_id: string; weeks: number }[];
  sessions: {
    id: string;
    cycle_id: string;
    workout_id: string | null;
    name: string;
    week: number;
    day: number;
  }[];
  onPick: (wid: string) => void;
  currentWorkoutId: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs hover:bg-muted"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Layers className="h-3 w-3" style={{ color: phase.color || undefined }} />
        <span className="truncate font-medium">{phase.name}</span>
        <span className="ml-auto text-[9px] text-muted-foreground">{cycles.length}c</span>
      </button>
      {open && (
        <div className="ml-3 border-l border-border/40 pl-1">
          {cycles.length === 0 && (
            <div className="px-1 py-0.5 text-[10px] text-muted-foreground">No cycles</div>
          )}
          {cycles.map((c) => (
            <CyclePickerNode
              key={c.id}
              cycle={c}
              sessions={sessions.filter((s) => s.cycle_id === c.id)}
              onPick={onPick}
              currentWorkoutId={currentWorkoutId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CyclePickerNode({
  cycle,
  sessions,
  onPick,
  currentWorkoutId,
}: {
  cycle: { id: string; name: string; weeks: number };
  sessions: { id: string; workout_id: string | null; name: string; week: number; day: number }[];
  onPick: (wid: string) => void;
  currentWorkoutId: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs hover:bg-muted"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <CalendarDays className="h-3 w-3 text-muted-foreground" />
        <span className="truncate">{cycle.name}</span>
        <span className="ml-auto text-[9px] text-muted-foreground">
          {cycle.weeks}w · {sessions.length}
        </span>
      </button>
      {open && (
        <div className="ml-3 border-l border-border/40 pl-1">
          {sessions.length === 0 && (
            <div className="px-1 py-0.5 text-[10px] text-muted-foreground">No sessions</div>
          )}
          {sessions.map((s) => (
            <button
              key={s.id}
              disabled={!s.workout_id}
              onClick={() => s.workout_id && onPick(s.workout_id)}
              className={cn(
                "flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs",
                s.workout_id === currentWorkoutId
                  ? "bg-primary/15 font-semibold"
                  : "hover:bg-muted",
                !s.workout_id && "cursor-not-allowed opacity-50",
              )}
            >
              <Dumbbell className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{s.name}</span>
              <span className="ml-auto text-[9px] tabular-nums text-muted-foreground">
                W{s.week}·D{s.day}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FlatWorkoutsForProgram({
  programId,
  teamId,
  workouts,
  onPick,
  currentWorkoutId,
}: {
  programId: string;
  teamId: string | null;
  workouts: Workout[];
  onPick: (wid: string) => void;
  currentWorkoutId: string | null;
}) {
  const { data: pws = [] } = useQuery(programWorkoutsForProgramQO(programId));
  const rows =
    pws.length > 0
      ? pws
          .map((pw) => ({ pw, w: workouts.find((w) => w.id === pw.workout_id) }))
          .filter((r) => r.w)
      : workouts
          .filter((w) => w.team_id === teamId)
          .map((w) => ({ pw: null as null | { week: number; day: number }, w }));
  if (rows.length === 0)
    return <div className="px-1 py-0.5 text-[10px] text-muted-foreground">No workouts</div>;
  return (
    <div className="space-y-0.5 py-0.5">
      {rows.map(({ pw, w }) => (
        <button
          key={w!.id}
          onClick={() => onPick(w!.id)}
          className={cn(
            "flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs",
            w!.id === currentWorkoutId ? "bg-primary/15 font-semibold" : "hover:bg-muted",
          )}
        >
          <Dumbbell className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{w!.name}</span>
          {pw && (
            <span className="ml-auto text-[9px] tabular-nums text-muted-foreground">
              W{pw.week}·D{pw.day}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function programWorkoutsForProgramQO(programId: string) {
  return {
    queryKey: ["program_workouts", "for", programId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("program_workouts")
        .select("*")
        .eq("program_id", programId)
        .order("position");
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; workout_id: string; week: number; day: number }>;
    },
  };
}

function FinishScreen({
  athlete,
  logs,
  onReopen,
}: {
  athlete: Athlete;
  logs: RackSetLog[];
  onReopen: () => void;
}) {
  const prs = logs.filter((l) => l.override_status === "pr" || l.review_reason === "pr").length;
  const first = logs.reduce<Date | null>((min, l) => {
    const d = new Date(l.completed_at);
    return !min || d < min ? d : min;
  }, null);
  const last = logs.reduce<Date | null>((max, l) => {
    const d = new Date(l.completed_at);
    return !max || d > max ? d : max;
  }, null);
  const durationMin =
    first && last ? Math.max(1, Math.round((last.getTime() - first.getTime()) / 60000)) : null;
  return (
    <div className="flex flex-col items-center gap-2 px-3 pb-3 pt-2 text-center">
      <div className="rounded-full bg-emerald-500/15 p-2 text-emerald-500">
        <Check className="h-6 w-6" />
      </div>
      <h4 className="text-sm font-semibold">Workout complete</h4>
      <p className="text-xs text-muted-foreground">
        Nice work, {athleteDisplayName(athlete).split(" ")[0]}.
      </p>
      <div className="grid w-full grid-cols-3 gap-1 pt-1">
        <FinishStat label="Sets" value={logs.filter((l) => l.status === "completed").length} />
        <FinishStat label="PRs" value={prs} highlight={prs > 0} />
        <FinishStat label="Time" value={durationMin != null ? `${durationMin}m` : "—"} />
      </div>
      <div className="flex gap-1.5 pt-1">
        <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={onReopen}>
          <RotateCcw className="h-3 w-3" /> Reopen
        </Button>
      </div>
      <p className="pt-1 text-[10px] text-muted-foreground">Reminder: hydrate & log recovery.</p>
    </div>
  );
}

function FinishStat({
  label,
  value,
  highlight,
}: {
  label: string;
  value: number | string;
  highlight?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-md border border-border/50 bg-muted/30 p-1.5",
        highlight && "border-emerald-500/40 bg-emerald-500/10",
      )}
    >
      <div className="text-sm font-semibold tabular-nums">{value}</div>
      <div className="text-[9px] uppercase tracking-wide text-muted-foreground">{label}</div>
    </div>
  );
}

// ============================================================================
// Confetti (CSS burst — no dependency)
// ============================================================================

function ConfettiBurst() {
  const pieces = Array.from({ length: 14 });
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {pieces.map((_, i) => {
        const angle = (i / pieces.length) * Math.PI * 2;
        const dx = Math.cos(angle) * 60;
        const dy = Math.sin(angle) * 40;
        const colors = ["#10b981", "#3b82f6", "#f59e0b", "#ec4899", "#8b5cf6"];
        return (
          <span
            key={i}
            className="absolute left-1/2 top-1/3 h-1.5 w-1.5 rounded-sm animate-fade-out"
            style={{
              backgroundColor: colors[i % colors.length],
              transform: `translate(${dx}px, ${dy}px) rotate(${i * 30}deg)`,
              animationDuration: "1.5s",
            }}
          />
        );
      })}
    </div>
  );
}

// ============================================================================
// Utilities
// ============================================================================

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function relTime(ts: number, now: number) {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}
