/**
 * K-26 (ADR-0120): testy jednostkowe eksportu danych firmy bez połączenia z bazą danych.
 */
import { organizationDataExportRequested, uuidv7 } from "@monorise-team/events";
import { Prisma } from "@kivotasks/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAttachmentArchivePath,
  EXPORTED_MODELS,
  formatDateOnly,
  formatJson,
  NOT_EXPORTED_MODELS,
  wakeDataExports,
} from "@/server/data-exports";
import { createCoreEventConsumer, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";

describe("eksport danych firmy (jednostkowe)", () => {
  afterEach(() => {
    delete (globalThis as typeof globalThis & { __kivotasksDataExports?: unknown }).__kivotasksDataExports;
  });

  it("zna każdą tabelę w bazie i nie powtarza modeli między listami", () => {
    const exported = [...EXPORTED_MODELS];
    const skipped = Object.keys(NOT_EXPORTED_MODELS);
    const overlap = exported.filter((model) => model in NOT_EXPORTED_MODELS);
    expect(overlap).toEqual([]);
    expect([...exported, ...skipped].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
    for (const [model, reason] of Object.entries(NOT_EXPORTED_MODELS)) {
      expect(reason.trim().length, `Brak powodu pominięcia dla ${model}`).toBeGreaterThan(0);
    }
  });

  it("oczyszcza nazwy załączników i rozróżnia duplikaty w jednym zadaniu", () => {
    const used = new Set<string>();
    const first = buildAttachmentArchivePath(
      "MAG-12",
      "raport:2026?.pdf",
      "11111111-aaaa-bbbb-cccc-ddddeeeeffff",
      used,
    );
    const second = buildAttachmentArchivePath(
      "MAG-12",
      "raport:2026?.pdf",
      "22222222-aaaa-bbbb-cccc-ddddeeeeffff",
      used,
    );
    const third = buildAttachmentArchivePath(
      "MAG-12",
      "raport:2026?.pdf",
      "22222222-ffff-eeee-dddd-ccccbbbbaaaa",
      used,
    );
    expect(first).toBe("zalaczniki/MAG-12/raport_2026_.pdf");
    expect(second).toBe("zalaczniki/MAG-12/raport_2026_-22222222.pdf");
    expect(third).toBe("zalaczniki/MAG-12/raport_2026_-22222222-2.pdf");
    expect(buildAttachmentArchivePath("MAG/1", "../..//", "33333333-0000-0000-0000-000000000000", used)).toBe(
      "zalaczniki/MAG_1/plik",
    );
  });

  it("formatuje daty kalendarzowe i JSON", () => {
    expect(formatDateOnly(new Date("2026-12-23T00:00:00.000Z"))).toBe("2026-12-23");
    expect(formatDateOnly(null)).toBeNull();
    expect(formatJson({ from: "A", to: "B" })).toBe('{"from":"A","to":"B"}');
    expect(formatJson(null)).toBeNull();
  });

  it("budzi pętlę eksportu po zdarzeniu organization.data_export.requested", async () => {
    const wake = vi.fn();
    (globalThis as typeof globalThis & { __kivotasksDataExports?: { wake: () => void } }).__kivotasksDataExports = {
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
    const event = organizationDataExportRequested.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "data_export",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { exportId: uuidv7() },
    });

    await consumer.handle(event);
    expect(wake).toHaveBeenCalledTimes(1);
    // Strażnik `skipRemovedCompanies` bierze tylko blokadę współdzieloną `isCompanyRemoved`, bez zapisów.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    wakeDataExports();
    expect(wake).toHaveBeenCalledTimes(2);
  });
});
