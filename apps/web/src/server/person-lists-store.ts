import "server-only";
import type { PersonListKind } from "@kivotasks/contracts";
import { setTransactionOrganization, uuidv7, type Tx } from "@kivotasks/db";
import {
  anonymizeHistoryTitle,
  anonymizePlannedTitle,
  CORE_EVENT_MAX_AGE_MS,
  CORE_GRACE_PERIOD_MS,
  extractPersonNameFromListTitle,
  PERSON_LIST_LATE_ASSIGN_WINDOW_DAYS,
  PERSON_LIST_LINK_WINDOW_DAYS,
} from "./person-lists-helpers";

/** Podzbiór klienta transakcji potrzebny obsłudze zdarzeń list przyjęć i odejść (bez HTTP). */
export type PersonListsEventTx = Pick<Tx, "$executeRaw" | "$queryRaw">;

export interface EmploymentStartingEventInput {
  readonly organizationId: string;
  readonly resourceId: string;
  readonly employeeId: string;
  readonly startDate: string;
  readonly cancelled: boolean;
  readonly resourceVersion: number;
  readonly occurredAt: Date;
  readonly now?: Date;
}

export interface EmploymentEndingEventInput {
  readonly organizationId: string;
  readonly resourceId: string;
  readonly employeeId: string;
  readonly lastDay: string;
  readonly cancelled: boolean;
  readonly resourceVersion: number;
  readonly occurredAt: Date;
  readonly now?: Date;
}

export interface EmployeeCreatedEventInput {
  readonly organizationId: string;
  readonly employeeId: string;
  readonly status: string;
  readonly occurredAt: Date;
  readonly now?: Date;
}

export interface EmployeeUpdatedEventInput {
  readonly organizationId: string;
  readonly employeeId: string;
  readonly status: string;
  readonly changed: readonly string[];
  readonly occurredAt: Date;
  readonly now?: Date;
}

export interface UnitMemberAddedEventInput {
  readonly organizationId: string;
  readonly unitId: string;
  readonly employeeId: string;
  /** `null` = nowa osoba w dziale; `"MEMBER"`/`"LEADER"` = zmiana roli; `undefined` = stare zdarzenie (pomijane). */
  readonly previousRole: "MEMBER" | "LEADER" | null | undefined;
  readonly occurredAt: Date;
  readonly now?: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function subtractDays(date: Date, days: number): Date {
  return new Date(date.getTime() - days * DAY_MS);
}

function isOlderThanMaxAge(occurredAt: Date, now: Date): boolean {
  return now.getTime() - occurredAt.getTime() > CORE_EVENT_MAX_AGE_MS;
}

interface RuleRow {
  teamId: string;
  templateId: string;
  updatedByAccountId: string;
}

async function insertPendingListsForRules(
  tx: PersonListsEventTx,
  params: {
    readonly organizationId: string;
    readonly kind: PersonListKind;
    readonly employeeId: string;
    readonly source: "CORE" | "HIRAHR";
    readonly employmentResourceId: string | null;
    readonly occurredAt: Date;
    readonly referenceDate: string | null;
    readonly syncAt: Date;
    readonly rules: readonly RuleRow[];
    readonly now: Date;
  },
): Promise<void> {
  if (params.rules.length === 0) return;

  for (const rule of params.rules) {
    await tx.$executeRaw`
      INSERT INTO "public"."person_lists" (
        "id",
        "organization_id",
        "team_id",
        "kind",
        "employee_id",
        "template_id",
        "creator_account_id",
        "source",
        "employment_resource_id",
        "occurred_at",
        "reference_date",
        "status",
        "cancel_requested_at",
        "sync_at",
        "attempts",
        "created_at",
        "updated_at"
      )
      VALUES (
        ${uuidv7(params.now.getTime())}::uuid,
        ${params.organizationId}::uuid,
        ${rule.teamId}::uuid,
        ${params.kind}::"public"."PersonListKind",
        ${params.employeeId}::uuid,
        ${rule.templateId}::uuid,
        ${rule.updatedByAccountId}::uuid,
        ${params.source}::"public"."PersonListSource",
        ${params.employmentResourceId}::uuid,
        ${params.occurredAt},
        ${params.referenceDate}::date,
        'PENDING'::"public"."PersonListStatus",
        NULL,
        ${params.syncAt},
        0,
        ${params.now},
        ${params.now}
      )
      ON CONFLICT DO NOTHING
    `;
  }
}

/**
 * Obsługuje `hirahr.employment.starting` w transakcji odbiorcy kanału zdarzeń (bez HTTP).
 * Starsze albo powtórzone wersje (`start_version`) są całkowicie ignorowane.
 * Przy nowym/przesuniętym starcie łączy niepowiązane listy `CORE` z ostatnich 60 dni z zatrudnieniem HiraHR
 * i zakłada brakujące listy `COMPANY_JOIN` dla aktywnych zespołów z regułą.
 */
export async function applyEmploymentStartingInTx(
  tx: PersonListsEventTx,
  input: EmploymentStartingEventInput,
): Promise<void> {
  const now = input.now ?? new Date();
  await setTransactionOrganization(tx, input.organizationId);

  const upserted = await tx.$queryRaw<{ resourceId: string }[]>`
    INSERT INTO "public"."person_employments" (
      "organization_id",
      "resource_id",
      "employee_id",
      "start_date",
      "last_day",
      "start_version",
      "end_version",
      "created_at",
      "updated_at"
    )
    VALUES (
      ${input.organizationId}::uuid,
      ${input.resourceId}::uuid,
      ${input.employeeId}::uuid,
      ${input.cancelled ? null : input.startDate}::date,
      NULL,
      ${input.resourceVersion}::integer,
      0,
      ${now},
      ${now}
    )
    ON CONFLICT ("organization_id", "resource_id")
    DO UPDATE SET
      "employee_id" = EXCLUDED."employee_id",
      "start_date" = EXCLUDED."start_date",
      "start_version" = EXCLUDED."start_version",
      "updated_at" = EXCLUDED."updated_at"
    WHERE "public"."person_employments"."start_version" < EXCLUDED."start_version"
    RETURNING "resource_id"::text AS "resourceId"
  `;
  if (upserted.length === 0) return;

  if (input.cancelled) {
    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "cancel_requested_at" = ${now},
          "sync_at" = CASE
            WHEN "status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
            THEN ${now}
            ELSE "sync_at"
          END,
          "updated_at" = ${now}
      WHERE "organization_id" = ${input.organizationId}::uuid
        AND "employee_id" = ${input.employeeId}::uuid
        AND "employment_resource_id" = ${input.resourceId}::uuid
        AND "kind" IN ('COMPANY_JOIN'::"public"."PersonListKind", 'TEAM_JOIN'::"public"."PersonListKind")
        AND "status" <> 'CANCELLED'::"public"."PersonListStatus"
        AND "cancel_requested_at" IS NULL
    `;
    return;
  }

  const linkCutoff = subtractDays(now, PERSON_LIST_LINK_WINDOW_DAYS);

  // 1. Przesuń datę i zleć synchronizację na istniejących listach powiązanych z tym zatrudnieniem.
  await tx.$executeRaw`
    UPDATE "public"."person_lists"
    SET "reference_date" = ${input.startDate}::date,
        "sync_at" = CASE
          WHEN "status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
          THEN ${now}
          ELSE "sync_at"
        END,
        "updated_at" = ${now}
    WHERE "organization_id" = ${input.organizationId}::uuid
      AND "employee_id" = ${input.employeeId}::uuid
      AND "employment_resource_id" = ${input.resourceId}::uuid
      AND "kind" IN ('COMPANY_JOIN'::"public"."PersonListKind", 'TEAM_JOIN'::"public"."PersonListKind")
      AND "status" <> 'CANCELLED'::"public"."PersonListStatus"
      AND "cancel_requested_at" IS NULL
  `;

  // 2. Podepnij niepowiązane listy CORE z ostatnich 60 dni (najwyżej jedna na zespół i rodzaj).
  await tx.$executeRaw`
    UPDATE "public"."person_lists" pl
    SET "employment_resource_id" = ${input.resourceId}::uuid,
        "source" = 'HIRAHR'::"public"."PersonListSource",
        "reference_date" = ${input.startDate}::date,
        "sync_at" = CASE
          WHEN pl."status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
          THEN ${now}
          ELSE pl."sync_at"
        END,
        "updated_at" = ${now}
    WHERE pl."id" IN (
      SELECT DISTINCT ON (cand."team_id", cand."kind") cand."id"
      FROM "public"."person_lists" cand
      WHERE cand."organization_id" = ${input.organizationId}::uuid
        AND cand."employee_id" = ${input.employeeId}::uuid
        AND cand."kind" IN ('COMPANY_JOIN'::"public"."PersonListKind", 'TEAM_JOIN'::"public"."PersonListKind")
        AND cand."source" = 'CORE'::"public"."PersonListSource"
        AND cand."employment_resource_id" IS NULL
        AND cand."status" <> 'CANCELLED'::"public"."PersonListStatus"
        AND cand."cancel_requested_at" IS NULL
        AND cand."created_at" >= ${linkCutoff}
        AND NOT EXISTS (
          SELECT 1
          FROM "public"."person_lists" existing
          WHERE existing."organization_id" = cand."organization_id"
            AND existing."team_id" = cand."team_id"
            AND existing."kind" = cand."kind"
            AND existing."employee_id" = cand."employee_id"
            AND existing."employment_resource_id" = ${input.resourceId}::uuid
            AND existing."status" <> 'CANCELLED'::"public"."PersonListStatus"
            AND existing."cancel_requested_at" IS NULL
        )
      ORDER BY cand."team_id", cand."kind", cand."created_at" DESC, cand."id" DESC
    )
  `;

  // 3. Dla każdej reguły COMPANY_JOIN aktywnego zespołu bez aktywnej listy dla tego zatrudnienia wstaw PENDING.
  const rules = await tx.$queryRaw<RuleRow[]>`
    SELECT r."team_id"::text AS "teamId",
           r."template_id"::text AS "templateId",
           r."updated_by_account_id"::text AS "updatedByAccountId"
    FROM "public"."person_list_rules" r
    JOIN "public"."teams" t
      ON t."organization_id" = r."organization_id"
     AND t."id" = r."team_id"
    WHERE r."organization_id" = ${input.organizationId}::uuid
      AND r."kind" = 'COMPANY_JOIN'::"public"."PersonListKind"
      AND t."archived_at" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "public"."person_lists" pl
        WHERE pl."organization_id" = r."organization_id"
          AND pl."team_id" = r."team_id"
          AND pl."kind" = 'COMPANY_JOIN'::"public"."PersonListKind"
          AND pl."employee_id" = ${input.employeeId}::uuid
          AND pl."employment_resource_id" = ${input.resourceId}::uuid
          AND pl."status" <> 'CANCELLED'::"public"."PersonListStatus"
          AND pl."cancel_requested_at" IS NULL
      )
  `;

  await insertPendingListsForRules(tx, {
    organizationId: input.organizationId,
    kind: "COMPANY_JOIN",
    employeeId: input.employeeId,
    source: "HIRAHR",
    employmentResourceId: input.resourceId,
    occurredAt: input.occurredAt,
    referenceDate: input.startDate,
    syncAt: now,
    rules,
    now,
  });
}

/**
 * Obsługuje `hirahr.employment.ending` w transakcji odbiorcy kanału zdarzeń (bez HTTP).
 * Starsze albo powtórzone wersje (`end_version`) są całkowicie ignorowane.
 */
export async function applyEmploymentEndingInTx(
  tx: PersonListsEventTx,
  input: EmploymentEndingEventInput,
): Promise<void> {
  const now = input.now ?? new Date();
  await setTransactionOrganization(tx, input.organizationId);

  const upserted = await tx.$queryRaw<{ resourceId: string }[]>`
    INSERT INTO "public"."person_employments" (
      "organization_id",
      "resource_id",
      "employee_id",
      "start_date",
      "last_day",
      "start_version",
      "end_version",
      "created_at",
      "updated_at"
    )
    VALUES (
      ${input.organizationId}::uuid,
      ${input.resourceId}::uuid,
      ${input.employeeId}::uuid,
      NULL,
      ${input.cancelled ? null : input.lastDay}::date,
      0,
      ${input.resourceVersion}::integer,
      ${now},
      ${now}
    )
    ON CONFLICT ("organization_id", "resource_id")
    DO UPDATE SET
      "employee_id" = EXCLUDED."employee_id",
      "last_day" = EXCLUDED."last_day",
      "end_version" = EXCLUDED."end_version",
      "updated_at" = EXCLUDED."updated_at"
    WHERE "public"."person_employments"."end_version" < EXCLUDED."end_version"
    RETURNING "resource_id"::text AS "resourceId"
  `;
  if (upserted.length === 0) return;

  if (input.cancelled) {
    await tx.$executeRaw`
      UPDATE "public"."person_lists"
      SET "cancel_requested_at" = ${now},
          "sync_at" = CASE
            WHEN "status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
            THEN ${now}
            ELSE "sync_at"
          END,
          "updated_at" = ${now}
      WHERE "organization_id" = ${input.organizationId}::uuid
        AND "employee_id" = ${input.employeeId}::uuid
        AND "employment_resource_id" = ${input.resourceId}::uuid
        AND "kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
        AND "status" <> 'CANCELLED'::"public"."PersonListStatus"
        AND "cancel_requested_at" IS NULL
    `;
    return;
  }

  const linkCutoff = subtractDays(now, PERSON_LIST_LINK_WINDOW_DAYS);

  await tx.$executeRaw`
    UPDATE "public"."person_lists"
    SET "reference_date" = ${input.lastDay}::date,
        "sync_at" = CASE
          WHEN "status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
          THEN ${now}
          ELSE "sync_at"
        END,
        "updated_at" = ${now}
    WHERE "organization_id" = ${input.organizationId}::uuid
      AND "employee_id" = ${input.employeeId}::uuid
      AND "employment_resource_id" = ${input.resourceId}::uuid
      AND "kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
      AND "status" <> 'CANCELLED'::"public"."PersonListStatus"
      AND "cancel_requested_at" IS NULL
  `;

  await tx.$executeRaw`
    UPDATE "public"."person_lists" pl
    SET "employment_resource_id" = ${input.resourceId}::uuid,
        "source" = 'HIRAHR'::"public"."PersonListSource",
        "reference_date" = ${input.lastDay}::date,
        "sync_at" = CASE
          WHEN pl."status" IN ('PENDING'::"public"."PersonListStatus", 'CREATED'::"public"."PersonListStatus")
          THEN ${now}
          ELSE pl."sync_at"
        END,
        "updated_at" = ${now}
    WHERE pl."id" IN (
      SELECT DISTINCT ON (cand."team_id") cand."id"
      FROM "public"."person_lists" cand
      WHERE cand."organization_id" = ${input.organizationId}::uuid
        AND cand."employee_id" = ${input.employeeId}::uuid
        AND cand."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
        AND cand."source" = 'CORE'::"public"."PersonListSource"
        AND cand."employment_resource_id" IS NULL
        AND cand."status" <> 'CANCELLED'::"public"."PersonListStatus"
        AND cand."cancel_requested_at" IS NULL
        AND cand."created_at" >= ${linkCutoff}
        AND NOT EXISTS (
          SELECT 1
          FROM "public"."person_lists" existing
          WHERE existing."organization_id" = cand."organization_id"
            AND existing."team_id" = cand."team_id"
            AND existing."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
            AND existing."employee_id" = cand."employee_id"
            AND existing."employment_resource_id" = ${input.resourceId}::uuid
            AND existing."status" <> 'CANCELLED'::"public"."PersonListStatus"
            AND existing."cancel_requested_at" IS NULL
        )
      ORDER BY cand."team_id", cand."created_at" DESC, cand."id" DESC
    )
  `;

  const rules = await tx.$queryRaw<RuleRow[]>`
    SELECT r."team_id"::text AS "teamId",
           r."template_id"::text AS "templateId",
           r."updated_by_account_id"::text AS "updatedByAccountId"
    FROM "public"."person_list_rules" r
    JOIN "public"."teams" t
      ON t."organization_id" = r."organization_id"
     AND t."id" = r."team_id"
    WHERE r."organization_id" = ${input.organizationId}::uuid
      AND r."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
      AND t."archived_at" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "public"."person_lists" pl
        WHERE pl."organization_id" = r."organization_id"
          AND pl."team_id" = r."team_id"
          AND pl."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
          AND pl."employee_id" = ${input.employeeId}::uuid
          AND pl."employment_resource_id" = ${input.resourceId}::uuid
          AND pl."status" <> 'CANCELLED'::"public"."PersonListStatus"
          AND pl."cancel_requested_at" IS NULL
      )
  `;

  await insertPendingListsForRules(tx, {
    organizationId: input.organizationId,
    kind: "COMPANY_LEAVE",
    employeeId: input.employeeId,
    source: "HIRAHR",
    employmentResourceId: input.resourceId,
    occurredAt: input.occurredAt,
    referenceDate: input.lastDay,
    syncAt: now,
    rules,
    now,
  });
}

/**
 * Obsługuje `organization.employee.created` dla aktywnego pracownika nie starszego niż 30 dni.
 * Ustawia 15-minutową karencję (`sync_at = occurredAt + 15 min`), aby HiraHR zdążył dosłać umowę.
 */
export async function applyEmployeeCreatedInTx(
  tx: PersonListsEventTx,
  input: EmployeeCreatedEventInput,
): Promise<void> {
  const now = input.now ?? new Date();
  if (input.status !== "ACTIVE" || isOlderThanMaxAge(input.occurredAt, now)) {
    return;
  }

  await setTransactionOrganization(tx, input.organizationId);

  const rules = await tx.$queryRaw<RuleRow[]>`
    SELECT r."team_id"::text AS "teamId",
           r."template_id"::text AS "templateId",
           r."updated_by_account_id"::text AS "updatedByAccountId"
    FROM "public"."person_list_rules" r
    JOIN "public"."teams" t
      ON t."organization_id" = r."organization_id"
     AND t."id" = r."team_id"
    WHERE r."organization_id" = ${input.organizationId}::uuid
      AND r."kind" = 'COMPANY_JOIN'::"public"."PersonListKind"
      AND t."archived_at" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "public"."person_lists" pl
        WHERE pl."organization_id" = r."organization_id"
          AND pl."team_id" = r."team_id"
          AND pl."kind" = 'COMPANY_JOIN'::"public"."PersonListKind"
          AND pl."employee_id" = ${input.employeeId}::uuid
          AND pl."status" <> 'CANCELLED'::"public"."PersonListStatus"
          AND pl."cancel_requested_at" IS NULL
      )
  `;

  await insertPendingListsForRules(tx, {
    organizationId: input.organizationId,
    kind: "COMPANY_JOIN",
    employeeId: input.employeeId,
    source: "CORE",
    employmentResourceId: null,
    occurredAt: input.occurredAt,
    referenceDate: null,
    syncAt: new Date(input.occurredAt.getTime() + CORE_GRACE_PERIOD_MS),
    rules,
    now,
  });
}

/**
 * Obsługuje `organization.employee.updated` ze zmianą statusu na `FORMER` (nie starsze niż 30 dni).
 * Pomija zespoły, które mają już nieanulowaną listę `COMPANY_LEAVE` utworzoną w ostatnich 60 dniach
 * albo z `reference_date` w ostatnich 60 dniach lub w przyszłości (np. z HiraHR).
 */
export async function applyEmployeeUpdatedInTx(
  tx: PersonListsEventTx,
  input: EmployeeUpdatedEventInput,
): Promise<void> {
  const now = input.now ?? new Date();
  if (input.status !== "FORMER" || !input.changed.includes("status") || isOlderThanMaxAge(input.occurredAt, now)) {
    return;
  }

  await setTransactionOrganization(tx, input.organizationId);

  const windowStart = subtractDays(now, PERSON_LIST_LINK_WINDOW_DAYS);
  const windowStartDate = windowStart.toISOString().slice(0, 10);

  const rules = await tx.$queryRaw<RuleRow[]>`
    SELECT r."team_id"::text AS "teamId",
           r."template_id"::text AS "templateId",
           r."updated_by_account_id"::text AS "updatedByAccountId"
    FROM "public"."person_list_rules" r
    JOIN "public"."teams" t
      ON t."organization_id" = r."organization_id"
     AND t."id" = r."team_id"
    WHERE r."organization_id" = ${input.organizationId}::uuid
      AND r."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
      AND t."archived_at" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "public"."person_lists" pl
        WHERE pl."organization_id" = r."organization_id"
          AND pl."team_id" = r."team_id"
          AND pl."kind" = 'COMPANY_LEAVE'::"public"."PersonListKind"
          AND pl."employee_id" = ${input.employeeId}::uuid
          AND pl."status" <> 'CANCELLED'::"public"."PersonListStatus"
          AND pl."cancel_requested_at" IS NULL
          AND (
            pl."created_at" >= ${windowStart}
            OR pl."reference_date" >= ${windowStartDate}::date
          )
      )
  `;

  await insertPendingListsForRules(tx, {
    organizationId: input.organizationId,
    kind: "COMPANY_LEAVE",
    employeeId: input.employeeId,
    source: "CORE",
    employmentResourceId: null,
    occurredAt: input.occurredAt,
    referenceDate: null,
    syncAt: now,
    rules,
    now,
  });
}

/**
 * Zleca ponowne sprawdzenie przypisań `PERSON` / `PERSON_MANAGER` na listach przyjęcia
 * utworzonych w ostatnich 90 dniach (status `CREATED`).
 */
export async function scheduleLateAssignmentForEmployeeInTx(
  tx: PersonListsEventTx,
  params: { readonly organizationId: string; readonly employeeId: string; readonly now?: Date },
): Promise<void> {
  const now = params.now ?? new Date();
  await setTransactionOrganization(tx, params.organizationId);

  const windowStart = subtractDays(now, PERSON_LIST_LATE_ASSIGN_WINDOW_DAYS);
  await tx.$executeRaw`
    UPDATE "public"."person_lists"
    SET "sync_at" = ${now},
        "updated_at" = ${now}
    WHERE "organization_id" = ${params.organizationId}::uuid
      AND "employee_id" = ${params.employeeId}::uuid
      AND "kind" IN ('COMPANY_JOIN'::"public"."PersonListKind", 'TEAM_JOIN'::"public"."PersonListKind")
      AND "status" = 'CREATED'::"public"."PersonListStatus"
      AND "cancel_requested_at" IS NULL
      AND "created_at" >= ${windowStart}
  `;
}

/**
 * Obsługuje `organization.unit.member.added`:
 * - tylko gdy `previousRole === null` (brak pola albo zmiana roli są pomijane) zakłada listę `TEAM_JOIN`
 *   dla zespołu z regułą, jeśli nie było nieanulowanej listy `TEAM_JOIN` w ostatnich 60 dniach;
 * - zawsze zleca późne przypisanie na istniejących listach przyjęcia osoby z ostatnich 90 dni.
 */
export async function applyUnitMemberAddedInTx(
  tx: PersonListsEventTx,
  input: UnitMemberAddedEventInput,
): Promise<void> {
  const now = input.now ?? new Date();
  await setTransactionOrganization(tx, input.organizationId);

  if (input.previousRole === null) {
    const windowStart = subtractDays(now, PERSON_LIST_LINK_WINDOW_DAYS);
    const rules = await tx.$queryRaw<RuleRow[]>`
      SELECT r."team_id"::text AS "teamId",
             r."template_id"::text AS "templateId",
             r."updated_by_account_id"::text AS "updatedByAccountId"
      FROM "public"."person_list_rules" r
      JOIN "public"."teams" t
        ON t."organization_id" = r."organization_id"
       AND t."id" = r."team_id"
      WHERE r."organization_id" = ${input.organizationId}::uuid
        AND r."team_id" = ${input.unitId}::uuid
        AND r."kind" = 'TEAM_JOIN'::"public"."PersonListKind"
        AND t."archived_at" IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM "public"."person_lists" pl
          WHERE pl."organization_id" = r."organization_id"
            AND pl."team_id" = r."team_id"
            AND pl."kind" = 'TEAM_JOIN'::"public"."PersonListKind"
            AND pl."employee_id" = ${input.employeeId}::uuid
            AND pl."status" <> 'CANCELLED'::"public"."PersonListStatus"
            AND pl."cancel_requested_at" IS NULL
            AND pl."created_at" >= ${windowStart}
        )
    `;

    if (rules.length > 0) {
      const occurredAtUtcDay = input.occurredAt.toISOString().slice(0, 10);
      const employmentRows = await tx.$queryRaw<{ resourceId: string; startDate: string }[]>`
        SELECT "resource_id"::text AS "resourceId",
               to_char("start_date", 'YYYY-MM-DD') AS "startDate"
        FROM "public"."person_employments"
        WHERE "organization_id" = ${input.organizationId}::uuid
          AND "employee_id" = ${input.employeeId}::uuid
          AND "start_date" IS NOT NULL
          AND "start_date" >= ${occurredAtUtcDay}::date
        ORDER BY "start_date" ASC, "resource_id" ASC
        LIMIT 1
      `;
      const employment = employmentRows[0];

      await insertPendingListsForRules(tx, {
        organizationId: input.organizationId,
        kind: "TEAM_JOIN",
        employeeId: input.employeeId,
        source: employment ? "HIRAHR" : "CORE",
        employmentResourceId: employment ? employment.resourceId : null,
        occurredAt: input.occurredAt,
        referenceDate: employment ? employment.startDate : null,
        syncAt: employment ? now : new Date(input.occurredAt.getTime() + CORE_GRACE_PERIOD_MS),
        rules,
        now,
      });
    }
  }

  await scheduleLateAssignmentForEmployeeInTx(tx, {
    organizationId: input.organizationId,
    employeeId: input.employeeId,
    now,
  });
}

interface LockedPersonListAnonymizeRow {
  id: string;
  issueId: string | null;
  status: string;
  plannedTitle: string | null;
}

interface LockedParentIssueTitleRow {
  id: string;
  title: string;
}

interface IssueEventTitleRow {
  id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/**
 * Po anonimizacji pracownika w Core (`organization.employee.anonymized`):
 * - zastępuje imię i nazwisko napisem `"osoba zanonimizowana"` w tytule zadania nadrzędnego (tylko gdy równy
 *   `planned_title`), w `planned_title` oraz w `before.title` / `after.title` historii zadania nadrzędnego,
 * - usuwa wiersze `person_employments` tej osoby,
 * - jeszcze nieutworzone listy (`issue_id IS NULL`) oznacza jako `CANCELLED`.
 * Kolejność blokad: `person_lists (ORDER BY id ASC FOR UPDATE)` → `issues (ORDER BY id ASC FOR UPDATE)`.
 */
export async function anonymizeEmployeePersonListsInTx(
  tx: PersonListsEventTx,
  organizationId: string,
  employeeId: string,
  now: Date = new Date(),
): Promise<void> {
  await setTransactionOrganization(tx, organizationId);

  const lists = await tx.$queryRaw<LockedPersonListAnonymizeRow[]>`
    SELECT "id"::text AS "id",
           "issue_id"::text AS "issueId",
           "status"::text AS "status",
           "planned_title" AS "plannedTitle"
    FROM "public"."person_lists"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "employee_id" = ${employeeId}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const issueIds = [...new Set(lists.flatMap((list) => (list.issueId ? [list.issueId] : [])))].sort();
  const parentTitleByIssueId = new Map<string, string>();
  if (issueIds.length > 0) {
    const parentRows = await tx.$queryRaw<LockedParentIssueTitleRow[]>`
      SELECT "id"::text AS "id", "title"
      FROM "public"."issues"
      WHERE "organization_id" = ${organizationId}::uuid
        AND "id" = ANY(${issueIds}::uuid[])
      ORDER BY "id" ASC
      FOR UPDATE
    `;
    for (const row of parentRows) {
      parentTitleByIssueId.set(row.id, row.title);
    }
  }

  for (const list of lists) {
    const knownPersonName = list.plannedTitle ? extractPersonNameFromListTitle(list.plannedTitle) : null;
    const anonymizedPlanned = list.plannedTitle ? anonymizePlannedTitle(list.plannedTitle) : null;

    if (list.issueId === null) {
      if (list.status !== "CANCELLED") {
        await tx.$executeRaw`
          UPDATE "public"."person_lists"
          SET "status" = 'CANCELLED'::"public"."PersonListStatus",
              "cancel_requested_at" = COALESCE("cancel_requested_at", ${now}),
              "sync_at" = NULL,
              "planned_title" = ${anonymizedPlanned},
              "updated_at" = ${now}
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${list.id}::uuid
        `;
      } else if (list.plannedTitle !== null && anonymizedPlanned !== list.plannedTitle) {
        await tx.$executeRaw`
          UPDATE "public"."person_lists"
          SET "planned_title" = ${anonymizedPlanned},
              "updated_at" = ${now}
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${list.id}::uuid
        `;
      }
      continue;
    }

    const currentParentTitle = parentTitleByIssueId.get(list.issueId);
    if (
      currentParentTitle !== undefined &&
      list.plannedTitle !== null &&
      anonymizedPlanned !== null &&
      currentParentTitle === list.plannedTitle &&
      anonymizedPlanned !== currentParentTitle
    ) {
      await tx.$executeRaw`
        UPDATE "public"."issues"
        SET "title" = ${anonymizedPlanned},
            "updated_at" = ${now}
        WHERE "organization_id" = ${organizationId}::uuid
          AND "id" = ${list.issueId}::uuid
      `;
      parentTitleByIssueId.set(list.issueId, anonymizedPlanned);
    }

    if (list.plannedTitle !== null && anonymizedPlanned !== list.plannedTitle) {
      await tx.$executeRaw`
        UPDATE "public"."person_lists"
        SET "planned_title" = ${anonymizedPlanned},
            "updated_at" = ${now}
        WHERE "organization_id" = ${organizationId}::uuid
          AND "id" = ${list.id}::uuid
      `;
    }

    const eventRows = await tx.$queryRaw<IssueEventTitleRow[]>`
      SELECT "id"::text AS "id",
             "before",
             "after"
      FROM "public"."issue_events"
      WHERE "organization_id" = ${organizationId}::uuid
        AND "issue_id" = ${list.issueId}::uuid
        AND (
          (jsonb_typeof("before") = 'object' AND "before" ? 'title')
          OR (jsonb_typeof("after") = 'object' AND "after" ? 'title')
        )
    `;

    for (const row of eventRows) {
      let nextBefore = row.before;
      let nextAfter = row.after;
      let changed = false;

      if (row.before && typeof row.before.title === "string") {
        const replaced =
          list.plannedTitle !== null && anonymizedPlanned !== null && row.before.title === list.plannedTitle
            ? anonymizedPlanned
            : anonymizeHistoryTitle(row.before.title, knownPersonName);
        if (replaced !== row.before.title) {
          nextBefore = { ...row.before, title: replaced };
          changed = true;
        }
      }

      if (row.after && typeof row.after.title === "string") {
        const replaced =
          list.plannedTitle !== null && anonymizedPlanned !== null && row.after.title === list.plannedTitle
            ? anonymizedPlanned
            : anonymizeHistoryTitle(row.after.title, knownPersonName);
        if (replaced !== row.after.title) {
          nextAfter = { ...row.after, title: replaced };
          changed = true;
        }
      }

      if (changed) {
        const beforeJson = nextBefore === null ? null : JSON.stringify(nextBefore);
        const afterJson = nextAfter === null ? null : JSON.stringify(nextAfter);
        await tx.$executeRaw`
          UPDATE "public"."issue_events"
          SET "before" = ${beforeJson}::jsonb,
              "after" = ${afterJson}::jsonb
          WHERE "organization_id" = ${organizationId}::uuid
            AND "id" = ${row.id}::uuid
        `;
      }
    }
  }

  await tx.$executeRaw`
    DELETE FROM "public"."person_employments"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "employee_id" = ${employeeId}::uuid
  `;
}
