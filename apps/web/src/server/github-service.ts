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
import { deleteAppInstallation, getRepositoryPullRequest } from "./github-app";
import { parseGithubPullRequestUrl } from "./github-links";
import {
  deleteGithubInstallation as removeGithubInstallation,
  getTeamGithubAutomation as readTeamGithubAutomation,
  listGithubInstallations,
  parseWebhookPullRequest,
  storeAndLinkManualPullRequest,
  tryLinkExistingIssuePullRequest,
  UNKNOWN_PULL_REQUEST_MESSAGE,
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
    configured: config.githubAppConfigured,
    installations,
  };
}

const REPOSITORY_NOT_CONNECTED_MESSAGE = "To repozytorium nie jest połączone z KivoTasks";
const PR_NOT_FOUND_IN_GITHUB_MESSAGE = "Nie znaleziono tego pull requesta w GitHubie";
const GITHUB_UNAVAILABLE_MESSAGE = "GitHub jest chwilowo niedostępny";

/** Odłącza instalację GitHub w firmie i best-effort odinstalowuje aplikację w GitHubie. */
export async function deleteGithubInstallation(caller: Caller, installationId: string): Promise<void> {
  await assertIntegrationsManagePermission(caller);
  const githubInstallationId = await removeGithubInstallation(caller, installationId);
  if (githubInstallationId === null) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono instalacji GitHub");
  }
  if (config.githubAppConfigured) {
    try {
      await deleteAppInstallation(githubInstallationId);
    } catch (error) {
      console.warn(
        "[kivotasks.github] Nie udało się odinstalować aplikacji w GitHubie:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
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

/** Ręczne powiązanie zadania z pull requestem z połączonego repozytorium (`kivotasks.issues.write`). */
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

  const initial = await tryLinkExistingIssuePullRequest(caller, issueId, parsedUrl);
  if (initial.kind === "issue_not_found") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (initial.kind === "linked") {
    return initial.result;
  }
  if (initial.kind === "repository_not_connected") {
    throw new ApiFailure(422, "VALIDATION_FAILED", REPOSITORY_NOT_CONNECTED_MESSAGE, [
      { field: "url", message: REPOSITORY_NOT_CONNECTED_MESSAGE },
    ]);
  }

  if (!config.githubAppConfigured) {
    throw new ApiFailure(422, "VALIDATION_FAILED", UNKNOWN_PULL_REQUEST_MESSAGE, [
      { field: "url", message: UNKNOWN_PULL_REQUEST_MESSAGE },
    ]);
  }

  let rawPullRequest: Record<string, unknown> | null;
  try {
    rawPullRequest = await getRepositoryPullRequest(
      initial.repository.githubInstallationId,
      initial.repository.fullName,
      parsedUrl.number,
    );
  } catch {
    throw new ApiFailure(503, "INTERNAL_ERROR", GITHUB_UNAVAILABLE_MESSAGE);
  }

  if (rawPullRequest === null) {
    throw new ApiFailure(422, "VALIDATION_FAILED", PR_NOT_FOUND_IN_GITHUB_MESSAGE, [
      { field: "url", message: PR_NOT_FOUND_IN_GITHUB_MESSAGE },
    ]);
  }

  const parsedPr = parseWebhookPullRequest(rawPullRequest);
  if (!parsedPr) {
    throw new ApiFailure(503, "INTERNAL_ERROR", GITHUB_UNAVAILABLE_MESSAGE);
  }

  const saved = await storeAndLinkManualPullRequest(caller, issueId, initial.repository.id, parsedPr);
  if (saved.kind === "issue_not_found") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zadania");
  }
  if (saved.kind === "repository_not_connected") {
    throw new ApiFailure(422, "VALIDATION_FAILED", REPOSITORY_NOT_CONNECTED_MESSAGE, [
      { field: "url", message: REPOSITORY_NOT_CONNECTED_MESSAGE },
    ]);
  }
  return saved.result;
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
