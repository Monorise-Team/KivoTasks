import "server-only";
import {
  KIVOTASKS_PROJECT_MONTH_MAX_PROJECTS,
  kivotasksEmployeeMonthResourceId,
  kivotasksProjectChanged,
  kivotasksTimeLogProjectMonthChanged,
  type EventEnvelope,
} from "@monorise-team/events";
import { setTransactionOrganization, uuidv7, type PrismaClient, type Tx } from "@kivotasks/db";
import { config } from "./config";
import { shouldSkipCompany } from "./data-deletions";
import { getDb } from "./db";
import { resolveOrganizationToday } from "./organization-time-zone";
import { flushTimeOutbox, TIME_EVENT_SOURCE, toOutboxRow } from "./time-events";

/**
 * Koszty pracy i rentowność projektów (K-19, ADR-0128). HiraHR i FynraFinance dostają listę projektów firmy
 * (`kivotasks.project.changed`), a sam HiraHR minuty osoby na projektach w zakończonym miesiącu
 * (`kivotasks.time_log.project_month_changed`). Zdarzenia są skierowane: Core nie oddaje ich innym aplikacjom.
 *
 * Czas zmienia się w wielu miejscach (wpisy, liczniki, usunięcie zadania, przeniesienie zadania do innego projektu,
 * import), dlatego zadanie w tle porównuje stan bazy z ostatnio wysłanym zdarzeniem i wysyła tylko różnice.
 */

const PROJECT = "project";
const EMPLOYEE_MONTH = "employee_month";

/** Ile zakończonych miesięcy obejmuje wysyłka. Późniejsza zmiana starszego miesiąca nie zmienia już kosztów. */
export const PROJECT_MONTHS_BACK = 12;

/** Tyle zdarzeń firmy trafia do kolejki naraz. Następne czekają, aż Core przyjmie poprzednie. */
const BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 40;

/** Co jakiś czas wysyłamy wszystko od nowa, więc zdarzenie, które nie dotarło, nie psuje kosztów na stałe. */
const REFRESH_AFTER_MS = 30 * 24 * 60 * 60_000;

/** Nadanie dostępu 100 osobom w jednym dniu zleca najwyżej jedną ponowną wysyłkę. */
const RESEND_AT_MOST_EVERY_MS = 24 * 60 * 60_000;

const FIRST_RUN_DELAY_MS = 30_000;

type ProjectData = Parameters<typeof kivotasksProjectChanged.create>[0]["data"];
type ProjectMonthData = Parameters<typeof kivotasksTimeLogProjectMonthChanged.create>[0]["data"];

export type ProjectEventsReceiver = "hirahr" | "fynrafinance";

export function isProjectEventsReceiver(productKey: string): productKey is ProjectEventsReceiver {
  return productKey === "hirahr" || productKey === "fynrafinance";
}

/**
 * Firma zaczyna używać HiraHR albo FynraFinance. Kanał Core nie oddaje zdarzeń sprzed włączenia aplikacji, więc
 * wszystko, co wysłano do tej chwili, pójdzie jeszcze raz w najbliższym przebiegu zadania.
 */
export async function requestProjectEventsResendInTx(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
  receiver: ProjectEventsReceiver,
  now: Date = new Date(),
): Promise<void> {
  const notSince = new Date(now.getTime() - RESEND_AT_MOST_EVERY_MS);
  if (receiver === "hirahr") {
    await tx.$executeRaw`UPDATE "public"."team_organizations" SET "hirahr_resend_before" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND ("hirahr_resend_before" IS NULL OR "hirahr_resend_before" < ${notSince})`;
  } else {
    await tx.$executeRaw`UPDATE "public"."team_organizations" SET "fynrafinance_resend_before" = ${now}
      WHERE "organization_id" = ${organizationId}::uuid
        AND ("fynrafinance_resend_before" IS NULL OR "fynrafinance_resend_before" < ${notSince})`;
  }
}

export interface ProjectMinutes {
  /** `null` to czas na zadaniach bez projektu. */
  readonly projectId: string | null;
  readonly minutes: number;
}

/** Minuty miesiąca w postaci zdarzenia: projekty od największego, a najmniejsze ponad limit w `otherMinutes`. */
export function toProjectMonthData(
  employeeId: string,
  month: string,
  rows: readonly ProjectMinutes[],
): ProjectMonthData {
  const projects = rows
    .flatMap(({ projectId, minutes }) => (projectId !== null && minutes > 0 ? [{ projectId, minutes }] : []))
    .sort((a, b) => b.minutes - a.minutes || (a.projectId < b.projectId ? -1 : 1));
  const sent = projects.slice(0, KIVOTASKS_PROJECT_MONTH_MAX_PROJECTS);
  const total = rows.reduce((sum, { minutes }) => sum + minutes, 0);
  return {
    employeeId,
    month,
    projects: sent,
    otherMinutes: total - sent.reduce((sum, { minutes }) => sum + minutes, 0),
  };
}

const projectKey = ({ name, status, archived }: ProjectData) => JSON.stringify([name, status, archived]);
const monthKey = ({ projects, otherMinutes }: ProjectMonthData) =>
  JSON.stringify([otherMinutes, projects.map(({ projectId, minutes }) => `${projectId}:${minutes}`).sort()]);

interface LastSent<Data> {
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly occurredAt: Date;
  readonly payload: Data;
}

async function readLastSent<Data>(tx: Tx, organizationId: string, resourceType: string) {
  const rows = await tx.$queryRaw<LastSent<Data>[]>`
    SELECT DISTINCT ON ("resource_id")
      "resource_id" AS "resourceId", "resource_version" AS "resourceVersion", "occurred_at" AS "occurredAt", "payload"
    FROM "public"."outbox_events"
    WHERE "organization_id" = ${organizationId}::uuid AND "resource_type" = ${resourceType}
    ORDER BY "resource_id", "resource_version" DESC`;
  return new Map(rows.map((row) => [row.resourceId, row]));
}

/** `2027-01` i -12 daje `2026-01`. */
function addMonths(month: string, count: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
}

interface CompanyRun {
  readonly organizationId: string;
  /** Bieżący miesiąc w strefie czasowej firmy; do HiraHR idą tylko wcześniejsze. */
  readonly currentMonth: string;
  readonly now: Date;
}

/** Zmienione projekty firmy, razem z archiwalnymi, bo ludzie mają na nich czas z poprzednich miesięcy. */
async function changedProjects(tx: Tx, run: CompanyRun, resendBefore: Date): Promise<EventEnvelope[]> {
  const { organizationId, now } = run;
  const last = await readLastSent<ProjectData>(tx, organizationId, PROJECT);
  const projects = await tx.project.findMany({
    where: { organizationId },
    select: { id: true, name: true, status: true, archivedAt: true },
    orderBy: { id: "asc" },
  });
  return projects.flatMap(({ id, name, status, archivedAt }) => {
    const data: ProjectData = { projectId: id, name, status, archived: archivedAt !== null };
    const previous = last.get(id);
    if (previous && previous.occurredAt >= resendBefore && projectKey(previous.payload) === projectKey(data)) return [];
    return [
      kivotasksProjectChanged.create({
        id: uuidv7(),
        source: TIME_EVENT_SOURCE,
        organizationId,
        resourceType: PROJECT,
        resourceId: id,
        resourceVersion: (previous?.resourceVersion ?? 0) + 1,
        occurredAt: now,
        data,
      }),
    ];
  });
}

/** Zmieniony czas osób na projektach w zakończonych miesiącach. Osoby usuniętej w Core (K-26) już nie wysyłamy. */
async function changedMonths(tx: Tx, run: CompanyRun, resendBefore: Date): Promise<EventEnvelope[]> {
  const { organizationId, currentMonth, now } = run;
  const firstMonth = addMonths(currentMonth, -PROJECT_MONTHS_BACK);
  const last = await readLastSent<ProjectMonthData>(tx, organizationId, EMPLOYEE_MONTH);
  const removed = new Set(
    (await tx.personRemoval.findMany({ where: { organizationId }, select: { employeeId: true } })).map(
      ({ employeeId }) => employeeId,
    ),
  );
  const rows = await tx.$queryRaw<(ProjectMinutes & { employeeId: string; month: string })[]>`
    SELECT e."employee_id" AS "employeeId", to_char(e."work_date", 'YYYY-MM') AS "month",
           i."project_id" AS "projectId", sum(e."minutes")::int AS "minutes"
    FROM "public"."issue_time_entries" e
    JOIN "public"."issues" i ON i."organization_id" = e."organization_id" AND i."id" = e."issue_id"
    WHERE e."organization_id" = ${organizationId}::uuid
      AND e."work_date" >= ${`${firstMonth}-01`}::date AND e."work_date" < ${`${currentMonth}-01`}::date
    GROUP BY 1, 2, 3
    ORDER BY 1, 2`;

  const months = new Map<string, { employeeId: string; month: string; rows: ProjectMinutes[] }>();
  // Miesiąc, z którego zniknął cały czas, też trzeba wysłać: jako pusty
  for (const { payload } of last.values()) {
    const { employeeId, month, projects, otherMinutes } = payload;
    if (month < firstMonth || month >= currentMonth || (projects.length === 0 && otherMinutes === 0)) continue;
    months.set(kivotasksEmployeeMonthResourceId(employeeId, month), { employeeId, month, rows: [] });
  }
  for (const { employeeId, month, projectId, minutes } of rows) {
    const resourceId = kivotasksEmployeeMonthResourceId(employeeId, month);
    const entry = months.get(resourceId) ?? { employeeId, month, rows: [] };
    entry.rows.push({ projectId, minutes });
    months.set(resourceId, entry);
  }

  return [...months].flatMap(([resourceId, { employeeId, month, rows: minutes }]) => {
    if (removed.has(employeeId)) return [];
    const data = toProjectMonthData(employeeId, month, minutes);
    const previous = last.get(resourceId);
    if (previous && previous.occurredAt >= resendBefore && monthKey(previous.payload) === monthKey(data)) return [];
    return [
      kivotasksTimeLogProjectMonthChanged.create({
        id: uuidv7(),
        source: TIME_EVENT_SOURCE,
        organizationId,
        resourceType: EMPLOYEE_MONTH,
        resourceId,
        resourceVersion: (previous?.resourceVersion ?? 0) + 1,
        occurredAt: now,
        data,
      }),
    ];
  });
}

const latest = (now: Date, ...dates: (Date | null)[]) =>
  new Date(Math.max(now.getTime() - REFRESH_AFTER_MS, ...dates.map((date) => date?.getTime() ?? 0)));

/**
 * Dopisuje do `outbox_events` zmiany jednej firmy i zwraca, ile ich dopisano. Dopóki poprzednie czekają na Core,
 * niczego nie dokłada, więc kolejka nie rośnie, gdy Core nie odpowiada.
 */
async function enqueueCompanyChanges(db: PrismaClient, run: CompanyRun): Promise<number> {
  const { organizationId, now } = run;
  return db.$transaction(
    async (tx) => {
      if (await shouldSkipCompany(tx, organizationId)) return 0;
      await setTransactionOrganization(tx, organizationId);
      const lockKey = `kivotasks.project-events:${organizationId}`;
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) AS "locked"`;
      if (!lock?.locked) return 0;
      const waiting = await tx.outboxEvent.findFirst({
        where: {
          organizationId,
          resourceType: { in: [PROJECT, EMPLOYEE_MONTH] },
          publishedAt: null,
          failedAt: null,
        },
        select: { id: true },
      });
      if (waiting) return 0;

      const company = await tx.teamOrganization.findUnique({ where: { organizationId } });
      if (!company) return 0;
      const { hirahrResendBefore, fynrafinanceResendBefore } = company;
      const events = await changedProjects(tx, run, latest(now, hirahrResendBefore, fynrafinanceResendBefore));
      if (events.length < BATCH_SIZE) events.push(...(await changedMonths(tx, run, latest(now, hirahrResendBefore))));
      const batch = events.slice(0, BATCH_SIZE);
      if (batch.length > 0) {
        await tx.outboxEvent.createMany({ data: batch.map((event) => toOutboxRow(event, organizationId)) });
      }
      return batch.length;
    },
    { timeout: 30_000 },
  );
}

export interface RunProjectEventsJobOptions {
  readonly db?: PrismaClient;
  readonly now?: () => Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

/** Jeden przebieg: firmy z `team_organizations` (bez RLS), każda osobno pod swoim RLS. Zwraca liczbę zdarzeń. */
export async function runProjectEventsJobOnce(options: RunProjectEventsJobOptions = {}): Promise<number> {
  const db = options.db ?? getDb();
  const getNow = options.now ?? (() => new Date());
  const organizations = await db.teamOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });

  let queued = 0;
  for (const { organizationId } of organizations) {
    let currentMonth: string;
    try {
      const { today } = await resolveOrganizationToday(organizationId, { mode: "strict", now: getNow() });
      currentMonth = today.slice(0, 7);
    } catch {
      // Core nie odpowiada albo firma nie ma już KivoTasks. W obu przypadkach nie ma czego wysyłać.
      continue;
    }
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
        const count = await enqueueCompanyChanges(db, { organizationId, currentMonth, now: getNow() });
        if (count === 0) break;
        queued += count;
        await flushTimeOutbox({ organizationId, db, now: getNow });
        if (count < BATCH_SIZE) break;
      }
    } catch (error) {
      console.error(`[kivotasks.project-events] Błąd wysyłki projektów firmy ${organizationId}:`, error);
    }
  }
  return queued;
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopProjectEventsJob?: (() => void) | null };

/** Uruchamia wysyłkę projektów i czasu na projektach raz na proces, gdy `config.projectEventsIntervalMs > 0`. */
export function startProjectEventsJob(): () => void {
  if (processGlobal.__kivotasksStopProjectEventsJob) return processGlobal.__kivotasksStopProjectEventsJob;
  const intervalMs = config.projectEventsIntervalMs;
  if (intervalMs <= 0) return () => {};

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void runProjectEventsJobOnce()
        .catch((error: unknown) => {
          console.error("[kivotasks.project-events] Nieoczekiwany błąd wysyłki projektów:", error);
        })
        .finally(() => schedule(intervalMs));
    }, delayMs);
    timer.unref?.();
  };
  schedule(Math.min(FIRST_RUN_DELAY_MS, intervalMs));

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (processGlobal.__kivotasksStopProjectEventsJob === stop) processGlobal.__kivotasksStopProjectEventsJob = null;
  };
  processGlobal.__kivotasksStopProjectEventsJob = stop;
  return stop;
}
