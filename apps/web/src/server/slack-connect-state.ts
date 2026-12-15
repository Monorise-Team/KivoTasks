import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/**
 * Podpisany parametr `state` oraz ciasteczko `nonce` dla przepływu „Połącz ze Slackiem” (etap 4h, ADR-0114).
 * Korzysta z `SLACK_STATE_SECRET` z własnym przedrostkiem celu (`kivotasks.slack.connect.v1`), więc tokenu
 * przycisku „Połącz konto” (`kivotasks.slack.link.v1`) nie da się podstawić w przepływie OAuth i odwrotnie.
 */

export const SLACK_CONNECT_COOKIE_NAME = "kivotasks_slack_connect";
export const SLACK_CONNECT_COOKIE_PATH = "/api/integrations/slack/callback";
export const SLACK_CONNECT_STATE_TTL_MS = 10 * 60_000;

const PURPOSE = "kivotasks.slack.connect.v1";
const BASE64URL_PART_REGEX = /^[A-Za-z0-9_-]+$/;

export interface SlackConnectStateActor {
  readonly organizationId: string;
  readonly accountId: string;
}

export interface CreatedSlackConnectState {
  readonly state: string;
  readonly nonce: string;
  readonly expiresAt: Date;
}

export interface VerifySlackConnectStateInput extends SlackConnectStateActor {
  readonly nonce: string | null | undefined;
}

/** Wspólne opcje ciasteczka nonce (HttpOnly, SameSite=Lax, path `/api/integrations/slack/callback`). */
export function slackConnectCookieOptions(expires: Date) {
  return {
    expires,
    httpOnly: true,
    secure: config.appUrl.startsWith("https://"),
    sameSite: "lax" as const,
    path: SLACK_CONNECT_COOKIE_PATH,
  };
}

function sign(secret: string, payloadPart: string): Buffer {
  return createHmac("sha256", secret).update(`${PURPOSE}.${payloadPart}`, "utf8").digest();
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Tworzy podpisany HMAC-SHA256 parametr `state` ważny 10 minut (`<base64url(payload)>.<base64url(hmac)>`)
 * oraz 16-bajtowy jednorazowy `nonce` do zapisania w ciasteczku `HttpOnly`.
 */
export function createSlackConnectState(
  actor: SlackConnectStateActor,
  now: Date = new Date(),
): CreatedSlackConnectState {
  const secret = config.slackStateSecret;
  if (!secret) {
    throw new Error("Slack state secret is not configured");
  }

  const nonce = randomBytes(16).toString("base64url");
  const expiresAtMs = now.getTime() + SLACK_CONNECT_STATE_TTL_MS;
  const payload = {
    o: actor.organizationId,
    a: actor.accountId,
    n: nonce,
    e: expiresAtMs,
  };

  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signaturePart = sign(secret, payloadPart).toString("base64url");

  return {
    state: `${payloadPart}.${signaturePart}`,
    nonce,
    expiresAt: new Date(expiresAtMs),
  };
}

/**
 * Weryfikuje podpisany parametr `state` wobec bieżącej sesji (`organizationId`, `accountId`) oraz `nonce`
 * z ciasteczka. Dla dowolnych błędnych danych zwraca `false` i nigdy nie rzuca wyjątku.
 */
export function verifySlackConnectState(
  state: string | null | undefined,
  expected: VerifySlackConnectStateInput,
  now: Date = new Date(),
): boolean {
  try {
    const secret = config.slackStateSecret;
    if (!secret) return false;
    if (
      typeof state !== "string" ||
      !state ||
      typeof expected.organizationId !== "string" ||
      !expected.organizationId ||
      typeof expected.accountId !== "string" ||
      !expected.accountId ||
      typeof expected.nonce !== "string" ||
      !expected.nonce
    ) {
      return false;
    }

    const dotIndex = state.indexOf(".");
    if (dotIndex <= 0 || dotIndex !== state.lastIndexOf(".")) {
      return false;
    }
    const payloadPart = state.slice(0, dotIndex);
    const signaturePart = state.slice(dotIndex + 1);
    if (!payloadPart || !signaturePart) return false;
    if (!BASE64URL_PART_REGEX.test(payloadPart) || !BASE64URL_PART_REGEX.test(signaturePart)) {
      return false;
    }

    const expectedSig = sign(secret, payloadPart);
    const providedSig = Buffer.from(signaturePart, "base64url");
    if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
      return false;
    }

    const decoded: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return false;
    }
    const record = decoded as Record<string, unknown>;
    if (
      typeof record.o !== "string" ||
      typeof record.a !== "string" ||
      typeof record.n !== "string" ||
      typeof record.e !== "number" ||
      !Number.isFinite(record.e)
    ) {
      return false;
    }

    if (record.e <= now.getTime()) {
      return false;
    }

    return (
      constantTimeStringEqual(record.o, expected.organizationId) &&
      constantTimeStringEqual(record.a, expected.accountId) &&
      constantTimeStringEqual(record.n, expected.nonce)
    );
  } catch {
    return false;
  }
}
