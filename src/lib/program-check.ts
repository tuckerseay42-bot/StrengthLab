// The roster's program check: which kids have no program, or a program that belongs to a team
// they are not on. The coach assigns programs kid by kid on the roster, so this only reads what
// is already there; it never changes anything.
//
// Rules the coach agreed:
//  - a kid on two teams is fine when the program matches EITHER team;
//  - a program with no team set counts as "for anyone" (it is never wrong for a kid);
//  - only active, not-archived kids are checked.

export type CheckAthlete = {
  id: string;
  program_id: string | null;
  team_id: string | null;
  status?: string | null;
  archived_at?: string | null;
};
export type CheckProgram = { id: string; name: string; team_id: string | null };

export type ProgramIssue =
  | { kind: "no_program" }
  | { kind: "program_missing" }
  | {
      kind: "wrong_team";
      programName: string;
      /** Name of the team the program belongs to. */
      programTeam: string;
      /** Names of the teams the kid is on (empty = on no team). */
      kidTeams: string[];
    };

export type IssueKind = ProgramIssue["kind"];

/** All the team ids a kid is on: their main team plus any extra team rows. */
export function teamIdsOf(athlete: CheckAthlete, extra: Set<string> | undefined): Set<string> {
  const ids = new Set<string>(extra ?? []);
  if (athlete.team_id) ids.add(athlete.team_id);
  return ids;
}

export function isChecked(a: CheckAthlete): boolean {
  if (a.archived_at) return false;
  const status = (a.status ?? "active").toLowerCase();
  return status === "active";
}

/** The problem with one kid's program, or null when it looks right (or they are not checked). */
export function programIssueFor(
  athlete: CheckAthlete,
  programs: Map<string, CheckProgram>,
  teamNames: Map<string, string>,
  extraTeams: Set<string> | undefined,
): ProgramIssue | null {
  if (!isChecked(athlete)) return null;
  if (!athlete.program_id) return { kind: "no_program" };
  const program = programs.get(athlete.program_id);
  if (!program) return { kind: "program_missing" };
  if (!program.team_id) return null; // for anyone
  const kidTeams = teamIdsOf(athlete, extraTeams);
  if (kidTeams.has(program.team_id)) return null;
  return {
    kind: "wrong_team",
    programName: program.name,
    programTeam: teamNames.get(program.team_id) ?? "another team",
    kidTeams: Array.from(kidTeams).map((id) => teamNames.get(id) ?? "a team"),
  };
}

/** Issue per kid (kids with no issue are left out). */
export function programIssues(
  athletes: CheckAthlete[],
  programs: CheckProgram[],
  teamNames: Map<string, string>,
  extraTeamsByAthlete: Map<string, Set<string>>,
): Map<string, ProgramIssue> {
  const byId = new Map(programs.map((p) => [p.id, p]));
  const out = new Map<string, ProgramIssue>();
  for (const a of athletes) {
    const issue = programIssueFor(a, byId, teamNames, extraTeamsByAthlete.get(a.id));
    if (issue) out.set(a.id, issue);
  }
  return out;
}

/** Short words for the red tag. */
export function issueLabel(issue: ProgramIssue): string {
  if (issue.kind === "no_program") return "No program";
  if (issue.kind === "program_missing") return "Program not found";
  return `Wrong team: program is for ${issue.programTeam}`;
}

/** The longer explanation shown on hover. */
export function issueDetail(issue: ProgramIssue): string {
  if (issue.kind === "no_program") return "This athlete has no program assigned.";
  if (issue.kind === "program_missing") {
    return "This athlete's program was deleted or can't be found. Pick a new one.";
  }
  const on = issue.kidTeams.length ? issue.kidTeams.join(", ") : "no team";
  return `${issue.programName} belongs to ${issue.programTeam}, but this athlete is on ${on}.`;
}
