/**
 * Testy jednostkowe pamięci podręcznej kalendarza dni wolnych firmy (`company-calendar.ts`).
 * Działają w pamięci z atrapą klienta Core SDK (bez gniazd TCP i bez PostgreSQL).
 */
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  createCompanyCalendarCache,
  DEFAULT_COMPANY_CALENDAR_CACHE_TTL_MS,
  type CompanyCalendarCoreClient,
} from "@/server/company-calendar";

type CalendarResponse = Awaited<ReturnType<CompanyCalendarCoreClient["getProductDirectoryCalendar"]>>;

const ORG_ACME = "019a0000-0000-7000-8000-000000000001";
const ORG_BETA = "019a0000-0000-7000-8000-000000000002";

describe("pamięć podręczna kalendarza dni wolnych firmy (createCompanyCalendarCache)", () => {
  it("buforuje posortowane dni wolne w oknie TTL i ponownie odpytuje Core po jego wygaśnięciu", async () => {
    let now = 1_000_000;
    const getProductDirectoryCalendar = vi.fn<CompanyCalendarCoreClient["getProductDirectoryCalendar"]>(
      async ({ query }) => ({
        year: query.year,
        days: [
          {
            date: `${query.year}-11-11`,
            kind: "STATUTORY",
            name: "Narodowe Święto Niepodległości",
          },
          {
            id: "019a0000-0000-7000-8000-000000000099",
            date: `${query.year}-08-14`,
            kind: "COMPANY_DAY_OFF",
            name: "Dzień wolny za 15 sierpnia",
          },
        ],
      }),
    );

    const cache = createCompanyCalendarCache({
      core: { getProductDirectoryCalendar },
      nowMs: () => now,
    });

    const first = await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(first).toEqual([
      { date: "2026-08-14", kind: "COMPANY_DAY_OFF", name: "Dzień wolny za 15 sierpnia" },
      { date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" },
    ]);
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(1);
    expect(getProductDirectoryCalendar).toHaveBeenCalledWith({
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId: ORG_ACME, year: 2026 },
      signal: expect.any(AbortSignal),
    });

    // Wewnątrz okna TTL (1 h - 1 ms) odpowiedź pochodzi z pamięci podręcznej
    now += DEFAULT_COMPANY_CALENDAR_CACHE_TTL_MS - 1;
    const second = await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(second).toEqual(first);
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(1);

    // Po wygaśnięciu TTL pobiera świeży kalendarz z Core
    now += 1;
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(2);
  });

  it("unieważnia wpisy wybiórczo według firmy, roku, pary firma+rok albo całej pamięci", async () => {
    const getProductDirectoryCalendar = vi.fn<CompanyCalendarCoreClient["getProductDirectoryCalendar"]>(
      async ({ query }) => ({
        year: query.year,
        days: [{ date: `${query.year}-01-01`, kind: "STATUTORY", name: "Nowy Rok" }],
      }),
    );

    const cache = createCompanyCalendarCache({
      core: { getProductDirectoryCalendar },
      nowMs: () => 5_000_000,
    });

    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2027 });
    await cache.getCalendarDays({ organizationId: ORG_BETA, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(3);

    // 1. Unieważnienie pary (Acme, 2026) nie rusza (Acme, 2027) ani (Beta, 2026)
    cache.invalidate({ organizationId: ORG_ACME, year: 2026 });
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2027 });
    await cache.getCalendarDays({ organizationId: ORG_BETA, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(3);
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(4);

    // 2. Unieważnienie całej firmy Acme nie rusza Bety
    cache.invalidate({ organizationId: ORG_ACME });
    await cache.getCalendarDays({ organizationId: ORG_BETA, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(4);
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2027 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(6);

    // 3. Unieważnienie po samym roku czyści 2026 u obu firm, ale zostawia 2027
    cache.invalidate({ year: 2026 });
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2027 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(6);
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    await cache.getCalendarDays({ organizationId: ORG_BETA, year: 2026 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(8);

    // 4. Unieważnienie bez filtra czyści wszystko
    cache.invalidate();
    await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2027 });
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(9);
  });

  it("nie buforuje błędów z Core i ponawia pobranie przy kolejnym odczycie", async () => {
    const getProductDirectoryCalendar = vi
      .fn<CompanyCalendarCoreClient["getProductDirectoryCalendar"]>()
      .mockRejectedValueOnce(new Error("Core 503"))
      .mockResolvedValueOnce({
        year: 2026,
        days: [{ date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" }],
      });

    const cache = createCompanyCalendarCache({
      core: { getProductDirectoryCalendar },
      nowMs: () => 1_000,
    });

    await expect(cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 })).rejects.toThrow("Core 503");

    const recovered = await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(recovered).toEqual([{ date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" }]);
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(2);
  });

  it("nie zapisuje opóźnionej odpowiedzi w locie, jeśli w trakcie przyszło unieważnienie", async () => {
    let resolveStale!: (value: CalendarResponse) => void;
    const stalePromise = new Promise<CalendarResponse>((resolve) => {
      resolveStale = resolve;
    });

    const getProductDirectoryCalendar = vi
      .fn<CompanyCalendarCoreClient["getProductDirectoryCalendar"]>()
      .mockReturnValueOnce(stalePromise)
      .mockResolvedValueOnce({
        year: 2026,
        days: [
          { date: "2026-08-14", kind: "COMPANY_DAY_OFF", name: "Dzień wolny za 15 sierpnia" },
          { date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" },
        ],
      });

    const cache = createCompanyCalendarCache({
      core: { getProductDirectoryCalendar },
      nowMs: () => 2_000,
    });

    const inFlight = cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });

    // W trakcie trwania żądania przychodzi zdarzenie unieważniające kalendarz
    cache.invalidate({ organizationId: ORG_ACME, year: 2026 });

    resolveStale({
      year: 2026,
      days: [{ date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" }],
    });
    const staleResult = await inFlight;
    expect(staleResult).toHaveLength(1);

    // Stara odpowiedź nie trafiła do pamięci podręcznej -> kolejne wywołanie pyta Core o świeże dane
    const freshResult = await cache.getCalendarDays({ organizationId: ORG_ACME, year: 2026 });
    expect(freshResult).toEqual([
      { date: "2026-08-14", kind: "COMPANY_DAY_OFF", name: "Dzień wolny za 15 sierpnia" },
      { date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" },
    ]);
    expect(getProductDirectoryCalendar).toHaveBeenCalledTimes(2);
  });
});
