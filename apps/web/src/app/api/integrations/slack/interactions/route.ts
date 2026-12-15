import type { NextRequest } from "next/server";
import { handleSlackInteractionsRequest } from "@/server/slack-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handleSlackInteractionsRequest(request);
}
