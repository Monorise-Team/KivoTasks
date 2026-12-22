import "server-only";
import { createPersonRemovals, type PersonRemoval, type PersonRemovals } from "@monorise-team/sdk";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { setTransactionOrganization, type PrismaClient, type Tx } from "@kivotasks/db";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { getDb } from "./db";
import { PERSON_LIST_ANONYMIZED_NAME } from "./person-lists-helpers";
import { anonymizeEmployeePersonListsInTx } from "./person-lists-store";
import { anonymizeEmployeeTimeNotesInTx } from "./time-store-prisma";

/**
 * Usunięcie danych osoby (K-26, ADR-0120). Core zastępuje imię i nazwisko wpisem „Usunięta osoba #1”, a KivoTasks usuwa
 * to, co należało tylko do tej osoby, i jej nazwisko z treści, które sam zapisał. Zadania i komentarze zostają jako
 * praca firmy. Niczego nie trzeba przechowywać z mocy prawa, więc całość dzieje się od razu.
 */

type RawTx = Pick<Tx, "$executeRaw" | "$queryRaw">;

export interface RemovedPerson {
  readonly requestId: string;
  readonly organizationId: string;
  readonly employeeId: string;
  /** Dawne konto osoby; `null`, gdy go nie miała. */
  readonly accountId: string | null;
}

/** Czy dane tej osoby już usunięto. Spóźnione zdarzenie z HiraHR nie może ich przywrócić. */
export async function isPersonRemoved(
  tx: Pick<Tx, "$queryRaw">,
  organizationId: string,
  employeeId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "public"."person_removals"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  return rows.length > 0;
}

/** Usuwa dane zapisane na koncie osoby, a z komentarzy jej nazwisko we wzmiankach `@[Jan Kowalski](<konto>)`. */
async function removeAccountData(tx: RawTx, organizationId: string, accountId: string): Promise<void> {
  await tx.$executeRaw`DELETE FROM "auth"."sessions" WHERE "account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."inbox_items"
    WHERE "organization_id" = ${organizationId}::uuid AND "recipient_account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"
    WHERE "organization_id" = ${organizationId}::uuid AND "account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."project_members"
    WHERE "organization_id" = ${organizationId}::uuid AND "account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."slack_user_links"
    WHERE "organization_id" = ${organizationId}::uuid AND "account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."issue_timers"
    WHERE "organization_id" = ${organizationId}::uuid AND "account_id" = ${accountId}::uuid`;
  // Widok udostępniony zespołowi zostaje, bo korzystają z niego inne osoby
  await tx.$executeRaw`DELETE FROM "public"."saved_views"
    WHERE "organization_id" = ${organizationId}::uuid AND "owner_account_id" = ${accountId}::uuid
      AND "team_id" IS NULL`;
  await tx.$executeRaw`UPDATE "public"."issue_comments"
    SET "body" = regexp_replace(
      "body",
      '@\\[[^]\\r\\n]{1,120}\\]\\((' || ${accountId}::text || ')\\)',
      '@[' || ${PERSON_LIST_ANONYMIZED_NAME}::text || '](\\1)',
      'gi')
    WHERE "organization_id" = ${organizationId}::uuid AND "body" ILIKE '%](' || ${accountId}::text || ')%'`;
}

/**
 * Usuwa dane osoby w transakcji odbioru zdarzenia i zapisuje zlecenie. Core dowie się o wyniku z pętli w tle
 * (`startPersonRemovals`). Powtórzone zlecenie nic nie zmienia.
 */
export async function removePersonInTx(tx: RawTx, person: RemovedPerson): Promise<void> {
  const { requestId, organizationId, employeeId, accountId } = person;
  const added = await tx.$executeRaw`
    INSERT INTO "public"."person_removals" ("request_id", "organization_id", "employee_id")
    VALUES (${requestId}::uuid, ${organizationId}::uuid, ${employeeId}::uuid)
    ON CONFLICT DO NOTHING`;
  if (added === 0) return;

  await setTransactionOrganization(tx, organizationId);
  await anonymizeEmployeeTimeNotesInTx(tx, organizationId, employeeId);
  await anonymizeEmployeePersonListsInTx(tx, organizationId, employeeId);
  await tx.$executeRaw`DELETE FROM "public"."employee_absences"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  if (accountId !== null) await removeAccountData(tx, organizationId, accountId);
}

/** Zlecenia usunięcia danych w bazie KivoTasks dla `createPersonRemovals`; nic nie zostaje, więc nic nie wygasa. */
export function createPersonRemovalStore(db: PrismaClient) {
  return {
    listExpired: async () => [],
    purge: async () => {},
    listUnconfirmed: async (): Promise<PersonRemoval[]> => {
      const rows = await db.personRemoval.findMany({ where: { confirmedAt: null }, orderBy: { requestId: "asc" } });
      return rows.map(({ requestId, organizationId, employeeId }) => ({
        requestId,
        organizationId,
        employeeId,
        retention: null,
      }));
    },
    markConfirmed: async ({ requestId }: PersonRemoval) => {
      await db.personRemoval.update({ where: { requestId }, data: { confirmedAt: new Date() } });
    },
  };
}

export function createKivoTasksPersonRemovals(db: PrismaClient = getDb()): PersonRemovals {
  return createPersonRemovals({
    core: { completeProductDataRequest: (request) => getDataRequestsCoreClient().completeProductDataRequest(request) },
    productKey: KIVOTASKS_PERMISSIONS.product,
    store: createPersonRemovalStore(db),
    intervalMs: config.personRemovalsIntervalMs,
    onError: (error, removal) => {
      console.warn(
        `[kivotasks.person-removals] Zlecenie ${removal?.requestId ?? "(odczyt z bazy)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopPersonRemovals?: (() => void) | null };

/** Potwierdza zlecenia w Core, gdy `config.personRemovalsIntervalMs > 0`. */
export function startPersonRemovals(): void {
  if (processGlobal.__kivotasksStopPersonRemovals || config.personRemovalsIntervalMs <= 0) return;
  processGlobal.__kivotasksStopPersonRemovals = createKivoTasksPersonRemovals().start();
}
