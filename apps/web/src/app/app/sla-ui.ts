import {
  ISSUE_PRIORITY_LABELS,
  ISSUE_SLA_FILTERS,
  SLA_AMOUNT_LIMITS,
  SLA_PRIORITIES,
  type IssueSlaFilter,
  type SlaDurationUnit,
  type SlaPriority,
  type TeamSlaRule,
} from "@kivotasks/client";
import { isPolishFew } from "@kivotasks/client/display";

export { ISSUE_SLA_FILTERS, SLA_PRIORITIES };
export {
  describeIssueSla,
  formatSlaDueAt,
  formatSlaDuration,
  SLA_STATUS_LABELS,
  SLA_STATUS_TONES,
  type IssueSlaView,
} from "@kivotasks/client/display";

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
