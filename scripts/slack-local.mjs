/**
 * Wspólne dla `pnpm slack:app` i `pnpm slack:relay` (ADR-0114, etap 4h-2): odczyt i zapis `apps/web/.env.local`
 * bez wypisywania wartości, stałe lokalnej aplikacji Slack i zamiana wiadomości Socket Mode na żądania HTTP Slacka.
 */
import { createHmac } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const root = join(import.meta.dirname, "..");
export const envPath = join(root, "apps/web/.env.local");

/** Port lokalnego adresu HTTPS powrotu z autoryzacji Slacka (Slack nie przyjmuje adresów `http://`). */
export const DEFAULT_REDIRECT_PORT = 3797;
export const REDIRECT_PATH = "/slack/oauth/callback";

/** Wartości z `.env.local` (bez cudzysłowów, ostatnia wygrywa). */
export function readEnv() {
  if (!existsSync(envPath)) return {};
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return values;
}

/**
 * Zmienia albo dopisuje zmienne w `.env.local` i usuwa wskazane, zostawia resztę pliku (prawa 600).
 * Nowe zmienne trafiają na koniec pod komentarzem `header`.
 */
export function writeEnv(values, { remove = [], header } = {}) {
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").replace(/\n*$/, "").split("\n") : [];
  const pending = new Map(Object.entries(values));
  const removed = new Set(remove);
  const output = [];
  for (const line of lines) {
    const key = line.match(/^([A-Z0-9_]+)=/)?.[1];
    if (key && removed.has(key)) continue;
    if (key && values[key] !== undefined) {
      if (pending.has(key)) {
        output.push(`${key}=${pending.get(key)}`);
        pending.delete(key);
      }
      continue;
    }
    output.push(line);
  }
  if (pending.size) {
    output.push("", `# ${header ?? "Aplikacja Slack KivoTasks (ADR-0114)"}. Tylko lokalnie, nie commituj.`);
    for (const [key, value] of pending) output.push(`${key}=${value}`);
  }
  writeFileSync(envPath, `${output.join("\n")}\n`, { mode: 0o600 });
  chmodSync(envPath, 0o600);
}

/** Lokalny adres HTTPS powrotu z autoryzacji, który obsługuje `pnpm slack:relay`. */
export function localRedirectUrl(port = DEFAULT_REDIRECT_PORT) {
  return `https://localhost:${port}${REDIRECT_PATH}`;
}

/**
 * Żądanie HTTP, jakie Slack wysłałby do KivoTasks w trybie adresów HTTP, z wiadomości Socket Mode:
 * zdarzenia jako JSON, polecenia jako formularz, interakcje jako formularz z polem `payload`.
 */
export function toHttpRequest(type, body) {
  if (type === "events_api") {
    return { kind: "events", contentType: "application/json", raw: JSON.stringify(body) };
  }
  if (type === "slash_commands") {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(body ?? {})) {
      if (value !== undefined && value !== null) form.append(key, String(value));
    }
    return { kind: "commands", contentType: "application/x-www-form-urlencoded", raw: form.toString() };
  }
  if (type === "interactive") {
    const raw = new URLSearchParams({ payload: JSON.stringify(body) }).toString();
    return { kind: "interactions", contentType: "application/x-www-form-urlencoded", raw };
  }
  return null;
}

/** Podpis Slacka `v0` (HMAC SHA-256 z `v0:<czas>:<treść>`), sprawdzany przez KivoTasks jak na produkcji. */
export function signSlackRequest(signingSecret, timestamp, raw) {
  return `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
}

/**
 * Treść potwierdzenia dla Slacka z odpowiedzi KivoTasks: JSON (okno, `response_action`, wiadomość widoczna tylko
 * dla osoby) albo nic; zdarzenia potwierdzamy bez treści. Gdy KivoTasks nie odpowiada, polecenie dostaje krótką
 * informację.
 */
export function ackPayload(type, result) {
  if (type === "events_api") return undefined;
  if (result.status === 0 && type === "slash_commands") {
    return { response_type: "ephemeral", text: "Lokalny KivoTasks nie odpowiada. Uruchom `pnpm dev`." };
  }
  if (result.status < 200 || result.status >= 300 || !result.text.trim()) return undefined;
  if (result.contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(result.text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return type === "slash_commands" ? { text: result.text } : undefined;
}

/** Krótki opis do konsoli bez treści: rodzaj zdarzenia, polecenie albo typ interakcji. */
export function describeEnvelope(type, body) {
  if (type === "events_api") return `zdarzenie ${body?.event?.type ?? body?.type ?? "?"}`;
  if (type === "slash_commands") return `polecenie ${body?.command ?? "?"}`;
  if (type === "interactive") {
    const callback = body?.callback_id ?? body?.view?.callback_id ?? body?.actions?.[0]?.action_id;
    return `interakcja ${[body?.type, callback].filter(Boolean).join(" ")}`;
  }
  return type;
}
