import "server-only";
import { KIVOTASKS_PERMISSIONS, type GithubConnectError, type StartGithubConnectResult } from "@kivotasks/contracts";
import { NextResponse, type NextRequest } from "next/server";
import { ApiFailure, type CookieJar } from "./api";
import { requireUser, type Caller } from "./auth";
import { config } from "./config";
import {
  exchangeUserCode,
  getAppInstallation,
  GithubApiError,
  listInstallationRepositories,
  revokeUserToken,
  userCanAccessInstallation,
  type GithubAppInstallationDetails,
  type GithubAppRepository,
} from "./github-app";
import {
  createGithubConnectState,
  GITHUB_CONNECT_COOKIE_NAME,
  githubConnectCookieOptions,
  verifyGithubConnectState,
} from "./github-connect-state";
import { saveConnectedGithubInstallation } from "./github-store-prisma";
import { assertIntegrationsManagePermission, canManageIntegrations, getPermissionSnapshot } from "./permissions";

const POSITIVE_INT_REGEX = /^[1-9][0-9]*$/;

function parseInstallationIdParam(raw: string | null): bigint | null {
  const trimmed = raw?.trim() ?? "";
  if (!POSITIVE_INT_REGEX.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return BigInt(parsed);
}

function redirectAndClearCookie(targetUrl: string): NextResponse {
  const response = NextResponse.redirect(targetUrl, 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(GITHUB_CONNECT_COOKIE_NAME, "", githubConnectCookieOptions(new Date(0)));
  return response;
}

function integrationsErrorUrl(appBase: string, reason: GithubConnectError): string {
  return `${appBase}/settings/integrations?github=error&reason=${reason}`;
}

/**
 * Rozpoczyna przepływ „Połącz z GitHubem” (ADR-0112, etap 4g-2):
 * sprawdza `kivotasks.integrations.manage` w zakresie całej firmy, ustawia ciasteczko `nonce`
 * i zwraca adres strony instalacji aplikacji GitHub z podpisanym `state`.
 */
export async function startGithubConnect(caller: Caller, cookies: CookieJar): Promise<StartGithubConnectResult> {
  await assertIntegrationsManagePermission(caller);
  if (!config.githubAppConfigured) {
    throw new ApiFailure(503, "INTERNAL_ERROR", "Serwer nie ma ustawień aplikacji GitHub");
  }

  const { state, nonce, expiresAt } = createGithubConnectState({
    organizationId: caller.organizationId,
    accountId: caller.accountId,
  });
  cookies.set(GITHUB_CONNECT_COOKIE_NAME, nonce, githubConnectCookieOptions(expiresAt));

  const webBase = config.githubWebUrl;
  const slug = encodeURIComponent(config.githubAppSlug);
  return {
    url: `${webBase}/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`,
  };
}

/**
 * Obsługuje powrót przeglądarki z GitHuba (`GET /api/integrations/github/callback`, ADR-0112).
 * Zawsze odpowiada przekierowaniem `303` i czyści jednorazowe ciasteczko `nonce`.
 */
export async function handleGithubConnectCallback(request: NextRequest): Promise<NextResponse> {
  const appBase = config.appUrl.replace(/\/+$/, "");

  // 1. Sesja osoby oraz konfiguracja aplikacji GitHub
  let caller: Caller;
  try {
    caller = await requireUser(request);
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 503) {
      return redirectAndClearCookie(integrationsErrorUrl(appBase, "UNAVAILABLE"));
    }
    return redirectAndClearCookie(`${appBase}/`);
  }

  if (!config.githubAppConfigured) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "NOT_CONFIGURED"));
  }

  // 2. Anulowanie w GitHubie albo prośba do administratora organizacji GitHub
  const { searchParams } = request.nextUrl;
  const githubError = searchParams.get("error")?.trim() ?? "";
  if (githubError.length > 0) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "DENIED"));
  }
  if (searchParams.get("setup_action")?.trim() === "request") {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "REQUESTED"));
  }

  // 3. Weryfikacja podpisanego `state` z sesją i ciasteczkiem oraz ponowne sprawdzenie uprawnień
  const state = searchParams.get("state") ?? "";
  const nonce = request.cookies.get(GITHUB_CONNECT_COOKIE_NAME)?.value ?? "";
  if (
    !verifyGithubConnectState(state, {
      organizationId: caller.organizationId,
      accountId: caller.accountId,
      nonce,
    })
  ) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "STATE"));
  }

  let hasManageIntegrations: boolean;
  try {
    const snapshot = await getPermissionSnapshot(caller);
    hasManageIntegrations =
      snapshot.products.includes(KIVOTASKS_PERMISSIONS.product) && canManageIntegrations(snapshot);
  } catch {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "UNAVAILABLE"));
  }
  if (!hasManageIntegrations) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FORBIDDEN"));
  }

  // 4. Poprawność `installation_id` i `code`
  const githubInstallationId = parseInstallationIdParam(searchParams.get("installation_id"));
  const code = searchParams.get("code")?.trim() ?? "";
  if (githubInstallationId === null || code.length === 0) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "STATE"));
  }

  // 5–6. Wymiana kodu na token osoby, weryfikacja dostępu do instalacji, unieważnienie tokenu osoby
  //      oraz pobranie metadanych instalacji i jej repozytoriów poświadczeniami aplikacji.
  let installationInfo: GithubAppInstallationDetails;
  let repositories: GithubAppRepository[];
  try {
    const userToken = await exchangeUserCode(code);
    let canAccess = false;
    try {
      canAccess = await userCanAccessInstallation(userToken, githubInstallationId);
    } finally {
      await revokeUserToken(userToken);
    }
    if (!canAccess) {
      return redirectAndClearCookie(integrationsErrorUrl(appBase, "NO_ACCESS"));
    }

    installationInfo = await getAppInstallation(githubInstallationId);
    repositories = await listInstallationRepositories(githubInstallationId);
  } catch (error) {
    console.warn(
      "[kivotasks.github.connect] Błąd komunikacji z GitHubem:",
      error instanceof GithubApiError ? `HTTP ${error.status}` : error instanceof Error ? error.name : "UnknownError",
    );
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "UNAVAILABLE"));
  }

  // 7. Zapis instalacji, trasy i listy repozytoriów w jednej transakcji (z kontrolą przejęcia)
  try {
    const saved = await saveConnectedGithubInstallation(caller, {
      githubInstallationId: installationInfo.githubInstallationId,
      accountLogin: installationInfo.accountLogin,
      accountType: installationInfo.accountType,
      repositorySelection: installationInfo.repositorySelection,
      suspendedAt: installationInfo.suspendedAt,
      repositories,
    });
    if (saved.status === "TAKEN") {
      return redirectAndClearCookie(integrationsErrorUrl(appBase, "TAKEN"));
    }
  } catch (error) {
    console.error(
      "[kivotasks.github.connect] Błąd zapisu instalacji GitHub:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "UNAVAILABLE"));
  }

  return redirectAndClearCookie(`${appBase}/settings/integrations?github=connected`);
}
