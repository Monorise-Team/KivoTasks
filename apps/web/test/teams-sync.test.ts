/**
 * Testy integracyjne K-12 (ADR-0105): zdarzenia `organization.unit.*` z kanału Core (`createFakeCore` +
 * `appendEvent`) zmieniają nazwę i archiwizację zespołu KivoTasks w prawdziwej bazie PostgreSQL, w kolejności
 * wersji jednostki.
 *
 * Wymaga uruchomionej bazy testowej PostgreSQL (`pnpm db:up && pnpm db:migrate`).
 */
import { coreEvents, uuidv7, type EventEnvelope } from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

const FAKE_CORE_URL = "http://core.teams-sync.test";
// Własny wiersz kursora: pliki testów działają równolegle na jednej bazie, każdy z własną atrapą Core
const FEED_CURSOR_ID = "test-teams-sync";
const CLIENT_ID = "kivotasks-web";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let actor: Actor;
let teamId: string;
let eventIds: string[] = [];

function definition(type: string) {
  const found = coreEvents.definitions.find((item) => item.type === type);
  if (!found) throw new Error(`Brak definicji ${type}`);
  return found;
}

function appendUnitEvent(
  type: "organization.unit.updated" | "organization.unit.archived" | "organization.unit.created",
  unitId: string,
  resourceVersion: number,
  data: { name: string; status: "ACTIVE" | "ARCHIVED" },
) {
  const envelope = definition(type).create({
    source: "core",
    organizationId: acme.id,
    resourceType: "unit",
    resourceId: unitId,
    resourceVersion,
    data: { name: data.name, type: "TEAM", parentId: null, status: data.status },
  } as never) as EventEnvelope;
  eventIds.push(envelope.id);
  fakeCore.appendEvent(envelope);
}

async function readTeam() {
  return withUser(getDb(), actor, (tx) =>
    tx.team.findUniqueOrThrow({ where: { id: teamId }, select: { name: true, archivedAt: true, coreVersion: true } }),
  );
}

async function poll() {
  return createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID }).runOnce();
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "kivotasks",
        clientId: CLIENT_ID,
        clientSecret: "sekret-klienta-tylko-do-testow",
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
  teamId = acme.addUnit({ name: "Magazyn Kraków", type: "TEAM" }).id;
  const role = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
  });
  const anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["kivotasks"], unitIds: [teamId] });
  acme.assignRole({ accountId: anna.accountId, roleId: role.id, scope: { type: "ORGANIZATION" } });
  actor = { organizationId: acme.id, accountId: anna.accountId };
  await prismaIssuesStore.createTeamWithDefaultStates(actor, { id: teamId, key: "MAG", name: "Magazyn Kraków" });

  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
});

afterEach(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await withUser(getDb(), actor, async (tx) => {
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  if (eventIds.length > 0) {
    await getDb().processedEvent.deleteMany({ where: { consumer: "kivotasks", eventId: { in: eventIds } } });
  }
  await getDb().eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });
  eventIds = [];
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("integracja K-12: zespoły KivoTasks śledzą jednostki Core", () => {
  it("zmienia nazwę zespołu, archiwizuje go i przywraca według zdarzeń jednostki", async () => {
    appendUnitEvent("organization.unit.updated", teamId, 2, { name: "Magazyn Nowa Huta", status: "ACTIVE" });
    await poll();
    expect(await readTeam()).toEqual({ name: "Magazyn Nowa Huta", archivedAt: null, coreVersion: 2 });

    appendUnitEvent("organization.unit.archived", teamId, 3, { name: "Magazyn Nowa Huta", status: "ARCHIVED" });
    await poll();
    const archived = await readTeam();
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.coreVersion).toBe(3);

    appendUnitEvent("organization.unit.updated", teamId, 4, { name: "Magazyn Nowa Huta", status: "ACTIVE" });
    await poll();
    expect(await readTeam()).toMatchObject({ archivedAt: null, coreVersion: 4 });
  });

  it("ignoruje starszą wersję jednostki i jednostki bez zespołu", async () => {
    appendUnitEvent("organization.unit.updated", teamId, 5, { name: "Magazyn Główny", status: "ACTIVE" });
    appendUnitEvent("organization.unit.updated", teamId, 4, { name: "Stara nazwa", status: "ACTIVE" });
    appendUnitEvent("organization.unit.created", uuidv7(), 1, { name: "Dział bez zespołu", status: "ACTIVE" });
    const summary = await poll();
    expect(summary).toMatchObject({ processed: 3, caughtUp: true });
    expect(await readTeam()).toEqual({ name: "Magazyn Główny", archivedAt: null, coreVersion: 5 });
  });
});
