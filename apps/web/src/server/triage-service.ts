import "server-only";
import {
  AcceptTriageInput,
  DeclineTriageInput,
  KIVOTASKS_PERMISSIONS,
  UpdateTeamTriageSettingsInput,
  type IntakeTeamsList,
  type IssueDetail,
  type TeamMember,
  type TeamTriageSettings,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { resolveValidMentions } from "./collaboration-service";
import { assertAssigneeIsTeamMember } from "./issues-service";
import { getIssuesStore } from "./issues-store";
import { notifyIssueAssigned, resolveAssignmentActorName, shouldNotifyIssueAssignment } from "./notifications";
import {
  assertPermissionScope,
  canCommentOnIssue,
  canReadTeamIssues,
  canWriteTeamIssues,
  hasTeamOrOrgScope,
  PERMISSION_DENIED_MESSAGE,
  readableIssueScope,
  requireAuthorizedSnapshot,
} from "./permissions";
import { requireTeamAccess } from "./teams-service";

/** Odczyt ustawień triage zespołu oraz liczby oczekujących zgłoszeń (ADR-0108). */
export async function getTeamTriageSettings(caller: Caller, teamId: string): Promise<TeamTriageSettings> {
  await requireTeamAccess(caller, teamId, "read");
  const settings = await getIssuesStore().getTeamTriageSettings(caller, teamId);
  if (!settings) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return settings;
}

/** Włączenie albo wyłączenie triage zespołu (`kivotasks.teams.manage` na zespole). */
export async function updateTeamTriageSettings(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
): Promise<TeamTriageSettings> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamTriageSettingsInput.parse(rawInput);
  const updated = await getIssuesStore().updateTeamTriageSettings(caller, teamId, input.enabled);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return updated;
}

/**
 * Aktywne zespoły z włączonym triage, w których zalogowana osoba nie ma jeszcze `issues.write`.
 * Wymaga dostępu do produktu oraz `issues.write` o zakresie innym niż `NONE`.
 */
export async function listIntakeTeams(caller: Caller): Promise<IntakeTeamsList> {
  const writeScope = await assertPermissionScope(caller, KIVOTASKS_PERMISSIONS.keys["issues.write"]);
  if (!hasTeamOrOrgScope(writeScope)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  if (writeScope.type === "ORGANIZATION") {
    return { teams: [] };
  }
  const teams = await getIssuesStore().listIntakeTeams(caller, writeScope.unitIds);
  return { teams };
}

/**
 * Przyjmuje zgłoszenie z kolejki triage do wybranego statusu zespołu (ADR-0108).
 * Zgłaszający bez uprawnień do zespołu dostaje `404`; członek bez `issues.write` dostaje `403`.
 */
export async function acceptTriageIssue(caller: Caller, issueId: string, rawInput: unknown): Promise<IssueDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const existing = await store.findIssueLocationById(caller, issueId);
  if (!existing || !canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const input = AcceptTriageInput.parse(rawInput);

  let teamMembers: TeamMember[] = [];
  if (
    input.assigneeAccountId !== undefined &&
    input.assigneeAccountId !== null &&
    input.assigneeAccountId !== existing.assigneeAccountId
  ) {
    teamMembers = await assertAssigneeIsTeamMember(caller.organizationId, existing.teamId, input.assigneeAccountId);
  }

  const readScope = readableIssueScope(snapshot);
  const result = await store.acceptTriageIssue(caller, issueId, input, readScope);
  if (!result) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }

  if (
    input.assigneeAccountId !== undefined &&
    result.issue.assigneeAccountId &&
    shouldNotifyIssueAssignment({
      previousAssigneeAccountId: result.previousAssigneeAccountId,
      nextAssigneeAccountId: result.issue.assigneeAccountId,
      actorAccountId: caller.accountId,
    })
  ) {
    await notifyIssueAssigned({
      organizationId: caller.organizationId,
      recipientAccountId: result.issue.assigneeAccountId,
      issue: result.issue,
      teamName: existing.teamName,
      actorName: resolveAssignmentActorName(caller, teamMembers),
    });
  }

  return {
    ...result.issue,
    viewerCanComment: canCommentOnIssue(
      snapshot,
      { teamId: result.issue.teamId, projectId: result.issue.project?.id ?? null },
      result.issue.viewerAccess,
    ),
  };
}

/**
 * Odrzuca zgłoszenie z kolejki triage albo oznacza je jako duplikat innego widocznego zadania (ADR-0108).
 * Opcjonalny komentarz zapisywany jest w zadaniu, a zgłaszający dostaje powiadomienie `TRIAGE_DECLINED`.
 */
export async function declineTriageIssue(caller: Caller, issueId: string, rawInput: unknown): Promise<IssueDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const existing = await store.findIssueLocationById(caller, issueId);
  if (!existing || !canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const input = DeclineTriageInput.parse(rawInput);
  if (input.comment?.includes("\u0000")) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "comment", message: "Treść komentarza nie może zawierać znaku NUL" },
    ]);
  }

  if (input.duplicateOfId !== undefined) {
    if (input.duplicateOfId === issueId) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
    }
    const target = await store.findIssueLocationById(caller, input.duplicateOfId);
    if (!target || !canReadTeamIssues(snapshot, target.teamId)) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
    }
  }

  const mentionedAccountIds = input.comment
    ? await resolveValidMentions(caller.organizationId, existing.teamId, input.comment)
    : [];

  const updated = await store.declineTriageIssue(
    caller,
    issueId,
    {
      comment: input.comment,
      mentionedAccountIds,
      duplicateOfId: input.duplicateOfId,
    },
    readableIssueScope(snapshot),
  );
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  return {
    ...updated,
    viewerCanComment: canCommentOnIssue(
      snapshot,
      { teamId: updated.teamId, projectId: updated.project?.id ?? null },
      updated.viewerAccess,
    ),
  };
}
