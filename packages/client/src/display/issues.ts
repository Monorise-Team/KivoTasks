import {
  ISSUE_PRIORITY_LABELS,
  type IssueListItem,
  type IssuePriorityValue,
  type TeamMember,
  type WorkflowState,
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

/**
 * Porządkuje wyniki wyszukiwania zadań w palecie `⌘K`:
 * 1. dokładne dopasowanie identyfikatora (bez rozróżniania wielkości liter, np. `MAG-1`),
 * 2. dopasowanie prefiksu identyfikatora (np. `MAG-1` przed `MAG-10`),
 * 3. pozostałe trafienia pełnotekstowe w kolejności zwróconej przez API.
 * Usuwa ewentualne duplikaty po `id`.
 */
export function orderPaletteSearchResults(issues: readonly IssueListItem[], rawQuery: string): IssueListItem[] {
  const seen = new Set<string>();
  const unique: IssueListItem[] = [];
  for (const issue of issues) {
    if (seen.has(issue.id)) continue;
    seen.add(issue.id);
    unique.push(issue);
  }

  const normalized = rawQuery.trim().toUpperCase();
  if (!normalized) return unique;

  const exact: IssueListItem[] = [];
  const prefix: IssueListItem[] = [];
  const rest: IssueListItem[] = [];

  for (const issue of unique) {
    const idUpper = issue.identifier.toUpperCase();
    if (idUpper === normalized) {
      exact.push(issue);
    } else if (idUpper.startsWith(normalized)) {
      prefix.push(issue);
    } else {
      rest.push(issue);
    }
  }

  return [...exact, ...prefix, ...rest];
}

/** Zwraca domyślny status dla nowego zadania (pierwszy BACKLOG, a bez niego pierwszy UNSTARTED). */
export function resolveDefaultWorkflowStateId(
  states: readonly Pick<WorkflowState, "id" | "category" | "position" | "createdAt">[],
): string | undefined {
  const ordered = [...states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const backlog = ordered.find((state) => state.category === "BACKLOG");
  if (backlog) return backlog.id;
  const unstarted = ordered.find((state) => state.category === "UNSTARTED");
  if (unstarted) return unstarted.id;
  return ordered[0]?.id;
}
