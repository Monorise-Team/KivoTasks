/**
 * K-26 (ADR-0120): usunięcie danych osoby po zdarzeniu z Core i potwierdzenie w Core. Prawdziwy PostgreSQL z RLS
 * i atrapa Core. Jan odchodzi z Acme, a Anna zostaje i ma takie same dane.
 */
import { hirahrAbsenceApproved, hirahrEmploymentStarting, uuidv7 } from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import { createKivoTasksPersonRemovals, createPersonRemovalStore } from "@/server/person-removals";

const FAKE_CORE_URL = "http://core.person-removals.test";
const CLIENT = { clientId: "kivotasks-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const at = (value: string) => new Date(`${value}Z`);

interface Person extends Actor {
  employeeId: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let teamId: string;
let anna: Person;
let jan: Person;
let issueId: string;
let projectId: string;
let installationId: string;

const addPerson = (firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = acme.addEmployee({
    firstName,
    lastName,
    products: ["kivotasks"],
    unitIds: [teamId],
  });
  return { organizationId: acme.id, accountId, employeeId };
};

/** Komentarz osoby, czas pracy z notatką, licznik i wszystko, co KivoTasks trzyma tylko dla niej. */
async function addRecords(person: Person, slackUserId: string) {
  const { organizationId, accountId, employeeId } = person;
  await withUser(getDb(), person, async (tx) => {
    await tx.issueComment.create({
      data: { id: uuidv7(), organizationId, teamId, issueId, authorAccountId: accountId, body: "Sprawdzone" },
    });
    await tx.issueTimeEntry.create({
      data: {
        id: uuidv7(),
        organizationId,
        issueId,
        accountId,
        employeeId,
        workDate: at("2026-12-21T00:00:00"),
        minutes: 90,
        note: "Po wizycie u lekarza",
        source: "MANUAL",
      },
    });
    await tx.issueTimer.create({
      data: { organizationId, accountId, employeeId, issueId, startedAt: at("2026-12-22T08:00:00") },
    });
    await tx.issueSubscriber.upsert({
      where: { issueId_accountId: { issueId, accountId } },
      create: { organizationId, issueId, accountId },
      update: {},
    });
    await tx.inboxItem.create({
      data: { id: uuidv7(), organizationId, recipientAccountId: accountId, kind: "ASSIGNED", issueId },
    });
    await tx.projectMember.create({ data: { organizationId, projectId, accountId } });
    await tx.slackUserLink.create({
      data: { organizationId, installationId, slackUserId, slackUserName: slackUserId, accountId },
    });
    for (const viewTeamId of [null, teamId]) {
      await tx.savedView.create({
        data: { id: uuidv7(), organizationId, ownerAccountId: accountId, teamId: viewTeamId, name: "Pilne" },
      });
    }
    await tx.employeeAbsence.create({
      data: {
        organizationId,
        resourceId: uuidv7(),
        employeeId,
        startDate: at("2027-01-07T00:00:00"),
        endDate: at("2027-01-08T00:00:00"),
        resourceVersion: 1,
      },
    });
  });
  await getDb().session.create({
    data: { id: uuidv7(), accountId, organizationId, expiresAt: at("2027-01-01T00:00:00"), data: "zaszyfrowane" },
  });
}

async function recordsOf({ accountId, employeeId }: Person) {
  const own = { where: { accountId } };
  return {
    ...(await withUser(getDb(), anna, async (tx) => ({
      comments: await tx.issueComment.count({ where: { authorAccountId: accountId } }),
      time: await tx.issueTimeEntry.findMany({ where: { employeeId }, select: { minutes: true, note: true } }),
      sharedViews: await tx.savedView.count({ where: { ownerAccountId: accountId, teamId: { not: null } } }),
      personalViews: await tx.savedView.count({ where: { ownerAccountId: accountId, teamId: null } }),
      timers: await tx.issueTimer.count(own),
      subscriptions: await tx.issueSubscriber.count(own),
      inbox: await tx.inboxItem.count({ where: { recipientAccountId: accountId } }),
      projects: await tx.projectMember.count(own),
      slack: await tx.slackUserLink.count(own),
      absences: await tx.employeeAbsence.count({ where: { employeeId } }),
      employments: await tx.personEmployment.count({ where: { employeeId } }),
    }))),
    sessions: await getDb().session.count(own),
  };
}

const GONE = {
  personalViews: 0,
  timers: 0,
  subscriptions: 0,
  inbox: 0,
  projects: 0,
  slack: 0,
  absences: 0,
  employments: 0,
  sessions: 0,
};

/** Core usuwa dane osoby, a KivoTasks odbiera zdarzenie z kanału. */
async function removeInCore(person: Person) {
  const request = fakeCore.anonymizeEmployee(acme.id, person.employeeId);
  const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "kivotasks" }, query: {} });
  const event = page.items.find(
    (item) => item.type === "organization.employee.anonymized" && item.resourceId === person.employeeId,
  );
  if (!event) throw new Error("Atrapa Core nie wysłała zdarzenia");
  const consumer = createCoreEventConsumer(getDb());
  await consumer.handle(event);
  return { request, repeat: () => consumer.handle(event) };
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    now: () => at("2026-12-22T10:00:00"),
    products: [
      { key: "kivotasks", ...CLIENT, scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_DATA_REQUESTS_WRITE_SCOPE] },
    ],
  });
});

beforeEach(async () => {
  fakeCore.reset();
  fakeCore.resetEvents();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  setCoreRetryForTests(false);
  resetMachineCoreTokenCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  teamId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  anna = addPerson("Anna", "Nowak");
  jan = addPerson("Jan", "Kowalski");
  await prismaIssuesStore.createTeamWithDefaultStates(anna, { id: teamId, key: "MAG", name: "Magazyn" });
  const issue = await prismaIssuesStore.createIssue(anna, {
    teamId,
    title: "Przegląd regałów",
    description: null,
    priority: 2,
    assigneeAccountId: jan.accountId,
    creatorAccountId: anna.accountId,
    labelIds: [],
    dueDate: null,
    estimate: null,
    parentId: null,
  });
  issueId = issue.id;
  projectId = uuidv7();
  installationId = uuidv7();
  const { organizationId, accountId } = anna;
  await withUser(getDb(), anna, async (tx) => {
    await tx.project.create({
      data: { id: projectId, organizationId, name: "Nowy magazyn", color: "blue", creatorAccountId: accountId },
    });
    await tx.slackInstallation.create({
      data: {
        id: installationId,
        organizationId,
        slackTeamId: `T${installationId.replaceAll("-", "").slice(-20).toUpperCase()}`,
        teamName: "Acme",
        botUserId: "U0BOT0001",
        scopes: "commands",
        botTokenEncrypted: "v1.k1.test.test.test",
        connectedByAccountId: accountId,
      },
    });
  });
});

afterEach(async () => {
  const db = getDb();
  await withUser(db, anna, async (tx) => {
    await tx.savedView.deleteMany({});
    await tx.employeeAbsence.deleteMany({});
    await tx.slackInstallation.deleteMany({});
    await tx.issue.deleteMany({});
    await tx.project.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await db.session.deleteMany({ where: { organizationId: acme.id } });
  await db.teamOrganization.deleteMany({ where: { organizationId: acme.id } });
  // Zlecenie z testu nie może czekać w bazie na pętlę innego testu
  await db.personRemoval.updateMany({ where: { organizationId: acme.id }, data: { confirmedAt: new Date() } });
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Usunięcie danych osoby", () => {
  it("usuwa dane osoby i nazwisko ze wzmianek, a jej pracę i dane innych zostawia", async () => {
    await addRecords(jan, "U0JAN");
    await addRecords(anna, "U0ANNA");
    const mention = (name: string, { accountId }: Person) => `@[${name}](${accountId})`;
    const commentId = uuidv7();
    await withUser(getDb(), anna, (tx) =>
      tx.issueComment.create({
        data: {
          id: commentId,
          organizationId: acme.id,
          teamId,
          issueId,
          authorAccountId: anna.accountId,
          body: `${mention("Jan Kowalski", jan)} i ${mention("Anna Nowak", anna)}, a potem ${mention("Jan Kowalski", jan)}`,
        },
      }),
    );
    const annaBefore = await recordsOf(anna);

    const { request, repeat } = await removeInCore(jan);
    await repeat();

    expect(await recordsOf(jan)).toEqual({
      ...GONE,
      comments: 1,
      sharedViews: 1,
      time: [{ minutes: 90, note: null }],
    });
    expect(await recordsOf(anna)).toEqual(annaBefore);
    const { body, assignee } = await withUser(getDb(), anna, async (tx) => ({
      body: (await tx.issueComment.findUniqueOrThrow({ where: { id: commentId } })).body,
      assignee: (await tx.issue.findUniqueOrThrow({ where: { id: issueId } })).assigneeAccountId,
    }));
    const removed = mention("Usunięta osoba", jan);
    expect(body).toBe(`${removed} i ${mention("Anna Nowak", anna)}, a potem ${removed}`);
    expect(assignee).toBe(jan.accountId);

    await createKivoTasksPersonRemovals(getDb()).runOnce();
    expect(fakeCore.dataRequests(acme.id).find(({ id }) => id === request.id)?.products[0]).toMatchObject({
      product: "kivotasks",
      retention: null,
    });
    const waiting = await createPersonRemovalStore(getDb()).listUnconfirmed();
    expect(waiting.some(({ requestId }) => requestId === request.id)).toBe(false);
  });

  it("spóźnione zdarzenia z HiraHR nie przywracają danych", async () => {
    await removeInCore(jan);
    const consumer = createCoreEventConsumer(getDb());
    const envelope = { source: "hirahr", organizationId: acme.id, resourceVersion: 1 } as const;
    await consumer.handle(
      hirahrAbsenceApproved.create({
        ...envelope,
        resourceType: "absence",
        resourceId: uuidv7(),
        data: { employeeId: jan.employeeId, startDate: "2027-01-07", endDate: "2027-01-08" },
      }),
    );
    await consumer.handle(
      hirahrEmploymentStarting.create({
        ...envelope,
        resourceType: "employment",
        resourceId: uuidv7(),
        data: { employeeId: jan.employeeId, startDate: "2027-01-04", cancelled: false },
      }),
    );
    expect(await recordsOf(jan)).toMatchObject(GONE);
  });
});
