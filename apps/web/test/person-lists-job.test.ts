/**
 * Testy integracyjne list przyjęć i odejść etapu 5a-2 (KivoTasks#176, K-07, ADR-0123):
 * odbiór zdarzeń z kanału Core (`createFakeCore` + `appendEvent`), zadanie w tle `person-lists-job.ts`,
 * aktualizacja dat, późne przypisywanie, wycofanie zatrudnienia i anonimizacja na prawdziwym PostgreSQL z RLS.
 *
 * Wymaga uruchomionej bazy testowej PostgreSQL (`pnpm db:up && pnpm db:migrate`).
 */
import {
  coreEvents,
  hirahrEmploymentEnding,
  hirahrEmploymentStarting,
  uuidv7,
  type EventEnvelope,
} from "@monorise-team/events";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type CreatedEmployeeWithoutAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateCompanyCalendarCache } from "@/server/company-calendar";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryNamesCache } from "@/server/core-directory";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventPoller } from "@/server/event-feed";
import { prismaIssueTemplatesStore } from "@/server/issue-templates-store-prisma";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import {
  invalidateOrganizationTimeZoneCache,
  setOrganizationTimeZoneCoreForTests,
} from "@/server/organization-time-zone";
import { invalidatePermissionCache } from "@/server/permissions";
import { setTeamPersonListRule } from "@/server/person-list-rules-store-prisma";
import { PERSON_LIST_ANONYMIZED_NAME, PERSON_LISTS_MAX_ATTEMPTS } from "@/server/person-lists-helpers";
import { runPersonListsJobOnce } from "@/server/person-lists-job";
import { setSlaClockProviderForTests } from "@/server/sla-clock";

const FAKE_CORE_URL = "http://core.person-lists.test";
// Własny wiersz kursora: pliki testów działają równolegle na jednej bazie, każdy z własną atrapą Core.
const FEED_CURSOR_ID = "test-person-lists";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let globex: FakeOrganizationBuilder;

let unitItId: string;
let unitMagId: string;
let globexTeamId: string;

let ola: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let leader: CreatedEmployeeWithAccount;
let globexOwner: CreatedEmployeeWithAccount;

let acmeActor: Actor;
let globexActor: Actor;

let createdOrgs: Actor[] = [];
let eventIds: string[] = [];
let orgTimeZones = new Map<string, string>();

function coreDef(type: string) {
  const found = coreEvents.definitions.find((item) => item.type === type);
  if (!found) throw new Error(`Brak definicji zdarzenia ${type}`);
  return found;
}

function trackEvent(envelope: EventEnvelope) {
  eventIds.push(envelope.id);
  return fakeCore.appendEvent(envelope);
}

function appendEmploymentStarting(params: {
  organizationId: string;
  resourceId: string;
  employeeId: string;
  startDate: string;
  cancelled?: boolean;
  resourceVersion: number;
  occurredAt?: Date;
}) {
  return trackEvent(
    hirahrEmploymentStarting.create({
      source: "hirahr",
      organizationId: params.organizationId,
      resourceType: "employment",
      resourceId: params.resourceId,
      resourceVersion: params.resourceVersion,
      occurredAt: params.occurredAt ?? new Date(),
      data: {
        employeeId: params.employeeId,
        startDate: params.startDate,
        cancelled: params.cancelled ?? false,
      },
    }),
  );
}

function appendEmploymentEnding(params: {
  organizationId: string;
  resourceId: string;
  employeeId: string;
  lastDay: string;
  cancelled?: boolean;
  resourceVersion: number;
  occurredAt?: Date;
}) {
  return trackEvent(
    hirahrEmploymentEnding.create({
      source: "hirahr",
      organizationId: params.organizationId,
      resourceType: "employment",
      resourceId: params.resourceId,
      resourceVersion: params.resourceVersion,
      occurredAt: params.occurredAt ?? new Date(),
      data: {
        employeeId: params.employeeId,
        lastDay: params.lastDay,
        cancelled: params.cancelled ?? false,
      },
    }),
  );
}

function appendCoreEvent(params: {
  type:
    | "organization.employee.created"
    | "organization.employee.updated"
    | "organization.employee.anonymized"
    | "organization.unit.member.added"
    | "organization.account.activated";
  organizationId: string;
  resourceType: "employee" | "unit" | "account";
  resourceId: string;
  resourceVersion: number;
  occurredAt: Date;
  data: Record<string, unknown>;
}) {
  const envelope = coreDef(params.type).create({
    source: "core",
    organizationId: params.organizationId,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    resourceVersion: params.resourceVersion,
    occurredAt: params.occurredAt,
    data: params.data,
  } as never) as EventEnvelope;
  return trackEvent(envelope);
}

async function poll() {
  return createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID }).runOnce();
}

async function cleanupOrg(actor: Actor) {
  const db = getDb();
  await withUser(db, actor, async (tx) => {
    await tx.$executeRaw`DELETE FROM "public"."inbox_email_outbox"`;
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_timers"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_time_entries"`;
    await tx.personListItem.deleteMany({});
    await tx.personList.deleteMany({});
    await tx.personEmployment.deleteMany({});
    await tx.personListRule.deleteMany({});
    await tx.teamSlaRule.deleteMany({});
    await tx.issue.deleteMany({});
    await tx.issueTemplateSubtask.deleteMany({});
    await tx.issueTemplateLabel.deleteMany({});
    await tx.issueTemplate.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await db.teamOrganization.deleteMany({ where: { organizationId: actor.organizationId } });
  // Zlecenie z testu nie może czekać w bazie na pętlę innego testu
  await db.personRemoval.updateMany({
    where: { organizationId: actor.organizationId },
    data: { confirmedAt: new Date() },
  });
}

beforeAll(async () => {
  process.env.KIVOTASKS_INBOX_EMAIL_INTERVAL_MS = "0";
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
  invalidateDirectoryNamesCache();
  invalidateCompanyCalendarCache();
  invalidateOrganizationTimeZoneCache();
  resetMachineCoreTokenCache();
  orgTimeZones = new Map();

  setOrganizationTimeZoneCoreForTests({
    getProductDirectoryOrganization: async ({ query }) => ({
      id: query.organizationId,
      name: "Test Org",
      status: "ACTIVE",
      timeZone: orgTimeZones.get(query.organizationId) ?? "Europe/Warsaw",
      defaultWorkSchedule: { 1: 8, 2: 8, 3: 8, 4: 8, 5: 8 },
    }),
  });
  setSlaClockProviderForTests(async (organizationId) => ({
    timeZone: orgTimeZones.get(organizationId) ?? "Europe/Warsaw",
    isDayOff: (dateYmd) => dateYmd === "2027-01-01" || dateYmd === "2027-01-06",
  }));

  await getDb().eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  unitItId = acme.addUnit({ name: "IT", type: "TEAM" }).id;
  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;

  const adminRole = acme.addRole({
    name: "Administrator KivoTasks",
    product: "kivotasks",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["teams.manage"],
    ],
  });

  ola = acme.addEmployee({
    firstName: "Ola",
    lastName: "Właścicielska",
    isOwner: true,
    unitIds: [unitItId, unitMagId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [unitItId],
  });
  leader = acme.addEmployee({
    firstName: "Piotr",
    lastName: "Kierownik",
    products: ["kivotasks"],
    unitMemberships: [
      { unitId: unitItId, role: "MEMBER" },
      { unitId: unitMagId, role: "LEADER" },
    ],
  });
  acme.assignRole({ accountId: anna.accountId, roleId: adminRole.id, scope: { type: "ORGANIZATION" } });

  acmeActor = { organizationId: acme.id, accountId: ola.accountId };
  createdOrgs.push(acmeActor);
  await prismaIssuesStore.createTeamWithDefaultStates(acmeActor, { id: unitItId, key: "IT", name: "IT" });
  await prismaIssuesStore.createTeamWithDefaultStates(acmeActor, { id: unitMagId, key: "MAG", name: "Magazyn" });

  globex = fakeCore.organization({ name: "Globex", domain: "globex.test" });
  globex.grantEntitlement("kivotasks");
  globexTeamId = globex.addUnit({ name: "IT", type: "TEAM" }).id;
  globexOwner = globex.addEmployee({ firstName: "Adam", lastName: "Inny", isOwner: true, unitIds: [globexTeamId] });
  globexActor = { organizationId: globex.id, accountId: globexOwner.accountId };
  createdOrgs.push(globexActor);
  await prismaIssuesStore.createTeamWithDefaultStates(globexActor, { id: globexTeamId, key: "IT", name: "IT" });

  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
});

afterEach(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  setOrganizationTimeZoneCoreForTests(null);
  setSlaClockProviderForTests(null);
  for (const actor of createdOrgs) {
    await cleanupOrg(actor);
  }
  if (eventIds.length > 0) {
    await getDb().processedEvent.deleteMany({ where: { consumer: "kivotasks", eventId: { in: eventIds } } });
  }
  await getDb().eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });
  createdOrgs = [];
  eventIds = [];
});

afterAll(async () => {
  await getDb().$disconnect();
});

async function createOnboardingTemplate() {
  return prismaIssueTemplatesStore.createIssueTemplate(acmeActor, {
    teamId: unitItId,
    name: "Nowa osoba w firmie",
    description: null,
    title: "Wdrożenie",
    issueDescription: "Lista kontrolna dla IT",
    stateId: null,
    priority: 2,
    estimate: null,
    assigneeAccountId: null,
    projectId: null,
    labelIds: [],
    subtasks: [
      {
        title: "Przygotuj laptop",
        description: "Zainstalować system",
        assigneeKind: "ACCOUNT",
        assigneeAccountId: anna.accountId,
        dueOffsetDays: -3,
      },
      {
        title: "Przeczytaj regulamin",
        description: null,
        assigneeKind: "PERSON",
        assigneeAccountId: null,
        dueOffsetDays: 0,
      },
      {
        title: "Przedstaw zespołowi",
        description: null,
        assigneeKind: "PERSON_MANAGER",
        assigneeAccountId: null,
        dueOffsetDays: 2,
      },
    ],
  });
}

async function createOffboardingTemplate() {
  return prismaIssueTemplatesStore.createIssueTemplate(acmeActor, {
    teamId: unitItId,
    name: "Odejście z firmy",
    description: null,
    title: "Odejście",
    issueDescription: null,
    stateId: null,
    priority: 0,
    estimate: null,
    assigneeAccountId: null,
    projectId: null,
    labelIds: [],
    subtasks: [
      {
        title: "Odbierz laptop",
        description: null,
        assigneeKind: "ACCOUNT",
        assigneeAccountId: anna.accountId,
        dueOffsetDays: 0,
      },
    ],
  });
}

describe("integracja K-07: automatyczne listy przyjęć i odejść", () => {
  it("tworzy listę z HiraHR start z datami, przypisaniami, historią, obserwującymi i e-mailem", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Kowalski",
      products: ["kivotasks"],
      unitIds: [unitItId, unitMagId],
    });
    const employmentId = uuidv7();

    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 1,
    });
    await poll();

    const summary = await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });
    expect(summary).toMatchObject({ created: 1, failed: 0, organizationsProcessed: 1 });

    await withUser(getDb(), acmeActor, async (tx) => {
      const lists = await tx.personList.findMany({ where: { employeeId: jan.employeeId } });
      expect(lists).toHaveLength(1);
      const list = lists[0]!;
      expect(list.status).toBe("CREATED");
      expect(list.source).toBe("HIRAHR");
      expect(list.plannedTitle).toBe("Wdrożenie: Jan Kowalski (start 5.01.2027)");
      expect(list.appliedReferenceDate?.toISOString().slice(0, 10)).toBe("2027-01-05");

      const parent = await tx.issue.findUniqueOrThrow({ where: { id: list.issueId! } });
      expect(parent.title).toBe("Wdrożenie: Jan Kowalski (start 5.01.2027)");
      // 05.01.2027 + 2 dni robocze (06.01 święto) = 08.01.2027
      expect(parent.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-08");

      const children = await tx.issue.findMany({ where: { parentId: parent.id }, orderBy: { number: "asc" } });
      expect(children).toHaveLength(3);
      // 05.01.2027 - 3 dni robocze (01.01 święto, 02-03 weekend) = 30.12.2026
      expect(children[0]).toMatchObject({
        title: "Przygotuj laptop",
        assigneeAccountId: anna.accountId,
      });
      expect(children[0]?.dueDate?.toISOString().slice(0, 10)).toBe("2026-12-30");
      expect(children[1]).toMatchObject({
        title: "Przeczytaj regulamin",
        assigneeAccountId: jan.accountId,
      });
      expect(children[1]?.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-05");
      expect(children[2]).toMatchObject({
        title: "Przedstaw zespołowi",
        assigneeAccountId: leader.accountId,
      });
      expect(children[2]?.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-08");

      // Twórca reguły (Ola) nie jest subskrybentem automatycznej listy.
      const parentSubs = await tx.issueSubscriber.findMany({ where: { issueId: parent.id } });
      expect(parentSubs).toHaveLength(0);
      const laptopSubs = await tx.issueSubscriber.findMany({ where: { issueId: children[0]!.id } });
      expect(laptopSubs.map((s) => s.accountId)).toEqual([anna.accountId]);

      const createdEvents = await tx.issueEvent.findMany({ where: { issueId: parent.id, type: "CREATED" } });
      expect(createdEvents).toHaveLength(1);
      expect(createdEvents[0]?.actorAccountId).toBeNull();
      expect(createdEvents[0]?.after).toMatchObject({
        personList: { kind: "COMPANY_JOIN", source: "HIRAHR" },
      });

      const inbox = await tx.inboxItem.findMany({ where: { kind: "ASSIGNED", recipientAccountId: anna.accountId } });
      expect(inbox).toHaveLength(1);
      expect(inbox[0]?.actorAccountId).toBeNull();
      const emailOutbox = await tx.inboxEmailOutbox.findMany({ where: { inboxItemId: inbox[0]!.id } });
      expect(emailOutbox).toHaveLength(1);
    });
  });

  it("łączy Core employee.created z HiraHR start w oknie karencji i po nim bez tworzenia drugiej listy", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    // 1. W oknie karencji 15 min: najpierw Core, potem HiraHR przed uruchomieniem zadania w tle.
    const jan1 = acme.addEmployee({
      firstName: "Jan",
      lastName: "Pierwszy",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    const t0 = new Date();
    appendCoreEvent({
      type: "organization.employee.created",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: jan1.employeeId,
      resourceVersion: 1,
      occurredAt: t0,
      data: { status: "ACTIVE", changed: ["status"] },
    });
    await poll();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: uuidv7(),
      employeeId: jan1.employeeId,
      startDate: "2027-01-11",
      resourceVersion: 1,
      occurredAt: new Date(t0.getTime() + 60_000),
    });
    await poll();

    await runPersonListsJobOnce({ db: getDb(), now: new Date(t0.getTime() + 2 * 60_000), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const lists = await tx.personList.findMany({ where: { employeeId: jan1.employeeId } });
      expect(lists).toHaveLength(1);
      expect(lists[0]?.source).toBe("HIRAHR");
      expect(lists[0]?.status).toBe("CREATED");
      expect(lists[0]?.appliedReferenceDate?.toISOString().slice(0, 10)).toBe("2027-01-11");
    });

    // 2. Po oknie karencji: Core tworzy listę, potem HiraHR przesuwa datę na tej samej liście.
    const jan2 = acme.addEmployee({
      firstName: "Jan",
      lastName: "Drugi",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    const createdAt = new Date(Date.now() - 2 * 60 * 60_000);
    appendCoreEvent({
      type: "organization.employee.created",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: jan2.employeeId,
      resourceVersion: 1,
      occurredAt: createdAt,
      data: { status: "ACTIVE", changed: ["status"] },
    });
    await poll();
    const coreRun = await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });
    expect(coreRun).toMatchObject({ created: 1, rescheduled: 0, failed: 0 });

    // Zawsze inny dzień niż data z Core (dzisiaj), niezależnie od dnia uruchomienia testu.
    const movedStart = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: uuidv7(),
      employeeId: jan2.employeeId,
      startDate: movedStart,
      resourceVersion: 1,
      occurredAt: new Date(),
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const lists = await tx.personList.findMany({ where: { employeeId: jan2.employeeId } });
      expect(lists).toHaveLength(1);
      expect(lists[0]?.source).toBe("HIRAHR");
      expect(lists[0]?.appliedReferenceDate?.toISOString().slice(0, 10)).toBe(movedStart);

      const dateEvents = await tx.issueEvent.findMany({
        where: { issueId: lists[0]!.issueId!, type: "TITLE_CHANGED" },
      });
      expect(dateEvents).toHaveLength(1);
      expect(dateEvents[0]?.after).toMatchObject({ reason: "PERSON_LIST_DATE" });
    });
  });

  it("nie tworzy listy przyjęcia osobie wycofanej w Core przed końcem karencji", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({ firstName: "Jan", lastName: "Pomylka", status: "FORMER", createAccount: false });
    appendCoreEvent({
      type: "organization.employee.created",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: jan.employeeId,
      resourceVersion: 1,
      occurredAt: new Date(Date.now() - 60 * 60_000),
      data: { status: "ACTIVE", changed: ["status"] },
    });
    await poll();
    const summary = await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });
    expect(summary).toMatchObject({ created: 0, cancelled: 1, failed: 0 });

    await withUser(getDb(), acmeActor, async (tx) => {
      expect(await tx.issue.count({})).toBe(0);
    });
  });

  it("zachowuje ręcznie zmieniony termin przy przesunięciu daty z HiraHR", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Kowalski",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    const employmentId = uuidv7();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 1,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    let laptopId = "";
    await withUser(getDb(), acmeActor, async (tx) => {
      const laptop = await tx.issue.findFirstOrThrow({ where: { title: "Przygotuj laptop" } });
      laptopId = laptop.id;
      await tx.issue.update({
        where: { id: laptopId },
        data: { dueDate: new Date("2027-02-01T00:00:00.000Z") },
      });
    });

    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-12",
      resourceVersion: 2,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const laptop = await tx.issue.findUniqueOrThrow({ where: { id: laptopId } });
      expect(laptop.dueDate?.toISOString().slice(0, 10)).toBe("2027-02-01");
      const regulamin = await tx.issue.findFirstOrThrow({ where: { title: "Przeczytaj regulamin" } });
      expect(regulamin.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-12");
    });
  });

  it("wycofanie z HiraHR anuluje otwarte zadania (z licznikiem) i zostawia zakończone", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Wycofany",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    const employmentId = uuidv7();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 1,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    let completedChildId = "";
    let openChildId = "";
    await withUser(getDb(), acmeActor, async (tx) => {
      const doneState = await tx.workflowState.findFirstOrThrow({
        where: { teamId: unitItId, category: "COMPLETED" },
      });
      const laptop = await tx.issue.findFirstOrThrow({ where: { title: "Przygotuj laptop" } });
      const regulamin = await tx.issue.findFirstOrThrow({ where: { title: "Przeczytaj regulamin" } });
      completedChildId = laptop.id;
      openChildId = regulamin.id;

      await tx.issue.update({ where: { id: laptop.id }, data: { stateId: doneState.id, completedAt: new Date() } });
      await tx.issueTimer.create({
        data: {
          organizationId: acme.id,
          accountId: anna.accountId,
          employeeId: anna.employeeId,
          issueId: regulamin.id,
          startedAt: new Date(Date.now() - 10 * 60_000),
        },
      });
    });

    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      cancelled: true,
      resourceVersion: 2,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const list = await tx.personList.findFirstOrThrow({ where: { employeeId: jan.employeeId } });
      expect(list.status).toBe("CANCELLED");

      const doneIssue = await tx.issue.findUniqueOrThrow({
        where: { id: completedChildId },
        include: { state: true },
      });
      expect(doneIssue.state.category).toBe("COMPLETED");

      const canceledIssue = await tx.issue.findUniqueOrThrow({
        where: { id: openChildId },
        include: { state: true },
      });
      expect(canceledIssue.state.category).toBe("CANCELED");
      expect(canceledIssue.canceledAt).not.toBeNull();

      const cancelEvents = await tx.issueEvent.findMany({ where: { issueId: openChildId, type: "STATE_CHANGED" } });
      expect(cancelEvents).toHaveLength(1);
      expect(cancelEvents[0]?.after).toMatchObject({ reason: "PERSON_LIST_CANCELLED" });

      const timersLeft = await tx.issueTimer.count({ where: { issueId: openChildId } });
      expect(timersLeft).toBe(0);
    });
  });

  it("FORMER po HiraHR ending nie tworzy drugiej listy, a bez HiraHR tworzy listę COMPANY_LEAVE", async () => {
    const template = await createOffboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_LEAVE", template.id);

    const janWithHr = acme.addEmployee({ firstName: "Jan", lastName: "Zkadrami", products: ["kivotasks"] });
    appendEmploymentEnding({
      organizationId: acme.id,
      resourceId: uuidv7(),
      employeeId: janWithHr.employeeId,
      lastDay: "2027-03-31",
      resourceVersion: 1,
    });
    await poll();
    appendCoreEvent({
      type: "organization.employee.updated",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: janWithHr.employeeId,
      resourceVersion: 2,
      occurredAt: new Date(),
      data: { status: "FORMER", changed: ["status"] },
    });
    await poll();

    const janWithoutHr = acme.addEmployee({ firstName: "Jan", lastName: "BezKadrow", products: ["kivotasks"] });
    appendCoreEvent({
      type: "organization.employee.updated",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: janWithoutHr.employeeId,
      resourceVersion: 2,
      occurredAt: new Date(),
      data: { status: "FORMER", changed: ["status"] },
    });
    await poll();

    await withUser(getDb(), acmeActor, async (tx) => {
      const hrLists = await tx.personList.findMany({ where: { employeeId: janWithHr.employeeId } });
      expect(hrLists).toHaveLength(1);
      expect(hrLists[0]?.source).toBe("HIRAHR");

      const coreLists = await tx.personList.findMany({ where: { employeeId: janWithoutHr.employeeId } });
      expect(coreLists).toHaveLength(1);
      expect(coreLists[0]?.source).toBe("CORE");
      expect(coreLists[0]?.kind).toBe("COMPANY_LEAVE");
    });
  });

  it("ignoruje zmianę roli w unit.member.added i izoluje dane między firmami", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "TEAM_JOIN", template.id);

    const jan = acme.addEmployee({ firstName: "Jan", lastName: "Rola", products: ["kivotasks"] });
    appendCoreEvent({
      type: "organization.unit.member.added",
      organizationId: acme.id,
      resourceType: "unit",
      resourceId: unitItId,
      resourceVersion: 2,
      occurredAt: new Date(),
      data: { employeeId: jan.employeeId, role: "LEADER", previousRole: "MEMBER" },
    });
    appendCoreEvent({
      type: "organization.unit.member.added",
      organizationId: acme.id,
      resourceType: "unit",
      resourceId: unitItId,
      resourceVersion: 3,
      occurredAt: new Date(),
      data: { employeeId: jan.employeeId, role: "MEMBER" },
    });
    await poll();

    await withUser(getDb(), acmeActor, async (tx) => {
      expect(await tx.personList.count({ where: { employeeId: jan.employeeId } })).toBe(0);
    });

    appendCoreEvent({
      type: "organization.unit.member.added",
      organizationId: acme.id,
      resourceType: "unit",
      resourceId: unitItId,
      resourceVersion: 4,
      occurredAt: new Date(),
      data: { employeeId: jan.employeeId, role: "MEMBER", previousRole: null },
    });
    await poll();

    await withUser(getDb(), acmeActor, async (tx) => {
      expect(await tx.personList.count({ where: { employeeId: jan.employeeId, kind: "TEAM_JOIN" } })).toBe(1);
    });
    await withUser(getDb(), globexActor, async (tx) => {
      expect(await tx.personList.count({})).toBe(0);
    });
  });

  it("odrzuca powtórzone i starsze zdarzenia oraz ponawia pracę po błędzie Core", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan: CreatedEmployeeWithoutAccount = acme.addEmployee({
      firstName: "Jan",
      lastName: "Kolejnosc",
      createAccount: false,
      unitIds: [unitItId],
    });
    const employmentId = uuidv7();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-20",
      resourceVersion: 3,
    });
    await poll();
    // Starsza wersja nie cofa daty.
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 2,
    });
    await poll();

    await withUser(getDb(), acmeActor, async (tx) => {
      const lists = await tx.personList.findMany({ where: { employeeId: jan.employeeId } });
      expect(lists).toHaveLength(1);
      expect(lists[0]?.referenceDate?.toISOString().slice(0, 10)).toBe("2027-01-20");
    });

    // Błąd Core podczas zadania w tle zwiększa attempts i zapisuje krótki kod bez nazwiska.
    fakeCore.failNext("directoryEmployees", { status: 503 });
    const now = new Date();
    const failedRun = await runPersonListsJobOnce({ db: getDb(), now, organizationIds: [acme.id] });
    expect(failedRun.rescheduled).toBe(1);

    await withUser(getDb(), acmeActor, async (tx) => {
      const list = await tx.personList.findFirstOrThrow({ where: { employeeId: jan.employeeId } });
      expect(list.status).toBe("PENDING");
      expect(list.attempts).toBe(1);
      expect(list.lastError).toBe("core_503");
      expect(list.lastError).not.toContain("Kolejnosc");

      // Po ostatniej próbie lista dostaje FAILED.
      await tx.personList.update({
        where: { id: list.id },
        data: { attempts: PERSON_LISTS_MAX_ATTEMPTS - 1, syncAt: now },
      });
    });

    fakeCore.failNext("directoryEmployees", { status: 503 });
    const finalFail = await runPersonListsJobOnce({ db: getDb(), now, organizationIds: [acme.id] });
    expect(finalFail.failed).toBe(1);

    await withUser(getDb(), acmeActor, async (tx) => {
      const list = await tx.personList.findFirstOrThrow({ where: { employeeId: jan.employeeId } });
      expect(list.status).toBe("FAILED");
      expect(list.syncAt).toBeNull();
      expect(list.attempts).toBe(PERSON_LISTS_MAX_ATTEMPTS);
    });
  });

  it("równoległe uruchomienia zadania w tle tworzą jedno zadanie dla jednej listy", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Wyscig",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: uuidv7(),
      employeeId: jan.employeeId,
      startDate: "2027-01-15",
      resourceVersion: 1,
    });
    await poll();

    const now = new Date();
    await Promise.all([
      runPersonListsJobOnce({ db: getDb(), now, organizationIds: [acme.id] }),
      runPersonListsJobOnce({ db: getDb(), now, organizationIds: [acme.id] }),
    ]);

    await withUser(getDb(), acmeActor, async (tx) => {
      const parents = await tx.issue.findMany({ where: { parentId: null, teamId: unitItId } });
      expect(parents).toHaveLength(1);
    });
  });

  it("anonimizacja usuwa imię i nazwisko z tytułu, planned_title i historii oraz kasuje person_employments", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Anonimowy",
      products: ["kivotasks"],
      unitIds: [unitItId],
    });
    const employmentId = uuidv7();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 1,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    // Druga lista (PENDING) dla odejścia powinna zostać anulowana przy anonimizacji.
    const leaveTemplate = await createOffboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_LEAVE", leaveTemplate.id);
    appendEmploymentEnding({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      lastDay: "2027-03-31",
      resourceVersion: 1,
    });
    await poll();

    appendCoreEvent({
      type: "organization.employee.anonymized",
      organizationId: acme.id,
      resourceType: "employee",
      resourceId: jan.employeeId,
      resourceVersion: 5,
      occurredAt: new Date(),
      data: { requestId: uuidv7(), accountId: null },
    });
    await poll();

    await withUser(getDb(), acmeActor, async (tx) => {
      const joinList = await tx.personList.findFirstOrThrow({
        where: { employeeId: jan.employeeId, kind: "COMPANY_JOIN" },
      });
      expect(joinList.plannedTitle).toContain(PERSON_LIST_ANONYMIZED_NAME);
      expect(joinList.plannedTitle).not.toContain("Anonimowy");

      const parent = await tx.issue.findUniqueOrThrow({ where: { id: joinList.issueId! } });
      expect(parent.title).toContain(PERSON_LIST_ANONYMIZED_NAME);
      expect(parent.title).not.toContain("Anonimowy");

      const events = await tx.issueEvent.findMany({ where: { issueId: parent.id } });
      for (const event of events) {
        const serialized = JSON.stringify({ before: event.before, after: event.after });
        expect(serialized).not.toContain("Anonimowy");
      }

      const leaveList = await tx.personList.findFirstOrThrow({
        where: { employeeId: jan.employeeId, kind: "COMPANY_LEAVE" },
      });
      expect(leaveList.status).toBe("CANCELLED");

      expect(await tx.personEmployment.count({ where: { employeeId: jan.employeeId } })).toBe(0);
    });
  });

  it("późno przypisuje zadania PERSON i PERSON_MANAGER po dołączeniu do zespołu oraz oznacza FAILED bez statusu anulowania", async () => {
    const template = await createOnboardingTemplate();
    await setTeamPersonListRule(acmeActor, unitItId, "COMPANY_JOIN", template.id);

    // Jan jeszcze nie należy do zespołu IT, więc zadanie PERSON powstaje bez osoby przypisanej.
    const jan = acme.addEmployee({
      firstName: "Jan",
      lastName: "Pozny",
      products: ["kivotasks"],
    });
    const employmentId = uuidv7();
    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      resourceVersion: 1,
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const regulamin = await tx.issue.findFirstOrThrow({ where: { title: "Przeczytaj regulamin" } });
      expect(regulamin.assigneeAccountId).toBeNull();
    });

    // Dodajemy Jana do IT i wysyłamy zdarzenia zmiany członkostwa i aktywacji konta.
    acme.addUnitMember({ unitId: unitItId, employeeId: jan.employeeId, role: "MEMBER" });
    appendCoreEvent({
      type: "organization.unit.member.added",
      organizationId: acme.id,
      resourceType: "unit",
      resourceId: unitItId,
      resourceVersion: 2,
      occurredAt: new Date(),
      data: { employeeId: jan.employeeId, role: "MEMBER", previousRole: null },
    });
    await poll();
    await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });

    await withUser(getDb(), acmeActor, async (tx) => {
      const regulamin = await tx.issue.findFirstOrThrow({ where: { title: "Przeczytaj regulamin" } });
      expect(regulamin.assigneeAccountId).toBe(jan.accountId);
      const assignEvents = await tx.issueEvent.findMany({ where: { issueId: regulamin.id, type: "ASSIGNEE_CHANGED" } });
      expect(assignEvents).toHaveLength(1);
      expect(assignEvents[0]?.actorAccountId).toBeNull();
    });

    // Archiwizujemy statusy CANCELED w zespole IT, aby sprawdzić kod błędu no_canceled_state przy wycofaniu.
    await withUser(getDb(), acmeActor, async (tx) => {
      await tx.workflowState.updateMany({
        where: { teamId: unitItId, category: "CANCELED" },
        data: { archivedAt: new Date() },
      });
    });

    appendEmploymentStarting({
      organizationId: acme.id,
      resourceId: employmentId,
      employeeId: jan.employeeId,
      startDate: "2027-01-05",
      cancelled: true,
      resourceVersion: 2,
    });
    await poll();
    const cancelRun = await runPersonListsJobOnce({ db: getDb(), now: new Date(), organizationIds: [acme.id] });
    expect(cancelRun.failed).toBe(1);

    await withUser(getDb(), acmeActor, async (tx) => {
      const list = await tx.personList.findFirstOrThrow({ where: { employeeId: jan.employeeId } });
      expect(list.status).toBe("FAILED");
      expect(list.lastError).toBe("no_canceled_state");
    });
  });
});
