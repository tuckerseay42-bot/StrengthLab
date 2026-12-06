import { AlertTriangle } from "lucide-react";
import { issueDetail, issueLabel, type ProgramIssue } from "@/lib/program-check";

/** The small red tag under a kid's program on the roster. */
export function ProgramIssueTag({ issue }: { issue: ProgramIssue }) {
  return (
    <span
      title={issueDetail(issue)}
      className="mt-1 flex w-fit max-w-[250px] items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-red-500"
    >
      <AlertTriangle className="h-3 w-3 shrink-0" />
      <span>{issueLabel(issue)}</span>
    </span>
  );
}
