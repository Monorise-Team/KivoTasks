/**
 * Testy trasy `GET /api/v1/calendar/days-off` z atrapą MonoriseCore (`createFakeCore` z `@monorise-team/testing`).
 * Działają w pamięci bez gniazd TCP i bez PostgreSQL.
 */
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as calendarDaysOffRoute from "@/app/api/v1/calendar/days-off/route";
import { invalidateCompanyCalendarCache } from "@/server/company-calendar";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { createCoreEventPoller, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";
import { invalidatePermissionCache } from "@/server/permissions";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.calendar.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

function call(path: string, init: { token?: string } = {}) {
  const headers: Record<string, string> = { host: "kivo.localhost:3500" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const request = new NextRequest(`${BASE}${path}`, { method: "GET", headers });
  return calendarDaysOffRoute.GET(request, { params: Promise.resolve({}) }).then(async (response) => ({
    status: response.status,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
    body: (await response.json()) as { data: any; meta: { requestId: string }; error: any },
  }));
}

function createFakeEventDb(): EventFeedDb {
  const processedKeys = new Set<string>();
  let cursor: string | null = null;
  return {
    async $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R> {
      const tx: EventFeedTx = {
        processedEvent: {
          async findUnique({ where }) {
            return processedKeys.has(`${where.consumer_eventId.consumer}:${where.consumer_eventId.eventId}`)
              ? { eventId: where.consumer_eventId.eventId }
              : null;
          },
          async create({ data }) {
            processedKeys.add(`${data.consumer}:${data.eventId}`);
            return data;
          },
        },
        $executeRaw: (async () => 0) as unknown as EventFeedTx["$executeRaw"],
        $queryRaw: (async () => []) as unknown as EventFeedTx["$queryRaw"],
      };
      return fn(tx);
    },
    eventFeedCursor: {
      async findUnique() {
        return cursor !== null ? { sequence: cursor } : null;
      },
      async upsert({ create, update }) {
        cursor = cursor !== null ? update.sequence : create.sequence;
        return { id: "core", sequence: cursor };
      },
    },
  };
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let anna: CreatedEmployeeWithAccount;
let guest: CreatedEmployeeWithAccount;
let noProductAccess: CreatedEmployeeWithAccount;
let noPermissions: CreatedEmployeeWithAccount;

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "kivotasks",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_PERMISSIONS_READ_SCOPE,
          CORE_DIRECTORY_READ_SCOPE,
          CORE_EVENTS_READ_SCOPE,
          CORE_NOTIFICATIONS_SEND_SCOPE,
          CORE_EVENTS_PUBLISH_SCOPE,
        ],
      },
    ],
  });
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.KIVOTASKS_CORE_JWKS;
});

beforeEach(() => {
  fakeCore.reset();
  setCoreRetryForTests(false);
  invalidateCompanyCalendarCache();
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");

  const memberRole = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  });
  const guestRole = acme.addRole({
    name: "Gość",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
  });

  anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["kivotasks"] });
  acme.assignRole({ accountId: anna.accountId, roleId: memberRole.id, scope: { type: "ORGANIZATION" } });

  guest = acme.addEmployee({ firstName: "Jan", lastName: "Gość", products: ["kivotasks"] });
  acme.assignRole({ accountId: guest.accountId, roleId: guestRole.id, scope: { type: "ORGANIZATION" } });

  noProductAccess = acme.addEmployee({ firstName: "Bez", lastName: "Produktu", products: [] });
  noPermissions = acme.addEmployee({ firstName: "Bez", lastName: "Roli", products: ["kivotasks"] });
});

afterEach(() => {
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(() => {
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

describe("GET /api/v1/calendar/days-off", () => {
  it("zwraca 200 z posortowanymi świętami ustawowymi i dniami wolnymi firmy bez id z Core", async () => {
    acme.addDayOff({ date: "2026-08-14", name: "Dzień wolny za 15 sierpnia" });
    const annaToken = await acme.signUserToken(anna.accountId, { audience: API });
    const guestToken = await acme.signUserToken(guest.accountId, { audience: API });

    const res = await call("/calendar/days-off?year=2026", { token: annaToken });
    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    expect(res.body.data.year).toBe(2026);

    const days = res.body.data.days as Array<{ date: string; kind: string; name: string }>;
    expect(days.length).toBeGreaterThanOrEqual(14);
    expect(days).toContainEqual({
      date: "2026-08-14",
      kind: "COMPANY_DAY_OFF",
      name: "Dzień wolny za 15 sierpnia",
    });
    expect(days).toContainEqual(
      expect.objectContaining({
        date: "2026-11-11",
        kind: "STATUTORY",
      }),
    );
    expect(days.map((day) => day.date)).toEqual([...days.map((day) => day.date)].sort());
    expect(days.every((day) => Object.keys(day).sort().join(",") === "date,kind,name")).toBe(true);

    // Gość z dostępem do KivoTasks też może odczytać kalendarz; wynik pochodzi z pamięci podręcznej
    const guestRes = await call("/calendar/days-off?year=2026", { token: guestToken });
    expect(guestRes.status).toBe(200);
    expect(guestRes.body.data).toEqual(res.body.data);
    expect(fakeCore.calls.directoryCalendar).toBe(1);
  });

  it("izoluje dni wolne firmy między organizacjami", async () => {
    acme.addDayOff({ date: "2026-08-14", name: "Dzień wolny za 15 sierpnia" });

    const beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("kivotasks");
    const betaRole = beta.addRole({
      name: "Członek KivoTasks",
      product: "kivotasks",
      permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
    });
    const piotr = beta.addEmployee({ firstName: "Piotr", lastName: "Zieliński", products: ["kivotasks"] });
    beta.assignRole({ accountId: piotr.accountId, roleId: betaRole.id, scope: { type: "ORGANIZATION" } });

    const acmeRes = await call("/calendar/days-off?year=2026", {
      token: await acme.signUserToken(anna.accountId, { audience: API }),
    });
    const betaRes = await call("/calendar/days-off?year=2026", {
      token: await beta.signUserToken(piotr.accountId, { audience: API }),
    });

    expect(acmeRes.status).toBe(200);
    expect(betaRes.status).toBe(200);
    expect(acmeRes.body.data.days).toContainEqual({
      date: "2026-08-14",
      kind: "COMPANY_DAY_OFF",
      name: "Dzień wolny za 15 sierpnia",
    });
    expect(betaRes.body.data.days).not.toContainEqual(expect.objectContaining({ date: "2026-08-14" }));
  });

  it("zwraca 422 dla brakującego albo błędnego parametru year", async () => {
    const token = await acme.signUserToken(anna.accountId, { audience: API });

    for (const path of [
      "/calendar/days-off",
      "/calendar/days-off?year=",
      "/calendar/days-off?year=1999",
      "/calendar/days-off?year=2101",
      "/calendar/days-off?year=abc",
      "/calendar/days-off?year=2026.5",
      "/calendar/days-off?year=0x7ea",
    ]) {
      const res = await call(path, { token });
      expect(res.status, path).toBe(422);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("zwraca 503, gdy Core nie odpowiada, i nie buforuje błędu", async () => {
    const token = await acme.signUserToken(anna.accountId, { audience: API });
    fakeCore.failNext("directoryCalendar", { status: 503 });

    const failed = await call("/calendar/days-off?year=2026", { token });
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe("INTERNAL_ERROR");

    // Kolejne żądanie po powrocie Core odpowiada 200
    const recovered = await call("/calendar/days-off?year=2026", { token });
    expect(recovered.status).toBe(200);
    expect(recovered.body.data.year).toBe(2026);
  });

  it("egzekwuje 401 bez tokenu oraz 403 bez dostępu do produktu lub uprawnień", async () => {
    const unauth = await call("/calendar/days-off?year=2026");
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe("UNAUTHENTICATED");

    const noProductToken = await acme.signUserToken(noProductAccess.accountId, { audience: API });
    const noProductRes = await call("/calendar/days-off?year=2026", { token: noProductToken });
    expect(noProductRes.status).toBe(403);
    expect(noProductRes.body.error.code).toBe("PRODUCT_ACCESS_REQUIRED");

    const noPermToken = await acme.signUserToken(noPermissions.accountId, { audience: API });
    const noPermRes = await call("/calendar/days-off?year=2026", { token: noPermToken });
    expect(noPermRes.status).toBe(403);
    expect(noPermRes.body.error.code).toBe("PERMISSION_DENIED");
  });

  it("po zdarzeniu organization.calendar.updated odświeża listę dni wolnych z Core", async () => {
    const token = await acme.signUserToken(anna.accountId, { audience: API });

    const before = await call("/calendar/days-off?year=2026", { token });
    expect(before.status).toBe(200);
    expect(before.body.data.days).not.toContainEqual(expect.objectContaining({ date: "2026-08-14" }));
    expect(fakeCore.calls.directoryCalendar).toBe(1);

    // Firma dodaje dzień wolny w Portalu, a Core emituje zdarzenie organization.calendar.updated
    acme.addDayOff({ date: "2026-08-14", name: "Dzień wolny za 15 sierpnia" });
    acme.emitCalendarUpdated(2026);

    const poller = createCoreEventPoller({ db: createFakeEventDb() });
    const summary = await poller.runOnce();
    expect(summary.processed).toBe(1);

    const after = await call("/calendar/days-off?year=2026", { token });
    expect(after.status).toBe(200);
    expect(fakeCore.calls.directoryCalendar).toBe(2);
    expect(after.body.data.days).toContainEqual({
      date: "2026-08-14",
      kind: "COMPANY_DAY_OFF",
      name: "Dzień wolny za 15 sierpnia",
    });
  });
});
