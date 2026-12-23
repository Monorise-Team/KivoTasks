import type { ExportWriter } from "@monorise-team/sdk/exports";
import type {
  GithubInstallationModel,
  GithubPullRequestModel,
  GithubRepositoryModel,
  IssuePullRequestModel,
  TeamGithubAutomationModel,
  TeamSlackChannelModel,
} from "@kivotasks/db";
import {
  GITHUB_ACCOUNT_TYPE_LABELS,
  GITHUB_AUTOMATION_EVENT_LABELS,
  GITHUB_PR_STATE_LABELS,
} from "@/app/app/github-ui";
import { SLACK_NOTIFICATION_EVENT_LABELS } from "@/app/app/slack-ui";
import { accountColumns, formatIssueKey, readPages, readPagesByTeam, type ExportContext } from "./data-exports";

const GITHUB_REPOSITORY_SELECTION_LABELS: Readonly<Record<GithubInstallationModel["repositorySelection"], string>> = {
  ALL: "Wszystkie repozytoria",
  SELECTED: "Wybrane repozytoria",
};

const GITHUB_LINK_KIND_LABELS: Readonly<Record<IssuePullRequestModel["kind"], string>> = {
  CLOSES: "Zamyka zadanie",
  REFERENCES: "Odwołuje się",
};

const GITHUB_LINK_SOURCE_LABELS: Readonly<Record<IssuePullRequestModel["source"], string>> = {
  BRANCH: "Nazwa gałęzi",
  TITLE: "Tytuł",
  DESCRIPTION: "Opis",
  MANUAL: "Ręcznie",
};

const SLACK_CHANNEL_PAUSE_REASON_LABELS: Readonly<Record<NonNullable<TeamSlackChannelModel["pausedReason"]>, string>> =
  {
    EXTERNALLY_SHARED: "Współdzielony z inną firmą",
    CHANNEL_UNAVAILABLE: "Kanał niedostępny",
  };

type IssuePullRequestExportRow = IssuePullRequestModel & {
  issue: { teamId: string; number: number };
  pullRequest: { repositoryId: string; number: number; title: string };
};

/** Eksportuje integracje z GitHubem oraz ustawienia kanałów Slack bez tokenów. */
export async function exportIntegrationTables(writer: ExportWriter, ctx: ExportContext): Promise<void> {
  const { organizationId, people, refs } = ctx;

  await writer.addTable<GithubInstallationModel>({
    name: "github-instalacje",
    description: "Instalacje aplikacji GitHub połączone z firmą",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      {
        key: "githubInstallationId",
        label: "Numer instalacji GitHub",
        value: (row) => String(row.githubInstallationId),
      },
      { key: "accountLogin", label: "Konto GitHub", value: (row) => row.accountLogin },
      { key: "accountType", label: "Rodzaj konta", value: (row) => GITHUB_ACCOUNT_TYPE_LABELS[row.accountType] },
      {
        key: "repositorySelection",
        label: "Zakres repozytoriów",
        value: (row) => GITHUB_REPOSITORY_SELECTION_LABELS[row.repositorySelection],
      },
      ...accountColumns(people, "connectedBy", "Połączył", (row: GithubInstallationModel) => row.connectedByAccountId),
      { key: "createdAt", label: "Data połączenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "suspendedAt", label: "Data zawieszenia", value: (row) => row.suspendedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.githubInstallation.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<GithubRepositoryModel>({
    name: "github-repozytoria",
    description: "Repozytoria GitHub dostępne dla firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "installationId", label: "Identyfikator instalacji", value: (row) => row.installationId },
      {
        key: "installationLogin",
        label: "Konto GitHub",
        value: (row) => refs.githubInstallations.get(row.installationId) ?? null,
      },
      { key: "githubRepositoryId", label: "Numer repozytorium GitHub", value: (row) => String(row.githubRepositoryId) },
      { key: "fullName", label: "Nazwa repozytorium", value: (row) => row.fullName },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.githubRepository.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<GithubPullRequestModel>({
    name: "github-pull-requesty",
    description: "Pull requesty powiązane z repozytoriami firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "repositoryId", label: "Identyfikator repozytorium", value: (row) => row.repositoryId },
      { key: "repository", label: "Repozytorium", value: (row) => refs.githubRepos.get(row.repositoryId) ?? null },
      {
        key: "githubPullRequestId",
        label: "Numer pull requesta w GitHub",
        value: (row) => String(row.githubPullRequestId),
      },
      { key: "number", label: "Numer", value: (row) => row.number },
      { key: "title", label: "Tytuł", value: (row) => row.title },
      { key: "url", label: "Adres", value: (row) => row.url },
      { key: "state", label: "Stan", value: (row) => GITHUB_PR_STATE_LABELS[row.state] },
      { key: "headBranch", label: "Gałąź", value: (row) => row.headBranch },
      { key: "authorLogin", label: "Autor (GitHub)", value: (row) => row.authorLogin },
      { key: "githubUpdatedAt", label: "Zmiana w GitHub", value: (row) => row.githubUpdatedAt },
      { key: "mergedAt", label: "Data scalenia", value: (row) => row.mergedAt },
      { key: "closedAt", label: "Data zamknięcia", value: (row) => row.closedAt },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.githubPullRequest.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssuePullRequestExportRow>({
    name: "powiazania-pull-requestow",
    description: "Powiązania zadań z pull requestami GitHub",
    columns: [
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      { key: "pullRequestId", label: "Identyfikator pull requesta", value: (row) => row.pullRequestId },
      {
        key: "repository",
        label: "Repozytorium",
        value: (row) => refs.githubRepos.get(row.pullRequest.repositoryId) ?? null,
      },
      { key: "pullRequestNumber", label: "Numer pull requesta", value: (row) => row.pullRequest.number },
      { key: "pullRequestTitle", label: "Tytuł pull requesta", value: (row) => row.pullRequest.title },
      { key: "kind", label: "Rodzaj powiązania", value: (row) => GITHUB_LINK_KIND_LABELS[row.kind] },
      { key: "source", label: "Źródło", value: (row) => GITHUB_LINK_SOURCE_LABELS[row.source] },
      ...accountColumns(people, "createdBy", "Dodał", (row: IssuePullRequestExportRow) => row.createdByAccountId),
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issuePullRequest.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [
              { issueId: { gt: after.issueId } },
              { issueId: after.issueId, pullRequestId: { gt: after.pullRequestId } },
            ],
          }),
        },
        include: {
          issue: { select: { teamId: true, number: true } },
          pullRequest: { select: { repositoryId: true, number: true, title: true } },
        },
        orderBy: [{ issueId: "asc" }, { pullRequestId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<TeamGithubAutomationModel>({
    name: "github-automatyzacje",
    description: "Automatyczne zmiany statusu zadań po zdarzeniach GitHub",
    columns: [
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "event", label: "Zdarzenie", value: (row) => GITHUB_AUTOMATION_EVENT_LABELS[row.event] },
      { key: "stateId", label: "Identyfikator statusu", value: (row) => row.stateId },
      { key: "state", label: "Status", value: (row) => (row.stateId ? (refs.states.get(row.stateId) ?? null) : null) },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPagesByTeam(ctx, 3, (tx, teamIds) =>
      tx.teamGithubAutomation.findMany({
        where: { organizationId, teamId: { in: teamIds } },
        orderBy: [{ teamId: "asc" }, { event: "asc" }],
      }),
    ),
  });

  await writer.addTable<TeamSlackChannelModel>({
    name: "slack-kanaly",
    description: "Ustawienia kanałów Slack dla zespołów",
    columns: [
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      {
        key: "workspaceName",
        label: "Przestrzeń Slack",
        value: (row) => refs.slackInstallations.get(row.installationId) ?? null,
      },
      { key: "channelId", label: "Identyfikator kanału", value: (row) => row.channelId },
      { key: "channelName", label: "Nazwa kanału", value: (row) => row.channelName },
      { key: "isPrivate", label: "Kanał prywatny", value: (row) => row.isPrivate },
      {
        key: "events",
        label: "Powiadomienia",
        value: (row) => row.events.map((event) => SLACK_NOTIFICATION_EVENT_LABELS[event]).join(", "),
      },
      {
        key: "pausedReason",
        label: "Powód wstrzymania",
        value: (row) => (row.pausedReason ? SLACK_CHANNEL_PAUSE_REASON_LABELS[row.pausedReason] : null),
      },
      { key: "pausedAt", label: "Data wstrzymania", value: (row) => row.pausedAt },
      ...accountColumns(people, "updatedBy", "Zmienił", (row: TeamSlackChannelModel) => row.updatedByAccountId),
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.teamSlackChannel.findMany({
        where: { organizationId, ...(after && { teamId: { gt: after.teamId } }) },
        orderBy: { teamId: "asc" },
        take,
      }),
    ),
  });
}
