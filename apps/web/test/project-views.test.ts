import type {
  Capabilities,
  IssueListItem,
  ProjectDetail,
  ProjectMilestone,
  ProjectSummary,
  TeamMember,
} from "@kivotasks/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ProjectBadge,
  ProjectHealthBadge,
  ProjectProgressDisplay,
  ProjectStatusBadge,
} from "@/app/app/components/IssueBadges";
import {
  DEFAULT_PROJECT_LIST_FILTERS,
  NO_MILESTONE_GROUP_KEY,
  NO_MILESTONE_GROUP_LABEL,
  PROJECT_HEALTH_LABELS,
  PROJECT_STATUS_LABELS,
  canEditProjectSummary,
  filterAssignableProjectsForTeam,
  flattenMilestoneIssueGroups,
  formatGuestValidUntil,
  formatProjectDate,
  formatProjectHealthLabel,
  formatProjectProgressCount,
  formatProjectProgressLabel,
  formatProjectProgressPercent,
  formatProjectStatusLabel,
  groupIssuesByMilestone,
  guestValidUntilDateToIso,
  hasActiveProjectFilters,
  isGuestIssueView,
  isProjectGuest,
  mergeTeamMembers,
  parseProjectListFilters,
  resolveProjectPermissions,
  resolveProjectSelectionChange,
  serializeProjectListFilters,
  toApiProjectListQuery,
  validateMilestoneForm,
  validateProjectDates,
  validateProjectForm,
} from "@/app/app/project-ui";

const ORG_ID = "01950000-0000-7000-8000-000000000001";
const TEAM_MAG_ID = "01950000-0000-7000-8000-000000000010";
const TEAM_LOG_ID = "01950000-0000-7000-8000-000000000011";
const TEAM_HR_ID = "01950000-0000-7000-8000-000000000012";
const PROJECT_ID = "01950000-0000-7000-8000-000000000201";
const ANNA_ID = "01950000-0000-7000-8000-000000000301";
const JAN_ID = "01950000-0000-7000-8000-000000000302";
const OLA_ID = "01950000-0000-7000-8000-000000000303";

function makeMilestone(overrides: {
  id: string;
  name: string;
  sortOrder: number;
  targetDate?: string | null;
}): ProjectMilestone {
  return {
    id: overrides.id,
    projectId: PROJECT_ID,
    name: overrides.name,
    description: null,
    targetDate: overrides.targetDate ?? null,
    sortOrder: overrides.sortOrder,
    progress: { total: 5, completed: 2, canceled: 0, percent: 40 },
  };
}

function makeIssue(overrides: {
  id: string;
  number: number;
  title: string;
  milestone?: { id: string; name: string } | null;
}): IssueListItem {
  return {
    id: overrides.id,
    organizationId: ORG_ID,
    teamId: TEAM_MAG_ID,
    identifier: `MAG-${overrides.number}`,
    number: overrides.number,
    title: overrides.title,
    stateId: "01950000-0000-7000-8000-000000000103",
    state: {
      id: "01950000-0000-7000-8000-000000000103",
      name: "W toku",
      category: "STARTED",
      color: "yellow",
      position: 2,
    },
    priority: 2,
    assigneeAccountId: null,
    creatorAccountId: ANNA_ID,
    requesterAccountId: null,
    dueDate: null,
    estimate: null,
    parentId: null,
    project: { id: PROJECT_ID, name: "Nowy magazyn w Gdańsku", color: "blue" },
    milestone: overrides.milestone ?? null,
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
  };
}

function makeProjectSummary(overrides: Partial<ProjectSummary> & { id: string; name: string }): ProjectSummary {
  return {
    color: "blue",
    status: "STARTED",
    lead: { accountId: ANNA_ID, name: "Anna Nowak" },
    teams: [
      { id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" },
      { id: TEAM_LOG_ID, key: "LOG", name: "Logistyka" },
    ],
    startDate: "2026-01-10",
    targetDate: "2026-03-31",
    startedAt: "2026-01-10T08:00:00.000Z",
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    sortOrder: 1000,
    progress: { total: 10, completed: 4, canceled: 0, percent: 40 },
    viewerAccess: "TEAM",
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-12-06T09:00:00.000Z",
    ...overrides,
  };
}

function makeProjectDetail(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    ...makeProjectSummary({ id: PROJECT_ID, name: "Nowy magazyn w Gdańsku" }),
    description: "Uruchomienie nowego magazynu firmy Acme.",
    members: [
      { accountId: ANNA_ID, name: "Anna Nowak" },
      { accountId: JAN_ID, name: "Jan Kowalski" },
    ],
    milestones: [],
    latestUpdate: null,
    creatorAccountId: ANNA_ID,
    canManageGuests: false,
    ...overrides,
  };
}

describe("etykiety, formatowanie postępu, dat i walidacja projektów", () => {
  it("udostępnia polskie etykiety statusów i kondycji zgodne z wymaganiami etapu 3b", () => {
    expect(PROJECT_STATUS_LABELS).toEqual({
      BACKLOG: "Zaległe",
      PLANNED: "Zaplanowany",
      STARTED: "W toku",
      PAUSED: "Wstrzymany",
      COMPLETED: "Ukończony",
      CANCELED: "Anulowany",
    });
    expect(formatProjectStatusLabel("STARTED")).toBe("W toku");

    expect(PROJECT_HEALTH_LABELS).toEqual({
      ON_TRACK: "Zgodnie z planem",
      AT_RISK: "Zagrożony",
      OFF_TRACK: "Poza planem",
    });
    expect(formatProjectHealthLabel("ON_TRACK")).toBe("Zgodnie z planem");
  });

  it("formatuje postęp projektu oraz krótkie daty projektów", () => {
    const progress40 = { total: 12, completed: 4, canceled: 2, percent: 40 };
    expect(formatProjectProgressPercent(progress40)).toBe("40%");
    expect(formatProjectProgressCount(progress40)).toBe("4/10");
    expect(formatProjectProgressLabel(progress40)).toBe("Postęp: 40%, ukończono 4 z 10 zadań");

    const emptyProgress = { total: 0, completed: 0, canceled: 0, percent: 0 };
    expect(formatProjectProgressPercent(emptyProgress)).toBe("0%");
    expect(formatProjectProgressCount(emptyProgress)).toBe("Brak zadań");
    expect(formatProjectProgressLabel(emptyProgress)).toBe("Postęp: 0%, brak aktywnych zadań");

    expect(formatProjectDate("2026-03-31", "2026-12-06")).toBe("31.03");
    expect(formatProjectDate("2027-03-31", "2026-12-06")).toBe("31.03.2027");
  });

  it("waliduje formularze projektu i kamienia milowego z komunikatami po polsku", () => {
    expect(validateProjectDates("2026-03-01", "2026-03-31")).toBeNull();
    expect(validateProjectDates("2026-04-01", "2026-03-31")).toBe(
      "Data docelowa nie może być wcześniejsza niż data rozpoczęcia.",
    );

    const invalidProject = validateProjectForm({
      name: "   ",
      description: "",
      teamIds: [],
      startDate: "2026-05-01",
      targetDate: "2026-04-01",
    });
    expect(invalidProject.name).toBeTruthy();
    expect(invalidProject.teamIds).toBeTruthy();
    expect(invalidProject.targetDate).toBeTruthy();

    const validProject = validateProjectForm({
      name: "Nowy magazyn w Gdańsku",
      description: "Zakres prac",
      teamIds: [TEAM_MAG_ID],
      startDate: "2026-01-10",
      targetDate: "2026-03-31",
    });
    expect(validProject).toEqual({});

    expect(validateMilestoneForm({ name: "", description: "" }).name).toBeTruthy();
    expect(validateMilestoneForm({ name: "Odbiór budynku", description: "Protokół" })).toEqual({});
  });
});

describe("filtry listy projektów w URL", () => {
  it("parsuje, serializuje i buduje zapytanie API oraz odrzuca niepoprawne parametry", () => {
    const serialized = serializeProjectListFilters({
      status: "STARTED",
      teamId: TEAM_MAG_ID,
      includeArchived: true,
      sharedWithMe: false,
    });
    const parsed = parseProjectListFilters(new URLSearchParams(serialized));
    expect(parsed).toEqual({
      status: "STARTED",
      teamId: TEAM_MAG_ID,
      includeArchived: true,
      sharedWithMe: false,
    });
    expect(hasActiveProjectFilters(parsed)).toBe(true);
    expect(toApiProjectListQuery(parsed)).toEqual({
      status: "STARTED",
      teamId: TEAM_MAG_ID,
      includeArchived: true,
    });

    const sharedSerialized = serializeProjectListFilters({
      ...DEFAULT_PROJECT_LIST_FILTERS,
      sharedWithMe: true,
    });
    expect(sharedSerialized).toBe("shared=me");
    const sharedParsed = parseProjectListFilters(new URLSearchParams(sharedSerialized));
    expect(sharedParsed.sharedWithMe).toBe(true);
    expect(hasActiveProjectFilters(sharedParsed)).toBe(false);
    expect(toApiProjectListQuery(sharedParsed)).toEqual({ sharedWithMe: true });

    const dirty = parseProjectListFilters(
      new URLSearchParams("status=UNKNOWN&teamId=not-a-uuid&includeArchived=no&shared=other"),
    );
    expect(dirty).toEqual(DEFAULT_PROJECT_LIST_FILTERS);
    expect(hasActiveProjectFilters(dirty)).toBe(false);
  });
});

describe("grupowanie zadań projektu według kamieni milowych", () => {
  it("układa grupy według sortOrder kamieni milowych i umieszcza „Bez kamienia” na końcu", () => {
    const ms2 = makeMilestone({ id: "ms-2", name: "Odbiór budynku", sortOrder: 2000 });
    const ms1 = makeMilestone({ id: "ms-1", name: "Projekt techniczny", sortOrder: 1000 });
    const ms3 = makeMilestone({ id: "ms-3", name: "Otwarcie", sortOrder: 3000 });

    const issueNone = makeIssue({ id: "i-none", number: 1, title: "Zadanie bez kamienia", milestone: null });
    const issueMs2A = makeIssue({
      id: "i-ms2-a",
      number: 2,
      title: "Odbiór 1",
      milestone: { id: ms2.id, name: ms2.name },
    });
    const issueMs1 = makeIssue({
      id: "i-ms1",
      number: 3,
      title: "Projekt 1",
      milestone: { id: ms1.id, name: ms1.name },
    });
    const issueMs2B = makeIssue({
      id: "i-ms2-b",
      number: 4,
      title: "Odbiór 2",
      milestone: { id: ms2.id, name: ms2.name },
    });

    const groups = groupIssuesByMilestone([issueNone, issueMs2A, issueMs1, issueMs2B], [ms2, ms3, ms1]);

    expect(groups.map((group) => group.label)).toEqual([
      "Projekt techniczny",
      "Odbiór budynku",
      NO_MILESTONE_GROUP_LABEL,
    ]);
    expect(groups[1]?.issues.map((item) => item.id)).toEqual(["i-ms2-a", "i-ms2-b"]);
    expect(groups[2]?.key).toBe(NO_MILESTONE_GROUP_KEY);
    expect(groups[2]?.milestoneId).toBeNull();

    expect(flattenMilestoneIssueGroups(groups).map((item) => item.id)).toEqual([
      "i-ms1",
      "i-ms2-a",
      "i-ms2-b",
      "i-none",
    ]);

    const withEmpty = groupIssuesByMilestone([issueMs1], [ms2, ms1], { includeEmptyMilestones: true });
    expect(withEmpty.map((group) => group.label)).toEqual([
      "Projekt techniczny",
      "Odbiór budynku",
      NO_MILESTONE_GROUP_LABEL,
    ]);
  });
});

describe("wybór projektu i kamienia milowego na zadaniu", () => {
  it("filtruje wyłącznie niezarchiwizowane projekty obejmujące zespół zadania", () => {
    const activeMagLog = makeProjectSummary({
      id: "p-1",
      name: "Nowy magazyn w Gdańsku",
      sortOrder: 2000,
      teams: [
        { id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" },
        { id: TEAM_LOG_ID, key: "LOG", name: "Logistyka" },
      ],
    });
    const activeMagFirst = makeProjectSummary({
      id: "p-2",
      name: "Inwentaryzacja roczna",
      sortOrder: 1000,
      teams: [{ id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" }],
    });
    const archivedMag = makeProjectSummary({
      id: "p-3",
      name: "Stary magazyn",
      archivedAt: "2026-10-01T10:00:00.000Z",
      teams: [{ id: TEAM_MAG_ID, key: "MAG", name: "Magazyn" }],
    });
    const otherTeam = makeProjectSummary({
      id: "p-4",
      name: "Rekrutacja jesień",
      teams: [{ id: TEAM_HR_ID, key: "HR", name: "Kadry" }],
    });

    const filtered = filterAssignableProjectsForTeam(
      [activeMagLog, archivedMag, otherTeam, activeMagFirst],
      TEAM_MAG_ID,
    );
    expect(filtered.map((project) => project.id)).toEqual(["p-2", "p-1"]);
    expect(filterAssignableProjectsForTeam([activeMagLog], TEAM_HR_ID)).toEqual([]);
  });

  it("czyści kamień milowy przy każdej zmianie lub odpięciu projektu", () => {
    expect(resolveProjectSelectionChange("p-1", "p-2", "ms-1")).toEqual({
      projectId: "p-2",
      projectMilestoneId: null,
      changed: true,
    });
    expect(resolveProjectSelectionChange("p-1", null, "ms-1")).toEqual({
      projectId: null,
      projectMilestoneId: null,
      changed: true,
    });
    expect(resolveProjectSelectionChange("p-1", "p-1", "ms-1")).toEqual({
      projectId: "p-1",
      projectMilestoneId: "ms-1",
      changed: false,
    });
  });
});

describe("uprawnienia projektu i scalanie członków zespołów", () => {
  const baseCaps: Capabilities = {
    hasProductAccess: true,
    readIssues: true,
    writeIssues: true,
    commentIssues: true,
    manageTeams: false,
    createTeams: false,
    manageProjects: false,
    manageInitiatives: false,
    manageIntegrations: false,
  };

  it("odzwierciedla reguły edycji dla gościa, członka, prowadzącego, menedżera i projektu w archiwum", () => {
    const activeProject = makeProjectDetail();

    // Osoba z samym podglądem (nie członek, nie prowadzący, bez manageProjects)
    const viewerPerms = resolveProjectPermissions(activeProject, OLA_ID, baseCaps);
    expect(viewerPerms.canEditProperties).toBe(false);
    expect(viewerPerms.canManageMembers).toBe(false);
    expect(viewerPerms.canManageMilestones).toBe(false);
    expect(viewerPerms.canManageTeams).toBe(false);
    expect(viewerPerms.canPostUpdate).toBe(false);

    // Członek projektu może tylko dodawać i edytować/usuwać własne aktualizacje
    const memberPerms = resolveProjectPermissions(activeProject, JAN_ID, baseCaps);
    expect(memberPerms.canEditProperties).toBe(false);
    expect(memberPerms.canPostUpdate).toBe(true);
    expect(memberPerms.canEditUpdate(JAN_ID)).toBe(true);
    expect(memberPerms.canEditUpdate(ANNA_ID)).toBe(false);
    expect(memberPerms.canDeleteUpdate(JAN_ID)).toBe(true);
    expect(memberPerms.canDeleteUpdate(ANNA_ID)).toBe(false);

    // Osoba prowadząca może edytować właściwości, członków i kamienie, ale nie zespoły ani archiwum
    const leadPerms = resolveProjectPermissions(activeProject, ANNA_ID, baseCaps);
    expect(leadPerms.canEditProperties).toBe(true);
    expect(leadPerms.canManageMembers).toBe(true);
    expect(leadPerms.canManageMilestones).toBe(true);
    expect(leadPerms.canManageTeams).toBe(false);
    expect(leadPerms.canArchive).toBe(false);
    expect(leadPerms.canPostUpdate).toBe(true);

    // Osoba z projects.manage może zarządzać zespołami, archiwum i usuwać cudze aktualizacje, ale nie edytować cudzych
    const managerPerms = resolveProjectPermissions(activeProject, OLA_ID, { ...baseCaps, manageProjects: true });
    expect(managerPerms.canEditProperties).toBe(true);
    expect(managerPerms.canManageTeams).toBe(true);
    expect(managerPerms.canArchive).toBe(true);
    expect(managerPerms.canUnarchive).toBe(false);
    expect(managerPerms.canEditUpdate(ANNA_ID)).toBe(false);
    expect(managerPerms.canDeleteUpdate(ANNA_ID)).toBe(true);

    // Zarchiwizowany projekt jest tylko do odczytu poza akcją Przywróć dla menedżera
    const archivedProject = makeProjectDetail({ archivedAt: "2026-12-05T12:00:00.000Z" });
    const archivedLead = resolveProjectPermissions(archivedProject, ANNA_ID, baseCaps);
    expect(archivedLead.canEditProperties).toBe(false);
    expect(archivedLead.canPostUpdate).toBe(false);
    expect(archivedLead.canUnarchive).toBe(false);

    const archivedManager = resolveProjectPermissions(archivedProject, OLA_ID, { ...baseCaps, manageProjects: true });
    expect(archivedManager.canEditProperties).toBe(false);
    expect(archivedManager.canArchive).toBe(false);
    expect(archivedManager.canUnarchive).toBe(true);
  });

  it("blokuje wszystkie akcje edycji i udostępniania dla gościa projektu oraz formatuje termin dostępu", () => {
    const guestProject = makeProjectDetail({
      viewerAccess: "GUEST",
      canManageGuests: false,
    });
    const managerCaps: Capabilities = { ...baseCaps, manageProjects: true };

    expect(isProjectGuest(guestProject)).toBe(true);
    expect(isGuestIssueView({ viewerAccess: "GUEST" })).toBe(true);
    expect(isGuestIssueView({ viewerAccess: "TEAM" })).toBe(false);
    expect(canEditProjectSummary(guestProject, ANNA_ID, managerCaps)).toBe(false);

    const guestPerms = resolveProjectPermissions(guestProject, ANNA_ID, managerCaps);
    expect(guestPerms.isGuest).toBe(true);
    expect(guestPerms.canViewGuests).toBe(false);
    expect(guestPerms.canManageGuests).toBe(false);
    expect(guestPerms.canEditProperties).toBe(false);
    expect(guestPerms.canManageMembers).toBe(false);
    expect(guestPerms.canManageMilestones).toBe(false);
    expect(guestPerms.canManageTeams).toBe(false);
    expect(guestPerms.canArchive).toBe(false);
    expect(guestPerms.canPostUpdate).toBe(false);
    expect(guestPerms.canEditUpdate(ANNA_ID)).toBe(false);
    expect(guestPerms.canDeleteUpdate(ANNA_ID)).toBe(false);

    const teamProjectWithShare = makeProjectDetail({ viewerAccess: "TEAM", canManageGuests: true });
    const teamPerms = resolveProjectPermissions(teamProjectWithShare, OLA_ID, managerCaps);
    expect(teamPerms.canViewGuests).toBe(true);
    expect(teamPerms.canManageGuests).toBe(true);

    expect(formatGuestValidUntil(null)).toBe("bez terminu");
    expect(formatGuestValidUntil("2027-03-31T23:59:59.000Z")).toBe("do 31.03.2027");
    expect(guestValidUntilDateToIso("2027-03-31")).toBe("2027-03-31T23:59:59.000Z");
    expect(guestValidUntilDateToIso("")).toBeNull();
    expect(guestValidUntilDateToIso("2027-02-30")).toBeNull();
  });

  it("scala członków wielu zespołów bez duplikatów i zachowuje nieobecności", () => {
    const annaA: TeamMember = {
      accountId: ANNA_ID,
      employeeId: "emp-1",
      firstName: "Anna",
      lastName: "Nowak",
      absence: null,
    };
    const annaB: TeamMember = {
      accountId: ANNA_ID.toUpperCase(),
      employeeId: "emp-1",
      firstName: "Anna",
      lastName: "Nowak",
      absence: { startDate: "2026-12-07", endDate: "2026-12-11" },
    };
    const jan: TeamMember = {
      accountId: JAN_ID,
      employeeId: "emp-2",
      firstName: "Jan",
      lastName: "Kowalski",
      absence: null,
    };

    const merged = mergeTeamMembers([[jan, annaA], [annaB]]);
    expect(merged).toHaveLength(2);
    expect(merged.map((m) => `${m.firstName} ${m.lastName}`)).toEqual(["Anna Nowak", "Jan Kowalski"]);
    expect(merged[0]?.absence).toEqual({ startDate: "2026-12-07", endDate: "2026-12-11" });
  });
});

describe("renderowanie odznak i paska postępu projektów", () => {
  it("renderuje odznakę projektu, status, kondycję oraz pasek postępu z procentem", () => {
    const badgeHtml = renderToStaticMarkup(
      createElement(ProjectBadge, { project: { name: "Nowy magazyn w Gdańsku", color: "blue" } }),
    );
    expect(badgeHtml).toContain("Nowy magazyn w Gdańsku");

    const statusHtml = renderToStaticMarkup(createElement(ProjectStatusBadge, { status: "STARTED" }));
    expect(statusHtml).toContain("W toku");

    const healthHtml = renderToStaticMarkup(createElement(ProjectHealthBadge, { health: "ON_TRACK" }));
    expect(healthHtml).toContain("Zgodnie z planem");

    const progressHtml = renderToStaticMarkup(
      createElement(ProjectProgressDisplay, {
        progress: { total: 10, completed: 4, canceled: 0, percent: 40 },
        showCounts: true,
      }),
    );
    expect(progressHtml).toContain("40%");
    expect(progressHtml).toContain("4/10");
  });
});
