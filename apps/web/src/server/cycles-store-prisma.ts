import "server-only";
import type {
  Cycle,
  CycleListStatus,
  PaginatedResult,
  TeamCycleSettings,
  UpdateTeamCycleSettingsInput,
  WorkflowStateCategory,
} from "@kivotasks/contracts";
import { Prisma, uuidv7, withUser, type Actor, type Tx } from "@kivotasks/db";
import {
  addCalendarDays,
  computeCycleEndsOn,
  computeCycleStatus,
  computeNextCycleRange,
  encodeCompletedCycleCursor,
  firstStartOnOrAfter,
  resolveCycleProgress,
  type CompletedCycleCursorPayload,
} from "./cycle-helpers";
import { getDb } from "./db";
import { parseDateOnly } from "./issue-helpers";
import type { ProjectIssueCounts } from "./project-helpers";

interface CycleEventRef {
  readonly id: string;
  readonly number: number;
  readonly name: string | null;
}

interface PendingCycleChangedEvent {
  readonly organizationId: string;
  readonly teamId: string;
  readonly issueId: string;
  readonly actorAccountId: string | null;
  readonly before: CycleEventRef | null;
  readonly after: CycleEventRef | null;
  readonly createdAt: Date;
}

interface RawCycleRow {
  id: string;
  teamId: string;
  number: number;
  name: string | null;
  startsOn: Date;
  endsOn: Date;
  completedAt: Date | null;
  issueCountAtClose: number | null;
  completedCountAtClose: number | null;
  canceledCountAtClose: number | null;
  rolledOverCount: number | null;
}

export interface SyncTeamCyclesParams {
  readonly organizationId: string;
  readonly teamId: string;
  readonly today: string;
  readonly now: Date;
}

export interface SyncTeamCyclesResult {
  readonly createdCount: number;
  readonly closedCount: number;
  readonly rolledOverCount: number;
}

export interface ListTeamCyclesStoreParams {
  readonly teamId: string;
  readonly status: CycleListStatus;
  readonly today: string;
  readonly limit: number;
  readonly cursor?: CompletedCycleCursorPayload;
}

function formatRequiredDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Transakcyjna blokada doradcza serializująca synchronizację i zmianę ustawień cykli zespołu (`EXCLUSIVE`)
 * z przypisywaniem zadań do cykli (`SHARE`). Kolejność blokad: `issue_hierarchy -> project_issues -> kivotasks:cycles -> cycles -> issues`.
 */
export async function lockTeamCycles(tx: Tx, teamId: string, mode: "SHARE" | "EXCLUSIVE"): Promise<void> {
  if (mode === "SHARE") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('kivotasks:cycles:' || ${teamId}::uuid::text, 0))`;
  } else {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('kivotasks:cycles:' || ${teamId}::uuid::text, 0))`;
  }
}

/** Blokada doradcza na firmę serializująca wpisy i usuwanie z tabeli `cycle_organizations`. */
async function lockCycleOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('kivotasks:cycle_org:' || ${organizationId}::uuid::text, 0))`;
}

async function insertCycleChangedEvents(tx: Tx, events: readonly PendingCycleChangedEvent[]): Promise<void> {
  if (events.length === 0) return;

  const ids: string[] = [];
  const orgIds: string[] = [];
  const teamIds: string[] = [];
  const issueIds: string[] = [];
  const actorIds: (string | null)[] = [];
  const befores: (string | null)[] = [];
  const afters: (string | null)[] = [];
  const createdAts: string[] = [];

  for (const event of events) {
    ids.push(uuidv7(event.createdAt.getTime()));
    orgIds.push(event.organizationId);
    teamIds.push(event.teamId);
    issueIds.push(event.issueId);
    actorIds.push(event.actorAccountId);
    befores.push(event.before === null ? null : JSON.stringify(event.before));
    afters.push(event.after === null ? null : JSON.stringify(event.after));
    createdAts.push(event.createdAt.toISOString());
  }

  await tx.$executeRaw`
    INSERT INTO "public"."issue_events"
      ("id", "organization_id", "team_id", "issue_id", "actor_account_id", "type", "before", "after", "created_at")
    SELECT u."id", u."organization_id", u."team_id", u."issue_id", u."actor_account_id",
           'CYCLE_CHANGED'::"public"."IssueEventType", u."before"::jsonb, u."after"::jsonb, u."created_at"
    FROM unnest(
      ${ids}::uuid[],
      ${orgIds}::uuid[],
      ${teamIds}::uuid[],
      ${issueIds}::uuid[],
      ${actorIds}::uuid[],
      ${befores}::text[],
      ${afters}::text[],
      ${createdAts}::timestamptz(3)[]
    ) AS u(
      "id", "organization_id", "team_id", "issue_id", "actor_account_id",
      "before", "after", "created_at"
    )
  `;
}

async function loadOpenCycleProgressMap(tx: Tx, cycleIds: readonly string[]): Promise<Map<string, ProjectIssueCounts>> {
  const result = new Map<string, ProjectIssueCounts>();
  if (cycleIds.length === 0) return result;

  const rows = await tx.$queryRaw<{ cycleId: string; total: number; completed: number; canceled: number }[]>`
    SELECT i."cycle_id"::text AS "cycleId",
           COUNT(*)::int AS "total",
           COUNT(*) FILTER (WHERE s."category" = 'COMPLETED'::"public"."WorkflowStateCategory")::int AS "completed",
           COUNT(*) FILTER (WHERE s."category" = 'CANCELED'::"public"."WorkflowStateCategory")::int AS "canceled"
    FROM "public"."issues" i
    JOIN "public"."workflow_states" s ON s."id" = i."state_id"
    WHERE i."cycle_id" = ANY(${[...cycleIds]}::uuid[])
      AND i."deleted_at" IS NULL
      AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
    GROUP BY i."cycle_id"
  `;

  for (const row of rows) {
    result.set(row.cycleId, { total: row.total, completed: row.completed, canceled: row.canceled });
  }
  return result;
}

function serializeCycle(row: RawCycleRow, today: string, liveCounts?: ProjectIssueCounts): Cycle {
  const startsOn = formatRequiredDateOnly(row.startsOn);
  const endsOn = formatRequiredDateOnly(row.endsOn);
  return {
    id: row.id,
    teamId: row.teamId,
    number: row.number,
    name: row.name,
    startsOn,
    endsOn,
    status: computeCycleStatus({ completedAt: row.completedAt, startsOn }, today),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    progress: resolveCycleProgress(row, liveCounts),
    rolledOverCount: row.rolledOverCount,
  };
}

/**
 * Odpina cykl od wszystkich zadań (również miękko usuniętych, ze względu na klucz obcy `ON DELETE RESTRICT`),
 * dopisuje zdarzenie `CYCLE_CHANGED` i aktualizuje `updated_at` dla aktywnych zadań, a następnie usuwa cykl.
 */
async function detachIssuesAndDeleteCycle(
  tx: Tx,
  params: {
    readonly organizationId: string;
    readonly teamId: string;
    readonly cycleId: string;
    readonly actorAccountId: string;
    readonly now: Date;
  },
): Promise<void> {
  const lockedRows = await tx.$queryRaw<{ id: string; number: number; name: string | null }[]>`
    SELECT "id"::text AS "id", "number", "name"
    FROM "public"."cycles"
    WHERE "id" = ${params.cycleId}::uuid AND "team_id" = ${params.teamId}::uuid
    FOR UPDATE
  `;
  const cycle = lockedRows[0];
  if (!cycle) return;

  const issues = await tx.$queryRaw<{ id: string; deletedAt: Date | null }[]>`
    SELECT "id"::text AS "id", "deleted_at" AS "deletedAt"
    FROM "public"."issues"
    WHERE "cycle_id" = ${cycle.id}::uuid AND "team_id" = ${params.teamId}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const activeIssueIds: string[] = [];
  const deletedIssueIds: string[] = [];
  for (const issue of issues) {
    if (issue.deletedAt === null) {
      activeIssueIds.push(issue.id);
    } else {
      deletedIssueIds.push(issue.id);
    }
  }

  if (activeIssueIds.length > 0) {
    await tx.$executeRaw`
      UPDATE "public"."issues"
      SET "cycle_id" = NULL,
          "updated_at" = ${params.now}
      WHERE "id" = ANY(${activeIssueIds}::uuid[])
    `;
    await insertCycleChangedEvents(
      tx,
      activeIssueIds.map((issueId) => ({
        organizationId: params.organizationId,
        teamId: params.teamId,
        issueId,
        actorAccountId: params.actorAccountId,
        before: { id: cycle.id, number: cycle.number, name: cycle.name },
        after: null,
        createdAt: params.now,
      })),
    );
  }

  if (deletedIssueIds.length > 0) {
    await tx.$executeRaw`
      UPDATE "public"."issues"
      SET "cycle_id" = NULL
      WHERE "id" = ANY(${deletedIssueIds}::uuid[])
    `;
  }

  await tx.cycle.delete({ where: { id: cycle.id } });
}

/**
 * Synchronizuje cykle zespołu wewnątrz transakcji z ustawionym kontekstem RLS firmy:
 * 1. Bierze blokadę doradczą zespołu `kivotasks:cycles:<teamId>` i sprawdza, czy cykle są włączone.
 * 2. Uzupełnia brakujące otwarte cykle (bieżący oraz `cycleUpcomingCount` przyszłych), bez pustych cykli w przeszłości.
 * 3. Zamyka zakończone otwarte cykle (`endsOn < today`) od najstarszego, zapisuje wynik i przenosi niedokończone
 *    zadania do bieżącego albo najbliższego przyszłego cyklu z wpisem systemowym (`actorAccountId = NULL`).
 *
 * Idempotentna: ponowne wywołanie dla tego samego dnia niczego nie zmienia.
 */
export async function syncTeamCycles(tx: Tx, params: SyncTeamCyclesParams): Promise<SyncTeamCyclesResult> {
  const { organizationId, teamId, today, now } = params;
  await lockTeamCycles(tx, teamId, "EXCLUSIVE");

  const team = await tx.team.findFirst({
    where: { id: teamId, archivedAt: null },
    select: {
      id: true,
      cyclesEnabled: true,
      cycleDurationWeeks: true,
      cycleStartWeekday: true,
      cycleUpcomingCount: true,
      nextCycleNumber: true,
    },
  });
  if (!team || !team.cyclesEnabled) {
    return { createdCount: 0, closedCount: 0, rolledOverCount: 0 };
  }

  const existingOpen = await tx.cycle.findMany({
    where: { teamId, completedAt: null },
    orderBy: [{ startsOn: "asc" }, { number: "asc" }],
    select: { id: true, number: true, name: true, startsOn: true, endsOn: true },
  });

  const openCycles = existingOpen.map((row) => ({
    id: row.id,
    number: row.number,
    name: row.name,
    startsOn: formatRequiredDateOnly(row.startsOn),
    endsOn: formatRequiredDateOnly(row.endsOn),
  }));

  // 1. Uzupełnij otwarte cykle (bieżący i przyszłe) zanim zamkniemy zakończone, żeby zawsze istniał cel przeniesienia
  let nextNumber = team.nextCycleNumber;
  let createdCount = 0;

  while (openCycles.filter((cycle) => cycle.startsOn > today).length < team.cycleUpcomingCount) {
    const last = openCycles[openCycles.length - 1] ?? null;
    const range = computeNextCycleRange({
      lastEndsOn: last ? last.endsOn : null,
      today,
      durationWeeks: team.cycleDurationWeeks,
      startWeekday: team.cycleStartWeekday,
    });
    const cycleId = uuidv7(now.getTime());
    const number = nextNumber;
    nextNumber += 1;

    await tx.cycle.create({
      data: {
        id: cycleId,
        organizationId,
        teamId,
        number,
        name: null,
        startsOn: parseDateOnly(range.startsOn),
        endsOn: parseDateOnly(range.endsOn),
        createdAt: now,
        updatedAt: now,
      },
    });

    openCycles.push({
      id: cycleId,
      number,
      name: null,
      startsOn: range.startsOn,
      endsOn: range.endsOn,
    });
    createdCount += 1;
  }

  if (createdCount > 0) {
    await tx.team.update({
      where: { id: teamId },
      data: { nextCycleNumber: nextNumber, updatedAt: now },
    });
  }

  // 2. Zamknij zakończone otwarte cykle (endsOn < today) od najstarszego
  const endedCycles = openCycles.filter((cycle) => cycle.endsOn < today);
  const remainingOpen = openCycles.filter((cycle) => cycle.endsOn >= today);
  const rawTargetCycle =
    remainingOpen.find((cycle) => cycle.startsOn <= today && today <= cycle.endsOn) ??
    remainingOpen.find((cycle) => cycle.startsOn > today) ??
    null;

  let targetCycle: CycleEventRef | null = null;
  if (endedCycles.length > 0 && rawTargetCycle) {
    const targetRows = await tx.$queryRaw<{ id: string; number: number; name: string | null }[]>`
      SELECT "id"::text AS "id", "number", "name"
      FROM "public"."cycles"
      WHERE "id" = ${rawTargetCycle.id}::uuid AND "team_id" = ${teamId}::uuid
      FOR SHARE
    `;
    targetCycle = targetRows[0] ?? {
      id: rawTargetCycle.id,
      number: rawTargetCycle.number,
      name: rawTargetCycle.name,
    };
  }

  let closedCount = 0;
  let rolledOverCount = 0;

  for (const ended of endedCycles) {
    const lockedRows = await tx.$queryRaw<
      { id: string; number: number; name: string | null; completedAt: Date | null }[]
    >`
      SELECT "id"::text AS "id", "number", "name", "completed_at" AS "completedAt"
      FROM "public"."cycles"
      WHERE "id" = ${ended.id}::uuid AND "team_id" = ${teamId}::uuid
      FOR UPDATE
    `;
    const locked = lockedRows[0];
    if (!locked || locked.completedAt !== null) continue;

    const issuesInCycle = await tx.$queryRaw<{ id: string; category: WorkflowStateCategory }[]>`
      SELECT i."id"::text AS "id", s."category"::text AS "category"
      FROM "public"."issues" i
      JOIN "public"."workflow_states" s ON s."id" = i."state_id"
      WHERE i."cycle_id" = ${locked.id}::uuid
        AND i."team_id" = ${teamId}::uuid
        AND i."deleted_at" IS NULL
        AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
      ORDER BY i."id" ASC
      FOR UPDATE OF i
    `;

    const total = issuesInCycle.length;
    let completed = 0;
    let canceled = 0;
    const unfinishedIds: string[] = [];

    for (const issue of issuesInCycle) {
      if (issue.category === "COMPLETED") {
        completed += 1;
      } else if (issue.category === "CANCELED") {
        canceled += 1;
      } else {
        unfinishedIds.push(issue.id);
      }
    }

    let movedCount = 0;
    if (unfinishedIds.length > 0 && targetCycle) {
      await tx.$executeRaw`
        UPDATE "public"."issues"
        SET "cycle_id" = ${targetCycle.id}::uuid,
            "updated_at" = ${now}
        WHERE "id" = ANY(${unfinishedIds}::uuid[])
      `;
      await insertCycleChangedEvents(
        tx,
        unfinishedIds.map((issueId) => ({
          organizationId,
          teamId,
          issueId,
          actorAccountId: null,
          before: { id: locked.id, number: locked.number, name: locked.name },
          after: { id: targetCycle.id, number: targetCycle.number, name: targetCycle.name },
          createdAt: now,
        })),
      );
      movedCount = unfinishedIds.length;
    }

    await tx.cycle.update({
      where: { id: locked.id },
      data: {
        completedAt: now,
        issueCountAtClose: total,
        completedCountAtClose: completed,
        canceledCountAtClose: canceled,
        rolledOverCount: movedCount,
        updatedAt: now,
      },
    });

    closedCount += 1;
    rolledOverCount += movedCount;
  }

  return { createdCount, closedCount, rolledOverCount };
}

export const prismaCyclesStore = {
  async getTeamCycleSettings(actor: Actor, teamId: string): Promise<TeamCycleSettings | null> {
    return withUser(getDb(), actor, async (tx) => {
      const team = await tx.team.findFirst({
        where: { id: teamId, archivedAt: null },
        select: {
          cyclesEnabled: true,
          cycleDurationWeeks: true,
          cycleStartWeekday: true,
          cycleUpcomingCount: true,
        },
      });
      if (!team) return null;
      return {
        enabled: team.cyclesEnabled,
        durationWeeks: team.cycleDurationWeeks,
        startWeekday: team.cycleStartWeekday,
        upcomingCount: team.cycleUpcomingCount,
      };
    });
  },

  async updateTeamCycleSettings(
    actor: Actor,
    teamId: string,
    input: UpdateTeamCycleSettingsInput,
    options: { readonly today: string; readonly now: Date },
  ): Promise<TeamCycleSettings | null> {
    const { today, now } = options;
    return withUser(getDb(), actor, async (tx) => {
      await lockTeamCycles(tx, teamId, "EXCLUSIVE");

      const team = await tx.team.findFirst({
        where: { id: teamId, archivedAt: null },
        select: {
          id: true,
          cyclesEnabled: true,
        },
      });
      if (!team) return null;

      const wasEnabled = team.cyclesEnabled;

      if (!wasEnabled && !input.enabled) {
        await tx.team.update({
          where: { id: teamId },
          data: {
            cycleDurationWeeks: input.durationWeeks,
            cycleStartWeekday: input.startWeekday,
            cycleUpcomingCount: input.upcomingCount,
            updatedAt: now,
          },
        });
      } else if (!wasEnabled && input.enabled) {
        await tx.team.update({
          where: { id: teamId },
          data: {
            cyclesEnabled: true,
            cycleDurationWeeks: input.durationWeeks,
            cycleStartWeekday: input.startWeekday,
            cycleUpcomingCount: input.upcomingCount,
            updatedAt: now,
          },
        });
        await lockCycleOrganization(tx, actor.organizationId);
        await tx.$executeRaw`
          INSERT INTO "public"."cycle_organizations" ("organization_id", "created_at")
          VALUES (${actor.organizationId}::uuid, ${now})
          ON CONFLICT ("organization_id") DO NOTHING
        `;
        await syncTeamCycles(tx, {
          organizationId: actor.organizationId,
          teamId,
          today,
          now,
        });
      } else if (wasEnabled && input.enabled) {
        await tx.team.update({
          where: { id: teamId },
          data: {
            cycleDurationWeeks: input.durationWeeks,
            cycleStartWeekday: input.startWeekday,
            cycleUpcomingCount: input.upcomingCount,
            updatedAt: now,
          },
        });

        const existingOpen = await tx.cycle.findMany({
          where: { teamId, completedAt: null },
          orderBy: [{ startsOn: "asc" }, { number: "asc" }],
          select: { id: true, number: true, name: true, startsOn: true, endsOn: true },
        });
        const openCycles = existingOpen.map((row) => ({
          id: row.id,
          number: row.number,
          name: row.name,
          startsOn: formatRequiredDateOnly(row.startsOn),
          endsOn: formatRequiredDateOnly(row.endsOn),
        }));

        // Bieżący otwarty cykl pokrywający dziś nie zmienia dat; jeśli trwa przerwa, liczymy od jutra
        const activeCurrent = openCycles.find((cycle) => cycle.startsOn <= today && today <= cycle.endsOn) ?? null;
        const upcoming = openCycles.filter((cycle) => cycle.startsOn > today);

        const keptUpcoming = upcoming.slice(0, input.upcomingCount);
        const surplusUpcoming = upcoming.slice(input.upcomingCount);

        for (const surplus of surplusUpcoming) {
          await detachIssuesAndDeleteCycle(tx, {
            organizationId: actor.organizationId,
            teamId,
            cycleId: surplus.id,
            actorAccountId: actor.accountId,
            now,
          });
        }

        let anchorAfter = activeCurrent ? addCalendarDays(activeCurrent.endsOn, 1) : addCalendarDays(today, 1);
        for (const cycle of keptUpcoming) {
          const nextStartsOn = firstStartOnOrAfter(anchorAfter, input.startWeekday);
          const nextEndsOn = computeCycleEndsOn(nextStartsOn, input.durationWeeks);
          if (nextStartsOn !== cycle.startsOn || nextEndsOn !== cycle.endsOn) {
            await tx.cycle.update({
              where: { id: cycle.id },
              data: {
                startsOn: parseDateOnly(nextStartsOn),
                endsOn: parseDateOnly(nextEndsOn),
                updatedAt: now,
              },
            });
          }
          anchorAfter = addCalendarDays(nextEndsOn, 1);
        }

        // Gdy zwiększono liczbę przyszłych cykli (albo istnieje zaległy cykl), synchronizacja uzupełnia stan
        await syncTeamCycles(tx, {
          organizationId: actor.organizationId,
          teamId,
          today,
          now,
        });
      } else {
        // Wyłączenie cykli (true -> false)
        const existingOpen = await tx.cycle.findMany({
          where: { teamId, completedAt: null },
          orderBy: [{ startsOn: "asc" }, { number: "asc" }],
          select: { id: true, number: true, name: true, startsOn: true, endsOn: true },
        });
        const openCycles = existingOpen.map((row) => ({
          id: row.id,
          number: row.number,
          name: row.name,
          startsOn: formatRequiredDateOnly(row.startsOn),
          endsOn: formatRequiredDateOnly(row.endsOn),
        }));

        const currentOrPast = openCycles.filter((cycle) => cycle.startsOn <= today);
        const upcoming = openCycles.filter((cycle) => cycle.startsOn > today);

        for (const cycle of currentOrPast) {
          const lockedRows = await tx.$queryRaw<
            { id: string; number: number; name: string | null; completedAt: Date | null }[]
          >`
            SELECT "id"::text AS "id", "number", "name", "completed_at" AS "completedAt"
            FROM "public"."cycles"
            WHERE "id" = ${cycle.id}::uuid AND "team_id" = ${teamId}::uuid
            FOR UPDATE
          `;
          const locked = lockedRows[0];
          if (!locked || locked.completedAt !== null) continue;

          const issuesInCycle = await tx.$queryRaw<{ id: string; category: WorkflowStateCategory }[]>`
            SELECT i."id"::text AS "id", s."category"::text AS "category"
            FROM "public"."issues" i
            JOIN "public"."workflow_states" s ON s."id" = i."state_id"
            WHERE i."cycle_id" = ${locked.id}::uuid
              AND i."team_id" = ${teamId}::uuid
              AND i."deleted_at" IS NULL
              AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
            ORDER BY i."id" ASC
            FOR UPDATE OF i
          `;

          const total = issuesInCycle.length;
          let completed = 0;
          let canceled = 0;
          const unfinishedIds: string[] = [];

          for (const issue of issuesInCycle) {
            if (issue.category === "COMPLETED") {
              completed += 1;
            } else if (issue.category === "CANCELED") {
              canceled += 1;
            } else {
              unfinishedIds.push(issue.id);
            }
          }

          if (unfinishedIds.length > 0) {
            await tx.$executeRaw`
              UPDATE "public"."issues"
              SET "cycle_id" = NULL,
                  "updated_at" = ${now}
              WHERE "id" = ANY(${unfinishedIds}::uuid[])
            `;
            await insertCycleChangedEvents(
              tx,
              unfinishedIds.map((issueId) => ({
                organizationId: actor.organizationId,
                teamId,
                issueId,
                actorAccountId: actor.accountId,
                before: { id: locked.id, number: locked.number, name: locked.name },
                after: null,
                createdAt: now,
              })),
            );
          }

          const finalEndsOn = cycle.endsOn > today ? today : cycle.endsOn;
          await tx.cycle.update({
            where: { id: locked.id },
            data: {
              endsOn: parseDateOnly(finalEndsOn),
              completedAt: now,
              issueCountAtClose: total,
              completedCountAtClose: completed,
              canceledCountAtClose: canceled,
              rolledOverCount: 0,
              updatedAt: now,
            },
          });
        }

        for (const cycle of upcoming) {
          await detachIssuesAndDeleteCycle(tx, {
            organizationId: actor.organizationId,
            teamId,
            cycleId: cycle.id,
            actorAccountId: actor.accountId,
            now,
          });
        }

        await tx.team.update({
          where: { id: teamId },
          data: {
            cyclesEnabled: false,
            cycleDurationWeeks: input.durationWeeks,
            cycleStartWeekday: input.startWeekday,
            cycleUpcomingCount: input.upcomingCount,
            updatedAt: now,
          },
        });

        await lockCycleOrganization(tx, actor.organizationId);
        // Liczymy również zarchiwizowane zespoły z `cyclesEnabled`, bo po przywróceniu z archiwum
        // firma nadal musi figurować w `cycle_organizations` (zadanie w tle pomija zarchiwizowane zespoły).
        const remainingEnabledTeams = await tx.team.count({
          where: { cyclesEnabled: true },
        });
        if (remainingEnabledTeams === 0) {
          await tx.$executeRaw`
            DELETE FROM "public"."cycle_organizations"
            WHERE "organization_id" = ${actor.organizationId}::uuid
          `;
        }
      }

      return {
        enabled: input.enabled,
        durationWeeks: input.durationWeeks,
        startWeekday: input.startWeekday,
        upcomingCount: input.upcomingCount,
      };
    });
  },

  async listTeamCycles(actor: Actor, params: ListTeamCyclesStoreParams): Promise<PaginatedResult<Cycle>> {
    return withUser(getDb(), actor, async (tx) => {
      if (params.status === "active") {
        const rows = await tx.cycle.findMany({
          where: { teamId: params.teamId, completedAt: null, team: { archivedAt: null } },
          orderBy: [{ startsOn: "asc" }, { number: "asc" }],
          select: {
            id: true,
            teamId: true,
            number: true,
            name: true,
            startsOn: true,
            endsOn: true,
            completedAt: true,
            issueCountAtClose: true,
            completedCountAtClose: true,
            canceledCountAtClose: true,
            rolledOverCount: true,
          },
        });
        const progressMap = await loadOpenCycleProgressMap(
          tx,
          rows.map((row) => row.id),
        );
        return {
          items: rows.map((row) => serializeCycle(row, params.today, progressMap.get(row.id))),
          nextCursor: null,
        };
      }

      const conditions: Prisma.Sql[] = [
        Prisma.sql`c."team_id" = ${params.teamId}::uuid`,
        Prisma.sql`c."completed_at" IS NOT NULL`,
        Prisma.sql`t."archived_at" IS NULL`,
      ];
      if (params.cursor) {
        const ts = new Date(params.cursor.c);
        conditions.push(
          Prisma.sql`(
            c."completed_at" < ${ts}
            OR (c."completed_at" = ${ts} AND c."number" < ${params.cursor.n})
            OR (c."completed_at" = ${ts} AND c."number" = ${params.cursor.n} AND c."id" < ${params.cursor.id}::uuid)
          )`,
        );
      }

      const whereSql = Prisma.join(conditions, " AND ");
      const take = params.limit + 1;

      const rows = await tx.$queryRaw<RawCycleRow[]>`
        SELECT c."id"::text AS "id",
               c."team_id"::text AS "teamId",
               c."number",
               c."name",
               c."starts_on" AS "startsOn",
               c."ends_on" AS "endsOn",
               c."completed_at" AS "completedAt",
               c."issue_count_at_close" AS "issueCountAtClose",
               c."completed_count_at_close" AS "completedCountAtClose",
               c."canceled_count_at_close" AS "canceledCountAtClose",
               c."rolled_over_count" AS "rolledOverCount"
        FROM "public"."cycles" c
        JOIN "public"."teams" t ON t."id" = c."team_id"
        WHERE ${whereSql}
        ORDER BY c."completed_at" DESC, c."number" DESC, c."id" DESC
        LIMIT ${take}
      `;

      const hasMore = rows.length > params.limit;
      const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
      const items = pageRows.map((row) => serializeCycle(row, params.today));
      const last = items[items.length - 1];
      const nextCursor =
        hasMore && last && last.completedAt
          ? encodeCompletedCycleCursor({ c: last.completedAt, n: last.number, id: last.id })
          : null;

      return { items, nextCursor };
    });
  },

  async findCycleLocationById(actor: Actor, cycleId: string): Promise<{ id: string; teamId: string } | null> {
    return withUser(getDb(), actor, async (tx) => {
      const row = await tx.cycle.findFirst({
        where: { id: cycleId, team: { archivedAt: null } },
        select: { id: true, teamId: true },
      });
      return row ?? null;
    });
  },

  async findCycleById(actor: Actor, cycleId: string, today: string): Promise<Cycle | null> {
    return withUser(getDb(), actor, async (tx) => {
      const row = await tx.cycle.findFirst({
        where: { id: cycleId, team: { archivedAt: null } },
        select: {
          id: true,
          teamId: true,
          number: true,
          name: true,
          startsOn: true,
          endsOn: true,
          completedAt: true,
          issueCountAtClose: true,
          completedCountAtClose: true,
          canceledCountAtClose: true,
          rolledOverCount: true,
        },
      });
      if (!row) return null;
      const liveCounts =
        row.completedAt === null ? (await loadOpenCycleProgressMap(tx, [row.id])).get(row.id) : undefined;
      return serializeCycle(row, today, liveCounts);
    });
  },

  async updateCycleName(
    actor: Actor,
    cycleId: string,
    name: string | null,
    options: { readonly today: string; readonly now: Date },
  ): Promise<Cycle | null> {
    return withUser(getDb(), actor, async (tx) => {
      const existing = await tx.cycle.findFirst({
        where: { id: cycleId, team: { archivedAt: null } },
        select: { id: true },
      });
      if (!existing) return null;

      const updated = await tx.cycle.update({
        where: { id: cycleId },
        data: { name, updatedAt: options.now },
        select: {
          id: true,
          teamId: true,
          number: true,
          name: true,
          startsOn: true,
          endsOn: true,
          completedAt: true,
          issueCountAtClose: true,
          completedCountAtClose: true,
          canceledCountAtClose: true,
          rolledOverCount: true,
        },
      });
      const liveCounts =
        updated.completedAt === null ? (await loadOpenCycleProgressMap(tx, [updated.id])).get(updated.id) : undefined;
      return serializeCycle(updated, options.today, liveCounts);
    });
  },
};
