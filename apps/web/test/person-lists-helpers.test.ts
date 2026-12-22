/**
 * Testy jednostkowe czystej logiki list przyjęć i odejść (etap 5a-2, K-07, ADR-0123),
 * konfiguracji `KIVOTASKS_PERSON_LISTS_INTERVAL_MS` oraz wyświetlania wpisów historii w `activity-ui.ts`.
 * Bez bazy danych i bez wywołań Core.
 */
import type { IssueEvent } from "@kivotasks/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatIssueEventText } from "@/app/app/activity-ui";
import { config } from "@/server/config";
import {
  anonymizeHistoryTitle,
  anonymizePlannedTitle,
  buildPersonListTitle,
  computeParentDueDate,
  computePersonListBackoffMs,
  extractPersonNameFromListTitle,
  formatPolishListDate,
  isPersonListJoinKind,
  movePersonListTitleDate,
  PERSON_LIST_ANONYMIZED_NAME,
  PERSON_LISTS_BASE_BACKOFF_MS,
  PERSON_LISTS_MAX_BACKOFF_MS,
  planPersonListDateMove,
  selectPersonManagerAccountId,
} from "@/server/person-lists-helpers";
import type { SlaClock } from "@/server/sla-helpers";

const UNIT_IT = "019a0000-0000-7000-8000-000000000101";
const UNIT_MAG = "019a0000-0000-7000-8000-000000000102";
const EMP_JAN = "019a0000-0000-7000-8000-000000000201";
const EMP_LEADER_HIGH = "019a0000-0000-7000-8000-000000000202";
const EMP_LEADER_LOW = "019a0000-0000-7000-8000-000000000203";
const EMP_OUTSIDER_LEADER = "019a0000-0000-7000-8000-000000000204";
const ACC_JAN = "019a0000-0000-7000-8000-000000000301";
const ACC_LEADER_HIGH = "019a0000-0000-7000-8000-000000000309";
const ACC_LEADER_LOW = "019a0000-0000-7000-8000-000000000302";
const ACC_OUTSIDER_LEADER = "019a0000-0000-7000-8000-000000000300";

const holidays = new Set(["2027-01-01", "2027-01-06"]);
const acmeClock: SlaClock = {
  timeZone: "Europe/Warsaw",
  isDayOff: (dateYmd) => holidays.has(dateYmd),
};

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  vi.unstubAllEnvs();
});

describe("formatPolishListDate i buildPersonListTitle", () => {
  it("formatuje datę bez zera przed dniem i zostawia błędne wartości bez zmian", () => {
    expect(formatPolishListDate("2027-01-05")).toBe("5.01.2027");
    expect(formatPolishListDate("2027-03-31")).toBe("31.03.2027");
    expect(formatPolishListDate("2027-12-09")).toBe("9.12.2027");
    expect(formatPolishListDate("nie-data")).toBe("nie-data");
  });

  it("rozpoznaje rodzaje przyjęcia i buduje tytuły dla przyjęcia oraz odejścia", () => {
    expect(isPersonListJoinKind("COMPANY_JOIN")).toBe(true);
    expect(isPersonListJoinKind("TEAM_JOIN")).toBe(true);
    expect(isPersonListJoinKind("COMPANY_LEAVE")).toBe(false);

    expect(
      buildPersonListTitle({
        baseTitle: "Wdrożenie",
        firstName: "Jan",
        lastName: "Kowalski",
        kind: "COMPANY_JOIN",
        referenceDate: "2027-01-05",
      }),
    ).toBe("Wdrożenie: Jan Kowalski (start 5.01.2027)");

    expect(
      buildPersonListTitle({
        baseTitle: "Wdrożenie do magazynu",
        firstName: "Anna",
        lastName: "Nowak",
        kind: "TEAM_JOIN",
        referenceDate: "2027-02-10",
      }),
    ).toBe("Wdrożenie do magazynu: Anna Nowak (start 10.02.2027)");

    expect(
      buildPersonListTitle({
        baseTitle: "Odejście",
        firstName: "Jan",
        lastName: "Kowalski",
        kind: "COMPANY_LEAVE",
        referenceDate: "2027-03-31",
      }),
    ).toBe("Odejście: Jan Kowalski (ostatni dzień 31.03.2027)");
  });

  it("przycina bardzo długi tytuł do 255 znaków", () => {
    const title = buildPersonListTitle({
      baseTitle: "A".repeat(250),
      firstName: "Jan",
      lastName: "Kowalski",
      kind: "COMPANY_JOIN",
      referenceDate: "2027-01-05",
    });
    expect(title.length).toBeLessThanOrEqual(255);
    expect(title.startsWith(`${"A".repeat(250)}:`)).toBe(true);
  });
});

describe("movePersonListTitleDate i planPersonListDateMove", () => {
  it("podmienia datę w tytule i zostawia inny tytuł bez zmian", () => {
    expect(movePersonListTitleDate("Wdrożenie: Jan Kowalski (start 5.01.2027)", "2027-01-12")).toBe(
      "Wdrożenie: Jan Kowalski (start 12.01.2027)",
    );
    expect(movePersonListTitleDate("Odejście: Jan Kowalski (ostatni dzień 31.03.2027)", "2027-04-15")).toBe(
      "Odejście: Jan Kowalski (ostatni dzień 15.04.2027)",
    );
    expect(movePersonListTitleDate("Własny tytuł bez daty", "2027-04-15")).toBe("Własny tytuł bez daty");
  });

  it("wylicza termin rodzica jako najpóźniejszy termin podzadania albo datę odniesienia", () => {
    expect(computeParentDueDate(["2027-01-04", null, "2027-01-08", "2027-01-05"], "2027-01-05")).toBe("2027-01-08");
    expect(computeParentDueDate([null, null], "2027-01-05")).toBe("2027-01-05");
    expect(computeParentDueDate([], "2027-01-05")).toBe("2027-01-05");
  });

  it("zachowuje ręcznie zmieniony tytuł i ręcznie zmieniony termin, a przesuwa pozostałe otwarte zadania", () => {
    const plan = planPersonListDateMove({
      nextReferenceDate: "2027-01-12",
      clock: acmeClock,
      plannedTitle: "Wdrożenie: Jan Kowalski (start 5.01.2027)",
      parentTitle: "Wdrożenie: Jan Kowalski (start 5.01.2027)",
      parentOpen: true,
      items: [
        {
          issueId: "parent",
          isParent: true,
          isOpen: true,
          isDeleted: false,
          assigneeKind: "NONE",
          dueOffsetDays: null,
          plannedDueDate: "2027-01-08",
          currentDueDate: "2027-01-08",
        },
        {
          issueId: "sub-auto",
          isParent: false,
          isOpen: true,
          isDeleted: false,
          assigneeKind: "ACCOUNT",
          dueOffsetDays: -1,
          plannedDueDate: "2027-01-04",
          currentDueDate: "2027-01-04",
        },
        {
          issueId: "sub-manual",
          isParent: false,
          isOpen: true,
          isDeleted: false,
          assigneeKind: "ACCOUNT",
          dueOffsetDays: 2,
          plannedDueDate: "2027-01-08",
          currentDueDate: "2027-01-20",
        },
        {
          issueId: "sub-closed",
          isParent: false,
          isOpen: false,
          isDeleted: false,
          assigneeKind: "ACCOUNT",
          dueOffsetDays: 1,
          plannedDueDate: "2027-01-07",
          currentDueDate: "2027-01-07",
        },
      ],
    });

    expect(plan.titleUpdate).toEqual({
      previousTitle: "Wdrożenie: Jan Kowalski (start 5.01.2027)",
      nextTitle: "Wdrożenie: Jan Kowalski (start 12.01.2027)",
    });
    expect(plan.nextPlannedTitle).toBe("Wdrożenie: Jan Kowalski (start 12.01.2027)");
    expect(plan.dueDateUpdates).toEqual([
      { issueId: "parent", previousDueDate: "2027-01-08", nextDueDate: "2027-01-14" },
      { issueId: "sub-auto", previousDueDate: "2027-01-04", nextDueDate: "2027-01-11" },
    ]);

    const manualTitlePlan = planPersonListDateMove({
      nextReferenceDate: "2027-01-19",
      clock: acmeClock,
      plannedTitle: "Wdrożenie: Jan Kowalski (start 5.01.2027)",
      parentTitle: "Tytuł zmieniony przez Annę",
      parentOpen: true,
      items: [],
    });
    expect(manualTitlePlan.titleUpdate).toBeNull();
    expect(manualTitlePlan.nextPlannedTitle).toBe("Wdrożenie: Jan Kowalski (start 5.01.2027)");
  });
});

describe("selectPersonManagerAccountId", () => {
  it("wybiera kierownika tego działu dla TEAM_JOIN i najniższe accountId przy kilku kandydatach", () => {
    const chosen = selectPersonManagerAccountId({
      kind: "TEAM_JOIN",
      teamId: UNIT_MAG,
      personEmployeeId: EMP_JAN,
      personAccountId: ACC_JAN,
      assignableAccountIds: new Set([ACC_JAN, ACC_LEADER_HIGH, ACC_LEADER_LOW]),
      unitMemberships: [
        { unitId: UNIT_MAG, employeeId: EMP_JAN, accountId: ACC_JAN, role: "LEADER" },
        { unitId: UNIT_MAG, employeeId: EMP_LEADER_HIGH, accountId: ACC_LEADER_HIGH, role: "LEADER" },
        { unitId: UNIT_MAG, employeeId: EMP_LEADER_LOW, accountId: ACC_LEADER_LOW, role: "LEADER" },
        { unitId: UNIT_MAG, employeeId: EMP_OUTSIDER_LEADER, accountId: ACC_OUTSIDER_LEADER, role: "LEADER" },
        { unitId: UNIT_IT, employeeId: EMP_OUTSIDER_LEADER, accountId: ACC_OUTSIDER_LEADER, role: "LEADER" },
      ],
    });
    expect(chosen).toBe(ACC_LEADER_LOW);
  });

  it("dla COMPANY_JOIN wybiera kierownika dowolnej jednostki osoby, który jest członkiem zespołu i nie jest samą osobą", () => {
    const chosen = selectPersonManagerAccountId({
      kind: "COMPANY_JOIN",
      teamId: UNIT_IT,
      personEmployeeId: EMP_JAN,
      personAccountId: ACC_JAN,
      assignableAccountIds: new Set([ACC_LEADER_HIGH]),
      unitMemberships: [
        { unitId: UNIT_MAG, employeeId: EMP_JAN, accountId: ACC_JAN, role: "MEMBER" },
        { unitId: UNIT_MAG, employeeId: EMP_LEADER_HIGH, accountId: ACC_LEADER_HIGH, role: "LEADER" },
        { unitId: UNIT_MAG, employeeId: EMP_OUTSIDER_LEADER, accountId: ACC_OUTSIDER_LEADER, role: "LEADER" },
      ],
    });
    expect(chosen).toBe(ACC_LEADER_HIGH);

    const none = selectPersonManagerAccountId({
      kind: "COMPANY_LEAVE",
      teamId: UNIT_IT,
      personEmployeeId: EMP_JAN,
      personAccountId: ACC_JAN,
      assignableAccountIds: new Set([ACC_JAN]),
      unitMemberships: [{ unitId: UNIT_MAG, employeeId: EMP_JAN, accountId: ACC_JAN, role: "LEADER" }],
    });
    expect(none).toBeNull();
  });
});

describe("anonimizacja tytułów list", () => {
  it("wyciąga imię i nazwisko oraz zastępuje je na osoba zanonimizowana (idempotentnie)", () => {
    const title = "IT: Wdrożenie: Jan Kowalski (start 5.01.2027)";
    expect(extractPersonNameFromListTitle(title)).toBe("Jan Kowalski");
    const anonymized = anonymizePlannedTitle(title);
    expect(anonymized).toBe(`IT: Wdrożenie: ${PERSON_LIST_ANONYMIZED_NAME} (start 5.01.2027)`);
    expect(extractPersonNameFromListTitle(anonymized)).toBeNull();
    expect(anonymizePlannedTitle(anonymized)).toBe(anonymized);
  });

  it("radzi sobie z tytułem przyciętym do 255 znaków oraz starszymi wpisami historii", () => {
    const truncated = `${"X".repeat(240)}: Jan Kowals`;
    expect(anonymizePlannedTitle(truncated)).toBe(`${"X".repeat(240)}: osoba zanonim`);
    expect(anonymizePlannedTitle(truncated).length).toBeLessThanOrEqual(255);

    expect(anonymizeHistoryTitle("Wdrożenie: Jan Kowalski (start 1.01.2027)", "Jan Kowalski")).toBe(
      `Wdrożenie: ${PERSON_LIST_ANONYMIZED_NAME} (start 1.01.2027)`,
    );
    expect(anonymizeHistoryTitle("Sprzęt dla Jan Kowalski", "Jan Kowalski")).toBe(
      `Sprzęt dla ${PERSON_LIST_ANONYMIZED_NAME}`,
    );
    expect(anonymizeHistoryTitle("Własny tytuł bez nazwiska", "Jan Kowalski")).toBe("Własny tytuł bez nazwiska");
  });
});

describe("backoff i konfiguracja KIVOTASKS_PERSON_LISTS_INTERVAL_MS", () => {
  it("liczy wykładnicze opóźnienie z limitem 1 godziny", () => {
    expect(computePersonListBackoffMs(0)).toBe(PERSON_LISTS_BASE_BACKOFF_MS);
    expect(computePersonListBackoffMs(1)).toBe(60_000);
    expect(computePersonListBackoffMs(2)).toBe(120_000);
    expect(computePersonListBackoffMs(10)).toBe(PERSON_LISTS_MAX_BACKOFF_MS);
    expect(computePersonListBackoffMs(25)).toBe(PERSON_LISTS_MAX_BACKOFF_MS);
  });

  it("ustawia domyślny interwał 30 s i pozwala wyłączyć zadanie przez 0", () => {
    delete process.env.KIVOTASKS_PERSON_LISTS_INTERVAL_MS;
    expect(config.personListsIntervalMs).toBe(30_000);

    process.env.KIVOTASKS_PERSON_LISTS_INTERVAL_MS = "0";
    expect(config.personListsIntervalMs).toBe(0);

    process.env.KIVOTASKS_PERSON_LISTS_INTERVAL_MS = "15000";
    expect(config.personListsIntervalMs).toBe(15_000);

    process.env.KIVOTASKS_PERSON_LISTS_INTERVAL_MS = "bledna";
    expect(config.personListsIntervalMs).toBe(0);
  });
});

describe("activity-ui dla zdarzeń automatycznych list", () => {
  const makeEvent = (
    type: IssueEvent["type"],
    before: IssueEvent["before"],
    after: IssueEvent["after"],
  ): IssueEvent => ({
    id: "019a0000-0000-7000-8000-000000000999",
    organizationId: "019a0000-0000-7000-8000-000000000001",
    teamId: UNIT_IT,
    issueId: "019a0000-0000-7000-8000-000000000888",
    actorAccountId: null,
    actorName: null,
    type,
    before,
    after,
    createdAt: "2027-01-05T08:00:00.000Z",
  });

  it("pokazuje czytelne polskie zdania bez surowych kluczy dla personList i reason", () => {
    const names = new Map<string, string>();
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Wdrożenie", personList: { kind: "COMPANY_JOIN", source: "HIRAHR" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: przyjęcie w HiraHR");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Wdrożenie", personList: { kind: "COMPANY_JOIN", source: "CORE" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: nowa osoba w firmie");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Wdrożenie", personList: { kind: "TEAM_JOIN", source: "CORE" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: nowa osoba w dziale");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Wdrożenie", personList: { kind: "TEAM_JOIN", source: "HIRAHR" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: nowa osoba w dziale");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Odejście", personList: { kind: "COMPANY_LEAVE", source: "HIRAHR" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: odejście w HiraHR");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Odejście", personList: { kind: "COMPANY_LEAVE", source: "CORE" } }),
        names,
      ),
    ).toBe("Utworzone automatycznie: odejście z firmy");
    expect(
      formatIssueEventText(
        makeEvent("CREATED", null, { title: "Inne", personList: { kind: "UNKNOWN", source: "OTHER" } }),
        names,
      ),
    ).toBe("KivoTasks tworzy zadanie");
    expect(
      formatIssueEventText(
        makeEvent(
          "TITLE_CHANGED",
          { title: "Wdrożenie: Jan Kowalski (start 5.01.2027)" },
          { title: "Wdrożenie: Jan Kowalski (start 12.01.2027)", reason: "PERSON_LIST_DATE" },
        ),
        names,
      ),
    ).toBe("KivoTasks zmienia tytuł na „Wdrożenie: Jan Kowalski (start 12.01.2027)”, bo zmieniła się data w HiraHR");
    expect(
      formatIssueEventText(
        makeEvent("DUE_DATE_CHANGED", { dueDate: "2027-01-05" }, { dueDate: "2027-01-12", reason: "PERSON_LIST_DATE" }),
        names,
      ),
    ).toMatch(/^KivoTasks ustawia termin na .+, bo zmieniła się data w HiraHR$/);
    expect(
      formatIssueEventText(
        makeEvent(
          "STATE_CHANGED",
          { stateId: "a", stateName: "Do zrobienia" },
          { stateId: "b", stateName: "Anulowane", reason: "PERSON_LIST_CANCELLED" },
        ),
        names,
      ),
    ).toBe("KivoTasks anuluje zadanie, bo przyjęcie albo odejście zostało wycofane w HiraHR");
  });
});
