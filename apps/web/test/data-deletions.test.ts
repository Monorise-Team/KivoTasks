/**
 * K-26 (ADR-0120): testy jednostkowe usuwania danych firmy bez połączenia z bazą danych.
 */
import { hirahrAbsenceApproved, organizationDataDeletionRequested, uuidv7 } from "@monorise-team/events";
import { Prisma } from "@kivotasks/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, DEFAULT_DATA_DELETIONS_INTERVAL_MS } from "@/server/config";
import { DELETED_MODELS, KEPT_MODELS, wakeDataDeletions } from "@/server/data-deletions";
import { createCoreEventConsumer, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";

describe("usuwanie danych firmy (jednostkowe)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    delete (globalThis as typeof globalThis & { __kivotasksDataDeletions?: unknown }).__kivotasksDataDeletions;
  });

  it("zna każdą tabelę w bazie i nie powtarza modeli między listami", () => {
    const deleted = [...DELETED_MODELS];
    const kept = Object.keys(KEPT_MODELS);
    const overlap = deleted.filter((model) => model in KEPT_MODELS);
    expect(overlap).toEqual([]);
    expect([...deleted, ...kept].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
    for (const [model, reason] of Object.entries(KEPT_MODELS)) {
      expect(reason.trim().length, `Brak powodu zachowania dla ${model}`).toBeGreaterThan(0);
    }
  });

  it("budzi pętlę usuwania po zdarzeniu organization.data_deletion.requested", async () => {
    const wake = vi.fn();
    (globalThis as typeof globalThis & { __kivotasksDataDeletions?: { wake: () => void } }).__kivotasksDataDeletions = {
      wake,
    };
    const processed = new Set<string>();
    const tx: EventFeedTx = {
      processedEvent: {
        findUnique: async ({ where }) => (processed.has(where.consumer_eventId.eventId) ? {} : null),
        create: async ({ data }) => {
          processed.add(data.eventId);
          return data;
        },
      },
      $executeRaw: vi.fn(async () => 0) as unknown as EventFeedTx["$executeRaw"],
      $queryRaw: vi.fn(async () => []) as unknown as EventFeedTx["$queryRaw"],
    };
    const db: EventFeedDb = {
      $transaction: async (fn) => fn(tx),
      eventFeedCursor: {
        findUnique: async () => null,
        upsert: async () => ({}),
      },
    };
    const consumer = createCoreEventConsumer(db);
    const event = organizationDataDeletionRequested.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "data_request",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { requestId: uuidv7() },
    });

    await consumer.handle(event);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    wakeDataDeletions();
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("pomija spóźnione zdarzenia dla firmy oznaczonej w company_removals", async () => {
    const processed = new Set<string>();
    const queryRaw = vi.fn(async () => [{ "?column?": 1 }]);
    const tx: EventFeedTx = {
      processedEvent: {
        findUnique: async ({ where }) => (processed.has(where.consumer_eventId.eventId) ? {} : null),
        create: async ({ data }) => {
          processed.add(data.eventId);
          return data;
        },
      },
      $executeRaw: vi.fn(async () => 0) as unknown as EventFeedTx["$executeRaw"],
      $queryRaw: queryRaw as unknown as EventFeedTx["$queryRaw"],
    };
    const db: EventFeedDb = {
      $transaction: async (fn) => fn(tx),
      eventFeedCursor: {
        findUnique: async () => null,
        upsert: async () => ({}),
      },
    };
    const consumer = createCoreEventConsumer(db);
    const event = hirahrAbsenceApproved.create({
      source: "hirahr",
      organizationId: uuidv7(),
      resourceType: "absence",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { employeeId: uuidv7(), startDate: "2026-12-28", endDate: "2026-12-29" },
    });

    expect(await consumer.handle(event)).toBe("processed");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("parsuje KIVOTASKS_DATA_DELETIONS_INTERVAL_MS z domyślnymi 5 minutami", () => {
    delete process.env.KIVOTASKS_DATA_DELETIONS_INTERVAL_MS;
    expect(config.dataDeletionsIntervalMs).toBe(DEFAULT_DATA_DELETIONS_INTERVAL_MS);
    expect(DEFAULT_DATA_DELETIONS_INTERVAL_MS).toBe(300_000);

    process.env.KIVOTASKS_DATA_DELETIONS_INTERVAL_MS = "0";
    expect(config.dataDeletionsIntervalMs).toBe(0);

    process.env.KIVOTASKS_DATA_DELETIONS_INTERVAL_MS = "15000";
    expect(config.dataDeletionsIntervalMs).toBe(15_000);

    process.env.KIVOTASKS_DATA_DELETIONS_INTERVAL_MS = "niepoprawne";
    expect(config.dataDeletionsIntervalMs).toBe(0);
  });
});
