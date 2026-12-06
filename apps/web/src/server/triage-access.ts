import {
  TRIAGE_REQUEST_FIELDS,
  type ApiErrorDetail,
  type CreateIssueInput,
  type IssueDetail,
  type IssueEventType,
  type IssueListItem,
  type IssueViewerAccess,
} from "@kivotasks/contracts";
import type { TeamFilterScope } from "./permissions";

/**
 * Zdarzenia historii widoczne dla zgłaszającego (widok `REQUESTER`, ADR-0108).
 * Pozostałe zdarzenia (etykiety, projekt, kamień, cykl, rodzic, relacje, termin, szacunek, załączniki)
 * są pomijane w `GET /api/v1/issues/{id}/activity`.
 */
export const REQUESTER_VISIBLE_EVENT_TYPES: readonly IssueEventType[] = [
  "CREATED",
  "TITLE_CHANGED",
  "DESCRIPTION_CHANGED",
  "STATE_CHANGED",
  "PRIORITY_CHANGED",
  "ASSIGNEE_CHANGED",
  "TRIAGE_ACCEPTED",
  "TRIAGE_DECLINED",
  "DELETED",
] as const;

const ALLOWED_TRIAGE_REQUEST_FIELDS: ReadonlySet<string> = new Set(TRIAGE_REQUEST_FIELDS);

const DISALLOWED_TRIAGE_REQUEST_FIELDS = [
  "stateId",
  "assigneeAccountId",
  "labelIds",
  "dueDate",
  "estimate",
  "parentId",
  "projectId",
  "projectMilestoneId",
  "cycleId",
] as const satisfies readonly (keyof CreateIssueInput)[];

export const TRIAGE_DISALLOWED_FIELD_MESSAGE = "Zgłoszenie do innego zespołu może mieć tylko tytuł, opis i priorytet";

/**
 * Rozstrzyga poziom dostępu osoby do zadania (ADR-0108):
 * - `"TEAM"`, gdy zespół zadania jest w `readableTeamIds`,
 * - `"REQUESTER"`, gdy osoba nie widzi zespołu, ale jest jego zgłaszającym (`requesterAccountId`),
 * - `null`, gdy zadanie jest niewidoczne.
 */
export function resolveIssueViewerAccess(
  issue: { readonly teamId: string; readonly requesterAccountId: string | null },
  readableTeamIds: TeamFilterScope,
  viewerAccountId: string,
): IssueViewerAccess | null {
  if (readableTeamIds === "ALL" || readableTeamIds.includes(issue.teamId)) {
    return "TEAM";
  }
  if (issue.requesterAccountId !== null && issue.requesterAccountId.toLowerCase() === viewerAccountId.toLowerCase()) {
    return "REQUESTER";
  }
  return null;
}

/**
 * Redaguje element listy zadań dla widoku zgłaszającego (ADR-0108):
 * zeruje etykiety, projekt, kamień milowy, cykl i `parentId`.
 */
export function redactIssueListItemForViewer(item: IssueListItem, viewerAccess: IssueViewerAccess): IssueListItem {
  if (viewerAccess === "TEAM") {
    return item;
  }
  return {
    ...item,
    parentId: null,
    project: null,
    milestone: null,
    cycle: null,
    labels: [],
  };
}

/**
 * Redaguje szczegóły zadania dla widoku zgłaszającego (ADR-0108):
 * zeruje etykiety, projekt, kamień milowy, cykl, rodzica i podzadania;
 * `relations` powinny być już odfiltrowane do `readableTeamIds`.
 */
export function redactIssueDetailForViewer(detail: IssueDetail, viewerAccess: IssueViewerAccess): IssueDetail {
  if (viewerAccess === "TEAM") {
    return { ...detail, viewerAccess: "TEAM" };
  }
  return {
    ...redactIssueListItemForViewer(detail, "REQUESTER"),
    description: detail.description,
    parent: null,
    children: [],
    relations: detail.relations,
    isSubscribed: detail.isSubscribed,
    viewerAccess: "REQUESTER",
  };
}

/**
 * Zwraca listę błędów `422` dla niedozwolonych pól w zgłoszeniu triage spoza zespołu.
 * Dozwolone są wyłącznie pola z `TRIAGE_REQUEST_FIELDS` (`teamId`, `title`, `description`, `priority`).
 */
export function validateTriageRequestFields(input: CreateIssueInput): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];
  for (const field of DISALLOWED_TRIAGE_REQUEST_FIELDS) {
    if (!ALLOWED_TRIAGE_REQUEST_FIELDS.has(field) && input[field] !== undefined) {
      details.push({ field, message: TRIAGE_DISALLOWED_FIELD_MESSAGE });
    }
  }
  return details;
}
