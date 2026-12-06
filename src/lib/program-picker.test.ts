import { describe, expect, it } from "vitest";
import { mergeProgramWorkouts, sessionsAsProgramWorkouts } from "./program-picker";

const phase = (id: string, program_id: string, position: number) => ({ id, program_id, position });
const cycle = (
  id: string,
  phase_id: string,
  program_id: string,
  weeks: number,
  position: number,
) => ({
  id,
  phase_id,
  program_id,
  weeks,
  position,
});
const sess = (
  id: string,
  cycle_id: string,
  program_id: string,
  workout_id: string | null,
  week: number,
  day: number,
  position: number,
) => ({
  id,
  cycle_id,
  program_id,
  workout_id,
  week,
  day,
  position,
  created_at: "2026-12-01T00:00:00Z",
});

describe("sessionsAsProgramWorkouts", () => {
  const phases = [phase("ph1", "p", 0), phase("ph2", "p", 1)];
  const cycles = [cycle("c1", "ph1", "p", 4, 0), cycle("c2", "ph2", "p", 2, 0)];

  it("starts each cycle after the weeks of the cycles before it", () => {
    const rows = sessionsAsProgramWorkouts(phases, cycles, [
      sess("s1", "c1", "p", "w1", 1, 1, 0),
      sess("s2", "c1", "p", "w2", 3, 1, 1),
      sess("s3", "c2", "p", "w3", 1, 1, 0),
      sess("s4", "c2", "p", "w4", 2, 1, 1),
    ]);
    expect(rows.map((r) => [r.workout_id, r.week])).toEqual([
      ["w1", 1],
      ["w2", 3],
      ["w3", 5], // cycle 1 is 4 weeks long
      ["w4", 6],
    ]);
  });

  it("numbers the days in a week 1, 2, 3 in order", () => {
    const rows = sessionsAsProgramWorkouts(phases, cycles, [
      sess("a", "c1", "p", "w1", 1, 1, 0),
      sess("b", "c1", "p", "w2", 1, 2, 1),
      sess("c", "c1", "p", "w3", 1, 3, 2),
    ]);
    expect(rows.map((r) => [r.week, r.day])).toEqual([
      [1, 1],
      [1, 2],
      [1, 3],
    ]);
  });

  it("leaves out sessions with no workout attached", () => {
    const rows = sessionsAsProgramWorkouts(phases, cycles, [
      sess("a", "c1", "p", null, 1, 1, 0),
      sess("b", "c1", "p", "w2", 1, 2, 1),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workout_id: "w2", week: 1, day: 1 });
  });

  it("keeps programs apart", () => {
    const rows = sessionsAsProgramWorkouts(
      [phase("ph1", "p", 0), phase("phX", "q", 0)],
      [cycle("c1", "ph1", "p", 4, 0), cycle("cX", "phX", "q", 3, 0)],
      [sess("a", "c1", "p", "w1", 1, 1, 0), sess("b", "cX", "q", "w9", 1, 1, 0)],
    );
    expect(rows.find((r) => r.program_id === "q")).toMatchObject({ week: 1, day: 1 });
  });
});

describe("mergeProgramWorkouts", () => {
  const row = (id: string, program_id: string) => ({
    id,
    program_id,
    workout_id: "w",
    week: 1,
    day: 1,
    position: 0,
    created_at: "x",
  });
  it("uses sessions only for programs without old rows", () => {
    const out = mergeProgramWorkouts([row("old", "A")], [row("newA", "A"), row("newB", "B")]);
    expect(out.map((r) => r.id)).toEqual(["old", "newB"]);
  });
});
