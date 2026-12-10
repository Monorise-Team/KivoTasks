import { SavedViewFilters, type IssueListItem, type SavedView } from "@kivotasks/contracts";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  flattenGroupedIssueEntries,
  groupIssues,
  groupIssuesByAssignee,
  groupIssuesByCycle,
  groupIssuesByLabel,
  groupIssuesByPriority,
  groupIssuesByProject,
  hasActiveIssueFilters,
  parseIssueListFilters,
  serializeIssueListFilters,
} from "@/app/app/issue-ui";
import {
  hasSavedViewChanges,
  hasUrlFilterParams,
  issueFiltersToSavedViewFilters,
  savedViewToIssueFilters,
} from "@/app/app/saved-views-ui";

const ORG_ID = "01950000-0000-7000-8000-000000000001";
const TEAM_ID = "01950000-0000-7000-8000-000000000010";
const STATE_ID = "01950000-0000-7000-8000-000000000101";

function makeIssue(overrides: Partial<IssueListItem> & { id: string; number: number; title: string }): IssueListItem {
  return {
    organizationId: ORG_ID,
    teamId: TEAM_ID,
    identifier: `MAG-${overrides.number}`,
    stateId: STATE_ID,
    state: {
      id: STATE_ID,
      name: "Do zrobienia",
      category: "UNSTARTED",
      color: "blue",
      position: 1,
    },
    priority: 0,
    assigneeAccountId: null,
    creatorAccountId: "01950000-0000-7000-8000-000000000900",
    requesterAccountId: null,
    dueDate: null,
    estimate: null,
    parentId: null,
    project: null,
    milestone: null,
    cycle: null,
    sortOrder: overrides.number * 1000,
    labels: [],
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    sla: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("grupowanie listy zadań (issue #71)", () => {
  it("grupuje po osobie: bieżąca osoba pierwsza, reszta po polsku, brak nazwy jako Nieznana osoba i Bez osoby na końcu", () => {
    const meId = "acc-jan";
    const annaId = "acc-anna";
    const lukaszId = "acc-lukasz";
    const unknownId = "acc-unknown";
    const memberNames = new Map([
      [meId, "Jan Kowalski"],
      [annaId, "Anna Nowak"],
      [lukaszId, "Łukasz Zieliński"],
    ]);

    const issues = [
      makeIssue({ id: "unassigned", number: 1, title: "Bez osoby", assigneeAccountId: null }),
      makeIssue({ id: "lukasz", number: 2, title: "Zadanie Łukasza", assigneeAccountId: lukaszId }),
      makeIssue({ id: "unknown", number: 3, title: "Zadanie nieznanej osoby", assigneeAccountId: unknownId }),
      makeIssue({ id: "anna-1", number: 4, title: "Pierwsze Anny", assigneeAccountId: annaId }),
      makeIssue({ id: "jan", number: 5, title: "Moje zadanie", assigneeAccountId: meId }),
      makeIssue({ id: "anna-2", number: 6, title: "Drugie Anny", assigneeAccountId: annaId }),
    ];

    const groups = groupIssuesByAssignee(issues, memberNames, meId.toUpperCase());
    expect(groups.map((g) => g.label)).toEqual([
      "Jan Kowalski",
      "Anna Nowak",
      "Łukasz Zieliński",
      "Nieznana osoba",
      "Bez osoby",
    ]);
    expect(groups[1]?.issues.map((item) => item.id)).toEqual(["anna-1", "anna-2"]);
    expect(groups[4]?.assigneeAccountId).toBeNull();
  });

  it("grupuje po priorytecie w kolejności Pilny, Wysoki, Średni, Niski i Bez priorytetu na końcu", () => {
    const issues = [
      makeIssue({ id: "p0", number: 1, title: "Brak", priority: 0 }),
      makeIssue({ id: "p4", number: 2, title: "Niski", priority: 4 }),
      makeIssue({ id: "p2", number: 3, title: "Wysoki", priority: 2 }),
      makeIssue({ id: "p1", number: 4, title: "Pilny", priority: 1 }),
      makeIssue({ id: "p3", number: 5, title: "Średni", priority: 3 }),
    ];

    const groups = groupIssuesByPriority(issues);
    expect(groups.map((g) => g.label)).toEqual(["Pilny", "Wysoki", "Średni", "Niski", "Bez priorytetu"]);
    expect(groups.map((g) => g.issues[0]?.id)).toEqual(["p1", "p2", "p3", "p4", "p0"]);
  });

  it("grupuje po projekcie i po cyklu z grupami Bez projektu i Bez cyklu na końcu", () => {
    const projB = { id: "proj-b", name: "Wdrożenie", color: "blue" as const };
    const projA = { id: "proj-a", name: "Audyt", color: "teal" as const };
    const cycle2 = { id: "cyc-2", number: 2, name: null, startsOn: "2026-12-14", endsOn: "2026-12-27" };
    const cycle1 = { id: "cyc-1", number: 1, name: "Sprint grudniowy", startsOn: "2026-12-01", endsOn: "2026-12-13" };

    const issues = [
      makeIssue({ id: "none", number: 1, title: "Bez obu", project: null, cycle: null }),
      makeIssue({ id: "b2", number: 2, title: "B2", project: projB, cycle: cycle2 }),
      makeIssue({ id: "a1", number: 3, title: "A1", project: projA, cycle: cycle1 }),
    ];

    const byProject = groupIssuesByProject(issues);
    expect(byProject.map((g) => g.label)).toEqual(["Audyt", "Wdrożenie", "Bez projektu"]);
    expect(byProject[0]?.color).toBe("teal");

    const byCycle = groupIssuesByCycle(issues);
    expect(byCycle.map((g) => g.label)).toEqual(["Sprint grudniowy", "Cykl 2", "Bez cyklu"]);
    expect(byCycle.map((g) => g.issues[0]?.id)).toEqual(["a1", "b2", "none"]);
  });

  it("powiela zadanie z dwiema etykietami w grupach etykiet z unikalnymi rowKey i obsługuje tryb Bez grupowania", () => {
    const labelBug = { id: "lbl-bug", name: "Błąd", color: "red" as const };
    const labelApi = { id: "lbl-api", name: "API", color: "purple" as const };

    const issues = [
      makeIssue({ id: "both", number: 1, title: "Podwójne", labels: [labelBug, labelApi] }),
      makeIssue({ id: "plain", number: 2, title: "Czyste", labels: [] }),
    ];

    const byLabel = groupIssuesByLabel(issues);
    expect(byLabel.map((g) => g.label)).toEqual(["API", "Błąd", "Bez etykiety"]);
    expect(byLabel[0]?.issues.map((item) => item.id)).toEqual(["both"]);
    expect(byLabel[1]?.issues.map((item) => item.id)).toEqual(["both"]);
    expect(byLabel[2]?.issues.map((item) => item.id)).toEqual(["plain"]);

    const entries = flattenGroupedIssueEntries(byLabel);
    expect(entries.map((entry) => entry.rowKey)).toEqual([
      "label:lbl-api:both",
      "label:lbl-bug:both",
      "label:none:plain",
    ]);

    const flatGroups = groupIssues(issues, { groupBy: "none", isTeamGrouping: true });
    expect(flatGroups).toHaveLength(1);
    expect(flatGroups[0]?.kind).toBe("none");
    expect(flatGroups[0]?.issues.map((item) => item.id)).toEqual(["both", "plain"]);
    expect(groupIssues([], { groupBy: "none", isTeamGrouping: true })).toEqual([]);
  });

  it("parsuje i serializuje parametr group w URL oraz nie traktuje grupowania jako aktywnego filtra", () => {
    expect(serializeIssueListFilters(DEFAULT_ISSUE_LIST_FILTERS)).toBe("");

    const serialized = serializeIssueListFilters({
      ...DEFAULT_ISSUE_LIST_FILTERS,
      groupBy: "assignee",
    });
    expect(serialized).toBe("group=assignee");

    const parsed = parseIssueListFilters(new URLSearchParams(serialized));
    expect(parsed.groupBy).toBe("assignee");
    expect(hasActiveIssueFilters(parsed)).toBe(false);

    const fallback = parseIssueListFilters(new URLSearchParams("group=unknown"));
    expect(fallback.groupBy).toBe("status");
  });

  it("waliduje groupBy w SavedViewFilters oraz obsługuje je w zapisanych widokach", () => {
    expect(SavedViewFilters.parse({ groupBy: "project" })).toEqual({ groupBy: "project" });
    expect(SavedViewFilters.safeParse({ groupBy: "invalid" }).success).toBe(false);
    expect(SavedViewFilters.safeParse({ groupBy: "project", extraKey: 1 }).success).toBe(false);

    const view: Pick<SavedView, "filters" | "sort"> = {
      filters: { priority: 1, groupBy: "project" },
      sort: "updated",
    };

    const uiFilters = savedViewToIssueFilters(view);
    expect(uiFilters.groupBy).toBe("project");
    expect(issueFiltersToSavedViewFilters(uiFilters)).toEqual({ priority: 1, groupBy: "project" });
    expect(issueFiltersToSavedViewFilters({ ...uiFilters, groupBy: "status" })).toEqual({ priority: 1 });
    expect(hasSavedViewChanges(view, uiFilters)).toBe(false);
    expect(hasSavedViewChanges(view, { ...uiFilters, groupBy: "label" })).toBe(true);
    expect(hasUrlFilterParams(new URLSearchParams("group=assignee"))).toBe(true);
  });
});
