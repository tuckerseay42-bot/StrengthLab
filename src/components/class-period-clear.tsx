// Semester change: take kids out of a class period without deleting anyone. The same
// preview-and-confirm screen is used by the "Clear class periods" button on Athletes and by
// the "also remove kids who aren't in this file" option on the class period import.
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { toUserMessage } from "@/lib/db-errors";
import {
  acctSeasonsQO,
  acctTeamAthletesQO,
  acctTeamsQO,
  athleteDisplayName,
  type AcctTeamAthlete,
  type Athlete,
} from "@/lib/queries";
import { chunk, periodCounts, planClearPeriods, type ClearItem } from "@/lib/class-period-clear";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const CHUNK = 100;

function refreshAll(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ["athletes"] });
  void qc.invalidateQueries({ queryKey: ["acct"] });
}

/** Blank the class period for these kids, in batches, and confirm every row really changed. */
async function clearLabels(ids: string[]) {
  for (const part of chunk(ids, CHUNK)) {
    const { data, error } = await supabase
      .from("athletes")
      .update({ class_period: null } as never)
      .in("id", part)
      .select("id");
    if (error) throw error;
    if ((data ?? []).length !== part.length) {
      throw new Error("Some athletes could not be changed. Check your permissions and try again.");
    }
  }
}

/** Put the old labels (and any removed team spots) back. */
async function restore(
  items: ClearItem<Athlete>[],
  removedLinks: AcctTeamAthletesRow[],
  qc: QueryClient,
) {
  const byLabel = new Map<string, string[]>();
  for (const it of items)
    byLabel.set(it.period, [...(byLabel.get(it.period) ?? []), it.athlete.id]);
  for (const [label, ids] of byLabel) {
    for (const part of chunk(ids, CHUNK)) {
      const { error } = await supabase
        .from("athletes")
        .update({ class_period: label } as never)
        .in("id", part);
      if (error) throw error;
    }
  }
  if (removedLinks.length) {
    const { error } = await supabase
      .from("acct_team_athletes" as never)
      .insert(removedLinks.map(({ id: _id, ...row }) => row) as never);
    if (error) throw error;
  }
  refreshAll(qc);
}

type AcctTeamAthletesRow = AcctTeamAthlete;

export function ClearPeriodsDialog({
  open,
  onOpenChange,
  items,
  intro,
  notice,
  confirmLabel,
  onCleared,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  items: ClearItem<Athlete>[];
  /** One line saying why these kids are on the list. */
  intro: string;
  /** Anything the coach should double-check before confirming. */
  notice?: string;
  confirmLabel?: string;
  /** Runs after the labels are cleared (the import uses it to carry on). */
  onCleared?: () => void;
}) {
  const qc = useQueryClient();
  const { data: seasons = [] } = useQuery({ ...acctSeasonsQO, enabled: open });
  const { data: teams = [] } = useQuery({ ...acctTeamsQO, enabled: open });
  const { data: links = [] } = useQuery({ ...acctTeamAthletesQO, enabled: open });
  const [takeOff, setTakeOff] = useState(false);

  const season = seasons.find((s) => !s.ended_at) ?? null;
  const teamName = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);
  const idSet = useMemo(() => new Set(items.map((i) => i.athlete.id)), [items]);
  const onTeams = useMemo(
    () => (season ? links.filter((l) => l.season_id === season.id && idSet.has(l.athlete_id)) : []),
    [links, season, idSet],
  );
  const groups = useMemo(() => {
    const m = new Map<string, ClearItem<Athlete>[]>();
    for (const it of items) m.set(it.period, [...(m.get(it.period) ?? []), it]);
    return Array.from(m.entries()).sort((a, b) =>
      a[0].localeCompare(b[0], undefined, { numeric: true }),
    );
  }, [items]);

  const run = useMutation({
    mutationFn: async () => {
      await clearLabels(items.map((i) => i.athlete.id));
      let removed: AcctTeamAthletesRow[] = [];
      if (takeOff && season && onTeams.length) {
        removed = onTeams;
        for (const part of chunk(
          onTeams.map((l) => l.athlete_id),
          CHUNK,
        )) {
          const { error } = await supabase
            .from("acct_team_athletes" as never)
            .delete()
            .eq("season_id", season.id)
            .in("athlete_id", part);
          if (error) throw error;
        }
      }
      return removed;
    },
    onSuccess: (removed) => {
      refreshAll(qc);
      onOpenChange(false);
      setTakeOff(false);
      toast.success(
        `Removed ${items.length} kid${items.length === 1 ? "" : "s"} from their class period. Nobody was deleted.`,
        {
          duration: 60_000,
          action: {
            label: "Undo",
            onClick: () => {
              restore(items, removed, qc)
                .then(() => toast.success("Put back"))
                .catch((e: Error) => toast.error(toUserMessage(e)));
            },
          },
        },
      );
      onCleared?.();
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Remove {items.length} kid{items.length === 1 ? "" : "s"} from their class period?
          </DialogTitle>
          <DialogDescription>
            {intro} Nobody is deleted or archived. Their history stays, and they show as “no class
            period” until you put them in a new one.
          </DialogDescription>
        </DialogHeader>

        {notice && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            {notice}
          </p>
        )}

        <div className="space-y-3">
          {groups.map(([period, rows]) => (
            <div key={period} className="rounded-lg border p-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {period} · {rows.length} kid{rows.length === 1 ? "" : "s"}
              </div>
              <p className="text-sm">
                {rows
                  .map((r) => athleteDisplayName(r.athlete))
                  .sort((a, b) => a.localeCompare(b))
                  .join(", ")}
              </p>
            </div>
          ))}
        </div>

        {onTeams.length > 0 && (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={takeOff}
              onCheckedChange={(v) => setTakeOff(v === true)}
            />
            <span>
              <b>
                {onTeams.length} of these kid{onTeams.length === 1 ? " is" : "s are"} on an
                Accountability team
              </b>{" "}
              (
              {Array.from(new Set(onTeams.map((l) => teamName.get(l.team_id) ?? "a team"))).join(
                ", ",
              )}
              ) in {season?.name}. Also take them off their team? Their team’s average would no
              longer include them. Points you gave them stay in the history. Leave this unticked to
              keep them on the team until you end the season.
            </span>
          </label>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => run.mutate()} disabled={run.isPending || items.length === 0}>
            {run.isPending ? "Removing…" : (confirmLabel ?? `Remove ${items.length}`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Clear class periods" on the Athletes page: pick periods, preview, confirm. */
export function ClearPeriodsButton({ athletes }: { athletes: Athlete[] }) {
  const [pickOpen, setPickOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const counts = useMemo(() => periodCounts(athletes), [athletes]);
  const items = useMemo(() => planClearPeriods(athletes, Array.from(chosen)), [athletes, chosen]);
  const toggle = (label: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setPickOpen(true)}
        disabled={counts.length === 0}
        title="Take kids out of a class period at semester change (nobody is deleted)"
      >
        Clear class periods
      </Button>

      <Dialog open={pickOpen} onOpenChange={setPickOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Clear class periods</DialogTitle>
            <DialogDescription>
              Pick the periods to empty. Nobody is deleted; only the class period label is removed.
              You’ll see who is affected before anything changes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm font-medium hover:bg-muted/50">
              <Checkbox
                checked={chosen.size === counts.length && counts.length > 0}
                onCheckedChange={(v) =>
                  setChosen(v === true ? new Set(counts.map((c) => c.label)) : new Set())
                }
              />
              All periods
            </label>
            {counts.map((c) => (
              <label
                key={c.label}
                className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
              >
                <Checkbox checked={chosen.has(c.label)} onCheckedChange={() => toggle(c.label)} />
                <span className="flex-1">{c.label}</span>
                <span className="text-xs text-muted-foreground">
                  {c.count} kid{c.count === 1 ? "" : "s"}
                </span>
              </label>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPickOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={items.length === 0}
              onClick={() => {
                setPickOpen(false);
                setPreviewOpen(true);
              }}
            >
              Preview {items.length || ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClearPeriodsDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        items={items}
        intro="These kids are in the periods you picked."
        onCleared={() => setChosen(new Set())}
      />
    </>
  );
}
