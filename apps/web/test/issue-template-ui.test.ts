import type { IssueTemplate } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { applyIssueTemplate, formatSkippedTemplateFieldsNote } from "@/app/app/issue-template-ui";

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
