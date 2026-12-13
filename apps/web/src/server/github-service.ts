import "server-only";
import {
  LinkIssuePullRequestInput,
  UpdateTeamGithubAutomationInput,
  type GithubIntegration,
  type TeamGithubAutomation,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { config } from "./config";
import { parseGithubPullRequestUrl } from "./github-links";
import {
  deleteGithubInstallation as removeGithubInstallation,
  getTeamGithubAutomation as readTeamGithubAutomation,
  linkIssuePullRequest as storeLinkIssuePullRequest,
  listGithubInstallations,
  unlinkIssuePullRequest as storeUnlinkIssuePullRequest,
  updateTeamGithubAutomation as storeUpdateTeamGithubAutomation,
  type LinkIssuePullRequestResult,
} from "./github-store-prisma";
import { assertIssueNotArchived } from "./issue-helpers";
import { getIssuesStore } from "./issues-store";
import {
  assertIntegrationsManagePermission,
  canReadTeamIssues,
  canWriteTeamIssues,
  PERMISSION_DENIED_MESSAGE,
  requireAuthorizedSnapshot,
} from "./permissions";
import { requireTeamAccess } from "./teams-service";

/** Stan integracji z GitHubem w firmie (wymaga `kivotasks.integrations.manage` w zakresie całej firmy). */
export async function getGithubIntegration(caller: Caller): Promise<GithubIntegration> {
  await assertIntegrationsManagePermission(caller);
  const installations = await listGithubInstallations(caller);
  return {
    configured: Boolean(config.githubWebhookSecret),
    installations,
  };
}

/** Odłącza instalację GitHub w firmie (aplikację w GitHubie odinstalowuje się osobno w GitHubie). */
export async function deleteGithubInstallation(caller: Caller, installationId: string): Promise<void> {
  await assertIntegrationsManagePermission(caller);
  const deleted = await removeGithubInstallation(caller, installationId);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono instalacji GitHub");
  }
}

/** Automatyczne statusy zespołu dla pull requestów (odczyt dla osób widzących zespół). */
export async function getTeamGithubAutomation(caller: Caller, teamId: string): Promise<TeamGithubAutomation> {
  await requireTeamAccess(caller, teamId, "read");
  const automation = await readTeamGithubAutomation(caller, teamId);
  if (!automation) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return automation;
}

/** Zapisuje wybrane reguły automatycznych statusów zespołu (`kivotasks.teams.manage` na zespole). */
export async function updateTeamGithubAutomation(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
): Promise<TeamGithubAutomation> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamGithubAutomationInput.parse(rawInput);
  const updated = await storeUpdateTeamGithubAutomation(caller, teamId, input.rules);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return updated;
}

async function assertWritableIssueAccess(caller: Caller, issueId: string): Promise<void> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const existing = await getIssuesStore().findIssueLocationById(caller, issueId);
  if (!existing || !canReadTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (!canWriteTeamIssues(snapshot, existing.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  assertIssueNotArchived(existing);
}

/** Ręczne powiązanie zadania ze znanym pull requestem z połączonego repozytorium (`kivotasks.issues.write`). */
export async function linkIssuePullRequest(
  caller: Caller,
  issueId: string,
  rawInput: unknown,
): Promise<LinkIssuePullRequestResult> {
  await assertWritableIssueAccess(caller, issueId);
  const input = LinkIssuePullRequestInput.parse(rawInput);
  const parsedUrl = parseGithubPullRequestUrl(input.url);
  if (!parsedUrl) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "url", message: "Podaj adres pull requesta w GitHubie, np. https://github.com/acme/skaner/pull/7" },
    ]);
  }
  const result = await storeLinkIssuePullRequest(caller, issueId, parsedUrl);
  if (!result) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  return result;
}

/** Usuwa ręczne powiązanie zadania z pull requestem (`kivotasks.issues.write`; automatyczne powiązania zwracają 422). */
export async function unlinkIssuePullRequest(caller: Caller, issueId: string, pullRequestId: string): Promise<void> {
  await assertWritableIssueAccess(caller, issueId);
  const outcome = await storeUnlinkIssuePullRequest(caller, issueId, pullRequestId);
  if (outcome === "issue_not_found") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (outcome === "link_not_found") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono powiązania z pull requestem");
  }
}
