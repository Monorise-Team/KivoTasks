/**
 * Testy integracyjne K-05 (ADR-0105): odbiór zdarzeń `hirahr.absence.approved` i `hirahr.absence.cancelled`
 * z kanału zdarzeń Core (`createFakeCore` + `appendEvent` z `@monorise-team/testing`), zapis w prawdziwej
 * bazie PostgreSQL (`employee_absences` z RLS) oraz zwracanie bieżących i nadchodzących nieobecności
 * w `GET /api/v1/teams/{teamId}/members`.
 *
 * Wymaga uruchomionej bazy testowej PostgreSQL (`pnpm db:up && pnpm db:migrate`).
 */
import { hirahrAbsenceApproved, hirahrAbsenceCancelled, uuidv7 } from "@monorise-team/events";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { withUser, type Actor } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as membersRoute from "@/app/api/v1/teams/[teamId]/members/route";
import { addCalendarDays, todayUtcDateOnly } from "@/server/absences-helpers";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventPoller } from "@/server/event-feed";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import { invalidatePermissionCache } from "@/server/permissions";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.absences.test";
// Własny wiersz kursora: pliki testów działają równolegle na jednej bazie, każdy z własną atrapą Core
const FEED_CURSOR_ID = "test-absences-api";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy kopertę JSON swobodnie
type TestEnvelope = { data: any; meta: any; error: any };

async function getTeamMembers(teamId: string, token: string): Promise<{ status: number; body: TestEnvelope }> {
  const request = new NextRequest(`${BASE}/teams/${teamId}/members`, {
    method: "GET",
    headers: {
      host: "kivo.localhost:3500",
      authorization: `Bearer ${token}`,
    },
  });
  const response = await membersRoute.GET(request, { params: Promise.resolve({ teamId }) });
  return {
    status: response.status,
    body: (await response.json()) as TestEnvelope,
  };
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let acmeTeamId: string;
let anna: CreatedEmployeeWithAccount;
let jan: CreatedEmployeeWithAccount;
let createdActors: Actor[] = [];
let publishedEventIds: string[] = [];

async function cleanupTestData(): Promise<void> {
  const db = getDb();
  for (const actor of createdActors) {
    await withUser(db, actor, async (tx) => {
      await tx.employeeAbsence.deleteMany({});
      await tx.workflowState.deleteMany({});
      await tx.team.deleteMany({});
    });
  }
  if (publishedEventIds.length > 0) {
    await db.processedEvent.deleteMany({
      where: { consumer: "kivotasks", eventId: { in: publishedEventIds } },
    });
  }
  await db.eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });
  createdActors = [];
  publishedEventIds = [];
}

function appendTrackedEvent(
  envelope: ReturnType<typeof hirahrAbsenceApproved.create> | ReturnType<typeof hirahrAbsenceCancelled.create>,
) {
  publishedEventIds.push(envelope.id);
  return fakeCore.appendEvent(envelope);
}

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

beforeEach(async () => {
  fakeCore.reset();
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  await getDb().eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  const magazyn = acme.addUnit({ name: "Magazyn", type: "TEAM" });
  acmeTeamId = magazyn.id;

  const memberRole = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  });

  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [acmeTeamId],
  });
  jan = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["kivotasks"],
    unitIds: [acmeTeamId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRole.id, scope: { type: "ORGANIZATION" } });
  acme.assignRole({ accountId: jan.accountId, roleId: memberRole.id, scope: { type: "ORGANIZATION" } });

  const acmeActor: Actor = { organizationId: acme.id, accountId: jan.accountId };
  createdActors.push(acmeActor);
  await prismaIssuesStore.createTeamWithDefaultStates(acmeActor, {
    id: acmeTeamId,
    key: "MAG",
    name: "Magazyn",
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
});

afterEach(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await cleanupTestData();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("integracja K-05: synchronizacja nieobecności z HiraHR i dane API członków zespołu", () => {
  it("po hirahr.absence.approved zapisuje nieobecność w bazie i zwraca bieżącą oraz nadchodzącą (<=14 dni) w /teams/{teamId}/members", async () => {
    const today = todayUtcDateOnly();
    const currentStart = addCalendarDays(today, -1);
    const currentEnd = addCalendarDays(today, 3);
    const upcomingStart = addCalendarDays(today, 10);
    const upcomingEnd = addCalendarDays(today, 12);
    const farFutureStart = addCalendarDays(today, 15);
    const farFutureEnd = addCalendarDays(today, 18);
    const pastStart = addCalendarDays(today, -5);
    const pastEnd = addCalendarDays(today, -1);

    const piotr = acme.addEmployee({
      firstName: "Piotr",
      lastName: "Zieliński",
      products: ["kivotasks"],
      unitIds: [acmeTeamId],
    });
    const marek = acme.addEmployee({
      firstName: "Marek",
      lastName: "Wójcik",
      products: ["kivotasks"],
      unitIds: [acmeTeamId],
    });

    // Anna: bieżąca nieobecność; Jan: nadchodząca za 10 dni; Piotr: za 15 dni (poza oknem); Marek: przeszła
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: uuidv7(),
        resourceVersion: 1,
        data: { employeeId: anna.employeeId, startDate: currentStart, endDate: currentEnd },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: uuidv7(),
        resourceVersion: 1,
        data: { employeeId: jan.employeeId, startDate: upcomingStart, endDate: upcomingEnd },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: uuidv7(),
        resourceVersion: 1,
        data: { employeeId: piotr.employeeId, startDate: farFutureStart, endDate: farFutureEnd },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: uuidv7(),
        resourceVersion: 1,
        data: { employeeId: marek.employeeId, startDate: pastStart, endDate: pastEnd },
      }),
    );

    const poller = createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID });
    const summary = await poller.runOnce();
    expect(summary).toMatchObject({ processed: 4, duplicate: 0, ignored: 0, caughtUp: true });

    const janToken = await acme.signUserToken(jan.accountId, { audience: API });
    const res = await getTeamMembers(acmeTeamId, janToken);
    expect(res.status).toBe(200);

    const byEmployeeId = new Map<string, { absence: { startDate: string; endDate: string } | null }>(
      res.body.data.members.map((m: { employeeId: string; absence: { startDate: string; endDate: string } | null }) => [
        m.employeeId,
        m,
      ]),
    );
    expect(byEmployeeId.get(anna.employeeId)?.absence).toEqual({ startDate: currentStart, endDate: currentEnd });
    expect(byEmployeeId.get(jan.employeeId)?.absence).toEqual({ startDate: upcomingStart, endDate: upcomingEnd });
    expect(byEmployeeId.get(piotr.employeeId)?.absence).toBeNull();
    expect(byEmployeeId.get(marek.employeeId)?.absence).toBeNull();
  });

  it("po hirahr.absence.cancelled usuwa nieobecność z aktywnych danych (zostawiając tombstone)", async () => {
    const today = todayUtcDateOnly();
    const startDate = today;
    const endDate = addCalendarDays(today, 4);
    const absenceId = uuidv7();

    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: absenceId,
        resourceVersion: 1,
        data: { employeeId: anna.employeeId, startDate, endDate },
      }),
    );

    const poller = createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID });
    await poller.runOnce();

    const janToken = await acme.signUserToken(jan.accountId, { audience: API });
    const beforeCancel = await getTeamMembers(acmeTeamId, janToken);
    const annaBefore = beforeCancel.body.data.members.find(
      (m: { employeeId: string }) => m.employeeId === anna.employeeId,
    );
    expect(annaBefore.absence).toEqual({ startDate, endDate });

    // Anulowanie nieobecności (wyższa wersja resourceVersion)
    appendTrackedEvent(
      hirahrAbsenceCancelled.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: absenceId,
        resourceVersion: 2,
        data: { employeeId: anna.employeeId, startDate, endDate },
      }),
    );

    const cancelSummary = await poller.runOnce();
    expect(cancelSummary).toMatchObject({ processed: 1, duplicate: 0, ignored: 0 });

    const afterCancel = await getTeamMembers(acmeTeamId, janToken);
    const annaAfter = afterCancel.body.data.members.find(
      (m: { employeeId: string }) => m.employeeId === anna.employeeId,
    );
    expect(annaAfter.absence).toBeNull();

    // Tombstone pozostaje w bazie z resourceVersion = 2 i cancelledAt != null
    const stored = await withUser(getDb(), { organizationId: acme.id, accountId: jan.accountId }, (tx) =>
      tx.employeeAbsence.findUnique({
        where: { organizationId_resourceId: { organizationId: acme.id, resourceId: absenceId } },
      }),
    );
    expect(stored?.resourceVersion).toBe(2);
    expect(stored?.cancelledAt).not.toBeNull();
  });

  it("respektuje kolejność po resourceVersion: starsze approved nie przywraca anulowanej nieobecności ani nie nadpisuje nowszej wersji", async () => {
    const today = todayUtcDateOnly();
    const cancelledAbsenceId = uuidv7();
    const updatedAbsenceId = uuidv7();
    const v2Start = today;
    const v2End = addCalendarDays(today, 2);
    const v3Start = today;
    const v3End = addCalendarDays(today, 6);

    // 1. cancelled (v2) dociera PRZED starszym approved (v1) dla tej samej nieobecności
    appendTrackedEvent(
      hirahrAbsenceCancelled.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: cancelledAbsenceId,
        resourceVersion: 2,
        data: { employeeId: anna.employeeId, startDate: v2Start, endDate: v2End },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: cancelledAbsenceId,
        resourceVersion: 1,
        data: { employeeId: anna.employeeId, startDate: v2Start, endDate: v2End },
      }),
    );

    // 2. approved (v3) dociera PRZED starszym approved (v2) dla drugiej nieobecności (Jana)
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: updatedAbsenceId,
        resourceVersion: 3,
        data: { employeeId: jan.employeeId, startDate: v3Start, endDate: v3End },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: updatedAbsenceId,
        resourceVersion: 2,
        data: { employeeId: jan.employeeId, startDate: v2Start, endDate: v2End },
      }),
    );

    const poller = createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID });
    const summary = await poller.runOnce();
    expect(summary).toMatchObject({ processed: 4, duplicate: 0, ignored: 0 });

    const janToken = await acme.signUserToken(jan.accountId, { audience: API });
    const res = await getTeamMembers(acmeTeamId, janToken);
    expect(res.status).toBe(200);

    const annaRow = res.body.data.members.find((m: { employeeId: string }) => m.employeeId === anna.employeeId);
    const janRow = res.body.data.members.find((m: { employeeId: string }) => m.employeeId === jan.employeeId);

    // Starsze approved (v1) nie wskrzesiło anulowanej nieobecności Anny
    expect(annaRow.absence).toBeNull();
    // Starsze approved (v2) nie nadpisało nowszych dat (v3) Jana
    expect(janRow.absence).toEqual({ startDate: v3Start, endDate: v3End });
  });

  it("izoluje nieobecności między firmami (RLS w bazie oraz odpowiedź API /members)", async () => {
    const today = todayUtcDateOnly();
    const startDate = today;
    const endDate = addCalendarDays(today, 5);

    const globex = fakeCore.organization({ name: "Globex", domain: "globex.test" });
    globex.grantEntitlement("kivotasks");
    const globexUnit = globex.addUnit({ name: "Finanse", type: "TEAM" });
    const globexRole = globex.addRole({
      name: "Członek KivoTasks",
      product: "kivotasks",
      permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
    });
    const celina = globex.addEmployee({
      firstName: "Celina",
      lastName: "Kowal",
      products: ["kivotasks"],
      unitIds: [globexUnit.id],
    });
    globex.assignRole({ accountId: celina.accountId, roleId: globexRole.id, scope: { type: "ORGANIZATION" } });

    const globexActor: Actor = { organizationId: globex.id, accountId: celina.accountId };
    createdActors.push(globexActor);
    await prismaIssuesStore.createTeamWithDefaultStates(globexActor, {
      id: globexUnit.id,
      key: "FIN",
      name: "Finanse",
    });

    // Zdarzenia z dwóch różnych firm: w tym nieobecność z Globex wskazująca UUID pracownika Anny (nie może wyciec do Acme)
    const acmeAbsenceId = uuidv7();
    const globexAbsenceId = uuidv7();
    const spoofedEmployeeAbsenceId = uuidv7();

    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: acme.id,
        resourceType: "absence",
        resourceId: acmeAbsenceId,
        resourceVersion: 1,
        data: { employeeId: jan.employeeId, startDate, endDate },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: globex.id,
        resourceType: "absence",
        resourceId: globexAbsenceId,
        resourceVersion: 1,
        data: { employeeId: celina.employeeId, startDate, endDate },
      }),
    );
    appendTrackedEvent(
      hirahrAbsenceApproved.create({
        source: "hirahr",
        organizationId: globex.id,
        resourceType: "absence",
        resourceId: spoofedEmployeeAbsenceId,
        resourceVersion: 1,
        data: { employeeId: anna.employeeId, startDate, endDate },
      }),
    );

    const poller = createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID });
    await poller.runOnce();

    // RLS w bazie: Acme widzi wyłącznie własny wiersz, Globex wyłącznie swoje 2 wiersze
    const acmeRows = await withUser(getDb(), { organizationId: acme.id, accountId: jan.accountId }, (tx) =>
      tx.employeeAbsence.findMany(),
    );
    const globexRows = await withUser(getDb(), globexActor, (tx) => tx.employeeAbsence.findMany());
    expect(acmeRows.map((r) => r.resourceId)).toEqual([acmeAbsenceId]);
    expect(globexRows.map((r) => r.resourceId).sort()).toEqual([globexAbsenceId, spoofedEmployeeAbsenceId].sort());

    // API /teams/{teamId}/members w Acme nie pokazuje nieobecności z Globex (nawet z tym samym employeeId)
    const janToken = await acme.signUserToken(jan.accountId, { audience: API });
    const acmeMembers = await getTeamMembers(acmeTeamId, janToken);
    expect(acmeMembers.status).toBe(200);
    const annaInAcme = acmeMembers.body.data.members.find(
      (m: { employeeId: string }) => m.employeeId === anna.employeeId,
    );
    const janInAcme = acmeMembers.body.data.members.find(
      (m: { employeeId: string }) => m.employeeId === jan.employeeId,
    );
    expect(annaInAcme.absence).toBeNull();
    expect(janInAcme.absence).toEqual({ startDate, endDate });

    // API /teams/{teamId}/members w Globex pokazuje nieobecność Celiny
    const celinaToken = await globex.signUserToken(celina.accountId, { audience: API });
    const globexMembers = await getTeamMembers(globexUnit.id, celinaToken);
    expect(globexMembers.status).toBe(200);
    const celinaInGlobex = globexMembers.body.data.members.find(
      (m: { employeeId: string }) => m.employeeId === celina.employeeId,
    );
    expect(celinaInGlobex.absence).toEqual({ startDate, endDate });
  });
});
