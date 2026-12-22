import { ApiError } from "@kivotasks/client";
import {
  SLACK_CONNECT_ERROR_REASONS,
  SLACK_NOTIFICATION_EVENTS,
  type SlackChannelOption,
  type SlackChannelPauseReason,
  type SlackConnectErrorReason,
  type SlackNotificationEvent,
  type TeamSlackChannel,
} from "@kivotasks/contracts";
import { formatApiError } from "./app-views";
import { isSafeExternalHttpUrl } from "./github-ui";

export const SLACK_NOTIFICATION_EVENT_LABELS: Record<SlackNotificationEvent, string> = {
  ISSUE_CREATED: "Nowe zadanie",
  TRIAGE_CREATED: "Nowe zgłoszenie w triage",
  ISSUE_COMPLETED: "Zadanie zakończone (zrobione albo anulowane)",
  SLA_BREACHED: "Przekroczony termin SLA",
};

export const SLACK_CHANNEL_PAUSE_MESSAGES: Record<SlackChannelPauseReason, string> = {
  EXTERNALLY_SHARED: "Kanał jest współdzielony z inną firmą, więc wysyłka jest wstrzymana. Wybierz inny kanał.",
  CHANNEL_UNAVAILABLE: "Kanał jest niedostępny (usunięty, zarchiwizowany albo bez aplikacji). Wybierz kanał ponownie.",
};

export const SLACK_CONNECT_ERROR_MESSAGES: Record<SlackConnectErrorReason, string> = {
  STATE: "Link połączenia wygasł. Spróbuj ponownie.",
  DENIED: "Połączenie anulowano w Slacku.",
  FORBIDDEN: "Brak uprawnienia do zarządzania integracjami w całej firmie.",
  TAKEN: "Ta przestrzeń Slack jest już połączona z inną firmą.",
  FAILED: "Nie udało się połączyć ze Slackiem. Spróbuj ponownie.",
};

export const SLACK_LINK_NOT_CONNECTED_MESSAGE = "Ta przestrzeń Slack nie jest połączona z Twoją firmą.";

const SLACK_CONNECT_ERROR_SET: ReadonlySet<string> = new Set(SLACK_CONNECT_ERROR_REASONS);

export interface SlackConnectReturnToast {
  readonly title: string;
  readonly tone: "success" | "danger";
}

/** Zwraca powiadomienie po powrocie ze Slacka (`/settings/integrations?slack=connected|error&reason=…`). */
export function resolveSlackConnectReturnToast(
  slackParam: string | null,
  reasonParam: string | null,
): SlackConnectReturnToast | null {
  if (slackParam === "connected") {
    return { title: "Połączono ze Slackiem", tone: "success" };
  }
  if (slackParam === "error") {
    const message =
      reasonParam && SLACK_CONNECT_ERROR_SET.has(reasonParam)
        ? SLACK_CONNECT_ERROR_MESSAGES[reasonParam as SlackConnectErrorReason]
        : SLACK_CONNECT_ERROR_MESSAGES.FAILED;
    return { title: message, tone: "danger" };
  }
  return null;
}

/** Usuwa wskazane parametry zapytania z adresu URL i zachowuje pozostałe. */
export function stripSearchParams(
  pathname: string,
  searchParams: { toString(): string } | string,
  keys: readonly string[],
): string {
  const next = new URLSearchParams(typeof searchParams === "string" ? searchParams : searchParams.toString());
  for (const key of keys) {
    next.delete(key);
  }
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Zwraca listę zdarzeń bez duplikatów i w stałej kolejności z kontraktu. */
export function normalizeSlackNotificationEvents(events: readonly SlackNotificationEvent[]): SlackNotificationEvent[] {
  const selected = new Set(events);
  return SLACK_NOTIFICATION_EVENTS.filter((event) => selected.has(event));
}

/** Przełącza jedno zdarzenie powiadomień Slacka i zwraca znormalizowaną tablicę. */
export function toggleSlackNotificationEvent(
  events: readonly SlackNotificationEvent[],
  event: SlackNotificationEvent,
  checked: boolean,
): SlackNotificationEvent[] {
  const selected = new Set(events);
  if (checked) {
    selected.add(event);
  } else {
    selected.delete(event);
  }
  return normalizeSlackNotificationEvents([...selected]);
}

export interface TeamSlackChannelDraft {
  readonly installationId: string;
  readonly channelId: string;
  readonly events: readonly SlackNotificationEvent[];
}

/** Sprawdza poprawność formularza wyboru kanału i zdarzeń zespołu. */
export function validateSlackChannelSelection(draft: TeamSlackChannelDraft): string | null {
  if (!draft.installationId.trim()) {
    return "Wybierz przestrzeń Slack.";
  }
  if (!draft.channelId.trim()) {
    return "Wybierz kanał Slack.";
  }
  if (normalizeSlackNotificationEvents(draft.events).length === 0) {
    return "Wybierz co najmniej jedno zdarzenie.";
  }
  return null;
}

/**
 * Sprawdza, czy ustawienia kanału różnią się od zapisanych.
 * Gdy wysyłka jest wstrzymana (`pausedReason !== null`), ponowny zapis jest zawsze możliwy, aby zdjąć wstrzymanie.
 */
export function teamSlackChannelChanged(saved: TeamSlackChannel | null, draft: TeamSlackChannelDraft): boolean {
  if (!saved) {
    return Boolean(draft.channelId.trim());
  }
  if (saved.pausedReason !== null) {
    return true;
  }
  if (saved.installationId !== draft.installationId || saved.channelId !== draft.channelId) {
    return true;
  }
  const savedEvents = normalizeSlackNotificationEvents(saved.events);
  const draftEvents = normalizeSlackNotificationEvents(draft.events);
  if (savedEvents.length !== draftEvents.length) {
    return true;
  }
  return savedEvents.some((event, index) => event !== draftEvents[index]);
}

function normalizeSearchText(text: string): string {
  return text
    .replace(/[łŁ]/g, "l")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Filtruje kanały Slacka po nazwie (ignoruje początkowy znak `#`, wielkość liter i polskie znaki). */
export function filterSlackChannels(channels: readonly SlackChannelOption[], query: string): SlackChannelOption[] {
  const needle = normalizeSearchText(query.trim().replace(/^#+/, ""));
  if (!needle) {
    return [...channels];
  }
  return channels.filter((channel) => normalizeSearchText(channel.name).includes(needle));
}

/** Zamienia błąd podglądu albo potwierdzenia połączenia konta Slack na komunikat po polsku. */
export function formatSlackLinkError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 404) {
    return SLACK_LINK_NOT_CONNECTED_MESSAGE;
  }
  return formatApiError(error, fallback);
}

/** Sprawdza, czy link do wiadomości w Slacku jest bezpiecznym adresem `http:` albo `https:`. */
export function isSafeSlackMessageUrl(url: string | null | undefined): url is string {
  return Boolean(url) && isSafeExternalHttpUrl(url as string);
}
