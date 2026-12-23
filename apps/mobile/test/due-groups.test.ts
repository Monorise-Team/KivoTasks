import type { IssueListItem } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { dueGroup, endOfWeek, groupByDueDate } from "../src/due-groups";

const issue = (identifier: string, dueDate: string | null) => ({ identifier, dueDate }) as unknown as IssueListItem;

describe("grupy terminów w „Moich zadaniach”", () => {
  it("tydzień kończy się w niedzielę, także na przełomie roku", () => {
    expect(endOfWeek("2026-12-23")).toBe("2026-12-27"); // środa
    expect(endOfWeek("2026-12-27")).toBe("2026-12-27"); // niedziela
    expect(endOfWeek("2026-12-28")).toBe("2027-01-03"); // poniedziałek
  });

  it.each([
    [null, "none"],
    ["2026-12-22", "overdue"],
    ["2026-12-23", "today"],
    ["2026-12-24", "week"],
    ["2026-12-27", "week"],
    ["2026-12-28", "later"],
  ])("termin %s należy do grupy %s", (dueDate, group) => {
    expect(dueGroup(dueDate, "2026-12-23")).toBe(group);
  });

  it("w niedzielę jutro jest już „Później”", () => {
    expect(dueGroup("2026-12-28", "2026-12-27")).toBe("later");
  });

  it("pomija puste grupy i zachowuje kolejność z serwera", () => {
    const sections = groupByDueDate(
      [issue("MAG-1", "2026-12-20"), issue("MAG-2", "2026-12-21"), issue("MAG-3", null)],
      "2026-12-23",
    );
    expect(sections.map(({ title, data }) => [title, data.map((entry) => entry.identifier)])).toEqual([
      ["Po terminie", ["MAG-1", "MAG-2"]],
      ["Bez terminu", ["MAG-3"]],
    ]);
  });
});
