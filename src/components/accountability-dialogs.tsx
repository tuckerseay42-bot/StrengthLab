// The coach's setup screens for the Accountability Board: the plus/minus note box, the
// teams-and-kids manager, and the racks-this-week arranger.
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getScopedIds } from "@/lib/scoped-insert";
import { toUserMessage } from "@/lib/db-errors";
import {
  athleteDisplayName,
  type AcctRack,
  type AcctRackAthlete,
  type AcctSeason,
  type AcctTeam,
  type AcctTeamAthlete,
  type Athlete,
} from "@/lib/queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

export const TEAM_COLORS: Record<string, { label: string; hex: string }> = {
  red: { label: "Red", hex: "#ef4444" },
  blue: { label: "Blue", hex: "#3b82f6" },
  gold: { label: "Gold", hex: "#f5b43a" },
  green: { label: "Green", hex: "#22c55e" },
  purple: { label: "Purple", hex: "#a855f7" },
  orange: { label: "Orange", hex: "#f97316" },
  teal: { label: "Teal", hex: "#14b8a6" },
  pink: { label: "Pink", hex: "#ec4899" },
};

/** A table the generated types do not know yet. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const acct = (table: string): any => supabase.from(table as never);

function useRefreshAcct() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ["acct"] });
}

// ---- Plus / minus with a note ---------------------------------------------------
export type AdjustTarget = { team: AcctTeam; athlete?: Athlete };

export function AdjustDialog({
  target,
  season,
  open,
  onOpenChange,
}: {
  target: AdjustTarget | null;
  season: AcctSeason;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const refresh = useRefreshAcct();
  const [amount, setAmount] = useState("-1");
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const n = Math.trunc(Number(amount));
      if (!target) throw new Error("Pick a team or a kid first.");
      if (!Number.isFinite(n) || n === 0)
        throw new Error("Type a number that is not zero, like -5 or 3.");
      await addAdjustment(season.id, target.team.id, n, note.trim() || null, target.athlete?.id);
    },
    onSuccess: () => {
      refresh();
      toast.success("Saved");
      setNote("");
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            Give or take points:{" "}
            {target?.athlete ? athleteDisplayName(target.athlete) : target?.team.name}
          </DialogTitle>
          <DialogDescription>
            Use a minus to take points away, like -5. The note is saved with it.
            {target?.athlete
              ? ` These count toward ${target.team.name}'s average.`
              : " These go to the whole team."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div>
            <Label>Points</Label>
            <div className="mt-1 flex items-center gap-2">
              {[-5, -2, -1, 1, 2, 5].map((n) => (
                <Button
                  key={n}
                  type="button"
                  size="sm"
                  variant={String(n) === amount ? "default" : "outline"}
                  onClick={() => setAmount(String(n))}
                >
                  {n > 0 ? `+${n}` : n}
                </Button>
              ))}
            </div>
            <Input
              className="mt-2"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-label="Points"
            />
          </div>
          <div>
            <Label>Why (optional)</Label>
            <Input
              className="mt-1"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Racks not cleaned"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export async function addAdjustment(
  seasonId: string,
  teamId: string,
  points: number,
  note: string | null,
  athleteId?: string,
) {
  const { organization_id, user_id } = await getScopedIds();
  const { data } = await supabase.auth.getUser();
  const meta = (data.user?.user_metadata ?? {}) as { full_name?: string; name?: string };
  const who = meta.full_name || meta.name || (data.user?.email ?? "").split("@")[0] || "Coach";
  const { error } = await acct("acct_point_adjustments").insert({
    organization_id,
    season_id: seasonId,
    team_id: teamId,
    points,
    note,
    created_by: user_id,
    created_by_name: who,
    // Only sent for a kid, so a whole-team plus/minus keeps working before the database
    // update that adds this column is applied.
    ...(athleteId ? { athlete_id: athleteId } : {}),
  });
  if (error) throw error;
}

// ---- Teams and kids ---------------------------------------------------------------
export function TeamsDialog({
  open,
  onOpenChange,
  season,
  period,
  teams,
  teamAthletes,
  athletes,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  season: AcctSeason;
  period: string;
  teams: AcctTeam[];
  teamAthletes: AcctTeamAthlete[];
  athletes: Athlete[];
}) {
  const refresh = useRefreshAcct();
  const periodTeams = teams.filter((t) => t.season_id === season.id && t.class_period === period);
  const periodKids = useMemo(
    () =>
      athletes
        .filter(
          (a) =>
            (a.class_period ?? "").trim() === period &&
            !(a as { archived_at?: string | null }).archived_at,
        )
        .sort((a, b) => athleteDisplayName(a).localeCompare(athleteDisplayName(b))),
    [athletes, period],
  );
  const teamOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const ta of teamAthletes) if (ta.season_id === season.id) m.set(ta.athlete_id, ta.team_id);
    return m;
  }, [teamAthletes, season.id]);

  const [name, setName] = useState("");
  const [color, setColor] = useState("red");
  const [removeTeam, setRemoveTeam] = useState<AcctTeam | null>(null);

  const addTeam = useMutation({
    mutationFn: async () => {
      const nm = name.trim();
      if (!nm) throw new Error("Give the team a name.");
      if (periodTeams.some((t) => t.name.toLowerCase() === nm.toLowerCase())) {
        throw new Error("This period already has a team with that name.");
      }
      const { organization_id } = await getScopedIds();
      const { error } = await acct("acct_teams").insert({
        organization_id,
        season_id: season.id,
        class_period: period,
        name: nm,
        color,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      setName("");
      // Move on to the next colour so a second team does not repeat it.
      const keys = Object.keys(TEAM_COLORS);
      setColor(keys[(keys.indexOf(color) + 1) % keys.length]);
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const placeKid = useMutation({
    mutationFn: async ({ athleteId, teamId }: { athleteId: string; teamId: string | null }) => {
      const { organization_id } = await getScopedIds();
      const del = await acct("acct_team_athletes")
        .delete()
        .eq("season_id", season.id)
        .eq("athlete_id", athleteId);
      if (del.error) throw del.error;
      if (teamId) {
        const { error } = await acct("acct_team_athletes").insert({
          organization_id,
          season_id: season.id,
          team_id: teamId,
          athlete_id: athleteId,
        });
        if (error) throw error;
      }
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const deleteTeam = useMutation({
    mutationFn: async (teamId: string) => {
      const { error } = await acct("acct_teams").delete().eq("id", teamId);
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      setRemoveTeam(null);
      toast.success("Team removed");
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Teams and kids: {period} period</DialogTitle>
            <DialogDescription>
              Make the teams, then put each kid on one. Kids stay on their team for the whole
              season.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Add a team
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="h-9 w-44"
                placeholder="Team name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addTeam.mutate()}
              />
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(TEAM_COLORS).map(([key, c]) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={c.label}
                    title={c.label}
                    onClick={() => setColor(key)}
                    className="h-7 w-7 rounded-full border-2"
                    style={{
                      background: c.hex,
                      borderColor: color === key ? "white" : "transparent",
                    }}
                  />
                ))}
              </div>
              <Button size="sm" onClick={() => addTeam.mutate()} disabled={addTeam.isPending}>
                <Plus className="mr-1 h-4 w-4" /> Add
              </Button>
            </div>
            {periodTeams.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {periodTeams.map((t) => (
                  <span
                    key={t.id}
                    className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm"
                    style={{ borderColor: TEAM_COLORS[t.color ?? ""]?.hex }}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ background: TEAM_COLORS[t.color ?? ""]?.hex ?? "#64748b" }}
                    />
                    {t.name}
                    <button
                      type="button"
                      aria-label={`Remove ${t.name}`}
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setRemoveTeam(t)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {periodKids.length} kids in {period} period
              {" · "}
              {periodKids.filter((k) => !teamOf.has(k.id)).length} not on a team yet
            </div>
            {periodKids.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No athletes have class period “{period}”. Set it on each athlete first.
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {periodKids.map((k) => {
                  const tid = teamOf.get(k.id);
                  return (
                    <div key={k.id} className="flex items-center gap-3 px-3 py-1.5">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {athleteDisplayName(k)}
                      </span>
                      <Select
                        value={tid ?? "none"}
                        onValueChange={(v) =>
                          placeKid.mutate({ athleteId: k.id, teamId: v === "none" ? null : v })
                        }
                      >
                        <SelectTrigger className="h-9 w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No team yet</SelectItem>
                          {periodTeams.map((t) => (
                            <SelectItem key={t.id} value={t.id}>
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!removeTeam} onOpenChange={(v) => !v && setRemoveTeam(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removeTeam?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the team, its racks and every plus/minus you gave it. The kids stay in
              the hub and go back to “No team yet”. This can’t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (removeTeam) deleteTeam.mutate(removeTeam.id);
              }}
              disabled={deleteTeam.isPending}
            >
              {deleteTeam.isPending ? "Removing…" : "Remove team"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ---- Racks this week -----------------------------------------------------------------
export function RacksDialog({
  open,
  onOpenChange,
  weekStart,
  period,
  teams,
  teamAthletes,
  racks,
  rackAthletes,
  athletes,
  season,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  weekStart: string;
  period: string;
  teams: AcctTeam[];
  teamAthletes: AcctTeamAthlete[];
  racks: AcctRack[];
  rackAthletes: AcctRackAthlete[];
  athletes: Athlete[];
  season: AcctSeason;
}) {
  const refresh = useRefreshAcct();
  const athleteById = useMemo(() => new Map(athletes.map((a) => [a.id, a])), [athletes]);
  const periodTeams = teams.filter((t) => t.season_id === season.id && t.class_period === period);

  const addRack = useMutation({
    mutationFn: async (team: AcctTeam) => {
      const { organization_id } = await getScopedIds();
      const mine = racks.filter((r) => r.team_id === team.id && r.week_start === weekStart);
      const next = mine.reduce((m, r) => Math.max(m, r.rack_number), 0) + 1;
      const { error } = await acct("acct_racks").insert({
        organization_id,
        team_id: team.id,
        week_start: weekStart,
        rack_number: next,
      });
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const removeRack = useMutation({
    mutationFn: async (rackId: string) => {
      const { error } = await acct("acct_racks").delete().eq("id", rackId);
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const placeKid = useMutation({
    mutationFn: async ({ athleteId, rackId }: { athleteId: string; rackId: string | null }) => {
      const { organization_id } = await getScopedIds();
      const del = await acct("acct_rack_athletes")
        .delete()
        .eq("athlete_id", athleteId)
        .eq("week_start", weekStart);
      if (del.error) throw del.error;
      if (rackId) {
        const { error } = await acct("acct_rack_athletes").insert({
          organization_id,
          rack_id: rackId,
          athlete_id: athleteId,
          week_start: weekStart,
        });
        if (error) throw error;
      }
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const rackOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const ra of rackAthletes)
      if (ra.week_start === weekStart) m.set(ra.athlete_id, ra.rack_id);
    return m;
  }, [rackAthletes, weekStart]);

  const weekLabel = new Date(`${weekStart}T00:00:00`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Racks this week: {period} period</DialogTitle>
          <DialogDescription>
            Week of {weekLabel}. Racks are who lifts together, and kids stay inside their team.
            Change them any week.
          </DialogDescription>
        </DialogHeader>
        {periodTeams.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Make a team first (Teams and kids).
          </p>
        )}
        {periodTeams.map((t) => {
          const teamRacks = racks
            .filter((r) => r.team_id === t.id && r.week_start === weekStart)
            .sort((a, b) => a.rack_number - b.rack_number);
          const kids = teamAthletes
            .filter((ta) => ta.team_id === t.id)
            .map((ta) => athleteById.get(ta.athlete_id))
            .filter((a): a is Athlete => !!a)
            .sort((a, b) => athleteDisplayName(a).localeCompare(athleteDisplayName(b)));
          return (
            <div key={t.id} className="rounded-lg border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ background: TEAM_COLORS[t.color ?? ""]?.hex ?? "#64748b" }}
                />
                <span className="font-semibold">{t.name}</span>
                <span className="text-xs text-muted-foreground">
                  {kids.length} kids · {teamRacks.length} racks
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => addRack.mutate(t)}
                >
                  <Plus className="mr-1 h-4 w-4" /> Add rack
                </Button>
              </div>
              {teamRacks.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {teamRacks.map((r) => (
                    <span
                      key={r.id}
                      className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs"
                    >
                      Rack {r.rack_number}
                      <button
                        type="button"
                        aria-label={`Remove rack ${r.rack_number}`}
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => removeRack.mutate(r.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="divide-y rounded-md border">
                {kids.length === 0 && (
                  <p className="px-3 py-3 text-sm text-muted-foreground">
                    No kids on this team yet.
                  </p>
                )}
                {kids.map((k) => (
                  <div key={k.id} className="flex items-center gap-3 px-3 py-1.5">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {athleteDisplayName(k)}
                    </span>
                    <Select
                      value={
                        teamRacks.some((r) => r.id === rackOf.get(k.id))
                          ? (rackOf.get(k.id) as string)
                          : "none"
                      }
                      onValueChange={(v) =>
                        placeKid.mutate({ athleteId: k.id, rackId: v === "none" ? null : v })
                      }
                    >
                      <SelectTrigger className="h-9 w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No rack</SelectItem>
                        {teamRacks.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            Rack {r.rack_number}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </DialogContent>
    </Dialog>
  );
}
