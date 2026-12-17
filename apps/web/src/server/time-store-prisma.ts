import "server-only";
import {
  setTransactionOrganization,
  uuidv7,
  type IssueTimeEntryModel as IssueTimeEntryRow,
  type IssueTimerModel as IssueTimerRow,
  type PrismaClient,
  type Tx,
} from "@kivotasks/db";
import { TIME_ENTRY_MAX_MINUTES } from "@kivotasks/contracts";
import { insertInboxItems } from "./issues-store-prisma";
import { enqueueDailyTotals, lockEmployeeDays, sumEmployeeDayMinutes, type EmployeeDayKey } from "./time-events";
import { formatWorkDate, splitTimerSpan, TIMER_AUTO_STOP_MS, toWorkDateValue } from "./time-helpers";

/**
 * Zapis czasu pracy na zadaniach w bazie (K-09, ADR-0115). Kolejność blokad jest zawsze ta sama, żeby równoległe zmiany
 * nie zakleszczały się: blokada licznika osoby, wiersze zadań (`FOR SHARE`, po identyfikatorze), blokady dni osób
 * (`pg_advisory_xact_lock`, posortowane), a na końcu zapisy w `issue_time_entries`, `issue_timers` i `outbox_events`.
 * Usuwanie zadania bierze najpierw blokadę wiersza zadania, więc nie wyprzedzi zapisu czasu przy tym zadaniu.
 */

export type TimeEntryRecord = IssueTimeEntryRow;
export type TimerRecord = IssueTimerRow;

/** Zadanie zablokowane do zapisu czasu. */
export interface LockedTimeIssue {
  readonly id: string;
  readonly teamId: string;
  readonly teamKey: string;
  readonly number: number;
  readonly title: string;
  readonly archivedAt: Date | null;
}

/** Blokada doradcza licznika osoby: start, zatrzymanie i zatrzymanie po 12 h tej samej osoby idą po kolei. */
export async function lockTimerOwner(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
  accountId: string,
): Promise<void> {
  const key = `kivotasks.timer:${organizationId}:${accountId.toLowerCase()}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/**
 * Blokuje `FOR SHARE` nieusunięte zadania (w kolejności identyfikatorów) w zespołach poza archiwum. Zwraca znalezione;
 * usunięte albo niewidoczne w RLS zadania nie trafiają do wyniku.
 */
export async function lockIssuesForTime(
  tx: Pick<Tx, "$queryRaw">,
  issueIds: readonly string[],
): Promise<Map<string, LockedTimeIssue>> {
  const unique = [...new Set(issueIds.map((id) => id.toLowerCase()))].sort();
  const result = new Map<string, LockedTimeIssue>();
  if (unique.length === 0) return result;
  const rows = await tx.$queryRaw<LockedTimeIssue[]>`
    SELECT i."id"::text AS "id",
           i."team_id"::text AS "teamId",
           t."key" AS "teamKey",
           i."number" AS "number",
           i."title" AS "title",
           i."archived_at" AS "archivedAt"
    FROM "public"."issues" i
    JOIN "public"."teams" t ON t."id" = i."team_id"
    WHERE i."id" = ANY(${unique}::uuid[])
      AND i."deleted_at" IS NULL
      AND t."archived_at" IS NULL
    ORDER BY i."id"
    FOR SHARE OF i
  `;
  for (const row of rows) {
    result.set(row.id.toLowerCase(), { ...row, number: Number(row.number) });
  }
  return result;
}

/** Licznik osoby w firmie albo `null`. */
export function findTimer(
  tx: Pick<Tx, "issueTimer">,
  organizationId: string,
  accountId: string,
): Promise<TimerRecord | null> {
  return tx.issueTimer.findUnique({
    where: { organizationId_accountId: { organizationId, accountId } },
  });
}

/** Wolne minuty osoby w danym dniu (najwyżej 24 h na wszystkich zadaniach). */
export async function remainingDayMinutes(
  tx: Pick<Tx, "issueTimeEntry">,
  organizationId: string,
  key: EmployeeDayKey,
  options: { readonly excludeEntryId?: string } = {},
): Promise<number> {
  const used = await sumEmployeeDayMinutes(tx, organizationId, key, options);
  return Math.max(0, TIME_ENTRY_MAX_MINUTES - used);
}

export interface StopTimerInTxInput {
  readonly organizationId: string;
  readonly timer: TimerRecord;
  readonly endedAt: Date;
  readonly timeZone: string;
  readonly now: Date;
}

/**
 * Zatrzymuje licznik (po `lockTimerOwner` i `lockIssuesForTime`): wpisy `TIMER` po jednym na dzień firmy, minuty
 * przycięte do wolnego czasu dnia (najwyżej 24 h), usunięcie licznika i nowe dzienne sumy w outboxie.
 */
export async function stopTimerInTx(tx: Tx, input: StopTimerInTxInput): Promise<TimeEntryRecord[]> {
  const { organizationId, timer } = input;
  const segments = splitTimerSpan(timer.startedAt, input.endedAt, input.timeZone);
  const keys = segments.map((segment) => ({ employeeId: timer.employeeId, workDate: segment.workDate }));
  await lockEmployeeDays(tx, organizationId, keys);

  const created: TimeEntryRecord[] = [];
  for (const segment of segments) {
    const remaining = await remainingDayMinutes(tx, organizationId, {
      employeeId: timer.employeeId,
      workDate: segment.workDate,
    });
    const minutes = Math.min(segment.minutes, remaining);
    if (minutes < 1) continue;
    created.push(
      await tx.issueTimeEntry.create({
        data: {
          id: uuidv7(segment.startedAt.getTime()),
          organizationId,
          issueId: timer.issueId,
          accountId: timer.accountId,
          employeeId: timer.employeeId,
          workDate: toWorkDateValue(segment.workDate),
          minutes,
          note: null,
          source: "TIMER",
          startedAt: segment.startedAt,
          endedAt: segment.endedAt,
          createdAt: input.now,
          updatedAt: input.now,
        },
      }),
    );
  }

  await tx.issueTimer.deleteMany({ where: { organizationId, accountId: timer.accountId } });
  if (created.length > 0) {
    await enqueueDailyTotals(
      tx,
      organizationId,
      created.map((entry) => ({ employeeId: entry.employeeId, workDate: formatWorkDate(entry.workDate) })),
      input.now,
    );
  }
  return created;
}

/**
 * Usuwa czas pracy i liczniki usuniętych zadań (usunięcie zadania, cofnięcie importu) w transakcji, która już blokuje
 * te zadania, i zapisuje nowe dzienne sumy osób w outboxie. Zwraca `true`, gdy zmieniła się jakaś suma.
 */
export async function purgeIssuesTimeInTx(
  tx: Tx,
  organizationId: string,
  issueIds: readonly string[],
  now: Date,
): Promise<boolean> {
  if (issueIds.length === 0) return false;
  const ids = [...issueIds];
  await tx.issueTimer.deleteMany({ where: { organizationId, issueId: { in: ids } } });
  const entries = await tx.issueTimeEntry.findMany({
    where: { organizationId, issueId: { in: ids } },
    select: { employeeId: true, workDate: true },
  });
  if (entries.length === 0) return false;
  const keys = entries.map((entry) => ({ employeeId: entry.employeeId, workDate: formatWorkDate(entry.workDate) }));
  await lockEmployeeDays(tx, organizationId, keys);
  await tx.issueTimeEntry.deleteMany({ where: { organizationId, issueId: { in: ids } } });
  await enqueueDailyTotals(tx, organizationId, keys, now);
  return true;
}

/**
 * Po anonimizacji pracownika w Core (`organization.employee.anonymized`) czyści notatki jego wpisów czasu; minuty
 * zostają, bo sumy zadań i dzienne sumy w TimoTime nie zawierają danych osobowych.
 */
export async function anonymizeEmployeeTimeNotesInTx(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
  employeeId: string,
): Promise<void> {
  await setTransactionOrganization(tx, organizationId);
  await tx.$executeRaw`
    UPDATE "public"."issue_time_entries"
    SET "note" = NULL,
        "updated_at" = now()
    WHERE "organization_id" = ${organizationId}::uuid
      AND "employee_id" = ${employeeId}::uuid
      AND "note" IS NOT NULL
  `;
}

export interface AutoStopTimersInput {
  readonly organizationId: string;
  readonly now: Date;
  readonly timeZone: string;
}

/**
 * Zatrzymuje liczniki firmy uruchomione co najmniej 12 h temu na `startedAt + 12 h` (każdy w osobnej krótkiej
 * transakcji z RLS firmy) i daje osobie wpis `TIMER_AUTO_STOPPED` w skrzynce. Zwraca liczbę zatrzymanych liczników.
 */
export async function autoStopTimersForOrganization(db: PrismaClient, input: AutoStopTimersInput): Promise<number> {
  const threshold = new Date(input.now.getTime() - TIMER_AUTO_STOP_MS);
  const candidates = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, input.organizationId);
    return tx.issueTimer.findMany({
      where: { organizationId: input.organizationId, startedAt: { lte: threshold } },
      select: { accountId: true },
      orderBy: { startedAt: "asc" },
    });
  });

  let stopped = 0;
  for (const candidate of candidates) {
    const didStop = await db.$transaction(async (tx) => {
      await setTransactionOrganization(tx, input.organizationId);
      await lockTimerOwner(tx, input.organizationId, candidate.accountId);
      const before = await findTimer(tx, input.organizationId, candidate.accountId);
      if (!before || before.startedAt.getTime() > threshold.getTime()) return false;
      await lockIssuesForTime(tx, [before.issueId]);
      const timer = await findTimer(tx, input.organizationId, candidate.accountId);
      if (!timer || timer.startedAt.getTime() > threshold.getTime()) return false;
      await stopTimerInTx(tx, {
        organizationId: input.organizationId,
        timer,
        endedAt: new Date(timer.startedAt.getTime() + TIMER_AUTO_STOP_MS),
        timeZone: input.timeZone,
        now: input.now,
      });
      await insertInboxItems(tx, [
        {
          organizationId: input.organizationId,
          recipientAccountId: timer.accountId,
          kind: "TIMER_AUTO_STOPPED",
          issueId: timer.issueId,
          actorAccountId: null,
          commentId: null,
          createdAt: input.now,
        },
      ]);
      return true;
    });
    if (didStop) stopped += 1;
  }
  return stopped;
}
