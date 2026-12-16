import "server-only";
import {
  CreateTimeEntryInput,
  UpdateTimeEntryInput,
  type IssueTime,
  type IssueTimeEntry,
  type RunningTimer,
  type StoppedTimer,
  type TimeTotal,
} from "@kivotasks/contracts";
import { uuidv7, withUser, type Tx } from "@kivotasks/db";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import { getCycle } from "./cycles-service";
import { getDb } from "./db";
import { assertIssueNotArchived, formatIssueIdentifier } from "./issue-helpers";
import { getIssuesStore, type IssueLocation } from "./issues-store";
import { getOrganizationTimeZone, todayInTimeZone } from "./organization-time-zone";
import {
  canLogTeamTime,
  canReadTeamTime,
  PERMISSION_DENIED_MESSAGE,
  readableIssueScope,
  readableIssueTeamsFilter,
  requireAuthorizedSnapshot,
} from "./permissions";
import { getProject } from "./projects-service";
import { enqueueDailyTotals, flushTimeOutbox, lockEmployeeDays } from "./time-events";
import {
  formatMinutesForMessage,
  formatWorkDate,
  resolveTimerEnd,
  TIMER_AUTO_STOP_MS,
  toWorkDateValue,
} from "./time-helpers";
import {
  findTimer,
  lockIssuesForTime,
  lockTimerOwner,
  remainingDayMinutes,
  stopTimerInTx,
  type LockedTimeIssue,
  type TimeEntryRecord,
  type TimerRecord,
} from "./time-store-prisma";
import { resolveIssueViewerAccess } from "./triage-access";

/**
 * Czas pracy na zadaniach (K-09, ADR-0115). Przykład: Anna (członek zespołu MAG) uruchamia licznik przy MAG-21,
 * przełącza się na MAG-20 (licznik MAG-21 zapisuje 1 h 30 min) i dopisuje ręcznie 45 min z notatką. Zespół widzi sumy
 * zadań, a Jan z `kivotasks.time.read` w zespole MAG także wpisy Anny. Goście projektu (ADR-0109) i zgłaszający
 * z innych zespołów (ADR-0108) nie widzą czasu pracy.
 */

export const TIME_ENTRY_NOT_FOUND_MESSAGE = "Nie znaleziono wpisu czasu";
export const TIME_TEAM_ONLY_MESSAGE = "Czas pracy przy zadaniu widzi tylko zespół zadania";
export const TIMER_NOT_RUNNING_MESSAGE = "Nie masz uruchomionego licznika";
const ISSUE_NOT_FOUND_MESSAGE = "Nie znaleziono zadania";
const FUTURE_DATE_MESSAGE = "Czasu pracy nie można zapisać na przyszły dzień";
const MAX_LISTED_ENTRIES = 1000;

const processGlobal = globalThis as typeof globalThis & { __kivotasksTimeNowForTests?: (() => Date) | null };

/** Bieżąca chwila dla czasu pracy (w testach sterowalna przez `setTimeNowForTests`). */
export function getTimeNow(): Date {
  return processGlobal.__kivotasksTimeNowForTests ? processGlobal.__kivotasksTimeNowForTests() : new Date();
}

/** Nadpisuje zegar czasu pracy (wyłącznie do testów). */
export function setTimeNowForTests(nowFn: (() => Date) | null): void {
  processGlobal.__kivotasksTimeNowForTests = nowFn;
}

interface IssueTimeContext {
  readonly snapshot: PermissionSnapshot;
  readonly issue: IssueLocation;
  readonly canLog: boolean;
  readonly canViewOthers: boolean;
}

/** Zadanie z poziomem dostępu `TEAM` (inaczej `404` albo `403`) i uprawnieniami do czasu pracy w jego zespole. */
async function resolveTimeIssue(caller: Caller, issueId: string): Promise<IssueTimeContext> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const issue = await getIssuesStore().findIssueLocationById(caller, issueId);
  const access = issue ? resolveIssueViewerAccess(issue, readableIssueScope(snapshot), caller.accountId) : null;
  if (!issue || access === null) {
    throw new ApiFailure(404, "NOT_FOUND", ISSUE_NOT_FOUND_MESSAGE);
  }
  if (access !== "TEAM") {
    throw new ApiFailure(403, "PERMISSION_DENIED", TIME_TEAM_ONLY_MESSAGE);
  }
  return {
    snapshot,
    issue,
    canLog: issue.archivedAt === null && canLogTeamTime(snapshot, issue.teamId),
    canViewOthers: canReadTeamTime(snapshot, issue.teamId),
  };
}

/** Wymaga prawa zapisu czasu przy zadaniu: zadanie w archiwum to `409`, brak uprawnień to `403`. */
function assertCanLog(context: IssueTimeContext): void {
  assertIssueNotArchived(context.issue);
  if (!context.canLog) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
}

/** Zablokowane do zapisu zadanie poza archiwum albo `404` / `409`. */
async function lockWritableTimeIssue(tx: Tx, issueId: string): Promise<LockedTimeIssue> {
  const locked = (await lockIssuesForTime(tx, [issueId])).get(issueId.toLowerCase());
  if (!locked) {
    throw new ApiFailure(404, "NOT_FOUND", ISSUE_NOT_FOUND_MESSAGE);
  }
  assertIssueNotArchived(locked);
  return locked;
}

async function resolveToday(caller: Caller, now: Date): Promise<{ today: string; timeZone: string }> {
  const timeZone = await getOrganizationTimeZone({
    organizationId: caller.organizationId,
    mode: "lenient",
    nowMs: now.getTime(),
  });
  return { today: todayInTimeZone(now, timeZone), timeZone };
}

function assertNotFutureDate(workDate: string, today: string): void {
  if (workDate > today) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "workDate", message: FUTURE_DATE_MESSAGE },
    ]);
  }
}

function dayLimitFailure(remaining: number): ApiFailure {
  const message =
    remaining === 0
      ? "W tym dniu masz już zapisane 24 godziny na zadaniach"
      : `W tym dniu możesz dopisać jeszcze najwyżej ${formatMinutesForMessage(remaining)}. Razem na wszystkich zadaniach nie więcej niż 24 godziny`;
  return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [{ field: "minutes", message }]);
}

async function resolveNames(caller: Caller, accountIds: Iterable<string>): Promise<ReadonlyMap<string, string>> {
  return tryResolveOrganizationMemberNames(caller.organizationId, new Set(accountIds));
}

function personName(accountId: string, names: ReadonlyMap<string, string>, caller: Caller): string {
  const key = accountId.toLowerCase();
  const fromDirectory = names.get(key);
  if (fromDirectory && fromDirectory !== UNKNOWN_PERSON_NAME) return fromDirectory;
  if (key === caller.accountId.toLowerCase()) {
    const fromSession = caller.session?.profile.name?.trim();
    if (fromSession) return fromSession;
  }
  return fromDirectory ?? UNKNOWN_PERSON_NAME;
}

function toIssueTimeEntry(
  record: TimeEntryRecord,
  names: ReadonlyMap<string, string>,
  caller: Caller,
  canLog: boolean,
): IssueTimeEntry {
  const own = record.accountId.toLowerCase() === caller.accountId.toLowerCase();
  return {
    id: record.id,
    issueId: record.issueId,
    person: { accountId: record.accountId, name: personName(record.accountId, names, caller) },
    workDate: formatWorkDate(record.workDate),
    minutes: record.minutes,
    note: record.note,
    source: record.source,
    startedAt: record.startedAt?.toISOString() ?? null,
    endedAt: record.endedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    canEdit: own && canLog,
  };
}

function toRunningTimer(timer: TimerRecord, issue: Pick<LockedTimeIssue, "teamId" | "teamKey" | "number" | "title">) {
  return {
    issueId: timer.issueId,
    teamId: issue.teamId,
    identifier: formatIssueIdentifier(issue.teamKey, issue.number),
    title: issue.title,
    startedAt: timer.startedAt.toISOString(),
    autoStopAt: new Date(timer.startedAt.getTime() + TIMER_AUTO_STOP_MS).toISOString(),
  } satisfies RunningTimer;
}

/** `GET /api/v1/issues/{issueId}/time`: suma zadania, własna suma, własne wpisy, a z `time.read` także cudze. */
export async function getIssueTime(caller: Caller, issueId: string): Promise<IssueTime> {
  const context = await resolveTimeIssue(caller, issueId);
  const { entries, totalMinutes, myMinutes } = await withUser(getDb(), caller, async (tx) => {
    const where = { organizationId: caller.organizationId, issueId: context.issue.id };
    // Zapytania po kolei: transakcja interaktywna Prismy używa jednego połączenia
    const rows = await tx.issueTimeEntry.findMany({
      where: context.canViewOthers ? where : { ...where, accountId: caller.accountId },
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: MAX_LISTED_ENTRIES,
    });
    const total = await tx.issueTimeEntry.aggregate({ where, _sum: { minutes: true } });
    const mine = await tx.issueTimeEntry.aggregate({
      where: { ...where, accountId: caller.accountId },
      _sum: { minutes: true },
    });
    return { entries: rows, totalMinutes: total._sum.minutes ?? 0, myMinutes: mine._sum.minutes ?? 0 };
  });
  const names = await resolveNames(
    caller,
    entries.map((entry) => entry.accountId),
  );
  return {
    issueId: context.issue.id,
    totalMinutes,
    myMinutes,
    canLog: context.canLog,
    canViewOthers: context.canViewOthers,
    entries: entries.map((entry) => toIssueTimeEntry(entry, names, caller, context.canLog)),
  };
}

/** `POST /api/v1/issues/{issueId}/time`: ręczny wpis własnego czasu (dziś albo wcześniej, najwyżej 24 h dziennie). */
export async function createTimeEntry(caller: Caller, issueId: string, body: unknown): Promise<IssueTimeEntry> {
  const context = await resolveTimeIssue(caller, issueId);
  assertCanLog(context);
  const input = CreateTimeEntryInput.parse(body);
  const now = getTimeNow();
  const { today } = await resolveToday(caller, now);
  assertNotFutureDate(input.workDate, today);
  const note = input.note ? input.note : null;

  const created = await withUser(getDb(), caller, async (tx) => {
    await lockWritableTimeIssue(tx, context.issue.id);
    const key = { employeeId: caller.employeeId, workDate: input.workDate };
    await lockEmployeeDays(tx, caller.organizationId, [key]);
    const remaining = await remainingDayMinutes(tx, caller.organizationId, key);
    if (input.minutes > remaining) throw dayLimitFailure(remaining);
    const entry = await tx.issueTimeEntry.create({
      data: {
        id: uuidv7(now.getTime()),
        organizationId: caller.organizationId,
        issueId: context.issue.id,
        accountId: caller.accountId,
        employeeId: caller.employeeId,
        workDate: toWorkDateValue(input.workDate),
        minutes: input.minutes,
        note,
        source: "MANUAL",
        createdAt: now,
        updatedAt: now,
      },
    });
    await enqueueDailyTotals(tx, caller.organizationId, [key], now);
    return entry;
  });
  await flushTimeOutbox({ organizationId: caller.organizationId });
  const names = await resolveNames(caller, [caller.accountId]);
  return toIssueTimeEntry(created, names, caller, true);
}

/** Własny wpis czasu albo `404` (wpis innej osoby wygląda jak nieistniejący). */
async function findOwnEntry(caller: Caller, entryId: string): Promise<TimeEntryRecord> {
  const entry = await withUser(getDb(), caller, (tx) =>
    tx.issueTimeEntry.findFirst({
      where: { id: entryId, organizationId: caller.organizationId, accountId: caller.accountId },
    }),
  );
  if (!entry) throw new ApiFailure(404, "NOT_FOUND", TIME_ENTRY_NOT_FOUND_MESSAGE);
  return entry;
}

/** Ponownie czyta własny wpis w transakcji zapisu (po blokadzie zadania). */
async function findOwnEntryInTx(tx: Tx, caller: Caller, entryId: string): Promise<TimeEntryRecord> {
  const entry = await tx.issueTimeEntry.findFirst({
    where: { id: entryId, organizationId: caller.organizationId, accountId: caller.accountId },
  });
  if (!entry) throw new ApiFailure(404, "NOT_FOUND", TIME_ENTRY_NOT_FOUND_MESSAGE);
  return entry;
}

/** `PATCH /api/v1/time-entries/{entryId}`: zmiana własnego wpisu (zmiana minut albo dnia wpisu z licznika daje `MANUAL`). */
export async function updateTimeEntry(caller: Caller, entryId: string, body: unknown): Promise<IssueTimeEntry> {
  const input = UpdateTimeEntryInput.parse(body);
  const existing = await findOwnEntry(caller, entryId);
  const context = await resolveTimeIssue(caller, existing.issueId).catch((error: unknown) => {
    if (error instanceof ApiFailure && error.status === 404) {
      throw new ApiFailure(404, "NOT_FOUND", TIME_ENTRY_NOT_FOUND_MESSAGE);
    }
    throw error;
  });
  assertCanLog(context);
  const now = getTimeNow();
  if (input.workDate !== undefined) {
    const { today } = await resolveToday(caller, now);
    assertNotFutureDate(input.workDate, today);
  }

  const { updated, changedTotals } = await withUser(getDb(), caller, async (tx) => {
    await lockWritableTimeIssue(tx, existing.issueId);
    const current = await findOwnEntryInTx(tx, caller, entryId);
    const previousDate = formatWorkDate(current.workDate);
    const nextDate = input.workDate ?? previousDate;
    const nextMinutes = input.minutes ?? current.minutes;
    const timeChanged = nextDate !== previousDate || nextMinutes !== current.minutes;
    const keys = [
      { employeeId: current.employeeId, workDate: previousDate },
      { employeeId: current.employeeId, workDate: nextDate },
    ];
    if (timeChanged) {
      await lockEmployeeDays(tx, caller.organizationId, keys);
      const remaining = await remainingDayMinutes(
        tx,
        caller.organizationId,
        { employeeId: current.employeeId, workDate: nextDate },
        { excludeEntryId: current.id },
      );
      if (nextMinutes > remaining) throw dayLimitFailure(remaining);
    }
    const note = input.note === undefined ? current.note : input.note ? input.note : null;
    const record = await tx.issueTimeEntry.update({
      where: { id: current.id },
      data: {
        workDate: toWorkDateValue(nextDate),
        minutes: nextMinutes,
        note,
        ...(timeChanged ? { source: "MANUAL" as const, startedAt: null, endedAt: null } : {}),
        updatedAt: now,
      },
    });
    if (timeChanged) await enqueueDailyTotals(tx, caller.organizationId, keys, now);
    return { updated: record, changedTotals: timeChanged };
  });
  if (changedTotals) await flushTimeOutbox({ organizationId: caller.organizationId });
  const names = await resolveNames(caller, [caller.accountId]);
  return toIssueTimeEntry(updated, names, caller, true);
}

/** `DELETE /api/v1/time-entries/{entryId}`: usunięcie własnego wpisu. */
export async function deleteTimeEntry(caller: Caller, entryId: string): Promise<void> {
  const existing = await findOwnEntry(caller, entryId);
  const context = await resolveTimeIssue(caller, existing.issueId).catch((error: unknown) => {
    if (error instanceof ApiFailure && error.status === 404) {
      throw new ApiFailure(404, "NOT_FOUND", TIME_ENTRY_NOT_FOUND_MESSAGE);
    }
    throw error;
  });
  assertCanLog(context);
  const now = getTimeNow();
  await withUser(getDb(), caller, async (tx) => {
    await lockWritableTimeIssue(tx, existing.issueId);
    const current = await findOwnEntryInTx(tx, caller, entryId);
    const key = { employeeId: current.employeeId, workDate: formatWorkDate(current.workDate) };
    await lockEmployeeDays(tx, caller.organizationId, [key]);
    await tx.issueTimeEntry.delete({ where: { id: current.id } });
    await enqueueDailyTotals(tx, caller.organizationId, [key], now);
  });
  await flushTimeOutbox({ organizationId: caller.organizationId });
}

/** `GET /api/v1/me/timer`: uruchomiony licznik osoby albo `null`. */
export async function getMyTimer(caller: Caller): Promise<RunningTimer | null> {
  await requireAuthorizedSnapshot(caller);
  return withUser(getDb(), caller, async (tx) => {
    const timer = await tx.issueTimer.findUnique({
      where: { organizationId_accountId: { organizationId: caller.organizationId, accountId: caller.accountId } },
      include: { issue: { select: { teamId: true, number: true, title: true, team: { select: { key: true } } } } },
    });
    if (!timer) return null;
    return toRunningTimer(timer, {
      teamId: timer.issue.teamId,
      teamKey: timer.issue.team.key,
      number: timer.issue.number,
      title: timer.issue.title,
    });
  });
}

/**
 * `POST /api/v1/issues/{issueId}/timer`: uruchamia licznik przy zadaniu. Uruchomiony licznik przy innym zadaniu jest
 * najpierw zatrzymywany i zapisywany (jeden licznik na osobę); ten sam licznik zostaje bez zmian.
 */
export async function startTimer(caller: Caller, issueId: string): Promise<RunningTimer> {
  const context = await resolveTimeIssue(caller, issueId);
  assertCanLog(context);
  const now = getTimeNow();
  const { timeZone } = await resolveToday(caller, now);

  const { timer, stoppedPrevious } = await withUser(getDb(), caller, async (tx) => {
    await lockTimerOwner(tx, caller.organizationId, caller.accountId);
    const before = await findTimer(tx, caller.organizationId, caller.accountId);
    const locked = await lockIssuesForTime(tx, before ? [before.issueId, context.issue.id] : [context.issue.id]);
    const target = locked.get(context.issue.id.toLowerCase());
    if (!target) throw new ApiFailure(404, "NOT_FOUND", ISSUE_NOT_FOUND_MESSAGE);
    assertIssueNotArchived(target);

    const current = await findTimer(tx, caller.organizationId, caller.accountId);
    if (current && current.issueId.toLowerCase() === context.issue.id.toLowerCase()) {
      return { timer: toRunningTimer(current, target), stoppedPrevious: false };
    }
    if (current) {
      await stopTimerInTx(tx, {
        organizationId: caller.organizationId,
        timer: current,
        endedAt: resolveTimerEnd(current.startedAt, now),
        timeZone,
        now,
      });
    }
    const created = await tx.issueTimer.create({
      data: {
        organizationId: caller.organizationId,
        accountId: caller.accountId,
        employeeId: caller.employeeId,
        issueId: context.issue.id,
        startedAt: now,
      },
    });
    return { timer: toRunningTimer(created, target), stoppedPrevious: current !== null };
  });
  if (stoppedPrevious) await flushTimeOutbox({ organizationId: caller.organizationId });
  return timer;
}

/** `DELETE /api/v1/me/timer`: zatrzymuje licznik i zapisuje czas (po jednym wpisie na dzień firmy). */
export async function stopTimer(caller: Caller): Promise<StoppedTimer> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const now = getTimeNow();
  const { timeZone } = await resolveToday(caller, now);

  const result = await withUser(getDb(), caller, async (tx) => {
    await lockTimerOwner(tx, caller.organizationId, caller.accountId);
    const before = await findTimer(tx, caller.organizationId, caller.accountId);
    if (!before) throw new ApiFailure(404, "NOT_FOUND", TIMER_NOT_RUNNING_MESSAGE);
    const locked = await lockIssuesForTime(tx, [before.issueId]);
    const timer = await findTimer(tx, caller.organizationId, caller.accountId);
    if (!timer) throw new ApiFailure(404, "NOT_FOUND", TIMER_NOT_RUNNING_MESSAGE);
    const endedAt = resolveTimerEnd(timer.startedAt, now);
    const entries = await stopTimerInTx(tx, {
      organizationId: caller.organizationId,
      timer,
      endedAt,
      timeZone,
      now,
    });
    const issue = locked.get(timer.issueId.toLowerCase());
    return { timer, endedAt, entries, issue };
  });
  if (result.entries.length > 0) await flushTimeOutbox({ organizationId: caller.organizationId });
  const canLog =
    result.issue !== undefined && result.issue.archivedAt === null && canLogTeamTime(snapshot, result.issue.teamId);
  const names = await resolveNames(caller, [caller.accountId]);
  return {
    issueId: result.timer.issueId,
    startedAt: result.timer.startedAt.toISOString(),
    endedAt: result.endedAt.toISOString(),
    entries: result.entries.map((entry) => toIssueTimeEntry(entry, names, caller, canLog)),
  };
}

/** `GET /api/v1/projects/{projectId}/time-total`: suma czasu na widocznych zadaniach projektu (bez gości). */
export async function getProjectTimeTotal(caller: Caller, projectId: string): Promise<TimeTotal> {
  const project = await getProject(caller, projectId);
  if (project.viewerAccess !== "TEAM") {
    throw new ApiFailure(403, "PERMISSION_DENIED", TIME_TEAM_ONLY_MESSAGE);
  }
  const snapshot = await requireAuthorizedSnapshot(caller);
  const teams = readableIssueTeamsFilter(snapshot);
  const aggregate = await withUser(getDb(), caller, (tx) =>
    tx.issueTimeEntry.aggregate({
      where: {
        organizationId: caller.organizationId,
        issue: {
          projectId: project.id,
          deletedAt: null,
          ...(teams === "ALL" ? {} : { teamId: { in: teams } }),
        },
      },
      _sum: { minutes: true },
    }),
  );
  return { totalMinutes: aggregate._sum.minutes ?? 0 };
}

/** `GET /api/v1/cycles/{cycleId}/time-total`: suma czasu na zadaniach cyklu (dostęp jak do cyklu). */
export async function getCycleTimeTotal(caller: Caller, cycleId: string): Promise<TimeTotal> {
  const cycle = await getCycle(caller, cycleId);
  const aggregate = await withUser(getDb(), caller, (tx) =>
    tx.issueTimeEntry.aggregate({
      where: {
        organizationId: caller.organizationId,
        issue: { cycleId: cycle.id, deletedAt: null },
      },
      _sum: { minutes: true },
    }),
  );
  return { totalMinutes: aggregate._sum.minutes ?? 0 };
}
