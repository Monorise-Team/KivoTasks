import "server-only";
import {
  ErrorCode,
  LogLevel,
  WebAPIHTTPError,
  WebAPIPlatformError,
  WebAPIRateLimitedError,
  WebAPIRequestError,
  WebClient,
  type Logger,
} from "@slack/web-api";
import type { SlackChannelOption } from "@kivotasks/contracts";
import { setTransactionOrganization, type PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getDb } from "./db";
import { decryptSlackToken, encryptSlackToken } from "./slack-tokens";

/**
 * Klient Slack Web API (`@slack/web-api`, etap 4h, ADR-0114):
 * - jedno miejsce tworzenia `WebClient` (bez ponowień SDK i z odrzucaniem limitów 429 — ponawia nasza kolejka);
 * - bezpieczne odświeżanie rotowanych tokenów bota pod blokadą wiersza `SELECT ... FOR UPDATE`;
 * - nigdy nie loguje tokenów, sekretów, treści wiadomości ani ciał żądań (wyłącznie krótkie kody błędów).
 */

const SLACK_API_TIMEOUT_MS = 10_000;
const TOKEN_REFRESH_BUFFER_MS = 5 * 60_000;
const DEFAULT_ROTATED_TOKEN_TTL_SECONDS = 12 * 60 * 60;
const CHANNELS_PAGE_SIZE = 200;
const CHANNELS_MAX_TOTAL = 1000;
const CHANNELS_MAX_PAGES = 20;

export const SLACK_FATAL_AUTH_ERRORS = new Set(["invalid_auth", "token_revoked", "account_inactive"]);
export const SLACK_CHANNEL_UNAVAILABLE_ERRORS = new Set(["channel_not_found", "is_archived", "not_in_channel"]);

const SILENT_SLACK_LOGGER: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  setLevel: () => {},
  getLevel: () => LogLevel.ERROR,
  setName: () => {},
};

/** Tworzy instancję `WebClient` z adresem `config.slackApiUrl`, bez wbudowanych ponowień i bez logowania treści. */
export function createSlackWebClient(token?: string): WebClient {
  return new WebClient(token, {
    slackApiUrl: `${config.slackApiUrl}/`,
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
    allowAbsoluteUrls: false,
    timeout: SLACK_API_TIMEOUT_MS,
    logLevel: LogLevel.ERROR,
    logger: SILENT_SLACK_LOGGER,
  });
}

function sanitizeSlackErrorCode(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, "_")
    .slice(0, 100);
  return cleaned.length > 0 ? cleaned : "unknown_error";
}

/** Wyłuskuje krótki kod błędu Slacka (1–100 znaków, bezpieczny do zapisu w `slack_outbox.last_error` i logu). */
export function extractSlackErrorCode(error: unknown): string {
  if (error instanceof WebAPIPlatformError) {
    return sanitizeSlackErrorCode(String(error.data?.error ?? "platform_error"));
  }
  if (error instanceof WebAPIRateLimitedError) {
    return "ratelimited";
  }
  if (error instanceof WebAPIHTTPError) {
    return sanitizeSlackErrorCode(`http_${error.statusCode}`);
  }
  if (error instanceof WebAPIRequestError) {
    return "request_error";
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; data?: { error?: unknown }; statusCode?: unknown };
    if (record.code === ErrorCode.PlatformError && typeof record.data?.error === "string") {
      return sanitizeSlackErrorCode(record.data.error);
    }
    if (record.code === ErrorCode.RateLimitedError) {
      return "ratelimited";
    }
    if (record.code === ErrorCode.HTTPError && typeof record.statusCode === "number") {
      return sanitizeSlackErrorCode(`http_${record.statusCode}`);
    }
    if (record.code === ErrorCode.RequestError) {
      return "request_error";
    }
  }
  return "unknown_error";
}

/** Zwraca liczbę sekund z nagłówka `Retry-After` dla błędu limitu żądań Slacka (albo `null`). */
export function extractSlackRetryAfterSeconds(error: unknown): number | null {
  if (error instanceof WebAPIRateLimitedError) {
    return Number.isFinite(error.retryAfter) && error.retryAfter > 0 ? Math.ceil(error.retryAfter) : 1;
  }
  if (error instanceof WebAPIHTTPError && error.statusCode === 429) {
    const raw = error.headers?.["retry-after"] ?? error.headers?.["Retry-After"];
    if (typeof raw === "string") {
      const parsed = Number(raw.trim());
      if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed);
    }
    return 60;
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; retryAfter?: unknown };
    if (record.code === ErrorCode.RateLimitedError) {
      return typeof record.retryAfter === "number" && Number.isFinite(record.retryAfter) && record.retryAfter > 0
        ? Math.ceil(record.retryAfter)
        : 1;
    }
  }
  return null;
}

export function isChannelExternallyShared(channel: {
  readonly is_ext_shared?: boolean;
  readonly is_pending_ext_shared?: boolean;
}): boolean {
  return Boolean(channel.is_ext_shared || channel.is_pending_ext_shared);
}

interface InstallationTokenRow {
  id: string;
  slack_team_id: string;
  bot_user_id: string;
  bot_token_encrypted: string;
  refresh_token_encrypted: string | null;
  bot_token_expires_at: Date | null;
}

export interface SlackInstallationClient {
  readonly client: WebClient;
  readonly installationId: string;
  readonly slackTeamId: string;
  readonly botUserId: string;
}

/**
 * Zwraca `WebClient` z odszyfrowanym tokenem bota wskazanej instalacji. Jeśli token korzysta z rotacji
 * i wygasa w ciągu 5 minut, odświeża go przez `oauth.v2.access` pod blokadą wiersza `SELECT ... FOR UPDATE`,
 * dzięki czemu dwa równoległe zadania nigdy nie odświeżą tego samego tokenu dwa razy.
 */
export async function getSlackWebClientForInstallation(
  organizationId: string,
  installationId: string,
  options: { readonly db?: PrismaClient; readonly now?: Date } = {},
): Promise<SlackInstallationClient | null> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const initial = await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const rows = await tx.$queryRaw<InstallationTokenRow[]>`
      SELECT "id"::text AS "id", "slack_team_id", "bot_user_id",
             "bot_token_encrypted", "refresh_token_encrypted", "bot_token_expires_at"
      FROM "public"."slack_installations"
      WHERE "id" = ${installationId}::uuid
    `;
    return rows[0] ?? null;
  });

  if (!initial) return null;

  const needsRefresh =
    initial.refresh_token_encrypted !== null &&
    initial.bot_token_expires_at !== null &&
    initial.bot_token_expires_at.getTime() - now.getTime() <= TOKEN_REFRESH_BUFFER_MS;

  if (!needsRefresh) {
    const token = decryptSlackToken(initial.bot_token_encrypted, {
      organizationId,
      installationId: initial.id,
      field: "bot_token",
    });
    return {
      client: createSlackWebClient(token),
      installationId: initial.id,
      slackTeamId: initial.slack_team_id,
      botUserId: initial.bot_user_id,
    };
  }

  return db.$transaction(
    async (tx) => {
      await setTransactionOrganization(tx, organizationId);
      const rows = await tx.$queryRaw<InstallationTokenRow[]>`
        SELECT "id"::text AS "id", "slack_team_id", "bot_user_id",
               "bot_token_encrypted", "refresh_token_encrypted", "bot_token_expires_at"
        FROM "public"."slack_installations"
        WHERE "id" = ${installationId}::uuid
        FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) return null;

      const stillNeedsRefresh =
        locked.refresh_token_encrypted !== null &&
        locked.bot_token_expires_at !== null &&
        locked.bot_token_expires_at.getTime() - now.getTime() <= TOKEN_REFRESH_BUFFER_MS;

      if (!stillNeedsRefresh || locked.refresh_token_encrypted === null) {
        const token = decryptSlackToken(locked.bot_token_encrypted, {
          organizationId,
          installationId: locked.id,
          field: "bot_token",
        });
        return {
          client: createSlackWebClient(token),
          installationId: locked.id,
          slackTeamId: locked.slack_team_id,
          botUserId: locked.bot_user_id,
        };
      }

      if (!config.slackClientId || !config.slackClientSecret) {
        throw new Error("Slack OAuth client credentials are not configured for token refresh");
      }

      const currentRefreshToken = decryptSlackToken(locked.refresh_token_encrypted, {
        organizationId,
        installationId: locked.id,
        field: "refresh_token",
      });

      const response = await createSlackWebClient().oauth.v2.access({
        client_id: config.slackClientId,
        client_secret: config.slackClientSecret,
        grant_type: "refresh_token",
        refresh_token: currentRefreshToken,
      });

      const nextBotToken = typeof response.access_token === "string" ? response.access_token.trim() : "";
      if (!response.ok || !nextBotToken) {
        throw new Error(sanitizeSlackErrorCode(String(response.error ?? "token_refresh_failed")));
      }

      const nextRefreshToken =
        typeof response.refresh_token === "string" && response.refresh_token.trim().length > 0
          ? response.refresh_token.trim()
          : currentRefreshToken;
      const expiresIn =
        typeof response.expires_in === "number" && Number.isFinite(response.expires_in) && response.expires_in > 0
          ? Math.trunc(response.expires_in)
          : DEFAULT_ROTATED_TOKEN_TTL_SECONDS;
      const nextExpiresAt = new Date(now.getTime() + expiresIn * 1000);

      const botTokenEncrypted = encryptSlackToken(nextBotToken, {
        organizationId,
        installationId: locked.id,
        field: "bot_token",
      });
      const refreshTokenEncrypted = encryptSlackToken(nextRefreshToken, {
        organizationId,
        installationId: locked.id,
        field: "refresh_token",
      });

      await tx.slackInstallation.update({
        where: { id: locked.id },
        data: {
          botTokenEncrypted,
          refreshTokenEncrypted,
          botTokenExpiresAt: nextExpiresAt,
          updatedAt: now,
        },
      });

      return {
        client: createSlackWebClient(nextBotToken),
        installationId: locked.id,
        slackTeamId: locked.slack_team_id,
        botUserId: locked.bot_user_id,
      };
    },
    { timeout: SLACK_API_TIMEOUT_MS + 5_000 },
  );
}

export interface SlackOAuthExchangeResult {
  readonly slackTeamId: string;
  readonly teamName: string;
  readonly botUserId: string;
  readonly scopes: string;
  readonly botToken: string;
  readonly refreshToken: string | null;
  readonly botTokenExpiresAt: Date | null;
  readonly isEnterpriseInstall: boolean;
}

const SLACK_ID_PATTERN = /^[A-Z0-9]{2,32}$/;

/** Wymienia kod OAuth na token bota i metadane przestrzeni (`oauth.v2.access`). */
export async function exchangeSlackOAuthCode(
  code: string,
  redirectUri: string,
  now: Date = new Date(),
): Promise<SlackOAuthExchangeResult> {
  const response = await createSlackWebClient().oauth.v2.access({
    client_id: config.slackClientId,
    client_secret: config.slackClientSecret,
    code,
    redirect_uri: redirectUri,
  });

  if (!response.ok) {
    throw new Error(sanitizeSlackErrorCode(String(response.error ?? "oauth_access_failed")));
  }

  const isEnterpriseInstall = Boolean(response.is_enterprise_install);
  const slackTeamId = typeof response.team?.id === "string" ? response.team.id.trim() : "";
  const rawTeamName = typeof response.team?.name === "string" ? response.team.name.trim() : "";
  const botUserId = typeof response.bot_user_id === "string" ? response.bot_user_id.trim() : "";
  const botToken = typeof response.access_token === "string" ? response.access_token.trim() : "";
  const scopes = typeof response.scope === "string" ? response.scope.trim().slice(0, 2000) : "";

  if (
    !isEnterpriseInstall &&
    (!SLACK_ID_PATTERN.test(slackTeamId) || !SLACK_ID_PATTERN.test(botUserId) || !botToken || !scopes)
  ) {
    throw new Error("invalid_oauth_response");
  }

  const teamName = (rawTeamName || slackTeamId).slice(0, 200);
  const refreshToken =
    typeof response.refresh_token === "string" && response.refresh_token.trim().length > 0
      ? response.refresh_token.trim()
      : null;
  const expiresIn =
    typeof response.expires_in === "number" && Number.isFinite(response.expires_in) && response.expires_in > 0
      ? Math.trunc(response.expires_in)
      : null;

  // Zgodność z CHECK bazy: (refresh_token_encrypted IS NULL) = (bot_token_expires_at IS NULL).
  const hasRotation = refreshToken !== null && expiresIn !== null;
  return {
    slackTeamId,
    teamName,
    botUserId,
    scopes,
    botToken,
    refreshToken: hasRotation ? refreshToken : null,
    botTokenExpiresAt: hasRotation ? new Date(now.getTime() + expiresIn * 1000) : null,
    isEnterpriseInstall,
  };
}

/** Odwołuje token bota w Slacku best-effort (nie rzuca wyjątku, loguje wyłącznie kod błędu). */
export async function revokeSlackTokenBestEffort(token: string): Promise<void> {
  try {
    await createSlackWebClient(token).auth.revoke();
  } catch (error) {
    console.warn(`[kivotasks.slack] Nie udało się odwołać tokenu w Slacku (${extractSlackErrorCode(error)})`);
  }
}

/**
 * Pobiera kanały przestrzeni do wyboru w ustawieniach zespołu (`public_channel,private_channel`,
 * bez zarchiwizowanych i bez kanałów współdzielonych z innymi firmami), do 1000 kanałów, posortowane po nazwie.
 */
export async function listSlackSelectableChannels(client: WebClient): Promise<SlackChannelOption[]> {
  const byId = new Map<string, SlackChannelOption>();
  let cursor: string | undefined;

  for (let pageIndex = 0; pageIndex < CHANNELS_MAX_PAGES && byId.size < CHANNELS_MAX_TOTAL; pageIndex++) {
    const response = await client.conversations.list({
      types: "public_channel,private_channel",
      exclude_archived: true,
      limit: CHANNELS_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });

    for (const channel of response.channels ?? []) {
      if (byId.size >= CHANNELS_MAX_TOTAL) break;
      const id = typeof channel.id === "string" ? channel.id.trim() : "";
      const name = typeof channel.name === "string" ? channel.name.trim() : "";
      if (!SLACK_ID_PATTERN.test(id) || name.length === 0) continue;
      if (channel.is_archived === true) continue;
      if (isChannelExternallyShared(channel)) continue;
      byId.set(id, {
        id,
        name: name.slice(0, 100),
        isPrivate: Boolean(channel.is_private),
      });
    }

    const nextCursor = response.response_metadata?.next_cursor?.trim();
    if (!nextCursor) break;
    cursor = nextCursor;
  }

  return [...byId.values()].sort(
    (a, b) => a.name.localeCompare(b.name, "pl") || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export interface SlackChannelInfo {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
  readonly isArchived: boolean;
  readonly isExtShared: boolean;
}

/** Sprawdza kanał po stronie Slacka (`conversations.info`), zwracając nazwę, prywatność, archiwizację i współdzielenie. */
export async function fetchSlackChannelInfo(client: WebClient, channelId: string): Promise<SlackChannelInfo | null> {
  const response = await client.conversations.info({ channel: channelId });
  const channel = response.channel;
  if (!channel || typeof channel.id !== "string" || typeof channel.name !== "string") {
    return null;
  }
  const name = channel.name.trim().slice(0, 100);
  if (!name) return null;
  return {
    id: channel.id.trim(),
    name,
    isPrivate: Boolean(channel.is_private),
    isArchived: Boolean(channel.is_archived),
    isExtShared: isChannelExternallyShared(channel),
  };
}
