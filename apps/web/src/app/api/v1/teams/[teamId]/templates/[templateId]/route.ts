import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteIssueTemplate, getIssueTemplate, updateIssueTemplate } from "@/server/issue-templates-service";

export const dynamic = "force-dynamic";

export const GET = route<{ teamId: string; templateId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  const templateId = parseUuidParam(params.templateId, "templateId", "Niepoprawny identyfikator szablonu");
  return getIssueTemplate(caller, teamId, templateId);
});

export const PATCH = route<{ teamId: string; templateId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  const templateId = parseUuidParam(params.templateId, "templateId", "Niepoprawny identyfikator szablonu");
  return updateIssueTemplate(caller, teamId, templateId, await readJson(request));
});

export const DELETE = route<{ teamId: string; templateId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
    const templateId = parseUuidParam(params.templateId, "templateId", "Niepoprawny identyfikator szablonu");
    await deleteIssueTemplate(caller, teamId, templateId);
  },
  { status: 204 },
);
