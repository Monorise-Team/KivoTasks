import "server-only";
import type {
  ColorToken,
  PaginatedResult,
  ProjectHealth,
  ProjectMilestone,
  ProjectProgress,
  ProjectStatus,
  ProjectTeamSummary,
  ProjectTimelineMilestone,
} from "@kivotasks/contracts";
import { Prisma, uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { encodeTimeIdCursor, type TimeIdCursorPayload } from "./collaboration-helpers";
import { getDb } from "./db";
import { formatDateOnly, parseDateOnly } from "./issue-helpers";
import type { IssueReadScope } from "./permissions";
import { computeProjectProgress, computeProjectStatusTimestamps } from "./project-helpers";

const ARCHIVED_PROJECT_READONLY_MESSAGE =
  "Zarchiwizowany projekt jest tylko do odczytu; najpierw przywróć go z archiwum";

/**
 * Transakcyjna blokada doradcza serializująca przypisywanie zadań do projektu/kamieni (`SHARE`)
 * z archiwizacją projektu, odpinaniem zespołów oraz usuwaniem kamieni milowych (`EXCLUSIVE`).
 */
export async function lockProjectIssues(tx: Tx, projectId: string, mode: "SHARE" | "EXCLUSIVE"): Promise<void> {
  if (mode === "SHARE") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('project_issues:' || ${projectId}::uuid::text, 0))`;
  } else {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('project_issues:' || ${projectId}::uuid::text, 0))`;
  }
}

export interface RawProjectUpdate {
  id: string;
  projectId: string;
  authorAccountId: string;
  health: ProjectHealth;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

export interface RawProjectSummary {
  id: string;
  name: string;
  color: ColorToken;
  status: ProjectStatus;
  leadAccountId: string | null;
  teams: ProjectTeamSummary[];
  startDate: string | null;
  targetDate: string | null;
  startedAt: string | null;
  completedAt: string | null;
  canceledAt: string | null;
  archivedAt: string | null;
  sortOrder: number;
  progress: ProjectProgress;
  milestones?: ProjectTimelineMilestone[];
  createdAt: string;
  updatedAt: string;
}

export interface RawProjectDetail extends RawProjectSummary {
  description: string | null;
  memberAccountIds: string[];
  milestones: ProjectMilestone[];
  latestUpdate: RawProjectUpdate | null;
  creatorAccountId: string;
}

export interface ProjectLocation {
  id: string;
  organizationId: string;
  status: ProjectStatus;
  leadAccountId: string | null;
  startDate: string | null;
  targetDate: string | null;
  archivedAt: string | null;
  teamIds: string[];
  memberAccountIds: string[];
}

export interface ProjectUpdateLocation {
  id: string;
  projectId: string;
  authorAccountId: string;
  deletedAt: string | null;
}

export interface LockedProjectAuthContext {
  id: string;
  leadAccountId: string | null;
  archivedAt: string | null;
  teamIds: string[];
  memberAccountIds: string[];
}

export interface LockedProjectUpdateContext {
  id: string;
  projectId: string;
  authorAccountId: string;
}

export type ProjectVisibilityAuthorizer = (locked: Pick<LockedProjectAuthContext, "id" | "teamIds">) => void;
export type ProjectMutationAuthorizer = (locked: LockedProjectAuthContext) => void;
export type ProjectUpdateMutationAuthorizer = (
  locked: LockedProjectAuthContext,
  update: LockedProjectUpdateContext | null,
) => void;

export interface ListProjectsStoreParams {
  readScope: IssueReadScope;
  sharedWithMe?: boolean;
  status?: ProjectStatus;
  teamId?: string;
  includeArchived: boolean;
  includeMilestones?: boolean;
}

export interface CreateProjectStoreInput {
  name: string;
  description: string | null;
  color: ColorToken;
  status: ProjectStatus;
  leadAccountId: string | null;
  startDate: string | null;
  targetDate: string | null;
  teamIds: string[];
  memberAccountIds: string[];
}

export interface UpdateProjectStoreInput {
  name?: string;
  description?: string | null;
  color?: ColorToken;
  status?: ProjectStatus;
  leadAccountId?: string | null;
  startDate?: string | null;
  targetDate?: string | null;
  sortOrder?: number;
  teamIds?: string[];
  archived?: boolean;
}

export interface CreateProjectMilestoneStoreInput {
  projectId: string;
  name: string;
  description: string | null;
  targetDate: string | null;
  sortOrder?: number;
}

export interface UpdateProjectMilestoneStoreInput {
  name?: string;
  description?: string | null;
  targetDate?: string | null;
  sortOrder?: number;
}

export interface ListProjectUpdatesStoreParams {
  projectId: string;
  limit: number;
  cursor?: TimeIdCursorPayload;
}

interface RawProjectRow {
  id: string;
  name: string;
  description: string | null;
  color: string;
  status: ProjectStatus;
  leadAccountId: string | null;
  startDate: Date | null;
  targetDate: Date | null;
  sortOrder: number;
  creatorAccountId: string;
  startedAt: Date | null;
  completedAt: Date | null;
  canceledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

interface RawProjectUpdateRow {
  id: string;
  projectId: string;
  authorAccountId: string;
  health: ProjectHealth;
  body: string;
  createdAt: Date;
  editedAt: Date | null;
}

const ZERO_PROGRESS: ProjectProgress = { total: 0, completed: 0, canceled: 0, percent: 0 };

function serializeRawUpdate(row: RawProjectUpdateRow): RawProjectUpdate {
  return {
    id: row.id,
    projectId: row.projectId,
    authorAccountId: row.authorAccountId,
    health: row.health,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
  };
}

/**
 * Zlicza postęp wielu projektów jednym zgrupowanym zapytaniem SQL po wszystkich nieusuniętych zadaniach
 * (z poszanowaniem RLS firmy, niezależnie od uprawnień do poszczególnych zespołów).
 */
async function loadProjectProgressMap(tx: Tx, projectIds: readonly string[]): Promise<Map<string, ProjectProgress>> {
  const result = new Map<string, ProjectProgress>();
  if (projectIds.length === 0) return result;

  const rows = await tx.$queryRaw<{ projectId: string; total: number; completed: number; canceled: number }[]>`
    SELECT i."project_id"::text AS "projectId",
           COUNT(*)::int AS "total",
           COUNT(*) FILTER (WHERE s."category" = 'COMPLETED'::"public"."WorkflowStateCategory")::int AS "completed",
           COUNT(*) FILTER (WHERE s."category" = 'CANCELED'::"public"."WorkflowStateCategory")::int AS "canceled"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."project_id" = ANY(${[...projectIds]}::uuid[])
      AND i."deleted_at" IS NULL
      AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
    GROUP BY i."project_id"
  `;

  for (const row of rows) {
    result.set(row.projectId, computeProjectProgress(row));
  }
  return result;
}

/**
 * Zlicza postęp całego projektu i wszystkich jego kamieni milowych w jednym zgrupowanym zapytaniu SQL
 * po wszystkich nieusuniętych zadaniach (z poszanowaniem RLS firmy).
 */
async function loadProjectAndMilestonesProgress(
  tx: Tx,
  projectId: string,
): Promise<{ projectProgress: ProjectProgress; milestoneProgress: Map<string, ProjectProgress> }> {
  const rows = await tx.$queryRaw<{ milestoneId: string | null; total: number; completed: number; canceled: number }[]>`
    SELECT i."project_milestone_id"::text AS "milestoneId",
           COUNT(*)::int AS "total",
           COUNT(*) FILTER (WHERE s."category" = 'COMPLETED'::"public"."WorkflowStateCategory")::int AS "completed",
           COUNT(*) FILTER (WHERE s."category" = 'CANCELED'::"public"."WorkflowStateCategory")::int AS "canceled"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."project_id" = ${projectId}::uuid
      AND i."deleted_at" IS NULL
      AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
    GROUP BY i."project_milestone_id"
  `;

  let projectTotal = 0;
  let projectCompleted = 0;
  let projectCanceled = 0;
  const milestoneProgress = new Map<string, ProjectProgress>();

  for (const row of rows) {
    projectTotal += row.total;
    projectCompleted += row.completed;
    projectCanceled += row.canceled;
    if (row.milestoneId !== null) {
      milestoneProgress.set(row.milestoneId, computeProjectProgress(row));
    }
  }

  return {
    projectProgress: computeProjectProgress({
      total: projectTotal,
      completed: projectCompleted,
      canceled: projectCanceled,
    }),
    milestoneProgress,
  };
}

async function loadTeamsByProject(tx: Tx, projectIds: readonly string[]): Promise<Map<string, ProjectTeamSummary[]>> {
  const result = new Map<string, ProjectTeamSummary[]>();
  if (projectIds.length === 0) return result;

  const rows = await tx.$queryRaw<{ projectId: string; id: string; key: string; name: string }[]>`
    SELECT pt."project_id"::text AS "projectId",
           t."id"::text AS "id",
           t."key",
           t."name"
    FROM "public"."project_teams" pt
    JOIN "public"."teams" t ON t."id" = pt."team_id"
    WHERE pt."project_id" = ANY(${[...projectIds]}::uuid[])
    ORDER BY t."name" ASC, t."key" ASC, t."id" ASC
  `;

  for (const row of rows) {
    const list = result.get(row.projectId);
    const summary: ProjectTeamSummary = { id: row.id, key: row.key, name: row.name };
    if (list) list.push(summary);
    else result.set(row.projectId, [summary]);
  }
  return result;
}

async function loadTimelineMilestonesByProject(
  tx: Tx,
  projectIds: readonly string[],
): Promise<Map<string, ProjectTimelineMilestone[]>> {
  const result = new Map<string, ProjectTimelineMilestone[]>();
  if (projectIds.length === 0) return result;

  const rows = await tx.$queryRaw<{ projectId: string; id: string; name: string; targetDate: Date | null }[]>`
    SELECT "project_id"::text AS "projectId",
           "id"::text AS "id",
           "name",
           "target_date" AS "targetDate"
    FROM "public"."project_milestones"
    WHERE "project_id" = ANY(${[...projectIds]}::uuid[])
    ORDER BY "sort_order" ASC, "created_at" ASC, "id" ASC
  `;

  for (const row of rows) {
    const milestone: ProjectTimelineMilestone = {
      id: row.id,
      name: row.name,
      targetDate: formatDateOnly(row.targetDate),
    };
    const list = result.get(row.projectId);
    if (list) list.push(milestone);
    else result.set(row.projectId, [milestone]);
  }
  return result;
}

async function lockActiveTeams(tx: Tx, teamIds: readonly string[]): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id"
    FROM "public"."teams"
    WHERE "id" = ANY(${[...teamIds]}::uuid[])
      AND "archived_at" IS NULL
    ORDER BY "id" ASC
    FOR SHARE
  `;
  return rows.map((row) => row.id);
}

async function lockExistingTeams(tx: Tx, teamIds: readonly string[]): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id"
    FROM "public"."teams"
    WHERE "id" = ANY(${[...teamIds]}::uuid[])
    ORDER BY "id" ASC
    FOR SHARE
  `;
  return rows.map((row) => row.id);
}

async function loadLockedProjectAuthContext(tx: Tx, project: RawProjectRow): Promise<LockedProjectAuthContext> {
  const teamRows = await tx.projectTeam.findMany({
    where: { projectId: project.id },
    select: { teamId: true },
  });
  const memberRows = await tx.projectMember.findMany({
    where: { projectId: project.id },
    select: { accountId: true },
  });
  return {
    id: project.id,
    leadAccountId: project.leadAccountId,
    archivedAt: project.archivedAt ? project.archivedAt.toISOString() : null,
    teamIds: teamRows.map((row) => row.teamId),
    memberAccountIds: memberRows.map((row) => row.accountId),
  };
}

async function lockProjectRow(tx: Tx, projectId: string, mode: "SHARE" | "UPDATE"): Promise<RawProjectRow | null> {
  const lock = mode === "SHARE" ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`;
  const rows = await tx.$queryRaw<RawProjectRow[]>`
    SELECT "id"::text AS "id",
           "name",
           "description",
           "color",
           "status"::text AS "status",
           "lead_account_id"::text AS "leadAccountId",
           "start_date" AS "startDate",
           "target_date" AS "targetDate",
           "sort_order" AS "sortOrder",
           "creator_account_id"::text AS "creatorAccountId",
           "started_at" AS "startedAt",
           "completed_at" AS "completedAt",
           "canceled_at" AS "canceledAt",
           "created_at" AS "createdAt",
           "updated_at" AS "updatedAt",
           "archived_at" AS "archivedAt"
    FROM "public"."projects"
    WHERE "id" = ${projectId}::uuid
    ${lock}
  `;
  return rows[0] ?? null;
}

async function hydrateProjectDetail(
  tx: Tx,
  projectId: string,
  authorize?: ProjectVisibilityAuthorizer,
): Promise<RawProjectDetail | null> {
  const rows = await tx.$queryRaw<RawProjectRow[]>`
    SELECT "id"::text AS "id",
           "name",
           "description",
           "color",
           "status"::text AS "status",
           "lead_account_id"::text AS "leadAccountId",
           "start_date" AS "startDate",
           "target_date" AS "targetDate",
           "sort_order" AS "sortOrder",
           "creator_account_id"::text AS "creatorAccountId",
           "started_at" AS "startedAt",
           "completed_at" AS "completedAt",
           "canceled_at" AS "canceledAt",
           "created_at" AS "createdAt",
           "updated_at" AS "updatedAt",
           "archived_at" AS "archivedAt"
    FROM "public"."projects"
    WHERE "id" = ${projectId}::uuid
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;

  // Zapytania w jednej transakcji idą po kolei: równoległe zapytania na jednym połączeniu pg odradza (pg@9 ich nie obsłuży)
  const teamsMap = await loadTeamsByProject(tx, [projectId]);
  const teams = teamsMap.get(row.id) ?? [];
  authorize?.({ id: row.id, teamIds: teams.map((t) => t.id) });
  const memberRows = await tx.$queryRaw<{ accountId: string }[]>`
      SELECT "account_id"::text AS "accountId"
      FROM "public"."project_members"
      WHERE "project_id" = ${projectId}::uuid
      ORDER BY "created_at" ASC, "account_id" ASC
    `;
  const milestoneRows = await tx.$queryRaw<
    {
      id: string;
      projectId: string;
      name: string;
      description: string | null;
      targetDate: Date | null;
      sortOrder: number;
    }[]
  >`
      SELECT "id"::text AS "id",
             "project_id"::text AS "projectId",
             "name",
             "description",
             "target_date" AS "targetDate",
             "sort_order" AS "sortOrder"
      FROM "public"."project_milestones"
      WHERE "project_id" = ${projectId}::uuid
      ORDER BY "sort_order" ASC, "created_at" ASC, "id" ASC
    `;
  const progressBundle = await loadProjectAndMilestonesProgress(tx, projectId);
  const latestUpdateRows = await tx.$queryRaw<RawProjectUpdateRow[]>`
      SELECT "id"::text AS "id",
             "project_id"::text AS "projectId",
             "author_account_id"::text AS "authorAccountId",
             "health"::text AS "health",
             "body",
             "created_at" AS "createdAt",
             "edited_at" AS "editedAt"
      FROM "public"."project_updates"
      WHERE "project_id" = ${projectId}::uuid
        AND "deleted_at" IS NULL
      ORDER BY "created_at" DESC, "id" DESC
      LIMIT 1
    `;

  const milestones: ProjectMilestone[] = milestoneRows.map((m) => ({
    id: m.id,
    projectId: m.projectId,
    name: m.name,
    description: m.description,
    targetDate: formatDateOnly(m.targetDate),
    sortOrder: m.sortOrder,
    progress: progressBundle.milestoneProgress.get(m.id) ?? ZERO_PROGRESS,
  }));

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: row.color as ColorToken,
    status: row.status,
    leadAccountId: row.leadAccountId,
    teams,
    memberAccountIds: memberRows.map((m) => m.accountId),
    milestones,
    latestUpdate: latestUpdateRows[0] ? serializeRawUpdate(latestUpdateRows[0]) : null,
    creatorAccountId: row.creatorAccountId,
    startDate: formatDateOnly(row.startDate),
    targetDate: formatDateOnly(row.targetDate),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    sortOrder: row.sortOrder,
    progress: progressBundle.projectProgress,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRawProjectSummary(
  row: RawProjectRow,
  teamsMap: ReadonlyMap<string, ProjectTeamSummary[]>,
  progressMap: ReadonlyMap<string, ProjectProgress>,
  milestonesMap?: ReadonlyMap<string, ProjectTimelineMilestone[]>,
): RawProjectSummary {
  const summary: RawProjectSummary = {
    id: row.id,
    name: row.name,
    color: row.color as ColorToken,
    status: row.status,
    leadAccountId: row.leadAccountId,
    teams: teamsMap.get(row.id) ?? [],
    startDate: formatDateOnly(row.startDate),
    targetDate: formatDateOnly(row.targetDate),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    sortOrder: row.sortOrder,
    progress: progressMap.get(row.id) ?? ZERO_PROGRESS,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (milestonesMap !== undefined) {
    summary.milestones = milestonesMap.get(row.id) ?? [];
  }
  return summary;
}

/**
 * Ładuje podsumowania projektów po identyfikatorach w bieżącej transakcji RLS (`withUser`),
 * wykorzystując wspólne zapytania o zespoły i postęp projektów.
 */
export async function loadRawProjectSummariesByIds(
  tx: Tx,
  projectIds: readonly string[],
  options: { includeArchived?: boolean } = {},
): Promise<Map<string, RawProjectSummary>> {
  const result = new Map<string, RawProjectSummary>();
  if (projectIds.length === 0) return result;

  const uniqueIds = [...new Set(projectIds)];
  const archivedFilter = options.includeArchived ? Prisma.empty : Prisma.sql`AND p."archived_at" IS NULL`;

  const rows = await tx.$queryRaw<RawProjectRow[]>`
    SELECT p."id"::text AS "id",
           p."name",
           p."description",
           p."color",
           p."status"::text AS "status",
           p."lead_account_id"::text AS "leadAccountId",
           p."start_date" AS "startDate",
           p."target_date" AS "targetDate",
           p."sort_order" AS "sortOrder",
           p."creator_account_id"::text AS "creatorAccountId",
           p."started_at" AS "startedAt",
           p."completed_at" AS "completedAt",
           p."canceled_at" AS "canceledAt",
           p."created_at" AS "createdAt",
           p."updated_at" AS "updatedAt",
           p."archived_at" AS "archivedAt"
    FROM "public"."projects" p
    WHERE p."id" = ANY(${uniqueIds}::uuid[])
      ${archivedFilter}
  `;

  if (rows.length === 0) return result;
  const foundIds = rows.map((row) => row.id);
  const teamsMap = await loadTeamsByProject(tx, foundIds);
  const progressMap = await loadProjectProgressMap(tx, foundIds);

  for (const row of rows) {
    result.set(row.id, toRawProjectSummary(row, teamsMap, progressMap));
  }
  return result;
}

/**
 * Ładuje ostatnią nieusuniętą ocenę kondycji (`health`) dla wskazanych projektów jednym zapytaniem SQL.
 */
export async function loadLatestProjectHealthMap(
  tx: Tx,
  projectIds: readonly string[],
): Promise<Map<string, ProjectHealth>> {
  const result = new Map<string, ProjectHealth>();
  if (projectIds.length === 0) return result;

  const uniqueIds = [...new Set(projectIds)];
  const rows = await tx.$queryRaw<{ projectId: string; health: ProjectHealth }[]>`
    SELECT DISTINCT ON ("project_id")
           "project_id"::text AS "projectId",
           "health"::text AS "health"
    FROM "public"."project_updates"
    WHERE "project_id" = ANY(${uniqueIds}::uuid[])
      AND "deleted_at" IS NULL
    ORDER BY "project_id" ASC, "created_at" DESC, "id" DESC
  `;

  for (const row of rows) {
    result.set(row.projectId, row.health);
  }
  return result;
}

export const prismaProjectsStore = {
  async listProjects(actor: Actor, params: ListProjectsStoreParams): Promise<RawProjectSummary[]> {
    const { teams, guestProjectIds } = params.readScope;
    if (params.sharedWithMe) {
      if (teams === "ALL" || guestProjectIds.length === 0) {
        return [];
      }
    } else if (teams !== "ALL" && teams.length === 0 && guestProjectIds.length === 0) {
      return [];
    }

    return withUser(getDb(), actor, async (tx) => {
      const conditions: Prisma.Sql[] = [];
      if (!params.includeArchived) {
        conditions.push(Prisma.sql`p."archived_at" IS NULL`);
      }
      if (params.status) {
        conditions.push(Prisma.sql`p."status" = ${params.status}::"public"."ProjectStatus"`);
      }
      if (params.sharedWithMe) {
        conditions.push(Prisma.sql`p."id" = ANY(${[...guestProjectIds]}::uuid[])`);
        if (teams !== "ALL" && teams.length > 0) {
          conditions.push(
            Prisma.sql`NOT EXISTS (
              SELECT 1 FROM "public"."project_teams" pt
              WHERE pt."project_id" = p."id"
                AND pt."team_id" = ANY(${[...teams]}::uuid[])
            )`,
          );
        }
      } else if (teams !== "ALL") {
        const visibilityClauses: Prisma.Sql[] = [];
        if (teams.length > 0) {
          visibilityClauses.push(
            Prisma.sql`EXISTS (
              SELECT 1 FROM "public"."project_teams" pt
              WHERE pt."project_id" = p."id"
                AND pt."team_id" = ANY(${[...teams]}::uuid[])
            )`,
          );
        }
        if (guestProjectIds.length > 0) {
          visibilityClauses.push(Prisma.sql`p."id" = ANY(${[...guestProjectIds]}::uuid[])`);
        }
        conditions.push(
          visibilityClauses.length === 1
            ? visibilityClauses[0]!
            : Prisma.sql`(${Prisma.join(visibilityClauses, " OR ")})`,
        );
      }
      if (params.teamId) {
        conditions.push(
          Prisma.sql`EXISTS (
            SELECT 1 FROM "public"."project_teams" pt_filter
            WHERE pt_filter."project_id" = p."id"
              AND pt_filter."team_id" = ${params.teamId}::uuid
          )`,
        );
      }

      const whereSql = conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.empty;
      const rows = await tx.$queryRaw<RawProjectRow[]>`
        SELECT p."id"::text AS "id",
               p."name",
               p."description",
               p."color",
               p."status"::text AS "status",
               p."lead_account_id"::text AS "leadAccountId",
               p."start_date" AS "startDate",
               p."target_date" AS "targetDate",
               p."sort_order" AS "sortOrder",
               p."creator_account_id"::text AS "creatorAccountId",
               p."started_at" AS "startedAt",
               p."completed_at" AS "completedAt",
               p."canceled_at" AS "canceledAt",
               p."created_at" AS "createdAt",
               p."updated_at" AS "updatedAt",
               p."archived_at" AS "archivedAt"
        FROM "public"."projects" p
        ${whereSql}
        ORDER BY p."sort_order" ASC, p."name" ASC, p."id" ASC
      `;

      if (rows.length === 0) return [];
      const projectIds = rows.map((row) => row.id);
      const teamsMap = await loadTeamsByProject(tx, projectIds);
      const progressMap = await loadProjectProgressMap(tx, projectIds);
      const milestonesMap = params.includeMilestones
        ? await loadTimelineMilestonesByProject(tx, projectIds)
        : undefined;

      return rows.map((row) => toRawProjectSummary(row, teamsMap, progressMap, milestonesMap));
    });
  },

  async findProjectLocation(actor: Actor, projectId: string): Promise<ProjectLocation | null> {
    return withUser(getDb(), actor, async (tx) => {
      const row = await tx.project.findFirst({
        where: { id: projectId },
        select: {
          id: true,
          organizationId: true,
          status: true,
          leadAccountId: true,
          startDate: true,
          targetDate: true,
          archivedAt: true,
          teams: { select: { teamId: true } },
          members: { select: { accountId: true } },
        },
      });
      if (!row) return null;
      return {
        id: row.id,
        organizationId: row.organizationId,
        status: row.status,
        leadAccountId: row.leadAccountId,
        startDate: formatDateOnly(row.startDate),
        targetDate: formatDateOnly(row.targetDate),
        archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
        teamIds: row.teams.map((t) => t.teamId),
        memberAccountIds: row.members.map((m) => m.accountId),
      };
    });
  },

  async findActiveTeamIds(actor: Actor, teamIds: readonly string[]): Promise<string[]> {
    if (teamIds.length === 0) return [];
    return withUser(getDb(), actor, async (tx) => {
      const rows = await tx.team.findMany({
        where: { id: { in: [...teamIds] }, archivedAt: null },
        select: { id: true },
      });
      return rows.map((r) => r.id);
    });
  },

  async getProjectDetail(
    actor: Actor,
    projectId: string,
    authorize?: ProjectVisibilityAuthorizer,
  ): Promise<RawProjectDetail | null> {
    return withUser(getDb(), actor, (tx) => hydrateProjectDetail(tx, projectId, authorize));
  },

  async createProject(actor: Actor, input: CreateProjectStoreInput): Promise<RawProjectDetail> {
    return withUser(getDb(), actor, async (tx) => {
      const lockedTeams = await lockActiveTeams(tx, input.teamIds);
      if (lockedTeams.length !== input.teamIds.length) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          { field: "teamIds", message: "Wszystkie wybrane zespoły muszą istnieć i być aktywne" },
        ]);
      }

      const now = new Date();
      const id = uuidv7(now.getTime());
      const timestamps = computeProjectStatusTimestamps(
        input.status,
        { startedAt: null, completedAt: null, canceledAt: null },
        now,
      );

      await tx.project.create({
        data: {
          id,
          organizationId: actor.organizationId,
          name: input.name,
          description: input.description,
          color: input.color,
          status: input.status,
          leadAccountId: input.leadAccountId,
          startDate: input.startDate ? parseDateOnly(input.startDate) : null,
          targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null,
          sortOrder: 0,
          creatorAccountId: actor.accountId,
          startedAt: timestamps.startedAt,
          completedAt: timestamps.completedAt,
          canceledAt: timestamps.canceledAt,
        },
      });

      await tx.projectTeam.createMany({
        data: input.teamIds.map((teamId) => ({
          organizationId: actor.organizationId,
          projectId: id,
          teamId,
        })),
      });

      const memberIds = new Set<string>(input.memberAccountIds);
      if (input.leadAccountId) {
        memberIds.add(input.leadAccountId);
      }
      if (memberIds.size > 0) {
        await tx.projectMember.createMany({
          data: [...memberIds].map((accountId) => ({
            organizationId: actor.organizationId,
            projectId: id,
            accountId,
          })),
          skipDuplicates: true,
        });
      }

      const detail = await hydrateProjectDetail(tx, id);
      if (!detail) {
        throw new ApiFailure(500, "INTERNAL_ERROR", "Nie udało się odczytać utworzonego projektu");
      }
      return detail;
    });
  },

  async updateProject(
    actor: Actor,
    projectId: string,
    input: UpdateProjectStoreInput,
    authorize: ProjectMutationAuthorizer,
  ): Promise<RawProjectDetail | null> {
    return withUser(getDb(), actor, async (tx) => {
      if (input.archived !== undefined || input.teamIds !== undefined) {
        await lockProjectIssues(tx, projectId, "EXCLUSIVE");
      }
      const existing = await lockProjectRow(tx, projectId, "UPDATE");
      if (!existing) return null;

      const locked = await loadLockedProjectAuthContext(tx, existing);
      authorize(locked);

      const hasOtherChanges =
        input.name !== undefined ||
        input.description !== undefined ||
        input.color !== undefined ||
        input.status !== undefined ||
        input.leadAccountId !== undefined ||
        input.startDate !== undefined ||
        input.targetDate !== undefined ||
        input.sortOrder !== undefined ||
        input.teamIds !== undefined;

      if (existing.archivedAt !== null) {
        if (input.archived !== false || hasOtherChanges) {
          throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
        }
      }

      const effectiveStart = input.startDate !== undefined ? input.startDate : formatDateOnly(existing.startDate);
      const effectiveTarget = input.targetDate !== undefined ? input.targetDate : formatDateOnly(existing.targetDate);
      if (effectiveStart && effectiveTarget && effectiveTarget < effectiveStart) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          { field: "targetDate", message: "Data docelowa nie może być wcześniejsza niż data rozpoczęcia" },
        ]);
      }

      if (input.teamIds !== undefined) {
        const currentTeamIds = locked.teamIds;
        const nextTeamSet = new Set(input.teamIds);
        const currentTeamSet = new Set(currentTeamIds);
        const keptTeamIds = input.teamIds.filter((teamId) => currentTeamSet.has(teamId));
        const removedTeamIds = currentTeamIds.filter((teamId) => !nextTeamSet.has(teamId));
        const addedTeamIds = input.teamIds.filter((teamId) => !currentTeamSet.has(teamId));

        // Zespoły już przypięte do projektu mogą pozostać nawet po archiwizacji w Core (K-12);
        // wymóg aktywności (`archived_at IS NULL`) dotyczy wyłącznie nowo dodawanych zespołów.
        const lockedKept = await lockExistingTeams(tx, keptTeamIds);
        if (lockedKept.length !== keptTeamIds.length) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "teamIds", message: "Wszystkie wybrane zespoły muszą istnieć" },
          ]);
        }
        const lockedAdded = await lockActiveTeams(tx, addedTeamIds);
        if (lockedAdded.length !== addedTeamIds.length) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "teamIds", message: "Wszystkie wybrane zespoły muszą istnieć i być aktywne" },
          ]);
        }

        if (removedTeamIds.length > 0) {
          const blockingIssues = await tx.$queryRaw<{ exists: boolean }[]>`
            SELECT EXISTS (
              SELECT 1
              FROM "public"."issues"
              WHERE "project_id" = ${projectId}::uuid
                AND "deleted_at" IS NULL
                AND "team_id" = ANY(${removedTeamIds}::uuid[])
            ) AS "exists"
          `;
          if (blockingIssues[0]?.exists === true) {
            throw new ApiFailure(
              409,
              "CONFLICT",
              "Nie można usunąć zespołu z projektu, ponieważ w projekcie istnieją aktywne zadania tego zespołu",
            );
          }

          await tx.projectTeam.deleteMany({
            where: { projectId, teamId: { in: removedTeamIds } },
          });
        }

        if (addedTeamIds.length > 0) {
          await tx.projectTeam.createMany({
            data: addedTeamIds.map((teamId) => ({
              organizationId: actor.organizationId,
              projectId,
              teamId,
            })),
            skipDuplicates: true,
          });
        }
      }

      const now = new Date();
      let nextTimestamps: { startedAt: Date | null; completedAt: Date | null; canceledAt: Date | null } | undefined;
      if (input.status !== undefined && input.status !== existing.status) {
        nextTimestamps = computeProjectStatusTimestamps(
          input.status,
          {
            startedAt: existing.startedAt,
            completedAt: existing.completedAt,
            canceledAt: existing.canceledAt,
          },
          now,
        );
      }

      const nextArchivedAt =
        input.archived !== undefined ? (input.archived ? (existing.archivedAt ?? now) : null) : undefined;

      await tx.project.update({
        where: { id: projectId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.leadAccountId !== undefined ? { leadAccountId: input.leadAccountId } : {}),
          ...(input.startDate !== undefined
            ? { startDate: input.startDate ? parseDateOnly(input.startDate) : null }
            : {}),
          ...(input.targetDate !== undefined
            ? { targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null }
            : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(nextArchivedAt !== undefined ? { archivedAt: nextArchivedAt } : {}),
          ...(nextTimestamps
            ? {
                startedAt: nextTimestamps.startedAt,
                completedAt: nextTimestamps.completedAt,
                canceledAt: nextTimestamps.canceledAt,
              }
            : {}),
        },
      });

      if (input.leadAccountId !== undefined && input.leadAccountId !== null) {
        await tx.projectMember.createMany({
          data: [
            {
              organizationId: actor.organizationId,
              projectId,
              accountId: input.leadAccountId,
            },
          ],
          skipDuplicates: true,
        });
      }

      return hydrateProjectDetail(tx, projectId);
    });
  },

  async addProjectMember(
    actor: Actor,
    projectId: string,
    accountId: string,
    authorize: ProjectMutationAuthorizer,
  ): Promise<string[] | null> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockProjectRow(tx, projectId, "SHARE");
      if (!existing) return null;
      const locked = await loadLockedProjectAuthContext(tx, existing);
      authorize(locked);
      if (existing.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      await tx.projectMember.createMany({
        data: [
          {
            organizationId: actor.organizationId,
            projectId,
            accountId,
          },
        ],
        skipDuplicates: true,
      });

      const members = await tx.$queryRaw<{ accountId: string }[]>`
        SELECT "account_id"::text AS "accountId"
        FROM "public"."project_members"
        WHERE "project_id" = ${projectId}::uuid
        ORDER BY "created_at" ASC, "account_id" ASC
      `;
      return members.map((m) => m.accountId);
    });
  },

  async removeProjectMember(
    actor: Actor,
    projectId: string,
    accountId: string,
    authorize: ProjectMutationAuthorizer,
  ): Promise<boolean> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockProjectRow(tx, projectId, "UPDATE");
      if (!existing) return false;
      const locked = await loadLockedProjectAuthContext(tx, existing);
      authorize(locked);
      if (existing.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }
      if (existing.leadAccountId !== null && existing.leadAccountId.toLowerCase() === accountId.toLowerCase()) {
        throw new ApiFailure(
          409,
          "CONFLICT",
          "Nie można usunąć osoby prowadzącej z członków projektu; najpierw zmień osobę prowadzącą",
        );
      }

      await tx.projectMember.deleteMany({
        where: { projectId, accountId },
      });
      return true;
    });
  },

  async createProjectMilestone(
    actor: Actor,
    input: CreateProjectMilestoneStoreInput,
    authorize: ProjectMutationAuthorizer,
  ): Promise<ProjectMilestone | null> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockProjectRow(tx, input.projectId, "SHARE");
      if (!existing) return null;
      const locked = await loadLockedProjectAuthContext(tx, existing);
      authorize(locked);
      if (existing.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
          SELECT MAX("sort_order") AS "maxSort"
          FROM "public"."project_milestones"
          WHERE "project_id" = ${input.projectId}::uuid
        `;
        const maxSort = maxRows[0]?.maxSort;
        sortOrder = maxSort === null || maxSort === undefined ? 0 : maxSort + 1000;
      }

      const now = new Date();
      const id = uuidv7(now.getTime());
      const created = await tx.projectMilestone.create({
        data: {
          id,
          organizationId: actor.organizationId,
          projectId: input.projectId,
          name: input.name,
          description: input.description,
          targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null,
          sortOrder,
        },
      });

      return {
        id: created.id,
        projectId: created.projectId,
        name: created.name,
        description: created.description,
        targetDate: formatDateOnly(created.targetDate),
        sortOrder: created.sortOrder,
        progress: ZERO_PROGRESS,
      };
    });
  },

  async updateProjectMilestone(
    actor: Actor,
    projectId: string,
    milestoneId: string,
    input: UpdateProjectMilestoneStoreInput,
    authorize: ProjectMutationAuthorizer,
  ): Promise<ProjectMilestone | null> {
    return withUser(getDb(), actor, async (tx) => {
      const project = await lockProjectRow(tx, projectId, "SHARE");
      if (!project) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
      }
      const lockedProject = await loadLockedProjectAuthContext(tx, project);
      authorize(lockedProject);
      if (project.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id"
        FROM "public"."project_milestones"
        WHERE "id" = ${milestoneId}::uuid
          AND "project_id" = ${projectId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) return null;

      const updated = await tx.projectMilestone.update({
        where: { id: milestoneId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.targetDate !== undefined
            ? { targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null }
            : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        },
      });

      const progressRows = await tx.$queryRaw<{ total: number; completed: number; canceled: number }[]>`
        SELECT COUNT(*)::int AS "total",
               COUNT(*) FILTER (WHERE s."category" = 'COMPLETED'::"public"."WorkflowStateCategory")::int AS "completed",
               COUNT(*) FILTER (WHERE s."category" = 'CANCELED'::"public"."WorkflowStateCategory")::int AS "canceled"
        FROM "public"."issues" i
        JOIN "public"."workflow_states" s ON s."id" = i."state_id"
        WHERE i."project_id" = ${projectId}::uuid
          AND i."project_milestone_id" = ${milestoneId}::uuid
          AND i."deleted_at" IS NULL
          AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
      `;

      const counts = progressRows[0];
      return {
        id: updated.id,
        projectId: updated.projectId,
        name: updated.name,
        description: updated.description,
        targetDate: formatDateOnly(updated.targetDate),
        sortOrder: updated.sortOrder,
        progress: counts ? computeProjectProgress(counts) : ZERO_PROGRESS,
      };
    });
  },

  async deleteProjectMilestone(
    actor: Actor,
    projectId: string,
    milestoneId: string,
    authorize: ProjectMutationAuthorizer,
  ): Promise<boolean> {
    return withUser(getDb(), actor, async (tx) => {
      await lockProjectIssues(tx, projectId, "EXCLUSIVE");
      const project = await lockProjectRow(tx, projectId, "SHARE");
      if (!project) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
      }
      const lockedProject = await loadLockedProjectAuthContext(tx, project);
      authorize(lockedProject);
      if (project.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      const locked = await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT "id"::text AS "id", "name"
        FROM "public"."project_milestones"
        WHERE "id" = ${milestoneId}::uuid
          AND "project_id" = ${projectId}::uuid
        FOR UPDATE
      `;
      const milestone = locked[0];
      if (!milestone) return false;

      // Blokujemy objęte zadania w stałej kolejności po `id`, zanim zaktualizujemy wiersze (ochrona przed zakleszczeniem)
      await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id"
        FROM "public"."issues"
        WHERE "project_id" = ${projectId}::uuid
          AND "project_milestone_id" = ${milestoneId}::uuid
        ORDER BY "id" ASC
        FOR NO KEY UPDATE
      `;

      const now = new Date();
      // Czyścimy kamień milowy także w miękko usuniętych zadaniach (klucz obcy ma ON DELETE RESTRICT),
      // a zdarzenia MILESTONE_CHANGED dopisujemy dla aktywnych zadań.
      const affected = await tx.$queryRaw<{ id: string; teamId: string; deletedAt: Date | null }[]>`
        UPDATE "public"."issues"
        SET "project_milestone_id" = NULL,
            "updated_at" = CASE WHEN "deleted_at" IS NULL THEN ${now} ELSE "updated_at" END
        WHERE "project_id" = ${projectId}::uuid
          AND "project_milestone_id" = ${milestoneId}::uuid
        RETURNING "id"::text AS "id", "team_id"::text AS "teamId", "deleted_at" AS "deletedAt"
      `;

      const activeAffected = affected.filter((row) => row.deletedAt === null);
      if (activeAffected.length > 0) {
        const beforeJson = JSON.stringify({ id: milestone.id, name: milestone.name, projectId });
        const ids = activeAffected.map(() => uuidv7(now.getTime()));
        const orgIds = activeAffected.map(() => actor.organizationId);
        const teamIds = activeAffected.map((row) => row.teamId);
        const issueIds = activeAffected.map((row) => row.id);
        const actorIds = activeAffected.map(() => actor.accountId);
        const befores = activeAffected.map(() => beforeJson);
        const createdAts = activeAffected.map(() => now.toISOString());

        await tx.$executeRaw`
          INSERT INTO "public"."issue_events"
            ("id", "organization_id", "team_id", "issue_id", "actor_account_id", "type", "before", "after", "created_at")
          SELECT u."id", u."organization_id", u."team_id", u."issue_id", u."actor_account_id",
                 'MILESTONE_CHANGED'::"public"."IssueEventType", u."before"::jsonb, NULL::jsonb, u."created_at"
          FROM unnest(
            ${ids}::uuid[],
            ${orgIds}::uuid[],
            ${teamIds}::uuid[],
            ${issueIds}::uuid[],
            ${actorIds}::uuid[],
            ${befores}::text[],
            ${createdAts}::timestamptz(3)[]
          ) AS u("id", "organization_id", "team_id", "issue_id", "actor_account_id", "before", "created_at")
        `;
      }

      await tx.projectMilestone.delete({ where: { id: milestoneId } });
      return true;
    });
  },

  async listProjectUpdates(
    actor: Actor,
    params: ListProjectUpdatesStoreParams,
    authorize?: ProjectVisibilityAuthorizer,
  ): Promise<PaginatedResult<RawProjectUpdate> | null> {
    return withUser(getDb(), actor, async (tx) => {
      if (authorize) {
        const exists = await tx.project.findFirst({
          where: { id: params.projectId },
          select: { id: true, teams: { select: { teamId: true } } },
        });
        if (!exists) return null;
        authorize({ id: exists.id, teamIds: exists.teams.map((t) => t.teamId) });
      }

      const conditions: Prisma.Sql[] = [
        Prisma.sql`u."project_id" = ${params.projectId}::uuid`,
        Prisma.sql`u."deleted_at" IS NULL`,
      ];
      if (params.cursor) {
        const ts = new Date(params.cursor.t);
        conditions.push(
          Prisma.sql`(u."created_at" < ${ts} OR (u."created_at" = ${ts} AND u."id" < ${params.cursor.id}::uuid))`,
        );
      }

      const whereSql = Prisma.join(conditions, " AND ");
      const take = params.limit + 1;
      const rows = await tx.$queryRaw<RawProjectUpdateRow[]>`
        SELECT u."id"::text AS "id",
               u."project_id"::text AS "projectId",
               u."author_account_id"::text AS "authorAccountId",
               u."health"::text AS "health",
               u."body",
               u."created_at" AS "createdAt",
               u."edited_at" AS "editedAt"
        FROM "public"."project_updates" u
        WHERE ${whereSql}
        ORDER BY u."created_at" DESC, u."id" DESC
        LIMIT ${take}
      `;

      const hasMore = rows.length > params.limit;
      const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
      const items = pageRows.map(serializeRawUpdate);
      const last = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeTimeIdCursor({ t: last.createdAt, id: last.id }) : null;
      return { items, nextCursor };
    });
  },

  async findProjectUpdateLocation(
    actor: Actor,
    projectId: string,
    updateId: string,
  ): Promise<ProjectUpdateLocation | null> {
    return withUser(getDb(), actor, async (tx) => {
      const row = await tx.projectUpdate.findFirst({
        where: { id: updateId, projectId },
        select: { id: true, projectId: true, authorAccountId: true, deletedAt: true },
      });
      if (!row) return null;
      return {
        id: row.id,
        projectId: row.projectId,
        authorAccountId: row.authorAccountId,
        deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      };
    });
  },

  async createProjectUpdate(
    actor: Actor,
    input: { projectId: string; health: ProjectHealth; body: string },
    authorize: ProjectMutationAuthorizer,
  ): Promise<RawProjectUpdate | null> {
    return withUser(getDb(), actor, async (tx) => {
      const project = await lockProjectRow(tx, input.projectId, "SHARE");
      if (!project) return null;
      const locked = await loadLockedProjectAuthContext(tx, project);
      authorize(locked);
      if (project.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      const now = new Date();
      const id = uuidv7(now.getTime());
      const created = await tx.projectUpdate.create({
        data: {
          id,
          organizationId: actor.organizationId,
          projectId: input.projectId,
          authorAccountId: actor.accountId,
          health: input.health,
          body: input.body,
        },
      });

      return {
        id: created.id,
        projectId: created.projectId,
        authorAccountId: created.authorAccountId,
        health: created.health,
        body: created.body,
        createdAt: created.createdAt.toISOString(),
        editedAt: created.editedAt ? created.editedAt.toISOString() : null,
      };
    });
  },

  async updateProjectUpdate(
    actor: Actor,
    projectId: string,
    updateId: string,
    input: { health?: ProjectHealth; body?: string },
    authorize: ProjectUpdateMutationAuthorizer,
  ): Promise<RawProjectUpdate | null> {
    return withUser(getDb(), actor, async (tx) => {
      const project = await lockProjectRow(tx, projectId, "SHARE");
      if (!project) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
      }
      const lockedProject = await loadLockedProjectAuthContext(tx, project);

      const locked = await tx.$queryRaw<RawProjectUpdateRow[]>`
        SELECT "id"::text AS "id",
               "project_id"::text AS "projectId",
               "author_account_id"::text AS "authorAccountId",
               "health"::text AS "health",
               "body",
               "created_at" AS "createdAt",
               "edited_at" AS "editedAt"
        FROM "public"."project_updates"
        WHERE "id" = ${updateId}::uuid
          AND "project_id" = ${projectId}::uuid
          AND "deleted_at" IS NULL
        FOR UPDATE
      `;
      const existing = locked[0] ?? null;
      authorize(
        lockedProject,
        existing ? { id: existing.id, projectId: existing.projectId, authorAccountId: existing.authorAccountId } : null,
      );
      if (!existing) return null;
      if (project.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      const nextHealth = input.health !== undefined ? input.health : existing.health;
      const nextBody = input.body !== undefined ? input.body : existing.body;
      if (nextHealth === existing.health && nextBody === existing.body) {
        return serializeRawUpdate(existing);
      }

      const now = new Date();
      const updated = await tx.projectUpdate.update({
        where: { id: updateId },
        data: {
          ...(input.health !== undefined ? { health: input.health } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          editedAt: now,
          updatedAt: now,
        },
      });

      return {
        id: updated.id,
        projectId: updated.projectId,
        authorAccountId: updated.authorAccountId,
        health: updated.health,
        body: updated.body,
        createdAt: updated.createdAt.toISOString(),
        editedAt: updated.editedAt ? updated.editedAt.toISOString() : null,
      };
    });
  },

  async softDeleteProjectUpdate(
    actor: Actor,
    projectId: string,
    updateId: string,
    authorize: ProjectUpdateMutationAuthorizer,
  ): Promise<boolean> {
    return withUser(getDb(), actor, async (tx) => {
      const project = await lockProjectRow(tx, projectId, "SHARE");
      if (!project) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
      }
      const lockedProject = await loadLockedProjectAuthContext(tx, project);

      const locked = await tx.$queryRaw<{ id: string; projectId: string; authorAccountId: string }[]>`
        SELECT "id"::text AS "id",
               "project_id"::text AS "projectId",
               "author_account_id"::text AS "authorAccountId"
        FROM "public"."project_updates"
        WHERE "id" = ${updateId}::uuid
          AND "project_id" = ${projectId}::uuid
          AND "deleted_at" IS NULL
        FOR UPDATE
      `;
      const existing = locked[0] ?? null;
      authorize(lockedProject, existing);
      if (!existing) return false;
      if (project.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }

      const now = new Date();
      const updated = await tx.$executeRaw`
        UPDATE "public"."project_updates"
        SET "deleted_at" = ${now},
            "updated_at" = ${now}
        WHERE "id" = ${updateId}::uuid
          AND "project_id" = ${projectId}::uuid
          AND "deleted_at" IS NULL
      `;
      return updated > 0;
    });
  },
};
