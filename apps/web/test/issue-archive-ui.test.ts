import { describe, expect, it } from "vitest";
import { APP_PATHS, parseAppRoute, teamKeyFromRoute } from "@/app/app/app-views";
import {
  formatArchiveMonthsAfter,
  formatArchivedDate,
  formatArchivedIssuesCount,
  formatArchivedIssueBanner,
  formatArchivedSinceLabel,
  parseTeamArchiveMonths,
} from "@/app/app/issue-archive-ui";
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  hasActiveIssueFilters,
  parseIssueListFilters,
  serializeIssueListFilters,
  toApiIssueListQuery,
} from "@/app/app/issue-ui";
import { issueFiltersToSavedViewFilters } from "@/app/app/saved-views-ui";

describe("archiwum zadań w interfejsie (issue-archive-ui)", () => {
  it("odmienia po polsku liczbę miesięcy dla ustawień archiwum zespołu", () => {
    expect(formatArchiveMonthsAfter(1)).toBe("1 miesiącu");
    expect(formatArchiveMonthsAfter(3)).toBe("3 miesiącach");
    expect(formatArchiveMonthsAfter(6)).toBe("6 miesiącach");
    expect(formatArchiveMonthsAfter(9)).toBe("9 miesiącach");
    expect(formatArchiveMonthsAfter(12)).toBe("12 miesiącach");
    expect(parseTeamArchiveMonths("1")).toBe(1);
    expect(parseTeamArchiveMonths("6")).toBe(6);
    expect(parseTeamArchiveMonths("12")).toBe(12);
    expect(parseTeamArchiveMonths("")).toBeNull();
    expect(parseTeamArchiveMonths("2")).toBeNull();
    expect(parseTeamArchiveMonths("abc")).toBeNull();
  });

  it("odmienia liczbę zadań w archiwum dla wszystkich przypadków polskich liczebników", () => {
    expect(formatArchivedIssuesCount(0)).toBe("0 zadań");
    expect(formatArchivedIssuesCount(1)).toBe("1 zadanie");
    expect(formatArchivedIssuesCount(2)).toBe("2 zadania");
    expect(formatArchivedIssuesCount(4)).toBe("4 zadania");
    expect(formatArchivedIssuesCount(5)).toBe("5 zadań");
    expect(formatArchivedIssuesCount(12)).toBe("12 zadań");
    expect(formatArchivedIssuesCount(14)).toBe("14 zadań");
    expect(formatArchivedIssuesCount(22)).toBe("22 zadania");
  });

  it("formatuje datę archiwizacji, etykietę wiersza oraz treść banera i obsługuje błędną datę", () => {
    expect(formatArchivedDate("2026-12-03T12:00:00.000Z", "UTC")).toBe("3 grudnia 2026");
    expect(formatArchivedSinceLabel("2026-12-03T12:00:00.000Z", "UTC")).toBe("W archiwum od 3 grudnia 2026");
    expect(formatArchivedIssueBanner("2026-12-03T12:00:00.000Z", "UTC")).toBe(
      "Zadanie jest w archiwum od 3 grudnia 2026. Przywróć je, aby je zmienić.",
    );
    expect(formatArchivedDate("nie-data")).toBe("nie-data");
  });

  it("parsuje i serializuje filtr Pokaż archiwalne bez zapisywania go w widokach i obsługuje trasę archiwum zespołu", () => {
    const parsed = parseIssueListFilters(new URLSearchParams("archived=include"));
    expect(parsed.includeArchived).toBe(true);
    expect(hasActiveIssueFilters(parsed)).toBe(true);
    expect(serializeIssueListFilters(parsed)).toBe("archived=include");
    expect(toApiIssueListQuery(parsed, { teamId: "team-1" }).archived).toBe("include");
    expect(issueFiltersToSavedViewFilters(parsed)).toEqual({});

    expect(parseIssueListFilters(new URLSearchParams("archived=only"))).toEqual(DEFAULT_ISSUE_LIST_FILTERS);
    expect(APP_PATHS.teamArchive("mag")).toBe("/teams/MAG/archive");
    expect(parseAppRoute("/teams/mag/archive")).toEqual({ kind: "team-archive", teamKey: "MAG" });
    expect(parseAppRoute("/app/teams/MAG/archive")).toEqual({ kind: "team-archive", teamKey: "MAG" });
    expect(teamKeyFromRoute(parseAppRoute("/teams/mag/archive"))).toBe("MAG");
  });
});
