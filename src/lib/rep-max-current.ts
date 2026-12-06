// "The newest result is the max." A kid's current rep max for a lift is the NEWEST row stored
// for that number of reps, not the heaviest. That is what lets a coach correct a box downward
// and have it stay: before, the heaviest row always won, so a lower number typed over it was
// outvoted by an older, higher row (often one the nightly rollup had re-added).
//
// PRs and "best ever" screens are a different question and still use the heaviest; only the
// weight used for percentages and the Training Maxes grid use the newest.
import type { RepMax } from "@/lib/queries";

type Row = Pick<RepMax, "id" | "reps" | "tested_at" | "created_at">;

/** True when `a` is a newer result than `b` (date, then when it was saved, then id). */
export function isNewerRow(a: Row, b: Row): boolean {
  if (a.tested_at !== b.tested_at) return a.tested_at > b.tested_at;
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id > b.id;
}

/** The newest row for each number of reps. Pass rows for ONE athlete and ONE lift. */
export function newestByReps<T extends Row>(rows: T[]): Map<number, T> {
  const out = new Map<number, T>();
  for (const r of rows) {
    const cur = out.get(r.reps);
    if (!cur || isNewerRow(r, cur)) out.set(r.reps, r);
  }
  return out;
}

/**
 * A logged set that would raise a max by more than this much is probably a typo. The database
 * skips it (record_rep_max_candidate), and screens say "ask your coach".
 */
export const MAX_RAISE_LIMIT = 1.15;

/** True when `load` is more than 15% over the current max for those reps (and there is one). */
export function raisesTooMuch(load: number, current: number | null | undefined): boolean {
  if (current == null || !(current > 0)) return false;
  return load > current * MAX_RAISE_LIMIT;
}
