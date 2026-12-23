import {
  ISSUE_PRIORITY_LABELS,
  type IssueListItem,
  type IssuePriorityValue,
  type TeamMember,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { todayDateOnlyString } from "./dates.js";

/** Osoba, której KivoTasks nie zna z imienia, np. po usunięciu danych. */
export const UNKNOWN_PERSON_LABEL = "Nieznana osoba";

export const WORKFLOW_CATEGORY_LABELS: Record<WorkflowStateCategory, string> = {
  TRIAGE: "Triage",
  BACKLOG: "Backlog",
  UNSTARTED: "Do zrobienia",
  STARTED: "W toku",
  COMPLETED: "Zrobione",
  CANCELED: "Anulowane",
};

export function formatPriorityLabel(priority: number): string {
  return ISSUE_PRIORITY_LABELS[priority as IssuePriorityValue] ?? ISSUE_PRIORITY_LABELS[0];
}

export function formatMemberName(member: Pick<TeamMember, "firstName" | "lastName">): string {
  return `${member.firstName} ${member.lastName}`.trim();
}

export function isIssueOverdue(
  issue: Pick<IssueListItem, "dueDate" | "state">,
  todayYmd = todayDateOnlyString(),
): boolean {
  if (!issue.dueDate || !todayYmd) return false;
  if (issue.state.category === "COMPLETED" || issue.state.category === "CANCELED") return false;
  return issue.dueDate < todayYmd;
}
