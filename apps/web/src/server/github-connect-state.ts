import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/** Ciasteczko wiążące podpisany parametr `state` z przeglądarką rozpoczynającą „Połącz z GitHubem”. */
export const GITHUB_CONNECT_COOKIE_NAME = "kivotasks_github_connect";
export const GITHUB_CONNECT_COOKIE_PATH = "/api/integrations/github";
export const GITHUB_CONNECT_STATE_TTL_MS = 10 * 60_000;

const BASE64URL_PART_REGEX = /^[A-Za-z0-9_-]+$/;

export interface GithubConnectStateActor {
  readonly organizationId: string;
  readonly accountId: string;
}

export interface CreatedGithubConnectState {
  readonly state: string;
  readonly nonce: string;
  readonly expiresAt: Date;
}

export interface VerifyGithubConnectStateInput extends GithubConnectStateActor {
  readonly nonce: string | null | undefined;
}

/** Wspólne opcje ciasteczka nonce (HttpOnly, SameSite=Lax, path `/api/integrations/github`). */
export function githubConnectCookieOptions(expires: Date) {
  return {
    expires,
    httpOnly: true,
    secure: config.appUrl.startsWith("https://"),
    sameSite: "lax" as const,
    path: GITHUB_CONNECT_COOKIE_PATH,
  };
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
export function createGithubConnectState(
  actor: GithubConnectStateActor,
  now: Date = new Date(),
): CreatedGithubConnectState {
  const secret = config.githubConnectStateSecret;
  if (!secret) {
    throw new Error("GitHub connect state secret is not configured");
  }

  const nonce = randomBytes(16).toString("base64url");
  const expiresAtMs = now.getTime() + GITHUB_CONNECT_STATE_TTL_MS;
  const payload = {
    o: actor.organizationId,
    a: actor.accountId,
    n: nonce,
    e: expiresAtMs,
  };

  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signaturePart = createHmac("sha256", secret).update(payloadPart).digest().toString("base64url");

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
export function verifyGithubConnectState(
  state: string | null | undefined,
  expected: VerifyGithubConnectStateInput,
  now: Date = new Date(),
): boolean {
  try {
    const secret = config.githubConnectStateSecret;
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

    const expectedSig = createHmac("sha256", secret).update(payloadPart).digest();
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
