#!/usr/bin/env node
/**
 * Lokalna aplikacja GitHub „KivoTasks” z manifestu (ADR-0112, etap 4g-2): `pnpm github:app`.
 *
 * 1. Zakłada kanał smee.io na webhooki (albo bierze istniejący `GITHUB_WEBHOOK_PROXY_URL`).
 * 2. Otwiera lokalną stronę z formularzem do GitHuba; tam osoba z prawami administratora organizacji klika
 *    „Create GitHub App”.
 * 3. GitHub wraca z jednorazowym kodem, a skrypt zamienia go na dane aplikacji i zapisuje je w
 *    `apps/web/.env.local` (prawa 600). Sekretów nie wypisuje: w konsoli są tylko nazwy zmiennych i adres
 *    ustawień aplikacji.
 *
 * Zmienne: `GITHUB_APP_OWNER` (organizacja, domyślnie Monorise-Team), `GITHUB_APP_NAME` (domyślnie
 * „KivoTasks lokalnie” z losową końcówką), `GITHUB_APP_SETUP_PORT` (domyślnie 3798). Gdy aplikacja jest już
 * zapisana, skrypt kończy się bez zmian; `--force` zakłada nową (starą usuń w ustawieniach GitHuba).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const envPath = join(root, "apps/web/.env.local");
const owner = process.env.GITHUB_APP_OWNER?.trim() || "Monorise-Team";
const name = process.env.GITHUB_APP_NAME?.trim() || `KivoTasks lokalnie ${randomBytes(2).toString("hex")}`;
const port = Number(process.env.GITHUB_APP_SETUP_PORT ?? 3798);
const force = process.argv.includes("--force");
const timeoutMs = 15 * 60 * 1000;

/** Wartości z `.env.local` (bez cudzysłowów, ostatnia wygrywa). */
function readEnv() {
  if (!existsSync(envPath)) return {};
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return values;
}

/** Zmienia albo dopisuje zmienne w `.env.local`, zostawia resztę pliku. */
function writeEnv(values) {
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").replace(/\n*$/, "").split("\n") : [];
  const pending = new Map(Object.entries(values));
  const output = [];
  for (const line of lines) {
    const key = line.match(/^([A-Z0-9_]+)=/)?.[1];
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
    output.push("", "# Aplikacja GitHub KivoTasks (pnpm github:app, ADR-0112). Tylko lokalnie, nie commituj.");
    for (const [key, value] of pending) output.push(`${key}=${value}`);
  }
  writeFileSync(envPath, `${output.join("\n")}\n`, { mode: 0o600 });
  chmodSync(envPath, 0o600);
}

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function page(title, body) {
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1.2rem}</style>
</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

async function createProxyChannel() {
  const response = await fetch("https://smee.io/new", { method: "GET", redirect: "manual" });
  const location = response.headers.get("location");
  if (!location || !/^https:\/\/smee\.io\/[A-Za-z0-9]+$/.test(location)) {
    throw new Error(`smee.io nie założył kanału (HTTP ${response.status})`);
  }
  return location;
}

const env = readEnv();
if (env.GITHUB_APP_ID && !force) {
  console.log(
    `apps/web/.env.local ma już aplikację GitHub (${env.GITHUB_APP_SLUG || "bez nazwy"}). ` +
      "Nową zakładasz przez `pnpm github:app -- --force` (starą usuń w ustawieniach organizacji w GitHubie).",
  );
  process.exit(0);
}

const appUrl = (env.KIVOTASKS_APP_URL || "http://kivotasks.localhost:3500").replace(/\/+$/, "");
const proxyUrl = env.GITHUB_WEBHOOK_PROXY_URL || (await createProxyChannel());
const state = randomBytes(24).toString("base64url");
const manifest = {
  name,
  url: "https://github.com/Monorise-Team/KivoTasks",
  description: "KivoTasks lokalnie: pull requesty przy zadaniach i automatyczne statusy, tylko odczyt (ADR-0112).",
  hook_attributes: { url: proxyUrl, active: true },
  redirect_url: `http://127.0.0.1:${port}/callback`,
  callback_urls: [`${appUrl}/api/integrations/github/callback`],
  request_oauth_on_install: true,
  setup_on_update: false,
  public: false,
  default_permissions: { metadata: "read", pull_requests: "read" },
  default_events: ["pull_request", "pull_request_review"],
};
const formAction = `https://github.com/organizations/${encodeURIComponent(owner)}/settings/apps/new?state=${state}`;

function sameState(received) {
  const expected = Buffer.from(state);
  const actual = Buffer.from(String(received ?? ""));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function convert(code) {
  const response = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "KivoTasks-setup",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status !== 201) throw new Error(`GitHub nie zamienił kodu na aplikację (HTTP ${response.status})`);
  const app = await response.json();
  for (const field of ["id", "slug", "client_id", "client_secret", "webhook_secret", "pem"]) {
    if (!app[field]) throw new Error(`Odpowiedź GitHuba bez pola ${field}`);
  }
  return app;
}

let finished = false;
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const send = (status, html) => {
    response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    response.end(html);
  };
  if (request.method === "GET" && url.pathname === "/") {
    send(
      200,
      page(
        "Aplikacja GitHub dla lokalnego KivoTasks",
        `<p>Na GitHubie powstanie prywatna aplikacja <strong>${escapeHtml(name)}</strong> w organizacji
<strong>${escapeHtml(owner)}</strong>: tylko odczyt metadanych i pull requestów, bez dostępu do kodu. Webhooki trafią
przez kanał smee.io do lokalnego KivoTasks.</p>
<form method="post" action="${escapeHtml(formAction)}">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<button type="submit">Dalej do GitHuba</button></form>
<p>Na GitHubie kliknij „Create GitHub App”. Dane aplikacji trafią prosto do <code>apps/web/.env.local</code>.</p>`,
      ),
    );
    return;
  }
  if (request.method === "GET" && url.pathname === "/callback") {
    if (finished) return send(410, page("Już gotowe", "<p>Ta karta nie jest już potrzebna.</p>"));
    const code = url.searchParams.get("code");
    if (!code || !sameState(url.searchParams.get("state"))) {
      return send(
        400,
        page("Niepoprawny powrót z GitHuba", "<p>Uruchom <code>pnpm github:app</code> jeszcze raz.</p>"),
      );
    }
    try {
      const app = await convert(code);
      const current = readEnv();
      writeEnv({
        GITHUB_APP_ID: String(app.id),
        GITHUB_APP_SLUG: app.slug,
        GITHUB_APP_CLIENT_ID: app.client_id,
        GITHUB_APP_CLIENT_SECRET: app.client_secret,
        GITHUB_APP_PRIVATE_KEY: Buffer.from(app.pem).toString("base64"),
        GITHUB_WEBHOOK_SECRET: app.webhook_secret,
        GITHUB_CONNECT_STATE_SECRET: current.GITHUB_CONNECT_STATE_SECRET || randomBytes(32).toString("base64url"),
        GITHUB_WEBHOOK_PROXY_URL: proxyUrl,
      });
      finished = true;
      const settingsUrl = `https://github.com/organizations/${owner}/settings/apps/${app.slug}`;
      console.log(
        `Aplikacja ${app.slug} gotowa (${settingsUrl}).\n` +
          "apps/web/.env.local: zapisano GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, " +
          "GITHUB_APP_PRIVATE_KEY, GITHUB_WEBHOOK_SECRET, GITHUB_CONNECT_STATE_SECRET, GITHUB_WEBHOOK_PROXY_URL.\n" +
          "Dalej: uruchom ponownie serwer KivoTasks i `pnpm github:relay`.",
      );
      send(
        200,
        page(
          "Gotowe",
          `<p>Aplikacja <strong>${escapeHtml(app.slug)}</strong> powstała, a jej dane są w <code>apps/web/.env.local</code>.
Możesz zamknąć tę kartę.</p>`,
        ),
      );
      setTimeout(() => process.exit(0), 200);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Nieznany błąd");
      send(502, page("Nie udało się", "<p>Szczegóły są w konsoli. Uruchom <code>pnpm github:app</code> ponownie.</p>"));
    }
    return;
  }
  send(404, page("Nie ma takiej strony", ""));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Otwórz http://127.0.0.1:${port}/ i przejdź do GitHuba (organizacja ${owner}, aplikacja „${name}”).`);
});
setTimeout(() => {
  console.error("Minęło 15 minut bez powrotu z GitHuba. Uruchom skrypt ponownie.");
  process.exit(1);
}, timeoutMs).unref();
