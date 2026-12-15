import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { disconnectSlackInstallation, updateSlackInstallation } from "@/server/slack-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ installationId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const installationId = parseUuidParam(
    params.installationId,
    "installationId",
    "Niepoprawny identyfikator instalacji",
  );
  return updateSlackInstallation(caller, installationId, await readJson(request));
});

export const DELETE = route<{ installationId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const installationId = parseUuidParam(
      params.installationId,
      "installationId",
      "Niepoprawny identyfikator instalacji",
    );
    await disconnectSlackInstallation(caller, installationId);
  },
  { status: 204 },
);
