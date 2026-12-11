import { describe, expect, it } from "vitest";
import { parseAppRoute } from "@/app/app/app-views";
import {
  formatDurationHours,
  formatDurationSummary,
  insightsListHref,
  padProgressDays,
  padProgressWeeks,
} from "@/app/app/insights-ui";

describe("ekran statystyk", () => {
  it("ma trasę zakładki i link do listy z filtrami", () => {
    expect(parseAppRoute("/teams/mag/insights")).toEqual({ kind: "team-insights", teamKey: "MAG" });
    expect(insightsListHref("mag", { assignee: "me", priority: undefined, stateId: "s-1" })).toBe(
      "/teams/MAG?assignee=me&stateId=s-1",
    );
  });

  it("pisze czasy po polsku", () => {
    expect(formatDurationHours(0.4)).toBe("Poniżej 1 h");
    expect(formatDurationHours(5)).toBe("5 h");
    expect(formatDurationHours(24)).toBe("1 dzień");
    expect(formatDurationHours(36)).toBe("1,5 dnia");
    expect(formatDurationHours(72)).toBe("3 dni");
    expect(formatDurationSummary(5, 30, 50)).toBe("Mediana z 5 zadań, 75% do 2,1 dnia");
  });

  it("wydłuża oś do końca cyklu i daty docelowej projektu", () => {
    const today = { date: "2026-12-10", scope: 4, completed: 1 };
    expect(padProgressDays([today], "2026-12-12").map((point) => point.date)).toEqual([
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    // Czwartek 10 grudnia: kolejne niedziele 13 i 20 grudnia, a na końcu sama data docelowa (środa 23 grudnia)
    expect(padProgressWeeks([today], "2026-12-23").map((point) => point.date)).toEqual([
      "2026-12-10",
      "2026-12-13",
      "2026-12-20",
      "2026-12-23",
    ]);
  });
});
