import type { NextRequest } from "next/server";
import { handleSlackEventsRequest } from "@/server/slack-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handleSlackEventsRequest(request);
}
