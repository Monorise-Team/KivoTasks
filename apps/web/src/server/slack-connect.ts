import "server-only";
import {
  KIVOTASKS_PERMISSIONS,
  type SlackConnectErrorReason,
  type StartSlackConnectResult,
} from "@kivotasks/contracts";
import { NextResponse, type NextRequest } from "next/server";
import { ApiFailure, type CookieJar } from "./api";
import { requireUser, type Caller } from "./auth";
import { config } from "./config";
import { assertIntegrationsManagePermission, canManageIntegrations, getFreshPermissionSnapshot } from "./permissions";
import { exchangeSlackOAuthCode, extractSlackErrorCode, revokeSlackTokenBestEffort } from "./slack-api";
import {
  createSlackConnectState,
  SLACK_CONNECT_COOKIE_NAME,
  slackConnectCookieOptions,
  verifySlackConnectState,
} from "./slack-connect-state";
import { saveConnectedSlackInstallation } from "./slack-store-prisma";

/** Zakresy OAuth bota wymagane przez KivoTasks (ADR-0114). */
export const SLACK_OAUTH_BOT_SCOPES =
  "commands,chat:write,chat:write.public,channels:read,groups:read,links:read,links:write";

/** Ten sam adres przy autoryzacji i przy wymianie kodu (Slack porównuje oba). */
function slackCallbackRedirectUri(): string {
  return config.slackRedirectUrl;
}

function redirectAndClearCookie(targetUrl: string): NextResponse {
  const response = NextResponse.redirect(targetUrl, 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(SLACK_CONNECT_COOKIE_NAME, "", slackConnectCookieOptions(new Date(0)));
  return response;
}

function integrationsErrorUrl(appBase: string, reason: SlackConnectErrorReason): string {
  return `${appBase}/settings/integrations?slack=error&reason=${reason}`;
}

/**
 * Rozpoczyna przepływ „Połącz ze Slackiem” (ADR-0114):
 * wymaga `kivotasks.integrations.manage` w całej firmie, ustawia ciasteczko `nonce`
 * i zwraca adres autoryzacji OAuth Slacka z podpisanym `state`.
 */
export async function startSlackConnect(caller: Caller, cookies: CookieJar): Promise<StartSlackConnectResult> {
  await assertIntegrationsManagePermission(caller);
  if (!config.slackConnectAvailable) {
    throw new ApiFailure(503, "INTERNAL_ERROR", "Serwer nie ma ustawień połączenia ze Slackiem");
  }

  const { state, nonce, expiresAt } = createSlackConnectState({
    organizationId: caller.organizationId,
    accountId: caller.accountId,
  });
  cookies.set(SLACK_CONNECT_COOKIE_NAME, nonce, slackConnectCookieOptions(expiresAt));

  const redirectUri = slackCallbackRedirectUri();
  const url =
    `https://slack.com/oauth/v2/authorize?client_id=${encodeURIComponent(config.slackClientId)}` +
    `&scope=${SLACK_OAUTH_BOT_SCOPES}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&state=${encodeURIComponent(state)}`;

  return { url };
}

/**
 * Obsługuje powrót przeglądarki ze Slacka (`GET /api/integrations/slack/callback`, ADR-0114).
 * Zawsze odpowiada przekierowaniem `303` i czyści jednorazowe ciasteczko `kivotasks_slack_connect`.
 */
export async function handleSlackConnectCallback(request: NextRequest): Promise<NextResponse> {
  const appBase = config.appUrl.replace(/\/+$/, "");

  let caller: Caller;
  try {
    caller = await requireUser(request);
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 503) {
      return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
    }
    return redirectAndClearCookie(`${appBase}/`);
  }

  if (!config.slackConnectAvailable) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
  }

  const { searchParams } = request.nextUrl;
  const slackError = searchParams.get("error")?.trim() ?? "";
  if (slackError.length > 0) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "DENIED"));
  }

  const state = searchParams.get("state") ?? "";
  const nonce = request.cookies.get(SLACK_CONNECT_COOKIE_NAME)?.value ?? "";
  if (
    !verifySlackConnectState(state, {
      organizationId: caller.organizationId,
      accountId: caller.accountId,
      nonce,
    })
  ) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "STATE"));
  }

  let hasManageIntegrations: boolean;
  try {
    const snapshot = await getFreshPermissionSnapshot({
      organizationId: caller.organizationId,
      accountId: caller.accountId,
    });
    hasManageIntegrations =
      snapshot.products.includes(KIVOTASKS_PERMISSIONS.product) && canManageIntegrations(snapshot);
  } catch {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
  }
  if (!hasManageIntegrations) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FORBIDDEN"));
  }

  const code = searchParams.get("code")?.trim() ?? "";
  if (code.length === 0) {
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "STATE"));
  }

  let exchanged: Awaited<ReturnType<typeof exchangeSlackOAuthCode>>;
  try {
    exchanged = await exchangeSlackOAuthCode(code, slackCallbackRedirectUri());
  } catch (error) {
    console.warn(`[kivotasks.slack.connect] Błąd wymiany kodu OAuth (${extractSlackErrorCode(error)})`);
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
  }

  if (exchanged.isEnterpriseInstall) {
    if (exchanged.botToken) {
      await revokeSlackTokenBestEffort(exchanged.botToken);
    }
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
  }

  try {
    const saved = await saveConnectedSlackInstallation(caller, {
      slackTeamId: exchanged.slackTeamId,
      teamName: exchanged.teamName,
      botUserId: exchanged.botUserId,
      scopes: exchanged.scopes,
      botToken: exchanged.botToken,
      refreshToken: exchanged.refreshToken,
      botTokenExpiresAt: exchanged.botTokenExpiresAt,
    });
    if (saved.status === "TAKEN") {
      return redirectAndClearCookie(integrationsErrorUrl(appBase, "TAKEN"));
    }
  } catch (error) {
    console.error(
      "[kivotasks.slack.connect] Błąd zapisu przestrzeni Slack:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return redirectAndClearCookie(integrationsErrorUrl(appBase, "FAILED"));
  }

  return redirectAndClearCookie(`${appBase}/settings/integrations?slack=connected`);
}
