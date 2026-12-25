import "server-only";
import {
  coreEvents,
  createEventConsumer,
  createEventFeedPoller,
  defineEventCatalog,
  hirahrEvents,
  type EventConsumer,
  type EventEnvelope,
  type EventFeedPoller,
  type EventHandler,
  type EventHandlers,
  type FeedPage,
} from "@monorise-team/events";
import type { CoreClient } from "@monorise-team/sdk";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import type { Tx } from "@kivotasks/db";
import { applyAbsenceApprovedInTx, applyAbsenceCancelledInTx } from "./absences-store";
import { invalidateCompanyCalendarCache } from "./company-calendar";
import { config } from "./config";
import { invalidateDirectoryNamesCache } from "./core-directory";
import { getMachineCoreClient } from "./core";
import { shouldSkipCompany, wakeDataDeletions } from "./data-deletions";
import { wakeDataExports } from "./data-exports";
import { getDb } from "./db";
import { invalidatePermissionCache } from "./permissions";
import { isUuid } from "./issue-helpers";
import {
  applyEmployeeCreatedInTx,
  applyEmployeeUpdatedInTx,
  applyEmploymentEndingInTx,
  applyEmploymentStartingInTx,
  applyUnitMemberAddedInTx,
  scheduleLateAssignmentForEmployeeInTx,
} from "./person-lists-store";
import { isPersonRemoved, removePersonInTx } from "./person-removals";
import { isProjectEventsReceiver, requestProjectEventsResendInTx } from "./project-events";
import { applyUnitChangeInTx } from "./teams-sync";

const CORE_EVENT_CONSUMER_NAME = "kivotasks";
const CORE_FEED_CURSOR_ID = "core";
const DEFAULT_FEED_LIMIT = 100;

/** Połączony katalog zdarzeń obsługiwanych przez KivoTasks (Core oraz nieobecności HiraHR, ADR-0105). */
export const kivoTasksEventCatalog = defineEventCatalog([...coreEvents.definitions, ...hirahrEvents.definitions]);

type KivoTasksEventHandlers = EventHandlers<typeof kivoTasksEventCatalog.definitions, EventFeedTx>;

/** Spóźnione zdarzenie nie może odtworzyć danych firmy, które usunięto po końcu umowy (K-26, ADR-0120). */
function skipRemovedCompanies(handlers: KivoTasksEventHandlers): KivoTasksEventHandlers {
  const guarded = Object.entries(handlers).map(([type, handler]) => {
    const run = handler as EventHandler<EventEnvelope, EventFeedTx>;
    const guardedRun: typeof run = async (event, context) => {
      if (await shouldSkipCompany(context.tx, event.organizationId)) return;
      await run(event, context);
    };
    return [type, guardedRun];
  });
  return Object.fromEntries(guarded) as KivoTasksEventHandlers;
}

/** Minimalny podzbiór klienta transakcji potrzebny odbiorcy zdarzeń (ułatwia wstrzyknięcie atrapy w testach). */
export interface EventFeedTx {
  processedEvent: {
    findUnique(args: { where: { consumer_eventId: { consumer: string; eventId: string } } }): Promise<unknown | null>;
    create(args: { data: { consumer: string; eventId: string; processedAt: Date } }): Promise<unknown>;
  };
  $executeRaw: Tx["$executeRaw"];
  $queryRaw: Tx["$queryRaw"];
}

/** Minimalny podzbiór klienta bazy danych potrzebny kanałowi zdarzeń Core (bez danych firmowych i bez RLS). */
export interface EventFeedDb {
  $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R>;
  eventFeedCursor: {
    findUnique(args: { where: { id: string } }): Promise<{ sequence: string } | null>;
    upsert(args: {
      where: { id: string };
      create: { id: string; sequence: string };
      update: { sequence: string };
    }): Promise<unknown>;
  };
}

export interface CreateCoreEventPollerOptions {
  db?: EventFeedDb;
  core?: Pick<CoreClient, "listProductEvents">;
  fetchPage?: (after: string | null, limit: number) => Promise<FeedPage>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
  /**
   * Wiersz kursora w `event_feed_cursors` (domyślnie `core`). Testy uruchamiane równolegle na jednej bazie
   * podają własny, bo każdy plik ma własną atrapę Core i wspólny kursor przeskakiwałby cudze zdarzenia.
   */
  cursorId?: string;
}

/**
 * Tworzy idempotentnego odbiorcę zdarzeń z MonoriseCore (`@monorise-team/events`).
 * Zapisuje przetworzone identyfikatory w `processed_events`, po `organization.permissions.changed`
 * natychmiast unieważnia pamięć podręczną uprawnień, po `organization.calendar.updated` (ADR-0107)
 * unieważnia pamięć podręczną kalendarza dni wolnych firmy, a po `hirahr.absence.approved` / `cancelled`
 * (integracja K-05, ADR-0105) aktualizuje tabelę `employee_absences` według `resourceVersion`, po
 * `organization.employee.anonymized` usuwa dane tej osoby i zapisuje zlecenie do potwierdzenia w Core (K-26, ADR-0120),
 * a po `organization.data_export.requested` i `organization.data_deletion.requested` tylko budzi pętlę, która odbiera
 * zlecenie z Core (K-26, ADR-0120). Nadanie dostępu do HiraHR albo FynraFinance zleca ponowną wysyłkę projektów i czasu
 * na projektach (K-19, ADR-0128, `project-events.ts`).
 *
 * Zdarzenia firmy, której dane usunięto po końcu umowy, są pomijane (`skipRemovedCompanies`).
 */
export function createCoreEventConsumer(db: EventFeedDb): EventConsumer {
  return createEventConsumer<EventFeedTx, typeof kivoTasksEventCatalog.definitions>({
    consumer: CORE_EVENT_CONSUMER_NAME,
    catalog: kivoTasksEventCatalog,
    transaction: (work) => db.$transaction(work),
    processed: {
      isProcessed: async (tx, consumer, eventId) =>
        Boolean(
          await tx.processedEvent.findUnique({
            where: { consumer_eventId: { consumer, eventId } },
          }),
        ),
      markProcessed: async (tx, consumer, eventId, processedAt) => {
        await tx.processedEvent.create({
          data: { consumer, eventId, processedAt },
        });
      },
    },
    handlers: skipRemovedCompanies({
      "organization.permissions.changed": async (event) => {
        invalidatePermissionCache({
          organizationId: event.organizationId ?? undefined,
          accountId: event.resourceId,
        });
      },
      "organization.calendar.updated": async (event) => {
        const organizationId = event.organizationId ?? event.resourceId;
        if (organizationId) {
          invalidateCompanyCalendarCache({
            organizationId,
            year: event.data.year,
          });
        }
      },
      "organization.unit.created": (event, { tx }) => applyUnitEvent(tx, event),
      "organization.unit.updated": (event, { tx }) => applyUnitEvent(tx, event),
      "organization.unit.archived": (event, { tx }) => applyUnitEvent(tx, event),
      // Członkowie są sprawdzani w Core na żywo przy przypisywaniu; czyścimy pamięć nazw katalogu
      // i obsługujemy regułę `TEAM_JOIN` oraz późne przypisanie list przyjęcia (K-07, ADR-0123).
      "organization.unit.member.added": async (event, { tx }) => {
        if (event.organizationId) invalidateDirectoryNamesCache(event.organizationId);
        if (
          !event.organizationId ||
          event.source !== "core" ||
          event.resourceType !== "unit" ||
          !isUuid(event.resourceId) ||
          !isUuid(event.data.employeeId)
        ) {
          return;
        }
        const occurredAt = new Date(event.occurredAt);
        if (Number.isNaN(occurredAt.getTime())) return;
        await applyUnitMemberAddedInTx(tx, {
          organizationId: event.organizationId,
          unitId: event.resourceId,
          employeeId: event.data.employeeId,
          previousRole: event.data.previousRole,
          occurredAt,
        });
      },
      "organization.unit.member.removed": async (event) => {
        if (event.organizationId) invalidateDirectoryNamesCache(event.organizationId);
      },
      "organization.employee.created": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "core" ||
          event.resourceType !== "employee" ||
          !isUuid(event.resourceId)
        ) {
          return;
        }
        const occurredAt = new Date(event.occurredAt);
        if (Number.isNaN(occurredAt.getTime())) return;
        await applyEmployeeCreatedInTx(tx, {
          organizationId: event.organizationId,
          employeeId: event.resourceId,
          status: event.data.status,
          occurredAt,
        });
      },
      "organization.employee.updated": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "core" ||
          event.resourceType !== "employee" ||
          !isUuid(event.resourceId)
        ) {
          return;
        }
        const occurredAt = new Date(event.occurredAt);
        if (Number.isNaN(occurredAt.getTime())) return;
        await applyEmployeeUpdatedInTx(tx, {
          organizationId: event.organizationId,
          employeeId: event.resourceId,
          status: event.data.status,
          changed: event.data.changed,
          occurredAt,
        });
      },
      "organization.account.activated": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "core" ||
          event.resourceType !== "account" ||
          !isUuid(event.data.employeeId)
        ) {
          return;
        }
        await scheduleLateAssignmentForEmployeeInTx(tx, {
          organizationId: event.organizationId,
          employeeId: event.data.employeeId,
        });
      },
      "organization.app_access.granted": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "core" || event.resourceType !== "account") {
          return;
        }
        if (isProjectEventsReceiver(event.data.productKey)) {
          await requestProjectEventsResendInTx(tx, event.organizationId, event.data.productKey);
          return;
        }
        if (event.data.productKey !== KIVOTASKS_PERMISSIONS.product) return;
        const maybeEmployeeId =
          "employeeId" in event.data && typeof (event.data as { employeeId?: unknown }).employeeId === "string"
            ? (event.data as { employeeId: string }).employeeId
            : null;
        if (!maybeEmployeeId || !isUuid(maybeEmployeeId)) return;
        await scheduleLateAssignmentForEmployeeInTx(tx, {
          organizationId: event.organizationId,
          employeeId: maybeEmployeeId,
        });
      },
      "organization.employee.anonymized": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "core" ||
          event.resourceType !== "employee" ||
          !isUuid(event.resourceId)
        ) {
          return;
        }
        await removePersonInTx(tx, {
          requestId: event.data.requestId,
          organizationId: event.organizationId,
          employeeId: event.resourceId,
          accountId: event.data.accountId,
        });
        invalidateDirectoryNamesCache(event.organizationId);
      },
      "organization.data_export.requested": async () => wakeDataExports(),
      "organization.data_deletion.requested": async () => wakeDataDeletions(),
      "hirahr.employment.starting": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "hirahr" ||
          event.resourceType !== "employment" ||
          !isUuid(event.resourceId)
        ) {
          return;
        }
        const occurredAt = new Date(event.occurredAt);
        if (Number.isNaN(occurredAt.getTime())) return;
        if (await isPersonRemoved(tx, event.organizationId, event.data.employeeId)) return;
        await applyEmploymentStartingInTx(tx, {
          organizationId: event.organizationId,
          resourceId: event.resourceId,
          employeeId: event.data.employeeId,
          startDate: event.data.startDate,
          cancelled: event.data.cancelled,
          occurredAt,
          resourceVersion: event.resourceVersion,
        });
      },
      "hirahr.employment.ending": async (event, { tx }) => {
        if (
          !event.organizationId ||
          event.source !== "hirahr" ||
          event.resourceType !== "employment" ||
          !isUuid(event.resourceId)
        ) {
          return;
        }
        const occurredAt = new Date(event.occurredAt);
        if (Number.isNaN(occurredAt.getTime())) return;
        if (await isPersonRemoved(tx, event.organizationId, event.data.employeeId)) return;
        await applyEmploymentEndingInTx(tx, {
          organizationId: event.organizationId,
          resourceId: event.resourceId,
          employeeId: event.data.employeeId,
          lastDay: event.data.lastDay,
          cancelled: event.data.cancelled,
          occurredAt,
          resourceVersion: event.resourceVersion,
        });
      },
      "hirahr.absence.approved": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "hirahr" || event.resourceType !== "absence") {
          return;
        }
        if (await isPersonRemoved(tx, event.organizationId, event.data.employeeId)) return;
        await applyAbsenceApprovedInTx(tx, {
          organizationId: event.organizationId,
          resourceId: event.resourceId,
          employeeId: event.data.employeeId,
          startDate: event.data.startDate,
          endDate: event.data.endDate,
          resourceVersion: event.resourceVersion,
        });
      },
      "hirahr.absence.cancelled": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "hirahr" || event.resourceType !== "absence") {
          return;
        }
        if (await isPersonRemoved(tx, event.organizationId, event.data.employeeId)) return;
        await applyAbsenceCancelledInTx(tx, {
          organizationId: event.organizationId,
          resourceId: event.resourceId,
          employeeId: event.data.employeeId,
          startDate: event.data.startDate,
          endDate: event.data.endDate,
          resourceVersion: event.resourceVersion,
        });
      },
    }),
  });
}

/** Zdarzenie jednostki Core z danymi potrzebnymi zespołowi (K-12). */
interface UnitEventLike {
  readonly organizationId: string | null;
  readonly source: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly data: { readonly name: string; readonly status: string };
}

async function applyUnitEvent(tx: EventFeedTx, event: UnitEventLike): Promise<void> {
  if (!event.organizationId || event.source !== "core" || event.resourceType !== "unit") {
    return;
  }
  await applyUnitChangeInTx(tx, {
    organizationId: event.organizationId,
    unitId: event.resourceId,
    name: event.data.name,
    status: event.data.status,
    resourceVersion: event.resourceVersion,
  });
  invalidateDirectoryNamesCache(event.organizationId);
}

/**
 * Tworzy poller pobierający numerowany kanał zdarzeń produktu `kivotasks` z MonoriseCore
 * (`GET /core/v1/products/kivotasks/events`) i zapisujący kursor w tabeli `event_feed_cursors`.
 */
export function createCoreEventPoller(options: CreateCoreEventPollerOptions = {}): EventFeedPoller {
  const db = options.db ?? getDb();
  const cursorId = options.cursorId ?? CORE_FEED_CURSOR_ID;
  const consumer = createCoreEventConsumer(db);
  const fetchPage =
    options.fetchPage ??
    ((after: string | null, limit: number) => {
      const core = options.core ?? getMachineCoreClient();
      return core.listProductEvents({
        path: { productKey: KIVOTASKS_PERMISSIONS.product },
        query: { ...(after ? { cursor: after } : {}), limit },
      });
    });

  return createEventFeedPoller({
    consumer,
    cursor: {
      load: async () => {
        const row = await db.eventFeedCursor.findUnique({ where: { id: cursorId } });
        return row?.sequence ?? null;
      },
      save: async (sequence) => {
        await db.eventFeedCursor.upsert({
          where: { id: cursorId },
          create: { id: cursorId, sequence },
          update: { sequence },
        });
      },
    },
    fetchPage,
    limit: DEFAULT_FEED_LIMIT,
    ...(options.intervalMs !== undefined
      ? { intervalMs: options.intervalMs }
      : config.eventFeedIntervalMs > 0
        ? { intervalMs: config.eventFeedIntervalMs }
        : {}),
    onError:
      options.onError ??
      ((error) => {
        console.error("Błąd podczas pobierania zdarzeń z MonoriseCore:", error);
      }),
  });
}

// Strażnik „jeden poller na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopCoreEventPolling?: (() => void) | null };

/**
 * Uruchamia cykliczne odpytywanie kanału zdarzeń Core raz na proces, gdy `config.eventFeedIntervalMs > 0`.
 * Zwraca funkcję zatrzymującą odpytywanie.
 */
export function startCoreEventPolling(options: CreateCoreEventPollerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopCoreEventPolling) {
    return processGlobal.__kivotasksStopCoreEventPolling;
  }

  const intervalMs = options.intervalMs ?? config.eventFeedIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const poller = createCoreEventPoller({ ...options, intervalMs });
  const stop = poller.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopCoreEventPolling === wrappedStop) {
      processGlobal.__kivotasksStopCoreEventPolling = null;
    }
  };
  processGlobal.__kivotasksStopCoreEventPolling = wrappedStop;
  return wrappedStop;
}
