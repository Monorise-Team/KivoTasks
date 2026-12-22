import "server-only";
import {
  ISSUE_TEMPLATES_PER_TEAM_LIMIT,
  type ColorToken,
  type IssueTemplate,
  type IssueTemplateSubtask,
  type TemplateSubtaskAssigneeKind,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { Prisma, uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";

export interface TemplateSubtaskStoreInput {
  readonly title: string;
  readonly description: string | null;
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly assigneeAccountId: string | null;
  readonly dueOffsetDays: number | null;
}

export interface CreateIssueTemplateStoreInput {
  readonly teamId: string;
  readonly name: string;
  readonly description: string | null;
  readonly title: string;
  readonly issueDescription: string | null;
  readonly stateId: string | null;
  readonly priority: number;
  readonly estimate: number | null;
  readonly assigneeAccountId: string | null;
  readonly projectId: string | null;
  readonly labelIds: readonly string[];
  readonly subtasks: readonly TemplateSubtaskStoreInput[];
  readonly sortOrder?: number;
}

export interface UpdateIssueTemplateStoreInput {
  readonly name?: string;
  readonly description?: string | null;
  readonly title?: string;
  readonly issueDescription?: string | null;
  readonly stateId?: string | null;
  readonly priority?: number;
  readonly estimate?: number | null;
  readonly assigneeAccountId?: string | null;
  readonly projectId?: string | null;
  readonly labelIds?: readonly string[];
  readonly subtasks?: readonly TemplateSubtaskStoreInput[];
  readonly sortOrder?: number;
}

const TEMPLATE_INCLUDE = {
  state: {
    select: {
      id: true,
      name: true,
      category: true,
      color: true,
      position: true,
      archivedAt: true,
    },
  },
  project: {
    select: {
      id: true,
      name: true,
      color: true,
      archivedAt: true,
      teams: { select: { teamId: true } },
    },
  },
  labels: {
    where: { label: { archivedAt: null } },
    include: { label: { select: { id: true, name: true, color: true } } },
    orderBy: { label: { name: "asc" as const } },
  },
  subtasks: {
    orderBy: { position: "asc" as const },
  },
} as const;

type HydratedTemplateRow = Prisma.IssueTemplateGetPayload<{ include: typeof TEMPLATE_INCLUDE }>;

const TEAM_NOT_FOUND_MESSAGE = "Nie znaleziono zespołu";
const DUPLICATE_TEMPLATE_NAME_MESSAGE = "Szablon o tej nazwie już istnieje w zespole";
const TEMPLATE_USED_BY_PERSON_LIST_RULE_MESSAGE =
  "Szablon jest używany w regule przyjęć i odejść. Najpierw zmień regułę.";

function templateLimitMessage(teamKey: string): string {
  return `Zespół ${teamKey} ma już ${ISSUE_TEMPLATES_PER_TEAM_LIMIT} szablonów.`;
}

function serializeTemplateSubtask(row: {
  id: string;
  title: string;
  description: string | null;
  assigneeKind: TemplateSubtaskAssigneeKind;
  assigneeAccountId: string | null;
  dueOffsetDays: number | null;
}): IssueTemplateSubtask {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    assigneeKind: row.assigneeKind,
    assigneeAccountId: row.assigneeAccountId,
    dueOffsetDays: row.dueOffsetDays,
  };
}

function serializeIssueTemplate(row: HydratedTemplateRow): IssueTemplate {
  const state =
    row.state !== null && row.state.archivedAt === null
      ? {
          id: row.state.id,
          name: row.state.name,
          category: row.state.category as WorkflowStateCategory,
          color: row.state.color as ColorToken,
          position: row.state.position,
        }
      : null;

  const project =
    row.project !== null && row.project.archivedAt === null && row.project.teams.some((pt) => pt.teamId === row.teamId)
      ? {
          id: row.project.id,
          name: row.project.name,
          color: row.project.color as ColorToken,
        }
      : null;

  return {
    id: row.id,
    organizationId: row.organizationId,
    teamId: row.teamId,
    name: row.name,
    description: row.description,
    title: row.title,
    issueDescription: row.issueDescription,
    state,
    priority: row.priority,
    estimate: row.estimate,
    assigneeAccountId: row.assigneeAccountId,
    project,
    labels: row.labels.map((item) => ({
      id: item.label.id,
      name: item.label.name,
      color: item.label.color as ColorToken,
    })),
    subtasks: row.subtasks.map(serializeTemplateSubtask),
    sortOrder: row.sortOrder,
    createdByAccountId: row.createdByAccountId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function isForeignKeyViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2003" || (error.code === "P2010" && /23503|foreign key/i.test(error.message)))
  );
}

async function lockActiveTeam(tx: Tx, teamId: string): Promise<{ id: string; key: string } | null> {
  const rows = await tx.$queryRaw<{ id: string; key: string }[]>`
    SELECT "id"::text AS "id", "key"
    FROM "public"."teams"
    WHERE "id" = ${teamId}::uuid
      AND "archived_at" IS NULL
    FOR SHARE
  `;
  return rows[0] ?? null;
}

async function lockIssueTemplateTeamScope(tx: Tx, organizationId: string, teamId: string): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        'kivotasks:issue_templates:team:' || ${organizationId}::uuid::text || ':' || ${teamId}::uuid::text,
        0
      )
    )
  `;
}

async function assertActiveStateInTeam(tx: Tx, teamId: string, stateId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id"
    FROM "public"."workflow_states"
    WHERE "id" = ${stateId}::uuid
      AND "team_id" = ${teamId}::uuid
      AND "archived_at" IS NULL
    FOR SHARE
  `;
  if (rows.length === 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "stateId", message: "Wybrany status nie należy do tego zespołu" },
    ]);
  }
}

async function assertActiveLabelsInTeam(tx: Tx, teamId: string, labelIds: readonly string[]): Promise<void> {
  if (labelIds.length === 0) return;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id"
    FROM "public"."labels"
    WHERE "id" = ANY(${[...labelIds]}::uuid[])
      AND "team_id" = ${teamId}::uuid
      AND "archived_at" IS NULL
    FOR SHARE
  `;
  if (rows.length !== labelIds.length) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "labelIds", message: "Wszystkie etykiety muszą należeć do tego samego zespołu" },
    ]);
  }
}

async function assertActiveProjectForTeam(tx: Tx, teamId: string, projectId: string): Promise<void> {
  const projectRows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`
    SELECT "id"::text AS "id", "archived_at" AS "archivedAt"
    FROM "public"."projects"
    WHERE "id" = ${projectId}::uuid
    FOR SHARE
  `;
  const project = projectRows[0];
  if (!project) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "projectId", message: "Wybrany projekt nie istnieje" },
    ]);
  }

  const projectTeam = await tx.projectTeam.findUnique({
    where: { projectId_teamId: { projectId, teamId } },
    select: { teamId: true },
  });
  if (!projectTeam) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "projectId", message: "Zespół nie należy do wybranego projektu" },
    ]);
  }

  if (project.archivedAt !== null) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "projectId", message: "Nie można przypisać zarchiwizowanego projektu do szablonu" },
    ]);
  }
}

/**
 * Czy w zespole jest już szablon o tej nazwie bez względu na wielkość liter. Porównanie `lower()` jak w indeksie
 * `issue_templates_team_id_lower_name_key`, bez `ILIKE`, żeby `_` i `%` w nazwie nie działały jak wzorzec.
 */
async function hasDuplicateTemplateName(
  tx: Tx,
  teamId: string,
  name: string,
  excludeTemplateId?: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id"
    FROM "public"."issue_templates"
    WHERE "team_id" = ${teamId}::uuid
      AND lower("name") = lower(${name})
      AND (${excludeTemplateId ?? null}::uuid IS NULL OR "id" <> ${excludeTemplateId ?? null}::uuid)
    LIMIT 1
  `;
  return rows.length > 0;
}

export const prismaIssueTemplatesStore = {
  async listIssueTemplates(actor: Actor, teamId: string): Promise<IssueTemplate[]> {
    const rows = await withUser(getDb(), actor, (tx) =>
      tx.issueTemplate.findMany({
        where: { teamId },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
        include: TEMPLATE_INCLUDE,
      }),
    );
    return rows.map(serializeIssueTemplate);
  },

  async findIssueTemplateById(actor: Actor, teamId: string, templateId: string): Promise<IssueTemplate | null> {
    const row = await withUser(getDb(), actor, (tx) =>
      tx.issueTemplate.findFirst({
        where: { id: templateId, teamId },
        include: TEMPLATE_INCLUDE,
      }),
    );
    return row ? serializeIssueTemplate(row) : null;
  },

  /**
   * Pobiera wyłącznie podzadania szablonu tego zespołu w kolejności `position`.
   * Zwraca `null`, gdy szablon nie istnieje w tym zespole.
   */
  async findIssueTemplateSubtasks(
    actor: Actor,
    teamId: string,
    templateId: string,
  ): Promise<IssueTemplateSubtask[] | null> {
    const row = await withUser(getDb(), actor, (tx) =>
      tx.issueTemplate.findFirst({
        where: { id: templateId, teamId },
        select: {
          id: true,
          subtasks: { orderBy: { position: "asc" } },
        },
      }),
    );
    return row ? row.subtasks.map(serializeTemplateSubtask) : null;
  },

  async createIssueTemplate(actor: Actor, input: CreateIssueTemplateStoreInput): Promise<IssueTemplate> {
    try {
      return await withUser(getDb(), actor, async (tx) => {
        const team = await lockActiveTeam(tx, input.teamId);
        if (!team) {
          throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
        }

        await lockIssueTemplateTeamScope(tx, actor.organizationId, team.id);
        const existingCount = await tx.issueTemplate.count({ where: { teamId: team.id } });
        if (existingCount >= ISSUE_TEMPLATES_PER_TEAM_LIMIT) {
          throw new ApiFailure(409, "CONFLICT", templateLimitMessage(team.key));
        }

        if (await hasDuplicateTemplateName(tx, team.id, input.name)) {
          throw new ApiFailure(409, "CONFLICT", DUPLICATE_TEMPLATE_NAME_MESSAGE);
        }

        if (input.stateId !== null) {
          await assertActiveStateInTeam(tx, team.id, input.stateId);
        }
        if (input.projectId !== null) {
          await assertActiveProjectForTeam(tx, team.id, input.projectId);
        }
        if (input.labelIds.length > 0) {
          await assertActiveLabelsInTeam(tx, team.id, input.labelIds);
        }

        let sortOrder = input.sortOrder;
        if (sortOrder === undefined) {
          const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
            SELECT MAX("sort_order") AS "maxSort"
            FROM "public"."issue_templates"
            WHERE "team_id" = ${team.id}::uuid
          `;
          const maxSort = maxRows[0]?.maxSort;
          sortOrder = maxSort === null || maxSort === undefined ? 1000 : maxSort + 1000;
        }

        const now = new Date();
        const id = uuidv7(now.getTime());

        await tx.issueTemplate.create({
          data: {
            id,
            organizationId: actor.organizationId,
            teamId: team.id,
            name: input.name,
            description: input.description,
            title: input.title,
            issueDescription: input.issueDescription,
            stateId: input.stateId,
            priority: input.priority,
            estimate: input.estimate,
            assigneeAccountId: input.assigneeAccountId,
            projectId: input.projectId,
            sortOrder,
            createdByAccountId: actor.accountId,
            createdAt: now,
            updatedAt: now,
          },
        });

        if (input.labelIds.length > 0) {
          await tx.issueTemplateLabel.createMany({
            data: input.labelIds.map((labelId) => ({
              templateId: id,
              labelId,
              organizationId: actor.organizationId,
              teamId: team.id,
            })),
            skipDuplicates: true,
          });
        }

        if (input.subtasks.length > 0) {
          await tx.issueTemplateSubtask.createMany({
            data: input.subtasks.map((subtask, position) => ({
              id: uuidv7(now.getTime()),
              organizationId: actor.organizationId,
              teamId: team.id,
              templateId: id,
              position,
              title: subtask.title,
              description: subtask.description,
              assigneeKind: subtask.assigneeKind,
              assigneeAccountId: subtask.assigneeAccountId,
              dueOffsetDays: subtask.dueOffsetDays,
            })),
          });
        }

        const created = await tx.issueTemplate.findUniqueOrThrow({
          where: { id },
          include: TEMPLATE_INCLUDE,
        });
        return serializeIssueTemplate(created);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", DUPLICATE_TEMPLATE_NAME_MESSAGE);
      }
      throw error;
    }
  },

  async updateIssueTemplate(
    actor: Actor,
    teamId: string,
    templateId: string,
    input: UpdateIssueTemplateStoreInput,
  ): Promise<IssueTemplate | null> {
    try {
      return await withUser(getDb(), actor, async (tx) => {
        const team = await lockActiveTeam(tx, teamId);
        if (!team) {
          throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
        }

        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id"::text AS "id"
          FROM "public"."issue_templates"
          WHERE "id" = ${templateId}::uuid
            AND "team_id" = ${teamId}::uuid
          FOR UPDATE
        `;
        if (locked.length === 0) {
          return null;
        }

        if (input.name !== undefined) {
          if (await hasDuplicateTemplateName(tx, teamId, input.name, templateId)) {
            throw new ApiFailure(409, "CONFLICT", DUPLICATE_TEMPLATE_NAME_MESSAGE);
          }
        }

        if (input.stateId !== undefined && input.stateId !== null) {
          await assertActiveStateInTeam(tx, teamId, input.stateId);
        }
        if (input.projectId !== undefined && input.projectId !== null) {
          await assertActiveProjectForTeam(tx, teamId, input.projectId);
        }
        if (input.labelIds !== undefined) {
          await assertActiveLabelsInTeam(tx, teamId, input.labelIds);
        }

        await tx.issueTemplate.update({
          where: { id: templateId },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.issueDescription !== undefined ? { issueDescription: input.issueDescription } : {}),
            ...(input.stateId !== undefined ? { stateId: input.stateId } : {}),
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            ...(input.estimate !== undefined ? { estimate: input.estimate } : {}),
            ...(input.assigneeAccountId !== undefined ? { assigneeAccountId: input.assigneeAccountId } : {}),
            ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            updatedAt: new Date(),
          },
        });

        if (input.labelIds !== undefined) {
          await tx.issueTemplateLabel.deleteMany({ where: { templateId } });
          if (input.labelIds.length > 0) {
            await tx.issueTemplateLabel.createMany({
              data: input.labelIds.map((labelId) => ({
                templateId,
                labelId,
                organizationId: actor.organizationId,
                teamId,
              })),
              skipDuplicates: true,
            });
          }
        }

        if (input.subtasks !== undefined) {
          const now = new Date();
          await tx.issueTemplateSubtask.deleteMany({ where: { templateId } });
          if (input.subtasks.length > 0) {
            await tx.issueTemplateSubtask.createMany({
              data: input.subtasks.map((subtask, position) => ({
                id: uuidv7(now.getTime()),
                organizationId: actor.organizationId,
                teamId,
                templateId,
                position,
                title: subtask.title,
                description: subtask.description,
                assigneeKind: subtask.assigneeKind,
                assigneeAccountId: subtask.assigneeAccountId,
                dueOffsetDays: subtask.dueOffsetDays,
              })),
            });
          }
        }

        const updated = await tx.issueTemplate.findUniqueOrThrow({
          where: { id: templateId },
          include: TEMPLATE_INCLUDE,
        });
        return serializeIssueTemplate(updated);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", DUPLICATE_TEMPLATE_NAME_MESSAGE);
      }
      throw error;
    }
  },

  async deleteIssueTemplate(actor: Actor, teamId: string, templateId: string): Promise<boolean> {
    try {
      return await withUser(getDb(), actor, async (tx) => {
        const team = await lockActiveTeam(tx, teamId);
        if (!team) {
          throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
        }

        // Ta sama kolejność blokad co w `setTeamPersonListRule`: `teams FOR SHARE` → `issue_templates FOR UPDATE`,
        // więc równoległe przypisanie szablonu do reguły przyjęć i odejść nie minie się z usuwaniem.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id"::text AS "id"
          FROM "public"."issue_templates"
          WHERE "id" = ${templateId}::uuid
            AND "team_id" = ${teamId}::uuid
          FOR UPDATE
        `;
        if (locked.length === 0) {
          return false;
        }

        const rule = await tx.personListRule.findFirst({
          where: { teamId, templateId },
          select: { kind: true },
        });
        if (rule) {
          throw new ApiFailure(409, "CONFLICT", TEMPLATE_USED_BY_PERSON_LIST_RULE_MESSAGE);
        }

        await tx.issueTemplate.delete({ where: { id: templateId } });
        return true;
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", TEMPLATE_USED_BY_PERSON_LIST_RULE_MESSAGE);
      }
      throw error;
    }
  },
};
