/**
 * Testy jednostkowe czystej logiki dat, statusu, postępu i kursora cykli (`cycle-helpers.ts`).
 * Działają bez bazy danych i bez zegara systemowego.
 */
import { describe, expect, it } from "vitest";
import { ApiFailure } from "@/server/api";
import {
  addCalendarDays,
  computeCycleEndsOn,
  computeCycleProgress,
  computeCycleStatus,
  computeNextCycleRange,
  cycleLengthDays,
  decodeCompletedCycleCursor,
  encodeCompletedCycleCursor,
  firstStartOnOrAfter,
  isoWeekdayOf,
  latestStartOnOrBefore,
  resolveCycleProgress,
} from "@/server/cycle-helpers";

describe("arytmetyka dni tygodnia i zakresów dat cykli", () => {
  it("wyznacza dni tygodnia ISO (1 = poniedziałek .. 7 = niedziela) i przesuwa daty kalendarzowe", () => {
    expect(isoWeekdayOf("2026-12-07")).toBe(1); // poniedziałek
    expect(isoWeekdayOf("2026-12-09")).toBe(3); // środa
    expect(isoWeekdayOf("2026-12-13")).toBe(7); // niedziela
    expect(addCalendarDays("2026-12-07", 13)).toBe("2026-12-20");
    expect(addCalendarDays("2026-12-20", 1)).toBe("2026-12-21");
    expect(addCalendarDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addCalendarDays("2028-02-28", 1)).toBe("2028-02-29"); // rok przestępny
  });

  it("wyznacza ostatni dzień startu nie późniejszy niż data (`latestStartOnOrBefore`)", () => {
    expect(latestStartOnOrBefore("2026-12-07", 1)).toBe("2026-12-07"); // poniedziałek -> ten sam dzień
    expect(latestStartOnOrBefore("2026-12-09", 1)).toBe("2026-12-07"); // środa -> poniedziałek 07.12
    expect(latestStartOnOrBefore("2026-12-06", 1)).toBe("2026-11-30"); // niedziela -> poprzedni poniedziałek
    expect(latestStartOnOrBefore("2026-12-09", 5)).toBe("2026-12-04"); // środa, start piątek -> piątek 04.12
    expect(latestStartOnOrBefore("2026-12-13", 7)).toBe("2026-12-13"); // niedziela -> ta sama niedziela
  });

  it("wyznacza pierwszy dzień startu nie wcześniejszy niż data (`firstStartOnOrAfter`)", () => {
    expect(firstStartOnOrAfter("2026-12-21", 1)).toBe("2026-12-21"); // poniedziałek -> ten sam dzień
    expect(firstStartOnOrAfter("2026-12-22", 1)).toBe("2026-12-28"); // wtorek -> kolejny poniedziałek
    expect(firstStartOnOrAfter("2026-12-21", 3)).toBe("2026-12-23"); // poniedziałek, start środa -> przerwa 2 dni
    expect(firstStartOnOrAfter("2026-12-21", 7)).toBe("2026-12-27"); // poniedziałek, start niedziela -> przerwa 6 dni
  });

  it("wylicza długość cyklu i datę końcową włącznie (przykład zespołu MAG)", () => {
    expect(cycleLengthDays(1)).toBe(7);
    expect(cycleLengthDays(2)).toBe(14);
    expect(computeCycleEndsOn("2026-12-07", 2)).toBe("2026-12-20");
    expect(computeCycleEndsOn("2026-12-21", 2)).toBe("2027-01-03");
    expect(computeCycleEndsOn("2027-01-04", 2)).toBe("2027-01-17");
  });

  it("wyznacza pierwszy, kolejny oraz przeskoczony cykl po pominiętych okresach", () => {
    // Brak otwartych cykli -> bieżący od razu
    expect(
      computeNextCycleRange({
        lastEndsOn: null,
        today: "2026-12-09", // środa
        durationWeeks: 2,
        startWeekday: 1, // poniedziałek
      }),
    ).toEqual({ startsOn: "2026-12-07", endsOn: "2026-12-20" });

    // Kolejny cykl bezpośrednio po końcu poprzedniego
    expect(
      computeNextCycleRange({
        lastEndsOn: "2026-12-20",
        today: "2026-12-09",
        durationWeeks: 2,
        startWeekday: 1,
      }),
    ).toEqual({ startsOn: "2026-12-21", endsOn: "2027-01-03" });

    // Zmiana dnia startu na środę daje dozwoloną 2-dniową przerwę po niedzieli 20.12
    expect(
      computeNextCycleRange({
        lastEndsOn: "2026-12-20",
        today: "2026-12-21",
        durationWeeks: 2,
        startWeekday: 3,
      }),
    ).toEqual({ startsOn: "2026-12-23", endsOn: "2027-01-05" });

    // Pominięte okresy (zadanie w tle nie działało przez 2 miesiące) -> bez pustych cykli w przeszłości
    expect(
      computeNextCycleRange({
        lastEndsOn: "2026-12-20",
        today: "2027-02-10", // środa
        durationWeeks: 2,
        startWeekday: 1,
      }),
    ).toEqual({ startsOn: "2027-02-08", endsOn: "2027-02-21" });
  });
});

describe("status cyklu, postęp i kursor zamkniętych cykli", () => {
  it("wylicza status COMPLETED, UPCOMING oraz CURRENT (w tym cykl po terminie czekający na zamknięcie)", () => {
    expect(computeCycleStatus({ completedAt: "2026-12-21T00:00:00.000Z", startsOn: "2026-12-07" }, "2026-12-10")).toBe(
      "COMPLETED",
    );
    expect(computeCycleStatus({ completedAt: null, startsOn: "2026-12-21" }, "2026-12-20")).toBe("UPCOMING");
    expect(computeCycleStatus({ completedAt: null, startsOn: "2026-12-07" }, "2026-12-07")).toBe("CURRENT");
    expect(computeCycleStatus({ completedAt: null, startsOn: "2026-12-07" }, "2026-12-20")).toBe("CURRENT");
    // Cykl już po endsOn, ale jeszcze niezamknięty przez zadanie w tle -> nadal CURRENT
    expect(computeCycleStatus({ completedAt: null, startsOn: "2026-12-07" }, "2026-12-25")).toBe("CURRENT");
  });

  it("liczy postęp jak w projektach i rozróżnia cykl otwarty od zamkniętej migawki", () => {
    expect(computeCycleProgress({ total: 0, completed: 0, canceled: 0 })).toEqual({
      total: 0,
      completed: 0,
      canceled: 0,
      percent: 0,
    });
    expect(computeCycleProgress({ total: 3, completed: 2, canceled: 0 })).toEqual({
      total: 3,
      completed: 2,
      canceled: 0,
      percent: 67,
    });
    expect(computeCycleProgress({ total: 4, completed: 1, canceled: 2 })).toEqual({
      total: 4,
      completed: 1,
      canceled: 2,
      percent: 50,
    });
    expect(computeCycleProgress({ total: 2, completed: 0, canceled: 2 })).toEqual({
      total: 2,
      completed: 0,
      canceled: 2,
      percent: 0,
    });

    // Otwarty cykl bierze bieżące liczniki
    expect(
      resolveCycleProgress(
        { completedAt: null, issueCountAtClose: null, completedCountAtClose: null, canceledCountAtClose: null },
        { total: 5, completed: 3, canceled: 1 },
      ),
    ).toEqual({ total: 5, completed: 3, canceled: 1, percent: 75 });

    // Zamknięty cykl bierze zapisaną migawkę, ignorując liveCounts
    expect(
      resolveCycleProgress(
        {
          completedAt: new Date("2026-12-21T00:00:00.000Z"),
          issueCountAtClose: 3,
          completedCountAtClose: 2,
          canceledCountAtClose: 0,
        },
        { total: 2, completed: 2, canceled: 0 },
      ),
    ).toEqual({ total: 3, completed: 2, canceled: 0, percent: 67 });
  });

  it("koduje i dekoduje kursor zamkniętych cykli oraz odrzuca nieprawidłowe wartości (422)", () => {
    const payload = {
      c: "2026-12-21T00:05:00.000Z",
      n: 4,
      id: "019a0000-0000-7000-8000-000000000010",
    };
    const encoded = encodeCompletedCycleCursor(payload);
    expect(decodeCompletedCycleCursor(encoded)).toEqual(payload);

    expect(() => decodeCompletedCycleCursor("!!!")).toThrow(ApiFailure);
    const nonCanonical = Buffer.from(JSON.stringify({ id: payload.id, n: payload.n, c: payload.c }), "utf8").toString(
      "base64url",
    );
    expect(() => decodeCompletedCycleCursor(nonCanonical)).toThrow(ApiFailure);
  });
});
