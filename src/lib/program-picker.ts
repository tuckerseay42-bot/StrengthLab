// What the Training View program picker lists.
//
// Programs built in the Programs page (phases -> cycles -> sessions) keep their workouts in
// `program_sessions`. The older flat `program_workouts` table is empty for them, and the picker
// only read that table, so those programs never showed up. This turns sessions into the same
// shape (program, workout, week, day) the picker already understands.
import type { ProgramWorkout } from "@/lib/queries";

type PhaseLike = { id: string; program_id: string; position: number };
type CycleLike = {
  id: string;
  phase_id: string;
  program_id: string;
  weeks: number;
  position: number;
};
type SessionLike = {
  id: string;
  cycle_id: string;
  program_id: string;
  workout_id: string | null;
  week: number;
  day: number;
  position: number;
  created_at: string;
};

/**
 * Sessions as picker rows. A session's `week` counts inside its own cycle (the builder starts it
 * at 1), so each cycle starts after the weeks of the cycles before it, and the days inside a
 * program week are numbered 1, 2, 3 in order. Sessions with no workout attached are left out
 * because there is nothing to open.
 */
export function sessionsAsProgramWorkouts(
  phases: PhaseLike[],
  cycles: CycleLike[],
  sessions: SessionLike[],
): ProgramWorkout[] {
  const phasePos = new Map(phases.map((p) => [p.id, p.position]));
  const ordered = [...cycles].sort(
    (a, b) =>
      a.program_id.localeCompare(b.program_id) ||
      (phasePos.get(a.phase_id) ?? 0) - (phasePos.get(b.phase_id) ?? 0) ||
      a.position - b.position ||
      a.id.localeCompare(b.id),
  );
  // First program week of each cycle, counted per program.
  const startWeek = new Map<string, number>();
  const running = new Map<string, number>();
  for (const c of ordered) {
    const before = running.get(c.program_id) ?? 0;
    startWeek.set(c.id, before + 1);
    running.set(c.program_id, before + Math.max(1, c.weeks || 1));
  }

  const withWeek = sessions
    .filter((s) => s.workout_id)
    .map((s) => ({
      s,
      week: (startWeek.get(s.cycle_id) ?? 1) + Math.max(1, s.week || 1) - 1,
    }))
    .sort(
      (a, b) =>
        a.s.program_id.localeCompare(b.s.program_id) ||
        a.week - b.week ||
        a.s.day - b.s.day ||
        a.s.position - b.s.position ||
        a.s.id.localeCompare(b.s.id),
    );

  const dayInWeek = new Map<string, number>();
  return withWeek.map(({ s, week }) => {
    const key = `${s.program_id}|${week}`;
    const day = (dayInWeek.get(key) ?? 0) + 1;
    dayInWeek.set(key, day);
    return {
      id: s.id,
      program_id: s.program_id,
      workout_id: s.workout_id as string,
      week,
      day,
      position: s.position,
      created_at: s.created_at,
    };
  });
}

/**
 * The old flat rows plus the builder's sessions. A program that still has old rows keeps only
 * those (so nothing shows twice); every other program uses its sessions.
 */
export function mergeProgramWorkouts(
  legacy: ProgramWorkout[],
  fromSessions: ProgramWorkout[],
): ProgramWorkout[] {
  const hasLegacy = new Set(legacy.map((r) => r.program_id));
  return [...legacy, ...fromSessions.filter((r) => !hasLegacy.has(r.program_id))];
}
