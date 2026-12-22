/**
 * Testy jednostkowe pomocników sekcji „Przyjęcia i odejścia” w ustawieniach zespołu (etap 5b, K-07, ADR-0123).
 */
import { describe, expect, it } from "vitest";
import {
  PERSON_LIST_DISABLED_LABEL,
  PERSON_LIST_RULE_META,
  PERSON_LIST_ZERO_SUBTASKS_HINT,
  buildPersonListTemplateOptions,
  formatPersonListRuleSavedToast,
  formatPersonListTemplateSummary,
  getPersonListRuleMeta,
} from "@/app/app/person-lists-ui";

describe("person-lists-ui", () => {
  it("udostępnia etykiety, opisy i zakres firmowy dla wszystkich rodzajów reguł", () => {
    expect(getPersonListRuleMeta("COMPANY_JOIN")).toEqual({
      label: "Nowa osoba w firmie",
      description: "Gdy kadry zapiszą umowę w HiraHR, a bez HiraHR po dodaniu osoby w Portalu.",
      companyWide: true,
    });
    expect(getPersonListRuleMeta("TEAM_JOIN")).toEqual({
      label: "Nowa osoba w dziale",
      description: "Gdy ktoś dołącza do działu tego zespołu. Zmiana roli w dziale nie tworzy listy.",
      companyWide: false,
    });
    expect(getPersonListRuleMeta("COMPANY_LEAVE")).toEqual({
      label: "Odejście z firmy",
      description:
        "Najwcześniej 30 dni przed ostatnim dniem pracy z HiraHR, a bez HiraHR po oznaczeniu osoby jako byłej.",
      companyWide: true,
    });
    expect(Object.keys(PERSON_LIST_RULE_META)).toEqual(["COMPANY_JOIN", "TEAM_JOIN", "COMPANY_LEAVE"]);
  });

  it("formatuje liczbę podzadań z poprawną polską odmianą i podpowiedzią dla zera", () => {
    expect(formatPersonListTemplateSummary(0)).toBe(PERSON_LIST_ZERO_SUBTASKS_HINT);
    expect(formatPersonListTemplateSummary(1)).toBe("1 podzadanie");
    expect(formatPersonListTemplateSummary(2)).toBe("2 podzadania");
    expect(formatPersonListTemplateSummary(4)).toBe("4 podzadania");
    expect(formatPersonListTemplateSummary(5)).toBe("5 podzadań");
    expect(formatPersonListTemplateSummary(12)).toBe("12 podzadań");
    expect(formatPersonListTemplateSummary(22)).toBe("22 podzadania");
  });

  it("buduje opcje szablonów zaczynające się od „Wyłączone” i zachowuje bieżący szablon spoza listy", () => {
    const templates = [
      { id: "t-1", name: "Wdrożenie" },
      { id: "t-2", name: "Odejście" },
    ];
    expect(buildPersonListTemplateOptions(templates)).toEqual([
      { value: "", label: PERSON_LIST_DISABLED_LABEL },
      { value: "t-1", label: "Wdrożenie" },
      { value: "t-2", label: "Odejście" },
    ]);
    expect(buildPersonListTemplateOptions(templates, { id: "t-1", name: "Wdrożenie" })).toHaveLength(3);
    expect(buildPersonListTemplateOptions(templates, { id: "t-9", name: "Starszy szablon" })).toEqual([
      { value: "", label: PERSON_LIST_DISABLED_LABEL },
      { value: "t-1", label: "Wdrożenie" },
      { value: "t-2", label: "Odejście" },
      { value: "t-9", label: "Starszy szablon" },
    ]);
  });

  it("tworzy właściwy tekst potwierdzenia po włączeniu, zmianie i wyłączeniu reguły", () => {
    expect(formatPersonListRuleSavedToast("COMPANY_JOIN", null, "t-1")).toBe("Włączono listę: Nowa osoba w firmie");
    expect(formatPersonListRuleSavedToast("TEAM_JOIN", "t-1", "t-2")).toBe("Zmieniono szablon: Nowa osoba w dziale");
    expect(formatPersonListRuleSavedToast("COMPANY_LEAVE", "t-2", null)).toBe("Wyłączono listę: Odejście z firmy");
  });
});
