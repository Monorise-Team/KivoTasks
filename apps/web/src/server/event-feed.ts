import "server-only";
import {
  coreEvents,
  createEventConsumer,
  createEventFeedPoller,
  defineEventCatalog,
  hirahrEvents,
  type EventConsumer,
  type EventFeedPoller,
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
import { getDb } from "./db";
import { invalidatePermissionCache } from "./permissions";
import { isUuid } from "./issue-helpers";
import { applyUnitChangeInTx } from "./teams-sync";
import { anonymizeEmployeeTimeNotesInTx } from "./time-store-prisma";

const CORE_EVENT_CONSUMER_NAME = "kivotasks";
const CORE_FEED_CURSOR_ID = "core";
const DEFAULT_FEED_LIMIT = 100;

/** Połączony katalog zdarzeń obsługiwanych przez KivoTasks (Core oraz nieobecności HiraHR, ADR-0105). */
export const kivoTasksEventCatalog = defineEventCatalog([...coreEvents.definitions, ...hirahrEvents.definitions]);

/** Minimalny podzbiór klienta transakcji potrzebny odbiorcy zdarzeń (ułatwia wstrzyknięcie atrapy w testach). */
export interface EventFeedTx {
  processedEvent: {
    findUnique(args: { where: { consumer_eventId: { consumer: string; eventId: string } } }): Promise<unknown | null>;
    create(args: { data: { consumer: string; eventId: string; processedAt: Date } }): Promise<unknown>;
  };
  $executeRaw: Tx["$executeRaw"];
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
 * (integracja K-05, ADR-0105) aktualizuje tabelę `employee_absences` według `resourceVersion`, a po
 * `organization.employee.anonymized` czyści notatki wpisów czasu pracy tej osoby (K-09, ADR-0115).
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
    handlers: {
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
      // Członkowie są sprawdzani w Core na żywo przy przypisywaniu; czyścimy tylko pamięć nazw katalogu
      "organization.unit.member.added": async (event) => {
        if (event.organizationId) invalidateDirectoryNamesCache(event.organizationId);
      },
      "organization.unit.member.removed": async (event) => {
        if (event.organizationId) invalidateDirectoryNamesCache(event.organizationId);
      },
      // Anonimizacja pracownika w Core: notatki jego wpisów czasu pracy znikają, minuty zostają (K-09, ADR-0115)
      "organization.employee.anonymized": async (event, { tx }) => {
        if (!event.organizationId || event.resourceType !== "employee" || !isUuid(event.resourceId)) return;
        await anonymizeEmployeeTimeNotesInTx(tx, event.organizationId, event.resourceId);
      },
      "hirahr.absence.approved": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "hirahr" || event.resourceType !== "absence") {
          return;
        }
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
        await applyAbsenceCancelledInTx(tx, {
          organizationId: event.organizationId,
          resourceId: event.resourceId,
          employeeId: event.data.employeeId,
          startDate: event.data.startDate,
          endDate: event.data.endDate,
          resourceVersion: event.resourceVersion,
        });
      },
    },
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
