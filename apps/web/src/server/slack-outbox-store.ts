import "server-only";
import { uuidv7, type Tx } from "@kivotasks/db";
import type { SlackNotificationEvent } from "@kivotasks/contracts";
import type { PendingIssueEventRow } from "./issues-store-prisma";

/**
 * Dopisywanie powiadomień zespołów do kolejki wiadomości Slacka (etap 4h, ADR-0114). Działa w tej samej transakcji
 * co zmiana zadania (RLS firmy już ustawione), więc powiadomienie powstaje wtedy i tylko wtedy, gdy zmiana się
 * zapisała. Kolejka przechowuje tylko odwołanie do zadania; treść wiadomości składa wysyłka z bieżących danych.
 *
 * Zdarzenia zespołu:
 * - `ISSUE_CREATED`: utworzenie zadania poza triage albo przyjęcie z triage;
 * - `TRIAGE_CREATED`: utworzenie zadania w triage;
 * - `ISSUE_COMPLETED`: zmiana na status kategorii „Zrobione” albo „Anulowane” z innej kategorii (bez odrzucenia
 *   z triage i bez samoczynnego anulowania starego backlogu);
 * - `SLA_BREACHED`: przekroczenie terminu SLA wykryte przez zadanie w tle (`enqueueSlackSlaBreaches`).
 *
 * Zadania z importu (etap 4f) nie dają powiadomień o utworzeniu.
 */

const TERMINAL_CATEGORIES = new Set(["COMPLETED", "CANCELED"]);

interface TeamChannelRow {
  team_id: string;
  installation_id: string;
  channel_id: string;
  events: string[];
}

interface PendingNotification {
  readonly issueId: string;
  readonly teamId: string;
  readonly event: SlackNotificationEvent;
}

function stateIdFrom(payload: PendingIssueEventRow["before"], key: "stateId"): string | null {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function isAutoClose(payload: PendingIssueEventRow["after"]): boolean {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
  return (payload as Record<string, unknown>).reason === "AUTO_CLOSE";
}

async function loadActiveChannels(tx: Tx, teamIds: readonly string[]): Promise<Map<string, TeamChannelRow>> {
  if (teamIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<TeamChannelRow[]>`
    SELECT c."team_id", c."installation_id", c."channel_id", c."events"::text[] AS "events"
    FROM "public"."team_slack_channels" c
    WHERE c."team_id" = ANY(${[...teamIds]}::uuid[]) AND c."paused_reason" IS NULL
  `;
  return new Map(rows.map((row) => [row.team_id, row]));
}

async function insertNotifications(
  tx: Tx,
  organizationId: string,
  channels: Map<string, TeamChannelRow>,
  notifications: readonly PendingNotification[],
  now: Date,
): Promise<number> {
  const seen = new Set<string>();
  const ids: string[] = [];
  const installationIds: string[] = [];
  const issueIds: string[] = [];
  const teamIds: string[] = [];
  const events: string[] = [];
  const channelIds: string[] = [];

  for (const notification of notifications) {
    const channel = channels.get(notification.teamId);
    if (!channel || !channel.events.includes(notification.event)) continue;
    const key = `${notification.issueId}:${notification.event}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(uuidv7(now.getTime()));
    installationIds.push(channel.installation_id);
    issueIds.push(notification.issueId);
    teamIds.push(notification.teamId);
    events.push(notification.event);
    channelIds.push(channel.channel_id);
  }
  if (ids.length === 0) return 0;

  await tx.$executeRaw`
    INSERT INTO "public"."slack_outbox"
      ("id", "organization_id", "installation_id", "kind", "issue_id", "team_id", "event", "channel_id",
       "next_attempt_at", "created_at")
    SELECT u."id", ${organizationId}::uuid, u."installation_id", 'CHANNEL_NOTIFICATION'::"public"."SlackOutboxKind",
           u."issue_id", u."team_id", u."event"::"public"."SlackNotificationEvent", u."channel_id", ${now}, ${now}
    FROM unnest(
      ${ids}::uuid[],
      ${installationIds}::uuid[],
      ${issueIds}::uuid[],
      ${teamIds}::uuid[],
      ${events}::text[],
      ${channelIds}::text[]
    ) AS u("id", "installation_id", "issue_id", "team_id", "event", "channel_id")
  `;
  return ids.length;
}

/**
 * Dopisuje powiadomienia zespołów dla świeżo zapisanych wpisów historii (wywołuje `insertIssueEvents`).
 * Bez kanału Slack w zespołach tych zadań kończy się jednym krótkim zapytaniem.
 */
export async function enqueueSlackIssueNotifications(tx: Tx, events: readonly PendingIssueEventRow[]): Promise<number> {
  const relevant = events.filter(
    (event) => event.type === "CREATED" || event.type === "TRIAGE_ACCEPTED" || event.type === "STATE_CHANGED",
  );
  if (relevant.length === 0) return 0;

  const organizationId = relevant[0]!.organizationId;
  const channels = await loadActiveChannels(tx, [...new Set(relevant.map((event) => event.teamId))]);
  if (channels.size === 0) return 0;

  const withChannel = relevant.filter((event) => channels.has(event.teamId));
  const declined = new Set(events.filter((event) => event.type === "TRIAGE_DECLINED").map((event) => event.issueId));

  const createdIssueIds = [
    ...new Set(withChannel.filter((event) => event.type === "CREATED").map((event) => event.issueId)),
  ];
  const createdIssues =
    createdIssueIds.length === 0
      ? []
      : await tx.$queryRaw<{ id: string; category: string; imported: boolean }[]>`
          SELECT i."id", s."category"::text AS "category", (i."import_batch_id" IS NOT NULL) AS "imported"
          FROM "public"."issues" i
          JOIN "public"."workflow_states" s ON s."id" = i."state_id"
          WHERE i."id" = ANY(${createdIssueIds}::uuid[])
        `;
  const createdById = new Map(createdIssues.map((row) => [row.id, row]));

  const stateIds = new Set<string>();
  for (const event of withChannel) {
    if (event.type !== "STATE_CHANGED") continue;
    const before = stateIdFrom(event.before, "stateId");
    const after = stateIdFrom(event.after, "stateId");
    if (before) stateIds.add(before);
    if (after) stateIds.add(after);
  }
  const stateRows =
    stateIds.size === 0
      ? []
      : await tx.$queryRaw<{ id: string; category: string }[]>`
          SELECT s."id", s."category"::text AS "category"
          FROM "public"."workflow_states" s
          WHERE s."id" = ANY(${[...stateIds]}::uuid[])
        `;
  const categoryByState = new Map(stateRows.map((row) => [row.id, row.category]));

  const notifications: PendingNotification[] = [];
  for (const event of withChannel) {
    if (event.type === "CREATED") {
      const issue = createdById.get(event.issueId);
      if (!issue || issue.imported) continue;
      notifications.push({
        issueId: event.issueId,
        teamId: event.teamId,
        event: issue.category === "TRIAGE" ? "TRIAGE_CREATED" : "ISSUE_CREATED",
      });
    } else if (event.type === "TRIAGE_ACCEPTED") {
      notifications.push({ issueId: event.issueId, teamId: event.teamId, event: "ISSUE_CREATED" });
    } else if (event.type === "STATE_CHANGED") {
      if (declined.has(event.issueId) || isAutoClose(event.after)) continue;
      const beforeCategory = categoryByState.get(stateIdFrom(event.before, "stateId") ?? "");
      const afterCategory = categoryByState.get(stateIdFrom(event.after, "stateId") ?? "");
      if (!afterCategory || !TERMINAL_CATEGORIES.has(afterCategory)) continue;
      if (beforeCategory && TERMINAL_CATEGORIES.has(beforeCategory)) continue;
      notifications.push({ issueId: event.issueId, teamId: event.teamId, event: "ISSUE_COMPLETED" });
    }
  }

  return insertNotifications(tx, organizationId, channels, notifications, relevant[0]!.createdAt);
}

/** Dopisuje powiadomienia o przekroczeniu terminu SLA wykrytym przez zadanie w tle (etap 4e). */
export async function enqueueSlackSlaBreaches(
  tx: Tx,
  params: { organizationId: string; issues: readonly { id: string; teamId: string }[]; now: Date },
): Promise<number> {
  if (params.issues.length === 0) return 0;
  const channels = await loadActiveChannels(tx, [...new Set(params.issues.map((issue) => issue.teamId))]);
  if (channels.size === 0) return 0;
  return insertNotifications(
    tx,
    params.organizationId,
    channels,
    params.issues.map((issue) => ({ issueId: issue.id, teamId: issue.teamId, event: "SLA_BREACHED" as const })),
    params.now,
  );
}
