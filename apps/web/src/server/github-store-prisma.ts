import "server-only";
import type {
  GithubAccountType,
  GithubAutomationEvent,
  GithubInstallation,
  GithubLinkKind,
  GithubLinkSource,
  GithubPullRequestState,
  GithubRepositorySelection,
  IssuePullRequest,
  TeamGithubAutomation,
  UpdateTeamGithubAutomationInput,
  WorkflowStateCategory,
} from "@kivotasks/contracts";
import { Prisma, setTransactionOrganization, uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";
import {
  automationEventForPullRequestState,
  chooseForwardTargetState,
  detectPullRequestIssueLinks,
  isAutomationAllowedCategory,
  isMeaningfulPullRequestAction,
  resolveTeamGithubAutomationRules,
  type AutomationWorkflowState,
  type AutomaticGithubLinkSource,
  type ParsedGithubPullRequestUrl,
} from "./github-links";
import { assertIssueNotArchived, computeStateTimestamps } from "./issue-helpers";
import { insertIssueEvents, type PendingIssueEventRow } from "./issues-store-prisma";
import { resolveIssueSla } from "./sla-store-prisma";

export type GithubDeliveryResultValue = "PROCESSED" | "IGNORED" | "FAILED";
export type GithubHandledResult = "PROCESSED" | "IGNORED";

const MAX_PG_INT4 = 2_147_483_647;
export const UNKNOWN_PULL_REQUEST_MESSAGE =
  "Nie znamy jeszcze tego pull requesta. Pojawi się w KivoTasks po pierwszej zmianie w GitHubie.";
const AUTOMATIC_LINK_DELETE_MESSAGE = "Powiązanie z GitHuba zniknie po usunięciu identyfikatora z pull requesta.";

class DuplicateDeliverySignal extends Error {
  constructor() {
    super("Duplicate GitHub webhook delivery");
  }
}

function isDeliveryPrimaryKeyViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = error.meta?.target;
  if (typeof target === "string") {
    return target.includes("delivery_id") || target.includes("github_webhook_deliveries");
  }
  if (Array.isArray(target)) {
    return target.some((entry) => String(entry).includes("delivery_id"));
  }
  return true;
}

// ── Parsowanie danych z webhooka GitHub (zewnętrzne wejście) ─────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveBigInt(value: unknown): bigint | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  return BigInt(value);
}

function parsePositivePgInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > MAX_PG_INT4) {
    return null;
  }
  return value;
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseRepositoryFullName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 200) return null;
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= trimmed.length - 1) return null;
  return trimmed;
}

function parseAccountType(value: unknown): GithubAccountType | null {
  if (value === "Organization") return "ORGANIZATION";
  if (value === "User") return "USER";
  return null;
}

function parseRepositorySelection(value: unknown): GithubRepositorySelection | null {
  if (value === "all") return "ALL";
  if (value === "selected") return "SELECTED";
  return null;
}

interface ParsedWebhookRepository {
  readonly githubRepositoryId: bigint;
  readonly fullName: string;
}

function parseWebhookRepository(raw: unknown): ParsedWebhookRepository | null {
  if (!isPlainRecord(raw)) return null;
  const githubRepositoryId = parsePositiveBigInt(raw.id);
  const fullName = parseRepositoryFullName(raw.full_name);
  if (githubRepositoryId === null || fullName === null) return null;
  return { githubRepositoryId, fullName };
}

export interface ParsedWebhookPullRequest {
  readonly githubPullRequestId: bigint;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: GithubPullRequestState;
  readonly headBranch: string;
  readonly authorLogin: string | null;
  readonly updatedAt: Date;
  readonly mergedAt: Date | null;
  readonly closedAt: Date | null;
  /** Treść opisu pull requesta: używana wyłącznie w pamięci do wykrywania identyfikatorów, nigdy niezapisywana. */
  readonly body: string | null;
}

export function parseWebhookPullRequest(raw: unknown): ParsedWebhookPullRequest | null {
  if (!isPlainRecord(raw)) return null;
  const githubPullRequestId = parsePositiveBigInt(raw.id);
  const number = parsePositivePgInt(raw.number);
  const updatedAt = parseIsoDate(raw.updated_at);
  if (githubPullRequestId === null || number === null || updatedAt === null) {
    return null;
  }

  const rawUrl = typeof raw.html_url === "string" ? raw.html_url.trim() : "";
  if (!rawUrl.startsWith("https://") || rawUrl.length > 500) {
    return null;
  }

  const head = isPlainRecord(raw.head) ? raw.head : null;
  const rawHeadBranch = typeof head?.ref === "string" ? head.ref.trim().slice(0, 255) : "";
  if (rawHeadBranch.length === 0) {
    return null;
  }

  const rawTitle = typeof raw.title === "string" ? raw.title.trim().slice(0, 1000) : "";
  const title = rawTitle.length > 0 ? rawTitle : `#${number}`;

  const user = isPlainRecord(raw.user) ? raw.user : null;
  const rawAuthorLogin = typeof user?.login === "string" ? user.login.trim().slice(0, 100) : "";
  const authorLogin = rawAuthorLogin.length > 0 ? rawAuthorLogin : null;

  const parsedMergedAt = parseIsoDate(raw.merged_at);
  const closedAt = parseIsoDate(raw.closed_at);

  // Ograniczenie bazy: (state = 'MERGED') = (merged_at IS NOT NULL).
  // W zdarzeniach `pull_request_review` GitHub potrafi pominąć flagę `merged`, zostawiając `merged_at`.
  let state: GithubPullRequestState;
  let mergedAt: Date | null = null;
  if (raw.merged === true || (raw.merged !== false && parsedMergedAt !== null)) {
    state = "MERGED";
    mergedAt = parsedMergedAt ?? closedAt ?? updatedAt;
  } else if (raw.state === "closed") {
    state = "CLOSED";
  } else if (raw.draft === true) {
    state = "DRAFT";
  } else {
    state = "OPEN";
  }

  const body = typeof raw.body === "string" ? raw.body : null;

  return {
    githubPullRequestId,
    number,
    title,
    url: rawUrl,
    state,
    headBranch: rawHeadBranch,
    authorLogin,
    updatedAt,
    mergedAt,
    closedAt,
    body,
  };
}

// ── Dziennik dostarczeń i trasa instalacji (tabele bez RLS) ──────────────────

export interface WebhookDeliveryRecordInput {
  readonly deliveryId: string;
  readonly event: string;
  readonly action: string | null;
  readonly githubInstallationId: bigint | null;
  readonly organizationId: string | null;
  readonly result: GithubDeliveryResultValue;
  readonly receivedAt: Date;
}

export async function findWebhookDeliveryResult(deliveryId: string): Promise<GithubDeliveryResultValue | null> {
  const row = await getDb().githubWebhookDelivery.findUnique({
    where: { deliveryId },
    select: { result: true },
  });
  return row?.result ?? null;
}

export async function findOrganizationIdByInstallation(githubInstallationId: bigint): Promise<string | null> {
  const route = await getDb().githubInstallationRoute.findUnique({
    where: { githubInstallationId },
    select: { organizationId: true },
  });
  return route?.organizationId ?? null;
}

/**
 * Zapisuje wynik dostarczenia poza transakcją firmy (np. `IGNORED` dla nieznanej instalacji albo `FAILED` po błędzie).
 * Nigdy nie nadpisuje wcześniej zatwierdzonego wyniku `PROCESSED` ani `IGNORED`.
 */
export async function recordStandaloneWebhookDelivery(input: WebhookDeliveryRecordInput): Promise<void> {
  await getDb().$executeRaw`
    INSERT INTO "public"."github_webhook_deliveries"
      ("delivery_id", "event", "action", "github_installation_id", "organization_id", "result", "received_at")
    VALUES (
      ${input.deliveryId},
      ${input.event},
      ${input.action},
      ${input.githubInstallationId},
      ${input.organizationId}::uuid,
      ${input.result}::"public"."GithubDeliveryResult",
      ${input.receivedAt}
    )
    ON CONFLICT ("delivery_id") DO UPDATE
      SET "event" = EXCLUDED."event",
          "action" = EXCLUDED."action",
          "github_installation_id" = EXCLUDED."github_installation_id",
          "organization_id" = EXCLUDED."organization_id",
          "result" = EXCLUDED."result",
          "received_at" = EXCLUDED."received_at"
      WHERE "public"."github_webhook_deliveries"."result" = 'FAILED'::"public"."GithubDeliveryResult"
  `;
}

// ── Obsługa zdarzeń webhooka w jednej transakcji firmy (z RLS) ───────────────

export interface ProcessOrganizationWebhookInput {
  readonly deliveryId: string;
  readonly event: string;
  readonly action: string | null;
  readonly githubInstallationId: bigint;
  readonly organizationId: string;
  readonly payload: Record<string, unknown>;
  readonly now?: Date;
}

interface InstallationRow {
  readonly id: string;
  readonly organizationId: string;
  readonly githubInstallationId: bigint;
  readonly suspendedAt: Date | null;
}

async function upsertRepositories(
  tx: Tx,
  installation: InstallationRow,
  rawRepositories: unknown,
  now: Date,
): Promise<void> {
  if (!Array.isArray(rawRepositories)) return;
  for (const rawRepo of rawRepositories) {
    const repo = parseWebhookRepository(rawRepo);
    if (!repo) continue;
    await tx.githubRepository.upsert({
      where: {
        installationId_githubRepositoryId: {
          installationId: installation.id,
          githubRepositoryId: repo.githubRepositoryId,
        },
      },
      create: {
        id: uuidv7(now.getTime()),
        organizationId: installation.organizationId,
        installationId: installation.id,
        githubRepositoryId: repo.githubRepositoryId,
        fullName: repo.fullName,
      },
      update: {
        fullName: repo.fullName,
      },
    });
  }
}

async function handleInstallationEvent(
  tx: Tx,
  installation: InstallationRow,
  action: string | null,
  payload: Record<string, unknown>,
  now: Date,
): Promise<GithubHandledResult> {
  if (action === "deleted") {
    await tx.githubInstallation.delete({ where: { id: installation.id } });
    return "PROCESSED";
  }

  const rawInstallation = isPlainRecord(payload.installation) ? payload.installation : null;
  const account = rawInstallation && isPlainRecord(rawInstallation.account) ? rawInstallation.account : null;
  const accountLogin =
    typeof account?.login === "string" && account.login.trim().length > 0
      ? account.login.trim().slice(0, 100)
      : undefined;
  const accountType = parseAccountType(account?.type) ?? undefined;
  const repositorySelection = parseRepositorySelection(rawInstallation?.repository_selection) ?? undefined;

  if (action === "suspend") {
    const suspendedAt = parseIsoDate(rawInstallation?.suspended_at) ?? now;
    await tx.githubInstallation.update({
      where: { id: installation.id },
      data: {
        suspendedAt,
        ...(accountLogin !== undefined ? { accountLogin } : {}),
        ...(accountType !== undefined ? { accountType } : {}),
        ...(repositorySelection !== undefined ? { repositorySelection } : {}),
      },
    });
    return "PROCESSED";
  }

  if (action === "unsuspend") {
    await tx.githubInstallation.update({
      where: { id: installation.id },
      data: {
        suspendedAt: null,
        ...(accountLogin !== undefined ? { accountLogin } : {}),
        ...(accountType !== undefined ? { accountType } : {}),
        ...(repositorySelection !== undefined ? { repositorySelection } : {}),
      },
    });
    return "PROCESSED";
  }

  await tx.githubInstallation.update({
    where: { id: installation.id },
    data: {
      ...(accountLogin !== undefined ? { accountLogin } : {}),
      ...(accountType !== undefined ? { accountType } : {}),
      ...(repositorySelection !== undefined ? { repositorySelection } : {}),
    },
  });
  await upsertRepositories(tx, installation, payload.repositories, now);
  return "PROCESSED";
}

async function handleInstallationRepositoriesEvent(
  tx: Tx,
  installation: InstallationRow,
  action: string | null,
  payload: Record<string, unknown>,
  now: Date,
): Promise<GithubHandledResult> {
  if (action !== "added" && action !== "removed") {
    return "IGNORED";
  }

  const rawInstallation = isPlainRecord(payload.installation) ? payload.installation : null;
  const repositorySelection =
    parseRepositorySelection(payload.repository_selection) ??
    parseRepositorySelection(rawInstallation?.repository_selection);
  if (repositorySelection !== null) {
    await tx.githubInstallation.update({
      where: { id: installation.id },
      data: { repositorySelection },
    });
  }

  if (action === "added") {
    await upsertRepositories(tx, installation, payload.repositories_added, now);
    return "PROCESSED";
  }

  if (Array.isArray(payload.repositories_removed)) {
    const removedIds: bigint[] = [];
    for (const rawRepo of payload.repositories_removed) {
      if (!isPlainRecord(rawRepo)) continue;
      const repoId = parsePositiveBigInt(rawRepo.id);
      if (repoId !== null) removedIds.push(repoId);
    }
    if (removedIds.length > 0) {
      await tx.githubRepository.deleteMany({
        where: {
          installationId: installation.id,
          githubRepositoryId: { in: removedIds },
        },
      });
    }
  }

  return "PROCESSED";
}

interface LockedIssueForAutomation {
  readonly id: string;
  readonly teamId: string;
  readonly stateId: string;
  readonly priority: number;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly canceledAt: Date | null;
  readonly slaStartedAt: Date | null;
  readonly slaDueAt: Date | null;
  readonly slaWarnedAt: Date | null;
  readonly slaBreachedAt: Date | null;
  readonly stateName: string;
  readonly stateCategory: WorkflowStateCategory;
  readonly statePosition: number;
}

async function applyAutomaticStatusTransitions(
  tx: Tx,
  params: {
    readonly organizationId: string;
    readonly automationEvent: GithubAutomationEvent;
    readonly candidateIssueIds: readonly string[];
    readonly pullRequest: { readonly repository: string; readonly number: number; readonly url: string };
    readonly now: Date;
  },
): Promise<void> {
  if (params.candidateIssueIds.length === 0) return;

  const sortedIds = [...new Set(params.candidateIssueIds)].sort();
  const lockedIssues = await tx.$queryRaw<LockedIssueForAutomation[]>`
    SELECT i."id"::text AS "id",
           i."team_id"::text AS "teamId",
           i."state_id"::text AS "stateId",
           i."priority",
           i."started_at" AS "startedAt",
           i."completed_at" AS "completedAt",
           i."canceled_at" AS "canceledAt",
           i."sla_started_at" AS "slaStartedAt",
           i."sla_due_at" AS "slaDueAt",
           i."sla_warned_at" AS "slaWarnedAt",
           i."sla_breached_at" AS "slaBreachedAt",
           s."name" AS "stateName",
           s."category"::text AS "stateCategory",
           s."position" AS "statePosition"
    FROM "public"."issues" i
    JOIN "public"."teams" t ON t."id" = i."team_id"
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."id" = ANY(${sortedIds}::uuid[])
      AND i."deleted_at" IS NULL
      AND i."archived_at" IS NULL
      AND t."archived_at" IS NULL
    ORDER BY i."id" ASC
    FOR UPDATE OF i
  `;

  if (lockedIssues.length === 0) return;

  const distinctTeamIds = [...new Set(lockedIssues.map((issue) => issue.teamId))].sort();
  const targetStateByTeam = new Map<string, AutomationWorkflowState | null>();

  for (const teamId of distinctTeamIds) {
    const activeStates = await tx.$queryRaw<AutomationWorkflowState[]>`
      SELECT "id"::text AS "id", "name", "category"::text AS "category", "position"
      FROM "public"."workflow_states"
      WHERE "team_id" = ${teamId}::uuid AND "archived_at" IS NULL
      ORDER BY "position" ASC, "id" ASC
      FOR SHARE
    `;
    const configuredRows = await tx.teamGithubAutomation.findMany({
      where: { teamId, event: params.automationEvent },
      select: { event: true, stateId: true },
    });
    const rules = resolveTeamGithubAutomationRules(activeStates, configuredRows);
    const rule = rules.find((entry) => entry.event === params.automationEvent);
    const target = rule?.effectiveStateId
      ? (activeStates.find((state) => state.id === rule.effectiveStateId) ?? null)
      : null;
    targetStateByTeam.set(teamId, target);
  }

  const events: PendingIssueEventRow[] = [];

  for (const issue of lockedIssues) {
    const teamTarget = targetStateByTeam.get(issue.teamId) ?? null;
    const targetState = chooseForwardTargetState(
      {
        id: issue.stateId,
        name: issue.stateName,
        category: issue.stateCategory,
        position: issue.statePosition,
      },
      teamTarget,
    );
    if (!targetState) continue;

    const nextTimestamps =
      targetState.category !== issue.stateCategory
        ? computeStateTimestamps(
            targetState.category,
            {
              startedAt: issue.startedAt,
              completedAt: issue.completedAt,
              canceledAt: issue.canceledAt,
            },
            params.now,
          )
        : undefined;

    const nextClosedAt = nextTimestamps
      ? (nextTimestamps.completedAt ?? nextTimestamps.canceledAt)
      : (issue.completedAt ?? issue.canceledAt);

    const nextSla = await resolveIssueSla(tx, {
      organizationId: params.organizationId,
      teamId: issue.teamId,
      current: {
        slaStartedAt: issue.slaStartedAt,
        slaDueAt: issue.slaDueAt,
        slaWarnedAt: issue.slaWarnedAt,
        slaBreachedAt: issue.slaBreachedAt,
      },
      category: targetState.category,
      closedAt: nextClosedAt,
      startNow: false,
      priorityChanged: false,
      priority: issue.priority,
      now: params.now,
    });

    await tx.issue.update({
      where: { id: issue.id },
      data: {
        stateId: targetState.id,
        updatedAt: params.now,
        ...(nextTimestamps
          ? {
              startedAt: nextTimestamps.startedAt,
              completedAt: nextTimestamps.completedAt,
              canceledAt: nextTimestamps.canceledAt,
            }
          : {}),
        ...(nextSla ?? {}),
      },
    });

    events.push({
      organizationId: params.organizationId,
      teamId: issue.teamId,
      issueId: issue.id,
      actorAccountId: null,
      type: "STATE_CHANGED",
      before: { stateId: issue.stateId, stateName: issue.stateName },
      after: {
        stateId: targetState.id,
        stateName: targetState.name,
        source: "GITHUB",
        pullRequest: {
          repository: params.pullRequest.repository,
          number: params.pullRequest.number,
          url: params.pullRequest.url,
        },
      },
      createdAt: params.now,
    });
  }

  await insertIssueEvents(tx, events);
}

async function upsertGithubPullRequest(
  tx: Tx,
  params: {
    readonly organizationId: string;
    readonly resolveRepository: () => Promise<{ readonly id: string; readonly fullName: string }>;
    readonly pr: ParsedWebhookPullRequest;
    readonly now: Date;
  },
): Promise<{ readonly stale: boolean; readonly pullRequest: StoredPullRequestRow }> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        'kivotasks:github-pr:' || ${params.organizationId}::uuid::text || ':' || ${params.pr.githubPullRequestId.toString()},
        0
      )
    )
  `;

  // Starsze zdarzenie tego samego pull requesta pomijamy bez żadnych zmian w bazie.
  // FOR UPDATE szereguje równoległe aktualizacje tego samego pull requesta.
  const existingPrRows = await tx.$queryRaw<StoredPullRequestRow[]>`
    SELECT pr."id"::text AS "id",
           r."full_name" AS "repositoryFullName",
           pr."number",
           pr."title",
           pr."url",
           pr."state"::text AS "state",
           pr."head_branch" AS "headBranch",
           pr."author_login" AS "authorLogin",
           pr."merged_at" AS "mergedAt",
           pr."github_updated_at" AS "githubUpdatedAt"
    FROM "public"."github_pull_requests" pr
    JOIN "public"."github_repositories" r ON r."id" = pr."repository_id"
    WHERE pr."organization_id" = ${params.organizationId}::uuid
      AND pr."github_pull_request_id" = ${params.pr.githubPullRequestId}
    FOR UPDATE OF pr
  `;
  const existingPr = existingPrRows[0] ?? null;
  if (existingPr && existingPr.githubUpdatedAt.getTime() > params.pr.updatedAt.getTime()) {
    return { stale: true, pullRequest: existingPr };
  }

  const repository = await params.resolveRepository();

  const saved = existingPr
    ? await tx.githubPullRequest.update({
        where: { id: existingPr.id },
        data: {
          repositoryId: repository.id,
          number: params.pr.number,
          title: params.pr.title,
          url: params.pr.url,
          state: params.pr.state,
          headBranch: params.pr.headBranch,
          authorLogin: params.pr.authorLogin,
          githubUpdatedAt: params.pr.updatedAt,
          mergedAt: params.pr.mergedAt,
          closedAt: params.pr.closedAt,
        },
        select: {
          id: true,
          number: true,
          title: true,
          url: true,
          state: true,
          headBranch: true,
          authorLogin: true,
          mergedAt: true,
          githubUpdatedAt: true,
        },
      })
    : await tx.githubPullRequest.create({
        data: {
          id: uuidv7(params.now.getTime()),
          organizationId: params.organizationId,
          repositoryId: repository.id,
          githubPullRequestId: params.pr.githubPullRequestId,
          number: params.pr.number,
          title: params.pr.title,
          url: params.pr.url,
          state: params.pr.state,
          headBranch: params.pr.headBranch,
          authorLogin: params.pr.authorLogin,
          githubUpdatedAt: params.pr.updatedAt,
          mergedAt: params.pr.mergedAt,
          closedAt: params.pr.closedAt,
        },
        select: {
          id: true,
          number: true,
          title: true,
          url: true,
          state: true,
          headBranch: true,
          authorLogin: true,
          mergedAt: true,
          githubUpdatedAt: true,
        },
      });

  return {
    stale: false,
    pullRequest: {
      ...saved,
      repositoryFullName: repository.fullName,
    },
  };
}

async function handlePullRequestEvent(
  tx: Tx,
  installation: InstallationRow,
  action: string | null,
  payload: Record<string, unknown>,
  now: Date,
  options: { readonly syncLinksAndAutomate: boolean },
): Promise<GithubHandledResult> {
  const repo = parseWebhookRepository(payload.repository);
  const pr = parseWebhookPullRequest(payload.pull_request);
  if (!repo || !pr) {
    return "IGNORED";
  }

  const upserted = await upsertGithubPullRequest(tx, {
    organizationId: installation.organizationId,
    resolveRepository: () =>
      tx.githubRepository.upsert({
        where: {
          installationId_githubRepositoryId: {
            installationId: installation.id,
            githubRepositoryId: repo.githubRepositoryId,
          },
        },
        create: {
          id: uuidv7(now.getTime()),
          organizationId: installation.organizationId,
          installationId: installation.id,
          githubRepositoryId: repo.githubRepositoryId,
          fullName: repo.fullName,
        },
        update: {
          fullName: repo.fullName,
        },
        select: { id: true, fullName: true },
      }),
    pr,
    now,
  });
  if (upserted.stale) {
    return "IGNORED";
  }

  const savedPr = { id: upserted.pullRequest.id };
  const repository = { fullName: upserted.pullRequest.repositoryFullName };

  if (!options.syncLinksAndAutomate) {
    return "PROCESSED";
  }

  // 1. Wykrywanie identyfikatorów dla aktywnych zespołów firmy (bez zapisu treści opisu PR)
  const activeTeams = await tx.team.findMany({
    where: { archivedAt: null },
    select: { id: true, key: true },
  });
  const teamIdByKey = new Map(activeTeams.map((team) => [team.key.toUpperCase(), team.id]));
  const detectedLinks = detectPullRequestIssueLinks({
    headBranch: pr.headBranch,
    title: pr.title,
    body: pr.body,
    teamKeys: teamIdByKey.keys(),
  });

  const resolvedIssues =
    detectedLinks.length > 0
      ? await tx.issue.findMany({
          where: {
            deletedAt: null,
            archivedAt: null,
            team: { archivedAt: null },
            OR: detectedLinks.map((item) => ({
              teamId: teamIdByKey.get(item.teamKey)!,
              number: item.number,
            })),
          },
          select: { id: true, teamId: true, number: true },
        })
      : [];

  const issueByTeamAndNumber = new Map(resolvedIssues.map((issue) => [`${issue.teamId}:${issue.number}`, issue]));
  const desiredByIssueId = new Map<
    string,
    {
      readonly issueId: string;
      readonly teamId: string;
      readonly kind: GithubLinkKind;
      readonly source: AutomaticGithubLinkSource;
    }
  >();

  for (const item of detectedLinks) {
    const teamId = teamIdByKey.get(item.teamKey);
    if (!teamId) continue;
    const issue = issueByTeamAndNumber.get(`${teamId}:${item.number}`);
    if (!issue) continue;
    desiredByIssueId.set(issue.id, {
      issueId: issue.id,
      teamId: issue.teamId,
      kind: item.kind,
      source: item.source,
    });
  }

  // 2. Synchronizacja powiązań automatycznych (powiązania MANUAL są nietykalne)
  const existingLinks = await tx.issuePullRequest.findMany({
    where: { pullRequestId: savedPr.id },
    include: {
      issue: { select: { id: true, teamId: true, deletedAt: true, archivedAt: true } },
    },
  });

  const manualIssueIds = new Set<string>();
  const existingAutoByIssueId = new Map<
    string,
    {
      readonly issueId: string;
      readonly teamId: string;
      readonly kind: GithubLinkKind;
      readonly source: GithubLinkSource;
      readonly deletedAt: Date | null;
      readonly archivedAt: Date | null;
    }
  >();

  for (const link of existingLinks) {
    if (link.source === "MANUAL") {
      manualIssueIds.add(link.issueId);
    } else {
      existingAutoByIssueId.set(link.issueId, {
        issueId: link.issueId,
        teamId: link.issue.teamId,
        kind: link.kind,
        source: link.source,
        deletedAt: link.issue.deletedAt,
        archivedAt: link.issue.archivedAt,
      });
    }
  }

  const linkEvents: PendingIssueEventRow[] = [];
  const newlyClosingIssueIds = new Set<string>();
  const allClosingIssueIds = new Set<string>();

  for (const [issueId, desired] of desiredByIssueId) {
    if (manualIssueIds.has(issueId)) continue;

    const existing = existingAutoByIssueId.get(issueId);
    if (!existing) {
      await tx.issuePullRequest.create({
        data: {
          organizationId: installation.organizationId,
          issueId,
          pullRequestId: savedPr.id,
          kind: desired.kind,
          source: desired.source,
          createdByAccountId: null,
          createdAt: now,
        },
      });
      linkEvents.push({
        organizationId: installation.organizationId,
        teamId: desired.teamId,
        issueId,
        actorAccountId: null,
        type: "PULL_REQUEST_LINKED",
        before: null,
        after: {
          pullRequestId: savedPr.id,
          repository: repository.fullName,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          kind: desired.kind,
          source: "GITHUB",
          linkSource: desired.source,
        },
        createdAt: now,
      });
      if (desired.kind === "CLOSES") {
        newlyClosingIssueIds.add(issueId);
        allClosingIssueIds.add(issueId);
      }
    } else {
      if (existing.kind !== desired.kind || existing.source !== desired.source) {
        await tx.issuePullRequest.update({
          where: { issueId_pullRequestId: { issueId, pullRequestId: savedPr.id } },
          data: { kind: desired.kind, source: desired.source },
        });
        if (existing.kind !== "CLOSES" && desired.kind === "CLOSES") {
          newlyClosingIssueIds.add(issueId);
        }
      }
      if (desired.kind === "CLOSES") {
        allClosingIssueIds.add(issueId);
      }
    }
  }

  for (const [issueId, existing] of existingAutoByIssueId) {
    if (desiredByIssueId.has(issueId)) continue;
    // Zadania usunięte albo zarchiwizowane są tylko do odczytu: nie zmieniamy ich powiązań ani historii.
    if (existing.deletedAt !== null || existing.archivedAt !== null) continue;

    await tx.issuePullRequest.delete({
      where: { issueId_pullRequestId: { issueId, pullRequestId: savedPr.id } },
    });
    linkEvents.push({
      organizationId: installation.organizationId,
      teamId: existing.teamId,
      issueId,
      actorAccountId: null,
      type: "PULL_REQUEST_UNLINKED",
      before: {
        pullRequestId: savedPr.id,
        repository: repository.fullName,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        kind: existing.kind,
        source: "GITHUB",
        linkSource: existing.source,
      },
      after: null,
      createdAt: now,
    });
  }

  await insertIssueEvents(tx, linkEvents);

  // 3. Automatyczne przesuwanie statusów zadań powiązanych przez CLOSES
  const automationEvent = automationEventForPullRequestState(pr.state);
  if (automationEvent !== null) {
    const candidateIssueIds = isMeaningfulPullRequestAction(action, pr.state)
      ? [...allClosingIssueIds]
      : [...newlyClosingIssueIds];
    if (candidateIssueIds.length > 0) {
      const stateChangeNow = linkEvents.length > 0 ? new Date(now.getTime() + 1) : now;
      await applyAutomaticStatusTransitions(tx, {
        organizationId: installation.organizationId,
        automationEvent,
        candidateIssueIds,
        pullRequest: { repository: repository.fullName, number: pr.number, url: pr.url },
        now: stateChangeNow,
      });
    }
  }

  return "PROCESSED";
}

export async function processOrganizationWebhookDelivery(
  input: ProcessOrganizationWebhookInput,
): Promise<GithubHandledResult> {
  const now = input.now ?? new Date();
  try {
    return await getDb().$transaction(async (tx) => {
      await setTransactionOrganization(tx, input.organizationId);

      // Rezerwacja numeru dostarczenia w tej samej transakcji co przetwarzanie zdarzenia:
      // równoległy duplikat dostaje 0 wierszy i natychmiast wycofuje transakcję (odpowiedź 200).
      const claimed = await tx.$queryRaw<{ deliveryId: string }[]>`
        INSERT INTO "public"."github_webhook_deliveries"
          ("delivery_id", "event", "action", "github_installation_id", "organization_id", "result", "received_at")
        VALUES (
          ${input.deliveryId},
          ${input.event},
          ${input.action},
          ${input.githubInstallationId},
          ${input.organizationId}::uuid,
          'PROCESSED'::"public"."GithubDeliveryResult",
          ${now}
        )
        ON CONFLICT ("delivery_id") DO UPDATE
          SET "event" = EXCLUDED."event",
              "action" = EXCLUDED."action",
              "github_installation_id" = EXCLUDED."github_installation_id",
              "organization_id" = EXCLUDED."organization_id",
              "result" = EXCLUDED."result",
              "received_at" = EXCLUDED."received_at"
          WHERE "public"."github_webhook_deliveries"."result" = 'FAILED'::"public"."GithubDeliveryResult"
        RETURNING "delivery_id" AS "deliveryId"
      `;
      if (claimed.length === 0) {
        throw new DuplicateDeliverySignal();
      }

      const installation = await tx.githubInstallation.findUnique({
        where: { githubInstallationId: input.githubInstallationId },
        select: { id: true, organizationId: true, githubInstallationId: true, suspendedAt: true },
      });

      let result: GithubHandledResult = "IGNORED";
      if (installation) {
        if (installation.suspendedAt !== null && input.event !== "installation") {
          result = "IGNORED";
        } else if (input.event === "installation") {
          result = await handleInstallationEvent(tx, installation, input.action, input.payload, now);
        } else if (input.event === "installation_repositories") {
          result = await handleInstallationRepositoriesEvent(tx, installation, input.action, input.payload, now);
        } else if (input.event === "pull_request") {
          result = await handlePullRequestEvent(tx, installation, input.action, input.payload, now, {
            syncLinksAndAutomate: true,
          });
        } else if (input.event === "pull_request_review") {
          result = await handlePullRequestEvent(tx, installation, input.action, input.payload, now, {
            syncLinksAndAutomate: false,
          });
        }
      }

      if (result === "IGNORED") {
        await tx.githubWebhookDelivery.update({
          where: { deliveryId: input.deliveryId },
          data: { result: "IGNORED" },
        });
      }

      return result;
    });
  } catch (error) {
    if (error instanceof DuplicateDeliverySignal || isDeliveryPrimaryKeyViolation(error)) {
      return "IGNORED";
    }
    throw error;
  }
}

// ── Magazyn tras `/api/v1` (zawsze przez `withUser` i RLS) ───────────────────

export async function listGithubInstallations(actor: Actor): Promise<GithubInstallation[]> {
  return withUser(getDb(), actor, async (tx) => {
    const rows = await tx.githubInstallation.findMany({
      include: {
        repositories: {
          select: { id: true, fullName: true },
          orderBy: [{ fullName: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

    return rows.map((row) => ({
      id: row.id,
      githubInstallationId: Number(row.githubInstallationId),
      accountLogin: row.accountLogin,
      accountType: row.accountType,
      repositorySelection: row.repositorySelection,
      connectedByAccountId: row.connectedByAccountId,
      createdAt: row.createdAt.toISOString(),
      suspendedAt: row.suspendedAt ? row.suspendedAt.toISOString() : null,
      repositories: row.repositories.map((repo) => ({
        id: repo.id,
        fullName: repo.fullName,
      })),
    }));
  });
}

export interface SaveConnectedGithubInstallationInput {
  readonly githubInstallationId: bigint;
  readonly accountLogin: string;
  readonly accountType: GithubAccountType;
  readonly repositorySelection: GithubRepositorySelection;
  readonly suspendedAt: Date | null;
  readonly repositories: readonly { readonly id: number; readonly full_name: string }[];
  readonly now?: Date;
}

export type SaveConnectedGithubInstallationResult =
  { readonly status: "SAVED"; readonly installationId: string } | { readonly status: "TAKEN" };

/**
 * Zapisuje albo odświeża połączoną instalację aplikacji GitHub wraz z trasą i pełną listą repozytoriów
 * w jednej transakcji `withUser` (RLS dla tabel firmowych). Jeśli ta instalacja należy już do innej firmy,
 * zwraca `TAKEN` bez żadnych zapisów.
 */
export async function saveConnectedGithubInstallation(
  actor: Actor,
  input: SaveConnectedGithubInstallationInput,
): Promise<SaveConnectedGithubInstallationResult> {
  const now = input.now ?? new Date();
  return withUser(getDb(), actor, async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        hashtextextended('kivotasks:github-installation:' || ${input.githubInstallationId.toString()}, 0)
      )
    `;

    const existingRoutes = await tx.$queryRaw<{ organizationId: string }[]>`
      SELECT "organization_id"::text AS "organizationId"
      FROM "public"."github_installation_routes"
      WHERE "github_installation_id" = ${input.githubInstallationId}
      FOR UPDATE
    `;
    const existingRoute = existingRoutes[0];
    if (existingRoute && existingRoute.organizationId !== actor.organizationId) {
      return { status: "TAKEN" as const };
    }

    const installation = await tx.githubInstallation.upsert({
      where: { githubInstallationId: input.githubInstallationId },
      create: {
        id: uuidv7(now.getTime()),
        organizationId: actor.organizationId,
        githubInstallationId: input.githubInstallationId,
        accountLogin: input.accountLogin,
        accountType: input.accountType,
        repositorySelection: input.repositorySelection,
        connectedByAccountId: actor.accountId,
        suspendedAt: input.suspendedAt,
      },
      update: {
        accountLogin: input.accountLogin,
        accountType: input.accountType,
        repositorySelection: input.repositorySelection,
        suspendedAt: input.suspendedAt,
      },
      select: {
        id: true,
        organizationId: true,
        githubInstallationId: true,
        suspendedAt: true,
      },
    });

    await tx.githubInstallationRoute.upsert({
      where: { githubInstallationId: input.githubInstallationId },
      create: {
        githubInstallationId: input.githubInstallationId,
        organizationId: actor.organizationId,
      },
      update: {},
    });

    await upsertRepositories(tx, installation, input.repositories, now);

    const keptRepoIds: bigint[] = [];
    for (const rawRepo of input.repositories) {
      const parsed = parseWebhookRepository(rawRepo);
      if (parsed) {
        keptRepoIds.push(parsed.githubRepositoryId);
      }
    }

    if (keptRepoIds.length === 0) {
      await tx.githubRepository.deleteMany({
        where: { installationId: installation.id },
      });
    } else {
      await tx.githubRepository.deleteMany({
        where: {
          installationId: installation.id,
          githubRepositoryId: { notIn: keptRepoIds },
        },
      });
    }

    return { status: "SAVED" as const, installationId: installation.id };
  });
}

export async function deleteGithubInstallation(actor: Actor, installationId: string): Promise<bigint | null> {
  return withUser(getDb(), actor, async (tx) => {
    const existing = await tx.githubInstallation.findUnique({
      where: { id: installationId },
      select: { githubInstallationId: true },
    });
    if (!existing) return null;

    const deleted = await tx.githubInstallation.deleteMany({
      where: { id: installationId },
    });
    return deleted.count > 0 ? existing.githubInstallationId : null;
  });
}

async function readTeamGithubAutomationInTx(tx: Tx, teamId: string): Promise<TeamGithubAutomation | null> {
  const team = await tx.team.findFirst({
    where: { id: teamId, archivedAt: null },
    select: { id: true },
  });
  if (!team) return null;

  const activeStates = await tx.workflowState.findMany({
    where: { teamId, archivedAt: null },
    select: { id: true, name: true, category: true, position: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  const configuredRows = await tx.teamGithubAutomation.findMany({
    where: { teamId },
    select: { event: true, stateId: true },
  });

  return {
    teamId,
    rules: resolveTeamGithubAutomationRules(activeStates, configuredRows),
  };
}

export async function getTeamGithubAutomation(actor: Actor, teamId: string): Promise<TeamGithubAutomation | null> {
  return withUser(getDb(), actor, (tx) => readTeamGithubAutomationInTx(tx, teamId));
}

export async function updateTeamGithubAutomation(
  actor: Actor,
  teamId: string,
  rules: UpdateTeamGithubAutomationInput["rules"],
): Promise<TeamGithubAutomation | null> {
  return withUser(getDb(), actor, async (tx) => {
    const lockedTeam = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id"
      FROM "public"."teams"
      WHERE "id" = ${teamId}::uuid AND "archived_at" IS NULL
      FOR UPDATE
    `;
    if (lockedTeam.length === 0) return null;

    const requestedStateIds = [
      ...new Set(rules.filter((rule) => rule.mode === "STATE" && rule.stateId).map((rule) => rule.stateId!)),
    ];

    if (requestedStateIds.length > 0) {
      const states = await tx.$queryRaw<{ id: string; category: WorkflowStateCategory }[]>`
        SELECT "id"::text AS "id", "category"::text AS "category"
        FROM "public"."workflow_states"
        WHERE "id" = ANY(${requestedStateIds}::uuid[])
          AND "team_id" = ${teamId}::uuid
          AND "archived_at" IS NULL
        FOR SHARE
      `;
      const stateById = new Map(states.map((state) => [state.id, state]));

      for (const rule of rules) {
        if (rule.mode !== "STATE") continue;
        const found = rule.stateId ? stateById.get(rule.stateId) : undefined;
        if (!found || !isAutomationAllowedCategory(found.category)) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            {
              field: "rules",
              message:
                "Wybrany status musi być aktywnym statusem zespołu z kategorii Backlog, Do zrobienia, W toku albo Zrobione",
            },
          ]);
        }
      }
    }

    for (const rule of rules) {
      if (rule.mode === "DEFAULT") {
        await tx.teamGithubAutomation.deleteMany({
          where: { teamId, event: rule.event },
        });
      } else if (rule.mode === "NONE") {
        await tx.teamGithubAutomation.upsert({
          where: { teamId_event: { teamId, event: rule.event } },
          create: {
            organizationId: actor.organizationId,
            teamId,
            event: rule.event,
            stateId: null,
          },
          update: {
            stateId: null,
          },
        });
      } else {
        await tx.teamGithubAutomation.upsert({
          where: { teamId_event: { teamId, event: rule.event } },
          create: {
            organizationId: actor.organizationId,
            teamId,
            event: rule.event,
            stateId: rule.stateId!,
          },
          update: {
            stateId: rule.stateId!,
          },
        });
      }
    }

    return readTeamGithubAutomationInTx(tx, teamId);
  });
}

async function lockWritableIssue(tx: Tx, issueId: string): Promise<{ id: string; teamId: string } | null> {
  const rows = await tx.$queryRaw<{ id: string; teamId: string; archivedAt: Date | null }[]>`
    SELECT i."id"::text AS "id", i."team_id"::text AS "teamId", i."archived_at" AS "archivedAt"
    FROM "public"."issues" i
    JOIN "public"."teams" t ON t."id" = i."team_id"
    WHERE i."id" = ${issueId}::uuid AND i."deleted_at" IS NULL AND t."archived_at" IS NULL
    FOR SHARE OF i
  `;
  const row = rows[0];
  if (!row) return null;
  assertIssueNotArchived(row);
  return { id: row.id, teamId: row.teamId };
}

interface StoredPullRequestRow {
  readonly id: string;
  readonly repositoryFullName: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: GithubPullRequestState;
  readonly headBranch: string;
  readonly authorLogin: string | null;
  readonly mergedAt: Date | null;
  readonly githubUpdatedAt: Date;
}

function serializeIssuePullRequest(
  pr: StoredPullRequestRow,
  kind: GithubLinkKind,
  source: GithubLinkSource,
): IssuePullRequest {
  return {
    id: pr.id,
    repository: pr.repositoryFullName,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    headBranch: pr.headBranch,
    authorLogin: pr.authorLogin,
    kind,
    source,
    mergedAt: pr.mergedAt ? pr.mergedAt.toISOString() : null,
    updatedAt: pr.githubUpdatedAt.toISOString(),
  };
}

export interface LinkIssuePullRequestResult {
  readonly created: boolean;
  readonly pullRequest: IssuePullRequest;
}

export type TryLinkExistingPullRequestOutcome =
  | { readonly kind: "issue_not_found" }
  | { readonly kind: "linked"; readonly result: LinkIssuePullRequestResult }
  | { readonly kind: "repository_not_connected" }
  | {
      readonly kind: "missing_pr";
      readonly repository: {
        readonly id: string;
        readonly fullName: string;
        readonly githubInstallationId: bigint;
      };
    };

async function insertManualIssuePullRequestLink(
  tx: Tx,
  actor: Actor,
  issue: { readonly id: string; readonly teamId: string },
  pr: StoredPullRequestRow,
  now: Date,
): Promise<LinkIssuePullRequestResult> {
  const inserted = await tx.$queryRaw<{ issueId: string }[]>`
    INSERT INTO "public"."issue_pull_requests"
      ("organization_id", "issue_id", "pull_request_id", "kind", "source", "created_by_account_id", "created_at")
    VALUES (
      ${actor.organizationId}::uuid,
      ${issue.id}::uuid,
      ${pr.id}::uuid,
      'REFERENCES'::"public"."GithubLinkKind",
      'MANUAL'::"public"."GithubLinkSource",
      ${actor.accountId}::uuid,
      ${now}
    )
    ON CONFLICT ("issue_id", "pull_request_id") DO NOTHING
    RETURNING "issue_id"::text AS "issueId"
  `;

  if (inserted.length > 0) {
    await insertIssueEvents(tx, [
      {
        organizationId: actor.organizationId,
        teamId: issue.teamId,
        issueId: issue.id,
        actorAccountId: actor.accountId,
        type: "PULL_REQUEST_LINKED",
        before: null,
        after: {
          pullRequestId: pr.id,
          repository: pr.repositoryFullName,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          kind: "REFERENCES",
          source: "MANUAL",
          linkSource: "MANUAL",
        },
        createdAt: now,
      },
    ]);
    return { created: true, pullRequest: serializeIssuePullRequest(pr, "REFERENCES", "MANUAL") };
  }

  const existing = await tx.issuePullRequest.findUnique({
    where: { issueId_pullRequestId: { issueId: issue.id, pullRequestId: pr.id } },
    select: { kind: true, source: true },
  });
  return {
    created: false,
    pullRequest: serializeIssuePullRequest(pr, existing?.kind ?? "REFERENCES", existing?.source ?? "MANUAL"),
  };
}

export async function tryLinkExistingIssuePullRequest(
  actor: Actor,
  issueId: string,
  parsedUrl: ParsedGithubPullRequestUrl,
): Promise<TryLinkExistingPullRequestOutcome> {
  return withUser(getDb(), actor, async (tx) => {
    const issue = await lockWritableIssue(tx, issueId);
    if (!issue) return { kind: "issue_not_found" as const };

    const fullNameLower = parsedUrl.fullName.toLowerCase();
    const prRows = await tx.$queryRaw<StoredPullRequestRow[]>`
      SELECT pr."id"::text AS "id",
             r."full_name" AS "repositoryFullName",
             pr."number",
             pr."title",
             pr."url",
             pr."state"::text AS "state",
             pr."head_branch" AS "headBranch",
             pr."author_login" AS "authorLogin",
             pr."merged_at" AS "mergedAt",
             pr."github_updated_at" AS "githubUpdatedAt"
      FROM "public"."github_pull_requests" pr
      JOIN "public"."github_repositories" r ON r."id" = pr."repository_id"
      JOIN "public"."github_installations" inst ON inst."id" = r."installation_id"
      WHERE lower(r."full_name") = ${fullNameLower}
        AND pr."number" = ${parsedUrl.number}
      ORDER BY pr."github_updated_at" DESC, pr."id" DESC
      LIMIT 1
    `;
    const pr = prRows[0];
    if (pr) {
      const result = await insertManualIssuePullRequestLink(tx, actor, issue, pr, new Date());
      return { kind: "linked" as const, result };
    }

    const repoRows = await tx.$queryRaw<{ id: string; fullName: string; githubInstallationId: bigint }[]>`
      SELECT r."id"::text AS "id",
             r."full_name" AS "fullName",
             inst."github_installation_id" AS "githubInstallationId"
      FROM "public"."github_repositories" r
      JOIN "public"."github_installations" inst ON inst."id" = r."installation_id"
      WHERE lower(r."full_name") = ${fullNameLower}
      ORDER BY (inst."suspended_at" IS NOT NULL) ASC, inst."created_at" DESC, r."id" DESC
      LIMIT 1
    `;
    const repo = repoRows[0];
    if (!repo) {
      return { kind: "repository_not_connected" as const };
    }

    return { kind: "missing_pr" as const, repository: repo };
  });
}

export async function storeAndLinkManualPullRequest(
  actor: Actor,
  issueId: string,
  repositoryId: string,
  pr: ParsedWebhookPullRequest,
): Promise<
  | { readonly kind: "issue_not_found" }
  | { readonly kind: "repository_not_connected" }
  | { readonly kind: "linked"; readonly result: LinkIssuePullRequestResult }
> {
  return withUser(getDb(), actor, async (tx) => {
    const issue = await lockWritableIssue(tx, issueId);
    if (!issue) return { kind: "issue_not_found" as const };

    const repo = await tx.githubRepository.findUnique({
      where: { id: repositoryId },
      select: { id: true, fullName: true },
    });
    if (!repo) {
      return { kind: "repository_not_connected" as const };
    }

    const now = new Date();
    const { pullRequest } = await upsertGithubPullRequest(tx, {
      organizationId: actor.organizationId,
      resolveRepository: async () => repo,
      pr,
      now,
    });
    const result = await insertManualIssuePullRequestLink(tx, actor, issue, pullRequest, now);
    return { kind: "linked" as const, result };
  });
}

export async function unlinkIssuePullRequest(
  actor: Actor,
  issueId: string,
  pullRequestId: string,
): Promise<"deleted" | "issue_not_found" | "link_not_found"> {
  return withUser(getDb(), actor, async (tx) => {
    const issue = await lockWritableIssue(tx, issueId);
    if (!issue) return "issue_not_found";

    const link = await tx.issuePullRequest.findUnique({
      where: { issueId_pullRequestId: { issueId: issue.id, pullRequestId } },
      include: {
        pullRequest: {
          include: {
            repository: { select: { fullName: true } },
          },
        },
      },
    });
    if (!link) return "link_not_found";

    if (link.source !== "MANUAL") {
      throw new ApiFailure(422, "VALIDATION_FAILED", AUTOMATIC_LINK_DELETE_MESSAGE);
    }

    await tx.issuePullRequest.delete({
      where: { issueId_pullRequestId: { issueId: issue.id, pullRequestId } },
    });

    await insertIssueEvents(tx, [
      {
        organizationId: actor.organizationId,
        teamId: issue.teamId,
        issueId: issue.id,
        actorAccountId: actor.accountId,
        type: "PULL_REQUEST_UNLINKED",
        before: {
          pullRequestId: link.pullRequest.id,
          repository: link.pullRequest.repository.fullName,
          number: link.pullRequest.number,
          title: link.pullRequest.title,
          url: link.pullRequest.url,
          kind: link.kind,
          source: "MANUAL",
          linkSource: "MANUAL",
        },
        after: null,
        createdAt: new Date(),
      },
    ]);

    return "deleted";
  });
}
