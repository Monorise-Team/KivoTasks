import type { WorkflowState, WorkflowStateCategory } from "@kivotasks/client";
import {
  GITHUB_AUTOMATION_EVENTS,
  GITHUB_CONNECT_ERRORS,
  type GithubAccountType,
  type GithubAutomationEvent,
  type GithubAutomationMode,
  type GithubConnectError,
  type GithubInstallation,
  type GithubPullRequestState,
  type TeamGithubAutomationRule,
} from "@kivotasks/contracts";
import type { BadgeTone } from "@monorise-team/ui";

export const MAX_BRANCH_NAME_LENGTH = 60;

export const GITHUB_ACCOUNT_TYPE_LABELS: Record<GithubAccountType, string> = {
  ORGANIZATION: "Organizacja",
  USER: "Konto osoby",
};

export const GITHUB_PR_STATE_LABELS: Record<GithubPullRequestState, string> = {
  DRAFT: "Szkic",
  OPEN: "Otwarty",
  MERGED: "Scalony",
  CLOSED: "Zamknięty",
};

export const GITHUB_PR_STATE_TONES: Record<GithubPullRequestState, BadgeTone> = {
  DRAFT: "neutral",
  OPEN: "accent",
  MERGED: "success",
  CLOSED: "danger",
};

export const GITHUB_AUTOMATION_EVENT_LABELS: Record<GithubAutomationEvent, string> = {
  DRAFT: "Szkic pull requesta",
  READY: "Pull request gotowy do przeglądu",
  MERGED: "Pull request scalony",
};

const GITHUB_AUTOMATION_ALLOWED_CATEGORIES: ReadonlySet<WorkflowStateCategory> = new Set([
  "BACKLOG",
  "UNSTARTED",
  "STARTED",
  "COMPLETED",
]);

export interface GithubAutomationRuleDraft {
  readonly event: GithubAutomationEvent;
  readonly mode: GithubAutomationMode;
  readonly stateId: string | null;
}

/** Zamienia polskie znaki diakrytyczne na ASCII i normalizuje tekst do małych liter z myślnikami. */
export function slugifyBranchText(text: string): string {
  return text
    .replace(/[łŁ]/g, "l")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Buduje nazwę gałęzi (`mag-12-wymiana-skanera-w-magazynie`), przyciętą do maks. 60 znaków bez myślnika na końcu. */
export function buildIssueBranchName(identifier: string, title: string, maxLength = MAX_BRANCH_NAME_LENGTH): string {
  const prefix = slugifyBranchText(identifier);
  const slug = slugifyBranchText(title);
  const combined = prefix && slug ? `${prefix}-${slug}` : prefix || slug;
  if (combined.length <= maxLength) {
    return combined;
  }
  return combined.slice(0, maxLength).replace(/-+$/, "");
}

function sortWorkflowStates(states: readonly WorkflowState[]): WorkflowState[] {
  return [...states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
}

/** Zwraca aktywne statusy zespołu w kategoriach dozwolonych dla automatyzacji GitHuba. */
export function filterGithubAutomationStates(states: readonly WorkflowState[]): WorkflowState[] {
  return sortWorkflowStates(states).filter((state) => GITHUB_AUTOMATION_ALLOWED_CATEGORIES.has(state.category));
}

/** Wylicza domyślny status zespołu dla reguły `DEFAULT` z obiegu zespołu (ADR-0112). */
export function computeDefaultGithubState(
  event: GithubAutomationEvent,
  states: readonly WorkflowState[],
): WorkflowState | null {
  const ordered = sortWorkflowStates(states);
  const started = ordered.filter((state) => state.category === "STARTED");
  const completed = ordered.filter((state) => state.category === "COMPLETED");
  switch (event) {
    case "DRAFT":
      return started[0] ?? null;
    case "READY":
      return started[started.length - 1] ?? null;
    case "MERGED":
      return completed[0] ?? null;
  }
}

/** Buduje kompletną listę trzech reguł roboczych w stałej kolejności `DRAFT`, `READY`, `MERGED`. */
export function buildGithubAutomationDrafts(rules: readonly TeamGithubAutomationRule[]): GithubAutomationRuleDraft[] {
  const byEvent = new Map(rules.map((rule) => [rule.event, rule]));
  return GITHUB_AUTOMATION_EVENTS.map((event) => {
    const existing = byEvent.get(event);
    if (!existing) {
      return { event, mode: "DEFAULT", stateId: null };
    }
    return {
      event,
      mode: existing.mode,
      stateId: existing.mode === "STATE" ? existing.stateId : null,
    };
  });
}

/** Sprawdza, czy robocze reguły automatyzacji różnią się od zapisanych na serwerze. */
export function githubAutomationRulesChanged(
  saved: readonly TeamGithubAutomationRule[],
  drafts: readonly GithubAutomationRuleDraft[],
): boolean {
  const savedByEvent = new Map(saved.map((rule) => [rule.event, rule]));
  return drafts.some((draft) => {
    const prev = savedByEvent.get(draft.event);
    const prevMode = prev?.mode ?? "DEFAULT";
    const prevStateId = prevMode === "STATE" ? (prev?.stateId ?? null) : null;
    const nextStateId = draft.mode === "STATE" ? draft.stateId : null;
    return draft.mode !== prevMode || nextStateId !== prevStateId;
  });
}

export function encodeGithubAutomationSelectValue(draft: Pick<GithubAutomationRuleDraft, "mode" | "stateId">): string {
  if (draft.mode === "STATE" && draft.stateId) {
    return `STATE:${draft.stateId}`;
  }
  if (draft.mode === "NONE") {
    return "NONE";
  }
  return "DEFAULT";
}

export function decodeGithubAutomationSelectValue(value: string): Pick<GithubAutomationRuleDraft, "mode" | "stateId"> {
  if (value === "NONE") {
    return { mode: "NONE", stateId: null };
  }
  if (value.startsWith("STATE:")) {
    const stateId = value.slice("STATE:".length);
    return { mode: "STATE", stateId: stateId || null };
  }
  return { mode: "DEFAULT", stateId: null };
}

export const GITHUB_CONNECT_ERROR_MESSAGES: Record<GithubConnectError, string> = {
  STATE: "Link połączenia wygasł. Spróbuj jeszcze raz.",
  DENIED: "Połączenie anulowano w GitHubie.",
  NO_ACCESS: "Twoje konto GitHub nie ma dostępu do tej instalacji.",
  TAKEN: "Ta organizacja GitHub jest już połączona z inną firmą.",
  REQUESTED: "Prośba o instalację trafiła do administratora organizacji GitHub. Po instalacji połącz jeszcze raz.",
  NOT_CONFIGURED: "Serwer nie ma ustawień aplikacji GitHub.",
  FORBIDDEN: "Połączenie z GitHubem wymaga uprawnienia do integracji w całej firmie.",
  UNAVAILABLE: "GitHub jest chwilowo niedostępny. Spróbuj za chwilę.",
};

const GITHUB_CONNECT_ERROR_SET: ReadonlySet<string> = new Set(GITHUB_CONNECT_ERRORS);

export interface GithubConnectReturnToast {
  readonly title: string;
  readonly tone: "success" | "danger";
}

/** Zwraca powiadomienie po powrocie z GitHuba (`/settings/integrations?github=connected|error&reason=…`). */
export function resolveGithubConnectReturnToast(
  githubParam: string | null,
  reasonParam: string | null,
): GithubConnectReturnToast | null {
  if (githubParam === "connected") {
    return { title: "Połączono z GitHubem", tone: "success" };
  }
  if (githubParam === "error") {
    const message =
      reasonParam && GITHUB_CONNECT_ERROR_SET.has(reasonParam)
        ? GITHUB_CONNECT_ERROR_MESSAGES[reasonParam as GithubConnectError]
        : "Nie udało się połączyć z GitHubem. Spróbuj jeszcze raz.";
    return { title: message, tone: "danger" };
  }
  return null;
}

/** Adres ustawień instalacji w GitHubie do zmiany repozytoriów albo podglądu uprawnień. */
export function githubInstallationManageUrl(
  installation: Pick<GithubInstallation, "accountType" | "accountLogin" | "githubInstallationId">,
): string {
  const id = encodeURIComponent(String(installation.githubInstallationId));
  if (installation.accountType === "ORGANIZATION") {
    return `https://github.com/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${id}`;
  }
  return `https://github.com/settings/installations/${id}`;
}

/** Sprawdza, czy adres URL jest bezpiecznym zewnętrznym adresem `http:` albo `https:`. */
export function isSafeExternalHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
