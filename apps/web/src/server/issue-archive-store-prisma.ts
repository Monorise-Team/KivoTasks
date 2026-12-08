import "server-only";
import type { Tx } from "@kivotasks/db";
import { insertIssueEvents, lockDefaultCanceledState } from "./issues-store-prisma";

/** Najwięcej zadań zespołu archiwizowanych albo anulowanych w jednym przebiegu zadania w tle. */
export const ARCHIVE_JOB_BATCH_LIMIT = 500;

export interface TeamArchiveMaintenanceInput {
  readonly organizationId: string;
  readonly teamId: string;
  readonly autoArchiveMonths: number;
  /** `null`: samoczynne anulowanie wyłączone. */
  readonly autoCloseMonths: number | null;
  readonly now: Date;
  readonly limit?: number;
}

export interface TeamArchiveMaintenanceResult {
  readonly archived: number;
  readonly closed: number;
  /** Anulowanie włączone, ale zespół nie ma aktywnego statusu anulowania. */
  readonly closeSkipped: boolean;
}

/**
 * Jeden przebieg archiwum dla zespołu, w transakcji z ustawioną firmą (RLS):
 * - zadania zamknięte albo anulowane dawniej niż `autoArchiveMonths` miesięcy temu trafiają do archiwum
 *   (wpis systemowy `ARCHIVED` z `reason: "AUTO"`),
 * - przy włączonym `autoCloseMonths` zadania z backlogu (nigdy z triage) bez zmian od tylu miesięcy przechodzą
 *   do pierwszego aktywnego statusu anulowania (wpis systemowy `STATE_CHANGED` z `reason: "AUTO_CLOSE"`).
 * Wiersze zajęte przez inne transakcje pomija (`SKIP LOCKED`), więc nie czeka na edycję zadań; dostaną się
 * do kolejnego przebiegu. Wpisy systemowe nie trafiają do skrzynek (jak w zadaniu w tle cykli).
 */
export async function runTeamArchiveMaintenance(
  tx: Tx,
  input: TeamArchiveMaintenanceInput,
): Promise<TeamArchiveMaintenanceResult> {
  const limit = input.limit ?? ARCHIVE_JOB_BATCH_LIMIT;
  const archived = await archiveOldClosedIssues(tx, input, limit);
  if (input.autoCloseMonths === null) {
    return { archived, closed: 0, closeSkipped: false };
  }
  const closed = await closeStaleBacklogIssues(tx, input, input.autoCloseMonths, limit);
  return { archived, closed: closed ?? 0, closeSkipped: closed === null };
}

async function archiveOldClosedIssues(tx: Tx, input: TeamArchiveMaintenanceInput, limit: number): Promise<number> {
  // Warunki odpowiadają indeksowi częściowemu issues_auto_archive_candidates_idx
  const candidates = await tx.$queryRaw<{ id: string }[]>`
    SELECT i."id"::text AS "id"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."team_id" = ${input.teamId}::uuid
      AND i."archived_at" IS NULL
      AND i."deleted_at" IS NULL
      AND (i."completed_at" IS NOT NULL OR i."canceled_at" IS NOT NULL)
      AND COALESCE(i."completed_at", i."canceled_at")
          < ${input.now}::timestamptz - make_interval(months => ${input.autoArchiveMonths}::int)
      AND s."category" IN ('COMPLETED'::"public"."WorkflowStateCategory", 'CANCELED'::"public"."WorkflowStateCategory")
    ORDER BY COALESCE(i."completed_at", i."canceled_at") ASC, i."id" ASC
    LIMIT ${limit}
    FOR UPDATE OF i SKIP LOCKED
  `;
  if (candidates.length === 0) return 0;

  const ids = candidates.map((row) => row.id);
  await tx.$executeRaw`
    UPDATE "public"."issues"
    SET "archived_at" = ${input.now}, "updated_at" = ${input.now}
    WHERE "id" = ANY(${ids}::uuid[])
  `;
  await insertIssueEvents(
    tx,
    ids.map((issueId) => ({
      organizationId: input.organizationId,
      teamId: input.teamId,
      issueId,
      actorAccountId: null,
      type: "ARCHIVED" as const,
      before: null,
      after: { reason: "AUTO" },
      createdAt: input.now,
    })),
  );
  return ids.length;
}

/** Zwraca liczbę anulowanych zadań albo `null`, gdy zespół nie ma aktywnego statusu anulowania. */
async function closeStaleBacklogIssues(
  tx: Tx,
  input: TeamArchiveMaintenanceInput,
  months: number,
  limit: number,
): Promise<number | null> {
  // Status bierzemy FOR SHARE przed zadaniami: jego archiwizacja czeka, a zadania i tak pomijamy, gdy są zajęte
  const canceledState = await lockDefaultCanceledState(tx, input.teamId);
  if (!canceledState) return null;

  const candidates = await tx.$queryRaw<{ id: string; stateId: string; stateName: string }[]>`
    SELECT i."id"::text AS "id", s."id"::text AS "stateId", s."name" AS "stateName"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."team_id" = ${input.teamId}::uuid
      AND i."archived_at" IS NULL
      AND i."deleted_at" IS NULL
      AND s."category" = 'BACKLOG'::"public"."WorkflowStateCategory"
      AND i."updated_at" < ${input.now}::timestamptz - make_interval(months => ${months}::int)
    ORDER BY i."updated_at" ASC, i."id" ASC
    LIMIT ${limit}
    FOR UPDATE OF i SKIP LOCKED
  `;
  if (candidates.length === 0) return 0;

  // Znaczniki jak przy zwykłej zmianie na status anulowania (computeStateTimestamps): start zostaje,
  // zamknięcie znika, anulowanie dostaje bieżący czas
  const ids = candidates.map((row) => row.id);
  await tx.$executeRaw`
    UPDATE "public"."issues"
    SET "state_id" = ${canceledState.id}::uuid,
        "completed_at" = NULL,
        "canceled_at" = COALESCE("canceled_at", ${input.now}),
        "updated_at" = ${input.now}
    WHERE "id" = ANY(${ids}::uuid[])
  `;
  await insertIssueEvents(
    tx,
    candidates.map((row) => ({
      organizationId: input.organizationId,
      teamId: input.teamId,
      issueId: row.id,
      actorAccountId: null,
      type: "STATE_CHANGED" as const,
      before: { stateId: row.stateId, stateName: row.stateName },
      after: { stateId: canceledState.id, stateName: canceledState.name, reason: "AUTO_CLOSE" },
      createdAt: input.now,
    })),
  );
  return ids.length;
}
