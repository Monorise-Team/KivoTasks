import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { undoTeamImport } from "@/server/imports-service";

export const dynamic = "force-dynamic";

export const POST = route<{ importId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const importId = parseUuidParam(params.importId, "importId", "Niepoprawny identyfikator importu");
  return undoTeamImport(caller, importId);
});
