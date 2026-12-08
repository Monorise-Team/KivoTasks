import type { SavedView } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { DEFAULT_ISSUE_LIST_FILTERS } from "@/app/app/issue-ui";
import {
  formatSavedViewLayoutLabel,
  hasSavedViewChanges,
  hasUrlFilterParams,
  issueFiltersToSavedViewFilters,
  partitionSavedViews,
  prepareFiltersForSharing,
  prepareFiltersForTeamChange,
  savedViewToIssueFilters,
  validateSavedViewForm,
} from "@/app/app/saved-views-ui";
import { buildShortcutHelpCategories, resolveShortcutAction } from "@/app/app/shortcuts";

const TEAM_MAG_ID = "01950000-0000-7000-8000-000000000010";
const TEAM_OPS_ID = "01950000-0000-7000-8000-000000000020";
const STATE_ID = "01950000-0000-7000-8000-000000000101";
const LABEL_ID = "01950000-0000-7000-8000-000000000201";
const OWNER_ID = "01950000-0000-7000-8000-000000000901";

function makeSavedView(overrides: Partial<SavedView> = {}): SavedView {
  return {
    id: "01950000-0000-7000-8000-000000000801",
    name: "Moje pilne",
    description: null,
    scope: "PERSONAL",
    team: null,
    owner: { accountId: OWNER_ID, name: "Anna Nowak" },
    filters: {
      teamId: TEAM_MAG_ID,
      priority: 1,
      assignee: "me",
    },
    layout: "LIST",
    sort: "updated",
    sortOrder: 0,
    viewerCanEdit: true,
    createdAt: "2026-12-08T10:00:00.000Z",
    updatedAt: "2026-12-08T10:00:00.000Z",
    ...overrides,
  };
}

describe("zapisane widoki w interfejsie (saved-views-ui)", () => {
  it("konwertuje filtry URL <-> SavedViewFilters i wykrywa zmiany względem zapisanego widoku", () => {
    const view = makeSavedView({
      filters: {
        teamId: TEAM_MAG_ID,
        stateId: STATE_ID,
        assignee: "me",
        labelId: LABEL_ID,
        priority: 1,
        q: "pilna paczka",
        includeCompleted: true,
      },
      sort: "priority",
    });

    const uiFilters = savedViewToIssueFilters(view);
    expect(uiFilters).toEqual({
      ...DEFAULT_ISSUE_LIST_FILTERS,
      teamId: TEAM_MAG_ID,
      stateId: STATE_ID,
      assignee: "me",
      labelId: LABEL_ID,
      priority: "1",
      q: "pilna paczka",
      includeCompleted: true,
      sort: "priority",
    });

    expect(issueFiltersToSavedViewFilters(uiFilters)).toEqual(view.filters);
    expect(hasSavedViewChanges(view, uiFilters)).toBe(false);
    expect(hasSavedViewChanges(view, { ...uiFilters, priority: "2" })).toBe(true);
    expect(hasSavedViewChanges(view, { ...uiFilters, sort: "created" })).toBe(true);
  });

  it("normalizuje UUID i białe znaki, obsługuje nadpisania, parametry URL oraz skrót g v", () => {
    const view = makeSavedView({
      filters: { teamId: TEAM_MAG_ID, q: "faktura" },
      sort: "updated",
    });
    const uiFromDirty = {
      ...DEFAULT_ISSUE_LIST_FILTERS,
      teamId: TEAM_MAG_ID.toUpperCase(),
      q: "  faktura  ",
      includeCompleted: false,
    };
    expect(hasSavedViewChanges(view, uiFromDirty)).toBe(false);
    expect(issueFiltersToSavedViewFilters(uiFromDirty, { assignee: "me" })).toEqual({
      teamId: TEAM_MAG_ID,
      assignee: "me",
      q: "faktura",
    });

    expect(hasUrlFilterParams(new URLSearchParams("tab=something"))).toBe(false);
    expect(hasUrlFilterParams(new URLSearchParams("priority=1"))).toBe(true);
    expect(hasUrlFilterParams(new URLSearchParams("sort=created"))).toBe(true);

    expect(
      resolveShortcutAction("g v", {
        canWriteIssues: false,
        hasTeams: false,
        currentTeamKey: null,
        isEditingInput: false,
        isModalOpen: false,
      }),
    ).toEqual({ type: "go-views" });
    const helpShortcuts = buildShortcutHelpCategories({ canWriteIssues: false, hasBoardTarget: false }).flatMap(
      (group) => group.items.map((item) => item.shortcut),
    );
    expect(helpShortcuts).toContain("g v");
  });

  it("czyści filtry zależne od zespołu przy zmianie zespołu i udostępnianiu oraz dzieli i waliduje widoki", () => {
    const teamFilters = {
      ...DEFAULT_ISSUE_LIST_FILTERS,
      teamId: TEAM_MAG_ID,
      stateId: STATE_ID,
      labelId: LABEL_ID,
      cycleId: "01950000-0000-7000-8000-000000000301",
      projectId: "01950000-0000-7000-8000-000000000401",
      assignee: OWNER_ID,
      priority: "1",
      q: "pilne",
    };

    expect(prepareFiltersForTeamChange(teamFilters, TEAM_OPS_ID)).toEqual({
      ...DEFAULT_ISSUE_LIST_FILTERS,
      teamId: TEAM_OPS_ID,
      priority: "1",
      q: "pilne",
    });
    expect(
      prepareFiltersForSharing({ teamId: TEAM_MAG_ID, stateId: STATE_ID, assignee: "me", priority: 1 }, TEAM_OPS_ID),
    ).toEqual({
      teamId: TEAM_OPS_ID,
      assignee: "me",
      priority: 1,
    });

    const partitioned = partitionSavedViews([
      makeSavedView({ id: "v1", scope: "PERSONAL", team: null }),
      makeSavedView({ id: "v2", scope: "TEAM", team: { id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" } }),
      makeSavedView({ id: "v3", scope: "TEAM", team: { id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" } }),
    ]);
    expect(partitioned.personal.map((v) => v.id)).toEqual(["v1"]);
    expect(partitioned.teamGroups).toHaveLength(1);
    expect(partitioned.teamGroups[0]?.views.map((v) => v.id)).toEqual(["v2", "v3"]);

    expect(formatSavedViewLayoutLabel("LIST")).toBe("Lista");
    expect(formatSavedViewLayoutLabel("BOARD")).toBe("Tablica");
    expect(validateSavedViewForm({ name: "   ", description: "" }).name).toBeDefined();
    expect(validateSavedViewForm({ name: "Moje pilne", description: "a".repeat(501) }).description).toBeDefined();
    expect(validateSavedViewForm({ name: "Moje pilne", description: "Opis" })).toEqual({});
  });
});
