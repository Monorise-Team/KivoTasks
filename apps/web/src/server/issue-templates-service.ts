import "server-only";
import {
  CreateIssueTemplateInput,
  UpdateIssueTemplateInput,
  type ApiErrorDetail,
  type IssueTemplate,
  type IssueTemplatesList,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { listTeamMembersWithAccount } from "./core-directory";
import { prismaIssueTemplatesStore, type TemplateSubtaskStoreInput } from "./issue-templates-store-prisma";
import { requireTeamAccess } from "./teams-service";

const TEMPLATE_NOT_FOUND_MESSAGE = "Nie znaleziono szablonu";
const ASSIGNEE_NOT_MEMBER_MESSAGE = "Osoba przypisana musi być członkiem zespołu z aktywnym kontem";

function normalizeSubtasks(
  subtasks: ReadonlyArray<{
    readonly title: string;
    readonly description?: string | null;
    readonly assigneeKind: TemplateSubtaskStoreInput["assigneeKind"];
    readonly assigneeAccountId?: string | null;
    readonly dueOffsetDays?: number | null;
  }>,
): TemplateSubtaskStoreInput[] {
  return subtasks.map((subtask) => ({
    title: subtask.title,
    description: subtask.description ?? null,
    assigneeKind: subtask.assigneeKind,
    assigneeAccountId: subtask.assigneeKind === "ACCOUNT" ? (subtask.assigneeAccountId ?? null) : null,
    dueOffsetDays: subtask.dueOffsetDays ?? null,
  }));
}

async function assertTemplateAssigneesAreTeamMembers(params: {
  readonly organizationId: string;
  readonly teamId: string;
  readonly assigneeAccountId?: string | null;
  readonly subtasks?: readonly TemplateSubtaskStoreInput[];
  readonly skippedSubtaskAccountIds?: ReadonlySet<string>;
}): Promise<void> {
  const checks: { readonly field: string; readonly accountId: string }[] = [];
  if (params.assigneeAccountId) {
    checks.push({ field: "assigneeAccountId", accountId: params.assigneeAccountId });
  }
  if (params.subtasks) {
    params.subtasks.forEach((subtask, index) => {
      if (subtask.assigneeKind !== "ACCOUNT" || !subtask.assigneeAccountId) return;
      if (params.skippedSubtaskAccountIds?.has(subtask.assigneeAccountId.toLowerCase())) return;
      checks.push({ field: `subtasks.${index}.assigneeAccountId`, accountId: subtask.assigneeAccountId });
    });
  }
  if (checks.length === 0) return;

  const members = await listTeamMembersWithAccount(params.organizationId, params.teamId);
  const memberIds = new Set(members.map((member) => member.accountId.toLowerCase()));
  const details: ApiErrorDetail[] = [];
  for (const check of checks) {
    if (!memberIds.has(check.accountId.toLowerCase())) {
      details.push({ field: check.field, message: ASSIGNEE_NOT_MEMBER_MESSAGE });
    }
  }
  if (details.length > 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", details);
  }
}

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
  const subtasks = normalizeSubtasks(input.subtasks);

  await assertTemplateAssigneesAreTeamMembers({
    organizationId: caller.organizationId,
    teamId,
    assigneeAccountId: input.assigneeAccountId ?? null,
    subtasks,
  });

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
    subtasks,
    sortOrder: input.sortOrder,
  });
}

/** Aktualizuje szablon zadania zespołu (`teams.manage`; `labelIds` i `subtasks` zastępują całe listy). */
export async function updateIssueTemplate(
  caller: Caller,
  teamId: string,
  templateId: string,
  rawInput: unknown,
): Promise<IssueTemplate> {
  await requireTeamAccess(caller, teamId, "manage");
  const { subtasks: rawSubtasks, ...restInput } = UpdateIssueTemplateInput.parse(rawInput);
  const subtasks = rawSubtasks !== undefined ? normalizeSubtasks(rawSubtasks) : undefined;
  const needsAssigneeCheck =
    (restInput.assigneeAccountId !== undefined && restInput.assigneeAccountId !== null) ||
    (subtasks !== undefined &&
      subtasks.some((subtask) => subtask.assigneeKind === "ACCOUNT" && subtask.assigneeAccountId));

  if (needsAssigneeCheck) {
    const existing = await prismaIssueTemplatesStore.findIssueTemplateById(caller, teamId, templateId);
    if (!existing) {
      throw new ApiFailure(404, "NOT_FOUND", TEMPLATE_NOT_FOUND_MESSAGE);
    }
    const existingSubtaskAccountIds = new Set<string>();
    for (const subtask of existing.subtasks) {
      if (subtask.assigneeKind === "ACCOUNT" && subtask.assigneeAccountId) {
        existingSubtaskAccountIds.add(subtask.assigneeAccountId.toLowerCase());
      }
    }
    await assertTemplateAssigneesAreTeamMembers({
      organizationId: caller.organizationId,
      teamId,
      assigneeAccountId: restInput.assigneeAccountId ?? null,
      subtasks,
      skippedSubtaskAccountIds: existingSubtaskAccountIds,
    });
  }

  const updated = await prismaIssueTemplatesStore.updateIssueTemplate(caller, teamId, templateId, {
    ...restInput,
    ...(subtasks !== undefined ? { subtasks } : {}),
  });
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
