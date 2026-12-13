import type { IssueEvent, WorkflowState } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { formatIssueEventText } from "@/app/app/activity-ui";
import {
  GITHUB_CONNECT_ERROR_MESSAGES,
  MAX_BRANCH_NAME_LENGTH,
  buildIssueBranchName,
  computeDefaultGithubState,
  githubInstallationManageUrl,
  resolveGithubConnectReturnToast,
} from "@/app/app/github-ui";

function makeState(id: string, name: string, category: WorkflowState["category"], position: number): WorkflowState {
  return {
    id,
    organizationId: "org-1",
    teamId: "team-1",
    name,
    category,
    color: "gray",
    position,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
}

describe("pomocnik nazwy gałęzi z zadania (buildIssueBranchName)", () => {
  it("tworzy nazwę gałęzi z identyfikatora i tytułu oraz składa polskie znaki", () => {
    expect(buildIssueBranchName("MAG-12", "Wymiana skanera w magazynie")).toBe("mag-12-wymiana-skanera-w-magazynie");
    expect(buildIssueBranchName("OPS-7", "Zażółć gęślą jaźń Ćma Łódź Ń Ó Ś Ź Ż")).toBe(
      "ops-7-zazolc-gesla-jazn-cma-lodz-n-o-s-z-z",
    );
  });

  it("zwija powtarzające się myślniki, zamienia znaki specjalne i przycina brzegi", () => {
    expect(buildIssueBranchName("FIN-3", "  [PILNE] Faktura #12/2026 — błąd (PDF)!  ")).toBe(
      "fin-3-pilne-faktura-12-2026-blad-pdf",
    );
    expect(buildIssueBranchName("MAG-5", "---")).toBe("mag-5");
  });

  it("ucina wynik do 60 znaków bez końcowego myślnika", () => {
    const branch = buildIssueBranchName(
      "MAG-123",
      "Bardzo długi tytuł zadania który przekracza limit sześćdziesięciu znaków w nazwie gałęzi",
    );
    expect(branch.length).toBeLessThanOrEqual(MAX_BRANCH_NAME_LENGTH);
    expect(branch.endsWith("-")).toBe(false);

    // Gdy 60. znak przypada na myślnik przed słowem, końcowy myślnik zostaje usunięty
    const boundary = buildIssueBranchName("MAG-12", `${"a".repeat(52)}-bbbbbbbbbb`);
    expect(boundary).toBe(`mag-12-${"a".repeat(52)}`);
    expect(boundary.length).toBeLessThanOrEqual(MAX_BRANCH_NAME_LENGTH);
    expect(boundary.endsWith("-")).toBe(false);
  });
});

describe("domyślne statusy GitHuba zespołu (computeDefaultGithubState)", () => {
  const states: WorkflowState[] = [
    makeState("s-backlog", "Backlog", "BACKLOG", 0),
    makeState("s-todo", "Do zrobienia", "UNSTARTED", 1),
    makeState("s-progress", "W toku", "STARTED", 2),
    makeState("s-review", "Do przeglądu", "STARTED", 3),
    makeState("s-done", "Zrobione", "COMPLETED", 4),
    makeState("s-archive-done", "Wdrożone", "COMPLETED", 5),
  ];

  it("wybiera pierwszy started dla szkicu, ostatni started dla gotowego i pierwszy completed dla scalonego", () => {
    expect(computeDefaultGithubState("DRAFT", states)?.id).toBe("s-progress");
    expect(computeDefaultGithubState("READY", states)?.id).toBe("s-review");
    expect(computeDefaultGithubState("MERGED", states)?.id).toBe("s-done");
    expect(computeDefaultGithubState("DRAFT", [states[0]!])).toBeNull();
    expect(computeDefaultGithubState("MERGED", [states[2]!])).toBeNull();
  });
});

describe("wpisy GitHuba w historii zadania (formatIssueEventText)", () => {
  const names = new Map([["019a0000-0000-7000-8000-000000000001", "Anna Nowak"]]);

  it("dopisuje repozytorium i numer PR przy zmianie statusu przez GitHuba", () => {
    const event: IssueEvent = {
      id: "ev-gh-state",
      organizationId: "org-1",
      teamId: "team-1",
      issueId: "issue-1",
      actorAccountId: null,
      actorName: null,
      type: "STATE_CHANGED",
      before: { stateId: "s-1", stateName: "W toku" },
      after: {
        stateId: "s-2",
        stateName: "Zrobione",
        source: "GITHUB",
        pullRequest: {
          repository: "acme/skaner",
          number: 7,
          url: "https://github.com/acme/skaner/pull/7",
        },
      },
      createdAt: "2026-12-13T10:00:00.000Z",
    };
    expect(formatIssueEventText(event, names)).toBe("GitHub zmienia status na Zrobione (acme/skaner#7)");
  });

  it("czytelnie opisuje powiązanie i odłączenie PR zarówno przez GitHuba, jak i przez osobę", () => {
    const linkedByGithub: IssueEvent = {
      id: "ev-gh-link",
      organizationId: "org-1",
      teamId: "team-1",
      issueId: "issue-1",
      actorAccountId: null,
      actorName: null,
      type: "PULL_REQUEST_LINKED",
      before: null,
      after: {
        pullRequestId: "pr-1",
        repository: "acme/skaner",
        number: 7,
        title: "Naprawa czytnika",
        url: "https://github.com/acme/skaner/pull/7",
        kind: "CLOSES",
        source: "BRANCH",
      },
      createdAt: "2026-12-13T10:00:00.000Z",
    };
    const linkedByPerson: IssueEvent = {
      ...linkedByGithub,
      id: "ev-user-link",
      actorAccountId: "019a0000-0000-7000-8000-000000000001",
      actorName: "Anna Nowak",
      after: {
        ...linkedByGithub.after,
        kind: "REFERENCES",
        source: "MANUAL",
      },
    };
    const unlinkedByPerson: IssueEvent = {
      ...linkedByPerson,
      id: "ev-user-unlink",
      type: "PULL_REQUEST_UNLINKED",
      before: {
        pullRequestId: "pr-1",
        repository: "acme/skaner",
        number: 7,
        title: "Naprawa czytnika",
        url: "https://github.com/acme/skaner/pull/7",
      },
      after: null,
    };

    expect(formatIssueEventText(linkedByGithub, names)).toBe("GitHub łączy pull request acme/skaner#7");
    expect(formatIssueEventText(linkedByPerson, names)).toBe("Anna Nowak łączy pull request acme/skaner#7");
    expect(formatIssueEventText(unlinkedByPerson, names)).toBe("Anna Nowak odłącza pull request acme/skaner#7");
  });
});

describe("pomocniki strony Integracje (etap 4g-2)", () => {
  it("buduje link zarządzania instalacją w GitHubie osobno dla organizacji i konta osoby", () => {
    expect(
      githubInstallationManageUrl({
        accountType: "ORGANIZATION",
        accountLogin: "acme",
        githubInstallationId: 12345,
      }),
    ).toBe("https://github.com/organizations/acme/settings/installations/12345");

    expect(
      githubInstallationManageUrl({
        accountType: "USER",
        accountLogin: "anna",
        githubInstallationId: 67890,
      }),
    ).toBe("https://github.com/settings/installations/67890");
  });

  it("mapuje parametry powrotu z GitHuba na powiadomienia toast", () => {
    expect(resolveGithubConnectReturnToast(null, null)).toBeNull();
    expect(resolveGithubConnectReturnToast("connected", null)).toEqual({
      title: "Połączono z GitHubem",
      tone: "success",
    });
    expect(resolveGithubConnectReturnToast("error", "TAKEN")).toEqual({
      title: GITHUB_CONNECT_ERROR_MESSAGES.TAKEN,
      tone: "danger",
    });
    expect(resolveGithubConnectReturnToast("error", "REQUESTED")).toEqual({
      title: GITHUB_CONNECT_ERROR_MESSAGES.REQUESTED,
      tone: "danger",
    });
    expect(resolveGithubConnectReturnToast("error", "NIEZNANY")).toEqual({
      title: "Nie udało się połączyć z GitHubem. Spróbuj jeszcze raz.",
      tone: "danger",
    });
  });
});
