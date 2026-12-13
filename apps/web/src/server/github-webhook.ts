import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { config } from "./config";
import { GITHUB_WEBHOOK_MAX_BYTES, verifyGithubWebhookSignature } from "./github-links";
import {
  findOrganizationIdByInstallation,
  findWebhookDeliveryResult,
  processOrganizationWebhookDelivery,
  recordStandaloneWebhookDelivery,
} from "./github-store-prisma";

class PayloadTooLargeSignal extends Error {
  constructor() {
    super("Payload too large");
  }
}

class UnreadableBodySignal extends Error {
  constructor() {
    super("Unreadable body");
  }
}

function webhookJson(status: number, body: unknown): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function readBoundedWebhookBody(request: NextRequest, maxBytes: number): Promise<Uint8Array> {
  const body = request.body;
  if (!body) {
    return new Uint8Array(0);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PayloadTooLargeSignal();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeSignal) throw error;
    throw new UnreadableBodySignal();
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredHeader(request: NextRequest, name: string): string | null {
  const value = request.headers.get(name)?.trim() ?? "";
  if (value.length === 0 || value.length > 100) {
    return null;
  }
  return value;
}

function extractAction(payload: Record<string, unknown>): string | null {
  if (typeof payload.action !== "string") return null;
  const trimmed = payload.action.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 100) : null;
}

function extractInstallationId(payload: Record<string, unknown>): bigint | null {
  if (!isPlainRecord(payload.installation)) return null;
  const id = payload.installation.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
    return null;
  }
  return BigInt(id);
}

/**
 * Obsługuje podpisany webhook GitHub (`POST /api/integrations/github/webhook`, ADR-0112).
 * Odpowiedzi błędów są celowo ogólne i nie ujawniają szczegółów konfiguracji ani danych wewnętrznych.
 */
export async function handleGithubWebhookRequest(request: NextRequest): Promise<NextResponse> {
  const secret = config.githubWebhookSecret;
  if (!secret) {
    return webhookJson(503, { error: "Integracja z GitHubem nie jest skonfigurowana" });
  }

  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number(rawContentLength.trim());
    if (Number.isFinite(parsedLength) && parsedLength > GITHUB_WEBHOOK_MAX_BYTES) {
      return webhookJson(413, { error: "Treść żądania przekracza dozwolony rozmiar" });
    }
  }

  let rawBody: Uint8Array;
  try {
    rawBody = await readBoundedWebhookBody(request, GITHUB_WEBHOOK_MAX_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeSignal) {
      return webhookJson(413, { error: "Treść żądania przekracza dozwolony rozmiar" });
    }
    return webhookJson(400, { error: "Niepoprawne żądanie" });
  }

  // Podpis weryfikujemy zawsze na surowym ciele PRZED parsowaniem JSON i sprawdzaniem nagłówków.
  if (!verifyGithubWebhookSignature(rawBody, request.headers.get("x-hub-signature-256"), secret)) {
    return webhookJson(401, { error: "Niepoprawny podpis" });
  }

  const event = readRequiredHeader(request, "x-github-event");
  const deliveryId = readRequiredHeader(request, "x-github-delivery");
  if (!event || !deliveryId) {
    return webhookJson(400, { error: "Brak wymaganych nagłówków" });
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(Buffer.from(rawBody).toString("utf8"));
  } catch {
    return webhookJson(400, { error: "Niepoprawne żądanie" });
  }
  if (!isPlainRecord(parsedBody)) {
    return webhookJson(400, { error: "Niepoprawne żądanie" });
  }

  const action = extractAction(parsedBody);
  const githubInstallationId = extractInstallationId(parsedBody);
  const now = new Date();

  let organizationId: string | null = null;
  try {
    const existingResult = await findWebhookDeliveryResult(deliveryId);
    if (existingResult === "PROCESSED" || existingResult === "IGNORED") {
      return webhookJson(200, { data: { result: "IGNORED" } });
    }

    if (githubInstallationId === null) {
      await recordStandaloneWebhookDelivery({
        deliveryId,
        event,
        action,
        githubInstallationId: null,
        organizationId: null,
        result: "IGNORED",
        receivedAt: now,
      });
      return webhookJson(200, { data: { result: "IGNORED" } });
    }

    organizationId = await findOrganizationIdByInstallation(githubInstallationId);
    if (organizationId === null) {
      await recordStandaloneWebhookDelivery({
        deliveryId,
        event,
        action,
        githubInstallationId,
        organizationId: null,
        result: "IGNORED",
        receivedAt: now,
      });
      return webhookJson(200, { data: { result: "IGNORED" } });
    }

    const result = await processOrganizationWebhookDelivery({
      deliveryId,
      event,
      action,
      githubInstallationId,
      organizationId,
      payload: parsedBody,
      now,
    });
    return webhookJson(200, { data: { result } });
  } catch (error) {
    console.error(
      `[kivotasks.github.webhook] Błąd przetwarzania dostarczenia ${deliveryId} (${event}):`,
      error instanceof Error ? error.name : "UnknownError",
    );
    try {
      await recordStandaloneWebhookDelivery({
        deliveryId,
        event,
        action,
        githubInstallationId,
        organizationId,
        result: "FAILED",
        receivedAt: now,
      });
    } catch {
      // Nie maskujemy odpowiedzi 500, gdy baza nie pozwoliła zapisać stanu FAILED.
    }
    return webhookJson(500, { error: "Wewnętrzny błąd serwera" });
  }
}
