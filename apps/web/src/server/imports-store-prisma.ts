import "server-only";
import {
  COLOR_TOKENS,
  IMPORT_MAX_NEW_LABELS,
  type ImportBatch,
  type ImportBatchStatus,
  type ImportColumnMapping,
  type ImportSource,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";
import type { ParsedImportCsv } from "./import-csv";
import { buildImportPlan, type ImportTeamLabel, type ImportTeamMember, type ImportTeamState } from "./import-helpers";
import { formatIssueIdentifier, parseDateOnly } from "./issue-helpers";
import { insertIssueEvents, lockTeamIssueHierarchy, type PendingIssueEventRow } from "./issues-store-prisma";
import { PERMISSION_DENIED_MESSAGE } from "./permissions";
import { purgeIssuesTimeInTx } from "./time-store-prisma";

/** Limit czasu transakcji dla dużego importu lub cofnięcia (do 5000 zadań). */
const IMPORT_TX_TIMEOUT_MS = 60_000;
/** Rozmiar paczki dla operacji wsadowych (`createMany`, `insertIssueEvents`). */
const IMPORT_CHUNK_SIZE = 500;
/** Maksymalna liczba ostatnich importów zwracanych na liście zespołu. */
export const IMPORT_BATCH_LIST_LIMIT = 50;

const TEAM_NOT_FOUND_MESSAGE = "Nie znaleziono zespołu";
const IMPORT_NOT_FOUND_MESSAGE = "Nie znaleziono importu";
const IMPORT_ALREADY_UNDONE_MESSAGE = "Ten import został już cofnięty";

interface ImportBatchRow {
  id: string;
  organizationId: string;
  teamId: string;
  source: ImportSource;
  status: ImportBatchStatus;
  fileName: string;
  fileSize: number;
  rowCount: number;
  importedCount: number;
  skippedCount: number;
  createdLabelCount: number;
  createdByAccountId: string;
  createdAt: Date;
  undoneAt: Date | null;
  undoneByAccountId: string | null;
}

function serializeImportBatch(row: ImportBatchRow, activeIssueCount: number): ImportBatch {
  return {
    id: row.id,
    organizationId: row.organizationId,
    teamId: row.teamId,
    source: row.source,
    status: row.status,
    fileName: row.fileName,
    fileSize: row.fileSize,
    rowCount: row.rowCount,
    importedCount: row.importedCount,
    skippedCount: row.skippedCount,
    createdLabelCount: row.createdLabelCount,
    createdByAccountId: row.createdByAccountId,
    createdAt: row.createdAt.toISOString(),
    undoneAt: row.undoneAt ? row.undoneAt.toISOString() : null,
    undoneByAccountId: row.undoneByAccountId,
    activeIssueCount,
  };
}

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

async function readActiveStatesAndLabels(
  tx: Tx,
  teamId: string,
): Promise<{ states: ImportTeamState[]; labels: ImportTeamLabel[] } | null> {
  const team = await tx.team.findFirst({
    where: { id: teamId, archivedAt: null },
    select: { id: true },
  });
  if (!team) return null;

  const stateRows = await tx.workflowState.findMany({
    where: { teamId, archivedAt: null, category: { not: "TRIAGE" } },
    select: { id: true, name: true, category: true, position: true },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
  const labelRows = await tx.label.findMany({
    where: { teamId, archivedAt: null },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  return {
    states: stateRows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category as WorkflowStateCategory,
      position: row.position,
    })),
    labels: labelRows,
  };
}

export interface CreateImportBatchStoreInput {
  readonly teamId: string;
  readonly fileName: string;
  readonly csv: ParsedImportCsv;
  readonly members: readonly ImportTeamMember[];
  readonly timeZone: string;
  readonly now: Date;
  readonly mapping?: ImportColumnMapping;
  readonly statusMap?: Readonly<Record<string, string | null>>;
  readonly assigneeMap?: Readonly<Record<string, string | null>>;
}

export interface UndoImportBatchResult {
  readonly batch: ImportBatch;
  readonly deletedAttachmentKeys: readonly string[];
  /** Cofnięcie importu zmieniło dzienne sumy czasu pracy osób (K-09): po zatwierdzeniu wysyłamy outbox. */
  readonly timeTotalsChanged: boolean;
}

export interface UndoImportAccessCheck {
  readonly canReadTeam: (teamId: string) => boolean;
  readonly canManageTeam: (teamId: string) => boolean;
}

export const prismaImportsStore = {
  /** Pobiera aktywne statusy (poza TRIAGE) i aktywne etykiety zespołu na potrzeby podglądu. */
  async readTeamImportContext(
    actor: Actor,
    teamId: string,
  ): Promise<{ states: ImportTeamState[]; labels: ImportTeamLabel[] } | null> {
    return withUser(getDb(), actor, (tx) => readActiveStatesAndLabels(tx, teamId));
  },

  /** Lista do 50 ostatnich importów zespołu (od najnowszych) wraz z liczbą aktywnych zadań z każdego importu. */
  async listImportBatches(actor: Actor, teamId: string): Promise<ImportBatch[]> {
    return withUser(getDb(), actor, async (tx) => {
      const team = await tx.team.findFirst({
        where: { id: teamId, archivedAt: null },
        select: { id: true },
      });
      if (!team) {
        throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
      }

      const batches = await tx.importBatch.findMany({
        where: { teamId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: IMPORT_BATCH_LIST_LIMIT,
      });

      if (batches.length === 0) return [];

      const batchIds = batches.map((batch) => batch.id);
      const countRows = await tx.$queryRaw<{ importBatchId: string; count: number }[]>`
        SELECT "import_batch_id"::text AS "importBatchId", COUNT(*)::int AS "count"
        FROM "public"."issues"
        WHERE "team_id" = ${teamId}::uuid
          AND "deleted_at" IS NULL
          AND "import_batch_id" = ANY(${batchIds}::uuid[])
        GROUP BY "import_batch_id"
      `;
      const countsByBatchId = new Map<string, number>();
      for (const row of countRows) {
        countsByBatchId.set(row.importBatchId, row.count);
      }

      return batches.map((batch) => serializeImportBatch(batch as ImportBatchRow, countsByBatchId.get(batch.id) ?? 0));
    });
  },

  /**
   * Przelicza plan importu od nowa w jednej transakcji RLS, blokuje wybrane statusy i etykiety,
   * przydziela blok numerów zadań, tworzy brakujące etykiety, zadania, etykiety zadań,
   * zdarzenia `CREATED` i subskrypcje wyłącznie dla osób przypisanych (bez skrzynki, e-maili i SLA).
   */
  async createImportBatch(actor: Actor, input: CreateImportBatchStoreInput): Promise<ImportBatch> {
    return withUser(
      getDb(),
      actor,
      async (tx) => {
        const context = await readActiveStatesAndLabels(tx, input.teamId);
        if (!context) {
          throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
        }

        const plan = buildImportPlan({
          fileName: input.fileName,
          csv: input.csv,
          states: context.states,
          labels: context.labels,
          members: input.members,
          timeZone: input.timeZone,
          now: input.now,
          mapping: input.mapping,
          statusMap: input.statusMap,
          assigneeMap: input.assigneeMap,
        });

        if (plan.preview.mapping.title === null) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "mapping", message: "Wybierz kolumnę z tytułem zadania" },
          ]);
        }

        if (plan.newLabels.length > IMPORT_MAX_NEW_LABELS) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "labels", message: `Import utworzyłby ponad ${IMPORT_MAX_NEW_LABELS} nowych etykiet` },
          ]);
        }

        if (plan.importableIssues.length === 0) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "W pliku nie ma wierszy do zaimportowania");
        }

        // 1. Blokada wybranych statusów FOR SHARE (muszą nadal istnieć, być aktywne i spoza TRIAGE)
        const usedStateIds = [...new Set(plan.importableIssues.map((issue) => issue.stateId))];
        const lockedStates = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id"::text AS "id"
          FROM "public"."workflow_states"
          WHERE "id" = ANY(${usedStateIds}::uuid[])
            AND "team_id" = ${input.teamId}::uuid
            AND "archived_at" IS NULL
            AND "category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
          FOR SHARE
        `;
        if (lockedStates.length !== usedStateIds.length) {
          throw new ApiFailure(409, "CONFLICT", "Wybrany status został w międzyczasie zmieniony lub usunięty");
        }

        // 2. Blokada istniejących używanych etykiet FOR SHARE i utworzenie brakujących
        const labelIdByLower = new Map<string, string>();
        let createdLabelCount = 0;

        if (plan.usedLabelNamesByLower.size > 0) {
          const neededLowerNames = [...plan.usedLabelNamesByLower.keys()];
          const lockedLabels = await tx.$queryRaw<{ id: string; name: string }[]>`
            SELECT "id"::text AS "id", "name"
            FROM "public"."labels"
            WHERE "team_id" = ${input.teamId}::uuid
              AND "archived_at" IS NULL
              AND lower("name") = ANY(${neededLowerNames}::text[])
            FOR SHARE
          `;
          for (const row of lockedLabels) {
            labelIdByLower.set(row.name.toLowerCase(), row.id);
          }

          let colorOffset = context.labels.length;
          for (const [lowerName, canonicalName] of plan.usedLabelNamesByLower.entries()) {
            if (labelIdByLower.has(lowerName)) continue;

            if (createdLabelCount >= IMPORT_MAX_NEW_LABELS) {
              throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
                { field: "labels", message: `Import utworzyłby ponad ${IMPORT_MAX_NEW_LABELS} nowych etykiet` },
              ]);
            }

            const newLabelId = uuidv7(input.now.getTime());
            const color = COLOR_TOKENS[colorOffset % COLOR_TOKENS.length]!;
            colorOffset += 1;

            const inserted = await tx.$queryRaw<{ id: string }[]>`
              INSERT INTO "public"."labels" ("id", "organization_id", "team_id", "name", "color", "created_at")
              VALUES (
                ${newLabelId}::uuid,
                ${actor.organizationId}::uuid,
                ${input.teamId}::uuid,
                ${canonicalName},
                ${color},
                ${input.now}
              )
              ON CONFLICT ("team_id", lower("name")) WHERE "archived_at" IS NULL DO NOTHING
              RETURNING "id"::text AS "id"
            `;

            if (inserted[0]) {
              labelIdByLower.set(lowerName, inserted[0].id);
              createdLabelCount += 1;
            } else {
              // Równoległa transakcja utworzyła tę samą etykietę: odczytujemy ją z blokadą FOR SHARE
              const existingConcurrent = await tx.$queryRaw<{ id: string }[]>`
                SELECT "id"::text AS "id"
                FROM "public"."labels"
                WHERE "team_id" = ${input.teamId}::uuid
                  AND "archived_at" IS NULL
                  AND lower("name") = lower(${canonicalName})
                LIMIT 1
                FOR SHARE
              `;
              if (!existingConcurrent[0]) {
                throw new ApiFailure(409, "CONFLICT", "Etykieta została zmieniona podczas importu, spróbuj ponownie");
              }
              labelIdByLower.set(lowerName, existingConcurrent[0].id);
            }
          }
        }

        // 3. Atomowe przydzielenie bloku numerów zadań i weryfikacja, że zespół nadal nie jest zarchiwizowany
        const issueCount = plan.importableIssues.length;
        const allocated = await tx.$queryRaw<{ firstNumber: number; key: string }[]>`
          UPDATE "public"."teams"
          SET "next_issue_number" = "next_issue_number" + ${issueCount}::int,
              "updated_at" = CURRENT_TIMESTAMP
          WHERE "id" = ${input.teamId}::uuid
            AND "archived_at" IS NULL
          RETURNING ("next_issue_number" - ${issueCount}::int) AS "firstNumber", "key"
        `;
        if (allocated.length === 0) {
          throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
        }
        const firstNumber = allocated[0]!.firstNumber;
        const teamKey = allocated[0]!.key;

        // 4. Utworzenie wiersza import_batches
        const batchId = uuidv7(input.now.getTime());
        const batchRow = await tx.importBatch.create({
          data: {
            id: batchId,
            organizationId: actor.organizationId,
            teamId: input.teamId,
            source: plan.preview.source,
            status: "COMPLETED",
            fileName: input.fileName,
            fileSize: plan.preview.fileSize,
            rowCount: plan.preview.rowCount,
            importedCount: issueCount,
            skippedCount: plan.preview.skippedCount,
            createdLabelCount,
            createdByAccountId: actor.accountId,
            createdAt: input.now,
            undoneAt: null,
            undoneByAccountId: null,
          },
        });

        // 5. Przygotowanie zadań, powiązań etykiet, zdarzeń CREATED i subskrypcji przypisanych osób
        const preparedRows = plan.importableIssues.map((issue, idx) => {
          const id = uuidv7(input.now.getTime());
          const number = firstNumber + idx;
          return { id, number, issue };
        });

        for (const chunk of chunkItems(preparedRows, IMPORT_CHUNK_SIZE)) {
          await tx.issue.createMany({
            data: chunk.map(({ id, number, issue }) => ({
              id,
              organizationId: actor.organizationId,
              teamId: input.teamId,
              number,
              title: issue.title,
              description: issue.description,
              stateId: issue.stateId,
              priority: issue.priority,
              assigneeAccountId: issue.assigneeAccountId,
              creatorAccountId: actor.accountId,
              dueDate: issue.dueDate ? parseDateOnly(issue.dueDate) : null,
              estimate: issue.estimate,
              parentId: null,
              projectId: null,
              projectMilestoneId: null,
              cycleId: null,
              requesterAccountId: null,
              sortOrder: number * 1000,
              startedAt: issue.stateCategory === "STARTED" ? input.now : null,
              completedAt: issue.stateCategory === "COMPLETED" ? issue.closedAt : null,
              canceledAt: issue.stateCategory === "CANCELED" ? issue.closedAt : null,
              createdAt: issue.createdAt,
              updatedAt: input.now,
              slaStartedAt: null,
              slaDueAt: null,
              slaWarnedAt: null,
              slaBreachedAt: null,
              importBatchId: batchId,
              importKey: issue.externalKey,
            })),
          });
        }

        const issueLabelRows: { issueId: string; labelId: string; organizationId: string; teamId: string }[] = [];
        for (const { id, issue } of preparedRows) {
          for (const lowerName of issue.labelLowerNames) {
            const labelId = labelIdByLower.get(lowerName);
            if (!labelId) continue;
            issueLabelRows.push({
              issueId: id,
              labelId,
              organizationId: actor.organizationId,
              teamId: input.teamId,
            });
          }
        }
        for (const chunk of chunkItems(issueLabelRows, IMPORT_CHUNK_SIZE)) {
          await tx.issueLabel.createMany({ data: chunk, skipDuplicates: true });
        }

        const createdEvents: PendingIssueEventRow[] = preparedRows.map(({ id, number, issue }) => ({
          organizationId: actor.organizationId,
          teamId: input.teamId,
          issueId: id,
          actorAccountId: actor.accountId,
          type: "CREATED",
          before: null,
          after: {
            identifier: formatIssueIdentifier(teamKey, number),
            title: issue.title,
            stateId: issue.stateId,
            stateName: issue.stateName,
            priority: issue.priority,
            assigneeAccountId: issue.assigneeAccountId,
            importBatchId: batchId,
          },
          createdAt: input.now,
        }));
        for (const chunk of chunkItems(createdEvents, IMPORT_CHUNK_SIZE)) {
          await insertIssueEvents(tx, chunk);
        }

        const subscriberRows = preparedRows
          .filter(({ issue }) => issue.assigneeAccountId !== null)
          .map(({ id, issue }) => ({
            issueId: id,
            accountId: issue.assigneeAccountId!,
            organizationId: actor.organizationId,
            createdAt: input.now,
          }));
        for (const chunk of chunkItems(subscriberRows, IMPORT_CHUNK_SIZE)) {
          await tx.issueSubscriber.createMany({ data: chunk, skipDuplicates: true });
        }

        return serializeImportBatch(batchRow as ImportBatchRow, issueCount);
      },
      { timeout: IMPORT_TX_TIMEOUT_MS },
    );
  },

  /**
   * Cofa import w jednej transakcji: blokuje wiersz `import_batches` (`FOR UPDATE`), sprawdza uprawnienia
   * i stan `COMPLETED`, blokuje hierarchię zadań zespołu, miękko usuwa zadania tego importu nadal należące
   * do zespołu importu, odpina ich podzadania spoza importu (`PARENT_CHANGED`), miękko usuwa aktywne
   * załączniki i dopisuje zdarzenia `DELETED`. Zwraca klucze S3 do usunięcia best-effort po zatwierdzeniu.
   */
  async undoImportBatch(actor: Actor, importId: string, access: UndoImportAccessCheck): Promise<UndoImportBatchResult> {
    return withUser(
      getDb(),
      actor,
      async (tx) => {
        const rows = await tx.$queryRaw<(ImportBatchRow & { teamKey: string; teamArchivedAt: Date | null })[]>`
          SELECT
            b."id"::text AS "id",
            b."organization_id"::text AS "organizationId",
            b."team_id"::text AS "teamId",
            b."source"::text AS "source",
            b."status"::text AS "status",
            b."file_name" AS "fileName",
            b."file_size" AS "fileSize",
            b."row_count" AS "rowCount",
            b."imported_count" AS "importedCount",
            b."skipped_count" AS "skippedCount",
            b."created_label_count" AS "createdLabelCount",
            b."created_by_account_id"::text AS "createdByAccountId",
            b."created_at" AS "createdAt",
            b."undone_at" AS "undoneAt",
            b."undone_by_account_id"::text AS "undoneByAccountId",
            t."key" AS "teamKey",
            t."archived_at" AS "teamArchivedAt"
          FROM "public"."import_batches" b
          JOIN "public"."teams" t ON t."id" = b."team_id"
          WHERE b."id" = ${importId}::uuid
          FOR UPDATE OF b
        `;
        const batch = rows[0];
        if (!batch || batch.teamArchivedAt !== null || !access.canReadTeam(batch.teamId)) {
          throw new ApiFailure(404, "NOT_FOUND", IMPORT_NOT_FOUND_MESSAGE);
        }
        if (!access.canManageTeam(batch.teamId)) {
          throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
        }
        if (batch.status === "UNDONE") {
          throw new ApiFailure(409, "CONFLICT", IMPORT_ALREADY_UNDONE_MESSAGE);
        }

        await lockTeamIssueHierarchy(tx, batch.teamId);
        const now = new Date();

        const targetIssues = await tx.issue.findMany({
          where: { importBatchId: batch.id, teamId: batch.teamId, deletedAt: null },
          select: { id: true, number: true },
          orderBy: { number: "asc" },
        });

        let deletedAttachmentKeys: string[] = [];
        let timeTotalsChanged = false;

        if (targetIssues.length > 0) {
          const targetIds = targetIssues.map((issue) => issue.id);
          const numberById = new Map(targetIssues.map((issue) => [issue.id, issue.number]));

          const externalChildren = await tx.$queryRaw<{ id: string; teamId: string; parentId: string }[]>`
            SELECT "id"::text AS "id", "team_id"::text AS "teamId", "parent_id"::text AS "parentId"
            FROM "public"."issues"
            WHERE "team_id" = ${batch.teamId}::uuid
              AND "parent_id" = ANY(${targetIds}::uuid[])
              AND NOT ("id" = ANY(${targetIds}::uuid[]))
              AND "deleted_at" IS NULL
          `;

          // Kolejność blokad zawsze issues -> issue_attachments (jak w softDeleteIssue)
          await tx.$executeRaw`
            UPDATE "public"."issues"
            SET "deleted_at" = ${now},
                "parent_id" = NULL
            WHERE "id" = ANY(${targetIds}::uuid[])
              AND "team_id" = ${batch.teamId}::uuid
              AND "deleted_at" IS NULL
          `;

          const deletedAttachments = await tx.$queryRaw<{ storageKey: string }[]>`
            UPDATE "public"."issue_attachments"
            SET "deleted_at" = ${now}
            WHERE "issue_id" = ANY(${targetIds}::uuid[])
              AND "deleted_at" IS NULL
            RETURNING "storage_key" AS "storageKey"
          `;
          deletedAttachmentKeys = deletedAttachments.map((row) => row.storageKey);
          timeTotalsChanged = await purgeIssuesTimeInTx(tx, actor.organizationId, targetIds, now);

          const eventsToInsert: PendingIssueEventRow[] = [];

          if (externalChildren.length > 0) {
            const childIds = externalChildren.map((child) => child.id);
            await tx.$executeRaw`
              UPDATE "public"."issues"
              SET "parent_id" = NULL
              WHERE "id" = ANY(${childIds}::uuid[])
                AND "deleted_at" IS NULL
            `;

            for (const child of externalChildren) {
              const parentId = child.parentId!;
              const parentNumber = numberById.get(parentId)!;
              eventsToInsert.push({
                organizationId: actor.organizationId,
                teamId: child.teamId,
                issueId: child.id,
                actorAccountId: actor.accountId,
                type: "PARENT_CHANGED",
                before: {
                  parentId,
                  parentIdentifier: formatIssueIdentifier(batch.teamKey, parentNumber),
                },
                after: { parentId: null, parentIdentifier: null },
                createdAt: now,
              });
            }
          }

          const deletedAtIso = now.toISOString();
          for (const issue of targetIssues) {
            eventsToInsert.push({
              organizationId: actor.organizationId,
              teamId: batch.teamId,
              issueId: issue.id,
              actorAccountId: actor.accountId,
              type: "DELETED",
              before: { deletedAt: null },
              after: { deletedAt: deletedAtIso },
              createdAt: now,
            });
          }

          for (const chunk of chunkItems(eventsToInsert, IMPORT_CHUNK_SIZE)) {
            await insertIssueEvents(tx, chunk);
          }
        }

        const updatedBatch = await tx.importBatch.update({
          where: { id: batch.id },
          data: {
            status: "UNDONE",
            undoneAt: now,
            undoneByAccountId: actor.accountId,
          },
        });

        return {
          batch: serializeImportBatch(updatedBatch as ImportBatchRow, 0),
          deletedAttachmentKeys,
          timeTotalsChanged,
        };
      },
      { timeout: IMPORT_TX_TIMEOUT_MS },
    );
  },
};
