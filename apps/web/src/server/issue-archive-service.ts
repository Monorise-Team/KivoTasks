import "server-only";
import { UpdateTeamArchiveSettingsInput, type IssueDetail, type TeamArchiveSettings } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getIssuesStore } from "./issues-store";
import {
  canCommentOnIssue,
  canReadTeamIssues,
  canWriteTeamIssues,
  PERMISSION_DENIED_MESSAGE,
  readableIssueScope,
  requireAuthorizedSnapshot,
} from "./permissions";
import { requireTeamAccess } from "./teams-service";

/**
 * Ręczna archiwizacja zadania (etap 4b-1): wymaga `issues.write` w zespole zadania. Zadanie w archiwum znika
 * z list i tablic, zostaje w wyszukiwarce i jest tylko do odczytu. Ponowna archiwizacja daje 409.
 */
export async function archiveIssue(caller: Caller, issueId: string): Promise<IssueDetail> {
  return changeIssueArchive(caller, issueId, "archive");
}

/** Przywrócenie zadania z archiwum (etap 4b-1): wymaga `issues.write`; zadanie spoza archiwum daje 409. */
export async function unarchiveIssue(caller: Caller, issueId: string): Promise<IssueDetail> {
  return changeIssueArchive(caller, issueId, "unarchive");
}

async function changeIssueArchive(
  caller: Caller,
  issueId: string,
  action: "archive" | "unarchive",
): Promise<IssueDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const store = getIssuesStore();
  const existing = await store.findIssueLocationById(caller, issueId);
  if (!existing || !canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const readScope = readableIssueScope(snapshot);
  const detail =
    action === "archive"
      ? await store.archiveIssue(caller, issueId, readScope)
      : await store.unarchiveIssue(caller, issueId, readScope);
  if (!detail) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  return {
    ...detail,
    viewerCanComment: canCommentOnIssue(
      snapshot,
      { teamId: detail.teamId, projectId: detail.project?.id ?? null },
      detail.viewerAccess,
    ),
  };
}

/** Ustawienia archiwum zespołu i liczba zadań w archiwum (odczyt zespołu). */
export async function getTeamArchiveSettings(caller: Caller, teamId: string): Promise<TeamArchiveSettings> {
  await requireTeamAccess(caller, teamId, "read");
  const settings = await getIssuesStore().getTeamArchiveSettings(caller, teamId);
  if (!settings) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return settings;
}

/** Zmiana okresów samoczynnej archiwizacji i anulowania (`kivotasks.teams.manage` na zespole). */
export async function updateTeamArchiveSettings(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
): Promise<TeamArchiveSettings> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamArchiveSettingsInput.parse(rawInput);
  const updated = await getIssuesStore().updateTeamArchiveSettings(caller, teamId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return updated;
}
