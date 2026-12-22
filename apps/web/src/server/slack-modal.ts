import {
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_LABELS,
  type IssuePriorityValue,
  type SlackNotificationEvent,
} from "@kivotasks/contracts";
import type { ViewsOpenArguments } from "@slack/web-api";
import { parseIssueIdentifier } from "./issue-helpers";
import { buildIssueActionUrl } from "./notifications";

export type SlackModalView = Extract<ViewsOpenArguments["view"], { type: "modal" }>;
export type SlackBlock = SlackModalView["blocks"][number];

interface SlackPlainTextOption {
  readonly text: { readonly type: "plain_text"; readonly text: string };
  readonly value: string;
}

/**
 * Czyste pomocniki Slack Block Kit i adresów (etap 4h, ADR-0114):
 * - okno „Nowe zadanie” (otwierane przez `/kivotasks` i skrót na wiadomości „Nowe zadanie w KivoTasks”);
 * - blok „Połącz konto”;
 * - składanie powiadomień kanału, odpowiedzi w wątku i podglądu linku wyłącznie z tytułu, identyfikatora,
 *   statusu, priorytetu i osoby przypisanej (nigdy z opisu ani komentarzy);
 * - budowanie i sprawdzanie permalinków Slacka oraz rozpoznawanie linków do zadań KivoTasks.
 */

export const SLACK_MESSAGE_SHORTCUT_CALLBACK_ID = "kivotasks_create_issue";
export const SLACK_ISSUE_MODAL_CALLBACK_ID = "kivotasks_create_issue_modal";

export const SLACK_MODAL_BLOCKS = {
  team: "kivotasks_team",
  title: "kivotasks_title",
  description: "kivotasks_description",
  priority: "kivotasks_priority",
  assignee: "kivotasks_assignee",
  replyInThread: "kivotasks_reply_in_thread",
} as const;

export const SLACK_MODAL_ACTIONS = {
  team: "kivotasks_team_select",
  title: "kivotasks_title_input",
  description: "kivotasks_description_input",
  priority: "kivotasks_priority_select",
  assignee: "kivotasks_assignee_select",
  replyInThread: "kivotasks_reply_in_thread_checkbox",
} as const;

export const SLACK_LINK_ACCOUNT_TEXT =
  "Połącz konto Slack z KivoTasks, aby tworzyć zadania ze Slacka. Link jest ważny 10 minut.";
export const SLACK_UNKNOWN_WORKSPACE_TEXT = "Ta przestrzeń Slack nie jest połączona z KivoTasks.";
export const SLACK_NO_WRITE_TEAMS_TEXT = "Nie masz uprawnień do tworzenia zadań w żadnym zespole KivoTasks.";

export const SLACK_MODAL_MAX_OPTIONS = 100;
export const SLACK_MODAL_TITLE_MAX_LENGTH = 200;
/** Limit długości `plain_text_input` w Slack Block Kit. */
export const SLACK_MODAL_DESCRIPTION_MAX_LENGTH = 3000;
export const SLACK_PRIVATE_METADATA_MAX_LENGTH = 2900;

const SLACK_ID_PATTERN = /^[A-Z0-9]{2,32}$/;
const SLACK_TS_PATTERN = /^[0-9]{1,20}\.[0-9]{1,10}$/;
const SLACK_DOMAIN_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const SLACK_MESSAGE_URL_PATTERN = /^https:\/\/[A-Za-z0-9.-]+\.slack\.com\//;
const MAX_OPTION_TEXT_LENGTH = 75;
const MAX_MESSAGE_URL_LENGTH = 500;

const NOTIFICATION_EVENT_HEADINGS: Record<SlackNotificationEvent, string> = {
  ISSUE_CREATED: "Nowe zadanie",
  TRIAGE_CREATED: "Nowe zgłoszenie w triage",
  ISSUE_COMPLETED: "Zadanie zakończone",
  SLA_BREACHED: "Przekroczony termin SLA",
};

/** Bezpiecznie przycina napis po znakach Unicode (bez rozcinania par surogatów). */
export function truncateChars(value: string, maxLength: number): string {
  const chars = Array.from(value);
  return chars.length <= maxLength ? value : chars.slice(0, maxLength).join("");
}

/** Zabezpiecza tekst przed niezamierzonym formatowaniem w Slack `mrkdwn`. */
export function escapeSlackMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Usuwa znak NUL z tekstu przychodzącego ze Slacka przed zapisem w zadaniu. */
export function stripNullChars(text: string): string {
  return text.replaceAll("\u0000", "");
}

/** Pierwsza niepusta linia wiadomości jako wstępny tytuł zadania (maks. 200 znaków). */
export function extractInitialIssueTitle(messageText: string): string {
  const cleaned = stripNullChars(messageText);
  const firstLine =
    cleaned
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return truncateChars(firstLine, SLACK_MODAL_TITLE_MAX_LENGTH);
}

/** Wstępny opis zadania z treści wiadomości (przycięty do limitu pola Slacka 3000 znaków). */
export function extractInitialIssueDescription(messageText: string): string {
  const cleaned = stripNullChars(messageText).trim();
  return truncateChars(cleaned, SLACK_MODAL_DESCRIPTION_MAX_LENGTH);
}

/** Buduje permalink wiadomości w Slacku zgodny z ograniczeniem bazy `issues_slack_message_url_check`. */
export function buildSlackMessagePermalink(params: {
  readonly teamDomain: string | null | undefined;
  readonly channelId: string | null | undefined;
  readonly messageTs: string | null | undefined;
}): string | null {
  const domain = params.teamDomain?.trim() ?? "";
  const channelId = params.channelId?.trim() ?? "";
  const messageTs = params.messageTs?.trim() ?? "";
  if (!SLACK_DOMAIN_PATTERN.test(domain) || !SLACK_ID_PATTERN.test(channelId) || !SLACK_TS_PATTERN.test(messageTs)) {
    return null;
  }
  const url = `https://${domain}.slack.com/archives/${channelId}/p${messageTs.replace(".", "")}`;
  if (url.length > MAX_MESSAGE_URL_LENGTH || !SLACK_MESSAGE_URL_PATTERN.test(url)) {
    return null;
  }
  return url;
}

/** Weryfikuje adres wiadomości Slacka pochodzący z `private_metadata` przed zapisem w bazie. */
export function sanitizeSlackMessageUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MESSAGE_URL_LENGTH) return null;
  if (!SLACK_MESSAGE_URL_PATTERN.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".slack.com")) return null;
    return trimmed;
  } catch {
    return null;
  }
}

/** Buduje adres przycisku „Połącz konto” (`<app origin>/settings/slack?link=<token>`). */
export function buildSlackAccountLinkUrl(appUrl: string, token: string): string {
  const origin = new URL(appUrl.trim()).origin;
  return `${origin}/settings/slack?link=${encodeURIComponent(token)}`;
}

/** Rozpoznaje adres zadania KivoTasks na originie `appUrl` (`<origin>/issue/<KEY-number>`). */
export function parseKivotasksIssueUrl(
  rawUrl: string,
  appUrl: string,
): { readonly key: string; readonly number: number; readonly url: string } | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MESSAGE_URL_LENGTH) return null;
  let expectedOrigin: string;
  let parsed: URL;
  try {
    expectedOrigin = new URL(appUrl.trim()).origin;
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== expectedOrigin) {
    return null;
  }
  const match = /^\/issue\/([^/]+)\/?$/.exec(parsed.pathname);
  if (!match) return null;
  let segment: string;
  try {
    segment = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  const identifier = parseIssueIdentifier(segment);
  if (!identifier) return null;
  return { key: identifier.key, number: identifier.number, url: trimmed };
}

/** Bloki wiadomości „Połącz konto” (dla odpowiedzi `/kivotasks` i `chat.postEphemeral`). */
export function buildSlackLinkAccountBlocks(linkUrl: string): SlackBlock[] {
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: SLACK_LINK_ACCOUNT_TEXT,
      },
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Połącz konto" },
          url: linkUrl,
          action_id: "kivotasks_link_account",
        },
      ],
    },
  ];
}

// ── Metadane okna modalnego (`private_metadata`) ─────────────────────────────

export interface SlackIssueModalMetadata {
  readonly channelId?: string;
  readonly messageTs?: string;
  readonly threadTs?: string;
  readonly permalink?: string;
  /** Czy okno otwarto ze skrótu wiadomości (pokazuje pole wyboru „Odpowiedz w wątku”). */
  readonly fromShortcut?: boolean;
}

export function encodeSlackModalMetadata(metadata: SlackIssueModalMetadata): string {
  const compact: Record<string, unknown> = {};
  if (metadata.channelId && SLACK_ID_PATTERN.test(metadata.channelId)) compact.c = metadata.channelId;
  if (metadata.messageTs && SLACK_TS_PATTERN.test(metadata.messageTs)) compact.m = metadata.messageTs;
  if (metadata.threadTs && SLACK_TS_PATTERN.test(metadata.threadTs)) compact.t = metadata.threadTs;
  const permalink = sanitizeSlackMessageUrl(metadata.permalink);
  if (permalink) compact.u = permalink;
  if (metadata.fromShortcut) compact.s = 1;

  const serialized = JSON.stringify(compact);
  if (serialized.length <= SLACK_PRIVATE_METADATA_MAX_LENGTH) {
    return serialized;
  }
  delete compact.u;
  return JSON.stringify(compact).slice(0, SLACK_PRIVATE_METADATA_MAX_LENGTH);
}

export function decodeSlackModalMetadata(raw: string | null | undefined): SlackIssueModalMetadata {
  if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > 3000) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const channelId = typeof record.c === "string" && SLACK_ID_PATTERN.test(record.c) ? record.c : undefined;
    const messageTs = typeof record.m === "string" && SLACK_TS_PATTERN.test(record.m) ? record.m : undefined;
    const threadTs = typeof record.t === "string" && SLACK_TS_PATTERN.test(record.t) ? record.t : undefined;
    const permalink = typeof record.u === "string" ? (sanitizeSlackMessageUrl(record.u) ?? undefined) : undefined;
    const fromShortcut = record.s === 1 || Boolean(messageTs);
    return {
      ...(channelId ? { channelId } : {}),
      ...(messageTs ? { messageTs } : {}),
      ...(threadTs ? { threadTs } : {}),
      ...(permalink ? { permalink } : {}),
      ...(fromShortcut ? { fromShortcut: true } : {}),
    };
  } catch {
    return {};
  }
}

// ── Budowa i odczyt okna „Nowe zadanie” ───────────────────────────────────────

export interface SlackModalTeamOption {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface SlackModalAssigneeOption {
  readonly accountId: string;
  readonly name: string;
}

export interface BuildSlackIssueModalInput {
  readonly teams: readonly SlackModalTeamOption[];
  readonly selectedTeamId?: string | null;
  readonly assignees: readonly SlackModalAssigneeOption[];
  readonly selectedAssigneeAccountId?: string | null;
  readonly title?: string;
  readonly description?: string;
  readonly priority?: IssuePriorityValue;
  readonly includeReplyInThread?: boolean;
  readonly replyInThreadChecked?: boolean;
  readonly metadata: SlackIssueModalMetadata;
}

function makePlainOption(label: string, value: string): SlackPlainTextOption {
  return {
    text: { type: "plain_text", text: truncateChars(label.trim() || value, MAX_OPTION_TEXT_LENGTH) },
    value,
  };
}

/** Buduje definicję okna modalnego Block Kit „Nowe zadanie”. */
export function buildSlackIssueModalView(input: BuildSlackIssueModalInput): SlackModalView {
  const teamOptions = input.teams
    .slice(0, SLACK_MODAL_MAX_OPTIONS)
    .map((team) => makePlainOption(`${team.name} (${team.key})`, team.id));
  const selectedTeamOption =
    (input.selectedTeamId ? teamOptions.find((option) => option.value === input.selectedTeamId) : undefined) ??
    teamOptions[0];

  const priorityOptions = ISSUE_PRIORITIES.map((value) => makePlainOption(ISSUE_PRIORITY_LABELS[value], String(value)));
  const selectedPriorityValue = input.priority ?? 0;
  const selectedPriorityOption =
    priorityOptions.find((option) => option.value === String(selectedPriorityValue)) ?? priorityOptions[0]!;

  const assigneeOptions = input.assignees
    .slice(0, SLACK_MODAL_MAX_OPTIONS)
    .map((member) => makePlainOption(member.name, member.accountId));
  const selectedAssigneeOption = input.selectedAssigneeAccountId
    ? assigneeOptions.find((option) => option.value === input.selectedAssigneeAccountId)
    : undefined;

  const initialTitle = input.title ? truncateChars(stripNullChars(input.title), SLACK_MODAL_TITLE_MAX_LENGTH) : "";
  const initialDescription = input.description
    ? truncateChars(stripNullChars(input.description), SLACK_MODAL_DESCRIPTION_MAX_LENGTH)
    : "";

  const blocks: SlackBlock[] = [
    {
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.team,
      dispatch_action: true,
      label: { type: "plain_text", text: "Zespół" },
      element: {
        type: "static_select",
        action_id: SLACK_MODAL_ACTIONS.team,
        placeholder: { type: "plain_text", text: "Wybierz zespół" },
        options: teamOptions,
        ...(selectedTeamOption ? { initial_option: selectedTeamOption } : {}),
      },
    },
    {
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.title,
      label: { type: "plain_text", text: "Tytuł" },
      element: {
        type: "plain_text_input",
        action_id: SLACK_MODAL_ACTIONS.title,
        max_length: SLACK_MODAL_TITLE_MAX_LENGTH,
        placeholder: { type: "plain_text", text: "Krótki opis zadania" },
        ...(initialTitle ? { initial_value: initialTitle } : {}),
      },
    },
    {
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.description,
      optional: true,
      label: { type: "plain_text", text: "Opis" },
      element: {
        type: "plain_text_input",
        action_id: SLACK_MODAL_ACTIONS.description,
        multiline: true,
        max_length: SLACK_MODAL_DESCRIPTION_MAX_LENGTH,
        placeholder: { type: "plain_text", text: "Szczegóły zadania" },
        ...(initialDescription ? { initial_value: initialDescription } : {}),
      },
    },
    {
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.priority,
      optional: true,
      label: { type: "plain_text", text: "Priorytet" },
      element: {
        type: "static_select",
        action_id: SLACK_MODAL_ACTIONS.priority,
        options: priorityOptions,
        initial_option: selectedPriorityOption,
      },
    },
  ];

  // Slack odrzuca element `static_select` z pustą tablicą opcji, więc pole osoby pokazujemy, gdy zespół ma członków.
  if (assigneeOptions.length > 0) {
    blocks.push({
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.assignee,
      optional: true,
      label: { type: "plain_text", text: "Osoba przypisana" },
      element: {
        type: "static_select",
        action_id: SLACK_MODAL_ACTIONS.assignee,
        placeholder: { type: "plain_text", text: "Wybierz osobę" },
        options: assigneeOptions,
        ...(selectedAssigneeOption ? { initial_option: selectedAssigneeOption } : {}),
      },
    });
  }

  if (input.includeReplyInThread) {
    const replyOption = makePlainOption("Odpowiedz w wątku", "reply");
    blocks.push({
      type: "input",
      block_id: SLACK_MODAL_BLOCKS.replyInThread,
      optional: true,
      label: { type: "plain_text", text: "Wątek" },
      element: {
        type: "checkboxes",
        action_id: SLACK_MODAL_ACTIONS.replyInThread,
        options: [replyOption],
        ...(input.replyInThreadChecked ? { initial_options: [replyOption] } : {}),
      },
    });
  }

  return {
    type: "modal",
    callback_id: SLACK_ISSUE_MODAL_CALLBACK_ID,
    title: { type: "plain_text", text: "Nowe zadanie" },
    submit: { type: "plain_text", text: "Utwórz" },
    close: { type: "plain_text", text: "Anuluj" },
    private_metadata: encodeSlackModalMetadata(input.metadata),
    blocks,
  };
}

export interface ParsedSlackModalValues {
  readonly teamId: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly priority: IssuePriorityValue;
  readonly priorityValid: boolean;
  readonly assigneeAccountId: string | null;
  readonly replyInThread: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Odczytuje aktualne wartości pól ze stanu `view.state.values` (do `views.update` i `view_submission`). */
export function extractSlackModalValues(rawStateValues: unknown): ParsedSlackModalValues {
  const values = asRecord(rawStateValues);

  const teamAction = asRecord(asRecord(values?.[SLACK_MODAL_BLOCKS.team])?.[SLACK_MODAL_ACTIONS.team]);
  const teamOption = asRecord(teamAction?.selected_option);
  const teamId =
    typeof teamOption?.value === "string" && teamOption.value.trim().length > 0 ? teamOption.value.trim() : null;

  const titleAction = asRecord(asRecord(values?.[SLACK_MODAL_BLOCKS.title])?.[SLACK_MODAL_ACTIONS.title]);
  const title = typeof titleAction?.value === "string" ? titleAction.value.trim() : "";

  const descriptionAction = asRecord(
    asRecord(values?.[SLACK_MODAL_BLOCKS.description])?.[SLACK_MODAL_ACTIONS.description],
  );
  const rawDescription = typeof descriptionAction?.value === "string" ? descriptionAction.value.trim() : "";
  const description = rawDescription.length > 0 ? rawDescription : null;

  const priorityAction = asRecord(asRecord(values?.[SLACK_MODAL_BLOCKS.priority])?.[SLACK_MODAL_ACTIONS.priority]);
  const priorityOption = asRecord(priorityAction?.selected_option);
  let priority: IssuePriorityValue = 0;
  let priorityValid = true;
  if (typeof priorityOption?.value === "string") {
    const parsedPriority = Number(priorityOption.value);
    if ((ISSUE_PRIORITIES as readonly number[]).includes(parsedPriority)) {
      priority = parsedPriority as IssuePriorityValue;
    } else {
      priorityValid = false;
    }
  }

  const assigneeAction = asRecord(asRecord(values?.[SLACK_MODAL_BLOCKS.assignee])?.[SLACK_MODAL_ACTIONS.assignee]);
  const assigneeOption = asRecord(assigneeAction?.selected_option);
  const assigneeAccountId =
    typeof assigneeOption?.value === "string" && assigneeOption.value.trim().length > 0
      ? assigneeOption.value.trim()
      : null;

  const replyAction = asRecord(
    asRecord(values?.[SLACK_MODAL_BLOCKS.replyInThread])?.[SLACK_MODAL_ACTIONS.replyInThread],
  );
  const selectedReplyOptions = Array.isArray(replyAction?.selected_options) ? replyAction.selected_options : [];
  const replyInThread = selectedReplyOptions.some((item) => asRecord(item)?.value === "reply");

  return { teamId, title, description, priority, priorityValid, assigneeAccountId, replyInThread };
}

// ── Składanie wiadomości Slacka (bez opisu i komentarzy) ─────────────────────

export interface SlackIssueDisplayData {
  readonly identifier: string;
  readonly title: string;
  readonly stateName: string;
  readonly priority: number;
  readonly assigneeName: string | null;
}

export function formatPriorityLabel(priority: number): string {
  return (ISSUE_PRIORITY_LABELS as Record<number, string>)[priority] ?? ISSUE_PRIORITY_LABELS[0];
}

/** Potwierdzenie dla autora widoczne tylko dla niego po wysłaniu okna „Nowe zadanie”. */
export function buildCreatedIssueEphemeralMessage(
  issue: { readonly identifier: string; readonly title: string },
  appUrl: string,
): { readonly text: string; readonly blocks: SlackBlock[] } {
  const text = `Utworzono zadanie ${issue.identifier}: ${issue.title}`;
  const url = buildIssueActionUrl(appUrl, issue.identifier);
  const safeTitle = escapeSlackMrkdwn(issue.title);
  const mrkdwn = url
    ? `Utworzono zadanie <${url}|${escapeSlackMrkdwn(issue.identifier)}>: ${safeTitle}`
    : `Utworzono zadanie *${escapeSlackMrkdwn(issue.identifier)}*: ${safeTitle}`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: mrkdwn },
      },
    ],
  };
}

/** Odpowiedź w wątku (`THREAD_REPLY`): „Zadanie MAG-12: <tytuł>” z linkiem. */
export function buildThreadReplyMessage(
  issue: { readonly identifier: string; readonly title: string },
  appUrl: string,
): { readonly text: string; readonly blocks: SlackBlock[] } {
  const text = `Zadanie ${issue.identifier}: ${issue.title}`;
  const url = buildIssueActionUrl(appUrl, issue.identifier);
  const safeTitle = escapeSlackMrkdwn(issue.title);
  const mrkdwn = url
    ? `Zadanie <${url}|${escapeSlackMrkdwn(issue.identifier)}>: ${safeTitle}`
    : `Zadanie *${escapeSlackMrkdwn(issue.identifier)}*: ${safeTitle}`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: mrkdwn },
      },
    ],
  };
}

/** Powiadomienie na kanale zespołu (`CHANNEL_NOTIFICATION`): wyłącznie metadane i link „Otwórz w KivoTasks”. */
export function buildChannelNotificationMessage(
  event: SlackNotificationEvent,
  issue: SlackIssueDisplayData,
  appUrl: string,
): { readonly text: string; readonly blocks: SlackBlock[] } {
  const heading = NOTIFICATION_EVENT_HEADINGS[event];
  const url = buildIssueActionUrl(appUrl, issue.identifier);
  const text = `${heading}: ${issue.identifier} ${issue.title}`;
  const assigneeLabel = issue.assigneeName ?? "Nieprzypisane";

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${heading}*\n*${escapeSlackMrkdwn(issue.identifier)}* ${escapeSlackMrkdwn(issue.title)}`,
      },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Status:*\n${escapeSlackMrkdwn(issue.stateName)}` },
        { type: "mrkdwn", text: `*Osoba przypisana:*\n${escapeSlackMrkdwn(assigneeLabel)}` },
      ],
    },
  ];

  if (url) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Otwórz w KivoTasks" },
          url,
          action_id: "kivotasks_open_issue",
        },
      ],
    });
  }

  return { text, blocks };
}

/** Podgląd linku (`LINK_UNFURL`): identyfikator, tytuł, status, priorytet i osoba przypisana (nigdy opis ani komentarze). */
export function buildLinkUnfurlBlocks(issue: SlackIssueDisplayData, appUrl: string): SlackBlock[] {
  const url = buildIssueActionUrl(appUrl, issue.identifier);
  const assigneeLabel = issue.assigneeName ?? "Nieprzypisane";
  const priorityLabel = formatPriorityLabel(issue.priority);
  const titleLine = url
    ? `*<${url}|${escapeSlackMrkdwn(issue.identifier)}>* ${escapeSlackMrkdwn(issue.title)}`
    : `*${escapeSlackMrkdwn(issue.identifier)}* ${escapeSlackMrkdwn(issue.title)}`;

  return [
    {
      type: "section",
      text: { type: "mrkdwn", text: titleLine },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Status:*\n${escapeSlackMrkdwn(issue.stateName)}` },
        { type: "mrkdwn", text: `*Priorytet:*\n${escapeSlackMrkdwn(priorityLabel)}` },
        { type: "mrkdwn", text: `*Osoba przypisana:*\n${escapeSlackMrkdwn(assigneeLabel)}` },
      ],
    },
  ];
}
