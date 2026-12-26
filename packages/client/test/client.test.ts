import { describe, expect, it } from "vitest";
import { ApiError, attachmentContentUrl, createClient, type Me } from "../src/index.js";

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}) {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    if (status === 204) {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

const SAMPLE_ME: Me = {
  account: { id: "acc-1", email: "anna@acme.test" },
  employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak", fullName: "Anna Nowak", jobTitle: null },
  organization: { id: "org-1", name: "Acme" },
  apps: { products: ["kivotasks"], portal: false },
  support: null,
  capabilities: {
    hasProductAccess: true,
    readIssues: true,
    writeIssues: true,
    commentIssues: true,
    manageTeams: false,
    createTeams: false,
    manageProjects: false,
    manageInitiatives: false,
    manageIntegrations: false,
  },
};

describe("klient API KivoTasks", () => {
  it("w przeglądarce dokleja /api/v1 i wysyła ciasteczko sesji bez nagłówka Authorization", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({ fetch: fakeFetch(200, { data: SAMPLE_ME, meta: {}, error: null }, seen) });
    expect(await client.session.me()).toEqual(SAMPLE_ME);
    expect(seen.url).toBe("/api/v1/me");
    expect(seen.init?.credentials).toBe("same-origin");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("przy podanym getToken wysyła nagłówek Authorization i pomija ciasteczka", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://kivo.monorise.studio",
      getToken: () => "tajny-token",
      fetch: fakeFetch(200, { data: SAMPLE_ME, meta: {}, error: null }, seen),
    });
    expect(await client.session.me()).toEqual(SAMPLE_ME);
    expect(seen.url).toBe("https://kivo.monorise.studio/api/v1/me");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBe("Bearer tajny-token");
    expect(seen.init?.credentials).toBe("omit");
  });

  it("aplikacja na telefon podaje swoją wersję i pyta o możliwości osoby", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://kivo.monorise.studio",
      getToken: () => "tajny-token",
      mobileVersion: "1.2.0",
      fetch: fakeFetch(200, { data: SAMPLE_ME.capabilities, meta: {}, error: null }, seen),
    });
    expect(await client.session.capabilities()).toEqual(SAMPLE_ME.capabilities);
    expect(seen.url).toBe("https://kivo.monorise.studio/api/v1/me/capabilities");
    expect((seen.init?.headers as Record<string, string>)["X-Monorise-Client"]).toBe("kivotasks-mobile/1.2.0");
  });

  it("wylogowanie wysyła POST /api/auth/sign-out z ciasteczkiem i bez śledzenia przekierowań", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://kivotasks.monorise.studio",
      fetch: fakeFetch(302, null, seen),
    });
    await client.session.signOut();
    expect(seen.url).toBe("https://kivotasks.monorise.studio/api/auth/sign-out");
    expect(seen.init?.method).toBe("POST");
    expect(seen.init?.credentials).toBe("same-origin");
    expect(seen.init?.redirect).toBe("manual");
  });

  it("obsługuje zespoły, statusy, etykiety, zadania ze stronicowaniem kursorowym, 204 i wyszukiwanie", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const teamClient = createClient({
      fetch: fakeFetch(201, { data: { id: "u-1", key: "MAG", name: "Magazyn" }, meta: {}, error: null }, seen),
    });
    await teamClient.teams.create({ unitId: "019a0000-0000-7000-8000-000000000001", key: "MAG" });
    expect(seen.url).toBe("/api/v1/teams");
    expect(seen.init?.method).toBe("POST");

    const listClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: [{ id: "i-1", identifier: "MAG-1", title: "Test" }],
          meta: { requestId: "req_1", nextCursor: "abc123" },
          error: null,
        },
        seen,
      ),
    });
    const page = await listClient.issues.list({
      teamId: "019a0000-0000-7000-8000-000000000001",
      assignee: "me",
      priority: 1,
      includeCompleted: true,
      sort: "priority",
      limit: 20,
      cursor: "prev",
    });
    expect(page).toEqual({
      items: [{ id: "i-1", identifier: "MAG-1", title: "Test" }],
      nextCursor: "abc123",
    });
    expect(seen.url).toBe(
      "/api/v1/issues?teamId=019a0000-0000-7000-8000-000000000001&assignee=me&priority=1&includeCompleted=true&sort=priority&limit=20&cursor=prev",
    );

    const deleteClient = createClient({ fetch: fakeFetch(204, null, seen) });
    await expect(deleteClient.issues.delete("i-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/issues/i-1");
    expect(seen.init?.method).toBe("DELETE");

    const searchClient = createClient({
      fetch: fakeFetch(200, { data: { issues: [] }, meta: { requestId: "req_2" }, error: null }, seen),
    });
    await expect(searchClient.search.issues("MAG-12")).resolves.toEqual({ issues: [] });
    expect(seen.url).toBe("/api/v1/search?q=MAG-12");

    const calendarClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: {
            year: 2026,
            days: [{ date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" }],
          },
          meta: { requestId: "req_3" },
          error: null,
        },
        seen,
      ),
    });
    await expect(calendarClient.calendar.daysOff(2026)).resolves.toEqual({
      year: 2026,
      days: [{ date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" }],
    });
    expect(seen.url).toBe("/api/v1/calendar/days-off?year=2026");
  });

  it("obsługuje komentarze, reakcje z kodowaniem emoji, aktywność, obserwowanie i skrzynkę powiadomień", async () => {
    const seen: { url?: string; init?: RequestInit } = {};

    const createCommentClient = createClient({
      fetch: fakeFetch(201, { data: { id: "c-1", body: "Hej" }, meta: {}, error: null }, seen),
    });
    await createCommentClient.issues.createComment("i-1", { body: "Hej" });
    expect(seen.url).toBe("/api/v1/issues/i-1/comments");
    expect(seen.init?.method).toBe("POST");

    const reactClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: { commentId: "c-1", reactions: [{ emoji: "👍", count: 1, reactedByMe: true }] },
          meta: {},
          error: null,
        },
        seen,
      ),
    });
    await reactClient.issues.addReaction("i-1", "c-1", "👍");
    expect(seen.url).toBe(`/api/v1/issues/i-1/comments/c-1/reactions/${encodeURIComponent("👍")}`);
    expect(seen.init?.method).toBe("PUT");

    const removeReactClient = createClient({ fetch: fakeFetch(204, null, seen) });
    await expect(removeReactClient.issues.removeReaction("i-1", "c-1", "🚀")).resolves.toBeUndefined();
    expect(seen.url).toBe(`/api/v1/issues/i-1/comments/c-1/reactions/${encodeURIComponent("🚀")}`);
    expect(seen.init?.method).toBe("DELETE");

    const activityClient = createClient({
      fetch: fakeFetch(200, { data: [], meta: { nextCursor: "cur-2" }, error: null }, seen),
    });
    expect(await activityClient.issues.listActivity("i-1", { limit: 25, cursor: "cur-1" })).toEqual({
      items: [],
      nextCursor: "cur-2",
    });
    expect(seen.url).toBe("/api/v1/issues/i-1/activity?limit=25&cursor=cur-1");

    const subClient = createClient({
      fetch: fakeFetch(200, { data: { issueId: "i-1", isSubscribed: true }, meta: {}, error: null }, seen),
    });
    expect(await subClient.issues.subscribe("i-1")).toEqual({ issueId: "i-1", isSubscribed: true });
    expect(seen.url).toBe("/api/v1/issues/i-1/subscription");
    expect(seen.init?.method).toBe("PUT");

    const unsubClient = createClient({ fetch: fakeFetch(204, null, seen) });
    await expect(unsubClient.issues.unsubscribe("i-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/issues/i-1/subscription");
    expect(seen.init?.method).toBe("DELETE");

    const inboxClient = createClient({
      fetch: fakeFetch(200, { data: [], meta: { nextCursor: null }, error: null }, seen),
    });
    await inboxClient.inbox.list({ filter: "unread", limit: 30, cursor: "c0" });
    expect(seen.url).toBe("/api/v1/inbox?filter=unread&limit=30&cursor=c0");

    const unreadClient = createClient({
      fetch: fakeFetch(200, { data: { unreadCount: 4 }, meta: {}, error: null }, seen),
    });
    expect(await unreadClient.inbox.unreadCount()).toEqual({ unreadCount: 4 });
    expect(seen.url).toBe("/api/v1/inbox/unread-count");

    const preferencesClient = createClient({
      fetch: fakeFetch(200, { data: { preferences: [] }, meta: {}, error: null }, seen),
    });
    expect(await preferencesClient.notificationPreferences.list()).toEqual({ preferences: [] });
    expect(seen.url).toBe("/api/v1/me/notification-preferences");
    await preferencesClient.notificationPreferences.update("kivotasks.mentions", { enabled: false });
    expect(seen.url).toBe("/api/v1/me/notification-preferences/kivotasks.mentions");
    expect(seen.init?.method).toBe("PUT");
    expect(seen.init?.body).toBe(JSON.stringify({ enabled: false }));

    const patchInboxClient = createClient({
      fetch: fakeFetch(200, { data: { id: "n-1", readAt: "2026-11-27T04:00:00.000Z" }, meta: {}, error: null }, seen),
    });
    await patchInboxClient.inbox.update("n-1", { read: true });
    expect(seen.url).toBe("/api/v1/inbox/n-1");
    expect(seen.init?.method).toBe("PATCH");

    const readAllClient = createClient({
      fetch: fakeFetch(200, { data: { updatedCount: 4 }, meta: {}, error: null }, seen),
    });
    expect(await readAllClient.inbox.markAllRead()).toEqual({ updatedCount: 4 });
    expect(seen.url).toBe("/api/v1/inbox/read-all");
    expect(seen.init?.method).toBe("POST");
  });

  it("obsługuje załączniki (lista, multipart bez ręcznego Content-Type, pobranie, usunięcie, URL treści) oraz zużycie miejsca", async () => {
    const seen: { url?: string; init?: RequestInit } = {};

    const listClient = createClient({
      fetch: fakeFetch(200, { data: [], meta: { nextCursor: "att-2" }, error: null }, seen),
    });
    expect(await listClient.attachments.list("i-1", { limit: 10, cursor: "att-1" })).toEqual({
      items: [],
      nextCursor: "att-2",
    });
    expect(seen.url).toBe("/api/v1/issues/i-1/attachments?limit=10&cursor=att-1");
    expect(seen.init?.method).toBe("GET");

    const uploadClient = createClient({
      fetch: fakeFetch(201, { data: { id: "att-1", fileName: "zrzut.png" }, meta: {}, error: null }, seen),
    });
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    await uploadClient.attachments.upload("i-1", blob, "zrzut.png");
    expect(seen.url).toBe("/api/v1/issues/i-1/attachments");
    expect(seen.init?.method).toBe("POST");
    expect(seen.init?.body).toBeInstanceOf(FormData);
    expect((seen.init?.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    const sentPart = (seen.init?.body as FormData).get("file");
    expect(sentPart).toBeInstanceOf(File);
    expect((sentPart as File).name).toBe("zrzut.png");

    const getClient = createClient({
      fetch: fakeFetch(200, { data: { id: "att-1" }, meta: {}, error: null }, seen),
    });
    await getClient.attachments.get("att-1");
    expect(seen.url).toBe("/api/v1/attachments/att-1");
    expect(seen.init?.method).toBe("GET");

    const deleteClient = createClient({ fetch: fakeFetch(204, null, seen) });
    await expect(deleteClient.attachments.delete("att-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/attachments/att-1");
    expect(seen.init?.method).toBe("DELETE");

    const storageClient = createClient({
      baseUrl: "https://kivo.monorise.studio",
      fetch: fakeFetch(
        200,
        {
          data: { usedBytes: 100, quotaBytes: 1000, maxFileBytes: 200, usedRatio: 0.1, state: "OK" },
          meta: {},
          error: null,
        },
        seen,
      ),
    });
    expect(await storageClient.storage.get()).toEqual({
      usedBytes: 100,
      quotaBytes: 1000,
      maxFileBytes: 200,
      usedRatio: 0.1,
      state: "OK",
    });
    expect(seen.url).toBe("https://kivo.monorise.studio/api/v1/storage");
    expect(storageClient.attachments.contentUrl("att-1")).toBe(
      "https://kivo.monorise.studio/api/v1/attachments/att-1/content",
    );
    expect(attachmentContentUrl("att-1")).toBe("/api/v1/attachments/att-1/content");
  });

  it("pobiera bajty załącznika z tokenem i wersją aplikacji oraz zamienia błędy na ApiError", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const expected = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const okClient = createClient({
      baseUrl: "https://kivo.monorise.studio",
      getToken: () => "tajny-token",
      mobileVersion: "1.2.0",
      fetch: (async (url: string, init?: RequestInit) => {
        seen.url = url;
        seen.init = init;
        return new Response(expected, { status: 200, headers: { "Content-Type": "image/jpeg" } });
      }) as unknown as typeof fetch,
    });
    const buffer = await okClient.attachments.content("att/1");
    expect(new Uint8Array(buffer)).toEqual(expected);
    expect(seen.url).toBe("https://kivo.monorise.studio/api/v1/attachments/att%2F1/content");
    expect(seen.init?.method).toBe("GET");
    expect(seen.init?.credentials).toBe("omit");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBe("Bearer tajny-token");
    expect((seen.init?.headers as Record<string, string>)["X-Monorise-Client"]).toBe("kivotasks-mobile/1.2.0");
    expect((seen.init?.headers as Record<string, string>).Accept).toBe("*/*");

    const jsonErrorClient = createClient({
      fetch: fakeFetch(404, {
        data: null,
        meta: {},
        error: { code: "NOT_FOUND", message: "Nie znaleziono załącznika", details: [] },
      }),
    });
    await expect(jsonErrorClient.attachments.content("att-missing")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      code: "NOT_FOUND",
      message: "Nie znaleziono załącznika",
    });

    const textErrorClient = createClient({
      fetch: (async () => new Response("Bad Gateway", { status: 502 })) as unknown as typeof fetch,
    });
    const textError = await textErrorClient.attachments.content("att-1").catch((e: unknown) => e);
    expect(textError).toBeInstanceOf(ApiError);
    expect(textError).toMatchObject({ status: 502, code: "INTERNAL_ERROR" });
  });

  it("obsługuje integrację ze Slackiem: przestrzenie, kanał zespołu i połączenia kont", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({ fetch: fakeFetch(204, null, seen) });

    await client.slack.disconnect("inst/1");
    expect(seen.url).toBe("/api/v1/integrations/slack/installations/inst%2F1");
    expect(seen.init?.method).toBe("DELETE");
    await client.slack.removeTeamChannel("team-1");
    expect(seen.url).toBe("/api/v1/teams/team-1/slack");
    await client.slack.removeAccountLink("inst-1");
    expect(seen.url).toBe("/api/v1/me/slack-links/inst-1");

    const channels = { channels: [{ id: "C0MAGAZYN", name: "magazyn", isPrivate: false }] };
    const listing = createClient({ fetch: fakeFetch(200, { data: channels, meta: {}, error: null }, seen) });
    expect(await listing.slack.teamChannels("team-1", "inst 1")).toEqual(channels);
    expect(seen.url).toBe("/api/v1/teams/team-1/slack/channels?installationId=inst%201");

    const preview = { slackTeamName: "Acme", slackUserName: "anna", expiresAt: "2026-12-15T12:10:00.000Z" };
    const linking = createClient({ fetch: fakeFetch(200, { data: preview, meta: {}, error: null }, seen) });
    expect(await linking.slack.previewAccountLink({ token: "abc.def" })).toEqual(preview);
    expect(seen.url).toBe("/api/v1/me/slack-links/preview");
    expect(seen.init?.method).toBe("POST");
    expect(JSON.parse(String(seen.init?.body))).toEqual({ token: "abc.def" });

    await linking.slack.updateTeamChannel("team-1", {
      installationId: "019a0000-0000-7000-8000-000000000301",
      channelId: "C0MAGAZYN",
      events: ["ISSUE_CREATED"],
    });
    expect(seen.url).toBe("/api/v1/teams/team-1/slack");
    expect(seen.init?.method).toBe("PUT");
  });

  it("zamienia błąd API oraz błąd sieci na ApiError z kodem", async () => {
    const productDeniedClient = createClient({
      fetch: fakeFetch(403, {
        data: null,
        meta: { requestId: "req_123" },
        error: {
          code: "PRODUCT_ACCESS_REQUIRED",
          message: "KivoTasks nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.",
          details: [],
        },
      }),
    });
    const denied = await productDeniedClient.session.me().catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ApiError);
    expect(denied).toMatchObject({ code: "PRODUCT_ACCESS_REQUIRED", status: 403 });

    const offlineClient = createClient({
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    const networkError = await offlineClient.session.me().catch((e: unknown) => e);
    expect(networkError).toBeInstanceOf(ApiError);
    expect(networkError).toMatchObject({ code: "INTERNAL_ERROR", status: 0 });
  });

  it("obsługuje projekty, członków, kamienie milowe, aktualizacje oraz filtry projektu na zadaniach", async () => {
    const seen: { url?: string; init?: RequestInit } = {};

    const listClient = createClient({
      fetch: fakeFetch(200, { data: { projects: [] }, meta: { requestId: "req_p1" }, error: null }, seen),
    });
    await expect(
      listClient.projects.list({
        status: "STARTED",
        teamId: "019a0000-0000-7000-8000-000000000001",
        includeArchived: true,
        includeMilestones: true,
      }),
    ).resolves.toEqual({ projects: [] });
    expect(seen.url).toBe(
      "/api/v1/projects?status=STARTED&teamId=019a0000-0000-7000-8000-000000000001&includeArchived=true&includeMilestones=true",
    );

    const createClientInst = createClient({
      fetch: fakeFetch(201, { data: { id: "p-1", name: "Nowy" }, meta: {}, error: null }, seen),
    });
    await createClientInst.projects.create({
      name: "Nowy",
      teamIds: ["019a0000-0000-7000-8000-000000000001"],
    });
    expect(seen.url).toBe("/api/v1/projects");
    expect(seen.init?.method).toBe("POST");

    const getClient = createClient({
      fetch: fakeFetch(200, { data: { id: "p-1", name: "Nowy" }, meta: {}, error: null }, seen),
    });
    await getClient.projects.get("p-1");
    expect(seen.url).toBe("/api/v1/projects/p-1");

    const updateClient = createClient({
      fetch: fakeFetch(200, { data: { id: "p-1", status: "STARTED" }, meta: {}, error: null }, seen),
    });
    await updateClient.projects.update("p-1", { status: "STARTED" });
    expect(seen.url).toBe("/api/v1/projects/p-1");
    expect(seen.init?.method).toBe("PATCH");

    const addMemberClient = createClient({
      fetch: fakeFetch(200, { data: { members: [{ accountId: "a-1", name: "Anna" }] }, meta: {}, error: null }, seen),
    });
    await expect(
      addMemberClient.projects.addMember("p-1", { accountId: "019a0000-0000-7000-8000-000000000002" }),
    ).resolves.toEqual({ members: [{ accountId: "a-1", name: "Anna" }] });
    expect(seen.url).toBe("/api/v1/projects/p-1/members");
    expect(seen.init?.method).toBe("POST");

    const voidClient = createClient({ fetch: fakeFetch(204, null, seen) });
    await expect(voidClient.projects.removeMember("p-1", "a-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/projects/p-1/members/a-1");
    expect(seen.init?.method).toBe("DELETE");

    const milestoneClient = createClient({
      fetch: fakeFetch(201, { data: { id: "m-1", name: "MVP" }, meta: {}, error: null }, seen),
    });
    await milestoneClient.projects.createMilestone("p-1", { name: "MVP" });
    expect(seen.url).toBe("/api/v1/projects/p-1/milestones");
    expect(seen.init?.method).toBe("POST");

    const patchMilestoneClient = createClient({
      fetch: fakeFetch(200, { data: { id: "m-1", name: "MVP 2" }, meta: {}, error: null }, seen),
    });
    await patchMilestoneClient.projects.updateMilestone("p-1", "m-1", { name: "MVP 2" });
    expect(seen.url).toBe("/api/v1/projects/p-1/milestones/m-1");
    expect(seen.init?.method).toBe("PATCH");

    await expect(voidClient.projects.deleteMilestone("p-1", "m-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/projects/p-1/milestones/m-1");
    expect(seen.init?.method).toBe("DELETE");

    const listUpdatesClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: [{ id: "u-1", health: "ON_TRACK", body: "Dobrze" }],
          meta: { requestId: "req_u1", nextCursor: "cur1" },
          error: null,
        },
        seen,
      ),
    });
    await expect(listUpdatesClient.projects.listUpdates("p-1", { limit: 10, cursor: "prev" })).resolves.toEqual({
      items: [{ id: "u-1", health: "ON_TRACK", body: "Dobrze" }],
      nextCursor: "cur1",
    });
    expect(seen.url).toBe("/api/v1/projects/p-1/updates?limit=10&cursor=prev");

    const createUpdateClient = createClient({
      fetch: fakeFetch(201, { data: { id: "u-1", health: "ON_TRACK", body: "OK" }, meta: {}, error: null }, seen),
    });
    await createUpdateClient.projects.createUpdate("p-1", { health: "ON_TRACK", body: "OK" });
    expect(seen.url).toBe("/api/v1/projects/p-1/updates");
    expect(seen.init?.method).toBe("POST");

    const patchUpdateClient = createClient({
      fetch: fakeFetch(200, { data: { id: "u-1", health: "AT_RISK", body: "Uwaga" }, meta: {}, error: null }, seen),
    });
    await patchUpdateClient.projects.updateUpdate("p-1", "u-1", { health: "AT_RISK" });
    expect(seen.url).toBe("/api/v1/projects/p-1/updates/u-1");
    expect(seen.init?.method).toBe("PATCH");

    await expect(voidClient.projects.deleteUpdate("p-1", "u-1")).resolves.toBeUndefined();
    expect(seen.url).toBe("/api/v1/projects/p-1/updates/u-1");
    expect(seen.init?.method).toBe("DELETE");

    const issueFilterClient = createClient({
      fetch: fakeFetch(200, { data: [], meta: { requestId: "req_if", nextCursor: null }, error: null }, seen),
    });
    await issueFilterClient.issues.list({
      projectId: "019a0000-0000-7000-8000-000000000010",
      projectMilestoneId: "none",
      cycleId: "019a0000-0000-7000-8000-000000000020",
    });
    expect(seen.url).toBe(
      "/api/v1/issues?projectId=019a0000-0000-7000-8000-000000000010&projectMilestoneId=none&cycleId=019a0000-0000-7000-8000-000000000020",
    );
  });

  it("obsługuje ustawienia cykli zespołu oraz operacje na cyklach", async () => {
    const seen: { url?: string; init?: RequestInit } = {};

    const getSettingsClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
          meta: { requestId: "req_cs1" },
          error: null,
        },
        seen,
      ),
    });
    await expect(getSettingsClient.cycles.getSettings("t-1")).resolves.toEqual({
      enabled: true,
      durationWeeks: 2,
      startWeekday: 1,
      upcomingCount: 2,
    });
    expect(seen.url).toBe("/api/v1/teams/t-1/cycle-settings");
    expect(seen.init?.method).toBe("GET");

    const putSettingsClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: { enabled: true, durationWeeks: 3, startWeekday: 2, upcomingCount: 4 },
          meta: { requestId: "req_cs2" },
          error: null,
        },
        seen,
      ),
    });
    await putSettingsClient.cycles.updateSettings("t-1", {
      enabled: true,
      durationWeeks: 3,
      startWeekday: 2,
      upcomingCount: 4,
    });
    expect(seen.url).toBe("/api/v1/teams/t-1/cycle-settings");
    expect(seen.init?.method).toBe("PUT");

    const listCyclesClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: [{ id: "c-1", number: 1, status: "COMPLETED" }],
          meta: { requestId: "req_c1", nextCursor: "cur-next" },
          error: null,
        },
        seen,
      ),
    });
    await expect(
      listCyclesClient.cycles.list("t-1", { status: "completed", limit: 10, cursor: "cur-prev" }),
    ).resolves.toEqual({
      items: [{ id: "c-1", number: 1, status: "COMPLETED" }],
      nextCursor: "cur-next",
    });
    expect(seen.url).toBe("/api/v1/teams/t-1/cycles?status=completed&limit=10&cursor=cur-prev");

    const getCycleClient = createClient({
      fetch: fakeFetch(200, { data: { id: "c-1", number: 1 }, meta: {}, error: null }, seen),
    });
    await getCycleClient.cycles.get("c-1");
    expect(seen.url).toBe("/api/v1/cycles/c-1");
    expect(seen.init?.method).toBe("GET");

    const patchCycleClient = createClient({
      fetch: fakeFetch(200, { data: { id: "c-1", number: 1, name: "Sprint świąteczny" }, meta: {}, error: null }, seen),
    });
    await patchCycleClient.cycles.update("c-1", { name: "Sprint świąteczny" });
    expect(seen.url).toBe("/api/v1/cycles/c-1");
    expect(seen.init?.method).toBe("PATCH");
  });

  it("obsługuje odczyt i zmianę reguł list przyjęć i odejść zespołu", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const rulesResponse = {
      rules: [
        { kind: "COMPANY_JOIN", template: null, updatedAt: null, canManage: false },
        {
          kind: "TEAM_JOIN",
          template: { id: "tpl-1", name: "Wdrożenie MAG", subtaskCount: 3 },
          updatedAt: "2026-12-22T10:00:00.000Z",
          canManage: true,
        },
        { kind: "COMPANY_LEAVE", template: null, updatedAt: null, canManage: false },
      ],
    };
    const getClient = createClient({
      fetch: fakeFetch(200, { data: rulesResponse, meta: {}, error: null }, seen),
    });
    expect(await getClient.teams.getPersonListRules("team-1")).toEqual(rulesResponse);
    expect(seen.url).toBe("/api/v1/teams/team-1/person-list-rules");
    expect(seen.init?.method).toBe("GET");

    const updatedRule = {
      kind: "TEAM_JOIN",
      template: null,
      updatedAt: null,
      canManage: true,
    };
    const putClient = createClient({
      fetch: fakeFetch(200, { data: updatedRule, meta: {}, error: null }, seen),
    });
    expect(await putClient.teams.updatePersonListRule("team-1", "TEAM_JOIN", { templateId: null })).toEqual(
      updatedRule,
    );
    expect(seen.url).toBe("/api/v1/teams/team-1/person-list-rules/TEAM_JOIN");
    expect(seen.init?.method).toBe("PUT");
    expect(JSON.parse(seen.init?.body as string)).toEqual({ templateId: null });
  });
});
