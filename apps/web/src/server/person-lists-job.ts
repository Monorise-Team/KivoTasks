import "server-only";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import {
  KIVOTASKS_PERMISSIONS,
  type InboxItemKind,
  type PersonListKind,
  type TemplateSubtaskAssigneeKind,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { Prisma, setTransactionOrganization, type PrismaClient, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import { requestInboxEmailDelivery } from "./inbox-email-job";
import { computeStateTimestamps, formatDateOnly, parseDateOnly } from "./issue-helpers";
import {
  createIssueInTx,
  ensureIssueSubscribers,
  insertInboxItems,
  insertIssueEvents,
  lockDefaultCanceledState,
  type PendingIssueEventRow,
} from "./issues-store-prisma";
import { DEFAULT_ORGANIZATION_TIME_ZONE, getOrganizationTimeZone, todayInTimeZone } from "./organization-time-zone";
import {
  buildPersonListTitle,
  computeParentDueDate,
  computePersonListBackoffMs,
  PERSON_LISTS_BATCH_LIMIT,
  PERSON_LISTS_MAX_ATTEMPTS,
  planPersonListDateMove,
  selectPersonManagerAccountId,
  type DirectoryUnitMembershipLike,
} from "./person-lists-helpers";
import { resolveSlaClock, resolveTemplateClock } from "./sla-clock";
import type { SlaClock } from "./sla-helpers";
import { resolveIssueSla } from "./sla-store-prisma";
import { planTemplateSubtasks, type TemplateSubtaskSource } from "./template-subtasks-helpers";
import { flushTimeOutbox } from "./time-events";
import { resolveTimerEnd } from "./time-helpers";
import { lockTimerOwner, stopTimerInTx } from "./time-store-prisma";

const CORE_DIRECTORY_BATCH_SIZE = 100;
const CORE_DIRECTORY_MAX_PAGES = 20;
const PERSON_LISTS_CORE_TIMEOUT_MS = 10_000;
const RETRYABLE_CORE_STATUSES = new Set([401, 408, 429, 500, 502, 503, 504]);
const NO_DEFAULT_STATE_MESSAGE = "Zespół nie ma domyślnego statusu dla nowych zadań";

export type PersonListsCoreClient = Pick<
  CoreClient,
  "listProductDirectoryEmployees" | "listProductDirectoryUnitMembers" | "getProductDirectoryOrganization"
>;

class PersonListSyncError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.code = code.slice(0, 200);
    this.retryable = retryable;
  }
}

function describePersonListError(error: unknown): { readonly code: string; readonly retryable: boolean } {
  if (error instanceof PersonListSyncError) {
    return { code: error.code, retryable: error.retryable };
  }
  if (error instanceof CoreApiError) {
    return {
      code: `core_${error.status}`.slice(0, 200),
      retryable: RETRYABLE_CORE_STATUSES.has(error.status),
    };
  }
  if (error instanceof CoreMachineTokenError) {
    return { code: "machine_token", retryable: true };
  }
  if (error instanceof ApiFailure && error.status === 409 && error.message === NO_DEFAULT_STATE_MESSAGE) {
    return { code: "no_default_state", retryable: false };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { code: "timeout", retryable: true };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return { code: `db_${error.code}`.slice(0, 200), retryable: true };
  }
  return { code: "internal_error", retryable: true };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

interface DueListRow {
  readonly id: string;
  readonly teamId: string;
  readonly kind: PersonListKind;
  readonly employeeId: string;
  readonly templateId: string | null;
  readonly creatorAccountId: string;
  readonly source: "CORE" | "HIRAHR";
  readonly occurredAt: Date;
  readonly referenceDate: Date | null;
  readonly appliedReferenceDate: Date | null;
  readonly status: "PENDING" | "CREATED";
  readonly cancelRequestedAt: Date | null;
  readonly issueId: string | null;
  readonly plannedTitle: string | null;
  readonly attempts: number;
  readonly updatedAt: Date;
}

interface LockedListRow {
  readonly id: string;
  readonly teamId: string;
  readonly kind: PersonListKind;
  readonly employeeId: string;
  readonly templateId: string | null;
  readonly creatorAccountId: string;
  readonly source: "CORE" | "HIRAHR";
  readonly occurredAt: Date;
  readonly referenceDate: string | null;
  readonly appliedReferenceDate: string | null;
  readonly status: "PENDING" | "CREATED" | "CANCELLED" | "FAILED";
  readonly cancelRequestedAt: Date | null;
  readonly issueId: string | null;
  readonly plannedTitle: string | null;
  readonly attempts: number;
  readonly updatedAt: Date;
}

interface RuleWithTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly title: string;
  readonly issueDescription: string | null;
  readonly stateId: string | null;
  readonly priority: number;
  readonly estimate: number | null;
  readonly assigneeAccountId: string | null;
  readonly projectId: string | null;
  readonly labelIds: readonly string[];
  readonly subtasks: readonly TemplateSubtaskSource[];
  readonly needsBusinessDaysSlaClock: boolean;
}

interface DirectoryEmployeeInfo {
  readonly id: string;
  readonly accountId: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly status: string;
}

interface ResolvedDirectoryContext {
  readonly assignableAccountIds: Set<string>;
  readonly assignableAccountIdsLower: Set<string>;
  readonly unitMemberships: readonly DirectoryUnitMembershipLike[];
}

async function fetchEmployeeFromCore(
  core: PersonListsCoreClient,
  organizationId: string,
  employeeId: string,
): Promise<DirectoryEmployeeInfo> {
  const page = await core.listProductDirectoryEmployees({
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, employeeId: [employeeId], limit: 1 },
    signal: AbortSignal.timeout(PERSON_LISTS_CORE_TIMEOUT_MS),
  });
  const target = employeeId.toLowerCase();
  const employee = page.items.find((item) => item.id.toLowerCase() === target);
  if (!employee) {
    throw new PersonListSyncError("employee_not_found", true);
  }
  return {
    id: employee.id,
    accountId: employee.accountId,
    firstName: employee.firstName,
    lastName: employee.lastName,
    status: employee.status,
  };
}

async function fetchDirectoryContextFromCore(
  core: PersonListsCoreClient,
  organizationId: string,
  teamId: string,
  includeAllUnitsForManager: boolean,
): Promise<ResolvedDirectoryContext> {
  const unitMemberships: DirectoryUnitMembershipLike[] = [];
  const teamKey = teamId.toLowerCase();
  const teamEmployeeIds = new Set<string>();

  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < CORE_DIRECTORY_MAX_PAGES; pageIndex += 1) {
    const page = await core.listProductDirectoryUnitMembers({
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: {
        organizationId,
        ...(includeAllUnitsForManager ? {} : { unitId: [teamId] }),
        limit: CORE_DIRECTORY_BATCH_SIZE,
        ...(cursor ? { cursor } : {}),
      },
      signal: AbortSignal.timeout(PERSON_LISTS_CORE_TIMEOUT_MS),
    });
    for (const member of page.items) {
      unitMemberships.push({
        unitId: member.unitId,
        employeeId: member.employeeId,
        accountId: member.accountId,
        role: member.role,
      });
      if (member.unitId.toLowerCase() === teamKey && member.accountId !== null) {
        teamEmployeeIds.add(member.employeeId);
      }
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  const assignableAccountIds = new Set<string>();
  const assignableAccountIdsLower = new Set<string>();

  if (teamEmployeeIds.size > 0) {
    for (const batch of chunk([...teamEmployeeIds], CORE_DIRECTORY_BATCH_SIZE)) {
      let employeeCursor: string | undefined;
      for (let pageIndex = 0; pageIndex < CORE_DIRECTORY_MAX_PAGES; pageIndex += 1) {
        const page = await core.listProductDirectoryEmployees({
          path: { productKey: KIVOTASKS_PERMISSIONS.product },
          query: {
            organizationId,
            employeeId: batch,
            limit: CORE_DIRECTORY_BATCH_SIZE,
            ...(employeeCursor ? { cursor: employeeCursor } : {}),
          },
          signal: AbortSignal.timeout(PERSON_LISTS_CORE_TIMEOUT_MS),
        });
        for (const employee of page.items) {
          if (employee.accountId !== null && employee.status === "ACTIVE") {
            assignableAccountIds.add(employee.accountId);
            assignableAccountIdsLower.add(employee.accountId.toLowerCase());
          }
        }
        if (!page.nextCursor) break;
        employeeCursor = page.nextCursor;
      }
    }
  }

  return { assignableAccountIds, assignableAccountIdsLower, unitMemberships };
}

async function lockPersonList(tx: Tx, organizationId: string, listId: string): Promise<LockedListRow | null> {
  const rows = await tx.$queryRaw<LockedListRow[]>`
    SELECT "id"::text AS "id",
           "team_id"::text AS "teamId",
           "kind"::text AS "kind",
           "employee_id"::text AS "employeeId",
           "template_id"::text AS "templateId",
           "creator_account_id"::text AS "creatorAccountId",
           "source"::text AS "source",
           "occurred_at" AS "occurredAt",
           to_char("reference_date", 'YYYY-MM-DD') AS "referenceDate",
           to_char("applied_reference_date", 'YYYY-MM-DD') AS "appliedReferenceDate",
           "status"::text AS "status",
           "cancel_requested_at" AS "cancelRequestedAt",
           "issue_id"::text AS "issueId",
           "planned_title" AS "plannedTitle",
           "attempts",
           "updated_at" AS "updatedAt"
    FROM "public"."person_lists"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "id" = ${listId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function loadRuleWithTemplate(
  tx: Tx,
  teamId: string,
  kind: PersonListKind,
): Promise<{ readonly archived: true } | { readonly archived: false; readonly rule: RuleWithTemplate } | null> {
  const team = await tx.team.findUnique({
    where: { id: teamId },
    select: { archivedAt: true },
  });
  if (!team || team.archivedAt !== null) {
    return { archived: true };
  }

  const rule = await tx.personListRule.findUnique({
    where: { teamId_kind: { teamId, kind } },
    select: {
      templateId: true,
      template: {
        select: {
          name: true,
          title: true,
          issueDescription: true,
          stateId: true,
          priority: true,
          estimate: true,
          assigneeAccountId: true,
          projectId: true,
          labels: { select: { labelId: true } },
          subtasks: {
            orderBy: { position: "asc" },
            select: {
              title: true,
              description: true,
              assigneeKind: true,
              assigneeAccountId: true,
              dueOffsetDays: true,
            },
          },
        },
      },
    },
  });
  if (!rule) return null;

  let needsBusinessDaysSlaClock = false;
  if (rule.template.priority >= 1 && rule.template.priority <= 4) {
    const slaRule = await tx.teamSlaRule.findUnique({
      where: { teamId_priority: { teamId, priority: rule.template.priority } },
      select: { unit: true },
    });
    needsBusinessDaysSlaClock = slaRule?.unit === "BUSINESS_DAYS";
  }

  return {
    archived: false,
    rule: {
      templateId: rule.templateId,
      name: rule.template.name,
      title: rule.template.title,
      issueDescription: rule.template.issueDescription,
      stateId: rule.template.stateId,
      priority: rule.template.priority,
      estimate: rule.template.estimate,
      assigneeAccountId: rule.template.assigneeAccountId,
      projectId: rule.template.projectId,
      labelIds: rule.template.labels.map((label) => label.labelId),
      subtasks: rule.template.subtasks,
      needsBusinessDaysSlaClock,
    },
  };
}

async function cancelPendingListIfUnchanged(
  db: PrismaClient,
  organizationId: string,
  snapshot: DueListRow,
  now: Date,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const locked = await lockPersonList(tx, organizationId, snapshot.id);
    if (!locked || locked.status !== "PENDING" || locked.updatedAt.getTime() !== snapshot.updatedAt.getTime()) {
      return false;
    }
    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "status" = 'CANCELLED'::"public"."PersonListStatus",
          "sync_at" = NULL,
          "attempts" = 0,
          "last_error" = NULL,
          "updated_at" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ${snapshot.id}::uuid
    `;
    return true;
  });
}

async function processPendingList(params: {
  readonly db: PrismaClient;
  readonly core: PersonListsCoreClient;
  readonly organizationId: string;
  readonly list: DueListRow;
  readonly now: Date;
}): Promise<"created" | "cancelled" | "skipped"> {
  const { db, core, organizationId, list, now } = params;

  if (list.cancelRequestedAt !== null) {
    const cancelled = await cancelPendingListIfUnchanged(db, organizationId, list, now);
    return cancelled ? "cancelled" : "skipped";
  }

  const ruleResult = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    return loadRuleWithTemplate(tx, list.teamId, list.kind);
  });

  if (ruleResult === null || ruleResult.archived) {
    const cancelled = await cancelPendingListIfUnchanged(db, organizationId, list, now);
    return cancelled ? "cancelled" : "skipped";
  }

  const { rule } = ruleResult;

  // Wszystkie zapytania HTTP do Core wykonujemy poza transakcją bazy.
  const employee = await fetchEmployeeFromCore(core, organizationId, list.employeeId);
  if (employee.status === "ANONYMIZED") {
    const cancelled = await cancelPendingListIfUnchanged(db, organizationId, list, now);
    return cancelled ? "cancelled" : "skipped";
  }

  const existingReferenceDate = formatDateOnly(list.referenceDate);
  const referenceDate =
    existingReferenceDate ??
    todayInTimeZone(
      list.occurredAt,
      await getOrganizationTimeZone({ organizationId, mode: "strict", core, nowMs: now.getTime() }),
    );

  const needsManager = rule.subtasks.some((subtask) => subtask.assigneeKind === "PERSON_MANAGER");
  const needsMembers =
    rule.assigneeAccountId !== null ||
    rule.subtasks.some(
      (subtask) =>
        subtask.assigneeKind === "ACCOUNT" ||
        subtask.assigneeKind === "PERSON" ||
        subtask.assigneeKind === "PERSON_MANAGER",
    );

  const directory: ResolvedDirectoryContext = needsMembers
    ? await fetchDirectoryContextFromCore(core, organizationId, list.teamId, needsManager && list.kind !== "TEAM_JOIN")
    : { assignableAccountIds: new Set(), assignableAccountIdsLower: new Set(), unitMemberships: [] };

  const personAccountId =
    employee.status === "ACTIVE" &&
    employee.accountId !== null &&
    directory.assignableAccountIdsLower.has(employee.accountId.toLowerCase())
      ? employee.accountId
      : null;

  const personManagerAccountId = needsManager
    ? selectPersonManagerAccountId({
        kind: list.kind,
        teamId: list.teamId,
        personEmployeeId: employee.id,
        personAccountId,
        assignableAccountIds: directory.assignableAccountIds,
        unitMemberships: directory.unitMemberships,
      })
    : null;

  const needsTemplateClock = rule.subtasks.some(
    (subtask) => subtask.dueOffsetDays !== null && subtask.dueOffsetDays !== 0,
  );
  const templateClock: SlaClock | null = needsTemplateClock
    ? await resolveTemplateClock(organizationId, referenceDate)
    : null;

  const slaClock: SlaClock | undefined = rule.needsBusinessDaysSlaClock
    ? await resolveSlaClock(organizationId, now)
    : undefined;

  const plannedSubtasks = planTemplateSubtasks(rule.subtasks, {
    referenceDate,
    clock: templateClock,
    assignableAccountIds: directory.assignableAccountIds,
    personAccountId,
    personManagerAccountId,
  });

  const parentDueDate = computeParentDueDate(
    plannedSubtasks.map((subtask) => subtask.dueDate),
    referenceDate,
  );
  const baseTitle = rule.title.trim() || rule.name.trim();
  const parentTitle = buildPersonListTitle({
    baseTitle,
    firstName: employee.firstName,
    lastName: employee.lastName,
    kind: list.kind,
    referenceDate,
  });
  const parentAssigneeAccountId =
    rule.assigneeAccountId !== null && directory.assignableAccountIdsLower.has(rule.assigneeAccountId.toLowerCase())
      ? rule.assigneeAccountId
      : null;

  const outcome = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const locked = await lockPersonList(tx, organizationId, list.id);
    if (
      !locked ||
      locked.status !== "PENDING" ||
      locked.updatedAt.getTime() !== list.updatedAt.getTime() ||
      locked.cancelRequestedAt !== null
    ) {
      return { kind: "skipped" as const, notifyInbox: false };
    }

    // Zwykłe SELECT bez FOR SHARE na teams/issue_templates, żeby nie zakleszczać się z UPDATE teams
    // w `createIssueInTx` ani z usuwaniem szablonu.
    const teamRow = await tx.team.findUnique({
      where: { id: locked.teamId },
      select: { archivedAt: true },
    });
    const currentRule = await tx.personListRule.findUnique({
      where: { teamId_kind: { teamId: locked.teamId, kind: locked.kind } },
      select: { templateId: true },
    });
    if (!teamRow || teamRow.archivedAt !== null || !currentRule) {
      await tx.$executeRaw`
        UPDATE "public"."person_lists"
        SET "status" = 'CANCELLED'::"public"."PersonListStatus",
            "sync_at" = NULL,
            "attempts" = 0,
            "last_error" = NULL,
            "updated_at" = ${now}
        WHERE "organization_id" = ${organizationId}::uuid
          AND "id" = ${locked.id}::uuid
      `;
      return { kind: "cancelled" as const, notifyInbox: false };
    }
    if (currentRule.templateId !== rule.templateId) {
      // Reguła zmieniła szablon w trakcie odczytu z Core; następny przebieg użyje nowego szablonu.
      return { kind: "skipped" as const, notifyInbox: false };
    }

    const created = await createIssueInTx(tx, {
      organizationId,
      teamId: locked.teamId,
      title: parentTitle,
      description: rule.issueDescription,
      stateId: rule.stateId ?? undefined,
      priority: rule.priority,
      assigneeAccountId: parentAssigneeAccountId,
      creatorAccountId: locked.creatorAccountId,
      actorAccountId: null,
      subscribeCreator: false,
      createdEventExtra: {
        personList: {
          kind: locked.kind,
          source: locked.source,
        },
      },
      labelIds: [...rule.labelIds],
      dueDate: parentDueDate,
      estimate: rule.estimate,
      parentId: null,
      projectId: rule.projectId,
      projectMilestoneId: null,
      cycleId: null,
      slackMessageUrl: null,
      subtasks: plannedSubtasks,
      now,
      ...(slaClock ? { slaClock } : {}),
      skipUnavailableTemplateRefs: true,
    });

    const parentItem = {
      organizationId,
      listId: locked.id,
      issueId: created.id,
      isParent: true,
      assigneeKind: (rule.assigneeAccountId !== null ? "ACCOUNT" : "NONE") as TemplateSubtaskAssigneeKind,
      dueOffsetDays: null as number | null,
      plannedDueDate: parseDateOnly(parentDueDate),
      plannedAssigneeAccountId: parentAssigneeAccountId,
    };

    const subtaskItems = created.subtasks.map((inserted, index) => {
      const source = rule.subtasks[index]!;
      const planned = plannedSubtasks[index]!;
      return {
        organizationId,
        listId: locked.id,
        issueId: inserted.id,
        isParent: false,
        assigneeKind: source.assigneeKind,
        dueOffsetDays: source.dueOffsetDays,
        plannedDueDate: planned.dueDate ? parseDateOnly(planned.dueDate) : null,
        plannedAssigneeAccountId: inserted.assigneeAccountId,
      };
    });

    await tx.personListItem.createMany({ data: [parentItem, ...subtaskItems] });

    const referenceDateValue = parseDateOnly(referenceDate);
    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "template_id" = ${currentRule.templateId}::uuid,
          "issue_id" = ${created.id}::uuid,
          "planned_title" = ${parentTitle},
          "reference_date" = ${referenceDateValue}::date,
          "applied_reference_date" = ${referenceDateValue}::date,
          "status" = 'CREATED'::"public"."PersonListStatus",
          "sync_at" = NULL,
          "attempts" = 0,
          "last_error" = NULL,
          "updated_at" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ${locked.id}::uuid
    `;

    const notifyInbox =
      parentAssigneeAccountId !== null || created.subtasks.some((subtask) => subtask.assigneeAccountId !== null);
    return { kind: "created" as const, notifyInbox };
  });

  if (outcome.notifyInbox) {
    requestInboxEmailDelivery(organizationId);
  }
  return outcome.kind;
}

interface CancelIssueRow {
  readonly id: string;
  readonly teamId: string;
  readonly stateId: string;
  readonly stateName: string;
  readonly priority: number;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly canceledAt: Date | null;
  readonly slaStartedAt: Date | null;
  readonly slaDueAt: Date | null;
  readonly slaWarnedAt: Date | null;
  readonly slaBreachedAt: Date | null;
}

async function processCreatedListCancellation(params: {
  readonly db: PrismaClient;
  readonly core: PersonListsCoreClient;
  readonly organizationId: string;
  readonly list: DueListRow;
  readonly now: Date;
}): Promise<"cancelled" | "failed" | "skipped"> {
  const { db, core, organizationId, list, now } = params;

  const hasTimers = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const rows = await tx.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM "public"."issue_timers" it
        WHERE it."organization_id" = ${organizationId}::uuid
          AND it."issue_id" IN (
            SELECT pli."issue_id"
            FROM "public"."person_list_items" pli
            WHERE pli."organization_id" = ${organizationId}::uuid
              AND pli."list_id" = ${list.id}::uuid
            UNION
            SELECT ${list.issueId}::uuid WHERE ${list.issueId}::uuid IS NOT NULL
          )
      ) AS "exists"
    `;
    return rows[0]?.exists === true;
  });

  const timeZone = hasTimers
    ? await getOrganizationTimeZone({ organizationId, mode: "lenient", core, nowMs: now.getTime() })
    : DEFAULT_ORGANIZATION_TIME_ZONE;

  const result = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const locked = await lockPersonList(tx, organizationId, list.id);
    if (
      !locked ||
      locked.status !== "CREATED" ||
      locked.cancelRequestedAt === null ||
      locked.updatedAt.getTime() !== list.updatedAt.getTime()
    ) {
      return { kind: "skipped" as const, stoppedTimer: false };
    }

    const itemRows = await tx.personListItem.findMany({
      where: { listId: locked.id },
      select: { issueId: true },
    });
    const allIssueIds = [
      ...new Set([...itemRows.map((row) => row.issueId), ...(locked.issueId ? [locked.issueId] : [])]),
    ];

    // Kolejność blokad: person_lists → kivotasks.timer → workflow_states → issues → kivotasks.time_day.
    const lockedTimerOwners = new Set<string>();
    if (allIssueIds.length > 0) {
      const preTimers = await tx.issueTimer.findMany({
        where: { organizationId, issueId: { in: allIssueIds } },
        select: { accountId: true },
      });
      const sortedOwners = [...new Set(preTimers.map((timer) => timer.accountId.toLowerCase()))].sort();
      for (const accountId of sortedOwners) {
        await lockTimerOwner(tx, organizationId, accountId);
        lockedTimerOwners.add(accountId);
      }
    }

    const canceledState = await lockDefaultCanceledState(tx, locked.teamId);

    const openIssues =
      allIssueIds.length === 0
        ? []
        : await tx.$queryRaw<CancelIssueRow[]>`
            SELECT i."id"::text AS "id",
                   i."team_id"::text AS "teamId",
                   s."id"::text AS "stateId",
                   s."name" AS "stateName",
                   i."priority",
                   i."started_at" AS "startedAt",
                   i."completed_at" AS "completedAt",
                   i."canceled_at" AS "canceledAt",
                   i."sla_started_at" AS "slaStartedAt",
                   i."sla_due_at" AS "slaDueAt",
                   i."sla_warned_at" AS "slaWarnedAt",
                   i."sla_breached_at" AS "slaBreachedAt"
            FROM "public"."issues" i
            JOIN "public"."workflow_states" s ON s."id" = i."state_id"
            JOIN "public"."teams" t ON t."id" = i."team_id"
            WHERE i."organization_id" = ${organizationId}::uuid
              AND i."id" = ANY(${allIssueIds}::uuid[])
              AND i."deleted_at" IS NULL
              AND i."archived_at" IS NULL
              AND t."archived_at" IS NULL
              AND s."category" NOT IN (
                'COMPLETED'::"public"."WorkflowStateCategory",
                'CANCELED'::"public"."WorkflowStateCategory"
              )
            ORDER BY i."id" ASC
            FOR UPDATE OF i
          `;

    if (!canceledState && openIssues.length > 0) {
      await tx.$executeRaw`
        UPDATE "public"."person_lists"
        SET "status" = 'FAILED'::"public"."PersonListStatus",
            "sync_at" = NULL,
            "attempts" = ${locked.attempts + 1},
            "last_error" = 'no_canceled_state',
            "updated_at" = ${now}
        WHERE "organization_id" = ${organizationId}::uuid
          AND "id" = ${locked.id}::uuid
      `;
      return { kind: "failed" as const, stoppedTimer: false };
    }

    const openIssueIds = openIssues.map((issue) => issue.id);
    let stoppedTimer = false;

    if (openIssues.length > 0 && canceledState) {
      const runningTimers = await tx.issueTimer.findMany({
        where: { organizationId, issueId: { in: openIssueIds } },
        orderBy: [{ accountId: "asc" }],
      });
      for (const timer of runningTimers) {
        if (!lockedTimerOwners.has(timer.accountId.toLowerCase())) {
          // Nowy licznik uruchomił się między odczytem a blokadą; wycofujemy transakcję bez odwracania kolejności blokad.
          throw new PersonListSyncError("timer_lock_race", true);
        }
      }

      const events: PendingIssueEventRow[] = [];
      for (const issue of openIssues) {
        const timestamps = computeStateTimestamps(
          "CANCELED",
          {
            startedAt: issue.startedAt,
            completedAt: issue.completedAt,
            canceledAt: issue.canceledAt,
          },
          now,
        );
        const nextSla = await resolveIssueSla(tx, {
          organizationId,
          teamId: issue.teamId,
          current: {
            slaStartedAt: issue.slaStartedAt,
            slaDueAt: issue.slaDueAt,
            slaWarnedAt: issue.slaWarnedAt,
            slaBreachedAt: issue.slaBreachedAt,
          },
          category: "CANCELED",
          closedAt: timestamps.canceledAt,
          startNow: false,
          priorityChanged: false,
          priority: issue.priority,
          now,
        });

        await tx.issue.update({
          where: { id: issue.id },
          data: {
            stateId: canceledState.id,
            startedAt: timestamps.startedAt,
            completedAt: timestamps.completedAt,
            canceledAt: timestamps.canceledAt,
            ...(nextSla ?? {}),
            updatedAt: now,
          },
        });

        events.push({
          organizationId,
          teamId: issue.teamId,
          issueId: issue.id,
          actorAccountId: null,
          type: "STATE_CHANGED",
          before: { stateId: issue.stateId, stateName: issue.stateName },
          after: { stateId: canceledState.id, stateName: canceledState.name, reason: "PERSON_LIST_CANCELLED" },
          createdAt: now,
        });
      }

      for (const timer of runningTimers) {
        await stopTimerInTx(tx, {
          organizationId,
          timer,
          endedAt: resolveTimerEnd(timer.startedAt, now),
          timeZone,
          now,
        });
        stoppedTimer = true;
      }

      await insertIssueEvents(tx, events);
    }

    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "status" = 'CANCELLED'::"public"."PersonListStatus",
          "sync_at" = NULL,
          "attempts" = 0,
          "last_error" = NULL,
          "updated_at" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ${locked.id}::uuid
    `;

    return { kind: "cancelled" as const, stoppedTimer };
  });

  if (result.kind === "failed") {
    console.error(
      `[kivotasks.person-lists] Błąd synchronizacji listy ${list.id} (firma ${organizationId}, zespół ${list.teamId}): no_canceled_state`,
    );
  }
  if (result.stoppedTimer) {
    await flushTimeOutbox({ organizationId, db });
  }
  return result.kind;
}

interface ItemWithIssueRow {
  readonly issueId: string;
  readonly teamId: string;
  readonly isParent: boolean;
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly dueOffsetDays: number | null;
  readonly plannedDueDate: string | null;
  readonly plannedAssigneeAccountId: string | null;
  readonly title: string;
  readonly currentDueDate: string | null;
  readonly currentAssigneeAccountId: string | null;
  readonly deletedAt: Date | null;
  readonly archivedAt: Date | null;
  readonly teamArchivedAt: Date | null;
  readonly stateCategory: WorkflowStateCategory;
}

function isIssueOpen(item: ItemWithIssueRow): boolean {
  return (
    item.deletedAt === null &&
    item.archivedAt === null &&
    item.teamArchivedAt === null &&
    item.stateCategory !== "COMPLETED" &&
    item.stateCategory !== "CANCELED"
  );
}

async function processCreatedListSync(params: {
  readonly db: PrismaClient;
  readonly core: PersonListsCoreClient;
  readonly organizationId: string;
  readonly list: DueListRow;
  readonly now: Date;
}): Promise<"updated" | "skipped"> {
  const { db, core, organizationId, list, now } = params;

  const preItems = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    return tx.$queryRaw<ItemWithIssueRow[]>`
      SELECT pli."issue_id"::text AS "issueId",
             i."team_id"::text AS "teamId",
             pli."is_parent" AS "isParent",
             pli."assignee_kind"::text AS "assigneeKind",
             pli."due_offset_days" AS "dueOffsetDays",
             to_char(pli."planned_due_date", 'YYYY-MM-DD') AS "plannedDueDate",
             pli."planned_assignee_account_id"::text AS "plannedAssigneeAccountId",
             i."title",
             to_char(i."due_date", 'YYYY-MM-DD') AS "currentDueDate",
             i."assignee_account_id"::text AS "currentAssigneeAccountId",
             i."deleted_at" AS "deletedAt",
             i."archived_at" AS "archivedAt",
             t."archived_at" AS "teamArchivedAt",
             s."category"::text AS "stateCategory"
      FROM "public"."person_list_items" pli
      JOIN "public"."issues" i
        ON i."organization_id" = pli."organization_id" AND i."id" = pli."issue_id"
      JOIN "public"."workflow_states" s
        ON s."organization_id" = i."organization_id" AND s."id" = i."state_id"
      JOIN "public"."teams" t
        ON t."organization_id" = i."organization_id" AND t."id" = i."team_id"
      WHERE pli."organization_id" = ${organizationId}::uuid
        AND pli."list_id" = ${list.id}::uuid
      ORDER BY pli."issue_id" ASC
    `;
  });

  const newReferenceDate = formatDateOnly(list.referenceDate);
  const appliedReferenceDate = formatDateOnly(list.appliedReferenceDate);
  const needsDateMove = newReferenceDate !== null && newReferenceDate !== appliedReferenceDate;
  const lateAssignCandidates = preItems.filter(
    (item) =>
      !item.isParent &&
      isIssueOpen(item) &&
      (item.assigneeKind === "PERSON" || item.assigneeKind === "PERSON_MANAGER") &&
      item.plannedAssigneeAccountId === null &&
      item.currentAssigneeAccountId === null,
  );
  const needsLateAssign = lateAssignCandidates.length > 0;

  const needsTemplateClock =
    needsDateMove &&
    preItems.some(
      (item) => !item.isParent && item.deletedAt === null && item.dueOffsetDays !== null && item.dueOffsetDays !== 0,
    );
  const templateClock: SlaClock | null = needsTemplateClock
    ? await resolveTemplateClock(organizationId, newReferenceDate!)
    : null;

  let resolvedPersonAccountId: string | null = null;
  let resolvedManagerAccountId: string | null = null;
  if (needsLateAssign) {
    const employee = await fetchEmployeeFromCore(core, organizationId, list.employeeId);
    if (employee.status === "ACTIVE") {
      const needsManager = lateAssignCandidates.some((item) => item.assigneeKind === "PERSON_MANAGER");
      const directory = await fetchDirectoryContextFromCore(
        core,
        organizationId,
        list.teamId,
        needsManager && list.kind !== "TEAM_JOIN",
      );
      resolvedPersonAccountId =
        employee.accountId !== null && directory.assignableAccountIdsLower.has(employee.accountId.toLowerCase())
          ? employee.accountId
          : null;
      if (needsManager) {
        resolvedManagerAccountId = selectPersonManagerAccountId({
          kind: list.kind,
          teamId: list.teamId,
          personEmployeeId: employee.id,
          personAccountId: resolvedPersonAccountId,
          assignableAccountIds: directory.assignableAccountIds,
          unitMemberships: directory.unitMemberships,
        });
      }
    }
  }

  const outcome = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const locked = await lockPersonList(tx, organizationId, list.id);
    if (
      !locked ||
      locked.status !== "CREATED" ||
      locked.cancelRequestedAt !== null ||
      locked.updatedAt.getTime() !== list.updatedAt.getTime()
    ) {
      return { kind: "skipped" as const, notifyInbox: false };
    }

    const items = await tx.$queryRaw<ItemWithIssueRow[]>`
      SELECT pli."issue_id"::text AS "issueId",
             i."team_id"::text AS "teamId",
             pli."is_parent" AS "isParent",
             pli."assignee_kind"::text AS "assigneeKind",
             pli."due_offset_days" AS "dueOffsetDays",
             to_char(pli."planned_due_date", 'YYYY-MM-DD') AS "plannedDueDate",
             pli."planned_assignee_account_id"::text AS "plannedAssigneeAccountId",
             i."title",
             to_char(i."due_date", 'YYYY-MM-DD') AS "currentDueDate",
             i."assignee_account_id"::text AS "currentAssigneeAccountId",
             i."deleted_at" AS "deletedAt",
             i."archived_at" AS "archivedAt",
             t."archived_at" AS "teamArchivedAt",
             s."category"::text AS "stateCategory"
      FROM "public"."person_list_items" pli
      JOIN "public"."issues" i
        ON i."organization_id" = pli."organization_id" AND i."id" = pli."issue_id"
      JOIN "public"."workflow_states" s
        ON s."organization_id" = i."organization_id" AND s."id" = i."state_id"
      JOIN "public"."teams" t
        ON t."organization_id" = i."organization_id" AND t."id" = i."team_id"
      WHERE pli."organization_id" = ${organizationId}::uuid
        AND pli."list_id" = ${locked.id}::uuid
      ORDER BY i."id" ASC
      FOR UPDATE OF i
    `;

    const events: PendingIssueEventRow[] = [];
    const inboxItems: {
      organizationId: string;
      recipientAccountId: string;
      kind: InboxItemKind;
      issueId: string;
      actorAccountId: string | null;
      commentId: string | null;
      createdAt: Date;
    }[] = [];

    let nextPlannedTitle = locked.plannedTitle;
    let nextAppliedReferenceDate = locked.appliedReferenceDate;

    if (needsDateMove && locked.referenceDate !== null && locked.referenceDate === newReferenceDate) {
      const parentItem = items.find((item) => item.isParent) ?? null;
      const movePlan = planPersonListDateMove({
        nextReferenceDate: locked.referenceDate,
        clock: templateClock,
        plannedTitle: locked.plannedTitle,
        parentTitle: parentItem?.title ?? null,
        parentOpen: parentItem ? isIssueOpen(parentItem) : false,
        items: items.map((item) => ({
          issueId: item.issueId,
          isParent: item.isParent,
          isOpen: isIssueOpen(item),
          isDeleted: item.deletedAt !== null,
          assigneeKind: item.assigneeKind,
          dueOffsetDays: item.dueOffsetDays,
          plannedDueDate: item.plannedDueDate,
          currentDueDate: item.currentDueDate,
        })),
      });

      nextPlannedTitle = movePlan.nextPlannedTitle;
      nextAppliedReferenceDate = locked.referenceDate;

      if (parentItem && movePlan.titleUpdate) {
        await tx.$executeRaw`
          UPDATE "public"."issues"
          SET "title" = ${movePlan.titleUpdate.nextTitle},
              "updated_at" = ${now}
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${parentItem.issueId}::uuid
        `;
        events.push({
          organizationId,
          teamId: parentItem.teamId,
          issueId: parentItem.issueId,
          actorAccountId: null,
          type: "TITLE_CHANGED",
          before: { title: movePlan.titleUpdate.previousTitle },
          after: { title: movePlan.titleUpdate.nextTitle, reason: "PERSON_LIST_DATE" },
          createdAt: now,
        });
      }

      const teamIdByIssueId = new Map(items.map((item) => [item.issueId, item.teamId]));
      for (const dueUpdate of movePlan.dueDateUpdates) {
        await tx.$executeRaw`
          UPDATE "public"."issues"
          SET "due_date" = ${dueUpdate.nextDueDate}::date,
              "updated_at" = ${now}
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${dueUpdate.issueId}::uuid
        `;
        await tx.$executeRaw`
          UPDATE "public"."person_list_items"
          SET "planned_due_date" = ${dueUpdate.nextDueDate}::date
          WHERE "organization_id" = ${organizationId}::uuid
            AND "list_id" = ${locked.id}::uuid
            AND "issue_id" = ${dueUpdate.issueId}::uuid
        `;
        events.push({
          organizationId,
          teamId: teamIdByIssueId.get(dueUpdate.issueId) ?? locked.teamId,
          issueId: dueUpdate.issueId,
          actorAccountId: null,
          type: "DUE_DATE_CHANGED",
          before: { dueDate: dueUpdate.previousDueDate },
          after: { dueDate: dueUpdate.nextDueDate, reason: "PERSON_LIST_DATE" },
          createdAt: now,
        });
      }
    }

    if (needsLateAssign) {
      for (const item of items) {
        if (item.isParent || !isIssueOpen(item)) continue;
        if (item.assigneeKind !== "PERSON" && item.assigneeKind !== "PERSON_MANAGER") continue;
        if (item.plannedAssigneeAccountId !== null || item.currentAssigneeAccountId !== null) continue;

        const targetAccountId = item.assigneeKind === "PERSON" ? resolvedPersonAccountId : resolvedManagerAccountId;
        if (!targetAccountId) continue;

        await tx.$executeRaw`
          UPDATE "public"."issues"
          SET "assignee_account_id" = ${targetAccountId}::uuid,
              "updated_at" = ${now}
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${item.issueId}::uuid
        `;
        await tx.$executeRaw`
          UPDATE "public"."person_list_items"
          SET "planned_assignee_account_id" = ${targetAccountId}::uuid
          WHERE "organization_id" = ${organizationId}::uuid
            AND "list_id" = ${locked.id}::uuid
            AND "issue_id" = ${item.issueId}::uuid
        `;
        await ensureIssueSubscribers(tx, {
          organizationId,
          issueId: item.issueId,
          accountIds: [targetAccountId],
          createdAt: now,
        });
        events.push({
          organizationId,
          teamId: item.teamId,
          issueId: item.issueId,
          actorAccountId: null,
          type: "ASSIGNEE_CHANGED",
          before: { assigneeAccountId: null },
          after: { assigneeAccountId: targetAccountId },
          createdAt: now,
        });
        inboxItems.push({
          organizationId,
          recipientAccountId: targetAccountId,
          kind: "ASSIGNED",
          issueId: item.issueId,
          actorAccountId: null,
          commentId: null,
          createdAt: now,
        });
      }
    }

    if (events.length > 0) {
      await insertIssueEvents(tx, events);
    }
    if (inboxItems.length > 0) {
      await insertInboxItems(tx, inboxItems);
    }

    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "planned_title" = ${nextPlannedTitle},
          "applied_reference_date" = ${nextAppliedReferenceDate}::date,
          "sync_at" = NULL,
          "attempts" = 0,
          "last_error" = NULL,
          "updated_at" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ${locked.id}::uuid
    `;

    return { kind: "updated" as const, notifyInbox: inboxItems.length > 0 };
  });

  if (outcome.notifyInbox) {
    requestInboxEmailDelivery(organizationId);
  }
  return outcome.kind;
}

async function recordPersonListError(
  db: PrismaClient,
  organizationId: string,
  list: DueListRow,
  error: unknown,
  now: Date,
): Promise<"failed" | "rescheduled"> {
  const { code, retryable } = describePersonListError(error);
  const nextAttempts = list.attempts + 1;
  const markFailed = !retryable || nextAttempts >= PERSON_LISTS_MAX_ATTEMPTS;
  const nextSyncAt = markFailed ? null : new Date(now.getTime() + computePersonListBackoffMs(list.attempts));

  console.error(
    `[kivotasks.person-lists] Błąd synchronizacji listy ${list.id} (firma ${organizationId}, zespół ${list.teamId}): ${code}`,
  );

  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const locked = await lockPersonList(tx, organizationId, list.id);
    if (!locked || locked.updatedAt.getTime() !== list.updatedAt.getTime()) return;
    if (locked.status !== "PENDING" && locked.status !== "CREATED") return;

    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "status" = ${markFailed ? "FAILED" : locked.status}::"public"."PersonListStatus",
          "sync_at" = ${nextSyncAt},
          "attempts" = ${nextAttempts},
          "last_error" = ${code},
          "updated_at" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ${locked.id}::uuid
    `;
  });

  return markFailed ? "failed" : "rescheduled";
}

export interface OrganizationPersonListsSummary {
  readonly created: number;
  readonly updated: number;
  readonly cancelled: number;
  readonly skipped: number;
  readonly failed: number;
  readonly rescheduled: number;
}

/** Przetwarza do 50 należnych list przyjęć i odejść jednej firmy (każda lista osobno). */
export async function syncOrganizationPersonLists(params: {
  readonly organizationId: string;
  readonly now: Date;
  readonly db?: PrismaClient;
  readonly core?: PersonListsCoreClient;
}): Promise<OrganizationPersonListsSummary> {
  const db = params.db ?? getDb();
  const core = params.core ?? getMachineCoreClient();
  const { organizationId, now } = params;

  const dueLists = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    return tx.$queryRaw<DueListRow[]>`
      SELECT "id"::text AS "id",
             "team_id"::text AS "teamId",
             "kind"::text AS "kind",
             "employee_id"::text AS "employeeId",
             "template_id"::text AS "templateId",
             "creator_account_id"::text AS "creatorAccountId",
             "source"::text AS "source",
             "occurred_at" AS "occurredAt",
             "reference_date" AS "referenceDate",
             "applied_reference_date" AS "appliedReferenceDate",
             "status"::text AS "status",
             "cancel_requested_at" AS "cancelRequestedAt",
             "issue_id"::text AS "issueId",
             "planned_title" AS "plannedTitle",
             "attempts",
             "updated_at" AS "updatedAt"
      FROM "public"."person_lists"
      WHERE "organization_id" = ${organizationId}::uuid
        AND "sync_at" IS NOT NULL
        AND "sync_at" <= ${now}
        AND "status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
      ORDER BY "sync_at" ASC, "created_at" ASC, "id" ASC
      LIMIT ${PERSON_LISTS_BATCH_LIMIT}
    `;
  });

  let created = 0;
  let updated = 0;
  let cancelled = 0;
  let skipped = 0;
  let failed = 0;
  let rescheduled = 0;

  for (const list of dueLists) {
    try {
      if (list.status === "PENDING") {
        const result = await processPendingList({ db, core, organizationId, list, now });
        if (result === "created") created += 1;
        else if (result === "cancelled") cancelled += 1;
        else skipped += 1;
      } else if (list.cancelRequestedAt !== null) {
        const result = await processCreatedListCancellation({ db, core, organizationId, list, now });
        if (result === "cancelled") cancelled += 1;
        else if (result === "failed") failed += 1;
        else skipped += 1;
      } else {
        const result = await processCreatedListSync({ db, core, organizationId, list, now });
        if (result === "updated") updated += 1;
        else skipped += 1;
      }
    } catch (error) {
      const outcome = await recordPersonListError(db, organizationId, list, error, now);
      if (outcome === "failed") failed += 1;
      else rescheduled += 1;
    }
  }

  return { created, updated, cancelled, skipped, failed, rescheduled };
}

export interface RunPersonListsJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
  readonly core?: PersonListsCoreClient;
}

export interface PersonListsJobRunSummary extends OrganizationPersonListsSummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
}

/** Jeden przebieg zadania w tle: firmy z `team_organizations` (bez RLS), każda obsługiwana osobno. */
export async function runPersonListsJobOnce(
  options: RunPersonListsJobOnceOptions = {},
): Promise<PersonListsJobRunSummary> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const organizations = await db.teamOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });

  let organizationsProcessed = 0;
  let organizationsFailed = 0;
  let created = 0;
  let updated = 0;
  let cancelled = 0;
  let skipped = 0;
  let failed = 0;
  let rescheduled = 0;

  for (const { organizationId } of organizations) {
    try {
      const summary = await syncOrganizationPersonLists({
        organizationId,
        now,
        db,
        ...(options.core ? { core: options.core } : {}),
      });
      created += summary.created;
      updated += summary.updated;
      cancelled += summary.cancelled;
      skipped += summary.skipped;
      failed += summary.failed;
      rescheduled += summary.rescheduled;
      organizationsProcessed += 1;
    } catch {
      console.error(`[kivotasks.person-lists] Błąd pobierania list firmy ${organizationId}: organization_error`);
      organizationsFailed += 1;
    }
  }

  return { organizationsProcessed, organizationsFailed, created, updated, cancelled, skipped, failed, rescheduled };
}

export interface PersonListsJobRunner {
  runOnce(options?: RunPersonListsJobOnceOptions): Promise<PersonListsJobRunSummary>;
  start(): () => void;
}

/** Zarządca pętli w tle z ochroną przed nakładającymi się przebiegami (jak `due-reminders-job.ts`). */
export function createPersonListsJobRunner(
  options: {
    readonly db?: PrismaClient;
    readonly intervalMs?: number;
    readonly now?: () => Date;
    readonly core?: PersonListsCoreClient;
    readonly onError?: (error: unknown) => void;
  } = {},
): PersonListsJobRunner {
  const intervalMs = options.intervalMs ?? config.personListsIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.person-lists] Nieoczekiwany błąd zadania w tle list przyjęć i odejść:", error);
    });

  let inFlight: Promise<PersonListsJobRunSummary> | null = null;

  function runOnce(override?: RunPersonListsJobOnceOptions): Promise<PersonListsJobRunSummary> {
    if (inFlight) return inFlight;
    const promise = runPersonListsJobOnce({
      db: override?.db ?? options.db,
      now: override?.now ?? options.now?.() ?? new Date(),
      ...(override?.organizationIds !== undefined ? { organizationIds: override.organizationIds } : {}),
      ...(override?.core ? { core: override.core } : options.core ? { core: options.core } : {}),
    }).finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    inFlight = promise;
    return promise;
  }

  function start(): () => void {
    if (intervalMs <= 0) return () => {};
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (stopped) return;
      timer = setTimeout(() => {
        timer = null;
        if (stopped) return;
        void runOnce()
          .catch(onError)
          .finally(() => scheduleNext());
      }, intervalMs);
      timer.unref?.();
    };
    scheduleNext();
    return () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }

  return { runOnce, start };
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopPersonListsJob?: (() => void) | null };

/** Uruchamia zadanie w tle list przyjęć i odejść raz na proces, gdy `config.personListsIntervalMs > 0`. */
export function startPersonListsJob(): () => void {
  if (processGlobal.__kivotasksStopPersonListsJob) return processGlobal.__kivotasksStopPersonListsJob;
  if (config.personListsIntervalMs <= 0) return () => {};
  const stop = createPersonListsJobRunner().start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopPersonListsJob === wrappedStop) {
      processGlobal.__kivotasksStopPersonListsJob = null;
    }
  };
  processGlobal.__kivotasksStopPersonListsJob = wrappedStop;
  return wrappedStop;
}
