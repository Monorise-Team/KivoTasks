import type { NextRequest } from "next/server";
import { handleSlackConnectCallback } from "@/server/slack-connect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return handleSlackConnectCallback(request);
}
