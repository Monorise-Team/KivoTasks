import "server-only";
import { MAX_INITIATIVE_PROJECTS, type InitiativeStatus, type ProjectHealth } from "@kivotasks/contracts";
import { uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";
import { formatDateOnly, parseDateOnly } from "./issue-helpers";
import {
  loadLatestProjectHealthMap,
  loadRawProjectSummariesByIds,
  type RawProjectSummary,
} from "./projects-store-prisma";

export const ARCHIVED_INITIATIVE_READONLY_MESSAGE =
  "Zarchiwizowana inicjatywa jest tylko do odczytu; najpierw przywróć ją z archiwum";
export const ARCHIVED_PROJECT_ADD_MESSAGE = "Zarchiwizowanego projektu nie można dodać do inicjatywy";
export const MAX_PROJECTS_EXCEEDED_MESSAGE = `Inicjatywa może mieć najwyżej ${MAX_INITIATIVE_PROJECTS} projektów`;

export interface RawInitiativeProject {
  readonly summary: RawProjectSummary;
  readonly health: ProjectHealth | null;
}

export interface RawInitiative {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: InitiativeStatus;
  readonly ownerAccountId: string | null;
  readonly targetDate: string | null;
  readonly sortOrder: number;
  readonly creatorAccountId: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly projects: readonly RawInitiativeProject[];
}

export interface InitiativeState {
  readonly id: string;
  readonly archivedAt: string | null;
}

export interface ListInitiativesStoreParams {
  readonly status?: InitiativeStatus;
  readonly includeArchived: boolean;
}

export interface CreateInitiativeStoreInput {
  readonly name: string;
  readonly description: string | null;
  readonly status: InitiativeStatus;
  readonly ownerAccountId: string | null;
  readonly targetDate: string | null;
  readonly projectIds: readonly string[];
}

export interface UpdateInitiativeStoreInput {
  readonly name?: string;
  readonly description?: string | null;
  readonly status?: InitiativeStatus;
  readonly ownerAccountId?: string | null;
  readonly targetDate?: string | null;
  readonly sortOrder?: number;
  readonly archived?: boolean;
}

export interface AddInitiativeProjectStoreInput {
  readonly projectId: string;
  readonly sortOrder?: number;
}

interface RawInitiativeRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: InitiativeStatus;
  readonly ownerAccountId: string | null;
  readonly targetDate: Date | null;
  readonly sortOrder: number;
  readonly creatorAccountId: string;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

async function lockOrganizationInitiatives(tx: Tx, organizationId: string): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended('kivotasks:initiatives:org:' || ${organizationId}::uuid::text, 0)
    )
  `;
}

async function lockInitiativeRow(
  tx: Tx,
  initiativeId: string,
): Promise<{ id: string; archivedAt: Date | null } | null> {
  const rows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`
    SELECT "id"::text AS "id",
           "archived_at" AS "archivedAt"
    FROM "public"."initiatives"
    WHERE "id" = ${initiativeId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function lockAndValidateProjectsForAdd(
  tx: Tx,
  projectIds: readonly string[],
  field: "projectIds" | "projectId",
): Promise<void> {
  const uniqueIds = [...new Set(projectIds)];
  if (uniqueIds.length === 0) return;

  const rows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`
    SELECT "id"::text AS "id",
           "archived_at" AS "archivedAt"
    FROM "public"."projects"
    WHERE "id" = ANY(${uniqueIds}::uuid[])
    ORDER BY "id" ASC
    FOR SHARE
  `;

  if (rows.length !== uniqueIds.length) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      {
        field,
        message:
          field === "projectIds" ? "Wszystkie wybrane projekty muszą istnieć w firmie" : "Wybrany projekt nie istnieje",
      },
    ]);
  }

  if (rows.some((row) => row.archivedAt !== null)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field, message: ARCHIVED_PROJECT_ADD_MESSAGE },
    ]);
  }
}

async function hydrateRawInitiatives(tx: Tx, rows: readonly RawInitiativeRow[]): Promise<RawInitiative[]> {
  if (rows.length === 0) return [];

  const initiativeIds = rows.map((row) => row.id);
  const links = await tx.initiativeProject.findMany({
    where: { initiativeId: { in: initiativeIds } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { projectId: "asc" }],
    select: { initiativeId: true, projectId: true },
  });

  const linkedProjectIds = links.map((link) => link.projectId);
  const summaryMap = await loadRawProjectSummariesByIds(tx, linkedProjectIds, { includeArchived: false });
  const healthMap = await loadLatestProjectHealthMap(tx, [...summaryMap.keys()]);

  const projectsByInitiative = new Map<string, RawInitiativeProject[]>();
  for (const link of links) {
    const summary = summaryMap.get(link.projectId);
    if (!summary) {
      // Zarchiwizowane projekty pomijamy w widoku inicjatywy; powiązanie zostaje w bazie na wypadek przywrócenia.
      continue;
    }
    const item: RawInitiativeProject = {
      summary,
      health: healthMap.get(link.projectId) ?? null,
    };
    const list = projectsByInitiative.get(link.initiativeId);
    if (list) list.push(item);
    else projectsByInitiative.set(link.initiativeId, [item]);
  }

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    ownerAccountId: row.ownerAccountId,
    targetDate: formatDateOnly(row.targetDate),
    sortOrder: row.sortOrder,
    creatorAccountId: row.creatorAccountId,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    projects: projectsByInitiative.get(row.id) ?? [],
  }));
}

async function loadRawInitiativeById(tx: Tx, initiativeId: string): Promise<RawInitiative | null> {
  const row = await tx.initiative.findUnique({
    where: { id: initiativeId },
    select: {
      id: true,
      name: true,
      description: true,
      status: true,
      ownerAccountId: true,
      targetDate: true,
      sortOrder: true,
      creatorAccountId: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!row) return null;
  const hydrated = await hydrateRawInitiatives(tx, [row]);
  return hydrated[0] ?? null;
}

export const prismaInitiativesStore = {
  async listInitiatives(actor: Actor, params: ListInitiativesStoreParams): Promise<RawInitiative[]> {
    return withUser(getDb(), actor, async (tx) => {
      const rows = await tx.initiative.findMany({
        where: {
          ...(!params.includeArchived ? { archivedAt: null } : {}),
          ...(params.status !== undefined ? { status: params.status } : {}),
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          ownerAccountId: true,
          targetDate: true,
          sortOrder: true,
          creatorAccountId: true,
          archivedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return hydrateRawInitiatives(tx, rows);
    });
  },

  async getInitiativeById(actor: Actor, initiativeId: string): Promise<RawInitiative | null> {
    return withUser(getDb(), actor, (tx) => loadRawInitiativeById(tx, initiativeId));
  },

  async findInitiativeState(actor: Actor, initiativeId: string): Promise<InitiativeState | null> {
    return withUser(getDb(), actor, async (tx) => {
      const row = await tx.initiative.findUnique({
        where: { id: initiativeId },
        select: { id: true, archivedAt: true },
      });
      if (!row) return null;
      return {
        id: row.id,
        archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      };
    });
  },

  async createInitiative(actor: Actor, input: CreateInitiativeStoreInput): Promise<RawInitiative> {
    return withUser(getDb(), actor, async (tx) => {
      await lockOrganizationInitiatives(tx, actor.organizationId);
      if (input.projectIds.length > 0) {
        await lockAndValidateProjectsForAdd(tx, input.projectIds, "projectIds");
      }

      const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
        SELECT MAX("sort_order") AS "maxSort"
        FROM "public"."initiatives"
      `;
      const maxSort = maxRows[0]?.maxSort;
      const sortOrder = maxSort === null || maxSort === undefined ? 0 : maxSort + 1;

      const now = new Date();
      const id = uuidv7(now.getTime());

      await tx.initiative.create({
        data: {
          id,
          organizationId: actor.organizationId,
          name: input.name,
          description: input.description,
          status: input.status,
          ownerAccountId: input.ownerAccountId,
          targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null,
          sortOrder,
          creatorAccountId: actor.accountId,
          createdAt: now,
          updatedAt: now,
        },
      });

      if (input.projectIds.length > 0) {
        await tx.initiativeProject.createMany({
          data: input.projectIds.map((projectId, index) => ({
            organizationId: actor.organizationId,
            initiativeId: id,
            projectId,
            sortOrder: index,
            createdAt: now,
          })),
        });
      }

      const detail = await loadRawInitiativeById(tx, id);
      if (!detail) {
        throw new ApiFailure(500, "INTERNAL_ERROR", "Nie udało się odczytać utworzonej inicjatywy");
      }
      return detail;
    });
  },

  async updateInitiative(
    actor: Actor,
    initiativeId: string,
    input: UpdateInitiativeStoreInput,
  ): Promise<RawInitiative | null> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockInitiativeRow(tx, initiativeId);
      if (!existing) return null;

      const hasOtherChanges =
        input.name !== undefined ||
        input.description !== undefined ||
        input.status !== undefined ||
        input.ownerAccountId !== undefined ||
        input.targetDate !== undefined ||
        input.sortOrder !== undefined;

      if (existing.archivedAt !== null && (input.archived !== false || hasOtherChanges)) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_INITIATIVE_READONLY_MESSAGE);
      }

      const now = new Date();
      await tx.initiative.update({
        where: { id: initiativeId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.ownerAccountId !== undefined ? { ownerAccountId: input.ownerAccountId } : {}),
          ...(input.targetDate !== undefined
            ? { targetDate: input.targetDate ? parseDateOnly(input.targetDate) : null }
            : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.archived !== undefined ? { archivedAt: input.archived ? (existing.archivedAt ?? now) : null } : {}),
          updatedAt: now,
        },
      });

      return loadRawInitiativeById(tx, initiativeId);
    });
  },

  async addInitiativeProject(
    actor: Actor,
    initiativeId: string,
    input: AddInitiativeProjectStoreInput,
  ): Promise<RawInitiative | null> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockInitiativeRow(tx, initiativeId);
      if (!existing) return null;

      if (existing.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_INITIATIVE_READONLY_MESSAGE);
      }

      await lockAndValidateProjectsForAdd(tx, [input.projectId], "projectId");

      const existingLink = await tx.initiativeProject.findUnique({
        where: {
          initiativeId_projectId: {
            initiativeId,
            projectId: input.projectId,
          },
        },
        select: { sortOrder: true },
      });

      if (existingLink) {
        if (input.sortOrder !== undefined && existingLink.sortOrder !== input.sortOrder) {
          await tx.initiativeProject.update({
            where: {
              initiativeId_projectId: {
                initiativeId,
                projectId: input.projectId,
              },
            },
            data: { sortOrder: input.sortOrder },
          });
        }
        return loadRawInitiativeById(tx, initiativeId);
      }

      const currentCount = await tx.initiativeProject.count({ where: { initiativeId } });
      if (currentCount >= MAX_INITIATIVE_PROJECTS) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          { field: "projectId", message: MAX_PROJECTS_EXCEEDED_MESSAGE },
        ]);
      }

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
          SELECT MAX("sort_order") AS "maxSort"
          FROM "public"."initiative_projects"
          WHERE "initiative_id" = ${initiativeId}::uuid
        `;
        const maxSort = maxRows[0]?.maxSort;
        sortOrder = maxSort === null || maxSort === undefined ? 0 : maxSort + 1;
      }

      await tx.initiativeProject.create({
        data: {
          organizationId: actor.organizationId,
          initiativeId,
          projectId: input.projectId,
          sortOrder,
        },
      });

      return loadRawInitiativeById(tx, initiativeId);
    });
  },

  async removeInitiativeProject(actor: Actor, initiativeId: string, projectId: string): Promise<boolean> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockInitiativeRow(tx, initiativeId);
      if (!existing) return false;

      if (existing.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_INITIATIVE_READONLY_MESSAGE);
      }

      await tx.initiativeProject.deleteMany({
        where: { initiativeId, projectId },
      });

      return true;
    });
  },
};
