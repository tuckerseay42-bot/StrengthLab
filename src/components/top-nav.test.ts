import { describe, expect, it } from "vitest";
import { MAIN_NAV, MORE_NAV, isActive } from "./top-nav";
import { filterAthletes, emptyFilters } from "./filters";
import type { Athlete } from "@/lib/queries";

const item = (label: string) => MAIN_NAV.find((i) => i.label === label)!;

describe("which menu item is lit", () => {
  it("lights the item for its own page and pages under it", () => {
    expect(isActive(item("Athletes"), "/athletes")).toBe(true);
    expect(isActive(item("Athletes"), "/athletes/abc")).toBe(true);
    expect(isActive(item("Weight"), "/weight")).toBe(true);
  });
  it("keeps Tests and Kiosk apart", () => {
    expect(isActive(item("Tests"), "/tests")).toBe(true);
    expect(isActive(item("Tests"), "/tests/kiosk")).toBe(false);
    expect(isActive(item("Kiosk"), "/tests/kiosk")).toBe(true);
  });
  it("lights Tests for the max grid and Training View for its sub pages", () => {
    expect(isActive(item("Tests"), "/maxes")).toBe(true);
    expect(isActive(item("Training View"), "/rack-console")).toBe(true);
    expect(isActive(item("Training View"), "/training-view/session")).toBe(true);
  });
  it("does not light an item for a path that only starts with the same letters", () => {
    expect(isActive(item("Weight"), "/weightlifting")).toBe(false);
  });
});

describe("the menu", () => {
  it("has the main items you asked for, in order", () => {
    expect(MAIN_NAV.map((i) => i.label)).toEqual([
      "Today",
      "Check-in",
      "Weight",
      "Tests",
      "Kiosk",
      "Leaderboards",
      "Training View",
      "Programs",
      "Timer",
      "Schedule",
      "Accountability",
      "Athletes",
    ]);
  });
  it("has no Calendar anywhere", () => {
    const all = [...MAIN_NAV, ...MORE_NAV.flatMap((g) => g.items)];
    expect(all.some((i) => /calendar/i.test(i.label) || i.to.includes("calendar"))).toBe(false);
  });
  it("keeps every other old menu page reachable (under More)", () => {
    const more = MORE_NAV.flatMap((g) => g.items).map((i) => i.to);
    for (const p of [
      "/teams",
      "/injuries",
      "/exercises",
      "/log-review",
      "/maxes",
      "/gps",
      "/metrics",
      "/athleticism-report",
      "/organizations",
      "/org-members",
      "/permissions",
      "/import",
      "/settings",
    ]) {
      expect(more).toContain(p);
    }
  });
});

describe("the class period picker", () => {
  const kid = (id: string, class_period: string | null) =>
    ({
      id,
      class_period,
      sport: null,
      grade: null,
      position: null,
      gender: null,
      team_id: null,
    }) as unknown as Athlete;
  const roster = [kid("a", "3rd"), kid("b", "3rd Period"), kid("c", "5th"), kid("d", null)];
  it("shows everyone when no period is picked", () => {
    expect(filterAthletes(roster, emptyFilters).map((a) => a.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("shows only that period, ignoring capitals and spaces", () => {
    expect(filterAthletes(roster, emptyFilters, null, undefined, "3RD").map((a) => a.id)).toEqual([
      "a",
    ]);
    expect(filterAthletes(roster, emptyFilters, null, undefined, " 5th ").map((a) => a.id)).toEqual(
      ["c"],
    );
  });
  it("leaves out kids with no period when one is picked", () => {
    expect(
      filterAthletes(roster, emptyFilters, null, undefined, "5th").some((a) => a.id === "d"),
    ).toBe(false);
  });
});
