import { ApiError } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import {
  APP_PATHS,
  DEFAULT_NO_ACCESS_MESSAGE,
  DEFAULT_NO_ROLE_MESSAGE,
  buildRedirectWithSearchParams,
  canCreateTeams,
  canManageInitiatives,
  canManageIntegrations,
  canManageProjects,
  canManageTeam,
  canReadIssues,
  canWriteIssues,
  findTeamByKey,
  formatApiError,
  isValidTeamKey,
  legacyHashToPath,
  legacySettingsPathToTarget,
  normalizeAppPathname,
  normalizeTeamKeyInput,
  parseAppRoute,
  parseSettingsSection,
  parseViewFromHash,
  resolveAccessDenialMessage,
  resolveSettingsSection,
  sanitizeReturnTo,
  shouldCheckSharedProjectsHomeRedirect,
  suggestTeamKey,
  switchAccountHref,
  teamKeyFromRoute,
  visibleSettingsSections,
} from "@/app/app/app-views";

describe("rozpoznawanie widoku z fragmentu adresu (hash)", () => {
  it("domyślnie i dla nieznanych fragmentów wybiera widok Moje zadania", () => {
    expect(parseViewFromHash("")).toBe("my-issues");
    expect(parseViewFromHash("#moje-zadania")).toBe("my-issues");
    expect(parseViewFromHash("#nieznany")).toBe("my-issues");
  });

  it("rozpoznaje widoki Zespoły i Wygląd niezależnie od wielkości liter", () => {
    expect(parseViewFromHash("#zespoly")).toBe("teams");
    expect(parseViewFromHash("#ZESPOLY")).toBe("teams");
    expect(parseViewFromHash("#wyglad")).toBe("appearance");
    expect(parseViewFromHash(" #WYGLAD ")).toBe("appearance");
  });

  it("przekierowuje starsze fragmenty etapu 0 na nowe ścieżki", () => {
    expect(legacyHashToPath("#zespoly")).toBe("/teams");
    expect(legacyHashToPath("#wyglad")).toBe("/settings/appearance");
    expect(legacyHashToPath("#moje-zadania")).toBe("/my-issues");
    expect(legacyHashToPath("")).toBeNull();
  });
});

describe("rozpoznawanie tras aplikacji i kluczy zespołów", () => {
  it("normalizuje prefiks /app oraz rozpoznaje wszystkie widoki etapu 1b", () => {
    expect(normalizeAppPathname("/app")).toBe("/");
    expect(normalizeAppPathname("/app/teams/MAG/board")).toBe("/teams/MAG/board");

    expect(parseAppRoute("/")).toEqual({ kind: "my-issues" });
    expect(parseAppRoute("/inbox")).toEqual({ kind: "inbox" });
    expect(parseAppRoute("/app/inbox")).toEqual({ kind: "inbox" });
    expect(parseAppRoute("/my-issues")).toEqual({ kind: "my-issues" });
    expect(parseAppRoute("/teams")).toEqual({ kind: "teams" });
    expect(parseAppRoute("/teams/mag")).toEqual({ kind: "team-issues", teamKey: "MAG" });
    expect(parseAppRoute("/app/teams/mag/board")).toEqual({ kind: "team-board", teamKey: "MAG" });
    expect(parseAppRoute("/teams/mag/members")).toEqual({ kind: "team-members", teamKey: "MAG" });
    expect(parseAppRoute("/teams/MAG/settings")).toEqual({ kind: "team-settings", teamKey: "MAG" });
    expect(parseAppRoute("/issue/MAG-12")).toEqual({ kind: "issue-detail", identifier: "MAG-12" });
    expect(parseAppRoute("/projects")).toEqual({ kind: "projects" });
    expect(parseAppRoute("/app/projects")).toEqual({ kind: "projects" });
    expect(parseAppRoute("/projects/timeline")).toEqual({ kind: "projects-timeline" });
    expect(parseAppRoute("/app/projects/timeline")).toEqual({ kind: "projects-timeline" });
    expect(parseAppRoute("/initiatives")).toEqual({ kind: "initiatives" });
    expect(parseAppRoute("/app/initiatives")).toEqual({ kind: "initiatives" });
    expect(parseAppRoute("/initiatives/01950000-0000-7000-8000-000000000071")).toEqual({
      kind: "initiative-detail",
      initiativeId: "01950000-0000-7000-8000-000000000071",
    });
    expect(parseAppRoute("/app/initiatives/01950000-0000-7000-8000-000000000071")).toEqual({
      kind: "initiative-detail",
      initiativeId: "01950000-0000-7000-8000-000000000071",
    });
    expect(parseAppRoute("/initiatives/01950000-0000-7000-8000-000000000071/extra")).toEqual({ kind: "unknown" });
    expect(APP_PATHS.initiatives).toBe("/initiatives");
    expect(APP_PATHS.initiativeDetail("init-1")).toBe("/initiatives/init-1");
    expect(parseAppRoute("/views")).toEqual({ kind: "views" });
    expect(parseAppRoute("/app/views")).toEqual({ kind: "views" });
    expect(parseAppRoute("/views/01950000-0000-7000-8000-000000000088")).toEqual({
      kind: "view-detail",
      viewId: "01950000-0000-7000-8000-000000000088",
    });
    expect(parseAppRoute("/app/views/01950000-0000-7000-8000-000000000088")).toEqual({
      kind: "view-detail",
      viewId: "01950000-0000-7000-8000-000000000088",
    });
    expect(parseAppRoute("/views/01950000-0000-7000-8000-000000000088/extra")).toEqual({ kind: "unknown" });
    expect(APP_PATHS.views).toBe("/views");
    expect(APP_PATHS.viewDetail("view-1")).toBe("/views/view-1");
    expect(teamKeyFromRoute(parseAppRoute("/views"))).toBeNull();
    expect(parseAppRoute("/views")).toEqual({ kind: "views" });
    expect(parseAppRoute("/app/views")).toEqual({ kind: "views" });
    expect(parseAppRoute("/views/01950000-0000-7000-8000-000000000055")).toEqual({
      kind: "view-detail",
      viewId: "01950000-0000-7000-8000-000000000055",
    });
    expect(parseAppRoute("/app/views/01950000-0000-7000-8000-000000000055")).toEqual({
      kind: "view-detail",
      viewId: "01950000-0000-7000-8000-000000000055",
    });
    expect(parseAppRoute("/views/01950000-0000-7000-8000-000000000055/extra")).toEqual({ kind: "unknown" });
    expect(parseAppRoute("/projects/01950000-0000-7000-8000-000000000042")).toEqual({
      kind: "project-detail",
      projectId: "01950000-0000-7000-8000-000000000042",
    });
    expect(parseAppRoute("/app/projects/01950000-0000-7000-8000-000000000042/issues")).toEqual({
      kind: "project-issues",
      projectId: "01950000-0000-7000-8000-000000000042",
    });
    expect(parseAppRoute("/projects/01950000-0000-7000-8000-000000000042/unknown")).toEqual({ kind: "unknown" });
    expect(APP_PATHS.projects).toBe("/projects");
    expect(APP_PATHS.sharedProjects).toBe("/projects?shared=me");
    expect(APP_PATHS.projectsTimeline).toBe("/projects/timeline");
    expect(APP_PATHS.views).toBe("/views");
    expect(APP_PATHS.viewDetail("view-1")).toBe("/views/view-1");
    expect(APP_PATHS.projectDetail("proj-1")).toBe("/projects/proj-1");
    expect(APP_PATHS.projectIssues("proj-1")).toBe("/projects/proj-1/issues");
    expect(APP_PATHS.settings).toBe("/settings");
    expect(APP_PATHS.settingsAppearance).toBe("/settings/appearance");
    expect(APP_PATHS.settingsNotifications).toBe("/settings/notifications");
    expect(APP_PATHS.settingsSlack).toBe("/settings/slack");
    expect(APP_PATHS.settingsIntegrations).toBe("/settings/integrations");
    expect(parseAppRoute("/settings")).toEqual({ kind: "settings", section: "appearance" });
    expect(parseAppRoute("/app/settings")).toEqual({ kind: "settings", section: "appearance" });
    expect(parseAppRoute("/settings/appearance")).toEqual({ kind: "settings", section: "appearance" });
    expect(parseAppRoute("/settings/notifications")).toEqual({ kind: "settings", section: "notifications" });
    expect(parseAppRoute("/settings/slack")).toEqual({ kind: "settings", section: "slack" });
    expect(parseAppRoute("/settings/integrations")).toEqual({ kind: "settings", section: "integrations" });
    expect(parseAppRoute("/app/settings/integrations")).toEqual({ kind: "settings", section: "integrations" });
    expect(parseAppRoute("/settings/nieznana")).toEqual({ kind: "settings", section: "appearance" });
    expect(teamKeyFromRoute(parseAppRoute("/settings/integrations"))).toBeNull();
    expect(teamKeyFromRoute(parseAppRoute("/settings/slack"))).toBeNull();
    expect(teamKeyFromRoute(parseAppRoute("/settings/notifications"))).toBeNull();
    expect(parseAppRoute("/nieistnieje/cos")).toEqual({ kind: "unknown" });
  });

  it("rozpoznaje trasy cykli i klucz zespołu na każdej stronie zespołu", () => {
    const cycleId = "01950000-0000-7000-8000-000000000077";
    expect(parseAppRoute("/teams/mag/cycles")).toEqual({ kind: "team-cycles", teamKey: "MAG" });
    expect(parseAppRoute(`/app/teams/MAG/cycles/${cycleId}`)).toEqual({
      kind: "cycle-detail",
      teamKey: "MAG",
      cycleId,
    });
    expect(parseAppRoute(`/teams/MAG/cycles/${cycleId}/board`)).toEqual({
      kind: "cycle-board",
      teamKey: "MAG",
      cycleId,
    });
    expect(parseAppRoute(`/teams/MAG/cycles/${cycleId}/inne`)).toEqual({ kind: "unknown" });
    expect(APP_PATHS.teamCycles("MAG")).toBe("/teams/MAG/cycles");
    expect(APP_PATHS.cycleBoard("MAG", cycleId)).toBe(`/teams/MAG/cycles/${cycleId}/board`);

    expect(teamKeyFromRoute(parseAppRoute(`/teams/mag/cycles/${cycleId}`))).toBe("MAG");
    expect(teamKeyFromRoute(parseAppRoute("/teams/ops/settings"))).toBe("OPS");
    expect(teamKeyFromRoute(parseAppRoute("/projects"))).toBeNull();
  });

  it("proponuje i waliduje klucze zespołów (2 do 5 wielkich liter A-Z)", () => {
    expect(suggestTeamKey("Magazyn")).toBe("MAG");
    expect(suggestTeamKey("Dział Obsługi Klienta")).toBe("DOK");
    expect(suggestTeamKey("Łódź Centrum")).toBe("LC");
    expect(normalizeTeamKeyInput("mag-12345")).toBe("MAG");
    expect(isValidTeamKey("MAG")).toBe(true);
    expect(isValidTeamKey("A")).toBe(false);
    expect(isValidTeamKey("ABCDEF")).toBe(false);
  });

  it("wyszukuje zespół po kluczu bez rozróżniania wielkości liter", () => {
    const team = {
      id: "01950000-0000-7000-8000-000000000001",
      organizationId: "01950000-0000-7000-8000-000000000099",
      key: "MAG",
      name: "Magazyn",
      nextIssueNumber: 4,
      cyclesEnabled: false,
      triageEnabled: false,
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
      archivedAt: null,
    };
    expect(findTeamByKey([team], "mag")?.id).toBe(team.id);
    expect(findTeamByKey([team], "OPS")).toBeNull();
  });

  it("zabezpiecza ścieżkę returnTo przed otwartym przekierowaniem", () => {
    expect(sanitizeReturnTo("/issue/MAG-1")).toBe("/issue/MAG-1");
    expect(sanitizeReturnTo("/app/teams/MAG")).toBe("/teams/MAG");
    expect(sanitizeReturnTo("//evil.test/login")).toBe("/");
  });

  it("buduje adres przełączenia konta z zachowaniem trasy, oczyszczeniem ścieżki i usunięciem auth_error", () => {
    expect(switchAccountHref("/teams/MAG/board", "?status=open&assignee=me")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fteams%2FMAG%2Fboard%3Fstatus%3Dopen%26assignee%3Dme",
    );
    expect(switchAccountHref("//evil.test/login", "?a=1")).toBe("/api/auth/sign-in?prompt=select_account&returnTo=%2F");
    expect(switchAccountHref("/teams/MAG/board", "?auth_error=denied&status=open")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fteams%2FMAG%2Fboard%3Fstatus%3Dopen",
    );
    expect(switchAccountHref("/teams/MAG/board", "?auth_error=expired")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fteams%2FMAG%2Fboard",
    );
  });

  it("sprawdza przekierowanie ze strony startowej do Udostępnione mi tylko dla osoby bez zespołów", () => {
    expect(
      shouldCheckSharedProjectsHomeRedirect({
        isHome: true,
        hasLegacyHash: false,
        teamsLoaded: true,
        teamsCount: 0,
        hasTeamsError: false,
        canRead: true,
      }),
    ).toBe(true);
    expect(
      shouldCheckSharedProjectsHomeRedirect({
        isHome: true,
        hasLegacyHash: false,
        teamsLoaded: true,
        teamsCount: 1,
        hasTeamsError: false,
        canRead: true,
      }),
    ).toBe(false);
    expect(
      shouldCheckSharedProjectsHomeRedirect({
        isHome: false,
        hasLegacyHash: false,
        teamsLoaded: true,
        teamsCount: 0,
        hasTeamsError: false,
        canRead: true,
      }),
    ).toBe(false);
  });
});

describe("stan dostępu do aplikacji i ukrywanie akcji na podstawie capabilities", () => {
  it("blokuje dostęp, gdy konto nie ma włączonego produktu KivoTasks", () => {
    expect(
      resolveAccessDenialMessage({
        hasProductAccess: false,
        readIssues: false,
        writeIssues: false,
        commentIssues: false,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: false,
      }),
    ).toBe(DEFAULT_NO_ACCESS_MESSAGE);
  });

  it("blokuje dostęp, gdy produkt jest włączony, ale konto nie ma żadnej roli", () => {
    expect(
      resolveAccessDenialMessage({
        hasProductAccess: true,
        readIssues: false,
        writeIssues: false,
        commentIssues: false,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: false,
      }),
    ).toBe(DEFAULT_NO_ROLE_MESSAGE);
  });

  it("wpuszcza osobę z dostępem do produktu i co najmniej jednym uprawnieniem", () => {
    expect(
      resolveAccessDenialMessage({
        hasProductAccess: true,
        readIssues: true,
        writeIssues: false,
        commentIssues: true,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: false,
      }),
    ).toBeNull();
    expect(
      resolveAccessDenialMessage({
        hasProductAccess: true,
        readIssues: true,
        writeIssues: true,
        commentIssues: true,
        manageTeams: true,
        createTeams: true,
        manageProjects: true,
        manageInitiatives: true,
        manageIntegrations: false,
      }),
    ).toBeNull();
    expect(
      resolveAccessDenialMessage({
        hasProductAccess: true,
        readIssues: false,
        writeIssues: false,
        commentIssues: false,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: true,
      }),
    ).toBeNull();
  });

  it("ukrywa akcje zapisu dla roli Gość (tylko odczyt) i ustawienia zespołu bez manageTeams", () => {
    const guest = {
      hasProductAccess: true,
      readIssues: true,
      writeIssues: false,
      commentIssues: true,
      manageTeams: false,
      createTeams: false,
      manageProjects: false,
      manageInitiatives: false,
      manageIntegrations: false,
    };
    expect(canReadIssues(guest)).toBe(true);
    expect(canWriteIssues(guest, "team-1")).toBe(false);
    expect(canManageTeam(guest, "team-1")).toBe(false);
    expect(canCreateTeams(guest)).toBe(false);
    expect(canManageProjects(guest)).toBe(false);
    expect(canManageInitiatives(guest)).toBe(false);
    expect(canManageIntegrations(guest)).toBe(false);

    const member = { ...guest, writeIssues: true };
    expect(canWriteIssues(member, "team-1")).toBe(true);
    expect(canManageTeam(member, "team-1")).toBe(false);
    expect(canCreateTeams(member)).toBe(false);

    // Nadpisanie po odpowiedzi 403 dla konkretnego zespołu spoza zakresu zapisu
    expect(canWriteIssues(member, "team-readonly", { deniedWriteTeamIds: new Set(["team-readonly"]) })).toBe(false);
    expect(canWriteIssues(member, "team-writable", { deniedWriteTeamIds: new Set(["team-readonly"]) })).toBe(true);

    const unitAdmin = { ...member, manageTeams: true, createTeams: false };
    expect(canManageTeam(unitAdmin, "team-1")).toBe(true);
    expect(canManageTeam(unitAdmin, "team-other", { deniedManageTeamIds: new Set(["team-other"]) })).toBe(false);
    expect(canCreateTeams(unitAdmin)).toBe(false);
    expect(canManageInitiatives(unitAdmin)).toBe(false);

    const orgAdmin = {
      ...unitAdmin,
      createTeams: true,
      manageProjects: true,
      manageInitiatives: true,
      manageIntegrations: false,
    };
    expect(canCreateTeams(orgAdmin)).toBe(true);
    expect(canManageProjects(orgAdmin)).toBe(true);
    expect(canManageProjects({ ...orgAdmin, hasProductAccess: false })).toBe(false);
    expect(canManageInitiatives(orgAdmin)).toBe(true);
    expect(canManageInitiatives({ ...orgAdmin, hasProductAccess: false })).toBe(false);
    expect(canManageIntegrations(orgAdmin)).toBe(false);
    expect(canManageIntegrations({ ...orgAdmin, manageIntegrations: true })).toBe(true);
    expect(canManageIntegrations({ ...orgAdmin, manageIntegrations: true, hasProductAccess: false })).toBe(false);
  });

  it("zachowuje komunikaty 409 CONFLICT z API bez zmian i łączy szczegóły 422", () => {
    const conflict = new ApiError(409, {
      code: "CONFLICT",
      message: "Nie można usunąć statusu używanego przez aktywne zadania",
      details: [],
    });
    expect(formatApiError(conflict)).toBe("Nie można usunąć statusu używanego przez aktywne zadania");

    const validation = new ApiError(422, {
      code: "VALIDATION_FAILED",
      message: "Niepoprawne dane",
      details: [{ field: "key", message: "Klucz zespołu musi składać się z 2 do 5 wielkich liter A-Z" }],
    });
    expect(formatApiError(validation)).toBe("Klucz zespołu musi składać się z 2 do 5 wielkich liter A-Z");
  });
});

describe("sekcje ustawień i przekierowania ze starych adresów", () => {
  it("filtruje sekcje według uprawnienia manageIntegrations i wraca do Wygląd dla nieznanych lub niedostępnych sekcji", () => {
    expect(parseSettingsSection("appearance")).toBe("appearance");
    expect(parseSettingsSection("notifications")).toBe("notifications");
    expect(parseSettingsSection("slack")).toBe("slack");
    expect(parseSettingsSection("integrations")).toBe("integrations");
    expect(parseSettingsSection("nieznana")).toBeNull();

    expect(resolveSettingsSection("integrations", false)).toBe("appearance");
    expect(resolveSettingsSection("integrations", true)).toBe("integrations");
    expect(resolveSettingsSection("nieznana", true)).toBe("appearance");
    expect(resolveSettingsSection(undefined, false)).toBe("appearance");

    expect(visibleSettingsSections(false).map((s) => s.id)).toEqual(["appearance", "notifications", "slack"]);
    expect(visibleSettingsSections(true).map((s) => s.id)).toEqual([
      "appearance",
      "notifications",
      "slack",
      "integrations",
    ]);
    expect(visibleSettingsSections(false, "integrations").map((s) => s.id)).toEqual([
      "appearance",
      "notifications",
      "slack",
      "integrations",
    ]);
  });

  it("przekierowuje stare adresy ustawień na nowe z dokładnym zachowaniem parametrów zapytania", () => {
    expect(legacySettingsPathToTarget("/appearance")).toBe("/settings/appearance");
    expect(legacySettingsPathToTarget("/notifications")).toBe("/settings/notifications");
    expect(legacySettingsPathToTarget("/app/integrations", { slack: "connected" })).toBe(
      "/settings/integrations?slack=connected",
    );
    expect(legacySettingsPathToTarget("/integrations", { github: "error", reason: "TAKEN" })).toBe(
      "/settings/integrations?github=error&reason=TAKEN",
    );
    expect(legacySettingsPathToTarget("/slack", { link: "tok.123+a/b=c" })).toBe(
      "/settings/slack?link=tok.123%2Ba%2Fb%3Dc",
    );
    expect(buildRedirectWithSearchParams("/settings/integrations", { tag: ["a", "b"], empty: undefined })).toBe(
      "/settings/integrations?tag=a&tag=b",
    );
    expect(buildRedirectWithSearchParams("/settings/appearance", {})).toBe("/settings/appearance");
    expect(legacySettingsPathToTarget("/teams")).toBeNull();
  });
});
