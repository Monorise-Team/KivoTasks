import { describe, expect, it } from "vitest";
import { buildMembershipProgress, insightsWeekStarts, weeklyProgressDates } from "@/server/insights-helpers";

describe("statystyki: okresy i przebieg", () => {
  it("liczy tygodnie od poniedziałku i punkty tygodniowe projektu", () => {
    expect(insightsWeekStarts("2026-12-10", 3)).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    expect(weeklyProgressDates("2026-11-25", "2026-12-10")).toEqual(["2026-11-29", "2026-12-06", "2026-12-10"]);
  });

  it("odtwarza zakres cyklu z dodawania, wyjmowania i anulowania zadań", () => {
    const at = (value: string) => new Date(value);
    const points = buildMembershipProgress({
      targetId: "cykl-12",
      timeZone: "Europe/Warsaw",
      dates: ["2026-12-01", "2026-12-02", "2026-12-03"],
      issues: [
        // W cyklu od utworzenia, ukończone 2 grudnia
        {
          id: "a",
          createdAt: at("2026-11-30T10:00:00Z"),
          completedAt: at("2026-12-02T12:00:00Z"),
          canceledAt: null,
          currentTargetId: "cykl-12",
        },
        // Dodane do cyklu 2 grudnia
        {
          id: "b",
          createdAt: at("2026-11-20T10:00:00Z"),
          completedAt: null,
          canceledAt: null,
          currentTargetId: "cykl-12",
        },
        // Wyjęte z cyklu 3 grudnia
        { id: "c", createdAt: at("2026-11-30T10:00:00Z"), completedAt: null, canceledAt: null, currentTargetId: null },
        // Anulowane 2 grudnia
        {
          id: "d",
          createdAt: at("2026-11-30T10:00:00Z"),
          completedAt: null,
          canceledAt: at("2026-12-02T09:00:00Z"),
          currentTargetId: "cykl-12",
        },
      ],
      events: [
        { issueId: "b", createdAt: at("2026-12-02T08:00:00Z"), beforeId: null, afterId: "cykl-12" },
        { issueId: "c", createdAt: at("2026-12-03T08:00:00Z"), beforeId: "cykl-12", afterId: "cykl-13" },
      ],
    });
    expect(points).toEqual([
      { date: "2026-12-01", scope: 3, completed: 0 },
      { date: "2026-12-02", scope: 3, completed: 1 },
      { date: "2026-12-03", scope: 2, completed: 1 },
    ]);
  });
});
