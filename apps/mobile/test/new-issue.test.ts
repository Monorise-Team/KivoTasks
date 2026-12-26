import { describe, expect, it } from "vitest";
import { buildCreateIssueInput, formatUploadFailuresMessage, isNewIssueDirty } from "../src/new-issue";

const FULL_VALUES = {
  teamId: "019a0000-0000-7000-8000-000000000001",
  title: "  Uszkodzony regał  ",
  description: "Pęknięta belka na poziomie 2.",
  stateId: "019a0000-0000-7000-8000-000000000002",
  priority: 2 as const,
  assigneeAccountId: "019a0000-0000-7000-8000-000000000003",
  dueDate: "2026-12-29",
  projectId: "019a0000-0000-7000-8000-000000000004",
  labelIds: ["019a0000-0000-7000-8000-000000000005"],
};

describe("budowanie treści nowego zadania na telefonie", () => {
  it("dla własnego zespołu wysyła wszystkie pola formularza", () => {
    expect(buildCreateIssueInput(FULL_VALUES, { isIntake: false })).toEqual({
      teamId: FULL_VALUES.teamId,
      title: "Uszkodzony regał",
      description: "Pęknięta belka na poziomie 2.",
      stateId: FULL_VALUES.stateId,
      priority: 2,
      assigneeAccountId: FULL_VALUES.assigneeAccountId,
      labelIds: FULL_VALUES.labelIds,
      dueDate: "2026-12-29",
      projectId: FULL_VALUES.projectId,
    });
  });

  it("dla zgłoszenia spoza zespołu wysyła tylko zespół, tytuł, opis i priorytet", () => {
    const payload = buildCreateIssueInput(FULL_VALUES, { isIntake: true });
    expect(payload).toEqual({
      teamId: FULL_VALUES.teamId,
      title: "Uszkodzony regał",
      description: "Pęknięta belka na poziomie 2.",
      priority: 2,
    });
    expect(Object.keys(payload).sort()).toEqual(["description", "priority", "teamId", "title"]);
  });

  it("pusty opis zamienia na null i wykrywa zmiany formularza", () => {
    expect(buildCreateIssueInput({ ...FULL_VALUES, description: "   " }, { isIntake: true }).description).toBeNull();
    expect(
      isNewIssueDirty(
        {
          title: " ",
          description: "",
          priority: 0,
          assigneeAccountId: null,
          dueDate: null,
          projectId: null,
          labelIds: [],
        },
        0,
      ),
    ).toBe(false);
    expect(
      isNewIssueDirty(
        {
          title: "",
          description: "",
          priority: 0,
          assigneeAccountId: null,
          dueDate: null,
          projectId: null,
          labelIds: [],
        },
        1,
      ),
    ).toBe(true);
    expect(formatUploadFailuresMessage(["zdjecie-1.jpg"])).toBe(
      "Zadanie zostało utworzone, ale nie udało się wysłać zdjęcia: zdjecie-1.jpg.",
    );
    expect(formatUploadFailuresMessage(["a.jpg", "b.jpg"])).toBe(
      "Zadanie zostało utworzone, ale nie udało się wysłać zdjęć: a.jpg, b.jpg.",
    );
  });
});
