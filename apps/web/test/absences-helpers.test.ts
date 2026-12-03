/**
 * Testy jednostkowe czystej logiki nieobecności pracowników (integracja K-05, ADR-0105):
 * okno 14 dni, wybór bieżącej vs nadchodzącej nieobecności oraz neutralne płciowo formatowanie w UI.
 */
import { describe, expect, it } from "vitest";
import {
  formatAbsenceShortDate,
  formatMemberAbsenceLabel,
  formatMemberOptionLabel,
  isMemberAbsenceCurrent,
} from "@/app/app/issue-ui";
import {
  ABSENCE_UPCOMING_WINDOW_DAYS,
  addCalendarDays,
  isAbsenceRelevant,
  selectDisplayAbsence,
} from "@/server/absences-helpers";

describe("logika okna 14 dni i wyboru nieobecności (absences-helpers)", () => {
  it("poprawnie dodaje dni kalendarzowe przez granice miesięcy, lat i rok przestępny", () => {
    expect(addCalendarDays("2026-12-01", 14)).toBe("2026-12-15");
    expect(addCalendarDays("2026-12-25", 14)).toBe("2027-01-08");
    expect(addCalendarDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addCalendarDays("2026-12-01", -1)).toBe("2026-11-30");
  });

  it("uznaje nieobecność za istotną tylko gdy trwa dziś albo zaczyna się w ciągu 14 dni", () => {
    const today = "2026-12-01";
    expect(ABSENCE_UPCOMING_WINDOW_DAYS).toBe(14);

    // Przeszła (zakończona wczoraj) -> nieistotna
    expect(isAbsenceRelevant({ startDate: "2026-11-25", endDate: "2026-11-30" }, today)).toBe(false);
    // Kończy się dziś -> istotna
    expect(isAbsenceRelevant({ startDate: "2026-11-28", endDate: "2026-12-01" }, today)).toBe(true);
    // Bieżąca -> istotna
    expect(isAbsenceRelevant({ startDate: "2026-11-30", endDate: "2026-12-05" }, today)).toBe(true);
    // Zaczyna się dokładnie za 14 dni -> istotna
    expect(isAbsenceRelevant({ startDate: "2026-12-15", endDate: "2026-12-18" }, today)).toBe(true);
    // Zaczyna się za 15 dni -> poza oknem
    expect(isAbsenceRelevant({ startDate: "2026-12-16", endDate: "2026-12-18" }, today)).toBe(false);
    // Odwrócony zakres -> nieistotna
    expect(isAbsenceRelevant({ startDate: "2026-12-10", endDate: "2026-12-05" }, today)).toBe(false);
  });

  it("wybiera bieżącą nieobecność przed nadchodzącą, najdłuższą przy nakładaniu i najbliższą z nadchodzących", () => {
    const today = "2026-12-08";

    expect(
      selectDisplayAbsence(
        [
          { startDate: "2026-12-14", endDate: "2026-12-18" },
          { startDate: "2026-12-07", endDate: "2026-12-11" },
        ],
        today,
      ),
    ).toEqual({ startDate: "2026-12-07", endDate: "2026-12-11" });

    // Nakładające się bieżące: wygrywa późniejsza data końca
    expect(
      selectDisplayAbsence(
        [
          { startDate: "2026-12-07", endDate: "2026-12-09" },
          { startDate: "2026-12-08", endDate: "2026-12-12" },
        ],
        today,
      ),
    ).toEqual({ startDate: "2026-12-08", endDate: "2026-12-12" });

    // Wyłącznie nadchodzące: wygrywa najbliższa
    expect(
      selectDisplayAbsence(
        [
          { startDate: "2026-12-18", endDate: "2026-12-20" },
          { startDate: "2026-12-12", endDate: "2026-12-15" },
          { startDate: "2026-12-30", endDate: "2027-01-02" },
        ],
        today,
      ),
    ).toEqual({ startDate: "2026-12-12", endDate: "2026-12-15" });

    // Brak istotnych nieobecności -> null
    expect(
      selectDisplayAbsence(
        [
          { startDate: "2026-11-01", endDate: "2026-11-05" },
          { startDate: "2026-12-25", endDate: "2026-12-28" },
        ],
        today,
      ),
    ).toBeNull();
  });
});

describe("neutralne płciowo formatowanie nieobecności w UI (issue-ui)", () => {
  it("formatuje bieżącą nieobecność jako „Nieobecność do DD.MM” oraz nadchodzącą bez półpauz", () => {
    expect(formatAbsenceShortDate("2026-12-11", "2026-12-08")).toBe("11.12");
    expect(formatAbsenceShortDate("2027-01-05", "2026-12-28")).toBe("05.01.2027");

    expect(isMemberAbsenceCurrent({ startDate: "2026-12-07", endDate: "2026-12-11" }, "2026-12-08")).toBe(true);
    expect(isMemberAbsenceCurrent({ startDate: "2026-12-12", endDate: "2026-12-15" }, "2026-12-08")).toBe(false);

    expect(formatMemberAbsenceLabel({ startDate: "2026-12-07", endDate: "2026-12-11" }, "2026-12-08")).toBe(
      "Nieobecność do 11.12",
    );
    expect(formatMemberAbsenceLabel({ startDate: "2026-12-12", endDate: "2026-12-15" }, "2026-12-08")).toBe(
      "Nieobecność od 12.12 do 15.12",
    );
    expect(formatMemberAbsenceLabel({ startDate: "2026-12-12", endDate: "2026-12-12" }, "2026-12-08")).toBe(
      "Nieobecność 12.12",
    );
    expect(formatMemberAbsenceLabel({ startDate: "2026-12-28", endDate: "2027-01-05" }, "2026-12-28")).toBe(
      "Nieobecność do 05.01.2027",
    );
    expect(formatMemberAbsenceLabel({ startDate: "2026-12-01", endDate: "2026-12-05" }, "2026-12-08")).toBeNull();
    expect(formatMemberAbsenceLabel(null, "2026-12-08")).toBeNull();
  });

  it("formatuje etykietę osoby w selektorach przypisania bez rodzaju nieobecności", () => {
    expect(
      formatMemberOptionLabel(
        {
          firstName: "Anna",
          lastName: "Nowak",
          absence: { startDate: "2026-12-07", endDate: "2026-12-11" },
        },
        "2026-12-08",
      ),
    ).toBe("Anna Nowak (Nieobecność do 11.12)");

    expect(
      formatMemberOptionLabel(
        {
          firstName: "Jan",
          lastName: "Kowalski",
          absence: null,
        },
        "2026-12-08",
      ),
    ).toBe("Jan Kowalski");
  });
});
