import type { InboxItemKind } from "@kivotasks/contracts";

/**
 * Kategorie powiadomień Core (ADR-0048) dla wpisów w skrzynce, które idą też e-mailem (K-14). Każdy rodzaj osoba
 * wyłącza osobno w ustawieniach powiadomień (Portal albo KivoTasks). Wpisy `TRIAGE_*` i `TIMER_AUTO_STOPPED` zostają
 * tylko w skrzynce. Ten sam zestaw rodzajów ma wyzwalacz `inbox_items_enqueue_email` w bazie.
 */
export const INBOX_EMAIL_CATEGORY_BY_KIND = {
  ASSIGNED: "kivotasks.assignments",
  MENTIONED: "kivotasks.mentions",
  COMMENTED: "kivotasks.comments",
  SLA_WARNING: "kivotasks.sla",
  SLA_BREACHED: "kivotasks.sla",
  DUE_SOON: "kivotasks.deadlines",
  OVERDUE: "kivotasks.deadlines",
} as const satisfies Partial<Record<InboxItemKind, string>>;

export type EmailInboxKind = keyof typeof INBOX_EMAIL_CATEGORY_BY_KIND;
export type InboxEmailCategory = (typeof INBOX_EMAIL_CATEGORY_BY_KIND)[EmailInboxKind];

/** Czy wpis danego rodzaju idzie e-mailem. */
export function isEmailInboxKind(kind: string): kind is EmailInboxKind {
  return Object.hasOwn(INBOX_EMAIL_CATEGORY_BY_KIND, kind);
}

/** Najdłuższy fragment komentarza w e-mailu (znaki). */
export const INBOX_EMAIL_COMMENT_EXCERPT_LENGTH = 500;

export interface InboxEmailMessageInput {
  readonly kind: EmailInboxKind;
  readonly identifier: string;
  readonly issueTitle: string;
  readonly teamName: string | null;
  /** Imię i nazwisko osoby wykonującej; `null` we wpisach systemowych albo gdy katalog Core jej nie zna. */
  readonly actorName: string | null;
  /** Początek komentarza ze wzmiankami jako `@Imię Nazwisko` (wzmianka, komentarz). */
  readonly commentExcerpt: string | null;
  /** Termin zadania `RRRR-MM-DD` (przypomnienia o terminie). */
  readonly dueDate: string | null;
}

export interface InboxEmailMessage {
  readonly title: string;
  readonly body: string;
}

const polishDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** Data `RRRR-MM-DD` po polsku, np. „poniedziałek, 21 grudnia 2026”. Niepoprawna data wraca bez zmian. */
export function formatPolishDueDate(dateYmd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) return dateYmd;
  const date = new Date(`${dateYmd}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return dateYmd;
  return polishDateFormatter.format(date);
}

/** Deterministyczny `Idempotency-Key` zlecenia e-maila: jeden e-mail na wpis w skrzynce, także przy ponowieniach. */
export function buildInboxEmailIdempotencyKey(inboxItemId: string): string {
  return `kivotasks:inbox-email:${inboxItemId}`;
}

/**
 * Krótka treść powiadomienia na telefon (ADR-0124), np. „Nowe zadanie dla Ciebie: MAG-12”. Widać ją na zablokowanym
 * ekranie i przechodzi przez Expo oraz Apple albo Google, więc ma tylko rodzaj sprawy i numer zadania, bez nazwisk,
 * tytułów i komentarzy.
 */
export function buildInboxPushBody(kind: EmailInboxKind, identifier: string): string {
  const issue = identifier.trim();
  switch (kind) {
    case "ASSIGNED":
      return `Nowe zadanie dla Ciebie: ${issue}`;
    case "MENTIONED":
      return `Wzmianka o Tobie w ${issue}`;
    case "COMMENTED":
      return `Nowy komentarz w ${issue}`;
    case "SLA_WARNING":
      return `SLA: kończy się czas na ${issue}`;
    case "SLA_BREACHED":
      return `SLA przekroczone: ${issue}`;
    case "DUE_SOON":
      return `Zbliża się termin ${issue}`;
    case "OVERDUE":
      return `Minął termin ${issue}`;
  }
}

function issuePhrase(input: InboxEmailMessageInput): string {
  const title = input.issueTitle.trim();
  const team = input.teamName?.trim() ?? "";
  return team ? `„${title}” w zespole ${team}` : `„${title}”`;
}

function withExcerpt(lead: string, excerpt: string | null): string {
  const text = excerpt?.trim() ?? "";
  return text ? `${lead}:\n\n„${text}”` : `${lead}.`;
}

/**
 * Buduje neutralną płciowo polską treść e-maila o wpisie w skrzynce. Treść nie zawiera opisu zadania; przy wzmiance
 * i komentarzu dołącza początek komentarza. Przykład wzmianki: tytuł „Jan Kowalski wspomina o Tobie w MAG-12”,
 * treść „Komentarz w zadaniu „Sprawdzić skaner” w zespole Magazyn: …”.
 */
export function buildInboxEmailMessage(input: InboxEmailMessageInput): InboxEmailMessage {
  const identifier = input.identifier.trim();
  // Bez nazwiska tytuł e-maila to te same słowa co na telefonie
  const shortTitle = buildInboxPushBody(input.kind, identifier);
  const actor = input.actorName?.trim() || null;
  const issue = issuePhrase(input);
  const due = input.dueDate ? formatPolishDueDate(input.dueDate) : null;

  switch (input.kind) {
    case "ASSIGNED":
      return {
        title: shortTitle,
        body: actor ? `Zadanie ${issue}. Przypisanie: ${actor}.` : `Zadanie ${issue}.`,
      };
    case "MENTIONED":
      return {
        title: actor ? `${actor} wspomina o Tobie w ${identifier}` : shortTitle,
        body: withExcerpt(`Komentarz w zadaniu ${issue}`, input.commentExcerpt),
      };
    case "COMMENTED":
      return {
        title: shortTitle,
        body: withExcerpt(
          actor
            ? `${actor} dodaje komentarz w obserwowanym zadaniu ${issue}`
            : `Nowy komentarz w obserwowanym zadaniu ${issue}`,
          input.commentExcerpt,
        ),
      };
    case "SLA_WARNING":
      return {
        title: shortTitle,
        body: `Zadanie ${issue} zbliża się do terminu reakcji SLA.`,
      };
    case "SLA_BREACHED":
      return {
        title: shortTitle,
        body: `Minął termin reakcji SLA zadania ${issue}.`,
      };
    case "DUE_SOON":
      return {
        title: shortTitle,
        body: due ? `Termin zadania ${issue}: ${due}.` : `Zbliża się termin zadania ${issue}.`,
      };
    case "OVERDUE":
      return {
        title: shortTitle,
        body: due
          ? `Termin zadania ${issue} minął (${due}), a zadanie jest nadal otwarte.`
          : `Minął termin zadania ${issue}, a zadanie jest nadal otwarte.`,
      };
  }
}
