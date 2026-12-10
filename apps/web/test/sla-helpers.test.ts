/**
 * Testy jednostkowe terminów SLA etapu 4e (`sla-helpers.ts`): dni robocze z dniami wolnymi firmy, start w dzień wolny,
 * zmiana czasu i plan znaczników przy zmianie priorytetu albo zamknięciu. Bez bazy i bez Core.
 */
import { describe, expect, it } from "vitest";
import { computeSlaDueAt, NO_ISSUE_SLA, planIssueSla, type SlaClock } from "@/server/sla-helpers";

// Acme w Warszawie: Poniedziałek Wielkanocny 29.03.2027 jest dniem wolnym; czas letni od niedzieli 28.03.2027
const acmeClock: SlaClock = { timeZone: "Europe/Warsaw", isDayOff: (date) => date === "2027-03-29" };

describe("Terminy SLA (etap 4e)", () => {
  it("liczy dni robocze w strefie firmy z pominięciem weekendu, święta i zmiany czasu", () => {
    // Piątek 26.03 15:00 CET + 1 dzień roboczy = wtorek 30.03 15:00 CEST
    const due = computeSlaDueAt(new Date("2027-03-26T14:00:00.000Z"), { unit: "BUSINESS_DAYS", amount: 1 }, acmeClock);
    expect(due.toISOString()).toBe("2027-03-30T13:00:00.000Z");

    // Start w sobotę liczy się od początku najbliższego dnia roboczego (wtorek 00:00), więc termin to środa 00:00
    const fromWeekend = computeSlaDueAt(
      new Date("2027-03-27T09:00:00.000Z"),
      { unit: "BUSINESS_DAYS", amount: 1 },
      acmeClock,
    );
    expect(fromWeekend.toISOString()).toBe("2027-03-30T22:00:00.000Z");

    // Godziny są zegarowe: cała doba, także w weekend
    const hours = computeSlaDueAt(new Date("2027-03-27T09:00:00.000Z"), { unit: "HOURS", amount: 4 }, acmeClock);
    expect(hours.toISOString()).toBe("2027-03-27T13:00:00.000Z");
  });

  it("zmiana priorytetu liczy termin od tego samego startu, priorytet bez reguły zdejmuje SLA, a zamknięcie po terminie zapisuje przekroczenie", async () => {
    const startedAt = new Date("2027-03-26T14:00:00.000Z");
    const now = new Date("2027-03-26T20:00:00.000Z");
    const clock = async () => acmeClock;
    const current = {
      slaStartedAt: startedAt,
      slaDueAt: new Date("2027-03-26T18:00:00.000Z"),
      slaWarnedAt: new Date("2027-03-26T17:12:00.000Z"),
      slaBreachedAt: new Date("2027-03-26T18:00:00.000Z"),
    };

    const recomputed = await planIssueSla({
      current,
      category: "STARTED",
      closedAt: null,
      startNow: false,
      priorityChanged: true,
      rule: { unit: "BUSINESS_DAYS", amount: 1 },
      now,
      clock,
    });
    expect(recomputed).toEqual({
      slaStartedAt: startedAt,
      slaDueAt: new Date("2027-03-30T13:00:00.000Z"),
      slaWarnedAt: null,
      slaBreachedAt: null,
    });

    const cleared = await planIssueSla({
      current,
      category: "STARTED",
      closedAt: null,
      startNow: false,
      priorityChanged: true,
      rule: null,
      now,
      clock,
    });
    expect(cleared).toEqual(NO_ISSUE_SLA);

    const inTriage = await planIssueSla({
      current: NO_ISSUE_SLA,
      category: "TRIAGE",
      closedAt: null,
      startNow: true,
      priorityChanged: false,
      rule: { unit: "HOURS", amount: 4 },
      now,
      clock,
    });
    expect(inTriage).toBeNull();

    const closedLate = await planIssueSla({
      current: { ...current, slaWarnedAt: null, slaBreachedAt: null },
      category: "COMPLETED",
      closedAt: now,
      startNow: false,
      priorityChanged: false,
      rule: null,
      now,
      clock,
    });
    expect(closedLate?.slaBreachedAt?.toISOString()).toBe("2027-03-26T18:00:00.000Z");
  });
});
