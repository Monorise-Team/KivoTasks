import {
  ISSUE_PRIORITY_LABELS,
  ISSUE_SLA_FILTERS,
  SLA_AMOUNT_LIMITS,
  SLA_PRIORITIES,
  issueSlaStatus,
  type IssueListItem,
  type IssueSlaFilter,
  type SlaDurationUnit,
  type SlaPriority,
  type SlaStatus,
  type TeamSlaRule,
} from "@kivotasks/client";
import { isPolishFew } from "./cycle-ui";

export { ISSUE_SLA_FILTERS, SLA_PRIORITIES };

/** Jednostki reguły SLA w polu wyboru ustawień zespołu. */
export const SLA_UNIT_OPTIONS: readonly { readonly value: SlaDurationUnit; readonly label: string }[] = [
  { value: "HOURS", label: "Godziny" },
  { value: "BUSINESS_DAYS", label: "Dni robocze" },
];

/** Etykiety filtra SLA na liście zadań. */
export const ISSUE_SLA_FILTER_LABELS: Record<IssueSlaFilter, string> = {
  active: "Z terminem SLA",
  at_risk: "SLA zagrożone",
  breached: "SLA przekroczone",
};

/** Etykiety stanu SLA (karta zadania i podpowiedzi). */
export const SLA_STATUS_LABELS: Record<SlaStatus, string> = {
  ON_TRACK: "W terminie",
  AT_RISK: "Zagrożone",
  BREACHED: "Przekroczone",
  MET: "Dotrzymane",
};

/** Kolor plakietki stanu SLA z tokenów `ui`. */
export const SLA_STATUS_TONES: Record<SlaStatus, "neutral" | "warning" | "danger" | "success"> = {
  ON_TRACK: "neutral",
  AT_RISK: "warning",
  BREACHED: "danger",
  MET: "success",
};

/** Czy wartość z adresu albo pola wyboru jest filtrem SLA (`active`, `at_risk`, `breached`). */
export function parseIssueSlaFilter(raw: string | null | undefined): IssueSlaFilter | undefined {
  return ISSUE_SLA_FILTERS.find((value) => value === raw);
}

/** Odmiana godzin: „1 godzina”, „4 godziny”, „8 godzin”, „22 godziny”. */
export function formatHours(count: number): string {
  if (count === 1) return "1 godzina";
  return isPolishFew(count) ? `${count} godziny` : `${count} godzin`;
}

/** Odmiana dni roboczych: „1 dzień roboczy”, „2 dni robocze”, „5 dni roboczych”. */
export function formatBusinessDays(count: number): string {
  if (count === 1) return "1 dzień roboczy";
  return isPolishFew(count) ? `${count} dni robocze` : `${count} dni roboczych`;
}

/** Czas reguły po polsku, np. „4 godziny” albo „2 dni robocze”. */
export function formatSlaRuleDuration(rule: Pick<TeamSlaRule, "unit" | "amount">): string {
  return rule.unit === "HOURS" ? formatHours(rule.amount) : formatBusinessDays(rule.amount);
}

/** Nazwa priorytetu reguły, np. „Pilny”. */
export function formatSlaPriority(priority: SlaPriority): string {
  return ISSUE_PRIORITY_LABELS[priority];
}

/** Wiersz formularza reguł SLA: priorytet, włączenie, jednostka i liczba (tekst z pola). */
export interface SlaRuleDraft {
  readonly priority: SlaPriority;
  readonly enabled: boolean;
  readonly unit: SlaDurationUnit;
  readonly amount: string;
}

/** Wiersze formularza dla wszystkich priorytetów; priorytet bez reguły jest wyłączony z domyślnymi wartościami. */
export function buildSlaRuleDrafts(rules: readonly TeamSlaRule[]): SlaRuleDraft[] {
  return SLA_PRIORITIES.map((priority) => {
    const rule = rules.find((candidate) => candidate.priority === priority);
    return rule
      ? { priority, enabled: true, unit: rule.unit, amount: String(rule.amount) }
      : {
          priority,
          enabled: false,
          unit: priority <= 2 ? "HOURS" : "BUSINESS_DAYS",
          amount: priority <= 2 ? "8" : "5",
        };
  });
}

/** Komunikat błędu liczby w wierszu albo `null`, gdy liczba mieści się w granicach jednostki. */
export function validateSlaRuleDraft(draft: SlaRuleDraft): string | null {
  if (!draft.enabled) return null;
  const limits = SLA_AMOUNT_LIMITS[draft.unit];
  const amount = Number(draft.amount.trim());
  if (!draft.amount.trim() || !Number.isInteger(amount) || amount < limits.min || amount > limits.max) {
    return draft.unit === "HOURS"
      ? `Podaj od ${limits.min} do ${limits.max} godzin`
      : `Podaj od ${limits.min} do ${limits.max} dni roboczych`;
  }
  return null;
}

/** Reguły do zapisu z wierszy formularza (tylko włączone, z poprawną liczbą); `null`, gdy któryś wiersz ma błąd. */
export function slaRulesFromDrafts(drafts: readonly SlaRuleDraft[]): TeamSlaRule[] | null {
  if (drafts.some((draft) => validateSlaRuleDraft(draft) !== null)) return null;
  return drafts
    .filter((draft) => draft.enabled)
    .map((draft) => ({ priority: draft.priority, unit: draft.unit, amount: Number(draft.amount.trim()) }));
}

/** Czy reguły w formularzu różnią się od zapisanych. */
export function slaRulesChanged(saved: readonly TeamSlaRule[], next: readonly TeamSlaRule[]): boolean {
  if (saved.length !== next.length) return true;
  return next.some((rule) => {
    const current = saved.find((candidate) => candidate.priority === rule.priority);
    return !current || current.unit !== rule.unit || current.amount !== rule.amount;
  });
}

/** Krótki czas: „45 min”, „3 godz.”, „2 dni”. Zaokrągla w dół, minimum „1 min”. */
export function formatSlaDuration(milliseconds: number): string {
  const minutes = Math.max(1, Math.floor(Math.abs(milliseconds) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} godz.`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 dzień" : `${days} dni`;
}

/** SLA zadania w danej chwili z czasem do terminu albo po terminie; `null`, gdy zadanie nie ma SLA. */
export interface IssueSlaView {
  readonly status: SlaStatus;
  readonly label: string;
  readonly title: string;
}

const slaDueFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Data terminu SLA po polsku, np. „30 mar, 15:00”. */
export function formatSlaDueAt(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : slaDueFormatter.format(parsed);
}

/**
 * Stan SLA zadania liczony w przeglądarce w chwili `now` (lista nie musi się odświeżać, żeby pokazać zagrożenie):
 * „SLA 3 godz.” do terminu, „SLA po terminie 20 min” dla otwartego po terminie, „SLA przekroczone” albo
 * „SLA dotrzymane” po zamknięciu.
 */
export function describeIssueSla(
  issue: Pick<IssueListItem, "sla" | "completedAt" | "canceledAt">,
  now: Date = new Date(),
): IssueSlaView | null {
  const sla = issue.sla;
  if (!sla) return null;
  const closedAt = issue.completedAt ?? issue.canceledAt;
  const status = issueSlaStatus(sla, closedAt, now);
  const dueLabel = formatSlaDueAt(sla.dueAt);
  const remaining = new Date(sla.dueAt).getTime() - now.getTime();

  if (closedAt !== null) {
    return status === "MET"
      ? { status, label: "SLA dotrzymane", title: `Termin SLA: ${dueLabel}. Zadanie zamknięto w terminie.` }
      : { status, label: "SLA przekroczone", title: `Termin SLA: ${dueLabel}. Zadanie zamknięto po terminie.` };
  }
  if (remaining <= 0 || status === "BREACHED") {
    const late = formatSlaDuration(remaining);
    return {
      status: "BREACHED",
      label: `SLA po terminie ${late}`,
      title: `Termin SLA minął: ${dueLabel} (${late} temu)`,
    };
  }
  const left = formatSlaDuration(remaining);
  return {
    status,
    label: `SLA ${left}`,
    title:
      status === "AT_RISK"
        ? `Termin SLA: ${dueLabel} (zostało ${left}). Kończy się czas na zamknięcie zadania.`
        : `Termin SLA: ${dueLabel} (zostało ${left})`,
  };
}
