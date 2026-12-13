/**
 * Czyste funkcje pomocnicze ekranu importu zadań z CSV i Jiry (etap 4f-2, KivoTasks#111).
 */
import {
  IMPORT_MAX_FILE_BYTES,
  type ImportBatch,
  type ImportColumn,
  type ImportField,
  type ImportMatchKind,
  type ImportProblem,
  type ImportSource,
} from "@kivotasks/contracts";

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  title: "Tytuł",
  description: "Opis",
  status: "Status",
  priority: "Priorytet",
  assignee: "Osoba",
  labels: "Etykiety",
  dueDate: "Termin",
  estimate: "Szacunek",
  createdAt: "Data utworzenia",
  completedAt: "Data zamknięcia",
  externalKey: "Klucz w źródle",
};

export const IMPORT_MATCH_KIND_LABELS: Record<ImportMatchKind, string> = {
  NAME: "po nazwie",
  CATEGORY: "po znaczeniu",
  MANUAL: "ręcznie",
  NONE: "nie dopasowano",
};

export const IMPORT_SOURCE_LABELS: Record<ImportSource, string> = {
  CSV: "Plik CSV",
  JIRA: "Eksport z Jiry",
};

/**
 * Dekoduje bajty pliku CSV jako UTF-8, a przy błędnym kodowaniu (np. polski Excel) wraca do Windows-1250.
 */
export function decodeImportBytes(input: ArrayBuffer | Uint8Array): string {
  const view = input instanceof Uint8Array ? input : new Uint8Array(input);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    return new TextDecoder("windows-1250").decode(view);
  }
}

export function isImportFileTooLarge(byteLength: number): boolean {
  return byteLength > IMPORT_MAX_FILE_BYTES;
}

const MAX_COLUMN_SAMPLE_LENGTH = 40;

/** Podpis kolumny w selektorze dopasowania pól: nagłówek (ew. numer przy powtórzeniach) i próbka. */
export function formatImportColumnOption(column: ImportColumn, duplicateHeader = false): string {
  const baseHeader = column.header.trim() || `Kolumna ${column.index + 1}`;
  const label = duplicateHeader ? `${baseHeader} #${column.index + 1}` : baseHeader;
  const rawSample = column.samples.find((sample) => sample.trim().length > 0)?.trim();
  if (!rawSample) return label;
  const sample =
    rawSample.length > MAX_COLUMN_SAMPLE_LENGTH ? `${rawSample.slice(0, MAX_COLUMN_SAMPLE_LENGTH - 1)}…` : rawSample;
  return `${label} (${sample})`;
}

type PolishPluralForm = "one" | "few" | "many";

function polishPluralForm(count: number): PolishPluralForm {
  const abs = Math.abs(count);
  if (abs === 1) return "one";
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
  return "many";
}

const ISSUE_NOUNS: Record<PolishPluralForm, string> = {
  one: "zadanie",
  few: "zadania",
  many: "zadań",
};

const ROW_NOUNS: Record<PolishPluralForm, string> = {
  one: "wiersz",
  few: "wiersze",
  many: "wierszy",
};

const SKIPPED_NOUNS: Record<PolishPluralForm, string> = {
  one: "pominięte",
  few: "pominięte",
  many: "pominiętych",
};

const NEW_LABEL_NOUNS: Record<PolishPluralForm, string> = {
  one: "nowa etykieta",
  few: "nowe etykiety",
  many: "nowych etykiet",
};

export function formatIssueCount(count: number): string {
  return `${count} ${ISSUE_NOUNS[polishPluralForm(count)]}`;
}

export function formatRowCount(count: number): string {
  return `${count} ${ROW_NOUNS[polishPluralForm(count)]}`;
}

export function formatSkippedCount(count: number): string {
  return `${count} ${SKIPPED_NOUNS[polishPluralForm(count)]}`;
}

export function formatNewLabelCount(count: number): string {
  return `${count} ${NEW_LABEL_NOUNS[polishPluralForm(count)]}`;
}

export function formatImportButtonLabel(count: number): string {
  return `Importuj ${formatIssueCount(count)}`;
}

export function formatImportedSuccessMessage(count: number): string {
  return `Zaimportowano ${formatIssueCount(count)}`;
}

export function formatImportBatchCounts(
  batch: Pick<ImportBatch, "importedCount" | "skippedCount" | "createdLabelCount">,
): string {
  return `${formatIssueCount(batch.importedCount)}, ${formatSkippedCount(batch.skippedCount)}, ${formatNewLabelCount(batch.createdLabelCount)}`;
}

export function formatUndoImportDescription(activeIssueCount: number): string {
  const verb = polishPluralForm(activeIssueCount) === "few" ? "trafią" : "trafi";
  return `${formatIssueCount(activeIssueCount)} z tego importu ${verb} do usuniętych. Etykiety zostaną w zespole.`;
}

/** Sortuje problemy: błędy (`ERROR`) przed ostrzeżeniami (`WARNING`), następnie rosnąco według numeru wiersza. */
export function sortImportProblems(problems: readonly ImportProblem[]): ImportProblem[] {
  return [...problems].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "ERROR" ? -1 : 1;
    return a.line - b.line;
  });
}

export function formatImportProblem(problem: Pick<ImportProblem, "line" | "message">): string {
  return problem.line > 0 ? `Wiersz ${problem.line}: ${problem.message}` : problem.message;
}

export function formatMoreProblems(totalCount: number, shownCount: number): string | null {
  return totalCount > shownCount ? `i jeszcze ${totalCount - shownCount}` : null;
}

/** Zwięzły opis źródła importu w panelu bocznym szczegółów zadania. */
export function formatIssueImportReference(importSource: ImportSource | null, importKey: string | null): string | null {
  if (!importSource) return null;
  const key = importKey?.trim() || null;
  if (importSource === "JIRA") {
    return key ? `Z Jiry: ${key}` : "Z Jiry";
  }
  return key ? `Z importu CSV: ${key}` : "Z importu CSV";
}
