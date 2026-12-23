/**
 * Testy jednostkowe (bez PostgreSQL) pomocników powiadomień i e-maili o wpisach w skrzynce (K-14):
 * `notifications.ts`, `inbox-email-messages.ts`, opóźnienia i błędy `inbox-email-job.ts` oraz przypomnienia
 * o terminach z `due-reminders-helpers.ts`.
 */
import { CoreApiError } from "@monorise-team/sdk";
import { describe, expect, it } from "vitest";
import { CoreMachineTokenError } from "@/server/core-machine";
import {
  addBusinessDays,
  computeDueReminders,
  nextBusinessDay,
  previousBusinessDay,
  type DueReminderCandidate,
} from "@/server/due-reminders-helpers";
import { computeInboxEmailBackoffMs, describeInboxEmailError } from "@/server/inbox-email-job";
import {
  buildInboxEmailIdempotencyKey,
  buildInboxEmailMessage,
  buildInboxPushBody,
  formatPolishDueDate,
  INBOX_EMAIL_CATEGORY_BY_KIND,
  isEmailInboxKind,
  type InboxEmailMessageInput,
} from "@/server/inbox-email-messages";
import { buildIssueActionUrl, shouldNotifyIssueAssignment } from "@/server/notifications";
import { weekendOnlySlaClock } from "@/server/sla-clock";
import type { SlaClock } from "@/server/sla-helpers";

const ANNA_ID = "019a0000-0000-7000-8000-000000000201";
const JAN_ID = "019a0000-0000-7000-8000-000000000202";
const ISSUE_ID = "019a0000-0000-7000-8000-000000000101";

describe("pomocniki powiadomień (notifications)", () => {
  it("buduje actionUrl na originie aplikacji KivoTasks i odrzuca niepoprawne adresy", () => {
    expect(buildIssueActionUrl("http://kivotasks.localhost:3500", "MAG-3")).toBe(
      "http://kivotasks.localhost:3500/issue/MAG-3",
    );
    expect(buildIssueActionUrl("https://kivotasks.monorise.studio/teams/MAG/", "FIN-42")).toBe(
      "https://kivotasks.monorise.studio/issue/FIN-42",
    );
    expect(buildIssueActionUrl("not-a-url", "MAG-3")).toBeNull();
    expect(buildIssueActionUrl("javascript:alert(1)", "MAG-3")).toBeNull();
    expect(buildIssueActionUrl("http://kivotasks.localhost:3500", "   ")).toBeNull();
  });

  it("powiadamia wyłącznie przy zmianie osoby przypisanej na inną niż sprawca", () => {
    const decide = (previous: string | null, next: string | null, actor: string) =>
      shouldNotifyIssueAssignment({
        previousAssigneeAccountId: previous,
        nextAssigneeAccountId: next,
        actorAccountId: actor,
      });
    expect(decide(null, JAN_ID, ANNA_ID)).toBe(true);
    expect(decide(ANNA_ID, JAN_ID, ANNA_ID)).toBe(true);
    expect(decide(null, ANNA_ID, ANNA_ID)).toBe(false);
    expect(decide(JAN_ID, ANNA_ID, ANNA_ID)).toBe(false);
    expect(decide(JAN_ID, JAN_ID, ANNA_ID)).toBe(false);
    expect(decide(JAN_ID, null, ANNA_ID)).toBe(false);
  });
});

describe("treści e-maili o wpisach w skrzynce (inbox-email-messages)", () => {
  const base: Omit<InboxEmailMessageInput, "kind"> = {
    identifier: "MAG-12",
    issueTitle: "Sprawdzić skaner",
    teamName: "Magazyn",
    actorName: "Jan Kowalski",
    commentExcerpt: null,
    dueDate: null,
  };

  it("przypisuje rodzajom wpisów osobne kategorie Core, a wpisy triage i licznika zostają tylko w skrzynce", () => {
    expect(INBOX_EMAIL_CATEGORY_BY_KIND).toEqual({
      ASSIGNED: "kivotasks.assignments",
      MENTIONED: "kivotasks.mentions",
      COMMENTED: "kivotasks.comments",
      SLA_WARNING: "kivotasks.sla",
      SLA_BREACHED: "kivotasks.sla",
      DUE_SOON: "kivotasks.deadlines",
      OVERDUE: "kivotasks.deadlines",
    });
    expect(isEmailInboxKind("MENTIONED")).toBe(true);
    expect(isEmailInboxKind("TRIAGE_ACCEPTED")).toBe(false);
    expect(isEmailInboxKind("TIMER_AUTO_STOPPED")).toBe(false);
    expect(isEmailInboxKind("toString")).toBe(false);
  });

  it("buduje neutralne płciowo treści po polsku dla każdego rodzaju", () => {
    expect(buildInboxEmailMessage({ ...base, kind: "ASSIGNED" })).toEqual({
      title: "Nowe zadanie dla Ciebie: MAG-12",
      body: "Zadanie „Sprawdzić skaner” w zespole Magazyn. Przypisanie: Jan Kowalski.",
    });
    expect(
      buildInboxEmailMessage({ ...base, kind: "MENTIONED", commentExcerpt: "@Anna Nowak sprawdzisz baterię?" }),
    ).toEqual({
      title: "Jan Kowalski wspomina o Tobie w MAG-12",
      body: "Komentarz w zadaniu „Sprawdzić skaner” w zespole Magazyn:\n\n„@Anna Nowak sprawdzisz baterię?”",
    });
    expect(buildInboxEmailMessage({ ...base, kind: "COMMENTED", commentExcerpt: "Gotowe" })).toEqual({
      title: "Nowy komentarz w MAG-12",
      body: "Jan Kowalski dodaje komentarz w obserwowanym zadaniu „Sprawdzić skaner” w zespole Magazyn:\n\n„Gotowe”",
    });
    expect(buildInboxEmailMessage({ ...base, kind: "SLA_WARNING", actorName: null })).toEqual({
      title: "SLA: kończy się czas na MAG-12",
      body: "Zadanie „Sprawdzić skaner” w zespole Magazyn zbliża się do terminu reakcji SLA.",
    });
    expect(buildInboxEmailMessage({ ...base, kind: "SLA_BREACHED", actorName: null }).title).toBe(
      "SLA przekroczone: MAG-12",
    );
    expect(buildInboxEmailMessage({ ...base, kind: "DUE_SOON", actorName: null, dueDate: "2026-12-21" })).toEqual({
      title: "Zbliża się termin MAG-12",
      body: "Termin zadania „Sprawdzić skaner” w zespole Magazyn: poniedziałek, 21 grudnia 2026.",
    });
    expect(buildInboxEmailMessage({ ...base, kind: "OVERDUE", actorName: null, dueDate: "2026-12-21" })).toEqual({
      title: "Minął termin MAG-12",
      body: "Termin zadania „Sprawdzić skaner” w zespole Magazyn minął (poniedziałek, 21 grudnia 2026), a zadanie jest nadal otwarte.",
    });
  });

  it("na telefon wysyła tylko rodzaj sprawy i numer zadania", () => {
    const kinds = Object.keys(INBOX_EMAIL_CATEGORY_BY_KIND) as (keyof typeof INBOX_EMAIL_CATEGORY_BY_KIND)[];
    expect(Object.fromEntries(kinds.map((kind) => [kind, buildInboxPushBody(kind, " MAG-12 ")]))).toEqual({
      ASSIGNED: "Nowe zadanie dla Ciebie: MAG-12",
      MENTIONED: "Wzmianka o Tobie w MAG-12",
      COMMENTED: "Nowy komentarz w MAG-12",
      SLA_WARNING: "SLA: kończy się czas na MAG-12",
      SLA_BREACHED: "SLA przekroczone: MAG-12",
      DUE_SOON: "Zbliża się termin MAG-12",
      OVERDUE: "Minął termin MAG-12",
    });
  });

  it("pomija osobę wykonującą, zespół i fragment komentarza, gdy ich nie ma", () => {
    const anonymous = { ...base, actorName: null, teamName: null };
    expect(buildInboxEmailMessage({ ...anonymous, kind: "ASSIGNED" }).body).toBe("Zadanie „Sprawdzić skaner”.");
    expect(buildInboxEmailMessage({ ...anonymous, kind: "MENTIONED", commentExcerpt: "  " })).toEqual({
      title: "Wzmianka o Tobie w MAG-12",
      body: "Komentarz w zadaniu „Sprawdzić skaner”.",
    });
    expect(buildInboxEmailMessage({ ...anonymous, kind: "COMMENTED" }).body).toBe(
      "Nowy komentarz w obserwowanym zadaniu „Sprawdzić skaner”.",
    );
  });

  it("formatuje termin po polsku i zostawia niepoprawną datę bez zmian", () => {
    expect(formatPolishDueDate("2026-12-24")).toBe("czwartek, 24 grudnia 2026");
    expect(formatPolishDueDate("24.12.2026")).toBe("24.12.2026");
  });

  it("daje jeden drukowalny klucz Idempotency-Key na wpis w skrzynce", () => {
    const key = buildInboxEmailIdempotencyKey(ISSUE_ID);
    expect(key).toBe(`kivotasks:inbox-email:${ISSUE_ID}`);
    expect(key.length).toBeLessThanOrEqual(255);
    expect(/^[\x21-\x7E]+$/.test(key)).toBe(true);
  });
});

describe("ponawianie wysyłki e-maili (inbox-email-job)", () => {
  it("wydłuża opóźnienie wykładniczo do najwyżej godziny", () => {
    expect(computeInboxEmailBackoffMs(0)).toBe(30_000);
    expect(computeInboxEmailBackoffMs(1)).toBe(60_000);
    expect(computeInboxEmailBackoffMs(6)).toBe(32 * 60_000);
    expect(computeInboxEmailBackoffMs(7)).toBe(60 * 60_000);
    expect(computeInboxEmailBackoffMs(50)).toBe(60 * 60_000);
  });

  it("rozróżnia błędy chwilowe i trwałe bez danych osobowych w kodzie błędu", () => {
    const coreError = (status: number) =>
      new CoreApiError({ status, code: "INTERNAL_ERROR", message: "x", requestId: "r" });
    expect(describeInboxEmailError(coreError(503))).toEqual({ code: "core_503", retryable: true });
    expect(describeInboxEmailError(coreError(429))).toEqual({ code: "core_429", retryable: true });
    expect(describeInboxEmailError(coreError(403))).toEqual({ code: "core_403", retryable: false });
    expect(describeInboxEmailError(coreError(422))).toEqual({ code: "core_422", retryable: false });
    expect(describeInboxEmailError(new DOMException("t", "TimeoutError"))).toEqual({
      code: "timeout",
      retryable: true,
    });
    expect(describeInboxEmailError(new CoreMachineTokenError("brak tokenu"))).toEqual({
      code: "machine_token",
      retryable: true,
    });
    expect(describeInboxEmailError(new TypeError("fetch failed"))).toEqual({ code: "network", retryable: true });
  });
});

describe("przypomnienia o terminach (due-reminders-helpers)", () => {
  const warsaw = weekendOnlySlaClock("Europe/Warsaw");
  // Wigilia w czwartek 24.12 jako dzień wolny firmy
  const withChristmasEve: SlaClock = {
    timeZone: "Europe/Warsaw",
    isDayOff: (ymd) => ymd === "2026-12-24" || warsaw.isDayOff(ymd),
  };
  const candidate = (dueDate: string): DueReminderCandidate => ({
    issueId: ISSUE_ID,
    assigneeAccountId: JAN_ID,
    dueDate,
  });
  // 8:59 i 9:00 czasu warszawskiego (UTC+1 w grudniu)
  const at = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00+01:00`);

  it("liczy dni robocze z weekendami i dniami wolnymi firmy", () => {
    expect(previousBusinessDay("2026-12-21", warsaw)).toBe("2026-12-18");
    expect(nextBusinessDay("2026-12-18", warsaw)).toBe("2026-12-21");
    expect(previousBusinessDay("2026-12-25", withChristmasEve)).toBe("2026-12-23");
    expect(nextBusinessDay("2026-12-23", withChristmasEve)).toBe("2026-12-25");
    expect(addBusinessDays("2026-12-18", 3, warsaw)).toBe("2026-12-23");
  });

  it("przypomina o zbliżającym się terminie od 9:00 ostatniego dnia roboczego przed terminem", () => {
    const due = [candidate("2026-12-21")];
    expect(computeDueReminders(due, { now: at("2026-12-18", "08:59"), clock: warsaw })).toEqual([]);
    expect(computeDueReminders(due, { now: at("2026-12-18", "09:00"), clock: warsaw })).toEqual([
      { issueId: ISSUE_ID, recipientAccountId: JAN_ID, kind: "DUE_SOON", dueDate: "2026-12-21" },
    ]);
    // Sobota i niedziela przed terminem: wciąż należne (baza odrzuca duplikat)
    expect(computeDueReminders(due, { now: at("2026-12-20", "12:00"), clock: warsaw })).toHaveLength(1);
    // W dniu terminu już nie
    expect(computeDueReminders(due, { now: at("2026-12-21", "10:00"), clock: warsaw })).toEqual([]);
  });

  it("przypomina o minionym terminie od 9:00 pierwszego dnia roboczego po terminie, najwyżej 3 dni robocze", () => {
    const due = [candidate("2026-12-23")];
    // Czwartek 24.12 wolny: przypomnienie w piątek 25.12 (bez świąt w kalendarzu testowym)
    expect(computeDueReminders(due, { now: at("2026-12-24", "12:00"), clock: withChristmasEve })).toEqual([]);
    expect(computeDueReminders(due, { now: at("2026-12-25", "08:00"), clock: withChristmasEve })).toEqual([]);
    expect(computeDueReminders(due, { now: at("2026-12-25", "09:00"), clock: withChristmasEve })).toEqual([
      { issueId: ISSUE_ID, recipientAccountId: JAN_ID, kind: "OVERDUE", dueDate: "2026-12-23" },
    ]);
    // 25.12 + 3 dni robocze = środa 30.12; w czwartek 31.12 już bez przypomnienia
    expect(computeDueReminders(due, { now: at("2026-12-30", "18:00"), clock: withChristmasEve })).toHaveLength(1);
    expect(computeDueReminders(due, { now: at("2026-12-31", "09:00"), clock: withChristmasEve })).toEqual([]);
  });

  it("nie przypomina o terminach odległych", () => {
    expect(computeDueReminders([candidate("2027-01-15")], { now: at("2026-12-18", "09:00"), clock: warsaw })).toEqual(
      [],
    );
  });
});
