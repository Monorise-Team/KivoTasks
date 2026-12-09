import { TEAM_ARCHIVE_MONTHS, type TeamArchiveMonths, type TeamArchiveSettings } from "@kivotasks/contracts";
import { isPolishFew } from "./cycle-ui";

export { TEAM_ARCHIVE_MONTHS, type TeamArchiveMonths };

export const DEFAULT_TEAM_ARCHIVE_SETTINGS: TeamArchiveSettings = {
  autoArchiveMonths: 6,
  autoCloseMonths: null,
  archivedCount: 0,
};

const defaultArchiveDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** Sprawdza, czy wartość z pola wyboru jest jedną z dozwolonych liczb miesięcy (`1`, `3`, `6`, `9`, `12`). */
export function parseTeamArchiveMonths(raw: string): TeamArchiveMonths | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return null;
  return (TEAM_ARCHIVE_MONTHS as readonly number[]).includes(parsed) ? (parsed as TeamArchiveMonths) : null;
}

/** Odmiana liczby miesięcy w miejscowniku po „po”: „1 miesiącu”, „3 miesiącach”, „12 miesiącach”. */
export function formatArchiveMonthsAfter(months: number): string {
  return months === 1 ? "1 miesiącu" : `${months} miesiącach`;
}

/** Odmiana liczby zadań w archiwum: „0 zadań”, „1 zadanie”, „2 zadania”, „12 zadań”. */
export function formatArchivedIssuesCount(count: number): string {
  if (count === 1) return "1 zadanie";
  return isPolishFew(count) ? `${count} zadania` : `${count} zadań`;
}

/** Formatuje datę archiwizacji po polsku (np. „3 grudnia 2026”). */
export function formatArchivedDate(iso: string, timeZone?: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  if (!timeZone) {
    return defaultArchiveDateFormatter.format(parsed);
  }
  return new Intl.DateTimeFormat("pl-PL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(parsed);
}

/** Krótki opis daty archiwizacji w wierszu na stronie archiwum zespołu. */
export function formatArchivedSinceLabel(iso: string, timeZone?: string): string {
  return `W archiwum od ${formatArchivedDate(iso, timeZone)}`;
}

/** Treść banera na górze zarchiwizowanego zadania. */
export function formatArchivedIssueBanner(iso: string, timeZone?: string): string {
  return `Zadanie jest w archiwum od ${formatArchivedDate(iso, timeZone)}. Przywróć je, aby je zmienić.`;
}
