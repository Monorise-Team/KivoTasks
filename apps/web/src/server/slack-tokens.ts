import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ApiFailure } from "./api";
import { config } from "./config";

/**
 * Szyfrowanie tokenów Slacka (etap 4h, ADR-0114): token bota i token odświeżania przechowujemy w
 * `slack_installations` tylko jako szyfrogram AES-256-GCM z losowym 12-bajtowym IV i danymi dodatkowymi (AAD)
 * wiążącymi go z firmą, instalacją i polem. Szyfrogramu tokenu jednej przestrzeni nie da się więc przenieść do
 * innej przestrzeni, innej firmy ani innego pola: odszyfrowanie się nie powiedzie.
 *
 * Format: `v1.<idKlucza>.<iv>.<szyfrogram>.<znacznik>` (base64url). Klucze z `SLACK_TOKEN_ENCRYPTION_KEYS`
 * (`id:base64`, pierwszy szyfruje, wszystkie odszyfrowują), co pozwala wymienić klucz bez przestoju.
 * Tokenów ani kluczy nigdy nie wypisujemy w logach i odpowiedziach.
 */

const VERSION = "v1";
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export const SLACK_ENCRYPTION_NOT_CONFIGURED_MESSAGE = "Szyfrowanie tokenów Slacka nie jest skonfigurowane";

export interface SlackTokenKeyring {
  readonly activeKeyId: string;
  readonly keys: ReadonlyMap<string, Buffer>;
}

/** Pole instalacji, którego dotyczy szyfrogram (część AAD). */
export type SlackTokenField = "bot_token" | "refresh_token";

export interface SlackTokenContext {
  readonly organizationId: string;
  readonly installationId: string;
  readonly field: SlackTokenField;
}

/** Odczytuje klucze z wpisów `id:base64`; błędny wpis kończy się wyjątkiem (bez treści klucza). */
export function parseSlackKeyring(entries: readonly string[]): SlackTokenKeyring | null {
  if (entries.length === 0) return null;
  const keys = new Map<string, Buffer>();
  let activeKeyId = "";
  for (const entry of entries) {
    const separator = entry.indexOf(":");
    const id = separator > 0 ? entry.slice(0, separator) : "";
    const material = separator > 0 ? Buffer.from(entry.slice(separator + 1), "base64") : Buffer.alloc(0);
    if (!KEY_ID_PATTERN.test(id) || material.length !== 32) {
      throw new Error(`Niepoprawny wpis klucza tokenów Slacka „${id || "?"}”: oczekiwano id:base64 z 32 bajtami`);
    }
    if (keys.has(id)) {
      throw new Error(`Powtórzony identyfikator klucza tokenów Slacka „${id}”`);
    }
    keys.set(id, material);
    if (!activeKeyId) activeKeyId = id;
  }
  return { activeKeyId, keys };
}

function keyring(): SlackTokenKeyring {
  let parsed: SlackTokenKeyring | null;
  try {
    parsed = parseSlackKeyring(config.slackTokenEncryptionKeys);
  } catch (error) {
    console.error(`[kivotasks.slack] ${error instanceof Error ? error.message : "Błąd konfiguracji kluczy"}`);
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_ENCRYPTION_NOT_CONFIGURED_MESSAGE);
  }
  if (!parsed) {
    console.error("[kivotasks.slack] Brak SLACK_TOKEN_ENCRYPTION_KEYS");
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_ENCRYPTION_NOT_CONFIGURED_MESSAGE);
  }
  return parsed;
}

function aad(context: SlackTokenContext): Buffer {
  return Buffer.from(`kivotasks:slack:${context.organizationId}:${context.installationId}:${context.field}`, "utf8");
}

export function encryptSlackTokenWith(ring: SlackTokenKeyring, token: string, context: SlackTokenContext): string {
  const key = ring.keys.get(ring.activeKeyId);
  if (!key) throw new Error("Brak aktywnego klucza tokenów Slacka");
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LENGTH });
  cipher.setAAD(aad(context));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    ring.activeKeyId,
    iv.toString("base64url"),
    ciphertext.toString("base64url"),
    tag.toString("base64url"),
  ].join(".");
}

export function decryptSlackTokenWith(ring: SlackTokenKeyring, stored: string, context: SlackTokenContext): string {
  const parts = stored.split(".");
  if (parts.length !== 5 || parts[0] !== VERSION) {
    throw new Error("Nieznany format szyfrogramu tokenu Slacka");
  }
  const [, keyId, ivText, ciphertextText, tagText] = parts as [string, string, string, string, string];
  const key = ring.keys.get(keyId);
  if (!key) {
    throw new Error(`Brak klucza „${keyId}” do odszyfrowania tokenu Slacka`);
  }
  const iv = Buffer.from(ivText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) {
    throw new Error("Uszkodzony szyfrogram tokenu Slacka");
  }
  // Jawna długość znacznika: krótszy (obcięty) znacznik jest odrzucany, a nie akceptowany.
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAAD(aad(context));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
}

/** Szyfruje token aktywnym kluczem (`503`, gdy klucze nie są skonfigurowane). */
export function encryptSlackToken(token: string, context: SlackTokenContext): string {
  return encryptSlackTokenWith(keyring(), token, context);
}

/**
 * Odszyfrowuje token. Uszkodzony albo podmieniony szyfrogram kończy się `500` z wpisem w logu (bez tokenu i bez
 * treści klucza), żeby nigdy nie użyć cudzego tokenu.
 */
export function decryptSlackToken(stored: string, context: SlackTokenContext): string {
  const ring = keyring();
  try {
    return decryptSlackTokenWith(ring, stored, context);
  } catch (error) {
    console.error(
      `[kivotasks.slack] Nie udało się odszyfrować pola ${context.field} instalacji ${context.installationId} (${
        error instanceof Error ? error.message : "błąd"
      })`,
    );
    throw new ApiFailure(500, "INTERNAL_ERROR", "Nie udało się odczytać połączenia ze Slackiem");
  }
}
