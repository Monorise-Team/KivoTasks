#!/usr/bin/env node
/**
 * Przekaźnik Slacka do lokalnego KivoTasks przez Socket Mode (ADR-0114, etap 4h-2): `pnpm slack:relay`.
 *
 * Slack nie dosięgnie komputera dewelopera, więc testowa aplikacja (`pnpm slack:app`) działa w Socket Mode:
 * - Skrypt łączy się ze Slackiem tokenem aplikacji (`SLACK_APP_TOKEN`), odbiera zdarzenia, polecenia
 *   i interakcje, zamienia je na takie same żądania HTTP jak na produkcji, podpisuje lokalnie sekretem
 *   podpisywania (`v0`) i przekazuje pod `/api/integrations/slack/{events,commands,interactions}`
 *   (`KIVOTASKS_API_URL`). Odpowiedź KivoTasks (np. okno albo wiadomość widoczna tylko dla osoby) wraca do Slacka
 *   w potwierdzeniu. Podpis sprawdza KivoTasks, tak samo jak na produkcji.
 * - Slack przyjmuje tylko adresy HTTPS powrotu z autoryzacji, więc skrypt obsługuje też `SLACK_REDIRECT_URL`
 *   (`https://localhost:3797/slack/oauth/callback`) z certyfikatem wystawionym lokalnie (w `.data/slack-relay/`)
 *   i odsyła przeglądarkę z kodem i `state` pod `/api/integrations/slack/callback` w `KIVOTASKS_APP_URL`.
 *
 * Dane nie przechodzą przez żadną usługę pośrednią. W konsoli są tylko rodzaj żądania i odpowiedź, bez treści,
 * podpisów i tokenów. Tylko aplikacja testowa: Socket Mode wyklucza Slack Marketplace.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { join } from "node:path";
import { SocketModeClient } from "@slack/socket-mode";
import {
  ackPayload,
  describeEnvelope,
  readEnv,
  REDIRECT_PATH,
  root,
  signSlackRequest,
  toHttpRequest,
} from "./slack-local.mjs";

const env = readEnv();
const missing = ["SLACK_APP_TOKEN", "SLACK_SIGNING_SECRET"].filter((key) => !env[key]);
if (missing.length) {
  console.error(`Brak ${missing.join(" i ")} w apps/web/.env.local. Najpierw \`pnpm slack:app\`.`);
  process.exit(1);
}
const apiBase = new URL(env.KIVOTASKS_API_URL || "http://kivo.localhost:3500");
const appBase = new URL(env.KIVOTASKS_APP_URL || "http://kivotasks.localhost:3500");
const callbackTarget = new URL("/api/integrations/slack/callback", appBase.origin);
const forwardTimeoutMs = 10_000;

/** Wysyła żądanie do KivoTasks na 127.0.0.1 z nagłówkiem Host lokalnej domeny (`*.localhost`). */
function forward(kind, contentType, raw, retry) {
  const path = `/api/integrations/slack/${kind}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    host: apiBase.host,
    "content-type": contentType,
    "content-length": Buffer.byteLength(raw),
    "user-agent": "KivoTasks-slack-relay",
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": signSlackRequest(env.SLACK_SIGNING_SECRET, timestamp, raw),
  };
  if (retry.num !== undefined) headers["x-slack-retry-num"] = String(retry.num);
  if (retry.reason) headers["x-slack-retry-reason"] = String(retry.reason);
  return new Promise((resolve) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port: Number(apiBase.port || 80),
        path,
        method: "POST",
        headers,
        timeout: forwardTimeoutMs,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            contentType: String(response.headers["content-type"] ?? ""),
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("timeout")));
    outgoing.on("error", () => resolve({ status: 0, contentType: "", text: "" }));
    outgoing.end(raw);
  });
}

const client = new SocketModeClient({ appToken: env.SLACK_APP_TOKEN, logLevel: "warn" });

client.on("slack_event", async ({ ack, type, body, retry_num: retryNum, retry_reason: retryReason }) => {
  const request = toHttpRequest(type, body);
  if (!request) {
    await ack().catch(() => undefined);
    return;
  }
  const result = await forward(request.kind, request.contentType, request.raw, { num: retryNum, reason: retryReason });
  const payload = ackPayload(type, result);
  await ack(payload).catch(() => undefined);
  const time = new Date().toLocaleTimeString("pl-PL");
  const retry = retryNum ? ` (powtórka ${retryNum})` : "";
  console.log(`${time} ${describeEnvelope(type, body)}${retry} → ${result.status || "brak odpowiedzi"}`);
});

client.on("connected", () => {
  console.log(`Połączono ze Slackiem (Socket Mode). Przekazuję do ${apiBase.origin}/api/integrations/slack/*`);
});
client.on("reconnecting", () => console.log("Wznawiam połączenie ze Slackiem…"));

/** Certyfikat `localhost` wystawiony lokalnie (openssl), trzymany w `.data/slack-relay/` poza repozytorium. */
function localCertificate() {
  const dir = join(root, ".data/slack-relay");
  const keyPath = join(dir, "localhost-key.pem");
  const certPath = join(dir, "localhost-cert.pem");
  if (!existsSync(keyPath) || !existsSync(certPath)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-sha256",
        "-days",
        "365",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1",
        "-addext",
        "basicConstraints=critical,CA:FALSE",
        "-addext",
        "extendedKeyUsage=serverAuth",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore" },
    );
    chmodSync(keyPath, 0o600);
  }
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

/** Odsyła przeglądarkę z powrotu Slacka (kod, `state` albo błąd) do KivoTasks; inne adresy: 404. */
function startRedirectServer() {
  const redirect = env.SLACK_REDIRECT_URL ? new URL(env.SLACK_REDIRECT_URL) : null;
  if (!redirect || redirect.protocol !== "https:" || !["localhost", "127.0.0.1"].includes(redirect.hostname)) {
    console.log("SLACK_REDIRECT_URL nie wskazuje lokalnego HTTPS: powrót z autoryzacji idzie prosto do KivoTasks.");
    return;
  }
  const port = Number(redirect.port || 443);
  const credentials = localCertificate();
  const handler = (request, response) => {
    const url = new URL(request.url ?? "/", "https://localhost");
    if (request.method !== "GET" || url.pathname !== (redirect.pathname || REDIRECT_PATH)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Nie ma takiej strony.");
      return;
    }
    const target = new URL(callbackTarget);
    for (const key of ["code", "state", "error"]) {
      const value = url.searchParams.get(key);
      if (value !== null) target.searchParams.set(key, value);
    }
    response.writeHead(302, { Location: target.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    response.end();
    console.log(`${new Date().toLocaleTimeString("pl-PL")} powrót z autoryzacji Slacka → ${callbackTarget.href}`);
  };
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createHttpsServer(credentials, handler);
    server.on("error", (error) => {
      if (host === "::1") return;
      console.error(`Nie mogę słuchać na ${host}:${port} (${error.code ?? "błąd"}).`);
    });
    server.listen(port, host);
  }
  console.log(`Powrót z autoryzacji: ${redirect.origin}${redirect.pathname} → ${callbackTarget.href}`);
}

startRedirectServer();
try {
  await client.start();
} catch (error) {
  const code = error?.data?.error ?? error?.code ?? "błąd";
  console.error(
    `Slack nie przyjął połączenia Socket Mode (${code}). Sprawdź SLACK_APP_TOKEN (zakres connections:write) ` +
      "albo załóż aplikację ponownie: `pnpm slack:app -- --force`.",
  );
  process.exit(1);
}

const stop = async () => {
  await client.disconnect().catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
