/**
 * Testy jednostkowe czasu pracy w interfejsie (K-09, `time-ui.ts`): wpisywanie czasu, zapis minut i licznik.
 */
import { describe, expect, it } from "vitest";
import { formatElapsed, formatMinutes, formatWorkDate, minutesToInput, parseDurationInput } from "@/app/app/time-ui";

describe("czas pracy w interfejsie (K-09)", () => {
  it("rozpoznaje zapis zegarowy, godziny i minuty, ułamki godzin i same minuty", () => {
    const cases: [string, number][] = [
      ["1:30", 90],
      ["0:05", 5],
      ["90", 90],
      ["1h 30m", 90],
      ["1 h 30 min", 90],
      ["2h", 120],
      ["2 godz.", 120],
      ["45 min", 45],
      ["45m", 45],
      ["1,5 h", 90],
      ["0.25h", 15],
      ["  1H30M ", 90],
      ["24:00", 1440],
    ];
    for (const [input, minutes] of cases) {
      expect(parseDurationInput(input), input).toEqual({ ok: true, minutes });
    }
  });

  it("odrzuca pusty, nieczytelny, zerowy i dłuższy niż doba czas", () => {
    expect(parseDurationInput("  ")).toMatchObject({ ok: false, error: expect.stringContaining("Podaj czas") });
    expect(parseDurationInput("półtorej")).toMatchObject({
      ok: false,
      error: expect.stringContaining("Nie rozpoznano"),
    });
    expect(parseDurationInput("1:75")).toMatchObject({ ok: false });
    expect(parseDurationInput("0")).toMatchObject({ ok: false, error: "Podaj co najmniej 1 minutę" });
    expect(parseDurationInput("24:01")).toMatchObject({ ok: false, error: "Jeden wpis może mieć najwyżej 24 godziny" });
    expect(parseDurationInput("1500")).toMatchObject({ ok: false });
  });

  it("zapisuje minuty po polsku i do pola edycji", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(120)).toBe("2 h");
    expect(formatMinutes(90)).toBe("1 h 30 min");
    expect(formatMinutes(3000)).toBe("50 h");
    expect(minutesToInput(90)).toBe("1:30");
    expect(minutesToInput(5)).toBe("0:05");
  });

  it("pokazuje licznik jak zegar i nie schodzi poniżej zera", () => {
    const start = "2026-12-17T08:00:00.000Z";
    expect(formatElapsed(start, Date.parse("2026-12-17T08:05:09.900Z"))).toBe("0:05:09");
    expect(formatElapsed(start, Date.parse("2026-12-17T09:02:03.000Z"))).toBe("1:02:03");
    expect(formatElapsed(start, Date.parse("2026-12-17T07:59:00.000Z"))).toBe("0:00:00");
  });

  it("opisuje dzień wpisu względem dzisiaj", () => {
    expect(formatWorkDate("2026-12-17", "2026-12-17")).toBe("dzisiaj");
    expect(formatWorkDate("2026-12-16", "2026-12-17")).toBe("wczoraj");
    expect(formatWorkDate("2026-12-01", "2026-12-17")).toBe("1 grudnia");
    expect(formatWorkDate("2025-12-31", "2026-01-02")).toBe("31 grudnia 2025");
  });
});
