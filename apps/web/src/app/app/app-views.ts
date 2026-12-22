import { ApiError, type Capabilities, type Team } from "@kivotasks/client";
import { TEAM_KEY_REGEX } from "@kivotasks/contracts";

export type AppView = "my-issues" | "teams" | "appearance";

export const VIEW_HASHES: Record<AppView, string> = {
  "my-issues": "#moje-zadania",
  teams: "#zespoly",
  appearance: "#wyglad",
};

export type SettingsSectionId = "appearance" | "notifications" | "slack" | "integrations";

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "appearance";

export const APP_PATHS = {
  root: "/",
  inbox: "/inbox",
  myIssues: "/my-issues",
  myRequests: "/my-issues/requests",
  projects: "/projects",
  sharedProjects: "/projects?shared=me",
  projectsTimeline: "/projects/timeline",
  initiatives: "/initiatives",
  views: "/views",
  teams: "/teams",
  settings: "/settings",
  settingsAppearance: "/settings/appearance",
  settingsNotifications: "/settings/notifications",
  settingsSlack: "/settings/slack",
  settingsIntegrations: "/settings/integrations",
  viewDetail: (viewId: string) => `/views/${encodeURIComponent(viewId)}`,
  initiativeDetail: (initiativeId: string) => `/initiatives/${encodeURIComponent(initiativeId)}`,
  projectDetail: (projectId: string) => `/projects/${encodeURIComponent(projectId)}`,
  projectIssues: (projectId: string) => `/projects/${encodeURIComponent(projectId)}/issues`,
  teamIssues: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}`,
  teamBoard: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/board`,
  teamMembers: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/members`,
  teamSettings: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/settings`,
  teamCycles: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/cycles`,
  teamTriage: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/triage`,
  teamArchive: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/archive`,
  teamInsights: (key: string) => `/teams/${encodeURIComponent(key.toUpperCase())}/insights`,
  cycleDetail: (key: string, cycleId: string) =>
    `/teams/${encodeURIComponent(key.toUpperCase())}/cycles/${encodeURIComponent(cycleId)}`,
  cycleBoard: (key: string, cycleId: string) =>
    `/teams/${encodeURIComponent(key.toUpperCase())}/cycles/${encodeURIComponent(cycleId)}/board`,
  issueDetail: (identifier: string) => `/issue/${encodeURIComponent(identifier.toUpperCase())}`,
} as const;

export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly description: string;
  readonly path: string;
  readonly requiresManageIntegrations?: boolean;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: "appearance",
    label: "Wygląd",
    description: "Tylko dla Ciebie, w tej przeglądarce. Zmiany działają od razu.",
    path: APP_PATHS.settingsAppearance,
  },
  {
    id: "notifications",
    label: "Powiadomienia e-mail",
    description:
      "Tylko dla Ciebie. Wybierz, o czym KivoTasks ma informować e-mailem. Wpisy w skrzynce pojawiają się zawsze. Te same ustawienia są w Portalu Monorise.",
    path: APP_PATHS.settingsNotifications,
  },
  {
    id: "slack",
    label: "Slack",
    description: "Tylko dla Ciebie. Powiązanie Twojego konta KivoTasks z kontami w przestrzeniach Slack firmy.",
    path: APP_PATHS.settingsSlack,
  },
  {
    id: "integrations",
    label: "Integracje",
    description: "Dla całej firmy. Połączenia KivoTasks z zewnętrznymi narzędziami.",
    path: APP_PATHS.settingsIntegrations,
    requiresManageIntegrations: true,
  },
];

export type SearchParamsRecord = Record<string, string | string[] | undefined>;

export const LEGACY_SETTINGS_REDIRECTS: Readonly<Record<string, SettingsSectionId>> = {
  "/appearance": "appearance",
  "/notifications": "notifications",
  "/slack": "slack",
  "/integrations": "integrations",
};

/** Zwraca ścieżkę URL dla sekcji ustawień. */
export function settingsSectionPath(section: SettingsSectionId): string {
  return (SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0]!).path;
}

/** Rozpoznaje identyfikator sekcji ustawień z segmentu URL albo zwraca `null`. */
export function parseSettingsSection(segment: string | null | undefined): SettingsSectionId | null {
  const trimmed = segment?.trim() ?? "";
  if (trimmed === "appearance" || trimmed === "notifications" || trimmed === "slack" || trimmed === "integrations") {
    return trimmed;
  }
  return null;
}

/** Wyznacza aktywną sekcję ustawień z uwzględnieniem uprawnienia `manageIntegrations` (nieznana lub niedostępna wraca do `appearance`). */
export function resolveSettingsSection(
  segment: string | null | undefined,
  canManageIntegrations: boolean,
): SettingsSectionId {
  const parsed = parseSettingsSection(segment);
  if (!parsed) return DEFAULT_SETTINGS_SECTION;
  if (parsed === "integrations" && !canManageIntegrations) return DEFAULT_SETTINGS_SECTION;
  return parsed;
}

/**
 * Zwraca widoczne sekcje ustawień. Sekcja `integrations` jest ukryta bez uprawnienia,
 * chyba że jest akurat otwarta (`activeSection`), aby nie podświetlać błędnie sekcji „Wygląd”.
 */
export function visibleSettingsSections(
  canManageIntegrations: boolean,
  activeSection?: SettingsSectionId,
): readonly SettingsSectionMeta[] {
  return SETTINGS_SECTIONS.filter(
    (section) => !section.requiresManageIntegrations || canManageIntegrations || section.id === activeSection,
  );
}

/** Buduje ścieżkę przekierowania z dokładnym zachowaniem parametrów zapytania (w tym powtórzonych kluczy i kodowania). */
export function buildRedirectWithSearchParams(targetPath: string, searchParams?: SearchParamsRecord): string {
  if (!searchParams) return targetPath;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        params.append(key, item);
      }
    } else if (value !== undefined) {
      params.append(key, value);
    }
  }
  const query = params.toString();
  return query ? `${targetPath}?${query}` : targetPath;
}

/** Mapuje stary adres ustawień (`/appearance`, `/notifications`, `/slack`, `/integrations`) na nowy wraz z parametrami zapytania. */
export function legacySettingsPathToTarget(pathname: string, searchParams?: SearchParamsRecord): string | null {
  const normalized = normalizeAppPathname(pathname).replace(/\/+$/, "") || "/";
  const section = LEGACY_SETTINGS_REDIRECTS[normalized];
  if (!section) return null;
  return buildRedirectWithSearchParams(settingsSectionPath(section), searchParams);
}

export type AppRouteMatch =
  | { kind: "inbox" }
  | { kind: "my-issues" }
  | { kind: "my-requests" }
  | { kind: "projects" }
  | { kind: "projects-timeline" }
  | { kind: "initiatives" }
  | { kind: "initiative-detail"; initiativeId: string }
  | { kind: "views" }
  | { kind: "view-detail"; viewId: string }
  | { kind: "project-detail"; projectId: string }
  | { kind: "project-issues"; projectId: string }
  | { kind: "teams" }
  | { kind: "team-issues"; teamKey: string }
  | { kind: "team-board"; teamKey: string }
  | { kind: "team-members"; teamKey: string }
  | { kind: "team-settings"; teamKey: string }
  | { kind: "team-cycles"; teamKey: string }
  | { kind: "team-triage"; teamKey: string }
  | { kind: "team-archive"; teamKey: string }
  | { kind: "team-insights"; teamKey: string }
  | { kind: "cycle-detail"; teamKey: string; cycleId: string }
  | { kind: "cycle-board"; teamKey: string; cycleId: string }
  | { kind: "issue-detail"; identifier: string }
  | { kind: "settings"; section: SettingsSectionId }
  | { kind: "unknown" };

export const DEFAULT_NO_ACCESS_MESSAGE = "KivoTasks nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.";

export const DEFAULT_NO_ROLE_MESSAGE =
  "Twoje konto nie ma jeszcze przypisanej roli w KivoTasks. Poproś administratora firmy o nadanie dostępu.";

export const AUTH_ERROR_MESSAGES: Record<string, string> = {
  expired: "Sesja logowania wygasła. Spróbuj zalogować się ponownie.",
  denied: "Logowanie zostało przerwane.",
  unavailable: "Serwer logowania Monorise jest chwilowo niedostępny.",
  failed: "Nie udało się dokończyć logowania. Spróbuj ponownie.",
};

/**
 * Zwraca komunikat blokady, gdy konto nie ma dostępu do produktu ani żadnego uprawnienia w KivoTasks.
 * Zwraca `null`, gdy osoba może korzystać z aplikacji.
 */
export function resolveAccessDenialMessage(capabilities: Capabilities): string | null {
  if (!capabilities.hasProductAccess) {
    return DEFAULT_NO_ACCESS_MESSAGE;
  }
  const hasAnyPermission =
    capabilities.readIssues ||
    capabilities.writeIssues ||
    capabilities.manageTeams ||
    capabilities.manageProjects ||
    capabilities.manageInitiatives ||
    capabilities.manageIntegrations;
  if (!hasAnyPermission) {
    return DEFAULT_NO_ROLE_MESSAGE;
  }
  return null;
}

/**
 * Zamienia fragment adresu (`#moje-zadania`, `#zespoly`, `#wyglad`) na aktywny widok aplikacji.
 * Nieznany albo pusty fragment wraca do widoku „Moje zadania”.
 */
export function parseViewFromHash(hash: string): AppView {
  const normalized = hash.trim().toLowerCase();
  if (normalized === VIEW_HASHES.appearance) return "appearance";
  if (normalized === VIEW_HASHES.teams) return "teams";
  return "my-issues";
}

/** Zwraca ścieżkę docelową dla starszego fragmentu URL z etapu 0 lub `null`, gdy fragment nie wymaga przekierowania. */
export function legacyHashToPath(hash: string): string | null {
  const normalized = hash.trim().toLowerCase();
  if (normalized === VIEW_HASHES.teams) return APP_PATHS.teams;
  if (normalized === VIEW_HASHES.appearance) return APP_PATHS.settingsAppearance;
  if (normalized === VIEW_HASHES["my-issues"]) return APP_PATHS.myIssues;
  return null;
}

/** Usuwa wewnętrzny prefiks `/app` (powstający przy bezpośrednim wejściu zamiast przepisania przez proxy). */
export function normalizeAppPathname(pathname: string): string {
  const clean = pathname.split("?")[0]?.split("#")[0] ?? "/";
  if (clean === "/app" || clean === "/app/") return "/";
  if (clean.startsWith("/app/")) return clean.slice(4);
  return clean || "/";
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Rozpoznaje bieżącą trasę aplikacji na podstawie ścieżki URL. */
export function parseAppRoute(pathname: string): AppRouteMatch {
  const normalized = normalizeAppPathname(pathname).replace(/\/+$/, "") || "/";
  if (normalized === "/" || normalized === "/my-issues") {
    return { kind: "my-issues" };
  }
  if (normalized === "/my-issues/requests") {
    return { kind: "my-requests" };
  }
  if (normalized === "/inbox") {
    return { kind: "inbox" };
  }
  if (normalized === "/projects") {
    return { kind: "projects" };
  }
  if (normalized === "/projects/timeline") {
    return { kind: "projects-timeline" };
  }
  if (normalized === "/initiatives") {
    return { kind: "initiatives" };
  }
  if (normalized === "/views") {
    return { kind: "views" };
  }
  if (normalized === "/teams") {
    return { kind: "teams" };
  }

  const segments = normalized.split("/").filter(Boolean);
  if (segments[0] === "settings") {
    if (segments.length === 2) {
      const section = parseSettingsSection(safeDecodeSegment(segments[1]!)) ?? DEFAULT_SETTINGS_SECTION;
      return { kind: "settings", section };
    }
    return { kind: "settings", section: DEFAULT_SETTINGS_SECTION };
  }
  if (segments[0] === "initiatives" && segments[1] && segments.length === 2) {
    return { kind: "initiative-detail", initiativeId: safeDecodeSegment(segments[1]) };
  }
  if (segments[0] === "views" && segments[1] && segments.length === 2) {
    return { kind: "view-detail", viewId: safeDecodeSegment(segments[1]) };
  }
  if (segments[0] === "projects" && segments[1]) {
    const projectId = safeDecodeSegment(segments[1]);
    if (segments.length === 2) {
      return { kind: "project-detail", projectId };
    }
    if (segments.length === 3 && segments[2] === "issues") {
      return { kind: "project-issues", projectId };
    }
  }
  if (segments[0] === "teams" && segments[1]) {
    const teamKey = safeDecodeSegment(segments[1]).toUpperCase();
    if (segments.length === 2) {
      return { kind: "team-issues", teamKey };
    }
    if (segments.length === 3 && segments[2] === "board") {
      return { kind: "team-board", teamKey };
    }
    if (segments.length === 3 && segments[2] === "members") {
      return { kind: "team-members", teamKey };
    }
    if (segments.length === 3 && segments[2] === "settings") {
      return { kind: "team-settings", teamKey };
    }
    if (segments.length === 3 && segments[2] === "triage") {
      return { kind: "team-triage", teamKey };
    }
    if (segments.length === 3 && segments[2] === "archive") {
      return { kind: "team-archive", teamKey };
    }
    if (segments.length === 3 && segments[2] === "insights") {
      return { kind: "team-insights", teamKey };
    }
    if (segments[2] === "cycles") {
      if (segments.length === 3) {
        return { kind: "team-cycles", teamKey };
      }
      const cycleId = segments[3] ? safeDecodeSegment(segments[3]) : "";
      if (segments.length === 4 && cycleId) {
        return { kind: "cycle-detail", teamKey, cycleId };
      }
      if (segments.length === 5 && cycleId && segments[4] === "board") {
        return { kind: "cycle-board", teamKey, cycleId };
      }
    }
  }

  if (segments[0] === "issue" && segments[1] && segments.length === 2) {
    return { kind: "issue-detail", identifier: safeDecodeSegment(segments[1]) };
  }

  return { kind: "unknown" };
}

/** Zwraca klucz zespołu z trasy widoku zespołu (lista, tablica, członkowie, ustawienia, cykle, triage) albo `null`. */
export function teamKeyFromRoute(route: AppRouteMatch): string | null {
  switch (route.kind) {
    case "team-issues":
    case "team-board":
    case "team-members":
    case "team-settings":
    case "team-cycles":
    case "team-triage":
    case "team-archive":
    case "team-insights":
    case "cycle-detail":
    case "cycle-board":
      return route.teamKey;
    default:
      return null;
  }
}

/** Wyszukuje zespół po kluczu bez rozróżniania wielkości liter. */
export function findTeamByKey(teams: readonly Team[], rawKey: string): Team | null {
  const needle = rawKey.trim().toUpperCase();
  if (!needle) return null;
  return teams.find((team) => team.key.toUpperCase() === needle) ?? null;
}

/** Proponuje krótki klucz zespołu (2 do 5 wielkich liter ASCII) na podstawie nazwy jednostki w Core. */
export function suggestTeamKey(unitName: string): string {
  const ascii = unitName
    .replace(/[łŁ]/g, "L")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase();
  const words = ascii.match(/[A-Z]+/g) ?? [];
  if (words.length === 0) return "";
  if (words.length === 1) {
    const word = words[0]!;
    return word.length >= 2 ? word.slice(0, 3) : `${word}A`;
  }
  const initials = words
    .map((word) => word[0] ?? "")
    .join("")
    .slice(0, 5);
  return initials.length >= 2 ? initials : words.join("").slice(0, 3);
}

/** Normalizuje wpisywany klucz zespołu: usuwa niedozwolone znaki i zamienia litery na wielkie (maks. 5). */
export function normalizeTeamKeyInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 5);
}

export function isValidTeamKey(key: string): boolean {
  return TEAM_KEY_REGEX.test(key);
}

// ── Sprawdzanie uprawnień w interfejsie ──────────────────────────────────────

export interface TeamCapabilityOverrides {
  /** Zespoły, dla których serwer zwrócił 403 przy próbie zapisu zadań (przy ograniczonej roli na jednostkę). */
  readonly deniedWriteTeamIds?: ReadonlySet<string>;
  /** Zespoły, dla których serwer zwrócił 403 przy próbie zarządzania zespołem. */
  readonly deniedManageTeamIds?: ReadonlySet<string>;
}

export function canReadIssues(capabilities: Capabilities): boolean {
  return capabilities.hasProductAccess && (capabilities.readIssues || capabilities.writeIssues);
}

export function canWriteIssues(
  capabilities: Capabilities,
  teamId?: string | null,
  overrides?: TeamCapabilityOverrides,
): boolean {
  if (!capabilities.hasProductAccess || !capabilities.writeIssues) return false;
  if (teamId && overrides?.deniedWriteTeamIds?.has(teamId)) return false;
  return true;
}

export function canManageTeam(
  capabilities: Capabilities,
  teamId?: string | null,
  overrides?: TeamCapabilityOverrides,
): boolean {
  if (!capabilities.hasProductAccess || !capabilities.manageTeams) return false;
  if (teamId && overrides?.deniedManageTeamIds?.has(teamId)) return false;
  return true;
}

export function canCreateTeams(capabilities: Capabilities): boolean {
  return capabilities.hasProductAccess && capabilities.createTeams;
}

export function canManageProjects(capabilities: Capabilities): boolean {
  return capabilities.hasProductAccess && capabilities.manageProjects;
}

export function canManageInitiatives(capabilities: Capabilities): boolean {
  return capabilities.hasProductAccess && capabilities.manageInitiatives;
}

export function canManageIntegrations(capabilities: Capabilities): boolean {
  return capabilities.hasProductAccess && capabilities.manageIntegrations;
}

/**
 * Czy strona startowa aplikacji (`/`) powinna sprawdzić udostępnione projekty (`sharedWithMe=true`),
 * aby osoba bez żadnego zespołu, mająca wyłącznie projekty udostępnione jako gość, trafiła od razu do „Udostępnione mi”.
 */
export function shouldCheckSharedProjectsHomeRedirect(state: {
  readonly isHome: boolean;
  readonly hasLegacyHash: boolean;
  readonly teamsLoaded: boolean;
  readonly teamsCount: number;
  readonly hasTeamsError: boolean;
  readonly canRead: boolean;
}): boolean {
  return (
    state.isHome &&
    !state.hasLegacyHash &&
    state.teamsLoaded &&
    state.teamsCount === 0 &&
    !state.hasTeamsError &&
    state.canRead
  );
}

/** Buduje bezpieczny parametr `returnTo` do logowania (tylko ścieżka względna tej samej aplikacji). */
export function sanitizeReturnTo(pathname: string, search = ""): string {
  const normalized = normalizeAppPathname(pathname);
  if (!normalized.startsWith("/") || normalized.startsWith("//")) {
    return "/";
  }
  return search ? `${normalized}${search.startsWith("?") ? search : `?${search}`}` : normalized;
}

/** Buduje adres przełączenia konta z powrotem na bieżący widok (bez parametru `auth_error`). */
export function switchAccountHref(pathname: string, search = ""): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete("auth_error");
  const returnTo = sanitizeReturnTo(pathname, params.toString());
  return `/api/auth/sign-in?prompt=select_account&returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * Zamienia błąd klienta API na zrozumiały komunikat po polsku.
 * Komunikaty `409 CONFLICT` z serwera zawsze zwraca bez modyfikacji.
 */
export function formatApiError(error: unknown, fallback = "Nie udało się wykonać operacji."): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return error.message || "Operacja jest w konflikcie z bieżącym stanem danych.";
    }
    if (error.status === 422) {
      const detailMessages = error.details.map((detail) => detail.message).filter(Boolean);
      if (detailMessages.length > 0) {
        return detailMessages.join(". ");
      }
      return error.message || "Sprawdź poprawność wprowadzonych danych.";
    }
    if (error.status === 403) {
      if (error.code === "PRODUCT_ACCESS_REQUIRED") {
        return error.message || DEFAULT_NO_ACCESS_MESSAGE;
      }
      return error.message || "Nie masz uprawnień do wykonania tej operacji.";
    }
    if (error.status === 404) {
      return error.message || "Nie znaleziono zasobu lub nie masz do niego dostępu.";
    }
    if (error.message) {
      return error.message;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}
