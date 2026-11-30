import { describe, expect, it } from "vitest";
import {
  chunk,
  normPeriod,
  periodCounts,
  planClearPeriods,
  planSyncFromFile,
} from "./class-period-clear";

const kid = (id: string, class_period: string | null) => ({ id, class_period });

describe("normPeriod", () => {
  it("ignores capitals and extra spaces", () => {
    expect(normPeriod(" 3RD   Period ")).toBe("3rd period");
    expect(normPeriod(null)).toBe("");
  });
});

describe("periodCounts", () => {
  it("counts each period once, even spelled differently, in natural order", () => {
    const r = periodCounts([
      kid("a", "10th"),
      kid("b", "2nd"),
      kid("c", "2nd "),
      kid("d", "2ND"),
      kid("e", null),
      kid("f", ""),
    ]);
    expect(r).toEqual([
      { label: "2nd", count: 3 },
      { label: "10th", count: 1 },
    ]);
  });
});

describe("planClearPeriods", () => {
  const all = [kid("a", "1st"), kid("b", "2nd"), kid("c", "2nd"), kid("d", null), kid("e", "3rd")];
  it("lists everyone in the chosen periods and nobody else", () => {
    const items = planClearPeriods(all, ["2nd", "3rd"]);
    expect(items.map((i) => i.athlete.id)).toEqual(["b", "c", "e"]);
    expect(items[0].period).toBe("2nd");
  });
  it("matches a label however it is spelled", () => {
    expect(planClearPeriods([kid("a", "3rd Period")], ["3RD period"])).toHaveLength(1);
  });
  it("is empty when no period is chosen", () => {
    expect(planClearPeriods(all, [])).toEqual([]);
  });
});

describe("planSyncFromFile", () => {
  const roster = [
    kid("a", "3rd"),
    kid("b", "3rd"),
    kid("c", "3rd"), // current 3rd period
    kid("d", "4th"),
    kid("e", "4th"), // 4th period is not in the file
    kid("f", null),
  ];
  it("clears only kids in a period the file mentions who are not in the file", () => {
    const plan = planSyncFromFile(roster, [
      { matchedId: "a", period: "3rd" },
      { matchedId: "f", period: "3rd" }, // a new kid joining 3rd
    ]);
    expect(plan.items.map((i) => i.athlete.id)).toEqual(["b", "c"]);
    expect(plan.labels).toEqual(["3rd"]);
  });
  it("never touches a period the file does not mention", () => {
    const plan = planSyncFromFile(roster, [{ matchedId: "a", period: "3rd" }]);
    expect(plan.items.some((i) => i.athlete.id === "d" || i.athlete.id === "e")).toBe(false);
  });
  it("keeps a kid who is in the file under a different period", () => {
    // b moves from 3rd to 4th: the file says 4th, so b is not "removed", the import moves them.
    const plan = planSyncFromFile(roster, [
      { matchedId: "a", period: "3rd" },
      { matchedId: "b", period: "4th" },
    ]);
    expect(plan.items.map((i) => i.athlete.id).sort()).toEqual(["c", "d", "e"]);
  });
  it("a row that did not match anyone clears nobody extra", () => {
    const plan = planSyncFromFile(roster, [{ matchedId: null, period: "3rd" }]);
    // a, b, c are all "not in the file" here: this is the case the preview exists for.
    expect(plan.items).toHaveLength(3);
  });
  it("is empty when the file has no periods", () => {
    expect(planSyncFromFile(roster, [{ matchedId: "a", period: "" }]).items).toEqual([]);
  });
  it("compares labels loosely", () => {
    const plan = planSyncFromFile(
      [kid("a", "3rd Period"), kid("b", "3rd Period")],
      [{ matchedId: "a", period: "3RD period" }],
    );
    expect(plan.items.map((i) => i.athlete.id)).toEqual(["b"]);
  });
});

describe("chunk", () => {
  it("splits a list", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});
