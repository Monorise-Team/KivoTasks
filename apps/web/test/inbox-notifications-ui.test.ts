import type { NotificationPreference } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { formatInboxDueDate, formatInboxItemSummary, getInboxKindPresentation } from "@/app/app/activity-ui";
import { applyPreferenceToggle, replacePreference } from "@/app/app/notifications-ui";

describe("formatowanie i wyróżnienie wpisów skrzynki (K-14)", () => {
  it("formatuje termin przypomnienia po polsku i zostawia niepoprawne daty bez zmian", () => {
    expect(formatInboxDueDate("2026-12-21")).toBe("pon., 21 gru 2026");
    expect(formatInboxDueDate("2027-01-05")).toBe("wt., 5 sty 2027");
    expect(formatInboxDueDate("2026-02-30")).toBe("2026-02-30");
    expect(formatInboxDueDate("nie-data")).toBe("nie-data");
  });

  it("dokleja termin tylko dla DUE_SOON i OVERDUE z podanym dueDate", () => {
    expect(formatInboxItemSummary({ kind: "DUE_SOON", actorName: null, dueDate: "2026-12-21" })).toBe(
      "Zbliża się termin zadania · termin: pon., 21 gru 2026",
    );
    expect(formatInboxItemSummary({ kind: "OVERDUE", actorName: null, dueDate: "2026-12-21" })).toBe(
      "Minął termin zadania, a zadanie jest otwarte · termin: pon., 21 gru 2026",
    );
    expect(formatInboxItemSummary({ kind: "DUE_SOON", actorName: null, dueDate: null })).toBe(
      "Zbliża się termin zadania",
    );
    expect(formatInboxItemSummary({ kind: "ASSIGNED", actorName: "Anna Nowak", dueDate: "2026-12-21" })).toBe(
      "Anna Nowak przypisuje Ci zadanie",
    );
  });

  it("dobiera ikonę i kolor dla wyróżnionych wpisów systemowych", () => {
    expect(getInboxKindPresentation("DUE_SOON")).toEqual({ icon: "calendar-clock", toneClass: "text-warning" });
    expect(getInboxKindPresentation("OVERDUE")).toEqual({ icon: "calendar-x", toneClass: "text-danger" });
    expect(getInboxKindPresentation("SLA_WARNING")).toEqual({ icon: "timer", toneClass: "text-warning" });
    expect(getInboxKindPresentation("SLA_BREACHED")).toEqual({ icon: "timer-off", toneClass: "text-danger" });
    expect(getInboxKindPresentation("TIMER_AUTO_STOPPED")).toEqual({
      icon: "timer-off",
      toneClass: "text-text-secondary",
    });
    expect(getInboxKindPresentation("ASSIGNED")).toEqual({ icon: null, toneClass: "text-text-secondary" });
  });
});

describe("pomocniki listy ustawień powiadomień", () => {
  const samplePreferences: NotificationPreference[] = [
    {
      category: "kivotasks.assignments",
      name: "Przypisania",
      description: "Gdy ktoś przypisze Ci zadanie.",
      enabled: true,
      pushEnabled: true,
      optional: true,
    },
    {
      category: "kivotasks.deadlines",
      name: "Terminy zadań",
      description: "Przypomnienia dzień przed i po terminie.",
      enabled: true,
      pushEnabled: true,
      optional: false,
    },
  ];

  it("zmienia wyłącznie wskazaną kategorię bez mutacji pozostałych i z zachowaniem kolejności", () => {
    const toggled = applyPreferenceToggle(samplePreferences, "kivotasks.assignments", "pushEnabled", false);

    expect(toggled).toHaveLength(2);
    expect(toggled[0]).toMatchObject({ enabled: true, pushEnabled: false });
    expect(toggled[1]).toBe(samplePreferences[1]);
    expect(samplePreferences[0]?.enabled).toBe(true);
  });

  it("podmienia pozycję odpowiedzią serwera z zachowaniem kolejności", () => {
    const updatedFromServer: NotificationPreference = {
      ...samplePreferences[0]!,
      enabled: false,
    };

    const next = replacePreference(samplePreferences, updatedFromServer);
    expect(next.map((item) => item.category)).toEqual(["kivotasks.assignments", "kivotasks.deadlines"]);
    expect(next[0]).toEqual(updatedFromServer);
    expect(next[1]).toBe(samplePreferences[1]);
  });
});
