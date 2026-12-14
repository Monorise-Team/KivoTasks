import "server-only";
import { createSign } from "node:crypto";
import type { GithubAccountType, GithubRepositorySelection } from "@kivotasks/contracts";
import { config } from "./config";

const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_USER_AGENT = "KivoTasks";
const GITHUB_REQUEST_TIMEOUT_MS = 8000;
const GITHUB_PAGE_SIZE = 100;
const GITHUB_MAX_PAGES = 10;
const INSTALLATION_TOKEN_REFRESH_BUFFER_MS = 5 * 60_000;

/**
 * Błąd komunikacji z API GitHuba. Zawiera wyłącznie kod statusu HTTP, bez tokenów, sekretów,
 * kodów jednorazowych ani treści odpowiedzi (ADR-0112).
 */
export class GithubApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`GitHub API error (HTTP ${status})`);
    this.name = "GithubApiError";
    this.status = status;
  }
}

export interface GithubAppInstallationDetails {
  readonly githubInstallationId: bigint;
  readonly accountLogin: string;
  readonly accountType: GithubAccountType;
  readonly repositorySelection: GithubRepositorySelection;
  readonly suspendedAt: Date | null;
}

export interface GithubAppRepository {
  readonly id: number;
  readonly full_name: string;
}

interface CachedInstallationToken {
  readonly token: string;
  readonly expiresAtMs: number;
}

const installationTokenCache = new Map<string, CachedInstallationToken>();

/** Czyści pamięć podręczną tokenów instalacji GitHub (do testów). */
export function resetGithubInstallationTokenCacheForTests(): void {
  installationTokenCache.clear();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function hasNextPageLink(linkHeader: string | null): boolean {
  if (!linkHeader) return false;
  return /<[^>]+>\s*;\s*rel="next"/i.test(linkHeader);
}

interface GithubRequestOptions {
  readonly method: "GET" | "POST" | "DELETE";
  readonly url: string;
  readonly authorization?: string;
  readonly accept?: string;
  readonly body?: unknown;
}

interface GithubJsonResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly data: unknown;
}

async function githubRequest(options: GithubRequestOptions): Promise<GithubJsonResponse> {
  const headers: Record<string, string> = {
    Accept: options.accept ?? "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": GITHUB_USER_AGENT,
  };
  if (options.authorization) {
    headers.Authorization = options.authorization;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await fetch(options.url, {
    method: options.method,
    headers,
    body,
    signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new GithubApiError(response.status);
  }

  if (response.status === 204) {
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, headers: response.headers, data: null };
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new GithubApiError(502);
  }
  return { status: response.status, headers: response.headers, data };
}

/**
 * Tworzy krótkotrwały JWT RS256 aplikacji GitHub (`iat = now - 60 s`, `exp = now + 9 min`, `iss = client_id`).
 */
export function createAppJwt(now: Date = new Date()): string {
  const privateKey = config.githubPrivateKey;
  const clientId = config.githubClientId;
  if (!privateKey || !clientId) {
    throw new Error("GitHub App credentials are not configured");
  }

  const nowSeconds = Math.floor(now.getTime() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iat: nowSeconds - 60,
      exp: nowSeconds + 9 * 60,
      iss: clientId,
    }),
    "utf8",
  ).toString("base64url");

  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

/**
 * Pobiera token dostępu instalacji GitHub (wyłącznie odczyt `metadata` i `pull_requests`)
 * i buforuje go w pamięci procesu do 5 minut przed wygaśnięciem. Nigdy nie trafia do bazy danych.
 */
export async function getInstallationToken(githubInstallationId: bigint): Promise<string> {
  const key = githubInstallationId.toString();
  const nowMs = Date.now();
  const cached = installationTokenCache.get(key);
  if (cached && nowMs < cached.expiresAtMs - INSTALLATION_TOKEN_REFRESH_BUFFER_MS) {
    return cached.token;
  }

  const response = await githubRequest({
    method: "POST",
    url: `${config.githubApiUrl}/app/installations/${key}/access_tokens`,
    authorization: `Bearer ${createAppJwt()}`,
    body: {
      permissions: {
        metadata: "read",
        pull_requests: "read",
      },
    },
  });

  if (!isPlainRecord(response.data)) {
    throw new GithubApiError(502);
  }
  const token = typeof response.data.token === "string" ? response.data.token.trim() : "";
  const expiresAt = parseIsoDate(response.data.expires_at);
  if (!token || !expiresAt) {
    throw new GithubApiError(502);
  }

  installationTokenCache.set(key, { token, expiresAtMs: expiresAt.getTime() });
  return token;
}

/**
 * Wymienia jednorazowy kod OAuth z powrotu instalacji GitHub na token użytkownika.
 * Rzuca `GithubApiError`, gdy odpowiedź zawiera błąd albo nie ma `access_token`.
 */
export async function exchangeUserCode(code: string): Promise<string> {
  const response = await githubRequest({
    method: "POST",
    url: `${config.githubWebUrl}/login/oauth/access_token`,
    accept: "application/json",
    body: {
      client_id: config.githubClientId,
      client_secret: config.githubClientSecret,
      code,
    },
  });

  if (!isPlainRecord(response.data)) {
    throw new GithubApiError(502);
  }
  if (response.data.error !== undefined) {
    throw new GithubApiError(502);
  }
  const accessToken = typeof response.data.access_token === "string" ? response.data.access_token.trim() : "";
  if (!accessToken) {
    throw new GithubApiError(502);
  }
  return accessToken;
}

/**
 * Sprawdza przez `/user/installations` (z tokenem osoby), czy konto GitHub tej osoby ma dostęp
 * do wskazanej instalacji aplikacji. Przechodzi do 10 stron po 100 elementów.
 */
export async function userCanAccessInstallation(userToken: string, githubInstallationId: bigint): Promise<boolean> {
  let collected = 0;

  for (let page = 1; page <= GITHUB_MAX_PAGES; page++) {
    const response = await githubRequest({
      method: "GET",
      url: `${config.githubApiUrl}/user/installations?per_page=${GITHUB_PAGE_SIZE}&page=${page}`,
      authorization: `Bearer ${userToken}`,
    });

    if (!isPlainRecord(response.data) || !Array.isArray(response.data.installations)) {
      throw new GithubApiError(502);
    }

    const items = response.data.installations;
    for (const item of items) {
      if (!isPlainRecord(item)) continue;
      if (typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0) {
        if (BigInt(item.id) === githubInstallationId) {
          return true;
        }
      }
    }

    collected += items.length;
    const linkHeader = response.headers.get("link");
    if (linkHeader !== null) {
      if (!hasNextPageLink(linkHeader)) break;
    } else {
      const totalCount = typeof response.data.total_count === "number" ? response.data.total_count : undefined;
      if (items.length < GITHUB_PAGE_SIZE || (totalCount !== undefined && collected >= totalCount)) {
        break;
      }
    }
  }

  return false;
}

/**
 * Best-effort unieważnia token użytkownika po sprawdzeniu dostępu do instalacji. Błędy są wyciszane.
 */
export async function revokeUserToken(userToken: string): Promise<void> {
  try {
    const credentials = Buffer.from(`${config.githubClientId}:${config.githubClientSecret}`, "utf8").toString("base64");
    await githubRequest({
      method: "DELETE",
      url: `${config.githubApiUrl}/applications/${encodeURIComponent(config.githubClientId)}/token`,
      authorization: `Basic ${credentials}`,
      body: { access_token: userToken },
    });
  } catch {
    // Celowo pomijamy błędy cofania jednorazowego tokenu użytkownika (best effort).
  }
}

/**
 * Pobiera metadane instalacji aplikacji GitHub przy użyciu JWT aplikacji.
 */
export async function getAppInstallation(githubInstallationId: bigint): Promise<GithubAppInstallationDetails> {
  const response = await githubRequest({
    method: "GET",
    url: `${config.githubApiUrl}/app/installations/${githubInstallationId.toString()}`,
    authorization: `Bearer ${createAppJwt()}`,
  });

  if (!isPlainRecord(response.data)) {
    throw new GithubApiError(502);
  }
  const account = isPlainRecord(response.data.account) ? response.data.account : null;
  const accountLogin =
    typeof account?.login === "string" && account.login.trim().length > 0 ? account.login.trim().slice(0, 100) : null;
  const accountType: GithubAccountType | null =
    account?.type === "Organization" ? "ORGANIZATION" : account?.type === "User" ? "USER" : null;
  const repositorySelection: GithubRepositorySelection | null =
    response.data.repository_selection === "all"
      ? "ALL"
      : response.data.repository_selection === "selected"
        ? "SELECTED"
        : null;
  const suspendedAt = parseIsoDate(response.data.suspended_at);

  if (!accountLogin || !accountType || !repositorySelection) {
    throw new GithubApiError(502);
  }

  return {
    githubInstallationId,
    accountLogin,
    accountType,
    repositorySelection,
    suspendedAt,
  };
}

/**
 * Pobiera listę repozytoriów dostępnych dla instalacji (stronicowanie po 100, do 10 stron).
 */
export async function listInstallationRepositories(githubInstallationId: bigint): Promise<GithubAppRepository[]> {
  const token = await getInstallationToken(githubInstallationId);
  const repositories: GithubAppRepository[] = [];

  for (let page = 1; page <= GITHUB_MAX_PAGES; page++) {
    const response = await githubRequest({
      method: "GET",
      url: `${config.githubApiUrl}/installation/repositories?per_page=${GITHUB_PAGE_SIZE}&page=${page}`,
      authorization: `Bearer ${token}`,
    });

    if (!isPlainRecord(response.data) || !Array.isArray(response.data.repositories)) {
      throw new GithubApiError(502);
    }

    const items = response.data.repositories;
    for (const item of items) {
      if (!isPlainRecord(item)) continue;
      if (
        typeof item.id === "number" &&
        Number.isSafeInteger(item.id) &&
        item.id > 0 &&
        typeof item.full_name === "string" &&
        item.full_name.trim().length >= 3
      ) {
        repositories.push({ id: item.id, full_name: item.full_name.trim() });
      }
    }

    const linkHeader = response.headers.get("link");
    if (linkHeader !== null) {
      if (!hasNextPageLink(linkHeader)) break;
    } else {
      const totalCount = typeof response.data.total_count === "number" ? response.data.total_count : undefined;
      if (items.length < GITHUB_PAGE_SIZE || (totalCount !== undefined && repositories.length >= totalCount)) {
        break;
      }
    }
  }

  return repositories;
}

/**
 * Pobiera pojedynczy pull request z repozytorium przez token instalacji. Zwraca `null` dla 404.
 */
export async function getRepositoryPullRequest(
  githubInstallationId: bigint,
  fullName: string,
  number: number,
): Promise<Record<string, unknown> | null> {
  const slashIndex = fullName.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= fullName.length - 1) {
    return null;
  }
  const owner = fullName.slice(0, slashIndex);
  const repo = fullName.slice(slashIndex + 1);
  const token = await getInstallationToken(githubInstallationId);

  try {
    const response = await githubRequest({
      method: "GET",
      url: `${config.githubApiUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
      authorization: `Bearer ${token}`,
    });
    if (!isPlainRecord(response.data)) {
      throw new GithubApiError(502);
    }
    return response.data;
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Odinstalowuje aplikację GitHub w danej organizacji/koncie przez JWT aplikacji. 404 traktowane jest jako sukces.
 */
export async function deleteAppInstallation(githubInstallationId: bigint): Promise<void> {
  const key = githubInstallationId.toString();
  try {
    await githubRequest({
      method: "DELETE",
      url: `${config.githubApiUrl}/app/installations/${key}`,
      authorization: `Bearer ${createAppJwt()}`,
    });
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 404) {
      installationTokenCache.delete(key);
      return;
    }
    throw error;
  }
  installationTokenCache.delete(key);
}
