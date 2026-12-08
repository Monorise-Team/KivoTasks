import "server-only";
import {
  CreateIssueTemplateInput,
  UpdateIssueTemplateInput,
  type IssueTemplate,
  type IssueTemplatesList,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { assertAssigneeIsTeamMember } from "./issues-service";
import { prismaIssueTemplatesStore } from "./issue-templates-store-prisma";
import { requireTeamAccess } from "./teams-service";

const TEMPLATE_NOT_FOUND_MESSAGE = "Nie znaleziono szablonu";

/** Lista szablonów zadań zespołu posortowana według `sortOrder`, następnie `name`. */
export async function listIssueTemplates(caller: Caller, teamId: string): Promise<IssueTemplatesList> {
  await requireTeamAccess(caller, teamId, "read");
  const templates = await prismaIssueTemplatesStore.listIssueTemplates(caller, teamId);
  return { templates };
}

/** Szczegóły pojedynczego szablonu zadań zespołu (`404`, gdy szablon nie istnieje w zespole). */
export async function getIssueTemplate(caller: Caller, teamId: string, templateId: string): Promise<IssueTemplate> {
  await requireTeamAccess(caller, teamId, "read");
  const template = await prismaIssueTemplatesStore.findIssueTemplateById(caller, teamId, templateId);
  if (!template) {
    throw new ApiFailure(404, "NOT_FOUND", TEMPLATE_NOT_FOUND_MESSAGE);
  }
  return template;
}

/** Tworzy szablon zadania zespołu (`teams.manage`, limit 50 szablonów w zespole). */
export async function createIssueTemplate(caller: Caller, teamId: string, rawInput: unknown): Promise<IssueTemplate> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = CreateIssueTemplateInput.parse(rawInput);

  if (input.assigneeAccountId) {
    await assertAssigneeIsTeamMember(caller.organizationId, teamId, input.assigneeAccountId);
  }

  return prismaIssueTemplatesStore.createIssueTemplate(caller, {
    teamId,
    name: input.name,
    description: input.description ?? null,
    title: input.title,
    issueDescription: input.issueDescription ?? null,
    stateId: input.stateId ?? null,
    priority: input.priority,
    estimate: input.estimate ?? null,
    assigneeAccountId: input.assigneeAccountId ?? null,
    projectId: input.projectId ?? null,
    labelIds: input.labelIds,
    sortOrder: input.sortOrder,
  });
}

/** Aktualizuje szablon zadania zespołu (`teams.manage`; `labelIds` zastępuje całą listę etykiet). */
export async function updateIssueTemplate(
  caller: Caller,
  teamId: string,
  templateId: string,
  rawInput: unknown,
): Promise<IssueTemplate> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateIssueTemplateInput.parse(rawInput);

  if (input.assigneeAccountId !== undefined && input.assigneeAccountId !== null) {
    const existing = await prismaIssueTemplatesStore.findIssueTemplateById(caller, teamId, templateId);
    if (!existing) {
      throw new ApiFailure(404, "NOT_FOUND", TEMPLATE_NOT_FOUND_MESSAGE);
    }
    await assertAssigneeIsTeamMember(caller.organizationId, teamId, input.assigneeAccountId);
  }

  const updated = await prismaIssueTemplatesStore.updateIssueTemplate(caller, teamId, templateId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", TEMPLATE_NOT_FOUND_MESSAGE);
  }
  return updated;
}

/** Trwale usuwa szablon zadania zespołu (`204`, wymaga `teams.manage`). */
export async function deleteIssueTemplate(caller: Caller, teamId: string, templateId: string): Promise<void> {
  await requireTeamAccess(caller, teamId, "manage");
  const deleted = await prismaIssueTemplatesStore.deleteIssueTemplate(caller, teamId, templateId);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", TEMPLATE_NOT_FOUND_MESSAGE);
  }
}
