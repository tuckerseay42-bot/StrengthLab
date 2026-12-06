import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { athletesQO, athleteDisplayName, titleCaseName, type Athlete } from "@/lib/queries";
import { TEST_TYPES } from "@/lib/domain";
import { useActiveTeamId } from "@/hooks/use-active-team";
import { getScopedOrgId } from "@/lib/scoped-insert";
import {
  parseRosterPdf,
  buildClassPeriodCsv,
  buildAthleteRosterCsv,
  type RosterPdfRow,
} from "@/lib/roster-pdf-parse";
import { toRecords } from "@/lib/csv-parse";
import { matchCandidates, splitFullName, type RowMatchConfidence } from "@/lib/name-match";
import { AthleteCombobox } from "@/components/athlete-combobox";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { ClearPeriodsDialog } from "@/components/class-period-clear";
import { planSyncFromFile, type ClearItem } from "@/lib/class-period-clear";
import { Upload, Download, FileText, FileUp } from "lucide-react";

type EntityKind = "athletes" | "tests" | "lifts" | "attendance" | "class_period";

const TEMPLATES: Record<EntityKind, { headers: string[]; sample: string[] }> = {
  athletes: {
    headers: [
      "first_name",
      "last_name",
      "grade",
      "sport",
      "position",
      "graduation_year",
      "bodyweight",
      "height_in",
      "athlete_email",
      "parent_email",
      "student_id",
      "class_period",
    ],
    sample: [
      "Jane",
      "Doe",
      "11",
      "Track & Field",
      "Sprinter",
      "2027",
      "145",
      "66",
      "jane@example.com",
      "",
      "",
      "3rd Period",
    ],
  },
  class_period: {
    headers: ["athlete_name", "student_id", "class_period"],
    sample: ["Jane Doe", "", "3rd Period"],
  },
  tests: {
    headers: ["athlete_name", "test_type", "value", "test_date", "notes"],
    sample: ["Jane Doe", "vertical_jump", "24.5", "2026-05-01", ""],
  },
  lifts: {
    headers: ["athlete_name", "exercise", "load", "sets", "reps", "lift_date", "notes"],
    sample: ["Jane Doe", "Back Squat", "185", "3", "5", "2026-05-01", ""],
  },
  attendance: {
    headers: ["athlete_name", "session_date", "present", "notes"],
    sample: ["Jane Doe", "2026-05-01", "true", ""],
  },
};

export const Route = createFileRoute("/import")({
  head: () => ({ meta: [{ title: "CSV Import — Catamounts Strength" }] }),
  component: ImportPage,
});

// The four kinds below all look up an EXISTING athlete by name (never
// create one) — every one of them needs the same "didn't match exactly?
// check last name, then ask" treatment, not just the roster/class-period
// path, or the same complaint just moves to whichever kind wasn't fixed.
const NEEDS_MATCH: EntityKind[] = ["class_period", "tests", "lifts", "attendance"];

type MatchRow = {
  idx: number;
  rawName: string;
  matchId: string;
  suggestedId: string;
  confidence: RowMatchConfidence;
};

function downloadTemplate(kind: EntityKind) {
  const t = TEMPLATES[kind];
  const csv = [t.headers.join(","), t.sample.join(",")].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${kind}-template.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function ImportPage() {
  const [kind, setKind] = useState<EntityKind>("athletes");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    inserted: number;
    skipped: number;
    errors: string[];
  } | null>(null);
  const [activeTeamId] = useActiveTeamId();
  const qc = useQueryClient();
  const { data: athletes = [] } = useQuery(athletesQO);

  // Class period import only: also take the period off kids who are in a period named in the
  // file but not in the file. Shown as a preview first; nobody is deleted.
  const [syncRemove, setSyncRemove] = useState(false);
  const [syncPlan, setSyncPlan] = useState<{
    items: ClearItem<Athlete>[];
    labels: string[];
    unmatched: number;
  } | null>(null);

  // PDF roster path (athletes + class_period): the file is parsed into rows
  // once, then re-rendered into the same CSV text the manual-upload path
  // uses — so everything downstream (preview table, matching, import) is
  // shared with the hand-built-CSV flow.
  const [pdfRows, setPdfRows] = useState<RosterPdfRow[] | null>(null);
  const [periodLabel, setPeriodLabel] = useState("");
  const [sportLabel, setSportLabel] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfFileName, setPdfFileName] = useState<string | null>(null);

  const parsed = useMemo(() => (text ? toRecords(text) : { headers: [], records: [] }), [text]);

  // User decisions (confirmed a suggestion, said "no, different", or picked
  // one by hand) layered on top of the auto-computed suggestions — kept
  // separate so a background athletes refetch can't silently wipe a
  // decision the coach already made.
  const [matchOverrides, setMatchOverrides] = useState<Record<number, Partial<MatchRow>>>({});

  const matchRows = useMemo<MatchRow[] | null>(() => {
    if (!NEEDS_MATCH.includes(kind) || !parsed.records.length) return null;
    return parsed.records.map((r, idx) => {
      const rawName = (r.athlete_name || r.athlete || "").trim();
      const studentId = kind === "class_period" ? r.student_id : undefined;
      const { firstName, lastName } = splitFullName(rawName);
      const candidates =
        rawName || studentId ? matchCandidates({ firstName, lastName, studentId }, athletes) : [];
      const top = candidates[0];
      const confidence: RowMatchConfidence = top?.confidence ?? "none";
      const autoApply = confidence === "id" || confidence === "exact";
      const base: MatchRow = {
        idx,
        rawName,
        matchId: autoApply && top ? top.athlete.id : "",
        suggestedId: !autoApply && top ? top.athlete.id : "",
        confidence,
      };
      return { ...base, ...matchOverrides[idx] };
    });
  }, [kind, parsed.records, athletes, matchOverrides]);

  const confirmSuggestion = (idx: number, suggestedId: string) => {
    setMatchOverrides((prev) => ({
      ...prev,
      [idx]: { matchId: suggestedId, suggestedId: "", confidence: "manual" },
    }));
  };
  const dismissSuggestion = (idx: number) => {
    setMatchOverrides((prev) => ({ ...prev, [idx]: { suggestedId: "" } }));
  };
  const setManualMatch = (idx: number, athleteId: string) => {
    setMatchOverrides((prev) => ({
      ...prev,
      [idx]: { matchId: athleteId, suggestedId: "", confidence: athleteId ? "manual" : "none" },
    }));
  };

  const buildCsvForKind = (rows: RosterPdfRow[], period: string, sport: string) =>
    kind === "athletes"
      ? buildAthleteRosterCsv(rows, { sport, classPeriod: period })
      : buildClassPeriodCsv(rows, period);

  const onFile = async (f: File | null) => {
    if (!f) return;
    setPdfRows(null);
    setPdfFileName(null);
    setFileName(f.name);
    setResult(null);
    setMatchOverrides({});
    setText(await f.text());
  };

  const onPdfFile = async (f: File | null) => {
    if (!f) return;
    setPdfBusy(true);
    setResult(null);
    setMatchOverrides({});
    try {
      const { rows, periodGuess } = await parseRosterPdf(f);
      if (!rows.length) {
        toast.error("Couldn't find any student rows in that PDF — try the CSV format instead");
        return;
      }
      setPdfRows(rows);
      setPdfFileName(f.name);
      setFileName(null);
      const label = periodGuess ?? periodLabel;
      setPeriodLabel(label);
      setText(buildCsvForKind(rows, label, sportLabel));
      toast.success(`Found ${rows.length} student${rows.length === 1 ? "" : "s"} in that roster`);
    } catch {
      toast.error("Couldn't read that PDF — try the CSV format instead");
    } finally {
      setPdfBusy(false);
    }
  };

  const onPeriodLabelChange = (v: string) => {
    setPeriodLabel(v);
    if (pdfRows) setText(buildCsvForKind(pdfRows, v, sportLabel));
  };

  const onSportLabelChange = (v: string) => {
    setSportLabel(v);
    if (pdfRows) setText(buildCsvForKind(pdfRows, periodLabel, v));
  };

  const runImport = async (skipSyncPrompt = false) => {
    if (!parsed.records.length) {
      toast.error("No rows to import");
      return;
    }
    if (kind === "class_period" && syncRemove && !skipSyncPrompt) {
      const plan = planSyncFromFile(
        athletes,
        parsed.records.map((r, idx) => ({
          matchedId: matchRows?.[idx]?.matchId || null,
          period: r.class_period,
        })),
      );
      if (plan.items.length) {
        setSyncPlan({
          items: plan.items,
          labels: plan.labels,
          unmatched: parsed.records.filter((_, idx) => !matchRows?.[idx]?.matchId).length,
        });
        return;
      }
      toast.info("Nobody to remove: everyone in those periods is in your file.");
    }
    setBusy(true);
    const errors: string[] = [];
    let inserted = 0;
    let skipped = 0;

    try {
      if (kind === "athletes") {
        const rows = parsed.records
          .map((r, idx) => {
            const first = titleCaseName(r.first_name || r.firstname || "");
            const last = titleCaseName(r.last_name || r.lastname || "");
            if (!first && !last) {
              errors.push(`Row ${idx + 2}: missing name`);
              return null;
            }
            return {
              first_name: first || null,
              last_name: last || null,
              name: `${first} ${last}`.trim(),
              grade: r.grade ? Number(r.grade) : null,
              sport: r.sport || null,
              position: r.position || null,
              graduation_year: r.graduation_year ? Number(r.graduation_year) : null,
              bodyweight: r.bodyweight ? Number(r.bodyweight) : null,
              height_in: r.height_in ? Number(r.height_in) : null,
              athlete_email: r.athlete_email || null,
              parent_email: r.parent_email || null,
              student_id: r.student_id || null,
              class_period: r.class_period?.trim() || null,
              team_id: activeTeamId,
              status: "active",
            };
          })
          .filter(Boolean) as Record<string, unknown>[];
        if (rows.length) {
          const organization_id = await getScopedOrgId();
          const scopedRows = rows.map((r) => ({ ...r, organization_id }));
          const { error, count } = await supabase
            .from("athletes")
            .insert(scopedRows as never, { count: "exact" });
          if (error) errors.push(error.message);
          else inserted = count ?? rows.length;
        }
        skipped = parsed.records.length - rows.length;
      } else if (kind === "class_period") {
        const updates: { id: string; class_period: string | null }[] = [];
        parsed.records.forEach((r, idx) => {
          const m = matchRows?.[idx];
          if (!m?.matchId) {
            errors.push(
              `Row ${idx + 2}: athlete "${r.athlete_name || r.student_id || "?"}" not matched — not creating a new athlete`,
            );
            skipped++;
            return;
          }
          updates.push({ id: m.matchId, class_period: r.class_period?.trim() || null });
        });
        if (updates.length) {
          const results = await Promise.all(
            updates.map((u) =>
              supabase
                .from("athletes")
                .update({ class_period: u.class_period } as never)
                .eq("id", u.id),
            ),
          );
          results.forEach((res, i) => {
            if (res.error) errors.push(`${updates[i].id}: ${res.error.message}`);
          });
          inserted = updates.length - results.filter((r) => r.error).length;
        }
      } else if (kind === "tests") {
        const rows: Record<string, unknown>[] = [];
        parsed.records.forEach((r, idx) => {
          const m = matchRows?.[idx];
          if (!m?.matchId) {
            errors.push(`Row ${idx + 2}: athlete "${r.athlete_name}" not matched`);
            skipped++;
            return;
          }
          const tt = TEST_TYPES.find((t) => t.value === r.test_type);
          if (!tt) {
            errors.push(`Row ${idx + 2}: unknown test_type "${r.test_type}"`);
            skipped++;
            return;
          }
          const val = Number(r.value);
          if (!isFinite(val)) {
            errors.push(`Row ${idx + 2}: invalid value`);
            skipped++;
            return;
          }
          rows.push({
            athlete_id: m.matchId,
            test_type: r.test_type,
            value: val,
            unit: tt.unit,
            test_date: r.test_date || new Date().toISOString().slice(0, 10),
            notes: r.notes || null,
          });
        });
        if (rows.length) {
          const { error, count } = await supabase
            .from("tests")
            .insert(rows as never, { count: "exact" });
          if (error) errors.push(error.message);
          else inserted = count ?? rows.length;
        }
      } else if (kind === "lifts") {
        const rows: Record<string, unknown>[] = [];
        parsed.records.forEach((r, idx) => {
          const m = matchRows?.[idx];
          if (!m?.matchId) {
            errors.push(`Row ${idx + 2}: athlete "${r.athlete_name}" not matched`);
            skipped++;
            return;
          }
          if (!r.exercise) {
            errors.push(`Row ${idx + 2}: missing exercise`);
            skipped++;
            return;
          }
          rows.push({
            athlete_id: m.matchId,
            exercise: r.exercise,
            load: r.load ? Number(r.load) : null,
            sets: r.sets ? Number(r.sets) : null,
            reps: r.reps ? Number(r.reps) : null,
            lift_date: r.lift_date || new Date().toISOString().slice(0, 10),
            notes: r.notes || null,
          });
        });
        if (rows.length) {
          const { error, count } = await supabase
            .from("lifts")
            .insert(rows as never, { count: "exact" });
          if (error) errors.push(error.message);
          else inserted = count ?? rows.length;
        }
      } else if (kind === "attendance") {
        const rows: Record<string, unknown>[] = [];
        parsed.records.forEach((r, idx) => {
          const m = matchRows?.[idx];
          if (!m?.matchId) {
            errors.push(`Row ${idx + 2}: athlete "${r.athlete_name}" not matched`);
            skipped++;
            return;
          }
          if (!r.session_date) {
            errors.push(`Row ${idx + 2}: missing session_date`);
            skipped++;
            return;
          }
          const present = /^(1|true|yes|y|present|p)$/i.test((r.present || "").trim());
          rows.push({
            athlete_id: m.matchId,
            session_date: r.session_date,
            present,
            notes: r.notes || null,
          });
        });
        if (rows.length) {
          const { error, count } = await supabase
            .from("attendance")
            .insert(rows as never, { count: "exact" });
          if (error) errors.push(error.message);
          else inserted = count ?? rows.length;
        }
      }

      setResult({ inserted, skipped, errors });
      if (inserted > 0) {
        toast.success(`Imported ${inserted} row${inserted === 1 ? "" : "s"}`);
        qc.invalidateQueries();
      } else if (errors.length) {
        toast.error("Import failed — see details below");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold sm:text-3xl">CSV Import</h1>
        <p className="text-sm text-muted-foreground">
          Bulk-load athletes, tests, lifts, or attendance from a CSV file.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">1. Choose what to import</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-[220px_1fr] items-end">
          <div>
            <Label>Data type</Label>
            <Select
              value={kind}
              onValueChange={(v) => {
                setKind(v as EntityKind);
                setResult(null);
                setMatchOverrides({});
                setPdfRows(null);
                setPdfFileName(null);
                setFileName(null);
                setText("");
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="athletes">Athletes (roster)</SelectItem>
                <SelectItem value="class_period">Class period (update existing)</SelectItem>
                <SelectItem value="tests">Tests</SelectItem>
                <SelectItem value="lifts">Lifts</SelectItem>
                <SelectItem value="attendance">Attendance</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-sm text-muted-foreground">
            <div className="mb-2">
              <span className="font-medium text-foreground">Expected columns:</span>{" "}
              {TEMPLATES[kind].headers.join(", ")}
            </div>
            {kind === "class_period" && (
              <p className="mb-2 text-xs">
                Matches each row to an athlete already in your roster — by <code>student_id</code>{" "}
                when given, otherwise by full name — and sets their class period. Rows that don't
                match an existing athlete are skipped; nothing new is created.
              </p>
            )}
            <Button variant="outline" size="sm" onClick={() => downloadTemplate(kind)}>
              <Download className="mr-2 h-4 w-4" /> Download template
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            2. Upload {kind === "class_period" || kind === "athletes" ? "a roster" : "CSV"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {(kind === "class_period" || kind === "athletes") && (
            <>
              <div>
                <Label>Upload a roster PDF (e.g. a school SIS section roster)</Label>
                <Input
                  type="file"
                  accept=".pdf,application/pdf"
                  disabled={pdfBusy}
                  onChange={(e) => onPdfFile(e.target.files?.[0] ?? null)}
                />
                {pdfFileName && (
                  <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                    <FileUp className="h-4 w-4" /> {pdfFileName} — {pdfRows?.length ?? 0} student
                    {(pdfRows?.length ?? 0) === 1 ? "" : "s"} found
                  </div>
                )}
              </div>
              {pdfRows && (
                <div className="flex flex-wrap gap-3">
                  <div className="max-w-xs">
                    <Label>Class period label</Label>
                    <Input
                      value={periodLabel}
                      onChange={(e) => onPeriodLabelChange(e.target.value)}
                      placeholder="e.g. 2nd Period"
                    />
                  </div>
                  {kind === "athletes" && (
                    <div className="max-w-xs">
                      <Label>Sport</Label>
                      <Input
                        value={sportLabel}
                        onChange={(e) => onSportLabelChange(e.target.value)}
                        placeholder="e.g. Football"
                      />
                    </div>
                  )}
                </div>
              )}
              <p className="text-xs text-muted-foreground">Or paste/upload a CSV instead:</p>
            </>
          )}
          <Input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => onFile(e.target.files?.[0] ?? null)}
          />
          {fileName && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <FileText className="h-4 w-4" /> {fileName} — {parsed.records.length} row
              {parsed.records.length === 1 ? "" : "s"} detected
            </div>
          )}
          {kind === "athletes" && !activeTeamId && (
            <p className="text-xs text-destructive">
              Tip: pick an active team in the header so imported athletes are assigned to it.
            </p>
          )}
          {parsed.records.length > 0 && (
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    {parsed.headers.map((h) => (
                      <th key={h} className="px-2 py-1 text-left font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.records.slice(0, 5).map((r, i) => (
                    <tr key={i} className="border-t">
                      {parsed.headers.map((h) => (
                        <td key={h} className="px-2 py-1">
                          {r[h]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {parsed.records.length > 5 && (
                <div className="border-t px-2 py-1 text-xs text-muted-foreground">
                  …and {parsed.records.length - 5} more
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {matchRows && matchRows.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">3. Review matches</CardTitle>
          </CardHeader>
          <CardContent>
            {(() => {
              const pending = matchRows.filter((m) => !m.matchId);
              if (pending.length === 0) {
                return (
                  <p className="text-sm text-muted-foreground">
                    All {matchRows.length} rows matched an existing athlete.
                  </p>
                );
              }
              return (
                <>
                  <p className="mb-3 text-xs text-muted-foreground">
                    {matchRows.length - pending.length} of {matchRows.length} matched automatically.
                    The rest need a quick check before import.
                  </p>
                  <ul className="divide-y divide-border">
                    {pending.map((m) => {
                      const suggested = m.suggestedId
                        ? athletes.find((a) => a.id === m.suggestedId)
                        : null;
                      return (
                        <li key={m.idx} className="py-2.5">
                          <div className="mb-1 text-xs text-muted-foreground">
                            Row {m.idx + 2}: "{m.rawName || "?"}"
                          </div>
                          {suggested ? (
                            <div className="space-y-1.5">
                              <p className="text-sm">
                                Same last name as{" "}
                                <span className="font-medium text-foreground">
                                  {athleteDisplayName(suggested)}
                                </span>{" "}
                                — same athlete?
                              </p>
                              <div className="flex gap-1.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => confirmSuggestion(m.idx, m.suggestedId)}
                                >
                                  Yes
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => dismissSuggestion(m.idx)}
                                >
                                  No, different
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <AthleteCombobox
                              athletes={athletes}
                              value={m.matchId}
                              onChange={(id) => setManualMatch(m.idx, id)}
                              placeholder="No match — will be skipped"
                              triggerClassName="h-9 w-64 text-xs"
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              );
            })()}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">4. Import</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {kind === "class_period" && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={syncRemove}
                onCheckedChange={(v) => setSyncRemove(v === true)}
              />
              <span>
                <b>Also remove the period from kids who aren’t in this file.</b> For each period in
                your file, kids who are in that period now but aren’t listed lose it. You see a
                preview first, and nobody is deleted.
              </span>
            </label>
          )}
          <Button onClick={() => void runImport()} disabled={busy || !parsed.records.length}>
            <Upload className="mr-2 h-4 w-4" />{" "}
            {busy
              ? "Importing…"
              : `Import ${parsed.records.length} row${parsed.records.length === 1 ? "" : "s"}`}
          </Button>
          {result && (
            <div className="space-y-2 text-sm">
              <div>
                <span className="font-medium">{result.inserted}</span>{" "}
                {kind === "class_period" ? "updated" : "inserted"}
                {result.skipped > 0 && (
                  <>
                    {" "}
                    · <span className="font-medium">{result.skipped}</span> skipped
                  </>
                )}
              </div>
              {result.errors.length > 0 && (
                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer text-destructive">
                    {result.errors.length} error{result.errors.length === 1 ? "" : "s"}
                  </summary>
                  <ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">
                    {result.errors.slice(0, 50).map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <ClearPeriodsDialog
        open={!!syncPlan}
        onOpenChange={(v) => !v && setSyncPlan(null)}
        items={syncPlan?.items ?? []}
        intro={`These kids are in ${syncPlan?.labels.join(", ")} now but aren't in your file.`}
        notice={
          syncPlan && syncPlan.unmatched > 0
            ? `${syncPlan.unmatched} row${syncPlan.unmatched === 1 ? "" : "s"} in your file didn't match anyone. If a name is misspelled, that kid could be on this list by mistake. Cancel and fix the file or the match first if you see someone who should stay.`
            : undefined
        }
        confirmLabel={`Remove ${syncPlan?.items.length ?? 0} and import`}
        onCleared={() => {
          setSyncPlan(null);
          void runImport(true);
        }}
      />
    </div>
  );
}
