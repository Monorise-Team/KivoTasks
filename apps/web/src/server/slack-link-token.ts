import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/**
 * Token przycisku „Połącz konto” w Slacku (etap 4h, ADR-0114). Gdy osoba bez połączonego konta użyje skrótu albo
 * polecenia, dostaje w Slacku wiadomość widoczną tylko dla siebie z linkiem do KivoTasks z tym tokenem. Token mówi,
 * której przestrzeni i której osoby w Slacku dotyczy; po zalogowaniu osoba potwierdza połączenie z własnym kontem.
 * Nie dopasowujemy kont po adresie e-mail.
 *
 * Format: `<base64url(payload)>.<base64url(hmac)>`, HMAC SHA-256 sekretem `SLACK_STATE_SECRET` z przedrostkiem
 * celu, więc tokenu nie da się użyć jako `state` innego przepływu (np. „Połącz ze Slackiem”).
 */

export const SLACK_LINK_TOKEN_TTL_MS = 10 * 60_000;

const PURPOSE = "kivotasks.slack.link.v1";
const BASE64URL_PART_REGEX = /^[A-Za-z0-9_-]+$/;
const SLACK_ID_PATTERN = /^[A-Z0-9]{2,32}$/;
const MAX_TOKEN_LENGTH = 2000;
const MAX_USER_NAME_LENGTH = 100;

export interface SlackLinkSubject {
  /** Przestrzeń w Slacku (`team_id`). */
  readonly slackTeamId: string;
  /** Osoba w Slacku (`user_id`). */
  readonly slackUserId: string;
  /** Nazwa osoby w Slacku do pokazania na stronie potwierdzenia, np. `jan`. */
  readonly slackUserName: string;
}

export interface VerifiedSlackLinkToken extends SlackLinkSubject {
  readonly expiresAt: Date;
}

function sign(secret: string, payloadPart: string): Buffer {
  return createHmac("sha256", secret).update(`${PURPOSE}.${payloadPart}`, "utf8").digest();
}

/** Skraca nazwę osoby ze Slacka do pokazania (bez znaków sterujących, najwyżej 100 znaków). */
export function normalizeSlackUserName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return Array.from(cleaned).slice(0, MAX_USER_NAME_LENGTH).join("");
}

/** Tworzy podpisany token ważny 10 minut. Rzuca wyjątek przy braku sekretu albo niepoprawnych identyfikatorach. */
export function createSlackLinkToken(subject: SlackLinkSubject, now: Date = new Date()): string {
  const secret = config.slackStateSecret;
  if (!secret) throw new Error("Slack state secret is not configured");
  if (!SLACK_ID_PATTERN.test(subject.slackTeamId) || !SLACK_ID_PATTERN.test(subject.slackUserId)) {
    throw new Error("Invalid Slack identifiers");
  }
  const userName = normalizeSlackUserName(subject.slackUserName) || subject.slackUserId;
  const payload = {
    t: subject.slackTeamId,
    u: subject.slackUserId,
    n: userName,
    e: now.getTime() + SLACK_LINK_TOKEN_TTL_MS,
    r: randomBytes(12).toString("base64url"),
  };
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadPart}.${sign(secret, payloadPart).toString("base64url")}`;
}

/** Sprawdza podpis i ważność tokenu; dla dowolnych błędnych danych zwraca `null` i nigdy nie rzuca wyjątku. */
export function verifySlackLinkToken(
  token: string | null | undefined,
  now: Date = new Date(),
): VerifiedSlackLinkToken | null {
  try {
    const secret = config.slackStateSecret;
    if (!secret || typeof token !== "string") return null;
    const trimmed = token.trim();
    if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH) return null;

    const dotIndex = trimmed.indexOf(".");
    if (dotIndex <= 0 || dotIndex !== trimmed.lastIndexOf(".")) return null;
    const payloadPart = trimmed.slice(0, dotIndex);
    const signaturePart = trimmed.slice(dotIndex + 1);
    if (!BASE64URL_PART_REGEX.test(payloadPart) || !BASE64URL_PART_REGEX.test(signaturePart)) return null;

    const expected = sign(secret, payloadPart);
    const provided = Buffer.from(signaturePart, "base64url");
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

    const decoded: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return null;
    const record = decoded as Record<string, unknown>;
    if (
      typeof record.t !== "string" ||
      typeof record.u !== "string" ||
      typeof record.n !== "string" ||
      typeof record.e !== "number" ||
      !Number.isFinite(record.e) ||
      !SLACK_ID_PATTERN.test(record.t) ||
      !SLACK_ID_PATTERN.test(record.u)
    ) {
      return null;
    }
    if (record.e <= now.getTime()) return null;

    const userName = normalizeSlackUserName(record.n) || record.u;
    return { slackTeamId: record.t, slackUserId: record.u, slackUserName: userName, expiresAt: new Date(record.e) };
  } catch {
    return null;
  }
}
