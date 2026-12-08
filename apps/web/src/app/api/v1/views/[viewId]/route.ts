import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteSavedView, getSavedView, updateSavedView } from "@/server/saved-views-service";

export const dynamic = "force-dynamic";

export const GET = route<{ viewId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const viewId = parseUuidParam(params.viewId, "viewId", "Niepoprawny identyfikator widoku");
  return getSavedView(caller, viewId);
});

export const PATCH = route<{ viewId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const viewId = parseUuidParam(params.viewId, "viewId", "Niepoprawny identyfikator widoku");
  return updateSavedView(caller, viewId, await readJson(request));
});

export const DELETE = route<{ viewId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const viewId = parseUuidParam(params.viewId, "viewId", "Niepoprawny identyfikator widoku");
    await deleteSavedView(caller, viewId);
  },
  { status: 204 },
);
