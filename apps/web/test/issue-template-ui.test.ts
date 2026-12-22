import type { IssueTemplate, IssueTemplateSubtask } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import {
  applyIssueTemplate,
  dueOffsetDaysToForm,
  formatCreatedIssueToastTitle,
  formatRemainingSubtasksLabel,
  formatSkippedTemplateFieldsNote,
  formatSubtaskCount,
  formatSubtaskDueOffsetText,
  formatTemplateSubtaskAssigneePreview,
  getCreateIssueSubtasksHints,
  hasAutomaticListAssignee,
  mapApiSubtaskErrors,
  parseTemplateSubtaskDueForm,
  selectValueToSubtaskAssignee,
  subtaskAssigneeToSelectValue,
  templateSubtasksToFormRows,
  validateAndBuildTemplateSubtasks,
} from "@/app/app/issue-template-ui";

function makeTemplate(overrides: Partial<IssueTemplate> = {}): IssueTemplate {
  return {
    id: "01950000-0000-7000-8000-000000000001",
    organizationId: "01950000-0000-7000-8000-000000000010",
    teamId: "01950000-0000-7000-8000-000000000020",
    name: "Zgłoszenie awarii wózka",
    description: "Do zgłoszeń usterek wózków widłowych w magazynie",
    title: "Awaria wózka nr ",
    issueDescription: "## Opis usterki\n- Numer wózka:\n- Objaw:",
    state: {
      id: "state-todo",
      name: "Do zrobienia",
      category: "UNSTARTED",
      color: "blue",
      position: 1,
    },
    priority: 1,
    estimate: 3,
    assigneeAccountId: "acc-jan",
    project: {
      id: "proj-mag",
      name: "Utrzymanie ruchu",
      color: "orange",
    },
    labels: [
      { id: "lbl-awaria", name: "Awaria", color: "red" },
      { id: "lbl-wozek", name: "Wózek", color: "yellow" },
    ],
    subtasks: [],
    sortOrder: 0,
    createdByAccountId: "acc-lead",
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

const baseContext = {
  states: [
    { id: "state-backlog", category: "BACKLOG" as const, position: 0, createdAt: "2026-01-01T10:00:00.000Z" },
    { id: "state-todo", category: "UNSTARTED" as const, position: 1, createdAt: "2026-01-01T10:00:00.000Z" },
  ],
  labels: [{ id: "lbl-awaria" }, { id: "lbl-wozek" }],
  members: [{ accountId: "acc-jan" }],
  projects: [{ id: "proj-mag" }],
};

describe("applyIssueTemplate", () => {
  it("wypełnia wszystkie pola formularza z szablonu bez pominięć", () => {
    const result = applyIssueTemplate(makeTemplate(), baseContext);

    expect(result.values).toEqual({
      title: "Awaria wózka nr ",
      description: "## Opis usterki\n- Numer wózka:\n- Objaw:",
      stateId: "state-todo",
      priority: 1,
      estimate: "3",
      assigneeAccountId: "acc-jan",
      projectId: "proj-mag",
      labelIds: ["lbl-awaria", "lbl-wozek"],
    });
    expect(result.skipped).toEqual([]);
    expect(formatSkippedTemplateFieldsNote(result.skipped)).toBeNull();
  });

  it("pomija osobę przypisaną spoza zespołu i zgłasza krótką notatkę", () => {
    const result = applyIssueTemplate(makeTemplate({ assigneeAccountId: "acc-outsider" }), baseContext);

    expect(result.values.assigneeAccountId).toBe("");
    expect(result.skipped).toEqual(["assignee"]);
    expect(formatSkippedTemplateFieldsNote(result.skipped)).toBe("Pominięto osobę spoza zespołu.");
  });

  it("pomija projekt niedostępny dla wybranego zespołu", () => {
    const result = applyIssueTemplate(
      makeTemplate({
        project: { id: "proj-other", name: "Inny projekt", color: "blue" },
      }),
      baseContext,
    );

    expect(result.values.projectId).toBe("");
    expect(result.skipped).toEqual(["project"]);
    expect(formatSkippedTemplateFieldsNote(result.skipped)).toBe("Pominięto niedostępny projekt.");
  });

  it("zostawia pusty tytuł oraz wybiera domyślny status zespołu przy braku statusu w szablonie", () => {
    const result = applyIssueTemplate(
      makeTemplate({
        title: "",
        issueDescription: null,
        state: null,
        estimate: null,
        assigneeAccountId: null,
        project: null,
        labels: [],
      }),
      baseContext,
    );

    expect(result.values).toEqual({
      title: "",
      description: "",
      stateId: "state-backlog",
      priority: 1,
      estimate: "",
      assigneeAccountId: "",
      projectId: "",
      labelIds: [],
    });
    expect(result.skipped).toEqual([]);
  });
});

function makeSubtask(overrides: Partial<IssueTemplateSubtask> = {}): IssueTemplateSubtask {
  return {
    id: "sub-1",
    title: "Założyć konto pocztowe",
    description: null,
    assigneeKind: "NONE",
    assigneeAccountId: null,
    dueOffsetDays: null,
    ...overrides,
  };
}

describe("template subtask formatting helpers", () => {
  it("odmienia liczbę podzadań oraz tytuł powiadomienia po utworzeniu zadania", () => {
    expect(formatSubtaskCount(0)).toBe("0 podzadań");
    expect(formatSubtaskCount(1)).toBe("1 podzadanie");
    expect(formatSubtaskCount(2)).toBe("2 podzadania");
    expect(formatSubtaskCount(3)).toBe("3 podzadania");
    expect(formatSubtaskCount(5)).toBe("5 podzadań");
    expect(formatSubtaskCount(12)).toBe("12 podzadań");
    expect(formatSubtaskCount(22)).toBe("22 podzadania");

    expect(formatCreatedIssueToastTitle("MAG-12", 0)).toBe("Utworzono zadanie MAG-12");
    expect(formatCreatedIssueToastTitle("MAG-12", 1)).toBe("Utworzono zadanie MAG-12 i 1 podzadanie");
    expect(formatCreatedIssueToastTitle("MAG-12", 3)).toBe("Utworzono zadanie MAG-12 i 3 podzadania");
    expect(formatCreatedIssueToastTitle("MAG-12", 5)).toBe("Utworzono zadanie MAG-12 i 5 podzadań");
    expect(formatRemainingSubtasksLabel(4)).toBe("i jeszcze 4");
  });

  it("formatuje przesunięcie terminu podzadania po polsku", () => {
    expect(formatSubtaskDueOffsetText(null)).toBeNull();
    expect(formatSubtaskDueOffsetText(0)).toBe("w dniu terminu");
    expect(formatSubtaskDueOffsetText(-1)).toBe("1 dzień roboczy przed terminem");
    expect(formatSubtaskDueOffsetText(-3)).toBe("3 dni robocze przed terminem");
    expect(formatSubtaskDueOffsetText(-5)).toBe("5 dni roboczych przed terminem");
    expect(formatSubtaskDueOffsetText(1)).toBe("1 dzień roboczy po terminie");
    expect(formatSubtaskDueOffsetText(2)).toBe("2 dni robocze po terminie");
    expect(formatSubtaskDueOffsetText(5)).toBe("5 dni roboczych po terminie");
  });

  it("konwertuje dueOffsetDays między API i formularzem oraz waliduje zakres 1..60", () => {
    expect(dueOffsetDaysToForm(null)).toEqual({ dueMode: "none", dueDays: "" });
    expect(dueOffsetDaysToForm(0)).toEqual({ dueMode: "same_day", dueDays: "" });
    expect(dueOffsetDaysToForm(-3)).toEqual({ dueMode: "before", dueDays: "3" });
    expect(dueOffsetDaysToForm(4)).toEqual({ dueMode: "after", dueDays: "4" });

    expect(parseTemplateSubtaskDueForm("none", "5")).toEqual({ valid: true, value: null });
    expect(parseTemplateSubtaskDueForm("same_day", "")).toEqual({ valid: true, value: 0 });
    expect(parseTemplateSubtaskDueForm("before", "3")).toEqual({ valid: true, value: -3 });
    expect(parseTemplateSubtaskDueForm("after", "60")).toEqual({ valid: true, value: 60 });

    expect(parseTemplateSubtaskDueForm("before", "")).toEqual({
      valid: false,
      error: "Podaj liczbę dni od 1 do 60.",
    });
    expect(parseTemplateSubtaskDueForm("before", "0")).toEqual({
      valid: false,
      error: "Podaj liczbę dni od 1 do 60.",
    });
    expect(parseTemplateSubtaskDueForm("after", "61")).toEqual({
      valid: false,
      error: "Podaj liczbę dni od 1 do 60.",
    });
    expect(parseTemplateSubtaskDueForm("after", "2.5")).toEqual({
      valid: false,
      error: "Podaj liczbę dni od 1 do 60.",
    });
  });

  it("mapuje osobę podzadania dla listy wyboru oraz podglądu", () => {
    const members = [{ accountId: "acc-anna", firstName: "Anna", lastName: "Nowak" }];

    expect(subtaskAssigneeToSelectValue("NONE", null)).toBe("NONE");
    expect(subtaskAssigneeToSelectValue("PERSON", null)).toBe("PERSON");
    expect(subtaskAssigneeToSelectValue("PERSON_MANAGER", null)).toBe("PERSON_MANAGER");
    expect(subtaskAssigneeToSelectValue("ACCOUNT", "acc-anna")).toBe("ACCOUNT:acc-anna");

    expect(selectValueToSubtaskAssignee("NONE")).toEqual({ assigneeKind: "NONE", assigneeAccountId: null });
    expect(selectValueToSubtaskAssignee("PERSON")).toEqual({ assigneeKind: "PERSON", assigneeAccountId: null });
    expect(selectValueToSubtaskAssignee("PERSON_MANAGER")).toEqual({
      assigneeKind: "PERSON_MANAGER",
      assigneeAccountId: null,
    });
    expect(selectValueToSubtaskAssignee("ACCOUNT:acc-anna")).toEqual({
      assigneeKind: "ACCOUNT",
      assigneeAccountId: "acc-anna",
    });

    expect(formatTemplateSubtaskAssigneePreview(makeSubtask({ assigneeKind: "NONE" }), members)).toBeNull();
    expect(formatTemplateSubtaskAssigneePreview(makeSubtask({ assigneeKind: "PERSON" }), members)).toBe(
      "Osoba z listy",
    );
    expect(formatTemplateSubtaskAssigneePreview(makeSubtask({ assigneeKind: "PERSON_MANAGER" }), members)).toBe(
      "Kierownik działu",
    );
    expect(
      formatTemplateSubtaskAssigneePreview(
        makeSubtask({ assigneeKind: "ACCOUNT", assigneeAccountId: "acc-anna" }),
        members,
      ),
    ).toBe("Anna Nowak");
    expect(
      formatTemplateSubtaskAssigneePreview(
        makeSubtask({ assigneeKind: "ACCOUNT", assigneeAccountId: "acc-old" }),
        members,
      ),
    ).toBe("Osoba spoza zespołu");
  });
});

describe("template subtask form state, validation and hints", () => {
  it("przekształca podzadania z API na formularz i z powrotem bez utraty danych", () => {
    const subtasks: IssueTemplateSubtask[] = [
      makeSubtask({
        id: "sub-a",
        title: "Przygotować stanowisko",
        description: "Biurko i monitor",
        assigneeKind: "ACCOUNT",
        assigneeAccountId: "acc-anna",
        dueOffsetDays: -2,
      }),
      makeSubtask({
        id: "sub-b",
        title: "Przekazać identyfikator",
        description: null,
        assigneeKind: "PERSON_MANAGER",
        dueOffsetDays: 0,
      }),
      makeSubtask({
        id: "sub-c",
        title: "Wypełnić ankietę wdrożenia",
        assigneeKind: "PERSON",
        dueOffsetDays: 5,
      }),
    ];

    const rows = templateSubtasksToFormRows(subtasks);
    expect(rows[0]).toMatchObject({ clientKey: "sub-a", showDescription: true, dueMode: "before", dueDays: "2" });
    expect(rows[1]).toMatchObject({ clientKey: "sub-b", showDescription: false, dueMode: "same_day", dueDays: "" });
    expect(hasAutomaticListAssignee(rows)).toBe(true);

    const built = validateAndBuildTemplateSubtasks(rows);
    expect(built).toEqual({
      valid: true,
      subtasks: [
        {
          title: "Przygotować stanowisko",
          description: "Biurko i monitor",
          assigneeKind: "ACCOUNT",
          assigneeAccountId: "acc-anna",
          dueOffsetDays: -2,
        },
        {
          title: "Przekazać identyfikator",
          description: null,
          assigneeKind: "PERSON_MANAGER",
          assigneeAccountId: null,
          dueOffsetDays: 0,
        },
        {
          title: "Wypełnić ankietę wdrożenia",
          description: null,
          assigneeKind: "PERSON",
          assigneeAccountId: null,
          dueOffsetDays: 5,
        },
      ],
    });
  });

  it("wykrywa pusty tytuł i błędną liczbę dni oraz wskazuje pierwsze błędne pole", () => {
    const rows = [
      {
        clientKey: "key-1",
        title: "   ",
        description: "",
        showDescription: false,
        assigneeKind: "NONE" as const,
        assigneeAccountId: null,
        dueMode: "before" as const,
        dueDays: "99",
      },
      {
        clientKey: "key-2",
        title: "Drugie podzadanie",
        description: "",
        showDescription: false,
        assigneeKind: "ACCOUNT" as const,
        assigneeAccountId: null,
        dueMode: "after" as const,
        dueDays: "0",
      },
    ];

    const result = validateAndBuildTemplateSubtasks(rows);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.firstError).toEqual({ clientKey: "key-1", field: "title" });
      expect(result.errorsByKey["key-1"]).toEqual({
        title: "Podaj tytuł podzadania.",
        dueDays: "Podaj liczbę dni od 1 do 60.",
      });
      expect(result.errorsByKey["key-2"]).toEqual({
        assigneeAccountId: "Wybierz osobę przypisaną.",
        dueDays: "Podaj liczbę dni od 1 do 60.",
      });
    }
  });

  it("mapuje błędy API subtasks.<n>.<field> na wiersze oraz zachowuje pozostałe komunikaty", () => {
    const rows = [{ clientKey: "key-0" }, { clientKey: "key-1" }];
    const mapped = mapApiSubtaskErrors(
      [
        { field: "subtasks.1.assigneeAccountId", message: "Osoba spoza zespołu" },
        { field: "subtasks.0.dueOffsetDays", message: "Błędne przesunięcie" },
        { field: "name", message: "Nazwa jest wymagana" },
      ],
      rows,
    );

    expect(mapped.errorsByKey).toEqual({
      "key-1": { assigneeAccountId: "Osoba spoza zespołu" },
      "key-0": { dueDays: "Błędne przesunięcie" },
    });
    expect(mapped.firstError).toEqual({ clientKey: "key-1", field: "assigneeAccountId" });
    expect(mapped.unmatchedMessages).toEqual(["Nazwa jest wymagana"]);
  });

  it("wylicza podpowiedzi dla formularza nowego zadania", () => {
    const subtasks = [
      makeSubtask({ id: "s1", assigneeKind: "ACCOUNT", assigneeAccountId: "acc-outsider", dueOffsetDays: -1 }),
      makeSubtask({ id: "s2", assigneeKind: "PERSON", dueOffsetDays: null }),
    ];

    expect(hasAutomaticListAssignee([makeSubtask({ assigneeKind: "NONE" })])).toBe(false);
    expect(getCreateIssueSubtasksHints(subtasks, { dueDate: "", memberAccountIds: new Set(["acc-anna"]) })).toEqual({
      needsDueDate: true,
      hasOutOfTeamAssignee: true,
    });
    expect(
      getCreateIssueSubtasksHints(subtasks, { dueDate: "2026-12-30", memberAccountIds: new Set(["acc-outsider"]) }),
    ).toEqual({
      needsDueDate: false,
      hasOutOfTeamAssignee: false,
    });
  });
});
