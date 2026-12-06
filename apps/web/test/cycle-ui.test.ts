import { describe, expect, it } from "vitest";
import {
  describeCycleSettings,
  formatCycleDateRange,
  formatCycleName,
  formatCycleTimeHint,
  formatCyclesCount,
  formatWeeksCount,
  pickCurrentCycle,
} from "@/app/app/cycle-ui";

const TODAY = "2026-12-09";

describe("pomocniki widoku cykli", () => {
  it("pokazuje własną nazwę cyklu albo jego numer oraz zakres dat", () => {
    expect(formatCycleName({ number: 3, name: null })).toBe("Cykl 3");
    expect(formatCycleName({ number: 3, name: "  " })).toBe("Cykl 3");
    expect(formatCycleName({ number: 3, name: "Sprint wiosenny" })).toBe("Sprint wiosenny");
    expect(formatCycleDateRange({ startsOn: "2026-12-07", endsOn: "2026-12-20" }, TODAY)).toBe("7 gru – 20 gru");
  });

  it("opisuje czas do startu i do końca cyklu", () => {
    expect(formatCycleTimeHint({ status: "UPCOMING", startsOn: "2026-12-10", endsOn: "2026-12-23" }, TODAY)).toBe(
      "Start jutro",
    );
    expect(formatCycleTimeHint({ status: "UPCOMING", startsOn: "2026-12-14", endsOn: "2026-12-27" }, TODAY)).toBe(
      "Start za 5 dni",
    );
    // Dziś też się liczy: koniec jutro to jeszcze 2 dni pracy
    expect(formatCycleTimeHint({ status: "CURRENT", startsOn: "2026-12-07", endsOn: "2026-12-10" }, TODAY)).toBe(
      "Do końca: 2 dni",
    );
    expect(formatCycleTimeHint({ status: "CURRENT", startsOn: "2026-12-07", endsOn: TODAY }, TODAY)).toBe(
      "Ostatni dzień",
    );
    expect(formatCycleTimeHint({ status: "CURRENT", startsOn: "2026-11-23", endsOn: "2026-12-06" }, TODAY)).toBe(
      "Czeka na zamknięcie",
    );
    expect(
      formatCycleTimeHint({ status: "COMPLETED", startsOn: "2026-11-23", endsOn: "2026-12-06" }, TODAY),
    ).toBeNull();
  });

  it("wybiera cykl obejmujący dziś, a bez niego ostatni bieżący", () => {
    const waiting = { id: "a", status: "CURRENT" as const, startsOn: "2026-11-23", endsOn: "2026-12-06" };
    const running = { id: "b", status: "CURRENT" as const, startsOn: "2026-12-07", endsOn: "2026-12-20" };
    const upcoming = { id: "c", status: "UPCOMING" as const, startsOn: "2026-12-21", endsOn: "2027-01-03" };
    expect(pickCurrentCycle([waiting, running, upcoming], TODAY)?.id).toBe("b");
    expect(pickCurrentCycle([waiting, upcoming], TODAY)?.id).toBe("a");
    expect(pickCurrentCycle([upcoming], TODAY)).toBeNull();
  });

  it("odmienia liczby tygodni i cykli oraz opisuje ustawienia zespołu", () => {
    expect([1, 2, 4, 5, 8].map(formatWeeksCount)).toEqual([
      "1 tydzień",
      "2 tygodnie",
      "4 tygodnie",
      "5 tygodni",
      "8 tygodni",
    ]);
    expect([1, 3, 6].map(formatCyclesCount)).toEqual(["1 cykl", "3 cykle", "6 cykli"]);
    expect(describeCycleSettings({ enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 })).toBe(
      "Co 2 tygodnie od poniedziałku, 2 przyszłe cykle",
    );
    expect(describeCycleSettings({ enabled: true, durationWeeks: 1, startWeekday: 3, upcomingCount: 5 })).toBe(
      "Co tydzień od środy, 5 przyszłych cykli",
    );
  });
});
