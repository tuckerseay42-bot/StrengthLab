import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useActivePeriod } from "@/hooks/use-active-period";
import { filterAthletes, emptyFilters } from "@/components/filters";
import { useQuery } from "@tanstack/react-query";
import {
  athletesQO,
  testsQO,
  repMaxesQO,
  liftsQO,
  testTypesQO,
  teamsQO,
  customMetricsQO,
  athleteDisplayName,
  type Athlete,
} from "@/lib/queries";
import { useMyPermissions } from "@/hooks/use-permissions";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { Check, ChevronsUpDown, User, UsersRound, ArrowLeft } from "lucide-react";
import { AthleteAnalyticsPanel } from "@/components/athlete-analytics-panel";
import { MetricDayGrid } from "@/components/metric-day-grid";

export const Route = createFileRoute("/performance")({
  head: () => ({ meta: [{ title: "Performance Dashboard — Catamounts Strength" }] }),
  validateSearch: (s: Record<string, unknown>): { athlete?: string } => ({
    athlete: typeof s.athlete === "string" ? s.athlete : undefined,
  }),
  component: PerformanceDashboard,
});

type Mode = "athlete" | "group";

function PerformanceDashboard() {
  const { athlete: athleteFromSearch } = Route.useSearch();
  const { data: perms, isLoading: permsLoading } = useMyPermissions();
  const canView =
    perms?.roles.some(
      (r) =>
        r === "owner" ||
        r === "administrator" ||
        r === "admin" ||
        r === "coach" ||
        r === "assistant_coach" ||
        r === "sport_coach",
    ) ?? false;

  const { data: allAthletes = [] } = useQuery(athletesQO);
  // The roster, the picker and the table follow the class period picked at the top of the page.
  // Peer comparisons (percentiles) still use everyone, so a period doesn't change a score.
  const [activePeriod] = useActivePeriod();
  const athletes = useMemo(
    () => filterAthletes(allAthletes, emptyFilters, null, undefined, activePeriod),
    [allAthletes, activePeriod],
  );
  const { data: tests = [] } = useQuery(testsQO);
  const { data: repMaxes = [] } = useQuery(repMaxesQO);
  const { data: lifts = [] } = useQuery(liftsQO);
  const { data: customTypes = [] } = useQuery(testTypesQO);
  const { data: customMetrics = [] } = useQuery(customMetricsQO);
  const { data: teams = [] } = useQuery(teamsQO);

  const [mode, setMode] = useState<Mode>("athlete");
  const [athleteId, setAthleteId] = useState<string | null>(athleteFromSearch ?? null);

  const athlete = allAthletes.find((a) => a.id === athleteId) ?? null;
  const peers = useMemo(() => {
    if (!athlete) return [];
    const sameTeam = allAthletes.filter((a) => a.team_id === athlete.team_id);
    return sameTeam.length >= 4 ? sameTeam : allAthletes;
  }, [allAthletes, athlete]);

  if (permsLoading) return <div className="py-16 text-center text-muted-foreground">Loading…</div>;

  if (!canView) {
    return (
      <div className="max-w-lg py-16 text-center">
        <h1 className="text-2xl font-semibold">Performance Dashboard</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Only owners, administrators, and coaches can view this.
        </p>
        <Link to="/" className="mt-4 inline-block text-primary underline">
          Back home
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold sm:text-3xl">Performance Dashboard</h1>
          <p className="text-sm text-muted-foreground">
            Pull up one athlete's profile, or the whole team's numbers side by side.
          </p>
        </div>
        <div className="flex gap-1 rounded-md border border-border p-0.5 text-sm">
          <button
            onClick={() => setMode("athlete")}
            className={cn(
              "flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors",
              mode === "athlete"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <User className="h-3.5 w-3.5" /> Athlete Profile
          </button>
          <button
            onClick={() => setMode("group")}
            className={cn(
              "flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors",
              mode === "group"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <UsersRound className="h-3.5 w-3.5" /> Team Metrics Table
          </button>
        </div>
      </div>

      {mode === "athlete" ? (
        athlete ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <button
                onClick={() => setAthleteId(null)}
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="h-4 w-4" /> All athletes
              </button>
              <AthletePicker athletes={athletes} value={athleteId} onChange={setAthleteId} />
            </div>
            <AthleteAnalyticsPanel
              athlete={athlete}
              peers={peers}
              tests={tests}
              repMaxes={repMaxes}
              lifts={lifts}
              customTypes={customTypes}
              customMetrics={customMetrics}
            />
          </div>
        ) : (
          <AthleteRoster athletes={athletes} teams={teams} onSelect={setAthleteId} />
        )
      ) : (
        <MetricDayGrid
          athletes={athletes}
          tests={tests}
          repMaxes={repMaxes}
          lifts={lifts}
          customTypes={customTypes}
          customMetrics={customMetrics}
          teams={teams}
        />
      )}
    </div>
  );
}

function AthleteRoster({
  athletes, teams, onSelect,
}: {
  athletes: Athlete[];
  teams: { id: string; name: string }[];
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [teamId, setTeamId] = useState("all");
  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return athletes
      .filter((a) => teamId === "all" || a.team_id === teamId)
      .filter((a) => !q || athleteDisplayName(a).toLowerCase().includes(q))
      .sort((a, b) => athleteDisplayName(a).localeCompare(athleteDisplayName(b)));
  }, [athletes, query, teamId]);

  return (
    <Card className="border-border/60">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search athletes…"
            className="h-9 flex-1 min-w-[200px] rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <select
            value={teamId}
            onChange={(e) => setTeamId(e.target.value)}
            className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
          >
            <option value="all">All teams</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>

        {filtered.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No athletes match.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((a) => (
              <button
                key={a.id}
                onClick={() => onSelect(a.id)}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2.5 text-left text-sm hover:border-primary/60 hover:bg-muted/50"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{athleteDisplayName(a)}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {teamById.get(a.team_id ?? "") ?? "No team"}{a.position ? ` · ${a.position}` : ""}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AthletePicker({
  athletes,
  value,
  onChange,
}: {
  athletes: Athlete[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = athletes.find((a) => a.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full max-w-sm justify-between sm:w-[320px]"
        >
          <span className="truncate">
            {selected ? athleteDisplayName(selected) : "Search athletes…"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[320px] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search by name…" />
          <CommandList>
            <CommandEmpty>No athletes found.</CommandEmpty>
            <CommandGroup>
              {athletes.map((a) => (
                <CommandItem
                  key={a.id}
                  value={athleteDisplayName(a)}
                  onSelect={() => {
                    onChange(a.id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4", value === a.id ? "opacity-100" : "opacity-0")}
                  />
                  <span className="truncate">{athleteDisplayName(a)}</span>
                  {a.position && (
                    <span className="ml-auto text-xs text-muted-foreground">{a.position}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
