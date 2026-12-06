import { describe, expect, it } from "vitest";
import { bestE1rm } from "./prescription";
import { isNewerRow, newestByReps, raisesTooMuch } from "./rep-max-current";
import type { RepMax } from "./queries";

let n = 0;
const rm = (o: Partial<RepMax> & { reps: number; load: number }): RepMax => ({
  id: `r${++n}`,
  athlete_id: "kid",
  exercise_id: "ex-bench",
  exercise_name: "Bench Press",
  tested_at: "2026-10-01",
  notes: null,
  created_at: "2026-10-01T12:00:00Z",
  ...o,
});

describe("isNewerRow / newestByReps", () => {
  it("newer date wins, then newer save time, then id", () => {
    const a = rm({ reps: 1, load: 1, tested_at: "2026-11-20" });
    const b = rm({ reps: 1, load: 2, tested_at: "2026-11-01" });
    expect(isNewerRow(a, b)).toBe(true);
    const c = rm({ reps: 1, load: 3, tested_at: "2026-11-20", created_at: "2026-11-20T09:00:00Z" });
    const d = rm({ reps: 1, load: 4, tested_at: "2026-11-20", created_at: "2026-11-20T08:00:00Z" });
    expect(isNewerRow(c, d)).toBe(true);
  });

  it("keeps one row per number of reps, the newest", () => {
    const rows = [
      rm({ reps: 1, load: 245, tested_at: "2026-11-06" }),
      rm({ reps: 1, load: 225, tested_at: "2026-11-20" }),
      rm({ reps: 3, load: 215, tested_at: "2026-10-16" }),
    ];
    const m = newestByReps(rows);
    expect(Number(m.get(1)!.load)).toBe(225);
    expect(Number(m.get(3)!.load)).toBe(215);
  });
});

describe("a coach's downward correction sticks", () => {
  it("uses the newer, lower 1RM over an older, higher one", () => {
    const best = bestE1rm(
      [
        rm({ reps: 1, load: 245, tested_at: "2026-11-06" }),
        rm({ reps: 1, load: 225, tested_at: "2026-11-20" }),
      ],
      "kid",
      "ex-bench",
      "Bench Press",
    );
    expect(best?.e1rm).toBe(225);
  });

  it("still lets a newer, higher result raise it", () => {
    const best = bestE1rm(
      [
        rm({ reps: 1, load: 225, tested_at: "2026-11-06" }),
        rm({ reps: 1, load: 245, tested_at: "2026-11-20" }),
      ],
      "kid",
      "ex-bench",
      "Bench Press",
    );
    expect(best?.e1rm).toBe(245);
  });

  it("with no stored 1RM, estimates from the newest result at each rep count", () => {
    // 3RM was 235 in October (est 258.5), corrected to 215 in November (est 236.5); the 5RM is 185 (est 215.8)
    const best = bestE1rm(
      [
        rm({ reps: 3, load: 235, tested_at: "2026-10-10" }),
        rm({ reps: 3, load: 215, tested_at: "2026-11-20" }),
        rm({ reps: 5, load: 185, tested_at: "2026-10-20" }),
      ],
      "kid",
      "ex-bench",
      "Bench Press",
    );
    expect(Math.round(best!.e1rm * 10) / 10).toBe(236.5);
  });

  it("a stored 1RM still wins over estimates from other rep counts", () => {
    const best = bestE1rm(
      [rm({ reps: 1, load: 200 }), rm({ reps: 5, load: 200, tested_at: "2026-11-20" })],
      "kid",
      "ex-bench",
      "Bench Press",
    );
    expect(best?.e1rm).toBe(200);
  });
});

describe("raisesTooMuch (the 15% typo guard)", () => {
  it("flags more than 15% over the current max", () => {
    expect(raisesTooMuch(260, 225)).toBe(true); // +15.6%
    expect(raisesTooMuch(255, 225)).toBe(false); // +13.3%
    expect(raisesTooMuch(258, 225)).toBe(false); // +14.7%
  });
  it("has nothing to compare to the first time", () => {
    expect(raisesTooMuch(500, null)).toBe(false);
    expect(raisesTooMuch(500, 0)).toBe(false);
  });
});
