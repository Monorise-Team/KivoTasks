import { describe, expect, it } from "vitest";
import {
  decodeImportBytes,
  formatImportBatchCounts,
  formatImportButtonLabel,
  formatImportColumnOption,
  formatImportProblem,
  formatImportedSuccessMessage,
  formatIssueImportReference,
  formatRowCount,
  formatUndoImportDescription,
  sortImportProblems,
} from "@/app/app/import-ui";

describe("pomocniki ekranu importu", () => {
  it("odmienia po polsku liczby zadań, wierszy i podsumowania importu", () => {
    expect(formatImportButtonLabel(0)).toBe("Importuj 0 zadań");
    expect(formatImportButtonLabel(1)).toBe("Importuj 1 zadanie");
    expect(formatImportButtonLabel(2)).toBe("Importuj 2 zadania");
    expect(formatImportButtonLabel(12)).toBe("Importuj 12 zadań");
    expect(formatImportButtonLabel(22)).toBe("Importuj 22 zadania");
    expect(formatImportButtonLabel(798)).toBe("Importuj 798 zadań");
    expect(formatImportedSuccessMessage(798)).toBe("Zaimportowano 798 zadań");
    expect(formatRowCount(1)).toBe("1 wiersz");
    expect(formatRowCount(3)).toBe("3 wiersze");
    expect(formatRowCount(5)).toBe("5 wierszy");
    expect(formatImportBatchCounts({ importedCount: 798, skippedCount: 2, createdLabelCount: 3 })).toBe(
      "798 zadań, 2 pominięte, 3 nowe etykiety",
    );
    expect(formatUndoImportDescription(1)).toBe(
      "1 zadanie z tego importu trafi do usuniętych. Etykiety zostaną w zespole.",
    );
    expect(formatUndoImportDescription(4)).toBe(
      "4 zadania z tego importu trafią do usuniętych. Etykiety zostaną w zespole.",
    );
    expect(formatUndoImportDescription(798)).toBe(
      "798 zadań z tego importu trafi do usuniętych. Etykiety zostaną w zespole.",
    );
  });

  it("dekoduje UTF-8 oraz wraca do Windows-1250 dla polskich znaków z Excela", () => {
    const utf8Bytes = new TextEncoder().encode("Tytuł;Status\nNaprawa bramy;W toku");
    expect(decodeImportBytes(utf8Bytes.buffer)).toBe("Tytuł;Status\nNaprawa bramy;W toku");

    // „Łódź” w Windows-1250 (niepoprawna sekwencja UTF-8 wymusza dekoder windows-1250)
    const win1250Bytes = new Uint8Array([0xa3, 0xf3, 0x64, 0x9f]);
    expect(decodeImportBytes(win1250Bytes)).toBe("Łódź");
  });

  it("formatuje odnośnik źródła importu w szczegółach zadania", () => {
    expect(formatIssueImportReference("JIRA", "WH-104")).toBe("Z Jiry: WH-104");
    expect(formatIssueImportReference("JIRA", null)).toBe("Z Jiry");
    expect(formatIssueImportReference("CSV", "EXT-12")).toBe("Z importu CSV: EXT-12");
    expect(formatIssueImportReference("CSV", "  ")).toBe("Z importu CSV");
    expect(formatIssueImportReference(null, "WH-104")).toBeNull();
  });

  it("porządkuje błędy przed ostrzeżeniami i formatuje etykiety kolumn oraz problemów", () => {
    const sorted = sortImportProblems([
      { line: 8, field: "dueDate", severity: "WARNING", message: "Nieznany format terminu" },
      { line: 14, field: "title", severity: "ERROR", message: "Brak tytułu" },
      { line: 3, field: "estimate", severity: "ERROR", message: "Niepoprawny szacunek" },
    ]);
    expect(sorted.map((item) => formatImportProblem(item))).toEqual([
      "Wiersz 3: Niepoprawny szacunek",
      "Wiersz 14: Brak tytułu",
      "Wiersz 8: Nieznany format terminu",
    ]);

    expect(formatImportColumnOption({ index: 0, header: "Summary", samples: ["Awaria wózka"] })).toBe(
      "Summary (Awaria wózka)",
    );
    expect(formatImportColumnOption({ index: 1, header: "Labels", samples: ["pilne"] }, true)).toBe(
      "Labels #2 (pilne)",
    );
    expect(formatImportColumnOption({ index: 2, header: "", samples: [] })).toBe("Kolumna 3");
  });
});
