#!/usr/bin/env node
/**
 * Przekaźnik webhooków GitHub do lokalnego KivoTasks (ADR-0112, etap 4g-2): `pnpm github:relay`.
 *
 * GitHub nie dosięgnie komputera dewelopera, więc aplikacja wysyła webhooki na kanał smee.io
 * (`GITHUB_WEBHOOK_PROXY_URL` w `apps/web/.env.local`, zakłada go `pnpm github:app`). Skrypt słucha kanału
 * i przekazuje każde zdarzenie pod `POST /api/integrations/github/webhook` lokalnego KivoTasks
 * (`KIVOTASKS_API_URL`), z nagłówkami GitHuba i podpisem bez zmian. Podpis sprawdza KivoTasks.
 * W konsoli są tylko rodzaj zdarzenia, numer dostarczenia i odpowiedź, bez treści i podpisu.
 * Tylko testowe repozytoria: smee.io to usługa zewnętrzna.
 */
import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const envPath = join(root, "apps/web/.env.local");
const FORWARDED_HEADERS = [
  "content-type",
  "user-agent",
  "x-github-event",
  "x-github-delivery",
  "x-github-hook-id",
  "x-github-hook-installation-target-id",
  "x-github-hook-installation-target-type",
  "x-hub-signature-256",
];

function readEnv() {
  if (!existsSync(envPath)) return {};
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return values;
}

const env = readEnv();
const proxyUrl = env.GITHUB_WEBHOOK_PROXY_URL;
if (!proxyUrl) {
  console.error("Brak GITHUB_WEBHOOK_PROXY_URL w apps/web/.env.local. Najpierw `pnpm github:app`.");
  process.exit(1);
}
const target = new URL("/api/integrations/github/webhook", env.KIVOTASKS_API_URL || "http://kivo.localhost:3500");

/** Wysyła zdarzenie do KivoTasks na 127.0.0.1 z nagłówkiem Host lokalnej domeny (`*.localhost`). */
function forward(headers, body) {
  return new Promise((resolve) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port: Number(target.port || 80),
        path: target.pathname,
        method: "POST",
        headers: { ...headers, host: target.host, "content-length": Buffer.byteLength(body) },
        timeout: 15_000,
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("timeout")));
    outgoing.on("error", () => resolve(0));
    outgoing.end(body);
  });
}

async function handleMessage(data) {
  let event;
  try {
    event = JSON.parse(data);
  } catch {
    return;
  }
  if (!event || typeof event !== "object" || !("body" in event)) return;
  const headers = {};
  for (const name of FORWARDED_HEADERS) {
    if (typeof event[name] === "string") headers[name] = event[name];
  }
  const body = typeof event.rawBody === "string" ? event.rawBody : JSON.stringify(event.body);
  const status = await forward(headers, body);
  const time = new Date().toLocaleTimeString("pl-PL");
  const kind = [headers["x-github-event"], event.body?.action].filter(Boolean).join(".");
  console.log(`${time} ${kind || "zdarzenie"} ${headers["x-github-delivery"] ?? "-"} → ${status || "brak odpowiedzi"}`);
}

/** Czyta strumień zdarzeń (Server-Sent Events) kanału i przekazuje wiadomości po kolei. */
async function listen() {
  const response = await fetch(proxyUrl, { headers: { Accept: "text/event-stream" } });
  if (!response.ok || !response.body) throw new Error(`kanał odpowiedział HTTP ${response.status}`);
  console.log(`Słucham kanału smee.io i przekazuję do ${target.href}`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let type = "message";
      const data = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) type = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (type === "message" && data.length) await handleMessage(data.join("\n"));
    }
  }
  throw new Error("kanał zamknął połączenie");
}

for (;;) {
  try {
    await listen();
  } catch (error) {
    console.error(
      `Przerwa w połączeniu z smee.io (${error instanceof Error ? error.message : "błąd"}), ponawiam za 3 s`,
    );
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
