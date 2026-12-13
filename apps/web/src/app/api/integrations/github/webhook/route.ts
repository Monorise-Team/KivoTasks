import type { NextRequest } from "next/server";
import { handleGithubWebhookRequest } from "@/server/github-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handleGithubWebhookRequest(request);
}
