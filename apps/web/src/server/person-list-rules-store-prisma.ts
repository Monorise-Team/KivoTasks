import "server-only";
import type { PersonListKind, PersonListRuleTemplate } from "@kivotasks/contracts";
import { withUser, type Actor } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";

export interface StoredPersonListRule {
  readonly kind: PersonListKind;
  readonly template: PersonListRuleTemplate | null;
  readonly updatedAt: string | null;
}

const TEMPLATE_NOT_IN_TEAM_MESSAGE = "Wybrany szablon nie należy do tego zespołu";

/**
 * Zwraca zapisane reguły przyjęć i odejść zespołu (`null`, gdy zespołu nie ma albo jest w archiwum).
 */
export async function listTeamPersonListRules(actor: Actor, teamId: string): Promise<StoredPersonListRule[] | null> {
  return withUser(getDb(), actor, async (tx) => {
    const team = await tx.team.findFirst({
      where: { id: teamId, archivedAt: null },
      select: { id: true },
    });
    if (!team) return null;

    const rows = await tx.personListRule.findMany({
      where: { teamId },
      select: {
        kind: true,
        updatedAt: true,
        template: {
          select: {
            id: true,
            name: true,
            _count: { select: { subtasks: true } },
          },
        },
      },
    });

    return rows.map((row) => ({
      kind: row.kind,
      template: {
        id: row.template.id,
        name: row.template.name,
        subtaskCount: row.template._count.subtasks,
      },
      updatedAt: row.updatedAt.toISOString(),
    }));
  });
}

/**
 * Ustawia albo wyłącza (`templateId === null`) regułę przyjęć i odejść zespołu.
 * Blokada wiersza zespołu i szablonu (`teams` -> `issue_templates`, `FOR SHARE`) chroni przed
 * równoległym usunięciem szablonu (`deleteIssueTemplate` bierze `FOR UPDATE` w tej samej kolejności).
 */
export async function setTeamPersonListRule(
  actor: Actor,
  teamId: string,
  kind: PersonListKind,
  templateId: string | null,
): Promise<StoredPersonListRule | null> {
  return withUser(getDb(), actor, async (tx) => {
    const teamRows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id"
      FROM "public"."teams"
      WHERE "id" = ${teamId}::uuid
        AND "archived_at" IS NULL
      FOR SHARE
    `;
    if (teamRows.length === 0) return null;

    if (templateId === null) {
      await tx.personListRule.deleteMany({ where: { teamId, kind } });
      return { kind, template: null, updatedAt: null };
    }

    const templateRows = await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT "id"::text AS "id", "name"
      FROM "public"."issue_templates"
      WHERE "id" = ${templateId}::uuid
        AND "team_id" = ${teamId}::uuid
      FOR SHARE
    `;
    const lockedTemplate = templateRows[0];
    if (!lockedTemplate) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "templateId", message: TEMPLATE_NOT_IN_TEAM_MESSAGE },
      ]);
    }

    const now = new Date();
    const saved = await tx.personListRule.upsert({
      where: { teamId_kind: { teamId, kind } },
      create: {
        organizationId: actor.organizationId,
        teamId,
        kind,
        templateId: lockedTemplate.id,
        updatedByAccountId: actor.accountId,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        templateId: lockedTemplate.id,
        updatedByAccountId: actor.accountId,
        updatedAt: now,
      },
      select: { updatedAt: true },
    });
    const subtaskCount = await tx.issueTemplateSubtask.count({ where: { templateId: lockedTemplate.id } });

    return {
      kind,
      template: {
        id: lockedTemplate.id,
        name: lockedTemplate.name,
        subtaskCount,
      },
      updatedAt: saved.updatedAt.toISOString(),
    };
  });
}
