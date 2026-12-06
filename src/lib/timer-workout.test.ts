import { describe, expect, it } from "vitest";
import {
  desiredFromTimer,
  fingerprint,
  matchLibrary,
  parseWorkoutName,
  percentIn,
  placeInProgram,
  planWorkoutSync,
  stripPercent,
  type TimerWorkout,
} from "./timer-workout";

describe("parseWorkoutName", () => {
  it("reads C1.W2.D1 in capitals or small letters", () => {
    expect(parseWorkoutName("C1.W2.D1")).toEqual({ cycle: 1, week: 2, day: 1 });
    expect(parseWorkoutName("c3.w10.d4")).toEqual({ cycle: 3, week: 10, day: 4 });
  });
  it("accepts spaces, dashes, no separator and extra words", () => {
    expect(parseWorkoutName("C1 W2 D1")).toEqual({ cycle: 1, week: 2, day: 1 });
    expect(parseWorkoutName("C1-W2-D1")).toEqual({ cycle: 1, week: 2, day: 1 });
    expect(parseWorkoutName("C1W2D1")).toEqual({ cycle: 1, week: 2, day: 1 });
    expect(parseWorkoutName("C1.Wk2.Day1 Lower Body")).toEqual({ cycle: 1, week: 2, day: 1 });
    expect(parseWorkoutName("Football C2.W1.D3")).toEqual({ cycle: 2, week: 1, day: 3 });
  });
  it("returns null when the name doesn't say, or says zero", () => {
    expect(parseWorkoutName("Bye Week #2")).toBeNull();
    expect(parseWorkoutName("C1.W2")).toBeNull();
    expect(parseWorkoutName("C0.W1.D1")).toBeNull();
    expect(parseWorkoutName("")).toBeNull();
  });
  it("does not read the middle of a longer word", () => {
    expect(parseWorkoutName("ABC1.W2.D1")).toBeNull();
  });
});

describe("placeInProgram", () => {
  const it4 = (name: string, key = name) => ({ key, name });
  it("counts weeks across cycles: C1 with 4 weeks makes C2.W1 week 5", () => {
    const { placed } = placeInProgram([
      it4("C1.W1.D1"),
      it4("C1.W4.D1"),
      it4("C2.W1.D1"),
      it4("C2.W2.D2"),
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.key, [p.week, p.day]]));
    expect(by["C1.W1.D1"]).toEqual([1, 1]);
    expect(by["C1.W4.D1"]).toEqual([4, 1]);
    expect(by["C2.W1.D1"]).toEqual([5, 1]);
    expect(by["C2.W2.D2"]).toEqual([6, 2]);
  });
  it("lists names that don't say as unplaced", () => {
    const r = placeInProgram([it4("C1.W1.D1"), it4("Sample")]);
    expect(r.placed).toHaveLength(1);
    expect(r.unplaced).toEqual(["Sample"]);
  });
  it("keeps two workouts with the same day apart by position", () => {
    const { placed } = placeInProgram([it4("C1.W1.D1 A", "a"), it4("C1.W1.D1 B", "b")]);
    expect(placed.map((p) => [p.key, p.week, p.day, p.position])).toEqual([
      ["a", 1, 1, 0],
      ["b", 1, 1, 1],
    ]);
  });
  it("skips a missing cycle number without leaving a gap", () => {
    const { placed } = placeInProgram([it4("C1.W2.D1"), it4("C3.W1.D1")]);
    expect(placed.find((p) => p.key === "C3.W1.D1")!.week).toBe(3);
  });
});

describe("percents in a rep cell", () => {
  it("finds the last % and strips it from the reps", () => {
    expect(percentIn("5 @ 75%")).toBe(75);
    expect(percentIn("5@72.5 %")).toBe(72.5);
    expect(percentIn("5")).toBeNull();
    expect(percentIn("3 @ 200%")).toBeNull();
    expect(stripPercent("5 @ 75%")).toBe("5");
    expect(stripPercent("75%")).toBe("");
    expect(stripPercent("3x5")).toBe("3x5");
  });
});

describe("desiredFromTimer", () => {
  const w: TimerWorkout = {
    name: "C1.W1.D1",
    mode: "stations",
    sets: 3,
    wuStation: 1,
    wuSets: 1,
    rows: [
      { station: 1, exercise: "Jump Rope", reps: ["30"] },
      { station: 2, exercise: "Back Squat", reps: ["5 @ 70%", "5 @ 75%", "5 @ 80%"] },
      { station: 2, exercise: "Pull Up", reps: ["8", "8", "8"], note1: "strict" },
      { station: 3, exercise: "REST" },
      { station: 3, exercise: "Bench Press", reps: ["", "", ""], note1: "75%", note2: "pause" },
    ],
  };
  const d = desiredFromTimer(w);

  it("puts the warm-up first and letters the rest", () => {
    expect(d.blocks).toEqual(["Warm-up", "A", "B"]);
    expect(d.exercises.map((e) => [e.block, e.name])).toEqual([
      ["Warm-up", "Jump Rope"],
      ["A", "Back Squat"],
      ["A", "Pull Up"],
      ["B", "Bench Press"],
    ]);
  });
  it("leaves rest rows out", () => {
    expect(d.exercises.some((e) => /rest/i.test(e.name))).toBe(false);
  });
  it("keeps one set row per rep cell with its own percent", () => {
    const sq = d.exercises.find((e) => e.name === "Back Squat")!;
    expect(sq.sets).toEqual([
      { reps: "5", percent: 70 },
      { reps: "5", percent: 75 },
      { reps: "5", percent: 80 },
    ]);
  });
  it("groups exercises sharing a station as a superset", () => {
    expect(d.exercises.find((e) => e.name === "Back Squat")!.superset).toBe("A");
    expect(d.exercises.find((e) => e.name === "Bench Press")!.superset).toBeNull();
  });
  it("gives a note-only percent one set row", () => {
    const b = d.exercises.find((e) => e.name === "Bench Press")!;
    expect(b.sets).toEqual([{ reps: null, percent: 75 }]);
    expect(b.notes).toBe("75% · pause");
  });
  it("counts the same exercise twice in one block as two", () => {
    const x = desiredFromTimer({
      sets: 1,
      rows: [
        { station: 1, exercise: "Curl", reps: ["10"] },
        { station: 1, exercise: "Curl", reps: ["12"] },
      ],
    });
    expect(x.exercises.map((e) => e.key)).toEqual(["A|curl|0", "A|curl|1"]);
  });
  it("names an unnamed workout Workout", () => {
    expect(desiredFromTimer({ rows: [] }).name).toBe("Workout");
  });
});

describe("planWorkoutSync", () => {
  const desired = desiredFromTimer({
    name: "C1.W1.D1",
    sets: 3,
    rows: [
      { station: 1, exercise: "Back Squat", reps: ["5", "5", "5"] },
      { station: 2, exercise: "Bench Press", reps: ["8", "8"] },
    ],
  });

  it("first time: everything is new", () => {
    const p = planWorkoutSync(desired, [], []);
    expect(p.blocks.every((b) => b.existingId === null)).toBe(true);
    expect(p.exercises.every((e) => e.existingId === null)).toBe(true);
    expect(p.exercises[0].setPlan.inserts).toHaveLength(3);
    expect(p.deleteExerciseIds).toEqual([]);
  });

  it("again: updates the same rows so logged sets are kept", () => {
    const p = planWorkoutSync(
      desired,
      [
        { id: "bA", name: "A", position: 0 },
        { id: "bB", name: "B", position: 1 },
      ],
      [
        {
          id: "e1",
          block_name: "A",
          exercise_name: "back squat",
          position: 0,
          sets: [
            { id: "s1", position: 0 },
            { id: "s2", position: 1 },
            { id: "s3", position: 2 },
          ],
        },
        {
          id: "e2",
          block_name: "B",
          exercise_name: "Bench Press",
          position: 1,
          sets: [
            { id: "s4", position: 0 },
            { id: "s5", position: 1 },
            { id: "s6", position: 2 },
          ],
        },
      ],
    );
    expect(p.exercises.map((e) => e.existingId)).toEqual(["e1", "e2"]);
    expect(p.exercises[0].setPlan.updates.map((u) => u.id)).toEqual(["s1", "s2", "s3"]);
    // Bench went from 3 sets to 2: only the extra set goes.
    expect(p.exercises[1].setPlan.deleteIds).toEqual(["s6"]);
    expect(p.deleteExerciseIds).toEqual([]);
    expect(p.deleteBlockIds).toEqual([]);
  });

  it("deletes only what was removed or renamed", () => {
    const p = planWorkoutSync(
      desired,
      [{ id: "bA", name: "A", position: 0 }],
      [
        {
          id: "e1",
          block_name: "A",
          exercise_name: "Back Squat",
          position: 0,
          sets: [],
        },
        { id: "gone", block_name: "A", exercise_name: "Front Squat", position: 1, sets: [] },
      ],
    );
    expect(p.deleteExerciseIds).toEqual(["gone"]);
    expect(p.exercises[1].existingId).toBeNull(); // Bench is new
  });

  it("removes a block that no longer exists", () => {
    const p = planWorkoutSync(desired, [{ id: "old", name: "Z", position: 9 }], []);
    expect(p.deleteBlockIds).toEqual(["old"]);
  });
});

describe("matchLibrary", () => {
  const lib = [
    { id: "1", name: "Back Squat" },
    { id: "2", name: "Squat" },
  ];
  it("matches by exact name only, ignoring capitals", () => {
    const r = matchLibrary(["back squat", "Front Squat", "Squat"], lib);
    expect(r.ids.get("back squat")).toBe("1");
    expect(r.ids.get("squat")).toBe("2");
    expect(r.missing).toEqual(["Front Squat"]);
  });
});

describe("fingerprint", () => {
  it("changes when the workout changes", () => {
    expect(fingerprint({ a: 1 })).toBe(fingerprint({ a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});
