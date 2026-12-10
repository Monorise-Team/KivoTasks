import "server-only";
import type { ColorToken, InsightsDurationBucket, IssueInsights, WorkflowStateCategory } from "@kivotasks/contracts";
import { Prisma, withUser, type Actor, type Tx } from "@kivotasks/db";
import { getDb } from "./db";
import type { MembershipEvent, MembershipIssue } from "./insights-helpers";
import { buildIssueReadVisibilityCondition } from "./issues-store-prisma";
import type { IssueReadScope } from "./permissions";

/** Najwięcej wierszy w podziale według etykiety i projektu (reszta zostaje w sumie). */
const BREAKDOWN_LIMIT = 20;

export interface IssueInsightsStoreParams {
  readonly readScope: IssueReadScope;
  readonly teamId?: string;
  readonly assignee?: { readonly type: "none" } | { readonly type: "account"; readonly accountId: string };
  readonly labelId?: string;
  readonly priority?: number;
  readonly projectId?: { readonly type: "none" } | { readonly type: "project"; readonly projectId: string };
  readonly cycleId?: { readonly type: "none" } | { readonly type: "cycle"; readonly cycleId: string };
  /** Północ pierwszego poniedziałku okresu w strefie firmy. */
  readonly from: Date;
  readonly timeZone: string;
}

const OPEN_CATEGORIES = Prisma.sql`s."category" NOT IN ('TRIAGE'::"public"."WorkflowStateCategory", 'COMPLETED'::"public"."WorkflowStateCategory", 'CANCELED'::"public"."WorkflowStateCategory")`;

/** Warunki wspólne dla wszystkich liczb: widoczność jak na liście i filtry; bez usuniętych i zgłoszeń w triage. */
function filterConditions(params: IssueInsightsStoreParams): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`i."deleted_at" IS NULL`,
    Prisma.sql`t."archived_at" IS NULL`,
    Prisma.sql`s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"`,
    // Gość nie widzi cykli, więc udostępnione projekty dochodzą tylko bez filtra cyklu (jak na liście)
    buildIssueReadVisibilityCondition(params.readScope, { includeGuestProjects: !params.cycleId }),
  ];
  if (params.teamId) conditions.push(Prisma.sql`i."team_id" = ${params.teamId}::uuid`);
  if (params.assignee) {
    conditions.push(
      params.assignee.type === "none"
        ? Prisma.sql`i."assignee_account_id" IS NULL`
        : Prisma.sql`i."assignee_account_id" = ${params.assignee.accountId}::uuid`,
    );
  }
  if (params.labelId) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "public"."issue_labels" fl
      JOIN "public"."labels" flb ON flb."id" = fl."label_id"
      WHERE fl."issue_id" = i."id" AND fl."label_id" = ${params.labelId}::uuid AND flb."archived_at" IS NULL
    )`);
  }
  if (params.priority !== undefined) conditions.push(Prisma.sql`i."priority" = ${params.priority}::smallint`);
  if (params.projectId) {
    conditions.push(
      params.projectId.type === "none"
        ? Prisma.sql`i."project_id" IS NULL`
        : Prisma.sql`i."project_id" = ${params.projectId.projectId}::uuid`,
    );
  }
  if (params.cycleId) {
    conditions.push(
      params.cycleId.type === "none"
        ? Prisma.sql`i."cycle_id" IS NULL`
        : Prisma.sql`i."cycle_id" = ${params.cycleId.cycleId}::uuid`,
    );
  }
  return conditions;
}

const FROM_ISSUES = Prisma.sql`
  FROM "public"."issues" i
  JOIN "public"."workflow_states" s ON s."id" = i."state_id"
  JOIN "public"."teams" t ON t."id" = i."team_id"`;

function where(conditions: readonly Prisma.Sql[]): Prisma.Sql {
  return Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`;
}

async function weeklyCounts(tx: Tx, conditions: Prisma.Sql[], column: Prisma.Sql, params: IssueInsightsStoreParams) {
  const rows = await tx.$queryRaw<{ week: string; count: bigint }[]>`
    SELECT to_char(date_trunc('week', ${column} AT TIME ZONE ${params.timeZone}), 'YYYY-MM-DD') AS "week", count(*) AS "count"
    ${FROM_ISSUES}
    ${where([...conditions, Prisma.sql`${column} >= ${params.from}`])}
    GROUP BY 1`;
  return new Map(rows.map((row) => [row.week, Number(row.count)]));
}

function hoursOrNull(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

export type StoredIssueInsights = Omit<IssueInsights, "range" | "weekly"> & {
  readonly weekly: {
    readonly created: Map<string, number>;
    readonly completed: Map<string, number>;
    readonly canceled: Map<string, number>;
  };
};

export const prismaInsightsStore = {
  /**
   * Liczby do statystyk: podział otwartych zadań (bez archiwum), tygodnie od `from` i czasy zamkniętych w okresie.
   * Zapytania idą jedno po drugim w jednej transakcji (jedno połączenie, bez równoległych zapytań).
   */
  async getIssueInsights(actor: Actor, params: IssueInsightsStoreParams): Promise<StoredIssueInsights> {
    const conditions = filterConditions(params);
    const open = [...conditions, Prisma.sql`i."archived_at" IS NULL`, OPEN_CATEGORIES];

    return withUser(getDb(), actor, async (tx) => {
      const byState = await tx.$queryRaw<
        {
          stateId: string;
          teamId: string;
          name: string;
          category: WorkflowStateCategory;
          color: ColorToken;
          count: bigint;
        }[]
      >`
        SELECT s."id" AS "stateId", s."team_id" AS "teamId", s."name", s."category", s."color", count(*) AS "count"
        ${FROM_ISSUES}
        ${where(open)}
        GROUP BY s."id", s."team_id", s."name", s."category", s."color", s."position", t."key"
        ORDER BY t."key", s."position"`;

      const byAssignee = await tx.$queryRaw<{ accountId: string | null; count: bigint }[]>`
        SELECT i."assignee_account_id" AS "accountId", count(*) AS "count"
        ${FROM_ISSUES}
        ${where(open)}
        GROUP BY i."assignee_account_id"
        ORDER BY count(*) DESC, i."assignee_account_id" NULLS LAST`;

      const byPriority = await tx.$queryRaw<{ priority: number; count: bigint }[]>`
        SELECT i."priority"::int AS "priority", count(*) AS "count"
        ${FROM_ISSUES}
        ${where(open)}
        GROUP BY i."priority"
        ORDER BY i."priority"`;

      const byLabel = await tx.$queryRaw<{ labelId: string; name: string; color: ColorToken; count: bigint }[]>`
        SELECT l."id" AS "labelId", l."name", l."color", count(*) AS "count"
        ${FROM_ISSUES}
        JOIN "public"."issue_labels" il ON il."issue_id" = i."id"
        JOIN "public"."labels" l ON l."id" = il."label_id" AND l."archived_at" IS NULL
        ${where(open)}
        GROUP BY l."id", l."name", l."color"
        ORDER BY count(*) DESC, l."name"
        LIMIT ${BREAKDOWN_LIMIT}`;

      const byProject = await tx.$queryRaw<{ projectId: string | null; name: string | null; count: bigint }[]>`
        SELECT i."project_id" AS "projectId", p."name", count(*) AS "count"
        ${FROM_ISSUES}
        LEFT JOIN "public"."projects" p ON p."id" = i."project_id"
        ${where(open)}
        GROUP BY i."project_id", p."name"
        ORDER BY count(*) DESC, p."name" NULLS LAST
        LIMIT ${BREAKDOWN_LIMIT}`;

      const created = await weeklyCounts(tx, conditions, Prisma.sql`i."created_at"`, params);
      const completed = await weeklyCounts(tx, conditions, Prisma.sql`i."completed_at"`, params);
      const canceled = await weeklyCounts(tx, conditions, Prisma.sql`i."canceled_at"`, params);

      const closedInRange = [...conditions, Prisma.sql`i."completed_at" >= ${params.from}`];
      const [cycle] = await tx.$queryRaw<{ count: bigint; median: number | null; p75: number | null }[]>`
        SELECT count(*) AS "count",
          percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM i."completed_at" - i."started_at") / 3600) AS "median",
          percentile_cont(0.75) WITHIN GROUP (ORDER BY extract(epoch FROM i."completed_at" - i."started_at") / 3600) AS "p75"
        ${FROM_ISSUES}
        ${where([...closedInRange, Prisma.sql`i."started_at" IS NOT NULL AND i."started_at" <= i."completed_at"`])}`;

      const buckets = await tx.$queryRaw<{ bucket: InsightsDurationBucket; count: bigint }[]>`
        SELECT CASE
            WHEN i."completed_at" - i."started_at" < interval '1 day' THEN 'under_1d'
            WHEN i."completed_at" - i."started_at" < interval '3 days' THEN '1_3d'
            WHEN i."completed_at" - i."started_at" < interval '7 days' THEN '3_7d'
            WHEN i."completed_at" - i."started_at" < interval '14 days' THEN '1_2w'
            ELSE 'over_2w'
          END AS "bucket", count(*) AS "count"
        ${FROM_ISSUES}
        ${where([...closedInRange, Prisma.sql`i."started_at" IS NOT NULL AND i."started_at" <= i."completed_at"`])}
        GROUP BY 1`;

      const [lead] = await tx.$queryRaw<{ count: bigint; median: number | null; p75: number | null }[]>`
        SELECT count(*) AS "count",
          percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM i."completed_at" - i."created_at") / 3600) AS "median",
          percentile_cont(0.75) WITHIN GROUP (ORDER BY extract(epoch FROM i."completed_at" - i."created_at") / 3600) AS "p75"
        ${FROM_ISSUES}
        ${where(closedInRange)}`;

      const bucketCounts = new Map(buckets.map((row) => [row.bucket, Number(row.count)]));
      const total = byState.reduce((sum, row) => sum + Number(row.count), 0);

      return {
        open: {
          total,
          byState: byState.map((row) => ({ ...row, count: Number(row.count) })),
          byAssignee: byAssignee.map((row) => ({ accountId: row.accountId, count: Number(row.count) })),
          byPriority: byPriority.map((row) => ({ priority: row.priority, count: Number(row.count) })),
          byLabel: byLabel.map((row) => ({ ...row, count: Number(row.count) })),
          byProject: byProject.map((row) => ({ ...row, count: Number(row.count) })),
        },
        weekly: { created, completed, canceled },
        cycleTime: {
          count: Number(cycle?.count ?? 0),
          medianHours: hoursOrNull(cycle?.median ?? null),
          p75Hours: hoursOrNull(cycle?.p75 ?? null),
          buckets: (["under_1d", "1_3d", "3_7d", "1_2w", "over_2w"] as const).map((bucket) => ({
            bucket,
            count: bucketCounts.get(bucket) ?? 0,
          })),
        },
        leadTime: {
          count: Number(lead?.count ?? 0),
          medianHours: hoursOrNull(lead?.median ?? null),
          p75Hours: hoursOrNull(lead?.p75 ?? null),
        },
      };
    });
  },

  /**
   * Zadania, które kiedykolwiek należały do cyklu albo projektu `targetId` (dziś albo według historii), i ich zmiany
   * przynależności. Widoczność jak na liście; bez usuniętych i zgłoszeń wciąż w triage.
   */
  async getMembershipHistory(
    actor: Actor,
    params: { readonly kind: "cycle" | "project"; readonly targetId: string; readonly readScope: IssueReadScope },
  ): Promise<{ issues: MembershipIssue[]; events: MembershipEvent[] }> {
    const column = params.kind === "cycle" ? Prisma.sql`i."cycle_id"` : Prisma.sql`i."project_id"`;
    const eventType =
      params.kind === "cycle"
        ? Prisma.sql`'CYCLE_CHANGED'::"public"."IssueEventType"`
        : Prisma.sql`'PROJECT_CHANGED'::"public"."IssueEventType"`;
    const visibility = buildIssueReadVisibilityCondition(params.readScope, {
      includeGuestProjects: params.kind === "project",
    });

    return withUser(getDb(), actor, async (tx) => {
      const issues = await tx.$queryRaw<
        {
          id: string;
          createdAt: Date;
          completedAt: Date | null;
          canceledAt: Date | null;
          currentTargetId: string | null;
        }[]
      >`
        SELECT i."id", i."created_at" AS "createdAt", i."completed_at" AS "completedAt", i."canceled_at" AS "canceledAt",
          ${column} AS "currentTargetId"
        FROM "public"."issues" i
        JOIN "public"."workflow_states" s ON s."id" = i."state_id"
        WHERE i."deleted_at" IS NULL
          AND s."category" <> 'TRIAGE'::"public"."WorkflowStateCategory"
          AND ${visibility}
          AND (
            ${column} = ${params.targetId}::uuid
            OR EXISTS (
              SELECT 1 FROM "public"."issue_events" e
              WHERE e."issue_id" = i."id" AND e."type" = ${eventType}
                AND (e."before"->>'id' = ${params.targetId} OR e."after"->>'id' = ${params.targetId})
            )
          )`;
      if (issues.length === 0) return { issues: [], events: [] };

      const events = await tx.$queryRaw<
        { issueId: string; createdAt: Date; beforeId: string | null; afterId: string | null }[]
      >`
        SELECT e."issue_id" AS "issueId", e."created_at" AS "createdAt",
          e."before"->>'id' AS "beforeId", e."after"->>'id' AS "afterId"
        FROM "public"."issue_events" e
        WHERE e."issue_id" = ANY(${issues.map((issue) => issue.id)}::uuid[]) AND e."type" = ${eventType}
        ORDER BY e."created_at", e."id"`;
      return { issues, events };
    });
  },
};
