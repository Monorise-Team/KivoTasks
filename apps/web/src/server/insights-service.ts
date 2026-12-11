import "server-only";
import { IssueInsightsQuery, type IssueInsights, type ProgressHistory } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getCycle } from "./cycles-service";
import {
  buildMembershipProgress,
  daysBetween,
  insightsWeekStarts,
  startOfDay,
  weeklyProgressDates,
} from "./insights-helpers";
import { prismaInsightsStore, type IssueInsightsStoreParams } from "./insights-store-prisma";
import { resolveOrganizationToday } from "./organization-time-zone";
import { resolveReadableIssueScope } from "./permissions";
import { getProject } from "./projects-service";
import { toWallClock } from "./sla-helpers";

function queryRecord(searchParams: URLSearchParams): Record<string, string> {
  return Object.fromEntries(searchParams.entries());
}

/**
 * `GET /api/v1/insights`: statystyki zadań z tymi samymi filtrami co lista (etap 4d). Widoczność jak na liście:
 * zespoły z `issues.read` albo `issues.write` i udostępnione projekty; zespół spoza zasięgu daje `404`.
 */
export async function getIssueInsights(caller: Caller, searchParams: URLSearchParams): Promise<IssueInsights> {
  const { readScope } = await resolveReadableIssueScope(caller);
  const parsed = IssueInsightsQuery.parse(queryRecord(searchParams));
  if (parsed.teamId && readScope.teams !== "ALL" && !readScope.teams.includes(parsed.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }

  const { today, timeZone } = await resolveOrganizationToday(caller.organizationId, { mode: "lenient" });
  const weekStarts = insightsWeekStarts(today, parsed.weeks);
  const params: IssueInsightsStoreParams = {
    readScope,
    teamId: parsed.teamId,
    assignee:
      parsed.assignee === undefined
        ? undefined
        : parsed.assignee === "none"
          ? { type: "none" }
          : { type: "account", accountId: parsed.assignee === "me" ? caller.accountId : parsed.assignee },
    labelId: parsed.labelId,
    priority: parsed.priority,
    projectId:
      parsed.projectId === undefined
        ? undefined
        : parsed.projectId === "none"
          ? { type: "none" }
          : { type: "project", projectId: parsed.projectId },
    cycleId:
      parsed.cycleId === undefined
        ? undefined
        : parsed.cycleId === "none"
          ? { type: "none" }
          : { type: "cycle", cycleId: parsed.cycleId },
    from: startOfDay(weekStarts[0]!, timeZone),
    timeZone,
  };

  const stored = await prismaInsightsStore.getIssueInsights(caller, params);
  return {
    range: { from: weekStarts[0]!, to: today, weeks: parsed.weeks, timeZone },
    open: stored.open,
    weekly: weekStarts.map((weekStart) => ({
      weekStart,
      created: stored.weekly.created.get(weekStart) ?? 0,
      completed: stored.weekly.completed.get(weekStart) ?? 0,
      canceled: stored.weekly.canceled.get(weekStart) ?? 0,
    })),
    cycleTime: stored.cycleTime,
    leadTime: stored.leadTime,
  };
}

/**
 * `GET /api/v1/cycles/{cycleId}/progress`: zakres i ukończone zadania cyklu dzień po dniu, od startu do końca cyklu
 * albo do dziś. Dostęp jak do samego cyklu (`issues.read` lub `issues.write` w zespole, inaczej `404`).
 */
export async function getCycleProgress(caller: Caller, cycleId: string): Promise<ProgressHistory> {
  const cycle = await getCycle(caller, cycleId);
  const { readScope } = await resolveReadableIssueScope(caller);
  const { today, timeZone } = await resolveOrganizationToday(caller.organizationId, { mode: "lenient" });
  const dates = daysBetween(cycle.startsOn, cycle.endsOn < today ? cycle.endsOn : today);
  if (dates.length === 0) return { interval: "day", timeZone, points: [] };

  const history = await prismaInsightsStore.getMembershipHistory(caller, {
    kind: "cycle",
    targetId: cycle.id,
    readScope,
  });
  return {
    interval: "day",
    timeZone,
    points: buildMembershipProgress({ targetId: cycle.id, ...history, dates, timeZone }),
  };
}

/**
 * `GET /api/v1/projects/{projectId}/progress`: zakres i ukończone zadania projektu na koniec każdego tygodnia, od daty
 * startu (albo utworzenia) do zamknięcia projektu albo do dziś, najwyżej rok. Dostęp jak do projektu (`404`).
 */
export async function getProjectProgress(caller: Caller, projectId: string): Promise<ProgressHistory> {
  const project = await getProject(caller, projectId);
  const { readScope } = await resolveReadableIssueScope(caller);
  const { today, timeZone } = await resolveOrganizationToday(caller.organizationId, { mode: "lenient" });

  const closedAt = project.completedAt ?? project.canceledAt;
  const end = closedAt ? toWallClock(new Date(closedAt), timeZone).date : today;
  const start = project.startDate ?? toWallClock(new Date(project.createdAt), timeZone).date;
  const last = end < today ? end : today;
  const dates = weeklyProgressDates(start < last ? start : last, last);
  if (dates.length === 0) return { interval: "week", timeZone, points: [] };

  const history = await prismaInsightsStore.getMembershipHistory(caller, {
    kind: "project",
    targetId: project.id,
    readScope,
  });
  return {
    interval: "week",
    timeZone,
    points: buildMembershipProgress({ targetId: project.id, ...history, dates, timeZone }),
  };
}
