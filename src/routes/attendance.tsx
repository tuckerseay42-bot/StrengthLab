import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import {
  athletesQO,
  attendanceQO,
  weighInsQO,
  athleteTeamsQO,
  teamsQO,
  type Athlete,
} from "@/lib/queries";
import { supabase } from "@/integrations/supabase/client";
import { useActiveTeamId } from "@/hooks/use-active-team";
import { useActivePeriod } from "@/hooks/use-active-period";
import { Filters, emptyFilters, filterAthletes, inDateRange } from "@/components/filters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Download,
  Check,
  X,
  Users,
  Copy,
  QrCode,
  Radio,
  Search,
  Maximize2,
  Minimize2,
  Scale,
  Undo2,
} from "lucide-react";
import { downloadCSV } from "@/lib/domain";
import { AttendanceActivity } from "@/components/attendance-activity";
import { easternToday } from "@/lib/weigh-ins";
import { toast } from "sonner";
import { publicOrigin } from "@/lib/share-url";
import { getScopedOrgId } from "@/lib/scoped-insert";
import { toUserMessage } from "@/lib/db-errors";
import { cn } from "@/lib/utils";
import { notifyParent } from "@/lib/notify-parent";

type AttendanceStatus = "present" | "late" | "excused" | "absent";
import { fullscreenApiSupported } from "@/lib/fullscreen";

function lastNameOf(a: Athlete): string {
  return (a.last_name || a.name.trim().split(/\s+/).slice(-1)[0] || "").toLowerCase();
}

export const Route = createFileRoute("/attendance")({
  head: () => ({ meta: [{ title: "Attendance — Catamounts Strength" }] }),
  component: AttendancePage,
});

function AttendancePage() {
  const qc = useQueryClient();
  const { data: athletes = [] } = useQuery(athletesQO);
  const { data: attendance = [] } = useQuery(attendanceQO);
  const { data: weighIns = [] } = useQuery(weighInsQO);
  const { data: athleteTeams = [] } = useQuery(athleteTeamsQO);
  const [activeTeamId] = useActiveTeamId();
  const [activePeriod] = useActivePeriod();
  const [filters, setFilters] = useState(emptyFilters);
  const [sessionDate, setSessionDate] = useState(easternToday());
  const { data: teams = [] } = useQuery(teamsQO);
  const [qrTeamId, setQrTeamId] = useState<string>("");
  const [showQr, setShowQr] = useState(false);
  const [view, setView] = useState<"list" | "board">("list");
  const [boardSearch, setBoardSearch] = useState("");

  // Fullscreen on the check-in card itself. iOS Safari has no Fullscreen
  // API for ordinary elements, so on a phone/iPad this falls back to a
  // CSS-only "cover the viewport" treatment instead of silently no-oping.
  const checkinCardRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    if (!fullscreenApiSupported()) return;
    const onChange = () => setIsFullscreen(document.fullscreenElement === checkinCardRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (!fullscreenApiSupported()) {
      setIsFullscreen((v) => !v);
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void checkinCardRef.current?.requestFullscreen();
  };
  const qrTeam = useMemo(
    () =>
      teams.find((t) => t.id === qrTeamId) ?? teams.find((t) => t.id === activeTeamId) ?? teams[0],
    [teams, qrTeamId, activeTeamId],
  );
  const rosterUrl = qrTeam ? `${publicOrigin()}/checkin/${qrTeam.qr_token}` : "";

  const teamsByAthlete = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const r of athleteTeams) {
      const s = m.get(r.athlete_id) ?? new Set<string>();
      s.add(r.team_id);
      m.set(r.athlete_id, s);
    }
    return m;
  }, [athleteTeams]);
  const byId = useMemo(() => new Map(athletes.map((a) => [a.id, a])), [athletes]);
  const roster = useMemo(
    () => filterAthletes(athletes, filters, activeTeamId, teamsByAthlete, activePeriod),
    [athletes, filters, activeTeamId, teamsByAthlete, activePeriod],
  );
  const rosterIds = useMemo(() => new Set(roster.map((a) => a.id)), [roster]);

  const todayMap = useMemo(() => {
    const m = new Map<string, (typeof attendance)[number]>();
    for (const r of attendance) if (r.session_date === sessionDate) m.set(r.athlete_id, r);
    return m;
  }, [attendance, sessionDate]);

  const formatCheckInTime = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";

  const boardRoster = useMemo(() => {
    const q = boardSearch.trim().toLowerCase();
    return [...roster]
      .filter((a) => !q || a.name.toLowerCase().includes(q))
      .sort((a, b) => lastNameOf(a).localeCompare(lastNameOf(b)));
  }, [roster, boardSearch]);

  const presentTodayCount = useMemo(
    () => roster.filter((a) => todayMap.get(a.id)?.present).length,
    [roster, todayMap],
  );

  // One number per athlete per day: that day's weigh-ins averaged (an athlete can
  // weigh in more than once a day now).
  const bwByAthleteDate = useMemo(() => {
    const sums = new Map<string, { total: number; n: number }>();
    for (const r of weighIns) {
      const k = `${r.athlete_id}:${r.log_date}`;
      const cur = sums.get(k) ?? { total: 0, n: 0 };
      cur.total += Number(r.value);
      cur.n += 1;
      sums.set(k, cur);
    }
    const m = new Map<string, number>();
    for (const [k, { total, n }] of sums) m.set(k, Math.round((total / n) * 10) / 10);
    return m;
  }, [weighIns]);
  const todayBwMap = useMemo(() => {
    const m = new Map<string, number>();
    const suffix = `:${sessionDate}`;
    for (const [k, v] of bwByAthleteDate) {
      if (k.endsWith(suffix)) m.set(k.slice(0, -suffix.length), v);
    }
    return m;
  }, [bwByAthleteDate, sessionDate]);

  // --- Live check-in feed -------------------------------------------------
  const [liveIds, setLiveIds] = useState<string[]>([]);
  const [justInAthleteIds, setJustInAthleteIds] = useState<string[]>([]);
  const seen = useRef<Set<string>>(new Set());
  useEffect(() => {
    const channel = supabase
      .channel("attendance-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance" }, (payload) => {
        const row = (payload.new ?? {}) as {
          id?: string;
          athlete_id?: string;
          session_date?: string;
          present?: boolean;
        };
        qc.invalidateQueries({ queryKey: ["attendance"] });
        qc.invalidateQueries({ queryKey: ["athletes"] });
        if (row.id && row.session_date === sessionDate) {
          setLiveIds((prev) => [row.id!, ...prev.filter((x) => x !== row.id)].slice(0, 30));
          window.setTimeout(() => setLiveIds((prev) => prev.filter((x) => x !== row.id)), 20000);
        }
        if (row.athlete_id && row.session_date === sessionDate && row.present) {
          const aid = row.athlete_id;
          setJustInAthleteIds((prev) => [aid, ...prev.filter((x) => x !== aid)]);
          window.setTimeout(
            () => setJustInAthleteIds((prev) => prev.filter((x) => x !== aid)),
            4000,
          );
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "weigh_ins" }, () => {
        qc.invalidateQueries({ queryKey: ["weigh_ins"] });
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [qc, sessionDate]);

  const recentCheckIns = useMemo(() => {
    return attendance
      .filter((r) => r.session_date === sessionDate && r.present)
      .map((r) => ({ row: r, at: r.updated_at ?? r.created_at ?? "" }))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      .slice(0, 12);
  }, [attendance, sessionDate]);

  useEffect(() => {
    for (const { row } of recentCheckIns) seen.current.add(row.id);
  }, [recentCheckIns]);

  const timeAgo = (iso: string) => {
    if (!iso) return "";
    const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    return `${Math.floor(s / 3600)}h ago`;
  };

  const set = useMutation({
    mutationFn: async ({
      athlete_id,
      present,
      status,
    }: {
      athlete_id: string;
      present: boolean;
      status?: AttendanceStatus;
    }) => {
      const organization_id = await getScopedOrgId();
      const { error } = await supabase.from("attendance").upsert(
        {
          athlete_id,
          session_date: sessionDate,
          present,
          // Keep status in step with present. Older screens wrote only `present`, which left
          // a stale default status of "present" on absent rows.
          status: status ?? (present ? "present" : "absent"),
          organization_id,
        },
        { onConflict: "athlete_id,session_date" },
      );
      if (error) throw error;
    },
    onMutate: async ({ athlete_id, present, status }) => {
      await qc.cancelQueries({ queryKey: ["attendance"] });
      const prev = qc.getQueryData(attendanceQO.queryKey);
      qc.setQueryData(attendanceQO.queryKey, (old: typeof attendance | undefined) => {
        if (!old) return old;
        const rest = old.filter(
          (r) => !(r.athlete_id === athlete_id && r.session_date === sessionDate),
        );
        return [
          {
            id: `tmp-${athlete_id}-${sessionDate}`,
            athlete_id,
            session_date: sessionDate,
            present,
            status: status ?? (present ? "present" : "absent"),
            notes: null,
          },
          ...rest,
        ];
      });
      return { prev };
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(attendanceQO.queryKey, ctx.prev);
      toast.error(toUserMessage(e));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["attendance"] }),
  });

  // ---- Weigh-in from the board ----
  // A coach taps the scale on an athlete's tile and types the weight. It goes through
  // the same log_weigh_in door as the check-in kiosks (range check, typo question,
  // every weigh-in kept with its time), and weighing in marks them present.
  const [weighTarget, setWeighTarget] = useState<Athlete | null>(null);
  const [weighValue, setWeighValue] = useState("");
  const [weighConfirm, setWeighConfirm] = useState<{ recentAvg: number } | null>(null);
  const closeWeigh = () => {
    setWeighTarget(null);
    setWeighValue("");
    setWeighConfirm(null);
  };

  // Toasts live outside the full-screen card and cannot be seen there, so show the result
  // inside the card as well.
  const [weighNote, setWeighNote] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => {
    if (!weighNote) return;
    const t = setTimeout(() => setWeighNote(null), 4000);
    return () => clearTimeout(t);
  }, [weighNote]);

  const weigh = useMutation({
    mutationFn: async (input: { athlete: Athlete; value: number; confirmed: boolean }) => {
      const { data, error } = await supabase.rpc(
        "log_weigh_in" as never,
        {
          _athlete_id: input.athlete.id,
          _value: input.value,
          _source: "manual",
          // Today logs as right now; another day's board logs at midday Eastern on that day.
          _logged_at: sessionDate === easternToday() ? null : `${sessionDate}T17:00:00Z`,
          _confirmed: input.confirmed,
        } as never,
      );
      if (error) throw error;
      return data as unknown as { status: "ok" | "confirm"; recent_avg?: number };
    },
    onSuccess: (res, input) => {
      if (res.status === "confirm") {
        setWeighConfirm({ recentAvg: res.recent_avg ?? 0 });
        return;
      }
      if (todayMap.get(input.athlete.id)?.present !== true) {
        set.mutate({ athlete_id: input.athlete.id, present: true });
      }
      void qc.invalidateQueries({ queryKey: ["weigh_ins"] });
      void qc.invalidateQueries({ queryKey: ["athletes"] });
      toast.success(`${input.athlete.name}: ${input.value} lb logged`);
      setWeighNote({ text: `${input.athlete.name}: ${input.value} lb logged` });
      closeWeigh();
    },
    onError: (e: Error) => {
      toast.error(toUserMessage(e));
      setWeighNote({ text: toUserMessage(e), bad: true });
    },
  });

  // Bring a name back onto the team check-in kiosk list (a kid tapped the wrong name,
  // or needs to log again). Today only: the kiosk only ever checks in today. Leaves
  // present/absent alone, so no "absent" notice goes to a parent.
  const reopen = useMutation({
    mutationFn: async (athlete: Athlete) => {
      const { data, error } = await supabase
        .from("attendance")
        .update({ kiosk_reopened: true })
        .eq("athlete_id", athlete.id)
        .eq("session_date", sessionDate)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Nothing to bring back: not checked in yet.");
      return athlete;
    },
    onSuccess: (athlete) => {
      void qc.invalidateQueries({ queryKey: ["attendance"] });
      const text = `${athlete.name} is back on the check-in list`;
      toast.success(text);
      setWeighNote({ text });
    },
    onError: (e: Error) => {
      toast.error(toUserMessage(e));
      setWeighNote({ text: toUserMessage(e), bad: true });
    },
  });
  const canReopen = sessionDate === easternToday();

  const submitWeigh = (confirmed = false) => {
    if (!weighTarget) return;
    const value = Number(weighValue);
    if (!Number.isFinite(value) || value < 40 || value > 700) {
      toast.error("Enter a weight between 40 and 700 lb");
      return;
    }
    weigh.mutate({ athlete: weighTarget, value, confirmed });
  };

  // Late = here but late (counts as present). Excused = out with a reason, not a missed day:
  // no "absent" notice goes to a parent. Tapping the same one again clears it.
  const markStatus = (a: Athlete, status: "late" | "excused") => {
    const current = todayMap.get(a.id)?.status;
    if (current === status) {
      set.mutate({ athlete_id: a.id, present: status === "late" });
    } else {
      set.mutate({ athlete_id: a.id, present: status === "late", status });
    }
  };

  const markAll = (present: boolean) => {
    roster.forEach((a) => set.mutate({ athlete_id: a.id, present }));
  };

  // History for CSV / stats
  const historyRows = useMemo(
    () =>
      attendance.filter((r) => rosterIds.has(r.athlete_id) && inDateRange(r.session_date, filters)),
    [attendance, rosterIds, filters],
  );

  const summary = useMemo(() => {
    const counts = new Map<string, { p: number; t: number }>();
    for (const r of historyRows) {
      const c = counts.get(r.athlete_id) ?? { p: 0, t: 0 };
      c.t += 1;
      if (r.present) c.p += 1;
      counts.set(r.athlete_id, c);
    }
    return roster.map((a) => {
      const c = counts.get(a.id) ?? { p: 0, t: 0 };
      return { athlete: a, present: c.p, total: c.t, pct: c.t ? (c.p / c.t) * 100 : null };
    });
  }, [historyRows, roster]);

  const exportCSV = () =>
    downloadCSV(
      "attendance.csv",
      historyRows.map((r) => {
        const a = byId.get(r.athlete_id);
        const bw = bwByAthleteDate.get(`${r.athlete_id}:${r.session_date}`);
        return {
          date: r.session_date,
          athlete: a?.name ?? "",
          sport: a?.sport ?? "",
          grade: a?.grade ?? "",
          present: r.present ? "yes" : "no",
          bodyweight: bw ?? "",
        };
      }),
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold sm:text-3xl">Attendance</h1>
          <p className="text-sm text-muted-foreground">Tap to check athletes in for a session.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowQr((v) => !v)}>
            <QrCode className="h-4 w-4" /> Check-in QR
          </Button>
          <Button variant="outline" size="sm" onClick={exportCSV} disabled={!historyRows.length}>
            <Download className="h-4 w-4" /> CSV
          </Button>
        </div>
      </div>

      {showQr && (
        <Card className="border-primary/40">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">No-PIN roster check-in</CardTitle>
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-primary">
                <Users className="h-3 w-3" /> No login
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Athletes scan, find their name on the team roster, enter bodyweight, and are marked
              present for today.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-w-xs">
              <Label className="text-xs">Team</Label>
              <Select value={qrTeam?.id ?? ""} onValueChange={setQrTeamId}>
                <SelectTrigger className="h-11">
                  <SelectValue placeholder="Select a team" />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {rosterUrl ? (
              <>
                <div className="flex justify-center">
                  <div className="rounded-md bg-white p-4 shadow-sm">
                    <QRCodeSVG value={rosterUrl} size={240} level="M" />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Direct link</Label>
                  <div className="flex gap-2">
                    <Input value={rosterUrl} readOnly className="text-xs" />
                    <Button
                      size="icon"
                      variant="outline"
                      onClick={() => {
                        void navigator.clipboard.writeText(rosterUrl);
                        toast.success("Link copied");
                      }}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Create a team first to generate a roster check-in code.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <AttendanceActivity sessionDate={sessionDate} />

      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[color:var(--color-success)] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[color:var(--color-success)]" />
              </span>
              Just checked in
            </CardTitle>
            <span className="flex items-center gap-1 text-[11px] uppercase tracking-wide text-muted-foreground">
              <Radio className="h-3 w-3" /> Live
            </span>
          </div>
        </CardHeader>
        <CardContent>
          {recentCheckIns.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              No check-ins yet for {sessionDate}. Scans from the QR code appear here instantly.
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {recentCheckIns.map(({ row, at }) => {
                const a = byId.get(row.athlete_id);
                const isNew = liveIds.includes(row.id);
                const bw = bwByAthleteDate.get(`${row.athlete_id}:${row.session_date}`);
                return (
                  <li
                    key={row.id}
                    className={cn(
                      "flex items-center gap-3 py-2 transition-colors",
                      isNew && "-mx-2 rounded-md bg-[color:var(--color-success)]/10 px-2",
                    )}
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]">
                      <Check className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{a?.name ?? "Athlete"}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {[
                          a?.sport,
                          a?.grade && `G${a.grade}`,
                          a?.class_period && `P${a.class_period}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {bw != null && (
                      <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
                        {bw} lb
                      </span>
                    )}
                    {isNew && (
                      <Badge className="bg-[color:var(--color-success)] text-[color:var(--color-success-foreground)]">
                        New
                      </Badge>
                    )}
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {timeAgo(at)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Filters value={filters} onChange={setFilters} athletes={athletes} />

      <Card
        ref={checkinCardRef}
        className={cn(
          isFullscreen &&
            "fixed inset-0 z-50 m-0 overflow-y-auto rounded-none border-0 bg-background p-4",
        )}
      >
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Session check-in</CardTitle>
              <div className="flex items-center gap-1 rounded-md bg-muted p-0.5 text-xs">
                <button
                  type="button"
                  className={cn(
                    "rounded px-2 py-1 font-medium transition-colors",
                    view === "list" ? "bg-background shadow-sm" : "text-muted-foreground",
                  )}
                  onClick={() => setView("list")}
                >
                  List
                </button>
                <button
                  type="button"
                  className={cn(
                    "rounded px-2 py-1 font-medium transition-colors",
                    view === "board" ? "bg-background shadow-sm" : "text-muted-foreground",
                  )}
                  onClick={() => setView("board")}
                >
                  Board
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                value={sessionDate}
                onChange={(e) => setSessionDate(e.target.value)}
                className="w-40"
              />
              {view === "list" && (
                <>
                  <Button size="sm" variant="outline" onClick={() => markAll(true)}>
                    All in
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => markAll(false)}>
                    Clear
                  </Button>
                </>
              )}
              <Button
                size="icon"
                variant="outline"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              >
                {isFullscreen ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </Button>
            </div>
          </div>
          {weighNote && (
            <div
              role="status"
              className={cn(
                "mt-2 rounded-md px-3 py-2 text-sm font-medium",
                weighNote.bad
                  ? "bg-destructive/15 text-destructive"
                  : "bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]",
              )}
            >
              {weighNote.text}
            </div>
          )}
          {roster.length > 0 && (
            <div className="mt-2 flex items-center gap-2">
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {presentTodayCount}/{roster.length} present
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-[color:var(--color-success)] transition-all"
                  style={{ width: `${(presentTodayCount / roster.length) * 100}%` }}
                />
              </div>
            </div>
          )}
        </CardHeader>
        <CardContent>
          {roster.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              No athletes match your filters.
            </div>
          ) : view === "board" ? (
            <>
              <div className="relative mb-3">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={boardSearch}
                  onChange={(e) => setBoardSearch(e.target.value)}
                  placeholder="Find a name…"
                  className="pl-9"
                />
              </div>
              {boardRoster.length === 0 ? (
                <div className="py-8 text-center text-sm text-muted-foreground">
                  No athletes match "{boardSearch}".
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {boardRoster.map((a) => {
                    const row = todayMap.get(a.id);
                    const present = row?.present === true;
                    const checkedInAt = present
                      ? formatCheckInTime(row?.updated_at ?? row?.created_at)
                      : "";
                    const bw = todayBwMap.get(a.id);
                    const justIn = justInAthleteIds.includes(a.id);
                    return (
                      <div key={a.id} className="flex flex-col gap-1">
                        <div className="relative flex-1">
                          <button
                            type="button"
                            onClick={() => {
                              set.mutate({ athlete_id: a.id, present: !present });
                              if (present) {
                                void notifyParent(a.id, "missed_session", {
                                  date: sessionDate,
                                  reason: "Marked absent for today's session.",
                                });
                              }
                            }}
                            className={cn(
                              "flex h-full w-full flex-col items-center gap-1 rounded-xl border py-3 pl-3 pr-11 text-center transition-all duration-500 active:scale-95",
                              present
                                ? "border-[color:var(--color-success)]/50 bg-[color:var(--color-success)]/15"
                                : "border-border/50 bg-muted/20 hover:border-primary/40 hover:bg-primary/5",
                              justIn && "scale-[1.04] ring-2 ring-[color:var(--color-success)]",
                            )}
                          >
                            {present ? (
                              <Check className="h-5 w-5 text-[color:var(--color-success)]" />
                            ) : (
                              <div className="h-5 w-5 rounded-full border-2 border-muted-foreground/25" />
                            )}
                            <div className="w-full truncate text-sm font-semibold">{a.name}</div>
                            {bw != null && (
                              <div className="text-[11px] tabular-nums text-muted-foreground">
                                {bw} lb
                              </div>
                            )}
                            {checkedInAt && (
                              <div className="text-[11px] tabular-nums text-muted-foreground">
                                {checkedInAt}
                              </div>
                            )}
                            {present && row?.kiosk_reopened && canReopen && (
                              <div className="text-[11px] font-medium text-primary">
                                Back on check-in list
                              </div>
                            )}
                            {row?.status === "late" && (
                              <div className="text-[11px] font-semibold text-amber-500">Late</div>
                            )}
                            {row?.status === "excused" && (
                              <div className="text-[11px] font-semibold text-sky-500">Excused</div>
                            )}
                          </button>
                          {present && !row?.kiosk_reopened && canReopen && (
                            <button
                              type="button"
                              onClick={() => reopen.mutate(a)}
                              aria-label={`Bring ${a.name} back on the check-in list`}
                              title="Bring name back on the check-in list"
                              className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border border-border/60 bg-background/80 text-muted-foreground hover:text-foreground"
                            >
                              <Undo2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setWeighTarget(a)}
                            aria-label={`Weigh in ${a.name}`}
                            title="Log a weigh-in"
                            className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border/60 bg-background/80 text-muted-foreground hover:text-foreground"
                          >
                            <Scale className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="flex gap-1">
                          {(["late", "excused"] as const).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => markStatus(a, st)}
                              aria-label={`Mark ${a.name} ${st}`}
                              className={cn(
                                "h-7 flex-1 rounded-md border text-[11px] font-medium capitalize",
                                row?.status === st
                                  ? st === "late"
                                    ? "border-amber-500 bg-amber-500/15 text-amber-500"
                                    : "border-sky-500 bg-sky-500/15 text-sky-500"
                                  : "border-border/50 text-muted-foreground hover:bg-muted/40",
                              )}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <ul className="divide-y divide-border">
              {roster.map((a) => {
                const present = todayMap.get(a.id)?.present;
                const bw = todayBwMap.get(a.id);
                return (
                  <li key={a.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{a.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {[a.sport, a.grade && `G${a.grade}`, a.position]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {bw != null && (
                      <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
                        {bw} lb
                      </span>
                    )}
                    <div className="flex gap-1">
                      {present === true && canReopen && !todayMap.get(a.id)?.kiosk_reopened && (
                        <Button
                          size="icon"
                          variant="outline"
                          onClick={() => reopen.mutate(a)}
                          aria-label={`Bring ${a.name} back on the check-in list`}
                          title="Bring name back on the check-in list"
                        >
                          <Undo2 className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="outline"
                        onClick={() => setWeighTarget(a)}
                        aria-label={`Weigh in ${a.name}`}
                        title="Log a weigh-in"
                      >
                        <Scale className="h-4 w-4" />
                      </Button>
                      {(["late", "excused"] as const).map((st) => (
                        <Button
                          key={st}
                          size="sm"
                          variant="outline"
                          className={cn(
                            "capitalize",
                            todayMap.get(a.id)?.status === st &&
                              (st === "late"
                                ? "border-amber-500 bg-amber-500/15 text-amber-500"
                                : "border-sky-500 bg-sky-500/15 text-sky-500"),
                          )}
                          onClick={() => markStatus(a, st)}
                          aria-label={`Mark ${a.name} ${st}`}
                        >
                          {st}
                        </Button>
                      ))}
                      <Button
                        size="icon"
                        variant={present === true ? "default" : "outline"}
                        className={cn(
                          present === true &&
                            "bg-[color:var(--color-success)] text-[color:var(--color-success-foreground)] hover:opacity-90",
                        )}
                        onClick={() => set.mutate({ athlete_id: a.id, present: true })}
                        aria-label="Present"
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant={present === false ? "default" : "outline"}
                        className={cn(
                          present === false &&
                            "bg-destructive text-destructive-foreground hover:opacity-90",
                        )}
                        onClick={() => {
                          set.mutate({ athlete_id: a.id, present: false });
                          if (present !== false) {
                            void notifyParent(a.id, "missed_session", {
                              date: sessionDate,
                              reason: "Marked absent for today's session.",
                            });
                          }
                        }}
                        aria-label="Absent"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Attendance summary</CardTitle>
        </CardHeader>
        <CardContent>
          {summary.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted-foreground">No data yet.</div>
          ) : (
            <ul className="divide-y divide-border">
              {[...summary]
                .sort((a, b) => b.present - a.present)
                .map(({ athlete, present, total, pct }) => (
                  <li key={athlete.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{athlete.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {present} of {total} sessions
                      </div>
                    </div>
                    <Badge
                      variant={pct != null && pct >= 90 ? "default" : "secondary"}
                      className={cn(
                        pct != null &&
                          pct >= 90 &&
                          "bg-[color:var(--color-success)] text-[color:var(--color-success-foreground)]",
                      )}
                    >
                      {pct != null ? `${pct.toFixed(0)}%` : "—"}
                    </Badge>
                  </li>
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!weighTarget} onOpenChange={(open) => !open && closeWeigh()}>
        <DialogContent container={isFullscreen ? checkinCardRef.current : null}>
          <DialogHeader>
            <DialogTitle>Weigh in {weighTarget?.name}</DialogTitle>
          </DialogHeader>
          {weighConfirm ? (
            <div className="space-y-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p>
                <b>{weighValue} lb</b> is 30% or more away from this athlete's last two weeks (about{" "}
                {weighConfirm.recentAvg} lb). That's usually a typo. Is it right?
              </p>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  disabled={weigh.isPending}
                  onClick={() => {
                    setWeighConfirm(null);
                    setWeighValue("");
                  }}
                >
                  Re-enter
                </Button>
                <Button disabled={weigh.isPending} onClick={() => submitWeigh(true)}>
                  Yes, that's right
                </Button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitWeigh();
              }}
              className="space-y-3"
            >
              <div>
                <Label htmlFor="board-bw">Weight (lb)</Label>
                <Input
                  id="board-bw"
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  min={40}
                  max={700}
                  autoFocus
                  value={weighValue}
                  onChange={(e) => setWeighValue(e.target.value)}
                  placeholder="e.g. 185.4"
                  className="h-14 text-center text-xl"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Saving also marks them present for {sessionDate}.
                </p>
              </div>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={closeWeigh}>
                  Cancel
                </Button>
                <Button type="submit" disabled={weigh.isPending || !weighValue.trim()}>
                  {weigh.isPending ? "Saving…" : "Save weigh-in"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
