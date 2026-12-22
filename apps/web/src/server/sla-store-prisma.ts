import "server-only";
import {
  SLA_WARNING_RATIO,
  type SlaDurationUnit,
  type SlaPriority,
  type TeamSlaRule,
  type TeamSlaSettings,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { withUser, type Actor, type Tx } from "@kivotasks/db";
import { getDb } from "./db";
import { insertInboxItems } from "./issues-store-prisma";
import { resolveSlaClock } from "./sla-clock";
import { planIssueSla, type IssueSlaFields, type SlaClock, type SlaRuleDuration } from "./sla-helpers";
import { enqueueSlackSlaBreaches } from "./slack-outbox-store";

/** Najwyżej tyle zadań firmy na jeden przebieg zadania w tle SLA (reszta w kolejnym przebiegu). */
export const SLA_JOB_BATCH_LIMIT = 500;

function toTeamSlaRule(row: { priority: number; unit: SlaDurationUnit; amount: number }): TeamSlaRule {
  return { priority: row.priority as SlaPriority, unit: row.unit, amount: row.amount };
}

/** Reguła SLA zespołu dla priorytetu; `null` dla „Brak priorytetu” i priorytetu bez reguły. */
export async function readTeamSlaRule(tx: Tx, teamId: string, priority: number): Promise<SlaRuleDuration | null> {
  if (priority < 1 || priority > 4) return null;
  const rule = await tx.teamSlaRule.findUnique({
    where: { teamId_priority: { teamId, priority } },
    select: { unit: true, amount: true },
  });
  return rule ? { unit: rule.unit, amount: rule.amount } : null;
}

export interface ResolveIssueSlaInput {
  readonly organizationId: string;
  readonly teamId: string;
  readonly current: IssueSlaFields;
  readonly category: WorkflowStateCategory;
  readonly closedAt: Date | null;
  readonly startNow: boolean;
  readonly priorityChanged: boolean;
  /** Priorytet po zmianie. */
  readonly priority: number;
  readonly now: Date;
  /** Wcześniej pobrany zegar firmy (żeby zadanie w tle nie robiło HTTP wewnątrz transakcji). */
  readonly clock?: SlaClock;
}

/**
 * Nowe znaczniki SLA zadania w transakcji zapisu (utworzenie, przyjęcie z triage, zmiana priorytetu albo statusu);
 * `null` = bez zmian. Regułę czyta tylko przy starcie albo zmianie priorytetu, a strefę i kalendarz firmy tylko przy
 * regule w dniach roboczych (pamięć podręczna, więc Core zwykle nie jest pytany).
 */
export async function resolveIssueSla(tx: Tx, input: ResolveIssueSlaInput): Promise<IssueSlaFields | null> {
  const needsRule = (input.startNow || input.priorityChanged) && input.category !== "TRIAGE";
  const rule = needsRule ? await readTeamSlaRule(tx, input.teamId, input.priority) : null;
  const preloadedClock = input.clock;
  return planIssueSla({
    current: input.current,
    category: input.category,
    closedAt: input.closedAt,
    startNow: input.startNow,
    priorityChanged: input.priorityChanged,
    rule,
    now: input.now,
    clock: preloadedClock
      ? async () => preloadedClock
      : (startedAt) => resolveSlaClock(input.organizationId, startedAt),
  });
}

/** Reguły SLA zespołu od najwyższego priorytetu; `null`, gdy zespołu nie ma albo jest w archiwum. */
export async function getTeamSlaSettings(actor: Actor, teamId: string): Promise<TeamSlaSettings | null> {
  return withUser(getDb(), actor, async (tx) => {
    const team = await tx.team.findFirst({ where: { id: teamId, archivedAt: null }, select: { id: true } });
    if (!team) return null;
    const rules = await tx.teamSlaRule.findMany({
      where: { teamId },
      select: { priority: true, unit: true, amount: true },
      orderBy: { priority: "asc" },
    });
    return { rules: rules.map(toTeamSlaRule) };
  });
}

/**
 * Zastępuje reguły SLA zespołu. Blokada wiersza zespołu szereguje równoległe zapisy. Istniejące terminy zadań zostają:
 * nowe reguły działają przy nowych startach SLA i zmianach priorytetu.
 */
export async function replaceTeamSlaRules(
  actor: Actor,
  teamId: string,
  rules: readonly TeamSlaRule[],
): Promise<TeamSlaSettings | null> {
  return withUser(getDb(), actor, async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "public"."teams"
      WHERE "id" = ${teamId}::uuid AND "archived_at" IS NULL
      FOR UPDATE
    `;
    if (locked.length === 0) return null;

    await tx.teamSlaRule.deleteMany({ where: { teamId } });
    if (rules.length > 0) {
      await tx.teamSlaRule.createMany({
        data: rules.map((rule) => ({
          organizationId: actor.organizationId,
          teamId,
          priority: rule.priority,
          unit: rule.unit,
          amount: rule.amount,
        })),
      });
    }
    const sorted = [...rules].sort((a, b) => a.priority - b.priority);
    return { rules: sorted.map(toTeamSlaRule) };
  });
}

export interface SlaMaintenanceResult {
  readonly warned: number;
  readonly breached: number;
}

/**
 * Jeden przebieg SLA firmy (transakcja z RLS tej firmy): otwarte zadania po 80% czasu dostają ostrzeżenie, a po
 * terminie znacznik przekroczenia. Osoba przypisana dostaje wpis systemowy w skrzynce (`SLA_WARNING` albo
 * `SLA_BREACHED`); przy przekroczeniu bez wcześniejszego ostrzeżenia wysyłamy tylko przekroczenie. Data zmiany
 * zadania zostaje, bo to nie jest zmiana treści. Zadania zajęte przez inną transakcję czekają na kolejny przebieg.
 */
export async function runSlaMaintenance(
  tx: Tx,
  input: { readonly organizationId: string; readonly now: Date; readonly limit?: number },
): Promise<SlaMaintenanceResult> {
  const limit = input.limit ?? SLA_JOB_BATCH_LIMIT;
  const candidates = await tx.$queryRaw<
    { id: string; teamId: string; assigneeAccountId: string | null; dueAt: Date; warnedAt: Date | null }[]
  >`
    SELECT i."id"::text AS "id", i."team_id"::text AS "teamId", i."assignee_account_id"::text AS "assigneeAccountId",
           i."sla_due_at" AS "dueAt", i."sla_warned_at" AS "warnedAt"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    JOIN "public"."teams" t ON t."id" = i."team_id"
    WHERE i."sla_due_at" IS NOT NULL
      AND i."sla_breached_at" IS NULL
      AND i."deleted_at" IS NULL
      AND i."archived_at" IS NULL
      AND t."archived_at" IS NULL
      AND s."category" IN (
        'BACKLOG'::"public"."WorkflowStateCategory",
        'UNSTARTED'::"public"."WorkflowStateCategory",
        'STARTED'::"public"."WorkflowStateCategory"
      )
      AND (
        i."sla_due_at" <= ${input.now}
        OR (
          i."sla_warned_at" IS NULL
          AND i."sla_started_at" + (i."sla_due_at" - i."sla_started_at") * ${SLA_WARNING_RATIO}::float8 <= ${input.now}
        )
      )
    ORDER BY i."sla_due_at" ASC, i."id" ASC
    LIMIT ${limit}
    FOR UPDATE OF i SKIP LOCKED
  `;
  if (candidates.length === 0) return { warned: 0, breached: 0 };

  const now = input.now;
  const breached = candidates.filter((row) => row.dueAt.getTime() <= now.getTime());
  const warned = candidates.filter((row) => row.dueAt.getTime() > now.getTime());

  if (breached.length > 0) {
    await tx.$executeRaw`
      UPDATE "public"."issues"
      SET "sla_breached_at" = "sla_due_at"
      WHERE "id" = ANY(${breached.map((row) => row.id)}::uuid[])
    `;
  }
  if (warned.length > 0) {
    await tx.$executeRaw`
      UPDATE "public"."issues"
      SET "sla_warned_at" = ${now}
      WHERE "id" = ANY(${warned.map((row) => row.id)}::uuid[])
    `;
  }

  const inbox = [
    ...breached.map((row) => ({ row, kind: "SLA_BREACHED" as const })),
    ...warned.map((row) => ({ row, kind: "SLA_WARNING" as const })),
  ].flatMap(({ row, kind }) =>
    row.assigneeAccountId
      ? [
          {
            organizationId: input.organizationId,
            recipientAccountId: row.assigneeAccountId,
            kind,
            issueId: row.id,
            actorAccountId: null,
            commentId: null,
            createdAt: now,
          },
        ]
      : [],
  );
  await insertInboxItems(tx, inbox);
  await enqueueSlackSlaBreaches(tx, {
    organizationId: input.organizationId,
    issues: breached.map((row) => ({ id: row.id, teamId: row.teamId })),
    now,
  });

  return { warned: warned.length, breached: breached.length };
}
