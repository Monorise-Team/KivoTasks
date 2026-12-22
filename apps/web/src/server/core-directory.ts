import "server-only";
import { paginate, type CoreClient, type Unit } from "@monorise-team/sdk";
import {
  DEFAULT_PEOPLE_SEARCH_LIMIT,
  KIVOTASKS_PERMISSIONS,
  MAX_PEOPLE_SEARCH_LIMIT,
  type OrganizationPerson,
  type TeamMember,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { createUserCoreClient, getMachineCoreClient } from "./core";

/** Maksymalna liczba powtarzalnych identyfikatorów `employeeId` w jednym zapytaniu do Core Directory. */
const CORE_DIRECTORY_BATCH_SIZE = 100;

/** Zastępcza etykieta osoby, gdy nie uda się pobrać jej imienia i nazwiska z katalogu Core. */
export const UNKNOWN_PERSON_NAME = "Nieznana osoba";

/** Czas przechowywania mapy nazw osób z katalogu Core w pamięci procesu (60 s). */
export const DIRECTORY_NAMES_TTL_MS = 60 * 1_000;

/** Maksymalna liczba stron (po 100 osób) pobieranych z katalogu Core przy jednym odświeżeniu pamięci. */
export const DIRECTORY_NAMES_MAX_PAGES = 20;

/** Krótki limit czasu dla best-effort pobrania katalogu nazw osób z Core (ms). */
export const DIRECTORY_NAMES_TIMEOUT_MS = 2_000;

/** Maksymalna liczba firm w pamięci podręcznej nazw osób (powyżej usuwamy najstarszy wpis). */
export const DIRECTORY_NAMES_MAX_ORGS = 500;

interface DirectoryNamesCacheEntry {
  readonly names: Map<string, string>;
  readonly activePeople: readonly OrganizationPerson[];
  readonly expiresAt: number;
}

const processGlobal = globalThis as typeof globalThis & {
  __kivotasksDirectoryNamesCache?: Map<string, DirectoryNamesCacheEntry>;
  __kivotasksDirectoryNamesInFlight?: Map<string, Promise<DirectoryNamesCacheEntry | null>>;
};
const directoryNamesCache = (processGlobal.__kivotasksDirectoryNamesCache ??= new Map());
const directoryNamesInFlight = (processGlobal.__kivotasksDirectoryNamesInFlight ??= new Map());

/** Czyści pamięć podręczną nazw osób z katalogu Core oraz aktywne zapytania single-flight (np. w testach). */
export function invalidateDirectoryNamesCache(organizationId?: string): void {
  if (organizationId) {
    directoryNamesCache.delete(organizationId);
    directoryNamesInFlight.delete(organizationId);
  } else {
    directoryNamesCache.clear();
    directoryNamesInFlight.clear();
  }
}

export interface TryResolveMemberNamesOptions {
  readonly core?: Pick<CoreClient, "listProductDirectoryEmployees">;
  readonly timeoutMs?: number;
  readonly maxPages?: number;
  readonly ttlMs?: number;
  readonly maxOrgs?: number;
  readonly now?: () => number;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

/**
 * Pobiera wszystkie jednostki firmy zalogowanej osoby z MonoriseCore (`GET /core/v1/units`).
 * Wymaga sesji przeglądarki (BFF), bo token Bearer KivoTasks ma innego odbiorcę niż Core API.
 */
export async function listUserCoreUnits(caller: Caller, options?: { status?: "ACTIVE" | "ARCHIVED" }): Promise<Unit[]> {
  if (!caller.session) {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Ta operacja wymaga sesji przeglądarki (BFF), aby odczytać jednostki z MonoriseCore.",
    );
  }
  const core = createUserCoreClient(caller.session);
  const units: Unit[] = [];
  for await (const unit of paginate(core.listUnits, {
    query: {
      ...(options?.status ? { status: options.status } : {}),
      limit: CORE_DIRECTORY_BATCH_SIZE,
    },
  })) {
    units.push(unit);
  }
  return units;
}

/**
 * Pobiera jedną stronę jednostek z Core (`GET /core/v1/units`) w trybie best-effort na potrzeby odświeżenia
 * buforowanych nazw zespołów. Zwraca `null`, gdy brak sesji BFF lub Core jest chwilowo niedostępny.
 */
export async function tryFetchCoreUnitNamesOnce(caller: Caller): Promise<Map<string, string> | null> {
  if (!caller.session) return null;
  try {
    const core = createUserCoreClient(caller.session);
    const page = await core.listUnits({ query: { limit: CORE_DIRECTORY_BATCH_SIZE } });
    const names = new Map<string, string>();
    for (const unit of page.items) {
      names.set(unit.id, unit.name);
    }
    return names;
  } catch {
    return null;
  }
}

/**
 * Zwraca członków jednostki Core (zespołu), którzy mają aktywne konto Monorise, wraz z imieniem i nazwiskiem.
 * Korzysta z katalogu produktu Core przez klienta maszynowego (`core:directory.read`).
 */
export async function listTeamMembersWithAccount(organizationId: string, teamId: string): Promise<TeamMember[]> {
  const core = getMachineCoreClient();
  const employeeIds = new Set<string>();

  for await (const member of paginate(core.listProductDirectoryUnitMembers, {
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, unitId: [teamId], limit: CORE_DIRECTORY_BATCH_SIZE },
  })) {
    if (member.accountId !== null) {
      employeeIds.add(member.employeeId);
    }
  }

  if (employeeIds.size === 0) {
    return [];
  }

  const members: TeamMember[] = [];
  for (const batch of chunk([...employeeIds], CORE_DIRECTORY_BATCH_SIZE)) {
    for await (const employee of paginate(core.listProductDirectoryEmployees, {
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId, employeeId: batch, limit: CORE_DIRECTORY_BATCH_SIZE },
    })) {
      if (employee.accountId !== null && employee.status === "ACTIVE") {
        members.push({
          accountId: employee.accountId,
          employeeId: employee.id,
          firstName: employee.firstName,
          lastName: employee.lastName,
          absence: null,
        });
      }
    }
  }

  members.sort((a, b) => {
    const byLast = a.lastName.localeCompare(b.lastName, "pl");
    if (byLast !== 0) return byLast;
    const byFirst = a.firstName.localeCompare(b.firstName, "pl");
    if (byFirst !== 0) return byFirst;
    return a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0;
  });

  return members;
}

/**
 * Sprawdza w katalogu produktu MonoriseCore (`core:directory.read`), czy wskazane konto należy do
 * aktywnego pracownika firmy (z pominięciem 60-sekundowej pamięci podręcznej nazw).
 */
export async function isActiveOrganizationMember(organizationId: string, accountId: string): Promise<boolean> {
  const core = getMachineCoreClient();
  const target = accountId.toLowerCase();

  for await (const employee of paginate(core.listProductDirectoryEmployees, {
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, limit: CORE_DIRECTORY_BATCH_SIZE },
  })) {
    if (employee.accountId !== null && employee.status === "ACTIVE" && employee.accountId.toLowerCase() === target) {
      return true;
    }
  }

  return false;
}

function normalizePersonSearchText(value: string): string {
  return value
    .replace(/[łŁ]/g, "l")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

async function loadOrganizationDirectory(
  organizationId: string,
  options: TryResolveMemberNamesOptions = {},
): Promise<DirectoryNamesCacheEntry | null> {
  const nowFn = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DIRECTORY_NAMES_TTL_MS;
  const maxPages = options.maxPages ?? DIRECTORY_NAMES_MAX_PAGES;
  const timeoutMs = options.timeoutMs ?? DIRECTORY_NAMES_TIMEOUT_MS;
  const maxOrgs = options.maxOrgs ?? DIRECTORY_NAMES_MAX_ORGS;

  const now = nowFn();
  const cached = directoryNamesCache.get(organizationId);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  if (cached && cached.expiresAt <= now) {
    directoryNamesCache.delete(organizationId);
  }

  let inFlight = directoryNamesInFlight.get(organizationId);
  if (!inFlight) {
    inFlight = (async (): Promise<DirectoryNamesCacheEntry | null> => {
      const fetchedNames = new Map<string, string>();
      const activeByAccountId = new Map<string, OrganizationPerson>();
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const core = options.core ?? getMachineCoreClient();
        let cursor: string | undefined;
        for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
          const page = await core.listProductDirectoryEmployees({
            path: { productKey: KIVOTASKS_PERMISSIONS.product },
            query: {
              organizationId,
              limit: CORE_DIRECTORY_BATCH_SIZE,
              ...(cursor ? { cursor } : {}),
            },
            signal,
          });
          for (const employee of page.items) {
            if (employee.accountId === null) continue;
            const fullName = `${employee.firstName} ${employee.lastName}`.trim();
            if (!fullName) continue;
            const accountKey = employee.accountId.toLowerCase();
            fetchedNames.set(accountKey, fullName);
            if (employee.status === "ACTIVE" && !activeByAccountId.has(accountKey)) {
              activeByAccountId.set(accountKey, {
                accountId: employee.accountId,
                name: fullName,
              });
            }
          }
          if (!page.nextCursor) {
            break;
          }
          cursor = page.nextCursor;
        }
      } catch {
        return null;
      }

      const activePeople = [...activeByAccountId.values()].sort(
        (a, b) => a.name.localeCompare(b.name, "pl") || a.accountId.localeCompare(b.accountId),
      );
      const entry: DirectoryNamesCacheEntry = {
        names: fetchedNames,
        activePeople,
        expiresAt: nowFn() + ttlMs,
      };

      directoryNamesCache.delete(organizationId);
      while (directoryNamesCache.size >= maxOrgs) {
        const oldestKey = directoryNamesCache.keys().next().value;
        if (oldestKey === undefined) break;
        directoryNamesCache.delete(oldestKey);
      }
      directoryNamesCache.set(organizationId, entry);
      return entry;
    })().finally(() => {
      if (directoryNamesInFlight.get(organizationId) === inFlight) {
        directoryNamesInFlight.delete(organizationId);
      }
    });

    directoryNamesInFlight.set(organizationId, inFlight);
  }

  return inFlight;
}

/**
 * Best-effort rozwiązuje imiona i nazwiska osób z firmy dla wskazanych `accountId`
 * przez katalog produktu MonoriseCore (`core:directory.read`).
 *
 * - Buforuje nazwy osób per firma w pamięci procesu przez 60 s (maks. 500 firm, usuwa najstarszy wpis).
 * - Deduplikuje równoległe pobrania dla tej samej firmy (single-flight).
 * - Ogranicza pobranie do maks. 20 stron po 100 osób oraz krótkiego limitu czasu i nigdy nie buforuje błędów.
 * - Przy błędzie, przekroczeniu limitu czasu lub braku osoby w katalogu zwraca `"Nieznana osoba"`
 *   bez przerywania żądania użytkownika.
 */
export async function tryResolveOrganizationMemberNames(
  organizationId: string,
  neededAccountIds: ReadonlySet<string>,
  options: TryResolveMemberNamesOptions = {},
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (neededAccountIds.size === 0) {
    return result;
  }

  const wanted = new Set<string>();
  for (const id of neededAccountIds) {
    wanted.add(id.toLowerCase());
  }

  const entry = await loadOrganizationDirectory(organizationId, options);
  const orgNames = entry?.names ?? new Map<string, string>();

  for (const key of wanted) {
    result.set(key, orgNames.get(key) ?? UNKNOWN_PERSON_NAME);
  }

  return result;
}

/**
 * Wyszukuje aktywne osoby z firmy posiadające konto Monorise, korzystając ze wspólnego bufora katalogu Core.
 * Dopasowuje frazę bez rozróżniania wielkości liter i znaków diakrytycznych, pomija wywołującą osobę
 * oraz zwraca wyniki posortowane według nazwy (domyślnie maks. 20, najwięcej 50).
 */
export async function searchActiveOrganizationPeople(
  organizationId: string,
  params: {
    readonly q?: string;
    readonly limit?: number;
    readonly excludeAccountId?: string;
  } = {},
  options: TryResolveMemberNamesOptions = {},
): Promise<OrganizationPerson[]> {
  const entry = await loadOrganizationDirectory(organizationId, options);
  if (!entry) {
    throw new ApiFailure(503, "INTERNAL_ERROR", "MonoriseCore jest chwilowo niedostępny");
  }

  const excludedKey = params.excludeAccountId?.toLowerCase() ?? null;
  const limit = Math.min(MAX_PEOPLE_SEARCH_LIMIT, Math.max(1, Math.trunc(params.limit ?? DEFAULT_PEOPLE_SEARCH_LIMIT)));
  const tokens = normalizePersonSearchText(params.q?.trim() ?? "")
    .split(/\s+/)
    .filter(Boolean);

  const matches: OrganizationPerson[] = [];
  for (const person of entry.activePeople) {
    if (excludedKey && person.accountId.toLowerCase() === excludedKey) {
      continue;
    }
    if (tokens.length > 0) {
      const normalizedName = normalizePersonSearchText(person.name);
      if (!tokens.every((token) => normalizedName.includes(token))) {
        continue;
      }
    }
    matches.push(person);
    if (matches.length >= limit) {
      break;
    }
  }
  return matches;
}

/** Limit czasu dla odczytów katalogu Core w zadaniach w tle (np. listy przyjęć i odejść). */
export const CORE_DIRECTORY_JOB_TIMEOUT_MS = 10_000;

export type PersonListsDirectoryCoreClient = Pick<
  CoreClient,
  "listProductDirectoryEmployees" | "listProductDirectoryUnitMembers"
>;

export interface DirectoryEmployeeSummary {
  readonly id: string;
  readonly accountId: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly status: "ACTIVE" | "FORMER" | "ANONYMIZED";
}

export interface DirectoryUnitMembershipRecord {
  readonly unitId: string;
  readonly employeeId: string;
  readonly accountId: string | null;
  readonly role: "MEMBER" | "LEADER";
}

export interface TeamDirectoryMemberWithRole {
  readonly accountId: string;
  readonly employeeId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly role: "MEMBER" | "LEADER";
}

/**
 * Pobiera pojedynczego pracownika z katalogu produktu Core (`core:directory.read`).
 * Zwraca `null`, gdy Core nie ma takiego pracownika w tej firmie.
 */
export async function findProductDirectoryEmployee(
  organizationId: string,
  employeeId: string,
  core?: Pick<CoreClient, "listProductDirectoryEmployees">,
): Promise<DirectoryEmployeeSummary | null> {
  const client = core ?? getMachineCoreClient();
  const page = await client.listProductDirectoryEmployees({
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, employeeId: [employeeId], limit: 10 },
    signal: AbortSignal.timeout(CORE_DIRECTORY_JOB_TIMEOUT_MS),
  });
  const target = employeeId.toLowerCase();
  const found = page.items.find((item) => item.id.toLowerCase() === target);
  if (!found) return null;
  return {
    id: found.id,
    accountId: found.accountId,
    firstName: found.firstName,
    lastName: found.lastName,
    status: found.status,
  };
}

/**
 * Zwraca aktywnych członków jednostki Core (zespołu KivoTasks) posiadających konto Monorise
 * wraz z ich rolą w jednostce (`MEMBER` albo `LEADER`).
 */
export async function listTeamDirectoryMembersWithRole(
  organizationId: string,
  teamId: string,
  core?: PersonListsDirectoryCoreClient,
): Promise<TeamDirectoryMemberWithRole[]> {
  const client = core ?? getMachineCoreClient();
  const signal = AbortSignal.timeout(CORE_DIRECTORY_JOB_TIMEOUT_MS);
  const roleByEmployeeId = new Map<string, "MEMBER" | "LEADER">();
  const employeeIds = new Set<string>();

  for await (const member of paginate(client.listProductDirectoryUnitMembers, {
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, unitId: [teamId], limit: CORE_DIRECTORY_BATCH_SIZE },
    signal,
  })) {
    if (member.accountId !== null) {
      employeeIds.add(member.employeeId);
      roleByEmployeeId.set(member.employeeId.toLowerCase(), member.role);
    }
  }

  if (employeeIds.size === 0) {
    return [];
  }

  const members: TeamDirectoryMemberWithRole[] = [];
  for (const batch of chunk([...employeeIds], CORE_DIRECTORY_BATCH_SIZE)) {
    for await (const employee of paginate(client.listProductDirectoryEmployees, {
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId, employeeId: batch, limit: CORE_DIRECTORY_BATCH_SIZE },
      signal,
    })) {
      if (employee.accountId !== null && employee.status === "ACTIVE") {
        members.push({
          accountId: employee.accountId,
          employeeId: employee.id,
          firstName: employee.firstName,
          lastName: employee.lastName,
          role: roleByEmployeeId.get(employee.id.toLowerCase()) ?? "MEMBER",
        });
      }
    }
  }

  return members;
}

/**
 * Pobiera wszystkie członkostwa pracowników w jednostkach firmy z katalogu produktu Core (`core:directory.read`).
 * Używane przy wyborze kierownika działu (`PERSON_MANAGER`) dla list `COMPANY_JOIN` i `COMPANY_LEAVE`.
 */
export async function listOrganizationDirectoryUnitMemberships(
  organizationId: string,
  core?: Pick<CoreClient, "listProductDirectoryUnitMembers">,
): Promise<DirectoryUnitMembershipRecord[]> {
  const client = core ?? getMachineCoreClient();
  const signal = AbortSignal.timeout(CORE_DIRECTORY_JOB_TIMEOUT_MS);
  const result: DirectoryUnitMembershipRecord[] = [];

  for await (const member of paginate(client.listProductDirectoryUnitMembers, {
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId, limit: CORE_DIRECTORY_BATCH_SIZE },
    signal,
  })) {
    result.push({
      unitId: member.unitId,
      employeeId: member.employeeId,
      accountId: member.accountId,
      role: member.role,
    });
  }

  return result;
}
