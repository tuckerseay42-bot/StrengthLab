// Taking kids out of a class period at semester change. Nobody is deleted or archived:
// only the class period label is blanked, so history stays and the kid shows up as "no
// class period" until they are put in a new one.

export type PeriodAthlete = { id: string; class_period: string | null };

export type ClearItem<T extends PeriodAthlete = PeriodAthlete> = {
  athlete: T;
  /** The label they have now, as written (kept so Undo can put it back exactly). */
  period: string;
};

/** "3rd Period", " 3RD  period " and "3rd period" are the same label. */
export function normPeriod(s: string | null | undefined): string {
  return (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The class periods in use, one entry per label (first spelling wins), with how many kids each has. */
export function periodCounts(athletes: PeriodAthlete[]): { label: string; count: number }[] {
  const byNorm = new Map<string, { label: string; count: number }>();
  for (const a of athletes) {
    const label = (a.class_period ?? "").trim();
    if (!label) continue;
    const k = normPeriod(label);
    const cur = byNorm.get(k);
    if (cur) cur.count += 1;
    else byNorm.set(k, { label, count: 1 });
  }
  return Array.from(byNorm.values()).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
}

/** Everyone in the chosen periods. */
export function planClearPeriods<T extends PeriodAthlete>(
  athletes: T[],
  periods: string[],
): ClearItem<T>[] {
  const wanted = new Set(periods.map(normPeriod));
  const items: ClearItem<T>[] = [];
  for (const a of athletes) {
    const label = (a.class_period ?? "").trim();
    if (label && wanted.has(normPeriod(label))) items.push({ athlete: a, period: label });
  }
  return items;
}

export type SyncPlan<T extends PeriodAthlete> = {
  items: ClearItem<T>[];
  /** The period labels the file mentions, as written. */
  labels: string[];
};

/**
 * For each period the file mentions: anyone in that period now who is not matched to a row
 * in the file. Periods the file does not mention are never touched.
 */
export function planSyncFromFile<T extends PeriodAthlete>(
  athletes: T[],
  rows: { matchedId?: string | null; period?: string | null }[],
): SyncPlan<T> {
  const matched = new Set<string>();
  const labelByNorm = new Map<string, string>();
  for (const r of rows) {
    if (r.matchedId) matched.add(r.matchedId);
    const label = (r.period ?? "").trim();
    if (label && !labelByNorm.has(normPeriod(label))) labelByNorm.set(normPeriod(label), label);
  }
  const items: ClearItem<T>[] = [];
  for (const a of athletes) {
    const label = (a.class_period ?? "").trim();
    if (!label || matched.has(a.id)) continue;
    if (labelByNorm.has(normPeriod(label))) items.push({ athlete: a, period: label });
  }
  return { items, labels: Array.from(labelByNorm.values()) };
}

/** Splits a list into chunks (long id lists would make the request address too long). */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
