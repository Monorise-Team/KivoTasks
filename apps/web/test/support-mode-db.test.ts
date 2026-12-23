/**
 * Tryb wsparcia (ADR-0119): operator Monorise ogląda dane firmy za zgodą Ownera. Pełna droga na prawdziwych trasach:
 * logowanie, sesja w PostgreSQL, odczyt z wpisem w dzienniku firmy i odmowa każdej zmiany. Core udaje `createFakeCore`.
 */
import { checkSupportMode, createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { uuidv7, withUser, type Actor } from "@kivotasks/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as callback from "@/app/api/auth/callback/route";
import * as signIn from "@/app/api/auth/sign-in/route";
import { config } from "@/server/config";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_MACHINE_SCOPES,
  CORE_PERMISSIONS_REGISTER_SCOPE,
  CORE_RESOURCE_ROLES_WRITE_SCOPE,
} from "@/server/core-machine";
import { registerWithCore } from "@/server/core-registration";
import { deleteCompanyData } from "@/server/data-deletions";
import { getDb } from "@/server/db";
import { invalidatePermissionCache } from "@/server/permissions";
import { ROUTE_LIST, ROUTES, SUPPORT_ROUTES } from "@/server/routes";
import { CONTRACT_ROUTES, dispatchNextRoute } from "./helpers/api-routes";

// Plików operator nie pobiera, więc test nie potrzebuje magazynu S3 także przy sprzątaniu
vi.mock("@/server/file-storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deleteObjectsByPrefix: async () => {},
}));

const API = "http://kivo.localhost:3500";
const FAKE_CORE_URL = "http://core.support.test";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let jan: Actor & { employeeId: string };
let ids: Record<string, string>;
let personalViewId: string;
/** Firmy z tych testów, także założone przez `checkSupportMode`, żeby usunąć tylko ich sesje. */
let organizationSpy: MockInstance<FakeCore["organization"]>;

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

async function handler(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/auth/sign-in") return signIn.GET(request);
  if (pathname === "/api/auth/callback") return callback.GET(request);
  return dispatchNextRoute(request);
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

/** Zwykłe logowanie produktu, które w Core kończy operator z ważnym wejściem. */
async function signInAsOperator(entryId: string): Promise<string> {
  const started = await handler(new Request(`${API}/api/auth/sign-in`));
  const callbackUrl = fakeCore.approveSupportSignIn(entryId, started.headers.get("location") ?? "");
  return cookiesOf(await handler(new Request(callbackUrl, { headers: { cookie: cookiesOf(started) } })));
}

async function enterAsOperator() {
  const grant = fakeCore.grantSupportAccess(acme.id, { products: ["kivotasks"], durationHours: 48 });
  const entry = fakeCore.enterSupport(grant.id, { product: "kivotasks" });
  const cookie = await signInAsOperator(entry.id);
  const { origin, host } = new URL(config.appUrl);
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`${origin}${path}`, {
        method,
        headers: { cookie, origin, host, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
    const { data, error } = (await response.json()) as { data: any; error: any };
    return { status: response.status, data, error };
  };
  return { grant, entry, send };
}

/** Zespół Magazyn z zadaniem Jana, projektem, cyklem, widokami, szablonem i czasem pracy. */
async function addMagazyn(): Promise<void> {
  const { organizationId, accountId, employeeId } = jan;
  const teamId = acme.addUnit({ name: "Magazyn" }).id;
  ids = {
    teamId,
    stateId: uuidv7(),
    labelId: uuidv7(),
    projectId: uuidv7(),
    initiativeId: uuidv7(),
    cycleId: uuidv7(),
    issueId: uuidv7(),
    attachmentId: uuidv7(),
    templateId: uuidv7(),
    viewId: uuidv7(),
  };
  personalViewId = uuidv7();
  const { stateId, labelId, projectId, initiativeId, cycleId, issueId, attachmentId, templateId, viewId } =
    ids as Record<string, string> & Record<"stateId" | "labelId", string>;
  await withUser(getDb(), jan, async (tx) => {
    await tx.team.create({
      data: { id: teamId, organizationId, key: "MAG", name: "Magazyn", cyclesEnabled: true, triageEnabled: true },
    });
    await tx.workflowState.create({
      data: { id: stateId, organizationId, teamId, name: "W toku", category: "STARTED", color: "blue", position: 0 },
    });
    await tx.label.create({ data: { id: labelId, organizationId, teamId, name: "Pilne", color: "red" } });
    await tx.project.create({
      data: { id: projectId!, organizationId, name: "Inwentaryzacja", color: "blue", creatorAccountId: accountId },
    });
    await tx.projectTeam.create({ data: { organizationId, projectId: projectId!, teamId } });
    await tx.projectMember.create({ data: { organizationId, projectId: projectId!, accountId } });
    await tx.projectUpdate.create({
      data: {
        id: uuidv7(),
        organizationId,
        projectId: projectId!,
        authorAccountId: accountId,
        health: "ON_TRACK",
        body: "Zgodnie z planem",
      },
    });
    await tx.initiative.create({
      data: { id: initiativeId!, organizationId, name: "Nowy magazyn", creatorAccountId: accountId },
    });
    await tx.initiativeProject.create({
      data: { organizationId, initiativeId: initiativeId!, projectId: projectId! },
    });
    await tx.cycle.create({
      data: {
        id: cycleId!,
        organizationId,
        teamId,
        number: 1,
        startsOn: day("2026-12-14"),
        endsOn: day("2026-12-27"),
      },
    });
    await tx.issue.create({
      data: {
        id: issueId!,
        organizationId,
        teamId,
        number: 1,
        title: "Policzyć regał A",
        stateId,
        priority: 2,
        assigneeAccountId: accountId,
        creatorAccountId: accountId,
        projectId,
        cycleId,
      },
    });
    await tx.issueLabel.create({ data: { issueId: issueId!, labelId, organizationId, teamId } });
    await tx.issueComment.create({
      data: { id: uuidv7(), organizationId, teamId, issueId: issueId!, authorAccountId: accountId, body: "Zaczynam" },
    });
    await tx.issueEvent.create({
      data: {
        id: uuidv7(),
        organizationId,
        teamId,
        issueId: issueId!,
        actorAccountId: accountId,
        type: "CREATED",
        after: { title: "Policzyć regał A" },
      },
    });
    await tx.issueAttachment.create({
      data: {
        id: attachmentId!,
        organizationId,
        teamId,
        issueId: issueId!,
        uploaderAccountId: accountId,
        fileName: "spis.txt",
        contentType: "application/octet-stream",
        sizeBytes: 5,
        sha256: "a".repeat(64),
        storageKey: `organizations/${organizationId}/spis.txt`,
      },
    });
    await tx.savedView.create({
      data: { id: viewId!, organizationId, ownerAccountId: accountId, teamId, name: "Pilne", filters: { teamId } },
    });
    await tx.savedView.create({
      data: { id: personalViewId, organizationId, ownerAccountId: accountId, name: "Tylko moje", filters: {} },
    });
    await tx.issueTemplate.create({
      data: { id: templateId!, organizationId, teamId, name: "Dostawa", stateId, createdByAccountId: accountId },
    });
    await tx.issueTimeEntry.create({
      data: {
        id: uuidv7(),
        organizationId,
        issueId: issueId!,
        accountId,
        employeeId,
        workDate: day("2026-12-21"),
        minutes: 90,
        source: "MANUAL",
      },
    });
  });
}

const CLOSED_ROUTES = ROUTE_LIST.filter((route) => route.method === "GET" && !SUPPORT_ROUTES.includes(route));

const isClosed = (path: string) =>
  CLOSED_ROUTES.some((route) => new RegExp(`^${route.path.replace(/\{\w+\}/g, "[^/]+")}(\\?|$)`).test(path));

/** Wymagane parametry zapytania tras, które bez nich odpowiadają 422. */
const QUERY: Readonly<Record<string, () => string>> = {
  [ROUTES.searchIssues.path]: () => "?q=reg",
  [ROUTES.getCompanyDaysOff.path]: () => "?year=2026",
  [ROUTES.getIssueInsights.path]: () => `?teamId=${ids.teamId}`,
};

const urlOf = (path: string) =>
  path.replace(/\{(\w+)\}/g, (_match, name: string) => ids[name] ?? `brak-${name}`) + (QUERY[path]?.() ?? "");

beforeAll(async () => {
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.KIVOTASKS_CORE_JWKS;
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "kivotasks",
        clientId: "kivotasks-web",
        clientSecret: CLIENT_SECRET,
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_AUDIT_WRITE_SCOPE,
          CORE_RESOURCE_ROLES_WRITE_SCOPE,
          ...CORE_MACHINE_SCOPES.split(" "),
        ],
      },
    ],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
  // Prawdziwy manifest: operator dostaje tylko uprawnienia z `support: true`
  await registerWithCore({
    coreAuthUrl: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    clientId: "kivotasks-web",
    clientSecret: CLIENT_SECRET,
    fetch: fakeCore.fetch,
  });
  organizationSpy = vi.spyOn(fakeCore, "organization");

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  acme.addEmployee({ firstName: "Anna", lastName: "Nowak", isOwner: true, products: ["kivotasks"] });
  const { accountId, employeeId } = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["kivotasks"],
  });
  jan = { organizationId: acme.id, accountId, employeeId };
  await addMagazyn();
});

beforeEach(() => {
  // Jedna awaria dziennika ma dojść do produktu, a nie zniknąć w ponowieniu
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
});

afterAll(async () => {
  await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
  const organizationIds = organizationSpy.mock.results.map(({ value }) => (value as FakeOrganizationBuilder).id);
  await getDb().session.deleteMany({ where: { organizationId: { in: organizationIds } } });
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

describe("tryb wsparcia w KivoTasks", () => {
  it("spełnia kontrakt: sam odczyt, dziennik przed danymi i odmowa tokenu w nagłówku", async () => {
    const result = await checkSupportMode({
      productKey: "kivotasks",
      audience: API,
      baseUrl: API,
      fakeCore,
      handler,
      // Zamknięte odczyty odpowiadają 403 bez wpisu w dzienniku; sprawdza je osobny test niżej
      routes: CONTRACT_ROUTES.filter(({ method, path }) => method !== "GET" || !isClosed(path)),
      support: { skip: [ROUTES.getMe.path] },
    });
    expect(result).toEqual({ passed: true, violations: [] });
  });

  it("`/me` pokazuje firmę, termin i sam podgląd", async () => {
    const { entry, send } = await enterAsOperator();
    const { status, data } = await send("GET", ROUTES.getMe.path);
    expect(status).toBe(200);
    // Zgoda trwa 48 godzin, ale jedno wejście kończy się po 12 godzinach. Token zna termin co do sekundy
    const accessUntil = Date.parse(entry.enteredAt) + 12 * 60 * 60_000;
    const expiresAt = new Date(Math.floor(accessUntil / 1000) * 1000).toISOString();
    expect(data).toMatchObject({
      account: { email: null },
      employee: { fullName: "Zespół Monorise" },
      organization: { id: acme.id, name: "Acme" },
      apps: { products: [], portal: false },
      support: { expiresAt },
      capabilities: {
        hasProductAccess: true,
        readIssues: true,
        writeIssues: false,
        commentIssues: false,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: false,
      },
    });
  });

  it("otwiera każdy widok z katalogu bez zapisu w bazie, a Owner widzi go w dzienniku firmy", async () => {
    const { grant, send } = await enterAsOperator();
    const views = SUPPORT_ROUTES.filter(
      ({ method, path }) => method === "GET" && path !== ROUTES.getMe.path && path !== ROUTES.getHealth.path,
    );
    const answers: string[] = [];
    for (const { path } of views) {
      const { status, error } = await send("GET", urlOf(path));
      answers.push(`${status} ${path}${error ? ` ${error.message}` : ""}`);
    }
    expect(answers).toEqual(views.map(({ path }) => `200 ${path}`));

    const entries = fakeCore.auditEntries().filter(({ supportAccessGrantId }) => supportAccessGrantId === grant.id);
    expect(entries.map(({ actorType, resourceId }) => `${actorType} ${resourceId}`)).toEqual(
      views.map(({ path }) => `OPERATOR ${path}`),
    );
    expect(entries.at(-1)?.action).toBe("kivotasks.support.viewed");
  });

  it("pokazuje zadanie i czas Jana, a z widoków tylko udostępnione zespołowi", async () => {
    const { send } = await enterAsOperator();
    const issue = await send("GET", "/api/v1/issues/MAG-1");
    expect(issue.data).toMatchObject({ title: "Policzyć regał A", assigneeAccountId: jan.accountId });
    const time = await send("GET", `/api/v1/issues/${ids.issueId}/time`);
    expect(time.data).toMatchObject({ canLog: false });
    expect(JSON.stringify(time.data)).toContain("Jan Kowalski");
    const views = await send("GET", "/api/v1/views");
    expect(views.data.views.map(({ id }: { id: string }) => id)).toEqual([ids.viewId]);
    expect((await send("GET", `/api/v1/views/${personalViewId}`)).status).toBe(404);
  });

  it("nie daje widoków osobistych, plików ani wyboru osób i kanałów", async () => {
    const { grant, send } = await enterAsOperator();
    expect(CLOSED_ROUTES).toContain(ROUTES.getAttachmentContent);
    for (const { path } of CLOSED_ROUTES) {
      const { status, error } = await send("GET", urlOf(path));
      expect({ path, status, message: error?.message }).toEqual({
        path,
        status: 403,
        message: "Ten widok nie jest dostępny w trybie wsparcia",
      });
    }
    const entries = fakeCore.auditEntries().filter(({ supportAccessGrantId }) => supportAccessGrantId === grant.id);
    expect(entries).toEqual([]);
  });

  it("odmawia zmian z powodem, a po odwołaniu zgody nie zaczyna nowej sesji", async () => {
    const { grant, entry, send } = await enterAsOperator();
    const change = await send("PATCH", `/api/v1/issues/${ids.issueId}`, { title: "Zmienione" });
    expect(change).toMatchObject({ status: 403, error: { message: "Tryb wsparcia pozwala tylko oglądać dane" } });

    fakeCore.revokeSupportAccess(grant.id);
    expect(await signInAsOperator(entry.id)).toBe("");
  });
});
