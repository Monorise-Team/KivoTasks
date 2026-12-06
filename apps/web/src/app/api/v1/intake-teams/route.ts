import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listIntakeTeams } from "@/server/triage-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listIntakeTeams(caller);
});
