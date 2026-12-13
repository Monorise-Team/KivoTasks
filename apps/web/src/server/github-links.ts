import { createHmac, timingSafeEqual } from "node:crypto";
import {
  GITHUB_AUTOMATION_EVENTS,
  type GithubAutomationEvent,
  type GithubLinkKind,
  type GithubLinkSource,
  type GithubPullRequestState,
  type TeamGithubAutomationRule,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";

/** Maksymalny rozmiar treści webhooka GitHub: 2 MiB. */
export const GITHUB_WEBHOOK_MAX_BYTES = 2 * 1024 * 1024;

/** Najwyżej tyle unikalnych zadań wykrywanych z jednego pull requesta (w kolejności: gałąź, tytuł, opis). */
export const MAX_DETECTED_ISSUES_PER_PR = 20;

const MAX_PG_INT4 = 2_147_483_647;
const SIGNATURE_HEADER_REGEX = /^sha256=([0-9a-f]{64})$/i;
const ISSUE_IDENTIFIER_REGEX = /(?<![\p{L}\p{N}])([A-Za-z]{2,5})-([1-9]\d*)(?![\p{L}\p{N}])/gu;
const CLOSING_KEYWORD_LIST_REGEX =
  /(?<![\p{L}\p{N}])(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|naprawia|zamyka)(?:[ \t]*:[ \t]*|[ \t]+)((?:[A-Za-z]{2,5}-[1-9]\d*)(?![\p{L}\p{N}])(?:(?:[ \t]*,[ \t]*(?:(?:and|i|&)[ \t]+)?|[ \t]+(?:and|i|&)[ \t]+)(?:[A-Za-z]{2,5}-[1-9]\d*)(?![\p{L}\p{N}]))*)/giu;
const GITHUB_PR_PATH_REGEX = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/([1-9]\d*)(?:\/.*)?$/;

export type AutomaticGithubLinkSource = Exclude<GithubLinkSource, "MANUAL">;

export interface DetectedIssueLink {
  readonly teamKey: string;
  readonly number: number;
  readonly kind: GithubLinkKind;
  readonly source: AutomaticGithubLinkSource;
}

export interface DetectPullRequestIssueLinksInput {
  readonly headBranch: string;
  readonly title: string;
  readonly body: string | null;
  readonly teamKeys: Iterable<string>;
}

export interface ParsedGithubPullRequestUrl {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
  readonly number: number;
}

export interface AutomationWorkflowState {
  readonly id: string;
  readonly name: string;
  readonly category: WorkflowStateCategory;
  readonly position: number;
}

export interface StoredTeamGithubAutomation {
  readonly event: GithubAutomationEvent;
  readonly stateId: string | null;
}

/** Tworzy nagłówek `X-Hub-Signature-256` (`sha256=<hex>`) dla surowego ciała żądania (np. do testów). */
export function signGithubWebhookPayload(rawBody: Uint8Array | string, secret: string): string {
  const hex = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hex}`;
}

/**
 * Sprawdza podpis `X-Hub-Signature-256` (`sha256=<hex>`) surowego ciała żądania przy użyciu `timingSafeEqual`
 * na buforach równej długości (32 bajty SHA-256).
 */
export function verifyGithubWebhookSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const match = SIGNATURE_HEADER_REGEX.exec(signatureHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1]!, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function collectClosingIdentifierOffsets(text: string): Set<number> {
  const offsets = new Set<number>();
  for (const match of text.matchAll(CLOSING_KEYWORD_LIST_REGEX)) {
    const listText = match[1];
    if (!listText || match.index === undefined) continue;
    const listStart = match.index + match[0].length - listText.length;
    for (const idMatch of listText.matchAll(ISSUE_IDENTIFIER_REGEX)) {
      if (idMatch.index !== undefined) {
        offsets.add(listStart + idMatch.index);
      }
    }
  }
  return offsets;
}

function scanTextForIssueLinks(
  text: string,
  source: AutomaticGithubLinkSource,
  allowedKeys: ReadonlySet<string>,
): DetectedIssueLink[] {
  if (!text) return [];
  const closingOffsets = source === "BRANCH" ? null : collectClosingIdentifierOffsets(text);
  const results: DetectedIssueLink[] = [];

  for (const match of text.matchAll(ISSUE_IDENTIFIER_REGEX)) {
    const teamKey = match[1]!.toUpperCase();
    if (!allowedKeys.has(teamKey)) continue;
    const number = Number(match[2]);
    if (!Number.isSafeInteger(number) || number < 1 || number > MAX_PG_INT4) continue;
    const kind: GithubLinkKind =
      source === "BRANCH" || (closingOffsets !== null && match.index !== undefined && closingOffsets.has(match.index))
        ? "CLOSES"
        : "REFERENCES";
    results.push({ teamKey, number, kind, source });
  }

  return results;
}

/**
 * Wykrywa identyfikatory zadań (`KLUCZ-NUMER`) z gałęzi, tytułu i opisu pull requesta.
 * - Zwraca co najwyżej 20 różnych zadań w kolejności pierwszego wystąpienia (gałąź, tytuł, opis).
 * - Przy wielokrotnym wystąpieniu zachowuje silniejszy rodzaj (`CLOSES` ponad `REFERENCES`),
 *   a dla tego rodzaju pierwsze źródło w kolejności `BRANCH`, `TITLE`, `DESCRIPTION`.
 */
export function detectPullRequestIssueLinks(input: DetectPullRequestIssueLinksInput): DetectedIssueLink[] {
  const allowedKeys = new Set<string>();
  for (const rawKey of input.teamKeys) {
    const normalized = rawKey.trim().toUpperCase();
    if (normalized) allowedKeys.add(normalized);
  }
  if (allowedKeys.size === 0) return [];

  const found = new Map<string, DetectedIssueLink>();
  const sources: readonly { source: AutomaticGithubLinkSource; text: string }[] = [
    { source: "BRANCH", text: input.headBranch },
    { source: "TITLE", text: input.title },
    { source: "DESCRIPTION", text: input.body ?? "" },
  ];

  for (const { source, text } of sources) {
    for (const candidate of scanTextForIssueLinks(text, source, allowedKeys)) {
      const key = `${candidate.teamKey}-${candidate.number}`;
      const existing = found.get(key);
      if (!existing) {
        if (found.size >= MAX_DETECTED_ISSUES_PER_PR) continue;
        found.set(key, candidate);
      } else if (existing.kind === "REFERENCES" && candidate.kind === "CLOSES") {
        found.set(key, candidate);
      }
    }
  }

  return [...found.values()];
}

/**
 * Parsuje adres pull requesta w GitHubie (`https://github.com/{owner}/{repo}/pull/{number}`,
 * dopuszczając dalszą ścieżkę, zapytanie i fragment). Inne adresy zwracają `null`.
 */
export function parseGithubPullRequestUrl(rawUrl: string): ParsedGithubPullRequestUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }

  const match = GITHUB_PR_PATH_REGEX.exec(parsed.pathname);
  if (!match) return null;

  const owner = match[1]!;
  const repo = match[2]!;
  if (repo === "." || repo === "..") return null;

  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number < 1 || number > MAX_PG_INT4) return null;

  return { owner, repo, fullName: `${owner}/${repo}`, number };
}

// ── Automatyczne statusy zespołu (tylko do przodu) ──────────────────────────

const FORWARD_CATEGORY_RANK: Readonly<Partial<Record<WorkflowStateCategory, number>>> = {
  BACKLOG: 0,
  UNSTARTED: 1,
  STARTED: 2,
  COMPLETED: 3,
};

const MEANINGFUL_PR_ACTIONS = new Set(["opened", "reopened", "ready_for_review", "converted_to_draft", "closed"]);

/** Czy kategoria statusu może być celem automatycznej reguły GitHub (`BACKLOG`, `UNSTARTED`, `STARTED`, `COMPLETED`). */
export function isAutomationAllowedCategory(category: WorkflowStateCategory): boolean {
  return FORWARD_CATEGORY_RANK[category] !== undefined;
}

/** Zdarzenie automatyzacji odpowiadające bieżącemu stanowi pull requesta (`CLOSED` bez scalenia nic nie zmienia). */
export function automationEventForPullRequestState(state: GithubPullRequestState): GithubAutomationEvent | null {
  switch (state) {
    case "DRAFT":
      return "DRAFT";
    case "OPEN":
      return "READY";
    case "MERGED":
      return "MERGED";
    case "CLOSED":
      return null;
  }
}

/** Czy akcja webhooka `pull_request` zmienia stan pull requesta na tyle, aby uruchomić automatyzację dla istniejących powiązań. */
export function isMeaningfulPullRequestAction(action: string | null, state: GithubPullRequestState): boolean {
  if (!action || !MEANINGFUL_PR_ACTIONS.has(action)) return false;
  if (action === "closed") return state === "MERGED";
  return true;
}

function sortByPosition<T extends { readonly id: string; readonly position: number }>(states: readonly T[]): T[] {
  return [...states].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

/**
 * Domyślny status zespołu dla zdarzenia pull requesta (ADR-0112):
 * - `DRAFT`: pierwszy aktywny status `STARTED` według `position`,
 * - `READY`: ostatni aktywny status `STARTED` według `position`,
 * - `MERGED`: pierwszy aktywny status `COMPLETED` według `position`.
 */
export function computeDefaultAutomationStateId(
  event: GithubAutomationEvent,
  activeStates: readonly AutomationWorkflowState[],
): string | null {
  const ordered = sortByPosition(activeStates);
  if (event === "DRAFT") {
    return ordered.find((state) => state.category === "STARTED")?.id ?? null;
  }
  if (event === "READY") {
    const started = ordered.filter((state) => state.category === "STARTED");
    return started.at(-1)?.id ?? null;
  }
  return ordered.find((state) => state.category === "COMPLETED")?.id ?? null;
}

/**
 * Składa trzy reguły zespołu w kolejności `DRAFT`, `READY`, `MERGED` wraz z `effectiveStateId`.
 */
export function resolveTeamGithubAutomationRules(
  activeStates: readonly AutomationWorkflowState[],
  configuredRows: readonly StoredTeamGithubAutomation[],
): TeamGithubAutomationRule[] {
  const activeById = new Map(activeStates.map((state) => [state.id, state]));
  const rowByEvent = new Map(configuredRows.map((row) => [row.event, row]));

  return GITHUB_AUTOMATION_EVENTS.map((event) => {
    const configured = rowByEvent.get(event);
    if (!configured) {
      return {
        event,
        mode: "DEFAULT",
        stateId: null,
        effectiveStateId: computeDefaultAutomationStateId(event, activeStates),
      };
    }
    if (configured.stateId === null) {
      return {
        event,
        mode: "NONE",
        stateId: null,
        effectiveStateId: null,
      };
    }
    const target = activeById.get(configured.stateId);
    const effectiveStateId = target && isAutomationAllowedCategory(target.category) ? target.id : null;
    return {
      event,
      mode: "STATE",
      stateId: configured.stateId,
      effectiveStateId,
    };
  });
}

/**
 * Decyduje, czy zadanie może przejść z `currentState` do `targetState` (tylko do przodu):
 * - nigdy nie rusza zadań w `TRIAGE`, `COMPLETED` ani `CANCELED`,
 * - cel musi należeć do `BACKLOG`, `UNSTARTED`, `STARTED` albo `COMPLETED`,
 * - dopuszcza przejście wyłącznie do późniejszej kategorii (`BACKLOG < UNSTARTED < STARTED < COMPLETED`)
 *   albo w obrębie tej samej kategorii do statusu o wyższym `position`.
 */
export function chooseForwardTargetState(
  currentState: AutomationWorkflowState,
  targetState: AutomationWorkflowState | null,
): AutomationWorkflowState | null {
  if (!targetState) return null;
  if (
    currentState.category === "TRIAGE" ||
    currentState.category === "COMPLETED" ||
    currentState.category === "CANCELED"
  ) {
    return null;
  }
  const currentRank = FORWARD_CATEGORY_RANK[currentState.category];
  const targetRank = FORWARD_CATEGORY_RANK[targetState.category];
  if (currentRank === undefined || targetRank === undefined) return null;
  if (currentState.id === targetState.id) return null;
  if (targetRank > currentRank) return targetState;
  if (targetRank === currentRank && targetState.position > currentState.position) return targetState;
  return null;
}
