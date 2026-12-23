import { issueSlaStatus, type IssueListItem, type SlaStatus } from "@kivotasks/contracts";

/** Etykiety stanu SLA (karta zadania i podpowiedzi). */
export const SLA_STATUS_LABELS: Record<SlaStatus, string> = {
  ON_TRACK: "W terminie",
  AT_RISK: "Zagrożone",
  BREACHED: "Przekroczone",
  MET: "Dotrzymane",
};

/** Znaczenie koloru plakietki stanu SLA. */
export const SLA_STATUS_TONES: Record<SlaStatus, "neutral" | "warning" | "danger" | "success"> = {
  ON_TRACK: "neutral",
  AT_RISK: "warning",
  BREACHED: "danger",
  MET: "success",
};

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
 * Stan SLA zadania liczony na urządzeniu w chwili `now` (lista nie musi się odświeżać, żeby pokazać zagrożenie):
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
