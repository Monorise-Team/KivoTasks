import {
  ISSUE_EVENT_TYPES,
  TRIAGE_REQUEST_FIELDS,
  type ApiErrorDetail,
  type CreateIssueInput,
  type IssueDetail,
  type IssueEventType,
  type IssueListItem,
  type IssueViewerAccess,
} from "@kivotasks/contracts";
import type { IssueReadScope } from "./permissions";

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

/**
 * Zdarzenia historii ukrywane przed gościem projektu (widok `GUEST`, ADR-0109).
 */
export const GUEST_HIDDEN_EVENT_TYPES: readonly IssueEventType[] = [
  "CYCLE_CHANGED",
  "PARENT_CHANGED",
  "RELATION_ADDED",
  "RELATION_REMOVED",
  "PROJECT_CHANGED",
] as const;

const GUEST_HIDDEN_EVENT_TYPE_SET: ReadonlySet<IssueEventType> = new Set(GUEST_HIDDEN_EVENT_TYPES);

/** Zdarzenia historii widoczne dla gościa projektu (widok `GUEST`, ADR-0109). */
export const GUEST_VISIBLE_EVENT_TYPES: readonly IssueEventType[] = ISSUE_EVENT_TYPES.filter(
  (type) => !GUEST_HIDDEN_EVENT_TYPE_SET.has(type),
);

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
  "subtasksTemplateId",
] as const satisfies readonly (keyof CreateIssueInput)[];

export const TRIAGE_DISALLOWED_FIELD_MESSAGE = "Zgłoszenie do innego zespołu może mieć tylko tytuł, opis i priorytet";

/**
 * Rozstrzyga poziom dostępu osoby do zadania (`TEAM` > `GUEST` > `REQUESTER` > `null`, ADR-0108, ADR-0109):
 * - `"TEAM"`, gdy zespół zadania jest w `readScope.teams`,
 * - `"GUEST"`, gdy `issue.projectId` należy do `readScope.guestProjectIds`,
 * - `"REQUESTER"`, gdy osoba jest jego zgłaszającym (`requesterAccountId`),
 * - `null`, gdy zadanie jest niewidoczne.
 */
export function resolveIssueViewerAccess(
  issue: {
    readonly teamId: string;
    readonly projectId: string | null;
    readonly requesterAccountId: string | null;
  },
  readScope: IssueReadScope,
  viewerAccountId: string,
): IssueViewerAccess | null {
  if (readScope.teams === "ALL" || readScope.teams.includes(issue.teamId)) {
    return "TEAM";
  }
  if (issue.projectId !== null && readScope.guestProjectIds.includes(issue.projectId.toLowerCase())) {
    return "GUEST";
  }
  if (issue.requesterAccountId !== null && issue.requesterAccountId.toLowerCase() === viewerAccountId.toLowerCase()) {
    return "REQUESTER";
  }
  return null;
}

/** Zwraca `true`, gdy powiązane zadanie (rodzic, podzadanie, relacja) jest widoczne w trybie `TEAM` albo `GUEST`. */
export function canSeeLinkedIssue(
  issue: {
    readonly teamId: string;
    readonly projectId: string | null;
    readonly requesterAccountId: string | null;
  },
  readScope: IssueReadScope,
  viewerAccountId: string,
): boolean {
  const access = resolveIssueViewerAccess(issue, readScope, viewerAccountId);
  return access === "TEAM" || access === "GUEST";
}

/**
 * Redaguje element listy zadań dla poziomu dostępu osoby (`TEAM`, `GUEST`, `REQUESTER`):
 * - `TEAM`: bez zmian,
 * - `GUEST`: ukrywa cykl oraz niewidocznego rodzica (`parentId: null`),
 * - `REQUESTER`: zeruje etykiety, projekt, kamień milowy, cykl i `parentId`.
 */
export function redactIssueListItemForViewer(
  item: IssueListItem,
  viewerAccess: IssueViewerAccess,
  options?: { readonly parentVisible?: boolean },
): IssueListItem {
  if (viewerAccess === "TEAM") {
    return item;
  }
  if (viewerAccess === "GUEST") {
    return {
      ...item,
      parentId: options?.parentVisible === false ? null : item.parentId,
      cycle: null,
    };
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
 * Redaguje szczegóły zadania dla poziomu dostępu osoby (`TEAM`, `GUEST`, `REQUESTER`):
 * - `TEAM`: bez zmian,
 * - `GUEST`: ukrywa cykl i zeruje `parentId`, gdy `parent` jest niewidoczny (`parent === null`);
 *   `parent`, `children` i `relations` powinny być już odfiltrowane przez `canSeeLinkedIssue`,
 * - `REQUESTER`: zeruje etykiety, projekt, kamień milowy, cykl, rodzica i podzadania.
 */
export function redactIssueDetailForViewer(detail: IssueDetail, viewerAccess: IssueViewerAccess): IssueDetail {
  if (viewerAccess === "TEAM") {
    return { ...detail, viewerAccess: "TEAM" };
  }
  if (viewerAccess === "GUEST") {
    return {
      ...redactIssueListItemForViewer(detail, "GUEST", { parentVisible: detail.parent !== null }),
      description: detail.description,
      importSource: detail.importSource,
      importKey: detail.importKey,
      slackMessageUrl: detail.slackMessageUrl,
      pullRequests: detail.pullRequests,
      parent: detail.parent,
      children: detail.children,
      relations: detail.relations,
      isSubscribed: detail.isSubscribed,
      viewerAccess: "GUEST",
      viewerCanComment: detail.viewerCanComment,
    };
  }
  return {
    ...redactIssueListItemForViewer(detail, "REQUESTER"),
    description: detail.description,
    importSource: detail.importSource,
    importKey: detail.importKey,
    slackMessageUrl: null,
    pullRequests: [],
    parent: null,
    children: [],
    relations: detail.relations,
    isSubscribed: detail.isSubscribed,
    viewerAccess: "REQUESTER",
    viewerCanComment: detail.viewerCanComment,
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
