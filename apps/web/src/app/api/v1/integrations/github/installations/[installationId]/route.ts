import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteGithubInstallation } from "@/server/github-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ installationId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const installationId = parseUuidParam(
      params.installationId,
      "installationId",
      "Niepoprawny identyfikator instalacji",
    );
    await deleteGithubInstallation(caller, installationId);
  },
  { status: 204 },
);
