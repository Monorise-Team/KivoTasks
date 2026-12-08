import { describe, expect, it } from "vitest";
import {
  OPEN_ENDED_FUTURE_DAYS,
  TIMELINE_PIXELS_PER_DAY,
  applyMilestoneDrag,
  applyProjectDrag,
  computeProjectBarLayout,
  computeTimelineTicks,
  computeTimelineWindow,
  dateToX,
  deltaXToDays,
  partitionTimelineProjects,
  xToDateYmd,
} from "@/app/app/timeline-ui";

describe("oś czasu projektów: przeliczanie dat, paski, nagłówki i przeciąganie", () => {
  const todayYmd = "2026-12-10";

  it("przelicza daty na pozycję X i z powrotem dla każdej skali", () => {
    const window = computeTimelineWindow(
      [{ startDate: "2026-12-01", targetDate: "2027-01-31", milestones: [] }],
      todayYmd,
      "months",
    );
    const xStart = dateToX("2026-12-01", window.startDay, "months");
    const xEnd = dateToX("2026-12-11", window.startDay, "months");
    expect(xEnd - xStart).toBe(10 * TIMELINE_PIXELS_PER_DAY.months);
    expect(xToDateYmd(xStart, window.startDay, "months")).toBe("2026-12-01");
    expect(deltaXToDays(25, "weeks")).toBe(1);
    expect(deltaXToDays(-13, "months")).toBe(-2);
  });

  it("przesuwa obie daty projektu przy przeciąganiu paska (move) oraz datę kamienia milowego", () => {
    expect(applyProjectDrag({ startDate: "2026-12-01", targetDate: "2027-01-31" }, "move", 14)).toEqual({
      startDate: "2026-12-15",
      targetDate: "2027-02-14",
    });
    expect(applyProjectDrag({ startDate: "2026-12-01", targetDate: null }, "move", -5)).toEqual({
      startDate: "2026-11-26",
      targetDate: null,
    });
    expect(applyMilestoneDrag("2026-12-20", 12)).toBe("2027-01-01");
  });

  it("ogranicza zmianę krawędzi tak, aby data docelowa nigdy nie była wcześniejsza niż rozpoczęcia", () => {
    // Próba przesunięcia startu poza datę docelową zaciska start na targetDate
    expect(applyProjectDrag({ startDate: "2026-12-01", targetDate: "2026-12-10" }, "resize-start", 30)).toEqual({
      startDate: "2026-12-10",
      targetDate: "2026-12-10",
    });
    // Próba cofnięcia daty docelowej przed start zaciska ją na startDate
    expect(applyProjectDrag({ startDate: "2026-12-01", targetDate: "2026-12-10" }, "resize-end", -20)).toEqual({
      startDate: "2026-12-01",
      targetDate: "2026-12-01",
    });
    // Wydłużenie końca projektu Otwarcie Gdańska do 14 lutego
    expect(applyProjectDrag({ startDate: "2026-12-01", targetDate: "2027-01-31" }, "resize-end", 14)).toEqual({
      startDate: "2026-12-01",
      targetDate: "2027-02-14",
    });
  });

  it("wyznacza układ paska dla zakresu dat, projektu z samą datą docelową, samą datą startu i bez dat", () => {
    const window = computeTimelineWindow(
      [{ startDate: "2026-12-01", targetDate: "2026-12-31", milestones: [] }],
      todayYmd,
      "months",
    );

    // Zakres włącznie (10 dni: 1–10 grudnia)
    const rangeBar = computeProjectBarLayout(
      { startDate: "2026-12-01", targetDate: "2026-12-10" },
      todayYmd,
      window.startDay,
      "months",
    );
    expect(rangeBar).toMatchObject({
      kind: "range",
      width: 10 * TIMELINE_PIXELS_PER_DAY.months,
    });

    // Tylko data docelowa: punktowy znacznik w dniu docelowym
    const targetOnly = computeProjectBarLayout(
      { startDate: null, targetDate: "2026-12-20" },
      todayYmd,
      window.startDay,
      "months",
    );
    expect(targetOnly).toEqual({
      kind: "target-only",
      left: dateToX("2026-12-20", window.startDay, "months"),
      width: TIMELINE_PIXELS_PER_DAY.months,
      startYmd: null,
      targetYmd: "2026-12-20",
    });

    // Tylko data startu w przeszłości: od startu do dziś włącznie
    const startPast = computeProjectBarLayout(
      { startDate: "2026-12-05", targetDate: null },
      todayYmd,
      window.startDay,
      "months",
    );
    expect(startPast).toMatchObject({
      kind: "start-only",
      width: 6 * TIMELINE_PIXELS_PER_DAY.months,
    });

    // Tylko data startu w przyszłości: krótki pasek o stałej długości
    const startFuture = computeProjectBarLayout(
      { startDate: "2026-12-20", targetDate: null },
      todayYmd,
      window.startDay,
      "months",
    );
    expect(startFuture).toMatchObject({
      kind: "start-only",
      width: OPEN_ENDED_FUTURE_DAYS * TIMELINE_PIXELS_PER_DAY.months,
    });

    // Brak dat: null + trafia do sekcji „Bez dat”
    expect(
      computeProjectBarLayout({ startDate: null, targetDate: null }, todayYmd, window.startDay, "months"),
    ).toBeNull();
    const grouped = partitionTimelineProjects([
      { startDate: "2026-12-01", targetDate: null },
      { startDate: null, targetDate: null },
      { startDate: null, targetDate: "2026-12-20" },
    ]);
    expect(grouped.dated).toHaveLength(2);
    expect(grouped.undated).toHaveLength(1);
  });

  it("generuje etykiety nagłówka przez przełom roku dla skali miesięcy, tygodni i kwartałów", () => {
    const projects = [{ startDate: "2026-12-01", targetDate: "2027-01-31", milestones: [] }];

    const monthWindow = computeTimelineWindow(projects, todayYmd, "months");
    const monthTicks = computeTimelineTicks(monthWindow, "months");
    expect(monthTicks.primary.map((t) => t.label)).toEqual(["2026", "2027"]);
    expect(monthTicks.secondary.map((t) => t.label)).toEqual(expect.arrayContaining(["Grudzień", "Styczeń", "Luty"]));
    const janTick = monthTicks.secondary.find((t) => t.key === "month-2027-1");
    expect(janTick?.isYearBoundary).toBe(true);

    const weekWindow = computeTimelineWindow(projects, todayYmd, "weeks");
    const weekTicks = computeTimelineTicks(weekWindow, "weeks");
    expect(weekTicks.primary.map((t) => t.label)).toEqual(expect.arrayContaining(["Grudzień 2026", "Styczeń 2027"]));
    expect(weekTicks.secondary.some((t) => t.label.startsWith("T1 ·"))).toBe(true);

    const quarterWindow = computeTimelineWindow(projects, todayYmd, "quarters");
    const quarterTicks = computeTimelineTicks(quarterWindow, "quarters");
    expect(quarterTicks.primary.map((t) => t.label)).toEqual(["2026", "2027"]);
    expect(quarterTicks.secondary.map((t) => t.label)).toEqual(expect.arrayContaining(["Q4", "Q1"]));
  });

  it("uwzględnia daty kamieni milowych przy wyliczaniu widocznego okna osi czasu", () => {
    const window = computeTimelineWindow(
      [
        {
          startDate: "2026-12-01",
          targetDate: "2026-12-31",
          milestones: [{ id: "m-1", name: "Odbiór końcowy", targetDate: "2027-08-15" }],
        },
      ],
      todayYmd,
      "months",
    );
    expect(window.endYmd >= "2027-08-15").toBe(true);
    expect(window.startYmd <= "2026-12-01").toBe(true);
  });
});
