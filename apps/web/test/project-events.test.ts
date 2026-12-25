/**
 * K-19 (ADR-0128): projekty i czas na projektach w zakończonych miesiącach dla HiraHR i FynraFinance. Prawdziwy
 * PostgreSQL z RLS i atrapa Core. Jest 5 stycznia 2027, więc grudzień jest ostatnim zakończonym miesiącem.
 */
import {
  KIVOTASKS_PROJECT_MONTH_MAX_PROJECTS,
  kivotasksEmployeeMonthResourceId,
  organizationAppAccessGranted,
  uuidv7,
} from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { markCompanyRemoved, withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import { invalidateOrganizationTimeZoneCache } from "@/server/organization-time-zone";
import { runProjectEventsJobOnce, toProjectMonthData } from "@/server/project-events";

const FAKE_CORE_URL = "http://core.project-events.test";
const CLIENT = { clientId: "kivotasks-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const NOW = new Date("2027-01-05T10:00:00Z");

interface Person extends Actor {
  employeeId: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let teamId: string;
let anna: Person;
let jan: Person;
let shopId: string;
let warehouseId: string;
let shopIssueId: string;
let looseIssueId: string;
let clock: Date;

const later = (minutes: number) => {
  clock = new Date(clock.getTime() + minutes * 60_000);
};
const run = () => runProjectEventsJobOnce({ organizationIds: [acme.id], now: () => clock });

/** Zdarzenia, które przyjął Core od poprzedniego wywołania, w stałej kolejności (jeden przebieg nadaje im tę samą datę). */
let seen: number;
function received() {
  const events = fakeCore.publishedEvents().filter(({ source }) => source === "kivotasks");
  const fresh = events.slice(seen);
  seen = events.length;
  return fresh
    .map(({ type, resourceId, resourceVersion, recipients, data }) => ({
      type,
      resourceId,
      resourceVersion,
      recipients,
      data,
    }))
    .sort((a, b) => (`${a.type}:${a.resourceId}` < `${b.type}:${b.resourceId}` ? -1 : 1));
}

function addPerson(firstName: string, lastName: string): Person {
  const { accountId, employeeId } = acme.addEmployee({
    firstName,
    lastName,
    products: ["kivotasks"],
    unitIds: [teamId],
  });
  return { organizationId: acme.id, accountId, employeeId };
}

async function addIssue(title: string, projectId: string | null) {
  const issue = await prismaIssuesStore.createIssue(anna, {
    teamId,
    title,
    description: null,
    priority: 2,
    assigneeAccountId: null,
    creatorAccountId: anna.accountId,
    labelIds: [],
    dueDate: null,
    estimate: null,
    parentId: null,
  });
  await withUser(getDb(), anna, (tx) => tx.issue.update({ where: { id: issue.id }, data: { projectId } }));
  return issue.id;
}

const logTime = ({ organizationId, accountId, employeeId }: Person, issueId: string, day: string, minutes: number) =>
  withUser(getDb(), anna, (tx) =>
    tx.issueTimeEntry.create({
      data: {
        id: uuidv7(),
        organizationId,
        issueId,
        accountId,
        employeeId,
        workDate: new Date(`${day}T00:00:00Z`),
        minutes,
        note: "Rozmowa z klientem",
        source: "MANUAL",
      },
    }),
  );

const grantAccess = (productKey: string) =>
  createCoreEventConsumer(getDb()).handle(
    organizationAppAccessGranted.create({
      source: "core",
      organizationId: acme.id,
      resourceType: "account",
      resourceId: anna.accountId,
      resourceVersion: 1,
      data: { productKey, authzRevision: 1 },
    }),
  );

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    now: () => NOW,
    products: [{ key: "kivotasks", ...CLIENT, scopes: CORE_MACHINE_SCOPES.split(" ") }],
  });
});

beforeEach(async () => {
  fakeCore.reset();
  fakeCore.resetEvents();
  seen = 0;
  clock = NOW;
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  setCoreRetryForTests(false);
  resetMachineCoreTokenCache();
  invalidateOrganizationTimeZoneCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  teamId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  anna = addPerson("Anna", "Nowak");
  jan = addPerson("Jan", "Kowalski");
  await prismaIssuesStore.createTeamWithDefaultStates(anna, { id: teamId, key: "MAG", name: "Magazyn" });
  [shopId, warehouseId] = [uuidv7(), uuidv7()].sort() as [string, string];
  await withUser(getDb(), anna, (tx) =>
    tx.project.createMany({
      data: [
        { id: shopId, name: "Sklep", status: "STARTED" as const },
        { id: warehouseId, name: "Magazyn", archivedAt: new Date("2026-12-31T12:00:00Z") },
      ].map((project) => ({
        organizationId: acme.id,
        color: "blue",
        creatorAccountId: anna.accountId,
        ...project,
      })),
    }),
  );
  shopIssueId = await addIssue("Koszyk", shopId);
  looseIssueId = await addIssue("Porządki", null);
});

afterEach(async () => {
  const db = getDb();
  await withUser(db, anna, async (tx) => {
    await tx.issue.deleteMany({});
    await tx.project.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await db.teamOrganization.deleteMany({ where: { organizationId: acme.id } });
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Projekty", () => {
  it("wysyła projekty tylko do HiraHR i FynraFinance, a potem same zmiany", async () => {
    await run();
    expect(received()).toEqual([
      {
        type: "kivotasks.project.changed",
        resourceId: shopId,
        resourceVersion: 1,
        recipients: ["hirahr", "fynrafinance"],
        data: { projectId: shopId, name: "Sklep", status: "STARTED", archived: false },
      },
      {
        type: "kivotasks.project.changed",
        resourceId: warehouseId,
        resourceVersion: 1,
        recipients: ["hirahr", "fynrafinance"],
        data: { projectId: warehouseId, name: "Magazyn", status: "PLANNED", archived: true },
      },
    ]);

    expect(await run()).toBe(0);
    await withUser(getDb(), anna, (tx) =>
      tx.project.update({ where: { id: shopId }, data: { name: "Sklep internetowy", description: "Nowy opis" } }),
    );
    later(5);
    await run();
    expect(received()).toMatchObject([{ resourceId: shopId, resourceVersion: 2, data: { name: "Sklep internetowy" } }]);
  });

  it("po włączeniu FynraFinance wysyła projekty jeszcze raz, ale najwyżej raz na dobę", async () => {
    await logTime(jan, shopIssueId, "2026-12-10", 120);
    await run();
    received();

    vi.useFakeTimers({ now: new Date(clock.getTime() + 60_000), toFake: ["Date"] });
    try {
      await grantAccess("fynrafinance");
      await grantAccess("fynrafinance");
      later(5);
      await run();
      expect(received().map(({ resourceId, resourceVersion }) => [resourceId, resourceVersion])).toEqual([
        [shopId, 2],
        [warehouseId, 2],
      ]);

      vi.setSystemTime(new Date(clock.getTime() + 60_000));
      await grantAccess("fynrafinance");
      later(5);
      expect(await run()).toBe(0);

      // HiraHR potrzebuje też czasu na projektach
      await grantAccess("hirahr");
      later(5);
      await run();
      expect(received().map(({ type, resourceVersion }) => [type, resourceVersion])).toEqual([
        ["kivotasks.project.changed", 3],
        ["kivotasks.project.changed", 3],
        ["kivotasks.time_log.project_month_changed", 2],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Czas na projektach", () => {
  const months = () => received().filter(({ type }) => type === "kivotasks.time_log.project_month_changed");
  const december = () => kivotasksEmployeeMonthResourceId(jan.employeeId, "2026-12");

  it("wysyła zakończone miesiące tylko do HiraHR, bez zadań i notatek", async () => {
    await logTime(jan, shopIssueId, "2026-12-01", 90);
    await logTime(jan, shopIssueId, "2026-12-31", 30);
    await logTime(jan, looseIssueId, "2026-12-15", 45);
    await logTime(jan, shopIssueId, "2027-01-04", 60); // styczeń jeszcze trwa
    await logTime(jan, shopIssueId, "2025-12-31", 60); // starsze niż 12 miesięcy
    await run();
    expect(months()).toEqual([
      {
        type: "kivotasks.time_log.project_month_changed",
        resourceId: december(),
        resourceVersion: 1,
        recipients: ["hirahr"],
        data: {
          employeeId: jan.employeeId,
          month: "2026-12",
          projects: [{ projectId: shopId, minutes: 120 }],
          otherMinutes: 45,
        },
      },
    ]);
  });

  it("wysyła poprawkę po przeniesieniu zadania do innego projektu i pusty miesiąc po usunięciu czasu", async () => {
    await logTime(jan, shopIssueId, "2026-12-10", 120);
    await run();
    months();

    await withUser(getDb(), anna, (tx) =>
      tx.issue.update({ where: { id: shopIssueId }, data: { projectId: warehouseId } }),
    );
    later(5);
    await run();
    expect(months()).toMatchObject([
      { resourceVersion: 2, data: { projects: [{ projectId: warehouseId, minutes: 120 }], otherMinutes: 0 } },
    ]);

    await withUser(getDb(), anna, (tx) => tx.issueTimeEntry.deleteMany({}));
    later(5);
    await run();
    expect(months()).toMatchObject([{ resourceVersion: 3, data: { projects: [], otherMinutes: 0 } }]);
    later(5);
    expect(await run()).toBe(0);
  });

  it("nie wysyła czasu osoby, której dane usunięto w Core", async () => {
    await logTime(jan, shopIssueId, "2026-12-10", 120);
    await logTime(anna, shopIssueId, "2026-12-10", 60);
    const requestId = uuidv7();
    await getDb().personRemoval.create({
      data: { requestId, organizationId: acme.id, employeeId: jan.employeeId, confirmedAt: NOW },
    });
    await run();
    expect(months().map(({ data }) => (data as { employeeId: string }).employeeId)).toEqual([anna.employeeId]);
  });

  it("składa najmniejsze projekty ponad limit w resztę", () => {
    const rows = Array.from({ length: KIVOTASKS_PROJECT_MONTH_MAX_PROJECTS + 2 }, (_, index) => ({
      projectId: uuidv7(),
      minutes: index + 1,
    }));
    const data = toProjectMonthData(uuidv7(), "2026-12", [...rows, { projectId: null, minutes: 10 }]);
    expect(data.projects).toHaveLength(KIVOTASKS_PROJECT_MONTH_MAX_PROJECTS);
    expect(data.otherMinutes).toBe(10 + 1 + 2);
  });
});

describe("Kiedy niczego nie wysyłamy", () => {
  it("nie dokłada zdarzeń, dopóki Core nie przyjął poprzednich", async () => {
    const core = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const { url, method } = new Request(input, init);
      if (method === "POST" && url.includes("/products/kivotasks/events")) return new Response(null, { status: 503 });
      return fakeCore.fetch(input, init);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await run()).toBe(2);
    await withUser(getDb(), anna, (tx) => tx.project.update({ where: { id: shopId }, data: { name: "Sklep 2" } }));
    expect(await run()).toBe(0);
    core.mockRestore();
  });

  it("pomija firmę bez KivoTasks i firmę, której dane usunięto", async () => {
    acme.grantEntitlement("kivotasks", { endsAt: new Date("2027-01-01T00:00:00Z") });
    expect(await run()).toBe(0);

    acme.grantEntitlement("kivotasks");
    await markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    expect(await run()).toBe(0);
    expect(received()).toEqual([]);
  });
});
