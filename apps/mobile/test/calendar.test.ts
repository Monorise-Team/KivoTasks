import { describe, expect, it } from "vitest";
import { addDays, buildMonthGrid, formatDayAccessibilityLabel, formatMonthTitle, shiftMonth } from "../src/calendar";

describe("kalendarz terminu na telefonie", () => {
  it("zaczyna tydzień od poniedziałku i poprawnie uzupełnia dni z sąsiednich miesięcy", () => {
    const grid = buildMonthGrid(2026, 12);
    expect(grid.every((week) => week.length === 7)).toBe(true);
    // 1 grudnia 2026 to wtorek, więc pierwszym polem jest poniedziałek 30 listopada
    expect(grid[0]?.[0]).toEqual({ ymd: "2026-11-30", day: 30, inMonth: false });
    expect(grid[0]?.[1]).toEqual({ ymd: "2026-12-01", day: 1, inMonth: true });
    // Ostatni tydzień przechodzi na początek stycznia 2027
    const lastWeek = grid.at(-1)!;
    expect(lastWeek[3]).toEqual({ ymd: "2026-12-31", day: 31, inMonth: true });
    expect(lastWeek[4]).toEqual({ ymd: "2027-01-01", day: 1, inMonth: false });
    expect(lastWeek[6]).toEqual({ ymd: "2027-01-03", day: 3, inMonth: false });
  });

  it("rozróżnia luty roku przestępnego i zwykłego", () => {
    const leapDays = buildMonthGrid(2024, 2)
      .flat()
      .filter((day) => day.inMonth);
    expect(leapDays).toHaveLength(29);
    expect(leapDays.at(-1)?.ymd).toBe("2024-02-29");

    const regularDays = buildMonthGrid(2026, 2)
      .flat()
      .filter((day) => day.inMonth);
    expect(regularDays).toHaveLength(28);
    expect(regularDays.at(-1)?.ymd).toBe("2026-02-28");
  });

  it("przechodzi przez przełom roku i dzień przestępny bez zależności od strefy czasowej", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2024-02-28", 2)).toBe("2024-03-01");
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 });
  });

  it("formatuje tytuł miesiąca i etykietę dnia dla czytnika ekranu", () => {
    expect(formatMonthTitle(2026, 12)).toBe("Grudzień 2026");
    expect(formatDayAccessibilityLabel("2026-12-29")).toBe("wtorek, 29 grudnia 2026");
    expect(formatDayAccessibilityLabel("2027-01-01")).toBe("piątek, 1 stycznia 2027");
  });
});
