import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedSlackApiCall {
  readonly method: string;
  readonly authorization: string | null;
  readonly params: Record<string, unknown>;
}

export interface SlackStubResponse {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body: Record<string, unknown>;
}

export type SlackStubHandler = (
  call: RecordedSlackApiCall,
) => SlackStubResponse | Record<string, unknown> | Promise<SlackStubResponse | Record<string, unknown>>;

export interface FakeSlackApiServer {
  readonly baseUrl: string;
  readonly calls: RecordedSlackApiCall[];
  on(method: string, handler: SlackStubHandler): void;
  reset(): void;
  close(): Promise<void>;
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseSlackParams(contentType: string, rawBody: string): Record<string, unknown> {
  if (!rawBody) return {};
  if (contentType.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  const form = new URLSearchParams(rawBody);
  const result: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if ((value.startsWith("{") && value.endsWith("}")) || (value.startsWith("[") && value.endsWith("]"))) {
      try {
        result[key] = JSON.parse(value);
        continue;
      } catch {
        // Zostawiamy surowy tekst, gdy to nie JSON.
      }
    }
    result[key] = value;
  }
  return result;
}

function isFullStubResponse(value: SlackStubResponse | Record<string, unknown>): value is SlackStubResponse {
  return "body" in value && typeof value.body === "object" && value.body !== null;
}

/**
 * Lokalna zaślepka HTTP dla Slack Web API (`SLACK_API_URL`) do testów integracyjnych.
 * Rejestruje wszystkie wywołania `WebClient` i pozwala nadpisywać odpowiedzi dla wybranych metod.
 */
export async function startFakeSlackApiServer(): Promise<FakeSlackApiServer> {
  const calls: RecordedSlackApiCall[] = [];
  const handlers = new Map<string, SlackStubHandler>();

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    const method = pathname.replace(/^\/+/, "");
    const contentType = req.headers["content-type"] ?? "";
    const rawBody = await readRequestBody(req);
    const call: RecordedSlackApiCall = {
      method,
      authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : null,
      params: parseSlackParams(contentType, rawBody),
    };
    calls.push(call);

    const handler = handlers.get(method);
    const rawResult = handler ? await handler(call) : { ok: true };
    const response: SlackStubResponse = isFullStubResponse(rawResult) ? rawResult : { status: 200, body: rawResult };

    res.writeHead(response.status ?? 200, {
      "Content-Type": "application/json; charset=utf-8",
      ...(response.headers ?? {}),
    });
    res.end(JSON.stringify(response.body));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    calls,
    on(method: string, handler: SlackStubHandler) {
      handlers.set(method, handler);
    },
    reset() {
      calls.length = 0;
      handlers.clear();
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
