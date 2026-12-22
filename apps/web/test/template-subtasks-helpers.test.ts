/**
 * Testy jednostkowe planowania podzadań szablonów (etap 4a, K-07, ADR-0123) oraz schematów kontraktowych.
 * Bez bazy danych i bez wywołań Core.
 */
import {
  CreateIssueInput,
  CreateIssueTemplateInput,
  IssueTemplateSubtaskInput,
  UpdateIssueTemplateInput,
} from "@kivotasks/contracts";
import { describe, expect, it } from "vitest";
import type { SlaClock } from "@/server/sla-helpers";
import {
  planTemplateSubtasks,
  shiftBusinessDays,
  type TemplateSubtaskSource,
} from "@/server/template-subtasks-helpers";

const ANNA_ID = "019a0000-0000-7000-8000-000000000001";
const JAN_ID = "019a0000-0000-7000-8000-000000000002";
const OUTSIDER_ID = "019a0000-0000-7000-8000-000000000003";
const MANAGER_ID = "019a0000-0000-7000-8000-000000000004";
const TEAM_ID = "019a0000-0000-7000-8000-000000000010";
const TEMPLATE_ID = "019a0000-0000-7000-8000-000000000020";

const holidays = new Set(["2026-12-25", "2027-01-01", "2027-01-06"]);
const acmeClock: SlaClock = {
  timeZone: "Europe/Warsaw",
  isDayOff: (dateYmd) => holidays.has(dateYmd),
};

describe("shiftBusinessDays", () => {
  it("zwraca tę samą datę dla przesunięcia 0 nawet w niedzielę albo święto", () => {
    expect(shiftBusinessDays("2027-01-03", 0, acmeClock)).toBe("2027-01-03");
    expect(shiftBusinessDays("2027-01-01", 0, acmeClock)).toBe("2027-01-01");
  });

  it("przesuwa do przodu z pominięciem weekendów i świąt firmy", () => {
    // Czwartek 24.12.2026 + 1 dzień roboczy (piątek 25.12 święto, 26-27 weekend) = poniedziałek 28.12.2026
    expect(shiftBusinessDays("2026-12-24", 1, acmeClock)).toBe("2026-12-28");
    // Wtorek 05.01.2027 + 2 dni robocze (środa 06.01 święto) = piątek 08.01.2027
    expect(shiftBusinessDays("2027-01-05", 2, acmeClock)).toBe("2027-01-08");
  });

  it("cofa się przez Nowy Rok z pominięciem święta i weekendu", () => {
    // Poniedziałek 04.01.2027: -1 = czwartek 31.12.2026 (01.01 święto, 02-03 weekend), -3 = wtorek 29.12.2026
    expect(shiftBusinessDays("2027-01-04", -1, acmeClock)).toBe("2026-12-31");
    expect(shiftBusinessDays("2027-01-04", -3, acmeClock)).toBe("2026-12-29");
  });
});

describe("planTemplateSubtasks", () => {
  const subtasks: TemplateSubtaskSource[] = [
    {
      title: "Przygotuj laptop",
      description: "Zainstalować system",
      assigneeKind: "ACCOUNT",
      assigneeAccountId: ANNA_ID,
      dueOffsetDays: -3,
    },
    {
      title: "Sprawdź dostęp",
      description: null,
      assigneeKind: "ACCOUNT",
      assigneeAccountId: OUTSIDER_ID,
      dueOffsetDays: 0,
    },
    {
      title: "Przeczytaj regulamin",
      description: null,
      assigneeKind: "PERSON",
      assigneeAccountId: null,
      dueOffsetDays: 2,
    },
    {
      title: "Przedstaw zespołowi",
      description: null,
      assigneeKind: "PERSON_MANAGER",
      assigneeAccountId: null,
      dueOffsetDays: null,
    },
    {
      title: "Zamów identyfikator",
      description: null,
      assigneeKind: "NONE",
      assigneeAccountId: null,
      dueOffsetDays: 0,
    },
  ];

  it("planuje terminy i przypisania, pomija osoby spoza zespołu oraz null dla PERSON i PERSON_MANAGER", () => {
    const planned = planTemplateSubtasks(subtasks, {
      referenceDate: "2027-01-04",
      clock: acmeClock,
      assignableAccountIds: new Set([ANNA_ID.toUpperCase(), JAN_ID]),
      personAccountId: null,
      personManagerAccountId: null,
    });

    expect(planned).toEqual([
      {
        title: "Przygotuj laptop",
        description: "Zainstalować system",
        assigneeAccountId: ANNA_ID,
        dueDate: "2026-12-29",
      },
      {
        title: "Sprawdź dostęp",
        description: null,
        assigneeAccountId: null,
        dueDate: "2027-01-04",
      },
      {
        title: "Przeczytaj regulamin",
        description: null,
        assigneeAccountId: null,
        dueDate: "2027-01-07",
      },
      {
        title: "Przedstaw zespołowi",
        description: null,
        assigneeAccountId: null,
        dueDate: null,
      },
      {
        title: "Zamów identyfikator",
        description: null,
        assigneeAccountId: null,
        dueDate: "2027-01-04",
      },
    ]);
  });

  it("rozwiązuje PERSON i PERSON_MANAGER w listach automatycznych, gdy są w zespole", () => {
    const planned = planTemplateSubtasks(subtasks.slice(2, 4), {
      referenceDate: "2027-01-03",
      clock: acmeClock,
      assignableAccountIds: new Set([JAN_ID]),
      personAccountId: JAN_ID,
      personManagerAccountId: MANAGER_ID,
    });

    expect(planned).toEqual([
      {
        title: "Przeczytaj regulamin",
        description: null,
        assigneeAccountId: JAN_ID,
        dueDate: "2027-01-05",
      },
      {
        title: "Przedstaw zespołowi",
        description: null,
        assigneeAccountId: null,
        dueDate: null,
      },
    ]);
  });

  it("zwraca brak terminów przy referenceDate null i nie wymaga zegara dla przesunięcia 0", () => {
    const withoutRef = planTemplateSubtasks(subtasks, {
      referenceDate: null,
      clock: null,
      assignableAccountIds: new Set([ANNA_ID]),
      personAccountId: null,
      personManagerAccountId: null,
    });
    expect(withoutRef.every((item) => item.dueDate === null)).toBe(true);

    const onlyZero = planTemplateSubtasks(
      [
        {
          title: "Dzień startu",
          description: null,
          assigneeKind: "NONE",
          assigneeAccountId: null,
          dueOffsetDays: 0,
        },
      ],
      {
        referenceDate: "2027-01-03",
        clock: null,
        assignableAccountIds: new Set(),
        personAccountId: null,
        personManagerAccountId: null,
      },
    );
    expect(onlyZero[0]?.dueDate).toBe("2027-01-03");
  });
});

describe("kontrakty podzadań szablonów", () => {
  it("waliduje powiązanie assigneeKind z assigneeAccountId oraz pola szablonu i zadania", () => {
    expect(
      IssueTemplateSubtaskInput.safeParse({
        title: "Laptop",
        assigneeKind: "ACCOUNT",
        assigneeAccountId: null,
      }).success,
    ).toBe(false);

    expect(
      IssueTemplateSubtaskInput.safeParse({
        title: "Regulamin",
        assigneeKind: "PERSON",
        assigneeAccountId: ANNA_ID,
      }).success,
    ).toBe(false);

    expect(
      IssueTemplateSubtaskInput.safeParse({
        title: "Poza zakresem",
        dueOffsetDays: -61,
      }).success,
    ).toBe(false);

    const parsedTemplate = CreateIssueTemplateInput.parse({
      name: "Nowa osoba",
      subtasks: [{ title: "  Przygotuj konto  ", dueOffsetDays: 0 }],
    });
    expect(parsedTemplate.subtasks).toEqual([{ title: "Przygotuj konto", assigneeKind: "NONE", dueOffsetDays: 0 }]);

    expect(UpdateIssueTemplateInput.parse({ subtasks: [] }).subtasks).toEqual([]);
    expect(
      CreateIssueInput.parse({
        teamId: TEAM_ID,
        title: "Wdrożenie Jana",
        subtasksTemplateId: TEMPLATE_ID,
      }).subtasksTemplateId,
    ).toBe(TEMPLATE_ID);
  });
});
