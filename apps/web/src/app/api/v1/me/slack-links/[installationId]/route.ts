import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { removeMySlackLink } from "@/server/slack-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ installationId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const installationId = parseUuidParam(
      params.installationId,
      "installationId",
      "Niepoprawny identyfikator instalacji",
    );
    await removeMySlackLink(caller, installationId);
  },
  { status: 204 },
);
