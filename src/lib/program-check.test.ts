import { describe, expect, it } from "vitest";
import { issueDetail, issueLabel, programIssues, type CheckAthlete } from "./program-check";

const teamNames = new Map([
  ["fb", "Football"],
  ["tr", "Track"],
  ["sc", "Girls Soccer"],
]);
const programs = [
  { id: "p-fb", name: "Football Off-Season", team_id: "fb" },
  { id: "p-tr", name: "Track Speed", team_id: "tr" },
  { id: "p-any", name: "General Strength", team_id: null },
];
const kid = (over: Partial<CheckAthlete> & { id: string }): CheckAthlete => ({
  program_id: null,
  team_id: null,
  status: "active",
  archived_at: null,
  ...over,
});
const run = (athletes: CheckAthlete[], extra: Record<string, string[]> = {}) =>
  programIssues(
    athletes,
    programs,
    teamNames,
    new Map(Object.entries(extra).map(([k, v]) => [k, new Set(v)])),
  );

describe("programIssues", () => {
  it("flags a kid with no program", () => {
    const r = run([kid({ id: "a", team_id: "fb" })]);
    expect(r.get("a")).toEqual({ kind: "no_program" });
  });

  it("is fine when the program belongs to the kid's team", () => {
    expect(run([kid({ id: "a", team_id: "fb", program_id: "p-fb" })]).size).toBe(0);
  });

  it("flags another team's program and names both teams", () => {
    const r = run([kid({ id: "a", team_id: "sc", program_id: "p-fb" })]);
    const issue = r.get("a")!;
    expect(issue.kind).toBe("wrong_team");
    expect(issueLabel(issue)).toBe("Wrong team: program is for Football");
    expect(issueDetail(issue)).toContain("Football Off-Season belongs to Football");
    expect(issueDetail(issue)).toContain("Girls Soccer");
  });

  it("is fine for a kid on two teams when the program matches either one", () => {
    const a = kid({ id: "a", team_id: "fb", program_id: "p-tr" });
    expect(run([a], { a: ["tr"] }).size).toBe(0); // football + track, track program
    expect(run([a]).size).toBe(1); // without the second team row it is wrong
  });

  it("never flags a program that has no team (for anyone)", () => {
    expect(run([kid({ id: "a", team_id: "sc", program_id: "p-any" })]).size).toBe(0);
  });

  it("flags a kid on no team whose program belongs to a team", () => {
    const issue = run([kid({ id: "a", program_id: "p-fb" })]).get("a")!;
    expect(issue.kind).toBe("wrong_team");
    expect(issueDetail(issue)).toContain("on no team");
  });

  it("flags a program that is gone", () => {
    expect(run([kid({ id: "a", program_id: "deleted" })]).get("a")).toEqual({
      kind: "program_missing",
    });
  });

  it("skips archived and inactive kids", () => {
    const r = run([
      kid({ id: "a", archived_at: "2026-09-01T00:00:00Z" }),
      kid({ id: "b", status: "inactive" }),
      kid({ id: "c" }),
    ]);
    expect([...r.keys()]).toEqual(["c"]);
  });

  it("uses the extra team rows as well as the main team", () => {
    const a = kid({ id: "a", team_id: null, program_id: "p-tr" });
    expect(run([a], { a: ["tr"] }).size).toBe(0);
  });
});
