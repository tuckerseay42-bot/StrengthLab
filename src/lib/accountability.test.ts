import { describe, expect, it } from "vitest";
import {
  adjustmentsByAthlete,
  adjustmentsByTeam,
  attendancePoints,
  attendancePointsByAthlete,
  classPeriods,
  formatAvg,
  formatPoints,
  rankTeams,
  seasonStandings,
  teamScore,
  viewRange,
} from "./accountability";

const att = (athlete_id: string, session_date: string, present: boolean, status?: string) => ({
  athlete_id,
  session_date,
  present,
  status,
});

describe("attendancePoints", () => {
  it("is +1 present, 0 late, 0 excused, -1 for an unexcused absence", () => {
    expect(attendancePoints(att("a", "2026-11-02", true, "present"))).toBe(1);
    expect(attendancePoints(att("a", "2026-11-02", true, "late"))).toBe(0);
    expect(attendancePoints(att("a", "2026-11-02", false, "late"))).toBe(0);
    expect(attendancePoints(att("a", "2026-11-02", false, "excused"))).toBe(0);
    expect(attendancePoints(att("a", "2026-11-02", false, "absent"))).toBe(-1);
  });
  it("treats an old row with present=false and the default status 'present' as an absence", () => {
    expect(attendancePoints(att("a", "2026-11-02", false, "present"))).toBe(-1);
    expect(attendancePoints(att("a", "2026-11-02", false))).toBe(-1);
  });
  it("counts an injured mark like an excused one", () => {
    expect(attendancePoints(att("a", "2026-11-02", false, "injured"))).toBe(0);
  });
});

describe("viewRange", () => {
  it("season runs from the season start to today", () => {
    expect(viewRange("season", "2026-09-01", "2026-11-25")).toEqual({
      from: "2026-09-01",
      to: "2026-11-25",
    });
  });
  it("week starts on the Monday, today is one day", () => {
    expect(viewRange("week", "2026-09-01", "2026-11-25")).toEqual({
      from: "2026-11-23",
      to: "2026-11-25",
    });
    expect(viewRange("today", "2026-09-01", "2026-11-25")).toEqual({
      from: "2026-11-25",
      to: "2026-11-25",
    });
  });
  it("never starts before the season does", () => {
    expect(viewRange("week", "2026-11-25", "2026-11-26").from).toBe("2026-11-25");
  });
});

describe("attendancePointsByAthlete", () => {
  const rows = [
    att("a", "2026-11-02", true, "present"),
    att("a", "2026-11-03", false, "absent"),
    att("a", "2026-11-04", true, "late"),
    att("b", "2026-11-02", true, "present"),
    att("x", "2026-11-02", true, "present"),
    att("a", "2026-10-01", false, "absent"),
  ];
  it("adds up each kid inside the range, only for the kids asked about", () => {
    const m = attendancePointsByAthlete(rows, ["a", "b", "c"], {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(m.get("a")).toBe(0); // +1 -1 +0
    expect(m.get("b")).toBe(1);
    expect(m.get("c")).toBe(0);
    expect(m.has("x")).toBe(false);
  });
});

describe("adjustmentsByTeam", () => {
  it("sums by team inside the range and skips voided ones", () => {
    const m = adjustmentsByTeam(
      [
        { team_id: "t1", points: -2, created_at: "2026-11-25T19:00:00Z", voided_at: null },
        {
          team_id: "t1",
          points: 5,
          created_at: "2026-11-25T19:05:00Z",
          voided_at: "2026-11-25T19:06:00Z",
        },
        { team_id: "t2", points: 1, created_at: "2026-11-20T19:00:00Z", voided_at: null },
      ],
      { from: "2026-11-23", to: "2026-11-30" },
    );
    expect(m.get("t1")).toBe(-2);
    expect(m.has("t2")).toBe(false);
  });
  it("files a late-evening Eastern entry under the Eastern day", () => {
    // 11pm Eastern on Nov 24 is Nov 25 in UTC.
    const m = adjustmentsByTeam(
      [{ team_id: "t1", points: 3, created_at: "2026-11-25T04:30:00Z", voided_at: null }],
      { from: "2026-11-24", to: "2026-11-24" },
    );
    expect(m.get("t1")).toBe(3);
  });
});

describe("points given to one kid", () => {
  const rows = [
    {
      team_id: "t1",
      athlete_id: null,
      points: -2,
      created_at: "2026-11-25T19:00:00Z",
      voided_at: null,
    },
    {
      team_id: "t1",
      athlete_id: "k1",
      points: 3,
      created_at: "2026-11-25T19:01:00Z",
      voided_at: null,
    },
    {
      team_id: "t1",
      athlete_id: "k1",
      points: 2,
      created_at: "2026-11-25T19:02:00Z",
      voided_at: null,
    },
    {
      team_id: "t1",
      athlete_id: "k2",
      points: -1,
      created_at: "2026-11-25T19:03:00Z",
      voided_at: null,
    },
    {
      team_id: "t1",
      athlete_id: "k1",
      points: 9,
      created_at: "2026-11-25T19:04:00Z",
      voided_at: "2026-11-25T19:05:00Z",
    },
  ];
  const range = { from: "2026-11-23", to: "2026-11-30" };
  it("adds up per kid and skips undone ones", () => {
    const m = adjustmentsByAthlete(rows, range);
    expect(m.get("k1")).toBe(5);
    expect(m.get("k2")).toBe(-1);
  });
  it("keeps whole-team points out of the kid totals and kid points out of the team total", () => {
    expect(adjustmentsByTeam(rows, range).get("t1")).toBe(-2);
  });
  it("counts once in the team's average", () => {
    const awards = adjustmentsByAthlete(rows, range);
    const kidPoints = [4 + (awards.get("k1") ?? 0), 4 + (awards.get("k2") ?? 0)]; // 9 and 3
    const s = teamScore(kidPoints, adjustmentsByTeam(rows, range).get("t1") ?? 0, 2);
    expect(s.total).toBe(10); // 9 + 3 - 2
    expect(s.avg).toBe(5);
  });
});

describe("teamScore", () => {
  it("is (kids' points + coach plus/minus) / kids on the team", () => {
    const s = teamScore([16, 14, 12, 15, 13, 9], -2, 6);
    expect(s).toMatchObject({ kidPoints: 79, coachPoints: -2, total: 77, kidCount: 6 });
    expect(s.avg).toBeCloseTo(12.83, 2);
  });
  it("has no average for a team with no kids", () => {
    expect(teamScore([], 5, 0).avg).toBeNull();
  });
  it("does not let a bigger team win on total points alone", () => {
    const big = teamScore([5, 5, 5, 5, 5, 5], 0, 6); // 30 total, 5.0 avg
    const small = teamScore([8, 8, 8, 8], 0, 4); //   32 total, 8.0 avg
    expect(small.avg!).toBeGreaterThan(big.avg!);
  });
});

describe("rankTeams", () => {
  it("ranks by average and lets ties share a rank", () => {
    const r = rankTeams([
      { name: "Blue", avg: 8.6 },
      { name: "Red", avg: 12.8 },
      { name: "Gold", avg: 8.6 },
      { name: "Green", avg: 2.2 },
    ]);
    expect(r.map((t) => `${t.name}:${t.rank}`)).toEqual(["Red:1", "Blue:2", "Gold:2", "Green:4"]);
  });
  it("puts teams with no kids last with no rank", () => {
    const r = rankTeams([
      { name: "Empty", avg: null },
      { name: "Red", avg: 1 },
    ]);
    expect(r.map((t) => t.rank)).toEqual([1, null]);
  });
});

describe("formatting", () => {
  it("shows signed points and one-decimal averages", () => {
    expect(formatPoints(5)).toBe("+5");
    expect(formatPoints(-2)).toBe("−2");
    expect(formatPoints(0)).toBe("0");
    expect(formatAvg(12.83)).toBe("12.8");
    expect(formatAvg(null)).toBe("—");
    expect(formatAvg(-0.25)).toBe("-0.3");
    expect(formatAvg(0)).toBe("0.0");
  });
  it("lists class periods in natural order", () => {
    expect(
      classPeriods([
        { class_period: "10th" },
        { class_period: "2nd" },
        { class_period: "1st" },
        { class_period: null },
      ]),
    ).toEqual(["1st", "2nd", "10th"]);
  });
});

describe("seasonStandings", () => {
  const teams = [
    { id: "r", name: "Red", class_period: "3rd", color: "red", season_id: "s1" },
    { id: "b", name: "Blue", class_period: "3rd", color: "blue", season_id: "s1" },
    { id: "g", name: "Gold", class_period: "5th", color: "gold", season_id: "s1" },
    { id: "old", name: "Old", class_period: "3rd", color: null, season_id: "s0" },
  ];
  const links = [
    { team_id: "r", athlete_id: "k1", season_id: "s1" },
    { team_id: "r", athlete_id: "k2", season_id: "s1" },
    { team_id: "b", athlete_id: "k3", season_id: "s1" },
    { team_id: "g", athlete_id: "k4", season_id: "s1" },
    { team_id: "old", athlete_id: "k1", season_id: "s0" },
  ];
  const att = (id: string, present = true) => ({
    athlete_id: id,
    session_date: "2026-12-02",
    present,
    status: present ? "present" : "absent",
  });
  const range = { from: "2026-12-01", to: "2026-12-06" };

  it("ranks teams inside their own class period, for the chosen season only", () => {
    const r = seasonStandings({
      seasonId: "s1",
      teams,
      teamAthletes: links,
      attendance: [att("k1"), att("k2"), att("k3", false), att("k4")],
      adjustments: [],
      range,
    });
    const byName = Object.fromEntries(r.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["Blue", "Gold", "Red"]); // the old season's team is left out
    expect(byName.Red).toMatchObject({ avg: 1, rank: 1, kidCount: 2, classPeriod: "3rd" });
    expect(byName.Blue).toMatchObject({ avg: -1, rank: 2 });
    expect(byName.Gold).toMatchObject({ rank: 1, classPeriod: "5th" }); // alone in its period
  });

  it("adds team plus/minus and a kid's own award to the average", () => {
    const r = seasonStandings({
      seasonId: "s1",
      teams,
      teamAthletes: links,
      attendance: [att("k3")],
      adjustments: [
        {
          team_id: "b",
          athlete_id: null,
          points: 3,
          created_at: "2026-12-03T17:00:00Z",
          voided_at: null,
          season_id: "s1",
        },
        {
          team_id: "b",
          athlete_id: "k3",
          points: 2,
          created_at: "2026-12-03T17:00:00Z",
          voided_at: null,
          season_id: "s1",
        },
      ],
      range,
    });
    expect(r.find((t) => t.name === "Blue")!.avg).toBe(6); // 1 attendance + 2 award + 3 team, one kid
  });
});
