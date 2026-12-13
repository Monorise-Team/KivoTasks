import { IMPORT_MAX_COLUMNS, IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS } from "@kivotasks/contracts";
import { ApiFailure } from "./api";

export type CsvDelimiter = "," | ";" | "\t";

export interface ParsedImportCsv {
  readonly delimiter: CsvDelimiter;
  readonly fileSize: number;
  readonly headers: readonly string[];
  /** Wiersze danych (bez nagłówka i bez pustych wierszy), wyrównane do liczby kolumn nagłówka. */
  readonly rows: readonly (readonly string[])[];
}

function contentValidationError(message: string): ApiFailure {
  return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [{ field: "content", message }]);
}

/**
 * Wykrywa separator (`,`, `;` albo `\t`) z pierwszego niepustego wiersza nagłówka poza cudzysłowami.
 * Przy remisie wygrywa przecinek.
 */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  let start = 0;
  while (start < text.length && (text[start] === "\r" || text[start] === "\n")) {
    start += 1;
  }

  let inQuotes = false;
  let atFieldStart = true;
  let comma = 0;
  let semicolon = 0;
  let tab = 0;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
    } else if (ch === "\r" || ch === "\n") {
      break;
    } else if (ch === ",") {
      comma += 1;
      atFieldStart = true;
    } else if (ch === ";") {
      semicolon += 1;
      atFieldStart = true;
    } else if (ch === "\t") {
      tab += 1;
      atFieldStart = true;
    } else {
      atFieldStart = false;
    }
  }

  if (semicolon > comma && semicolon > tab) return ";";
  if (tab > comma && tab > semicolon) return "\t";
  return ",";
}

/**
 * Parsuje tekst CSV zgodny z RFC 4180 (cudzysłowy, podwójne `""`, wieloliniowe pola w cudzysłowach,
 * CRLF i LF). Zwraca wszystkie rekordy (w tym puste, przed odfiltrowaniem).
 */
function parseRfc4180Records(text: string, delimiter: CsvDelimiter): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    // Początek pola
    if (text[i] === '"') {
      i += 1; // otwierający cudzysłów
      let field = "";
      let closed = false;
      while (i < len) {
        const ch = text[i]!;
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            i += 1; // zamykający cudzysłów
            closed = true;
            break;
          }
        } else if (ch === "\r") {
          field += "\n";
          i += text[i + 1] === "\n" ? 2 : 1;
        } else {
          field += ch;
          i += 1;
        }
      }
      if (!closed) {
        throw contentValidationError("Niezamknięty cudzysłów w pliku CSV");
      }

      // Ewentualne znaki po zamykającym cudzysłowie do separatora albo końca wiersza
      let trailing = "";
      while (i < len && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n") {
        trailing += text[i]!;
        i += 1;
      }
      if (trailing.trim().length > 0) {
        field += trailing;
      }
      record.push(field);
    } else {
      const start = i;
      while (i < len && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n") {
        i += 1;
      }
      record.push(text.slice(start, i));
    }

    if (i < len && text[i] === delimiter) {
      i += 1;
      // Kończący separator na końcu pliku albo przed nową linią oznacza puste ostatnie pole
      if (i === len || text[i] === "\r" || text[i] === "\n") {
        record.push("");
      }
      if (i < len && (text[i] === "\r" || text[i] === "\n")) {
        i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
        records.push(record);
        record = [];
      }
      continue;
    }

    if (i < len && (text[i] === "\r" || text[i] === "\n")) {
      i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
      records.push(record);
      record = [];
      continue;
    }
  }

  if (record.length > 0) {
    records.push(record);
  }

  return records;
}

function isEmptyRecord(record: readonly string[]): boolean {
  return record.every((cell) => cell.trim() === "");
}

/**
 * Waliduje i parsuje zawartość pliku CSV (etap 4f-1):
 * - odrzuca znak NUL oraz rozmiar powyżej 5 MB (w bajtach UTF-8),
 * - usuwa UTF-8 BOM, wykrywa separator z nagłówka,
 * - pomija puste wiersze, wyrównuje krótkie wiersze pustymi komórkami i ignoruje nadmiarowe kolumny,
 * - sprawdza limity kolumn (500) i wierszy danych (5000).
 */
export function parseImportCsv(content: string): ParsedImportCsv {
  if (content.includes("\u0000")) {
    throw contentValidationError("Plik nie może zawierać znaku NUL");
  }

  const fileSize = Buffer.byteLength(content, "utf8");
  if (fileSize === 0) {
    throw contentValidationError("Plik jest pusty");
  }
  if (fileSize > IMPORT_MAX_FILE_BYTES) {
    throw contentValidationError("Plik może mieć najwyżej 5 MB");
  }

  const text = content.startsWith("\uFEFF") ? content.slice(1) : content;
  if (text.trim().length === 0) {
    throw contentValidationError("Plik nie zawiera nagłówka ani wierszy danych");
  }

  const delimiter = detectCsvDelimiter(text);
  const allRecords = parseRfc4180Records(text, delimiter);
  const nonEmptyRecords = allRecords.filter((rec) => !isEmptyRecord(rec));

  if (nonEmptyRecords.length === 0) {
    throw contentValidationError("Plik nie zawiera nagłówka ani wierszy danych");
  }

  const headers = nonEmptyRecords[0]!;
  if (headers.length > IMPORT_MAX_COLUMNS) {
    throw contentValidationError(`Plik może mieć najwyżej ${IMPORT_MAX_COLUMNS} kolumn`);
  }

  const rawDataRows = nonEmptyRecords.slice(1);
  if (rawDataRows.length === 0) {
    throw contentValidationError("Plik nie zawiera wierszy danych do zaimportowania");
  }
  if (rawDataRows.length > IMPORT_MAX_ROWS) {
    throw contentValidationError(`Plik może mieć najwyżej ${IMPORT_MAX_ROWS} wierszy`);
  }

  const colCount = headers.length;
  const rows: string[][] = rawDataRows.map((row) => {
    if (row.length === colCount) return row;
    if (row.length > colCount) return row.slice(0, colCount);
    const padded = row.slice();
    while (padded.length < colCount) {
      padded.push("");
    }
    return padded;
  });

  return {
    delimiter,
    fileSize,
    headers,
    rows,
  };
}
