#!/usr/bin/env node
/**
 * Lokalna aplikacja Slack „KivoTasks” z manifestu (ADR-0114, etap 4h-2): `pnpm slack:app`.
 *
 * 1. Otwiera lokalną stronę z polem na token konfiguracyjny aplikacji Slack. Token generuje osoba zalogowana do
 *    testowej przestrzeni Slack na https://api.slack.com/apps („Your App Configuration Tokens”).
 * 2. Zakłada aplikację przez `apps.manifest.create`: Socket Mode, rotacja tokenów, uprawnienia bota z ADR-0114,
 *    skrót wiadomości, `/kivotasks`, podgląd linków i lokalny adres HTTPS powrotu z autoryzacji, razem z tokenem
 *    aplikacji do Socket Mode (`connections:write`).
 * 3. Zapisuje dane aplikacji w `apps/web/.env.local` (prawa 600) i usuwa `SLACK_API_URL` lokalnej atrapy.
 *    Tokenu konfiguracyjnego nie zapisuje. Sekretów nie wypisuje: w konsoli są tylko nazwy zmiennych i adres
 *    ustawień aplikacji.
 *
 * `--manifest` wypisuje sam manifest (bez sekretów). Zmienne: `SLACK_APP_NAME` (domyślnie „KivoTasks lokalnie”
 * z losową końcówką), `SLACK_APP_SETUP_PORT` (domyślnie 3798). Gdy aplikacja jest już zapisana (`SLACK_APP_ID`),
 * skrypt kończy się bez zmian; `--force` zakłada nową (starą usuń na https://api.slack.com/apps).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { localRedirectUrl, readEnv, writeEnv } from "./slack-local.mjs";

const port = Number(process.env.SLACK_APP_SETUP_PORT ?? 3798);
const force = process.argv.includes("--force");
const printOnly = process.argv.includes("--manifest");
const name = process.env.SLACK_APP_NAME?.trim() || `KivoTasks lokalnie ${randomBytes(2).toString("hex")}`;
const timeoutMs = 60 * 60 * 1000;
const maxBodyBytes = 8 * 1024;

/** Zakresy bota z ADR-0114 (te same co `SLACK_OAUTH_BOT_SCOPES` w `apps/web/src/server/slack-connect.ts`). */
const BOT_SCOPES = [
  "commands",
  "chat:write",
  "chat:write.public",
  "channels:read",
  "groups:read",
  "links:read",
  "links:write",
];
/** `SLACK_MESSAGE_SHORTCUT_CALLBACK_ID` w `apps/web/src/server/slack-modal.ts`. */
const SHORTCUT_CALLBACK_ID = "kivotasks_create_issue";

const env = readEnv();
const appUrl = (env.KIVOTASKS_APP_URL || "http://kivotasks.localhost:3500").replace(/\/+$/, "");
const unfurlDomain = new URL(appUrl).hostname;
const redirectUrl = env.SLACK_REDIRECT_URL?.startsWith("https://") ? env.SLACK_REDIRECT_URL : localRedirectUrl();

function buildManifest({ withUnfurl }) {
  return {
    display_information: {
      name,
      description: "Zadania KivoTasks ze Slacka: lokalna aplikacja testowa Monorise (ADR-0114).",
    },
    features: {
      bot_user: { display_name: "KivoTasks", always_online: false },
      shortcuts: [
        {
          name: "Nowe zadanie w KivoTasks",
          type: "message",
          callback_id: SHORTCUT_CALLBACK_ID,
          description: "Tworzy zadanie KivoTasks z tej wiadomości",
        },
      ],
      slash_commands: [
        {
          command: "/kivotasks",
          description: "Nowe zadanie w KivoTasks",
          usage_hint: "[tytuł zadania]",
          should_escape: false,
        },
      ],
      ...(withUnfurl ? { unfurl_domains: [unfurlDomain] } : {}),
    },
    oauth_config: {
      redirect_urls: [redirectUrl],
      scopes: { bot: BOT_SCOPES },
    },
    settings: {
      event_subscriptions: { bot_events: ["app_uninstalled", "tokens_revoked", "link_shared"] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: true,
    },
  };
}

if (printOnly) {
  console.log(JSON.stringify(buildManifest({ withUnfurl: true }), null, 2));
  process.exit(0);
}

if (env.SLACK_APP_ID && !force) {
  console.log(
    `apps/web/.env.local ma już aplikację Slack (${env.SLACK_APP_ID}). ` +
      "Nową zakładasz przez `pnpm slack:app -- --force` (starą usuń na https://api.slack.com/apps).",
  );
  process.exit(0);
}

const csrf = randomBytes(24).toString("base64url");
let appId = "";
let finished = false;

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function page(title, body) {
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<meta name="referrer" content="same-origin">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:42rem;margin:4rem auto;padding:0 1rem}
input{font:inherit;width:100%;padding:.5rem;box-sizing:border-box}button{font:inherit;padding:.6rem 1.2rem;margin-top:1rem}
code{font-size:.9em}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

function tokenForm(action, label, field, placeholder) {
  return `<form method="post" action="${action}" autocomplete="off">
<input type="hidden" name="csrf" value="${csrf}">
<label for="${field}">${escapeHtml(label)}</label>
<input id="${field}" name="${field}" type="password" placeholder="${escapeHtml(placeholder)}" required autofocus
 autocomplete="off" spellcheck="false">
<button type="submit">Dalej</button></form>`;
}

const startPage = page(
  "Aplikacja Slack dla lokalnego KivoTasks",
  `<p>W testowej przestrzeni Slack powstanie aplikacja <strong>${escapeHtml(name)}</strong>: Socket Mode,
skrót wiadomości, polecenie <code>/kivotasks</code> i podgląd linków do <code>${escapeHtml(unfurlDomain)}</code>,
bez czytania historii kanałów i adresów e-mail (ADR-0114).</p>
<ol>
<li>Otwórz <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">api.slack.com/apps</a> po
zalogowaniu do testowej przestrzeni.</li>
<li>Na dole strony, w części „Your App Configuration Tokens”, kliknij „Generate Token”, wybierz testową przestrzeń
i potwierdź.</li>
<li>Skopiuj „Access Token” (zaczyna się od <code>xoxe.xoxp-</code>) i wklej go poniżej.</li>
</ol>
${tokenForm("/create", "Token konfiguracyjny", "config_token", "xoxe.xoxp-…")}
<p>Token służy tylko do założenia aplikacji. Skrypt go nie zapisuje, a Slack unieważnia go po 12 godzinach.
Dane aplikacji trafią prosto do <code>apps/web/.env.local</code>.</p>`,
);

function appTokenPage(note) {
  return page(
    "Jeszcze token aplikacji",
    `<p>Aplikacja <strong>${escapeHtml(name)}</strong> (${escapeHtml(appId)}) powstała${note ? `, ${escapeHtml(note)}` : ""}.
Do Socket Mode potrzebny jest jeszcze token aplikacji.</p>
<ol>
<li>Otwórz <a href="https://api.slack.com/apps/${encodeURIComponent(appId)}/general" target="_blank"
rel="noreferrer">ustawienia aplikacji</a>, część „App-Level Tokens”.</li>
<li>Kliknij „Generate Token and Scopes”, wpisz nazwę <code>relay</code>, dodaj zakres <code>connections:write</code>
i kliknij „Generate”.</li>
<li>Skopiuj token (zaczyna się od <code>xapp-</code>) i wklej go poniżej.</li>
</ol>
${tokenForm("/app-token", "Token aplikacji", "app_token", "xapp-…")}`,
  );
}

const doneConsole = (saved) =>
  `Aplikacja ${name} (${appId}) gotowa: https://api.slack.com/apps/${appId}\n` +
  `apps/web/.env.local: zapisano ${saved.join(", ")}; usunięto SLACK_API_URL (atrapa).\n` +
  "Dalej: uruchom ponownie serwer KivoTasks, potem `pnpm slack:relay` i na stronie „Integracje” „Połącz ze Slackiem”.";

const donePage = () =>
  page(
    "Gotowe",
    `<p>Aplikacja <strong>${escapeHtml(name)}</strong> powstała, a jej dane są w <code>apps/web/.env.local</code>.
Możesz zamknąć tę kartę.</p>
<p>Dalej: uruchom ponownie serwer KivoTasks i <code>pnpm slack:relay</code>, potem na stronie „Integracje” wybierz
„Połącz ze Slackiem”. Przy pierwszym powrocie ze Slacka przeglądarka ostrzeże o lokalnym certyfikacie
<code>localhost</code>: to adres przekaźnika na tym komputerze.</p>`,
  );

const SLACK_ERRORS = {
  invalid_auth: "Token jest nieważny. Wygeneruj nowy token konfiguracyjny.",
  not_authed: "Brak tokenu. Wklej token konfiguracyjny.",
  token_expired: "Token wygasł. Wygeneruj nowy token konfiguracyjny.",
  token_revoked: "Token został unieważniony. Wygeneruj nowy token konfiguracyjny.",
  not_allowed_token_type: "To nie jest token konfiguracyjny (zaczyna się od xoxe.xoxp-).",
  ratelimited: "Slack prosi o chwilę przerwy. Spróbuj ponownie za minutę.",
};

class SlackSetupError extends Error {}

/** Wywołanie Web API Slacka tokenem z nagłówka; treść jako formularz (manifest jako tekst JSON). */
async function slackApi(method, token, params) {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 429) {
    return { ok: false, error: "ratelimited", retryAfter: Number(response.headers.get("retry-after") ?? 60) };
  }
  if (!response.ok) throw new SlackSetupError(`Slack odpowiedział HTTP ${response.status}.`);
  return response.json();
}

/** Opis błędów manifestu bez wartości z odpowiedzi poza komunikatem i wskaźnikiem pola. */
function manifestErrors(data) {
  return (Array.isArray(data.errors) ? data.errors : [])
    .map((error) => [error?.pointer, error?.message].filter((part) => typeof part === "string").join(": "))
    .filter(Boolean);
}

async function createApp(configToken) {
  let withUnfurl = true;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const data = await slackApi("apps.manifest.create", configToken, {
      manifest: JSON.stringify(buildManifest({ withUnfurl })),
      generate_app_token: "true",
    });
    if (data.ok) {
      const credentials = data.credentials ?? {};
      for (const field of ["client_id", "client_secret", "signing_secret"]) {
        if (typeof credentials[field] !== "string" || !credentials[field]) {
          throw new SlackSetupError(`Odpowiedź Slacka bez pola ${field}.`);
        }
      }
      if (typeof data.app_id !== "string" || !/^A[A-Z0-9]+$/.test(data.app_id)) {
        throw new SlackSetupError("Odpowiedź Slacka bez identyfikatora aplikacji.");
      }
      const appToken = typeof data.app_token === "string" && data.app_token.startsWith("xapp-") ? data.app_token : "";
      return { appId: data.app_id, credentials, appToken, withUnfurl };
    }
    const errors = data.error === "invalid_manifest" ? manifestErrors(data) : [];
    if (withUnfurl && errors.some((line) => line.includes("unfurl_domains"))) {
      console.warn(`Slack nie przyjął domeny podglądu linków ${unfurlDomain}; zakładam aplikację bez podglądu.`);
      withUnfurl = false;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      continue;
    }
    if (errors.length) throw new SlackSetupError(`Slack odrzucił manifest: ${errors.join("; ")}`);
    throw new SlackSetupError(SLACK_ERRORS[data.error] ?? `Slack odpowiedział błędem ${data.error ?? "nieznanym"}.`);
  }
  throw new SlackSetupError("Nie udało się założyć aplikacji.");
}

function saveApp({ credentials, appToken }) {
  const current = readEnv();
  const values = {
    SLACK_APP_ID: appId,
    SLACK_CLIENT_ID: credentials.client_id,
    SLACK_CLIENT_SECRET: credentials.client_secret,
    SLACK_SIGNING_SECRET: credentials.signing_secret,
    SLACK_REDIRECT_URL: redirectUrl,
    SLACK_STATE_SECRET: current.SLACK_STATE_SECRET || randomBytes(32).toString("base64url"),
    SLACK_TOKEN_ENCRYPTION_KEYS: current.SLACK_TOKEN_ENCRYPTION_KEYS || `local1:${randomBytes(32).toString("base64")}`,
  };
  if (appToken) values.SLACK_APP_TOKEN = appToken;
  writeEnv(values, {
    remove: appToken ? ["SLACK_API_URL"] : ["SLACK_API_URL", "SLACK_APP_TOKEN"],
    header: "Aplikacja Slack KivoTasks (pnpm slack:app, ADR-0114)",
  });
  return Object.keys(values);
}

function sameCsrf(received) {
  const expected = Buffer.from(csrf);
  const actual = Buffer.from(String(received ?? ""));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Formularz tylko z tej strony: adres 127.0.0.1, ten sam origin i jednorazowy znacznik CSRF. Strona ma politykę
 * `same-origin`, bo przy `no-referrer` przeglądarka wysyła formularz z `Origin: null`.
 */
async function readForm(request) {
  if (request.headers.host !== `127.0.0.1:${port}`) return null;
  const origin = request.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}`) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) return null;
    chunks.push(chunk);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  return sameCsrf(form.get("csrf")) ? form : null;
}

/** Token bez spacji, końców linii i niewidocznych znaków, które czasem dochodzą przy kopiowaniu. */
function cleanToken(value) {
  return String(value ?? "").replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "");
}

/** Formularz z wcześniejszego uruchomienia skryptu (inny znacznik CSRF) albo spoza tej strony. */
function rejectStalePage(send) {
  console.warn("Odrzucono formularz: strona z wcześniejszego uruchomienia skryptu albo spoza 127.0.0.1.");
  return send(
    400,
    page(
      "Odśwież stronę",
      "<p>Ta strona pochodzi z wcześniejszego uruchomienia skryptu. Token jest w porządku, ale trzeba go wkleić " +
        'na świeżej stronie. <a href="/">Otwórz ją ponownie</a> i wklej token jeszcze raz.</p>',
    ),
  );
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const send = (status, html) => {
    response.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
    });
    response.end(html);
  };
  if (request.headers.host !== `127.0.0.1:${port}`) return send(421, page("Zły adres", ""));
  if (finished) return send(410, page("Już gotowe", "<p>Ta karta nie jest już potrzebna.</p>"));

  if (request.method === "GET" && url.pathname === "/") {
    return send(200, appId ? appTokenPage("") : startPage);
  }

  if (request.method === "POST" && url.pathname === "/create" && !appId) {
    const form = await readForm(request);
    if (!form) return rejectStalePage(send);
    const configToken = cleanToken(form.get("config_token"));
    if (!/^xoxe\.xoxp-[A-Za-z0-9-]+$/.test(configToken)) {
      console.warn(`Odrzucono token konfiguracyjny: zły format (długość ${configToken.length}).`);
      return send(
        400,
        page(
          "Niepoprawny token",
          "<p>Token konfiguracyjny zaczyna się od <code>xoxe.xoxp-</code>. Skopiuj „Access Token”, nie „Refresh " +
            'Token”. <a href="/">Wróć</a></p>',
        ),
      );
    }
    try {
      const created = await createApp(configToken);
      appId = created.appId;
      const note = created.withUnfurl ? "" : `bez podglądu linków (Slack nie przyjął domeny ${unfurlDomain})`;
      const saved = saveApp(created);
      if (!created.appToken) {
        console.log(`Aplikacja ${name} (${appId}) założona; czekam na token aplikacji (xapp-) na stronie.`);
        return send(200, appTokenPage(note));
      }
      finished = true;
      console.log(doneConsole(saved));
      if (note) console.log(`Uwaga: ${note}.`);
      send(200, donePage());
      setTimeout(() => process.exit(0), 200);
    } catch (error) {
      const message = error instanceof SlackSetupError ? error.message : "Nie udało się połączyć ze Slackiem.";
      console.error(message);
      send(502, page("Nie udało się", `<p>${escapeHtml(message)}</p><p><a href="/">Wróć</a></p>`));
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/app-token" && appId) {
    const form = await readForm(request);
    if (!form) return rejectStalePage(send);
    const appToken = cleanToken(form.get("app_token"));
    if (!/^xapp-[A-Za-z0-9-]+$/.test(appToken)) {
      console.warn(`Odrzucono token aplikacji: zły format (długość ${appToken.length}).`);
      return send(400, page("Niepoprawny token", '<p>Wklej token aplikacji (xapp-…). <a href="/">Wróć</a></p>'));
    }
    writeEnv({ SLACK_APP_TOKEN: appToken }, { header: "Aplikacja Slack KivoTasks (pnpm slack:app, ADR-0114)" });
    finished = true;
    console.log(doneConsole(["SLACK_APP_TOKEN"]));
    send(200, donePage());
    setTimeout(() => process.exit(0), 200);
    return;
  }

  send(404, page("Nie ma takiej strony", ""));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Otwórz http://127.0.0.1:${port}/ i wklej token konfiguracyjny Slacka (aplikacja „${name}”).`);
});
setTimeout(() => {
  console.error("Minęła godzina bez tokenu. Uruchom skrypt ponownie.");
  process.exit(1);
}, timeoutMs).unref();
