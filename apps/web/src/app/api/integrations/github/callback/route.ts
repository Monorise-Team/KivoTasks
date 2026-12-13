import type { NextRequest } from "next/server";
import { handleGithubConnectCallback } from "@/server/github-connect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return handleGithubConnectCallback(request);
}
