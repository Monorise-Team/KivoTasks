/**
 * Testy jednostkowe czystej logiki projektów (etap 3a, ADR-0103):
 * postęp projektu/kamienia, znaczniki czasu statusów, walidacja zakresu dat,
 * uprawnienia `projects.manage` / widoczność projektu, zdarzenia `PROJECT_CHANGED`
 * i `MILESTONE_CHANGED`, redakcja aktywności i formatowanie w interfejsie.
 *
 * Działają bez bazy PostgreSQL.
 */
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { KIVOTASKS_PERMISSIONS, type IssueEvent } from "@kivotasks/contracts";
import { describe, expect, it } from "vitest";
import { formatIssueEventText } from "@/app/app/activity-ui";
import { buildIssueUpdateEvents, redactIssueEvent, type IssueEventDiffSnapshot } from "@/server/collaboration-helpers";
import { canManageProjectsForAllTeams, canManageProjectsForTeam, canSeeProject } from "@/server/permissions";
import { computeProjectProgress, computeProjectStatusTimestamps } from "@/server/project-helpers";

const PARENT_UNIT = "019a0000-0000-7000-8000-000000000000";
const TEAM_A = "019a0000-0000-7000-8000-000000000001";
const TEAM_B = "019a0000-0000-7000-8000-000000000002";
const PROJ_1 = "019a0000-0000-7000-8000-000000000010";
const PROJ_2 = "019a0000-0000-7000-8000-000000000011";
const MILE_1 = "019a0000-0000-7000-8000-000000000020";
const MILE_2 = "019a0000-0000-7000-8000-000000000021";
const ACTOR_ID = "019a0000-0000-7000-8000-000000000099";

function makeSnapshot(grants: PermissionSnapshot["grants"], isOwner = false): PermissionSnapshot {
  return {
    organizationId: "019a0000-0000-7000-8000-000000000900",
    accountId: ACTOR_ID,
    authzRevision: 1,
    isOwner,
    products: ["kivotasks"],
    units: [
      { id: PARENT_UNIT, parentId: null },
      { id: TEAM_A, parentId: PARENT_UNIT },
      { id: TEAM_B, parentId: PARENT_UNIT },
    ],
    grants,
  };
}

describe("computeProjectProgress", () => {
  it("zwraca 0% dla pustego projektu i gdy wszystkie zadania są anulowane", () => {
    expect(computeProjectProgress({ total: 0, completed: 0, canceled: 0 })).toEqual({
      total: 0,
      completed: 0,
      canceled: 0,
      percent: 0,
    });
    expect(computeProjectProgress({ total: 4, completed: 0, canceled: 4 })).toEqual({
      total: 4,
      completed: 0,
      canceled: 4,
      percent: 0,
    });
  });

  it("liczy procent jako zaokrąglone completed / (total - canceled)", () => {
    expect(computeProjectProgress({ total: 4, completed: 1, canceled: 1 })).toEqual({
      total: 4,
      completed: 1,
      canceled: 1,
      percent: 33,
    });
    expect(computeProjectProgress({ total: 4, completed: 2, canceled: 1 })).toEqual({
      total: 4,
      completed: 2,
      canceled: 1,
      percent: 67,
    });
    expect(computeProjectProgress({ total: 5, completed: 3, canceled: 2 })).toEqual({
      total: 5,
      completed: 3,
      canceled: 2,
      percent: 100,
    });
  });

  it("ogranicza niepoprawne liczniki do spójnego przedziału 0..100", () => {
    expect(computeProjectProgress({ total: -2, completed: 5, canceled: 1 })).toEqual({
      total: 0,
      completed: 0,
      canceled: 0,
      percent: 0,
    });
  });
});

describe("computeProjectStatusTimestamps", () => {
  const t1 = new Date("2026-12-01T10:00:00.000Z");
  const t2 = new Date("2026-12-05T12:00:00.000Z");
  const t3 = new Date("2026-12-10T15:00:00.000Z");

  it("ustawia startedAt przy wejściu w STARTED i zachowuje je przy kolejnej zmianie", () => {
    const empty = { startedAt: null, completedAt: null, canceledAt: null };
    expect(computeProjectStatusTimestamps("PLANNED", empty, t1)).toEqual(empty);
    expect(computeProjectStatusTimestamps("BACKLOG", empty, t1)).toEqual(empty);

    const started = computeProjectStatusTimestamps("STARTED", empty, t1);
    expect(started).toEqual({ startedAt: t1, completedAt: null, canceledAt: null });

    const paused = computeProjectStatusTimestamps("PAUSED", started, t2);
    expect(paused).toEqual({ startedAt: t1, completedAt: null, canceledAt: null });

    const restarted = computeProjectStatusTimestamps("STARTED", paused, t3);
    expect(restarted).toEqual({ startedAt: t1, completedAt: null, canceledAt: null });
  });

  it("ustawia completedAt/canceledAt i czyści przeciwstawny znacznik oraz przy wyjściu", () => {
    const started = { startedAt: t1, completedAt: null, canceledAt: null };

    const completed = computeProjectStatusTimestamps("COMPLETED", started, t2);
    expect(completed).toEqual({ startedAt: t1, completedAt: t2, canceledAt: null });

    const canceled = computeProjectStatusTimestamps("CANCELED", completed, t3);
    expect(canceled).toEqual({ startedAt: t1, completedAt: null, canceledAt: t3 });

    const backToPlanned = computeProjectStatusTimestamps("PLANNED", canceled, t3);
    expect(backToPlanned).toEqual({ startedAt: t1, completedAt: null, canceledAt: null });

    const backToStarted = computeProjectStatusTimestamps("STARTED", completed, t3);
    expect(backToStarted).toEqual({ startedAt: t1, completedAt: null, canceledAt: null });
  });
});

describe("uprawnienia i widoczność projektów", () => {
  it("sprawdza projects.manage per zespół i dla wszystkich zespołów projektu", () => {
    const teamAManager = makeSnapshot([
      { permission: KIVOTASKS_PERMISSIONS.keys["projects.manage"], scope: { type: "UNIT", unitId: TEAM_A } },
    ]);
    expect(canManageProjectsForTeam(teamAManager, TEAM_A)).toBe(true);
    expect(canManageProjectsForTeam(teamAManager, TEAM_B)).toBe(false);
    expect(canManageProjectsForAllTeams(teamAManager, [TEAM_A])).toBe(true);
    expect(canManageProjectsForAllTeams(teamAManager, [TEAM_A, TEAM_B])).toBe(false);
    expect(canManageProjectsForAllTeams(teamAManager, [])).toBe(false);

    const orgManager = makeSnapshot([
      { permission: KIVOTASKS_PERMISSIONS.keys["projects.manage"], scope: { type: "ORGANIZATION" } },
    ]);
    expect(canManageProjectsForAllTeams(orgManager, [TEAM_A, TEAM_B])).toBe(true);

    const parentUnitManager = makeSnapshot([
      { permission: KIVOTASKS_PERMISSIONS.keys["projects.manage"], scope: { type: "UNIT", unitId: PARENT_UNIT } },
    ]);
    expect(canManageProjectsForAllTeams(parentUnitManager, [TEAM_A, TEAM_B])).toBe(true);
  });

  it("widoczność projektu wymaga issues.read lub issues.write na co najmniej jednym z jego zespołów", () => {
    const teamBReader = makeSnapshot([
      { permission: KIVOTASKS_PERMISSIONS.keys["issues.read"], scope: { type: "UNIT", unitId: TEAM_B } },
    ]);
    expect(canSeeProject(teamBReader, [TEAM_A])).toBe(false);
    expect(canSeeProject(teamBReader, [TEAM_A, TEAM_B])).toBe(true);

    const teamAWriter = makeSnapshot([
      { permission: KIVOTASKS_PERMISSIONS.keys["issues.write"], scope: { type: "UNIT", unitId: TEAM_A } },
    ]);
    expect(canSeeProject(teamAWriter, [TEAM_A])).toBe(true);
    expect(canSeeProject(teamAWriter, [TEAM_B])).toBe(false);
  });
});

describe("zdarzenia PROJECT_CHANGED i MILESTONE_CHANGED", () => {
  const baseSnapshot: IssueEventDiffSnapshot = {
    title: "Zadanie",
    description: null,
    state: { id: "s1", name: "Backlog" },
    priority: 0,
    assigneeAccountId: null,
    labels: [],
    dueDate: null,
    estimate: null,
    parent: null,
    project: null,
    milestone: null,
  };

  it("zapisuje zdarzenia zmiany projektu i kamienia milowego i pomija no-op", () => {
    expect(buildIssueUpdateEvents(baseSnapshot, { ...baseSnapshot })).toEqual([]);

    const assigned = buildIssueUpdateEvents(baseSnapshot, {
      ...baseSnapshot,
      project: { id: PROJ_1, name: "Wdrożenie Q1" },
      milestone: { id: MILE_1, name: "MVP", projectId: PROJ_1 },
    });
    expect(assigned).toEqual([
      {
        type: "PROJECT_CHANGED",
        before: null,
        after: { id: PROJ_1, name: "Wdrożenie Q1" },
      },
      {
        type: "MILESTONE_CHANGED",
        before: null,
        after: { id: MILE_1, name: "MVP", projectId: PROJ_1 },
      },
    ]);

    const switched = buildIssueUpdateEvents(
      {
        ...baseSnapshot,
        project: { id: PROJ_1, name: "Wdrożenie Q1" },
        milestone: { id: MILE_1, name: "MVP", projectId: PROJ_1 },
      },
      {
        ...baseSnapshot,
        project: { id: PROJ_2, name: "Wdrożenie Q2" },
        milestone: null,
      },
    );
    expect(switched).toEqual([
      {
        type: "PROJECT_CHANGED",
        before: { id: PROJ_1, name: "Wdrożenie Q1" },
        after: { id: PROJ_2, name: "Wdrożenie Q2" },
      },
      {
        type: "MILESTONE_CHANGED",
        before: { id: MILE_1, name: "MVP", projectId: PROJ_1 },
        after: null,
      },
    ]);
  });

  it("redaguje PROJECT_CHANGED i MILESTONE_CHANGED dla niedostępnych projektów i formatuje teksty", () => {
    const projectEvent: IssueEvent = {
      id: "e-1",
      organizationId: "org-1",
      teamId: TEAM_A,
      issueId: "i-1",
      actorAccountId: ACTOR_ID,
      actorName: "Anna Nowak",
      type: "PROJECT_CHANGED",
      before: { id: PROJ_1, name: "Tajny projekt" },
      after: { id: PROJ_2, name: "Jawny projekt" },
      createdAt: "2026-12-06T12:00:00.000Z",
    };

    const redacted = redactIssueEvent(projectEvent, [TEAM_A], {
      projectBeforeReadable: false,
      projectAfterReadable: true,
    });
    expect(redacted.before).toEqual({ id: null, name: null, redacted: true });
    expect(redacted.after).toEqual({ id: PROJ_2, name: "Jawny projekt" });

    expect(formatIssueEventText(redacted, new Map())).toBe("Anna Nowak przypisuje projekt Jawny projekt");

    const redactedAfter = redactIssueEvent(projectEvent, [TEAM_A], {
      projectBeforeReadable: true,
      projectAfterReadable: false,
    });
    expect(formatIssueEventText(redactedAfter, new Map())).toBe("Anna Nowak przypisuje projekt (projekt niedostępny)");

    const milestoneEvent: IssueEvent = {
      ...projectEvent,
      id: "e-2",
      type: "MILESTONE_CHANGED",
      before: { id: MILE_1, name: "Etap 1", projectId: PROJ_1 },
      after: { id: MILE_2, name: "Etap 2", projectId: PROJ_2 },
    };
    expect(formatIssueEventText(milestoneEvent, new Map())).toBe("Anna Nowak ustawia kamień milowy Etap 2");

    const redactedMilestone = redactIssueEvent(milestoneEvent, [TEAM_A], {
      milestoneBeforeReadable: false,
      milestoneAfterReadable: false,
    });
    expect(redactedMilestone.before).toEqual({ id: null, name: null, redacted: true });
    expect(redactedMilestone.after).toEqual({ id: null, name: null, redacted: true });
    expect("projectId" in (redactedMilestone.before ?? {})).toBe(false);
    expect("projectId" in (redactedMilestone.after ?? {})).toBe(false);
    expect(formatIssueEventText(redactedMilestone, new Map())).toBe(
      "Anna Nowak ustawia kamień milowy (kamień milowy niedostępny)",
    );

    // Fail-closed: brak flag w refs lub brak refs dla ograniczonego zasięgu również redaguje projekt i kamień
    const failClosedProject = redactIssueEvent(projectEvent, [TEAM_A]);
    expect(failClosedProject.before).toEqual({ id: null, name: null, redacted: true });
    expect(failClosedProject.after).toEqual({ id: null, name: null, redacted: true });

    const failClosedMilestone = redactIssueEvent(milestoneEvent, [TEAM_A], {});
    expect(failClosedMilestone.before).toEqual({ id: null, name: null, redacted: true });
    expect(failClosedMilestone.after).toEqual({ id: null, name: null, redacted: true });
    expect("projectId" in (failClosedMilestone.before ?? {})).toBe(false);

    // Pełny zasięg ("ALL") pozostawia zdarzenie bez redakcji
    expect(redactIssueEvent(milestoneEvent, "ALL")).toEqual(milestoneEvent);
  });
});
