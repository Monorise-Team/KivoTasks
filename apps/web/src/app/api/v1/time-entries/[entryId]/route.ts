import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteTimeEntry, updateTimeEntry } from "@/server/time-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ entryId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const entryId = parseUuidParam(params.entryId, "entryId", "Niepoprawny identyfikator wpisu czasu");
  return updateTimeEntry(caller, entryId, await readJson(request));
});

export const DELETE = route<{ entryId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const entryId = parseUuidParam(params.entryId, "entryId", "Niepoprawny identyfikator wpisu czasu");
    await deleteTimeEntry(caller, entryId);
  },
  { status: 204 },
);
