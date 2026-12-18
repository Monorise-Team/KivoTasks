/**
 * Testy jednostkowe pamięci podręcznej strefy czasowej firmy (`organization-time-zone.ts`).
 * Działają w pamięci z atrapą klienta Core SDK (bez gniazd TCP i bez PostgreSQL).
 */
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import {
  createOrganizationTimeZoneCache,
  DEFAULT_ORGANIZATION_TIME_ZONE,
  DEFAULT_ORGANIZATION_TIME_ZONE_CACHE_TTL_MS,
  normalizeIanaTimeZone,
  todayInTimeZone,
  type OrganizationTimeZoneCoreClient,
} from "@/server/organization-time-zone";

type OrgResponse = Awaited<ReturnType<OrganizationTimeZoneCoreClient["getProductDirectoryOrganization"]>>;

const ORG_ACME = "019a0000-0000-7000-8000-000000000001";
const ORG_BETA = "019a0000-0000-7000-8000-000000000002";

function makeOrg(id: string, timeZone: string): OrgResponse {
  return {
    id,
    name: "Acme",
    status: "ACTIVE",
    timeZone,
    defaultWorkSchedule: { 1: 8, 2: 8, 3: 8, 4: 8, 5: 8 },
  };
}

describe("strefa czasowa firmy i helper todayInTimeZone", () => {
  it("wyznacza datę kalendarzową YYYY-MM-DD w strefie czasowej IANA oraz spada na Europe/Warsaw dla błędnej strefy", () => {
    // 2026-12-20T23:30:00Z to już 2026-12-21 00:30 w Warszawie (UTC+1), ale wciąż 2026-12-20 18:30 w Nowym Jorku (UTC-5)
    const instant = new Date("2026-12-20T23:30:00.000Z");
    expect(todayInTimeZone(instant, "Europe/Warsaw")).toBe("2026-12-21");
    expect(todayInTimeZone(instant, "UTC")).toBe("2026-12-20");
    expect(todayInTimeZone(instant, "America/New_York")).toBe("2026-12-20");

    // Niepoprawna strefa spada na Europe/Warsaw
    expect(normalizeIanaTimeZone("Mars/Olympus")).toBe(DEFAULT_ORGANIZATION_TIME_ZONE);
    expect(normalizeIanaTimeZone("   ")).toBe(DEFAULT_ORGANIZATION_TIME_ZONE);
    expect(normalizeIanaTimeZone(null)).toBe(DEFAULT_ORGANIZATION_TIME_ZONE);
    expect(todayInTimeZone(instant, "Not/A_Zone")).toBe("2026-12-21");
  });

  it("buforuje strefę przez TTL 1 h i odświeża ją po wygaśnięciu lub unieważnieniu", async () => {
    let now = 1_000_000;
    const getProductDirectoryOrganization = vi.fn<OrganizationTimeZoneCoreClient["getProductDirectoryOrganization"]>(
      async ({ query }) => makeOrg(query.organizationId, "America/New_York"),
    );

    const cache = createOrganizationTimeZoneCache({
      core: { getProductDirectoryOrganization },
      nowMs: () => now,
    });

    const first = await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" });
    expect(first).toBe("America/New_York");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(1);
    expect(getProductDirectoryOrganization).toHaveBeenCalledWith({
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId: ORG_ACME },
      signal: expect.any(AbortSignal),
    });

    // Wewnątrz okna TTL (1 h - 1 ms) odpowiedź z pamięci podręcznej
    now += DEFAULT_ORGANIZATION_TIME_ZONE_CACHE_TTL_MS - 1;
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("America/New_York");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(1);

    // Po wygaśnięciu TTL pobiera ponownie z Core
    now += 1;
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("America/New_York");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(2);

    // Unieważnienie dla innej firmy nie rusza Acme
    cache.invalidate(ORG_BETA);
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("America/New_York");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(2);

    // Unieważnienie dla Acme wymusza ponowny odczyt
    cache.invalidate(ORG_ACME);
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("America/New_York");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(3);
  });

  it("zamienia błędną strefę z Core na Europe/Warsaw i zapamiętuje wynik", async () => {
    const getProductDirectoryOrganization = vi.fn<OrganizationTimeZoneCoreClient["getProductDirectoryOrganization"]>(
      async ({ query }) => makeOrg(query.organizationId, "Invalid/Zone"),
    );

    const cache = createOrganizationTimeZoneCache({
      core: { getProductDirectoryOrganization },
      nowMs: () => 5_000,
    });

    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("Europe/Warsaw");
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "lenient" })).toBe("Europe/Warsaw");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(1);
  });

  it("nie buforuje błędów Core: tryb strict rzuca 503, a tryb lenient zwraca pamięć podręczną lub Europe/Warsaw", async () => {
    let now = 10_000;
    const getProductDirectoryOrganization = vi
      .fn<OrganizationTimeZoneCoreClient["getProductDirectoryOrganization"]>()
      .mockRejectedValueOnce(new Error("Core 503"))
      .mockRejectedValueOnce(new Error("Core 503"))
      .mockResolvedValueOnce(makeOrg(ORG_ACME, "Asia/Tokyo"))
      .mockRejectedValueOnce(new Error("Core 503 ponownie"))
      .mockRejectedValueOnce(new Error("Core 503 dla strict"));

    const cache = createOrganizationTimeZoneCache({
      core: { getProductDirectoryOrganization },
      nowMs: () => now,
    });

    // 1. Brak pamięci podręcznej + awaria Core w trybie strict -> ApiFailure(503)
    const strictErr = await cache
      .getTimeZone({ organizationId: ORG_ACME, mode: "strict" })
      .catch((error: unknown) => error);
    expect(strictErr).toBeInstanceOf(ApiFailure);
    expect((strictErr as ApiFailure).status).toBe(503);

    // 2. Brak pamięci podręcznej + awaria Core w trybie lenient -> domyślna Europe/Warsaw (błąd nie został zbuforowany)
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "lenient" })).toBe("Europe/Warsaw");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(2);

    // 3. Po powrocie Core pobiera Asia/Tokyo i buforuje
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("Asia/Tokyo");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(3);

    // 4. Po wygaśnięciu TTL i ponownej awarii Core: lenient wraca do zapamiętanej strefy Asia/Tokyo
    now += DEFAULT_ORGANIZATION_TIME_ZONE_CACHE_TTL_MS + 1;
    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "lenient" })).toBe("Asia/Tokyo");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(4);

    // 5. Tryb strict przy tej samej wygasłej pamięci i awarii Core nadal rzuca 503
    await expect(cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).rejects.toMatchObject({
      status: 503,
      code: "INTERNAL_ERROR",
    });
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(5);
  });

  it("nie zapisuje opóźnionej odpowiedzi w locie, jeśli w trakcie przyszło unieważnienie", async () => {
    let resolveStale!: (value: OrgResponse) => void;
    const stalePromise = new Promise<OrgResponse>((resolve) => {
      resolveStale = resolve;
    });

    const getProductDirectoryOrganization = vi
      .fn<OrganizationTimeZoneCoreClient["getProductDirectoryOrganization"]>()
      .mockReturnValueOnce(stalePromise)
      .mockResolvedValueOnce(makeOrg(ORG_ACME, "Europe/London"));

    const cache = createOrganizationTimeZoneCache({
      core: { getProductDirectoryOrganization },
      nowMs: () => 2_000,
    });

    const inFlight = cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" });
    cache.invalidate(ORG_ACME);

    resolveStale(makeOrg(ORG_ACME, "Europe/Warsaw"));
    expect(await inFlight).toBe("Europe/Warsaw");

    expect(await cache.getTimeZone({ organizationId: ORG_ACME, mode: "strict" })).toBe("Europe/London");
    expect(getProductDirectoryOrganization).toHaveBeenCalledTimes(2);
  });
});
