import { describe, expect, it } from "vitest";
import {
  attendanceBucket,
  attendanceToday,
  notWeighedThisWeek,
  programWeek,
  runningPrograms,
  weekText,
  weeklyPrs,
} from "./today";

const kids = ["a", "b", "c", "d", "e"].map((id) => ({ id }));

describe("attendance today", () => {
  it("buckets a record: late and excused first, then present or absent", () => {
    expect(attendanceBucket({ present: true, status: "present" })).toBe("present");
    expect(attendanceBucket({ present: true, status: "late" })).toBe("late");
    expect(attendanceBucket({ present: false, status: "late" })).toBe("late");
    expect(attendanceBucket({ present: false, status: "excused" })).toBe("excused");
    expect(attendanceBucket({ present: false, status: "absent" })).toBe("absent");
    expect(attendanceBucket({ present: false })).toBe("absent");
  });

  it("counts today's rows for the roster, and kids not marked yet", () => {
    const r = attendanceToday(
      kids,
      [
        { athlete_id: "a", session_date: "2026-12-06", present: true, status: "present" },
        { athlete_id: "b", session_date: "2026-12-06", present: true, status: "late" },
        { athlete_id: "c", session_date: "2026-12-06", present: false, status: "excused" },
        { athlete_id: "d", session_date: "2026-12-06", present: false, status: "absent" },
        { athlete_id: "a", session_date: "2026-12-05", present: false, status: "absent" }, // yesterday: ignored
        { athlete_id: "zzz", session_date: "2026-12-06", present: true }, // not on the roster: ignored
      ],
      "2026-12-06",
    );
    expect(r).toEqual({
      total: 5,
      present: 1,
      late: 1,
      excused: 1,
      absent: 1,
      unmarked: 1,
      checkedIn: 2,
    });
  });
});

describe("not weighed this week", () => {
  it("lists kids with no weigh-in from Monday through today", () => {
    const r = notWeighedThisWeek(
      kids,
      [
        { athlete_id: "a", log_date: "2026-12-01" }, // Tuesday this week
        { athlete_id: "b", log_date: "2026-11-27" }, // last week: does not count
        { athlete_id: "c", log_date: "2026-12-06" },
      ],
      "2026-11-30",
      "2026-12-06",
    );
    expect(r.map((k) => k.id)).toEqual(["b", "d", "e"]);
  });
});

describe("weeklyPrs", () => {
  const meta = (t: string) =>
    t === "vertical_jump"
      ? { label: "Vertical Jump", unit: "in", lowerIsBetter: false }
      : { label: "40-Yard Sprint", unit: "s", lowerIsBetter: true };
  const base = {
    athleteIds: new Set(["a", "b"]),
    from: "2026-11-30",
    to: "2026-12-06",
    testMeta: meta,
  };

  it("counts a result that beat everything before it, inside the week", () => {
    const r = weeklyPrs({
      ...base,
      lifts: [],
      tests: [
        { athlete_id: "a", test_type: "vertical_jump", value: 28, test_date: "2026-10-01" },
        { athlete_id: "a", test_type: "vertical_jump", value: 30, test_date: "2026-12-02" },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      athleteId: "a",
      label: "Vertical Jump",
      value: 30,
      improvement: 2,
    });
  });

  it("does not count a first-ever result, a result that did not beat the best, or one outside the week", () => {
    const r = weeklyPrs({
      ...base,
      lifts: [],
      tests: [
        { athlete_id: "a", test_type: "vertical_jump", value: 28, test_date: "2026-12-02" }, // first ever
        { athlete_id: "b", test_type: "vertical_jump", value: 30, test_date: "2026-10-01" },
        { athlete_id: "b", test_type: "vertical_jump", value: 29, test_date: "2026-12-02" }, // lower
        { athlete_id: "b", test_type: "vertical_jump", value: 33, test_date: "2026-11-01" }, // beat, but last month
      ],
    });
    expect(r).toEqual([]);
  });

  it("treats a faster time as better and uses the best attempt of a day", () => {
    const r = weeklyPrs({
      ...base,
      lifts: [],
      tests: [
        { athlete_id: "a", test_type: "sprint_40y", value: 5.2, test_date: "2026-10-01" },
        { athlete_id: "a", test_type: "sprint_40y", value: 5.4, test_date: "2026-12-03" },
        { athlete_id: "a", test_type: "sprint_40y", value: 5.1, test_date: "2026-12-03" },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0].value).toBe(5.1);
    expect(r[0].improvement).toBeCloseTo(0.1, 5);
    expect(r[0].lowerIsBetter).toBe(true);
  });

  it("finds lift PRs by exercise and rep count, only for kids on the roster", () => {
    const r = weeklyPrs({
      ...base,
      tests: [],
      lifts: [
        { athlete_id: "a", exercise: "Bench Press", load: 235, reps: 1, lift_date: "2026-10-01" },
        { athlete_id: "a", exercise: "Bench Press", load: 245, reps: 1, lift_date: "2026-12-04" },
        { athlete_id: "a", exercise: "Bench Press", load: 205, reps: 3, lift_date: "2026-12-04" }, // first 3RM: not a PR
        { athlete_id: "zzz", exercise: "Bench Press", load: 100, reps: 1, lift_date: "2026-10-01" },
        { athlete_id: "zzz", exercise: "Bench Press", load: 300, reps: 1, lift_date: "2026-12-04" },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ label: "Bench Press", value: 245, improvement: 10, unit: "lb" });
  });
});

describe("programs", () => {
  it("works out which week a kid is in", () => {
    expect(programWeek("2026-11-16", "2026-11-16", 6)).toBe(1);
    expect(programWeek("2026-11-16", "2026-11-22", 6)).toBe(1);
    expect(programWeek("2026-11-16", "2026-11-23", 6)).toBe(2);
    expect(programWeek("2026-11-16", "2026-12-06", 6)).toBe(3);
    expect(programWeek("2026-09-01", "2026-12-06", 6)).toBe(6); // never past the last week
    expect(programWeek(null, "2026-12-06", 6)).toBeNull();
    expect(programWeek("2026-12-20", "2026-12-06", 6)).toBeNull(); // not started yet
  });

  it("groups the roster by program with a week range", () => {
    const r = runningPrograms(
      [
        { program_id: "fb", program_start_date: "2026-11-16" },
        { program_id: "fb", program_start_date: "2026-11-23" },
        { program_id: "fb", program_start_date: "2026-11-23" },
        { program_id: "tr", program_start_date: "2026-12-01" },
        { program_id: null, program_start_date: null },
        { program_id: "gone", program_start_date: "2026-12-01" },
      ],
      [
        { id: "fb", name: "Football Off-Season", weeks: 8 },
        { id: "tr", name: "Track Speed", weeks: 4 },
      ],
      "2026-12-06",
    );
    expect(r.map((p) => `${p.name}:${p.kids}`)).toEqual(["Football Off-Season:3", "Track Speed:1"]);
    expect(weekText(r[0])).toBe("Weeks 2–3");
    expect(weekText(r[1])).toBe("Week 1");
  });
});
