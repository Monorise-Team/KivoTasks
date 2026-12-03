import "server-only";
import type { MemberAbsence } from "@kivotasks/contracts";
import { setTransactionOrganization, withUser, type Actor, type PrismaClient, type Tx } from "@kivotasks/db";
import {
  ABSENCE_UPCOMING_WINDOW_DAYS,
  addCalendarDays,
  selectDisplayAbsence,
  todayUtcDateOnly,
} from "./absences-helpers";
import { getDb } from "./db";
import { formatDateOnly, parseDateOnly } from "./issue-helpers";

export interface AbsenceSyncInput {
  readonly organizationId: string;
  readonly resourceId: string;
  readonly employeeId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly resourceVersion: number;
  readonly now?: Date;
}

/**
 * Atomowo zapisuje lub aktualizuje zatwierdzoną nieobecność pracownika z HiraHR w ramach otwartej
 * transakcji odbiorcy zdarzeń. Ustawia lokalny kontekst RLS dla firmy (`app.organization_id`)
 * i aktualizuje rekord wyłącznie wtedy, gdy `resourceVersion` jest wyższe niż zapisane wcześniej
 * (starsze zdarzenie `approved` nigdy nie nadpisze nowszej wersji ani tombstone `cancelled`).
 */
export async function applyAbsenceApprovedInTx(tx: Pick<Tx, "$executeRaw">, input: AbsenceSyncInput): Promise<void> {
  const now = input.now ?? new Date();
  await setTransactionOrganization(tx, input.organizationId);
  await tx.$executeRaw`
    INSERT INTO "public"."employee_absences" (
      "organization_id",
      "resource_id",
      "employee_id",
      "start_date",
      "end_date",
      "resource_version",
      "cancelled_at",
      "created_at",
      "updated_at"
    )
    VALUES (
      ${input.organizationId}::uuid,
      ${input.resourceId},
      ${input.employeeId}::uuid,
      ${input.startDate}::date,
      ${input.endDate}::date,
      ${input.resourceVersion}::integer,
      NULL,
      ${now},
      ${now}
    )
    ON CONFLICT ("organization_id", "resource_id")
    DO UPDATE SET
      "employee_id" = EXCLUDED."employee_id",
      "start_date" = EXCLUDED."start_date",
      "end_date" = EXCLUDED."end_date",
      "resource_version" = EXCLUDED."resource_version",
      "cancelled_at" = NULL,
      "updated_at" = EXCLUDED."updated_at"
    WHERE "public"."employee_absences"."resource_version" < EXCLUDED."resource_version"
  `;
}

/**
 * Atomowo oznacza nieobecność jako anulowaną (tombstone z `cancelled_at` i `resource_version`),
 * również wtedy, gdy zdarzenie `hirahr.absence.cancelled` dotrze przed starszym `hirahr.absence.approved`.
 * Zapis odbywa się wyłącznie dla wyższej wersji `resourceVersion`.
 */
export async function applyAbsenceCancelledInTx(tx: Pick<Tx, "$executeRaw">, input: AbsenceSyncInput): Promise<void> {
  const now = input.now ?? new Date();
  await setTransactionOrganization(tx, input.organizationId);
  await tx.$executeRaw`
    INSERT INTO "public"."employee_absences" (
      "organization_id",
      "resource_id",
      "employee_id",
      "start_date",
      "end_date",
      "resource_version",
      "cancelled_at",
      "created_at",
      "updated_at"
    )
    VALUES (
      ${input.organizationId}::uuid,
      ${input.resourceId},
      ${input.employeeId}::uuid,
      ${input.startDate}::date,
      ${input.endDate}::date,
      ${input.resourceVersion}::integer,
      ${now},
      ${now},
      ${now}
    )
    ON CONFLICT ("organization_id", "resource_id")
    DO UPDATE SET
      "employee_id" = EXCLUDED."employee_id",
      "start_date" = EXCLUDED."start_date",
      "end_date" = EXCLUDED."end_date",
      "resource_version" = EXCLUDED."resource_version",
      "cancelled_at" = EXCLUDED."cancelled_at",
      "updated_at" = EXCLUDED."updated_at"
    WHERE "public"."employee_absences"."resource_version" < EXCLUDED."resource_version"
  `;
}

export interface FindRelevantAbsencesOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  readonly windowDays?: number;
}

/**
 * Pobiera bieżące lub nadchodzące (w ciągu 14 dni) aktywne nieobecności wskazanych pracowników
 * wyłącznie w firmie zalogowanej osoby (`withUser` + RLS na `employee_absences`).
 */
export async function findRelevantAbsencesByEmployee(
  actor: Actor,
  employeeIds: readonly string[],
  options: FindRelevantAbsencesOptions = {},
): Promise<Map<string, MemberAbsence>> {
  const uniqueEmployeeIds = [...new Set(employeeIds)];
  if (uniqueEmployeeIds.length === 0) {
    return new Map();
  }

  const todayYmd = todayUtcDateOnly(options.now);
  const windowDays = options.windowDays ?? ABSENCE_UPCOMING_WINDOW_DAYS;
  const windowEndYmd = addCalendarDays(todayYmd, windowDays);
  const db = options.db ?? getDb();

  const rows = await withUser(db, actor, (tx) =>
    tx.employeeAbsence.findMany({
      where: {
        employeeId: { in: uniqueEmployeeIds },
        cancelledAt: null,
        endDate: { gte: parseDateOnly(todayYmd) },
        startDate: { lte: parseDateOnly(windowEndYmd) },
      },
      select: {
        employeeId: true,
        startDate: true,
        endDate: true,
      },
    }),
  );

  const grouped = new Map<string, MemberAbsence[]>();
  for (const row of rows) {
    const startDate = formatDateOnly(row.startDate);
    const endDate = formatDateOnly(row.endDate);
    if (!startDate || !endDate) continue;
    const list = grouped.get(row.employeeId);
    const entry: MemberAbsence = { startDate, endDate };
    if (list) {
      list.push(entry);
    } else {
      grouped.set(row.employeeId, [entry]);
    }
  }

  const result = new Map<string, MemberAbsence>();
  for (const [employeeId, list] of grouped.entries()) {
    const chosen = selectDisplayAbsence(list, todayYmd, windowDays);
    if (chosen) {
      result.set(employeeId, chosen);
    }
  }
  return result;
}
