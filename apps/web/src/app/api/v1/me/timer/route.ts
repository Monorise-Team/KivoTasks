import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getMyTimer, stopTimer } from "@/server/time-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getMyTimer(caller);
});

export const DELETE = route(async ({ request }) => {
  const caller = await requireUser(request);
  return stopTimer(caller);
});
