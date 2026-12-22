import "server-only";
import { flushTimeOutbox } from "./time-events";
import {
  CreateIssueInput,
  CreateIssueRelationInput,
  IssueListQuery,
  SearchIssuesQuery,
  UpdateIssueInput,
  type ApiErrorDetail,
  type IssueDetail,
  type IssueListItem,
  type IssueRelationView,
  type PaginatedResult,
  type SearchIssuesResult,
  type TeamMember,
} from "@kivotasks/contracts";
import type { Actor } from "@kivotasks/db";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import { deleteAttachmentObjectsBestEffort } from "./attachments-service";
import type { Caller } from "./auth";
import { listTeamMembersWithAccount } from "./core-directory";
import {
  assertIssueNotArchived,
  buildPrefixTsQuery,
  decodeIssueCursor,
  isUuid,
  normalizeRelationForStorage,
  parseIssueIdentifier,
  type IssueListOrder,
} from "./issue-helpers";
import {
  getIssuesStore,
  type AssigneeStoreFilter,
  type CycleStoreFilter,
  type IssueLookup,
  type ParentStoreFilter,
  type ProjectMilestoneStoreFilter,
  type ProjectStoreFilter,
} from "./issues-store";
import { requestInboxEmailDelivery } from "./inbox-email-job";
import { prismaIssueTemplatesStore } from "./issue-templates-store-prisma";
import { shouldNotifyIssueAssignment } from "./notifications";
import { resolveTemplateClock } from "./sla-clock";
import { planTemplateSubtasks, type PlannedSubtask } from "./template-subtasks-helpers";
import {
  canCommentOnIssue,
  canReadTeam,
  canReadTeamIssues,
  canWriteTeamIssues,
  hasAnyIssueWrite,
  PERMISSION_DENIED_MESSAGE,
  readableIssueScope,
  requireAuthorizedSnapshot,
  resolveReadableIssueScope,
} from "./permissions";
import { validateTriageRequestFields } from "./triage-access";

function withViewerCanComment(detail: IssueDetail, snapshot: PermissionSnapshot): IssueDetail {
  return {
    ...detail,
    viewerCanComment: canCommentOnIssue(
      snapshot,
      { teamId: detail.teamId, projectId: detail.project?.id ?? null },
      detail.viewerAccess,
    ),
  };
}

const SEARCH_MAX_RESULTS = 20;

const REQUESTER_DISALLOWED_FILTERS = [
  "assignee",
  "labelId",
  "parentId",
  "projectId",
  "projectMilestoneId",
  "cycleId",
  "triage",
] as const;

export async function assertAssigneeIsTeamMember(
  organizationId: string,
  teamId: string,
  accountId: string,
): Promise<TeamMember[]> {
  const members = await listTeamMembersWithAccount(organizationId, teamId);
  const found = members.some((member) => member.accountId === accountId);
  if (!found) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      {
        field: "assigneeAccountId",
        message: "Osoba przypisana musi być członkiem zespołu z aktywnym kontem",
      },
    ]);
  }
  return members;
}

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
}

export async function listIssues(
  caller: Caller,
  searchParams: URLSearchParams,
): Promise<PaginatedResult<IssueListItem>> {
  const { readScope } = await resolveReadableIssueScope(caller);
  const parsed = IssueListQuery.parse(queryParamsToRecord(searchParams));

  if (parsed.requester === "me") {
    const disallowed: ApiErrorDetail[] = [];
    for (const field of REQUESTER_DISALLOWED_FILTERS) {
      if (parsed[field] !== undefined) {
        disallowed.push({ field, message: "Tego filtra nie można łączyć z requester=me" });
      }
    }
    if (disallowed.length > 0) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", disallowed);
    }
  }

  const effectiveSort: IssueListOrder = parsed.triage === true ? "triage" : parsed.sort;
  const cursor = parsed.cursor ? decodeIssueCursor(parsed.cursor, effectiveSort) : undefined;

  let assignee: AssigneeStoreFilter | undefined;
  if (parsed.assignee === "me") {
    assignee = { type: "account", accountId: caller.accountId };
  } else if (parsed.assignee === "none") {
    assignee = { type: "none" };
  } else if (parsed.assignee !== undefined) {
    assignee = { type: "account", accountId: parsed.assignee };
  }

  let parentId: ParentStoreFilter | undefined;
  if (parsed.parentId === "none") {
    parentId = { type: "none" };
  } else if (parsed.parentId !== undefined) {
    parentId = { type: "issue", issueId: parsed.parentId };
  }

  let projectId: ProjectStoreFilter | undefined;
  if (parsed.projectId === "none") {
    projectId = { type: "none" };
  } else if (parsed.projectId !== undefined) {
    projectId = { type: "project", projectId: parsed.projectId };
  }

  let projectMilestoneId: ProjectMilestoneStoreFilter | undefined;
  if (parsed.projectMilestoneId === "none") {
    projectMilestoneId = { type: "none" };
  } else if (parsed.projectMilestoneId !== undefined) {
    projectMilestoneId = { type: "milestone", milestoneId: parsed.projectMilestoneId };
  }

  let cycleId: CycleStoreFilter | undefined;
  if (parsed.cycleId === "none") {
    cycleId = { type: "none" };
  } else if (parsed.cycleId !== undefined) {
    cycleId = { type: "cycle", cycleId: parsed.cycleId };
  }

  const trimmedQuery = parsed.q && parsed.q.length > 0 ? parsed.q : undefined;
  const identifier = trimmedQuery ? parseIssueIdentifier(trimmedQuery) : null;
  const tsQuery = trimmedQuery ? buildPrefixTsQuery(trimmedQuery) : null;

  return getIssuesStore().listIssues(caller, {
    readScope,
    teamId: parsed.teamId,
    stateId: parsed.stateId,
    stateCategory: parsed.stateCategory,
    assignee,
    labelId: parsed.labelId,
    priority: parsed.priority,
    parentId,
    projectId,
    projectMilestoneId,
    cycleId,
    triage: parsed.triage,
    requesterAccountId: parsed.requester === "me" ? caller.accountId : undefined,
    q: trimmedQuery,
    identifier,
    tsQuery,
    includeCompleted: parsed.includeCompleted ?? false,
    archived: parsed.archived,
    ...(parsed.sla ? { sla: parsed.sla } : {}),
    sort: effectiveSort,
    limit: parsed.limit,
    cursor,
  });
}

export interface CreateIssueActorContext {
  readonly actor: Actor;
  readonly snapshot: PermissionSnapshot;
  readonly session?: Caller["session"];
}

export interface CreateIssueWithSnapshotOptions {
  readonly slackMessageUrl?: string | null;
  readonly allowTriageFallback?: boolean;
}

export async function createIssueWithSnapshot(
  ctx: CreateIssueActorContext,
  rawInput: unknown,
  options: CreateIssueWithSnapshotOptions = {},
): Promise<IssueDetail> {
  const { actor, snapshot } = ctx;
  const allowTriageFallback = options.allowTriageFallback ?? true;
  const input = CreateIssueInput.parse(rawInput);
  const store = getIssuesStore();

  if (!canWriteTeamIssues(snapshot, input.teamId)) {
    if (!allowTriageFallback) {
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }
    const canReadTargetTeam = canReadTeam(snapshot, input.teamId);
    if (!hasAnyIssueWrite(snapshot)) {
      if (!canReadTargetTeam) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
      }
      const existingTeam = await store.findTeamById(actor, input.teamId);
      if (!existingTeam) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
      }
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }

    const targetTeam = await store.findTeamById(actor, input.teamId);
    if (!targetTeam) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
    }
    if (!targetTeam.triageEnabled) {
      if (!canReadTargetTeam) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
      }
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }

    const fieldErrors = validateTriageRequestFields(input);
    if (fieldErrors.length > 0) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", fieldErrors);
    }

    const createdTriage = await store.createTriageIssue(actor, {
      teamId: input.teamId,
      title: input.title,
      description: input.description ?? null,
      priority: input.priority ?? 0,
      readScope: readableIssueScope(snapshot),
      canReadTargetTeam,
    });
    return withViewerCanComment(createdTriage, snapshot);
  }

  const team = await store.findTeamById(actor, input.teamId);
  if (!team) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }

  let teamMembers: TeamMember[] | undefined;
  if (input.assigneeAccountId) {
    teamMembers = await assertAssigneeIsTeamMember(actor.organizationId, input.teamId, input.assigneeAccountId);
  }

  let plannedSubtasks: PlannedSubtask[] = [];
  if (input.subtasksTemplateId) {
    const templateSubtasks = await prismaIssueTemplatesStore.findIssueTemplateSubtasks(
      actor,
      input.teamId,
      input.subtasksTemplateId,
    );
    if (templateSubtasks === null) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "subtasksTemplateId", message: "Nie ma takiego szablonu w tym zespole" },
      ]);
    }
    if (templateSubtasks.length > 0) {
      const needsMembers = templateSubtasks.some((subtask) => subtask.assigneeKind === "ACCOUNT");
      if (needsMembers && teamMembers === undefined) {
        teamMembers = await listTeamMembersWithAccount(actor.organizationId, input.teamId);
      }
      const assignableAccountIds = new Set((teamMembers ?? []).map((member) => member.accountId));
      const referenceDate = input.dueDate ?? null;
      const needsClock =
        referenceDate !== null &&
        templateSubtasks.some((subtask) => subtask.dueOffsetDays !== null && subtask.dueOffsetDays !== 0);
      const clock = needsClock ? await resolveTemplateClock(actor.organizationId, referenceDate) : null;
      plannedSubtasks = planTemplateSubtasks(templateSubtasks, {
        referenceDate,
        clock,
        assignableAccountIds,
        personAccountId: null,
        personManagerAccountId: null,
      });
    }
  }

  const created = await store.createIssue(actor, {
    teamId: input.teamId,
    title: input.title,
    description: input.description ?? null,
    stateId: input.stateId,
    priority: input.priority ?? 0,
    assigneeAccountId: input.assigneeAccountId ?? null,
    creatorAccountId: actor.accountId,
    labelIds: input.labelIds ?? [],
    dueDate: input.dueDate ?? null,
    estimate: input.estimate ?? null,
    parentId: input.parentId ?? null,
    projectId: input.projectId ?? null,
    projectMilestoneId: input.projectMilestoneId ?? null,
    cycleId: input.cycleId ?? null,
    slackMessageUrl: options.slackMessageUrl ?? null,
    ...(plannedSubtasks.length > 0 ? { subtasks: plannedSubtasks } : {}),
    readScope: readableIssueScope(snapshot),
  });

  const parentNotified =
    created.assigneeAccountId !== null &&
    shouldNotifyIssueAssignment({
      previousAssigneeAccountId: null,
      nextAssigneeAccountId: created.assigneeAccountId,
      actorAccountId: actor.accountId,
    });
  const subtaskNotified = plannedSubtasks.some(
    (subtask) =>
      subtask.assigneeAccountId !== null &&
      shouldNotifyIssueAssignment({
        previousAssigneeAccountId: null,
        nextAssigneeAccountId: subtask.assigneeAccountId,
        actorAccountId: actor.accountId,
      }),
  );
  if (parentNotified || subtaskNotified) {
    // Wpis ASSIGNED w skrzynce powstał w transakcji zapisu, a wyzwalacz dodał e-mail do kolejki (K-14)
    requestInboxEmailDelivery(actor.organizationId);
  }

  return withViewerCanComment(created, snapshot);
}

export async function createIssue(caller: Caller, rawInput: unknown): Promise<IssueDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  return createIssueWithSnapshot({ actor: caller, snapshot, session: caller.session }, rawInput);
}

export async function getIssue(caller: Caller, idOrIdentifier: string): Promise<IssueDetail> {
  const { snapshot, readScope } = await resolveReadableIssueScope(caller);

  let lookup: IssueLookup;
  if (isUuid(idOrIdentifier)) {
    lookup = { type: "id", id: idOrIdentifier };
  } else {
    const parsedIdentifier = parseIssueIdentifier(idOrIdentifier);
    if (!parsedIdentifier) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
    }
    lookup = { type: "identifier", key: parsedIdentifier.key, number: parsedIdentifier.number };
  }

  const detail = await getIssuesStore().findIssueDetail(caller, lookup, readScope);
  if (!detail) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  return withViewerCanComment(detail, snapshot);
}

export async function updateIssue(caller: Caller, issueId: string, rawInput: unknown): Promise<IssueDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const existing = await store.findIssueLocationById(caller, issueId);
  if (!existing) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }

  if (!canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  // Wczesna odpowiedź bez sprawdzania danych; ostateczną kontrolę robi magazyn pod blokadą wiersza
  assertIssueNotArchived(existing);

  const input = UpdateIssueInput.parse(rawInput);
  if (input.teamId !== undefined && input.teamId !== existing.teamId) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "teamId", message: "Przenoszenie zadania do innego zespołu nie jest obsługiwane" },
    ]);
  }

  if (
    input.assigneeAccountId !== undefined &&
    input.assigneeAccountId !== null &&
    input.assigneeAccountId !== existing.assigneeAccountId
  ) {
    await assertAssigneeIsTeamMember(caller.organizationId, existing.teamId, input.assigneeAccountId);
  }

  const readScope = readableIssueScope(snapshot);
  const result = await store.updateIssue(
    caller,
    issueId,
    {
      title: input.title,
      description: input.description,
      stateId: input.stateId,
      priority: input.priority,
      assigneeAccountId: input.assigneeAccountId,
      labelIds: input.labelIds,
      dueDate: input.dueDate,
      estimate: input.estimate,
      parentId: input.parentId,
      projectId: input.projectId,
      projectMilestoneId: input.projectMilestoneId,
      cycleId: input.cycleId,
      sortOrder: input.sortOrder,
    },
    readScope,
  );
  if (!result) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }

  // Porównujemy ze stanem z wiersza zablokowanego FOR UPDATE, żeby równoległe żądania nie wysłały duplikatu e-maila
  if (
    input.assigneeAccountId !== undefined &&
    result.issue.assigneeAccountId &&
    shouldNotifyIssueAssignment({
      previousAssigneeAccountId: result.previousAssigneeAccountId,
      nextAssigneeAccountId: result.issue.assigneeAccountId,
      actorAccountId: caller.accountId,
    })
  ) {
    requestInboxEmailDelivery(caller.organizationId);
  }

  return withViewerCanComment(result.issue, snapshot);
}

export async function deleteIssue(caller: Caller, issueId: string): Promise<void> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const existing = await store.findIssueLocationById(caller, issueId);
  if (!existing) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }

  if (!canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const deleted = await store.softDeleteIssue(caller, issueId);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (deleted.deletedAttachmentKeys.length > 0) {
    await deleteAttachmentObjectsBestEffort(deleted.deletedAttachmentKeys);
  }
  if (deleted.timeTotalsChanged) {
    await flushTimeOutbox({ organizationId: caller.organizationId });
  }
}

export async function createIssueRelation(
  caller: Caller,
  issueId: string,
  rawInput: unknown,
): Promise<IssueRelationView> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const input = CreateIssueRelationInput.parse(rawInput);

  if (issueId === input.relatedIssueId) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "relatedIssueId", message: "Zadanie nie może być powiązane samo ze sobą" },
    ]);
  }

  const store = getIssuesStore();
  const [source, target] = await Promise.all([
    store.findIssueLocationById(caller, issueId),
    store.findIssueLocationById(caller, input.relatedIssueId),
  ]);

  if (!source || !canReadTeamIssues(snapshot, source.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!target || !canReadTeamIssues(snapshot, target.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono powiązanego zadania");
  }

  if (!canWriteTeamIssues(snapshot, source.teamId) || !canWriteTeamIssues(snapshot, target.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  assertIssueNotArchived(source);
  assertIssueNotArchived(target);

  const normalized = normalizeRelationForStorage(issueId, input.relatedIssueId, input.type);
  return store.createIssueRelation(caller, {
    viewerIssueId: issueId,
    ...normalized,
  });
}

export async function deleteIssueRelation(caller: Caller, issueId: string, relationId: string): Promise<void> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const relation = await store.findIssueRelation(caller, issueId, relationId);
  if (!relation) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono relacji");
  }

  if (!canReadTeamIssues(snapshot, relation.issueTeamId) || !canReadTeamIssues(snapshot, relation.relatedIssueTeamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono relacji");
  }

  if (
    !canWriteTeamIssues(snapshot, relation.issueTeamId) ||
    !canWriteTeamIssues(snapshot, relation.relatedIssueTeamId)
  ) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const deleted = await store.deleteIssueRelation(caller, relation.id);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono relacji");
  }
}

export async function searchIssues(caller: Caller, searchParams: URLSearchParams): Promise<SearchIssuesResult> {
  const { readScope } = await resolveReadableIssueScope(caller);
  const { q } = SearchIssuesQuery.parse({ q: searchParams.get("q") ?? "" });
  if (q.length === 0) {
    return { issues: [] };
  }

  const identifier = parseIssueIdentifier(q);
  const tsQuery = buildPrefixTsQuery(q);
  const issues = await getIssuesStore().searchIssues(caller, {
    readScope,
    identifier,
    tsQuery,
    limit: SEARCH_MAX_RESULTS,
  });
  return { issues };
}
