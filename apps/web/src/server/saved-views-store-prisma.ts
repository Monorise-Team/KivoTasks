import "server-only";
import {
  MAX_SAVED_VIEWS_PER_OWNER,
  MAX_SAVED_VIEWS_PER_TEAM,
  type IssueSort,
  type SavedViewFilters,
  type SavedViewLayout,
} from "@kivotasks/contracts";
import { uuidv7, withUser, type Actor, type Prisma, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";
import type { TeamFilterScope } from "./permissions";

export interface RawSavedViewTeam {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly archivedAt: Date | null;
}

export interface RawSavedView {
  readonly id: string;
  readonly organizationId: string;
  readonly ownerAccountId: string;
  readonly teamId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly filters: unknown;
  readonly layout: SavedViewLayout;
  readonly sort: string;
  readonly sortOrder: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly team: RawSavedViewTeam | null;
}

export interface ListSavedViewsStoreParams {
  readonly readableTeamIds: TeamFilterScope;
  readonly teamId?: string;
}

export interface CreateSavedViewStoreInput {
  readonly teamId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly filters: SavedViewFilters;
  readonly layout: SavedViewLayout;
  readonly sort: IssueSort;
  readonly sortOrder?: number;
}

export interface PreparedSavedViewUpdate {
  readonly teamId: string | null;
  readonly isChangingTeam: boolean;
  readonly name: string;
  readonly description: string | null;
  readonly filters: SavedViewFilters;
  readonly layout: SavedViewLayout;
  readonly sort: IssueSort;
  readonly sortOrder: number;
  readonly validateFilterTeamActive: boolean;
  readonly authorizeTargetTeam?: (team: RawSavedViewTeam) => void;
}

const TEAM_SELECT = {
  id: true,
  key: true,
  name: true,
  archivedAt: true,
} as const;

const FILTER_TEAM_INVALID_MESSAGE = "Wybrany zespół nie istnieje albo nie masz do niego dostępu";

function toInputJsonObject(filters: SavedViewFilters): Prisma.InputJsonObject {
  const result: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function personalLimitMessage(): string {
  return `Masz już ${MAX_SAVED_VIEWS_PER_OWNER} widoków osobistych. Usuń któryś, zanim dodasz nowy.`;
}

function teamLimitMessage(teamKey: string): string {
  return `Zespół ${teamKey} ma już ${MAX_SAVED_VIEWS_PER_TEAM} widoków.`;
}

async function lockSavedViewOwnerScope(tx: Tx, organizationId: string, ownerAccountId: string): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        'kivotasks:saved_views:owner:' || ${organizationId}::uuid::text || ':' || ${ownerAccountId}::uuid::text,
        0
      )
    )
  `;
}

async function lockSavedViewTeamScope(tx: Tx, teamId: string): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended('kivotasks:saved_views:team:' || ${teamId}::uuid::text, 0)
    )
  `;
}

async function lockActiveTeam(tx: Tx, teamId: string): Promise<RawSavedViewTeam | null> {
  const rows = await tx.$queryRaw<RawSavedViewTeam[]>`
    SELECT "id"::text AS "id",
           "key",
           "name",
           "archived_at" AS "archivedAt"
    FROM "public"."teams"
    WHERE "id" = ${teamId}::uuid
      AND "archived_at" IS NULL
    FOR SHARE
  `;
  return rows[0] ?? null;
}

async function lockSavedViewRow(tx: Tx, viewId: string): Promise<RawSavedView | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      organizationId: string;
      ownerAccountId: string;
      teamId: string | null;
      name: string;
      description: string | null;
      filters: unknown;
      layout: SavedViewLayout;
      sort: string;
      sortOrder: number;
      createdAt: Date;
      updatedAt: Date;
      teamKey: string | null;
      teamName: string | null;
      teamArchivedAt: Date | null;
    }[]
  >`
    SELECT sv."id"::text AS "id",
           sv."organization_id"::text AS "organizationId",
           sv."owner_account_id"::text AS "ownerAccountId",
           sv."team_id"::text AS "teamId",
           sv."name",
           sv."description",
           sv."filters",
           sv."layout"::text AS "layout",
           sv."sort",
           sv."sort_order" AS "sortOrder",
           sv."created_at" AS "createdAt",
           sv."updated_at" AS "updatedAt",
           t."key" AS "teamKey",
           t."name" AS "teamName",
           t."archived_at" AS "teamArchivedAt"
    FROM "public"."saved_views" sv
    LEFT JOIN "public"."teams" t ON t."id" = sv."team_id"
    WHERE sv."id" = ${viewId}::uuid
    FOR UPDATE OF sv
  `;

  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id,
    organizationId: row.organizationId,
    ownerAccountId: row.ownerAccountId,
    teamId: row.teamId,
    name: row.name,
    description: row.description,
    filters: row.filters,
    layout: row.layout,
    sort: row.sort,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    team:
      row.teamId !== null && row.teamKey !== null && row.teamName !== null
        ? {
            id: row.teamId,
            key: row.teamKey,
            name: row.teamName,
            archivedAt: row.teamArchivedAt,
          }
        : null,
  };
}

async function assertFilterTeamActive(tx: Tx, teamId: string): Promise<void> {
  const active = await tx.team.findFirst({
    where: { id: teamId, archivedAt: null },
    select: { id: true },
  });
  if (!active) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "filters.teamId", message: FILTER_TEAM_INVALID_MESSAGE },
    ]);
  }
}

export const prismaSavedViewsStore = {
  async listSavedViews(actor: Actor, params: ListSavedViewsStoreParams): Promise<RawSavedView[] | null> {
    return withUser(getDb(), actor, async (tx) => {
      if (params.teamId !== undefined) {
        const team = await tx.team.findFirst({
          where: { id: params.teamId, archivedAt: null },
          select: { id: true },
        });
        if (!team) return null;

        return tx.savedView.findMany({
          where: { teamId: team.id },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          include: { team: { select: TEAM_SELECT } },
        });
      }

      const personalRows = await tx.savedView.findMany({
        where: { ownerAccountId: actor.accountId, teamId: null },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: { team: { select: TEAM_SELECT } },
      });

      let teamRows: RawSavedView[] = [];
      if (params.readableTeamIds === "ALL") {
        teamRows = await tx.savedView.findMany({
          where: { teamId: { not: null }, team: { is: { archivedAt: null } } },
          orderBy: [{ team: { key: "asc" } }, { sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          include: { team: { select: TEAM_SELECT } },
        });
      } else if (params.readableTeamIds.length > 0) {
        teamRows = await tx.savedView.findMany({
          where: { teamId: { in: params.readableTeamIds }, team: { is: { archivedAt: null } } },
          orderBy: [{ team: { key: "asc" } }, { sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          include: { team: { select: TEAM_SELECT } },
        });
      }

      return [...personalRows, ...teamRows];
    });
  },

  async findSavedViewById(actor: Actor, viewId: string): Promise<RawSavedView | null> {
    return withUser(getDb(), actor, (tx) =>
      tx.savedView.findUnique({
        where: { id: viewId },
        include: { team: { select: TEAM_SELECT } },
      }),
    );
  },

  async createSavedView(
    actor: Actor,
    input: CreateSavedViewStoreInput,
    authorizeTeam?: (team: RawSavedViewTeam) => void,
  ): Promise<RawSavedView> {
    return withUser(getDb(), actor, async (tx) => {
      let sortOrder = input.sortOrder;

      if (input.teamId !== null) {
        const team = await lockActiveTeam(tx, input.teamId);
        if (!team) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
        }
        authorizeTeam?.(team);

        await lockSavedViewTeamScope(tx, team.id);
        const existingCount = await tx.savedView.count({ where: { teamId: team.id } });
        if (existingCount >= MAX_SAVED_VIEWS_PER_TEAM) {
          throw new ApiFailure(409, "CONFLICT", teamLimitMessage(team.key));
        }

        if (sortOrder === undefined) {
          const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
            SELECT MAX("sort_order") AS "maxSort"
            FROM "public"."saved_views"
            WHERE "team_id" = ${team.id}::uuid
          `;
          const maxSort = maxRows[0]?.maxSort;
          sortOrder = maxSort === null || maxSort === undefined ? 1000 : maxSort + 1000;
        }
      } else {
        if (input.filters.teamId !== undefined) {
          await assertFilterTeamActive(tx, input.filters.teamId);
        }

        await lockSavedViewOwnerScope(tx, actor.organizationId, actor.accountId);
        const existingCount = await tx.savedView.count({
          where: { ownerAccountId: actor.accountId, teamId: null },
        });
        if (existingCount >= MAX_SAVED_VIEWS_PER_OWNER) {
          throw new ApiFailure(409, "CONFLICT", personalLimitMessage());
        }

        if (sortOrder === undefined) {
          const maxRows = await tx.$queryRaw<{ maxSort: number | null }[]>`
            SELECT MAX("sort_order") AS "maxSort"
            FROM "public"."saved_views"
            WHERE "owner_account_id" = ${actor.accountId}::uuid
              AND "team_id" IS NULL
          `;
          const maxSort = maxRows[0]?.maxSort;
          sortOrder = maxSort === null || maxSort === undefined ? 1000 : maxSort + 1000;
        }
      }

      const now = new Date();
      const id = uuidv7(now.getTime());

      return tx.savedView.create({
        data: {
          id,
          organizationId: actor.organizationId,
          ownerAccountId: actor.accountId,
          teamId: input.teamId,
          name: input.name,
          description: input.description,
          filters: toInputJsonObject(input.filters),
          layout: input.layout,
          sort: input.sort,
          sortOrder,
          createdAt: now,
          updatedAt: now,
        },
        include: { team: { select: TEAM_SELECT } },
      });
    });
  },

  async updateSavedView(
    actor: Actor,
    viewId: string,
    prepareUpdate: (existing: RawSavedView) => PreparedSavedViewUpdate,
  ): Promise<RawSavedView> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await lockSavedViewRow(tx, viewId);
      if (!existing) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono widoku");
      }

      const plan = prepareUpdate(existing);

      if (plan.isChangingTeam) {
        if (plan.teamId !== null) {
          const targetTeam = await lockActiveTeam(tx, plan.teamId);
          if (!targetTeam) {
            throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
          }
          plan.authorizeTargetTeam?.(targetTeam);

          await lockSavedViewTeamScope(tx, targetTeam.id);
          const count = await tx.savedView.count({ where: { teamId: targetTeam.id } });
          if (count >= MAX_SAVED_VIEWS_PER_TEAM) {
            throw new ApiFailure(409, "CONFLICT", teamLimitMessage(targetTeam.key));
          }
        } else {
          if (plan.validateFilterTeamActive && plan.filters.teamId !== undefined) {
            await assertFilterTeamActive(tx, plan.filters.teamId);
          }

          await lockSavedViewOwnerScope(tx, actor.organizationId, existing.ownerAccountId);
          const count = await tx.savedView.count({
            where: { ownerAccountId: existing.ownerAccountId, teamId: null },
          });
          if (count >= MAX_SAVED_VIEWS_PER_OWNER) {
            throw new ApiFailure(409, "CONFLICT", personalLimitMessage());
          }
        }
      } else if (plan.teamId === null && plan.validateFilterTeamActive && plan.filters.teamId !== undefined) {
        await assertFilterTeamActive(tx, plan.filters.teamId);
      }

      return tx.savedView.update({
        where: { id: viewId },
        data: {
          teamId: plan.teamId,
          name: plan.name,
          description: plan.description,
          filters: toInputJsonObject(plan.filters),
          layout: plan.layout,
          sort: plan.sort,
          sortOrder: plan.sortOrder,
          updatedAt: new Date(),
        },
        include: { team: { select: TEAM_SELECT } },
      });
    });
  },

  async deleteSavedView(actor: Actor, viewId: string, authorize: (existing: RawSavedView) => void): Promise<void> {
    await withUser(getDb(), actor, async (tx) => {
      const existing = await lockSavedViewRow(tx, viewId);
      if (!existing) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono widoku");
      }
      authorize(existing);
      await tx.savedView.delete({ where: { id: viewId } });
    });
  },
};
