import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Sprawdzanie żądań od Slacka (etap 4h, ADR-0114). Slack podpisuje każde żądanie (Events API, interakcje,
 * polecenia) nagłówkiem `X-Slack-Signature: v0=<hex>`, czyli HMAC SHA-256 sekretem podpisywania z
 * `v0:<X-Slack-Request-Timestamp>:<surowa treść>`. Treść czytamy dopiero po sprawdzeniu limitu rozmiaru i podpisu.
 */

/** Największa treść żądania Slacka, którą czytamy (okna z wieloma polami mieszczą się z dużym zapasem). */
export const SLACK_REQUEST_MAX_BYTES = 512 * 1024;

/** Żądanie starsze (albo z zegarem późniejszym) niż 5 minut odrzucamy, co chroni przed powtórzeniem. */
export const SLACK_SIGNATURE_MAX_AGE_SECONDS = 5 * 60;

const TIMESTAMP_PATTERN = /^[0-9]{1,12}$/;
const SIGNATURE_PATTERN = /^v0=[0-9a-f]{64}$/;

function toBuffer(body: Uint8Array | string): Buffer {
  return typeof body === "string"
    ? Buffer.from(body, "utf8")
    : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

/** Podpis `v0=<hex>` dla treści i znacznika czasu (także do podpisywania żądań w testach i w `pnpm slack:relay`). */
export function computeSlackSignature(secret: string, timestamp: string, rawBody: Uint8Array | string): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`v0:${timestamp}:`, "utf8");
  hmac.update(toBuffer(rawBody));
  return `v0=${hmac.digest("hex")}`;
}

export interface VerifySlackSignatureInput {
  readonly secret: string;
  /** Nagłówek `X-Slack-Request-Timestamp` (sekundy od 1970). */
  readonly timestamp: string | null | undefined;
  /** Nagłówek `X-Slack-Signature`. */
  readonly signature: string | null | undefined;
  readonly rawBody: Uint8Array | string;
  readonly now?: Date;
}

/**
 * `true` tylko dla poprawnego podpisu ze znacznikiem czasu nie starszym niż 5 minut. Porównanie w stałym czasie;
 * dla dowolnych błędnych danych zwraca `false` i nigdy nie rzuca wyjątku.
 */
export function verifySlackSignature(input: VerifySlackSignatureInput): boolean {
  try {
    const { secret, timestamp, signature } = input;
    if (!secret || typeof timestamp !== "string" || typeof signature !== "string") return false;
    const trimmedTimestamp = timestamp.trim();
    const trimmedSignature = signature.trim();
    if (!TIMESTAMP_PATTERN.test(trimmedTimestamp) || !SIGNATURE_PATTERN.test(trimmedSignature)) return false;

    const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
    const age = nowSeconds - Number(trimmedTimestamp);
    if (!Number.isSafeInteger(age) || Math.abs(age) > SLACK_SIGNATURE_MAX_AGE_SECONDS) return false;

    const expected = Buffer.from(computeSlackSignature(secret, trimmedTimestamp, input.rawBody), "utf8");
    const provided = Buffer.from(trimmedSignature, "utf8");
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}
