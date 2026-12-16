import "server-only";
import type {
  SlackAccountLink,
  SlackChannelPauseReason,
  SlackInstallation,
  SlackNotificationEvent,
  TeamSlackSettings,
  WorkflowStateCategory,
} from "@kivotasks/contracts";
import { setTransactionOrganization, uuidv7, withUser, type Actor, type PrismaClient } from "@kivotasks/db";
import { getDb } from "./db";
import { encryptSlackToken } from "./slack-tokens";

/**
 * Dostęp do tabel integracji ze Slackiem w PostgreSQL (etap 4h, ADR-0114):
 * - tabele bez RLS (`slack_installation_routes`, `slack_event_deliveries`) służą wyłącznie do znalezienia firmy
 *   i deduplikacji `event_id` przed ustawieniem kontekstu RLS;
 * - tabele firmowe (`slack_installations`, `slack_user_links`, `team_slack_channels`, `slack_outbox`) działają
 *   wyłącznie w transakcji z kontekstem firmy (`withUser` albo `setTransactionOrganization`).
 */

export type SlackEventResultValue = "PROCESSED" | "IGNORED" | "FAILED";
export type SlackUnfurlSource = "composer" | "conversations_history";

const SLACK_ID_PATTERN = /^[A-Z0-9]{2,32}$/;

// ── Tabele bez RLS: trasa przestrzeni i dziennik zdarzeń ──────────────────────

export async function findOrganizationIdBySlackTeamId(
  slackTeamId: string,
  db: PrismaClient = getDb(),
): Promise<string | null> {
  if (!SLACK_ID_PATTERN.test(slackTeamId)) return null;
  const route = await db.slackInstallationRoute.findUnique({
    where: { slackTeamId },
    select: { organizationId: true },
  });
  return route?.organizationId ?? null;
}

export async function listSlackRouteOrganizationIds(
  organizationIds?: readonly string[],
  db: PrismaClient = getDb(),
): Promise<string[]> {
  const rows = await db.slackInstallationRoute.findMany({
    ...(organizationIds !== undefined ? { where: { organizationId: { in: [...organizationIds] } } } : {}),
    distinct: ["organizationId"],
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });
  return rows.map((row) => row.organizationId);
}

/**
 * Rejestruje `event_id` przed przetwarzaniem zdarzenia Slacka. Zwraca `true`, gdy zdarzenie jest nowe,
 * albo `false`, gdy ten `event_id` był już widziany (ochrona przed powtórzeniem i wyścigiem).
 */
export async function claimSlackEventDelivery(
  input: {
    readonly eventId: string;
    readonly eventType: string;
    readonly slackTeamId: string | null;
    readonly organizationId: string | null;
    readonly receivedAt: Date;
  },
  db: PrismaClient = getDb(),
): Promise<boolean> {
  const eventId = input.eventId.trim().slice(0, 100);
  const eventType = (input.eventType.trim() || "unknown").slice(0, 100);
  const slackTeamId = input.slackTeamId && SLACK_ID_PATTERN.test(input.slackTeamId) ? input.slackTeamId : null;
  if (!eventId) return false;

  const inserted = await db.$queryRaw<{ event_id: string }[]>`
    INSERT INTO "public"."slack_event_deliveries"
      ("event_id", "event_type", "slack_team_id", "organization_id", "result", "received_at")
    VALUES (
      ${eventId},
      ${eventType},
      ${slackTeamId},
      ${input.organizationId}::uuid,
      'IGNORED'::"public"."SlackEventResult",
      ${input.receivedAt}
    )
    ON CONFLICT ("event_id") DO NOTHING
    RETURNING "event_id"
  `;
  return inserted.length > 0;
}

export async function updateSlackEventDeliveryResult(
  eventId: string,
  update: { readonly organizationId?: string | null; readonly result: SlackEventResultValue },
  db: PrismaClient = getDb(),
): Promise<void> {
  const trimmed = eventId.trim().slice(0, 100);
  if (!trimmed) return;
  await db.slackEventDelivery.updateMany({
    where: { eventId: trimmed },
    data: {
      ...(update.organizationId !== undefined ? { organizationId: update.organizationId } : {}),
      result: update.result,
    },
  });
}

// ── Instalacje przestrzeni Slack (RLS) ────────────────────────────────────────

function toSlackInstallationDto(row: {
  id: string;
  slackTeamId: string;
  teamName: string;
  linkPreviewsEnabled: boolean;
  connectedByAccountId: string;
  createdAt: Date;
}): SlackInstallation {
  return {
    id: row.id,
    slackTeamId: row.slackTeamId,
    teamName: row.teamName,
    linkPreviewsEnabled: row.linkPreviewsEnabled,
    connectedByAccountId: row.connectedByAccountId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listSlackInstallations(actor: Actor, db: PrismaClient = getDb()): Promise<SlackInstallation[]> {
  return withUser(db, actor, async (tx) => {
    const rows = await tx.slackInstallation.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        slackTeamId: true,
        teamName: true,
        linkPreviewsEnabled: true,
        connectedByAccountId: true,
        createdAt: true,
      },
    });
    return rows.map(toSlackInstallationDto);
  });
}

export interface SlackInstallationSummaryRow {
  readonly id: string;
  readonly organizationId: string;
  readonly slackTeamId: string;
  readonly teamName: string;
  readonly botUserId: string;
  readonly linkPreviewsEnabled: boolean;
}

export async function findSlackInstallationByTeamId(
  organizationId: string,
  slackTeamId: string,
  db: PrismaClient = getDb(),
): Promise<SlackInstallationSummaryRow | null> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const row = await tx.slackInstallation.findUnique({
      where: { slackTeamId },
      select: {
        id: true,
        organizationId: true,
        slackTeamId: true,
        teamName: true,
        botUserId: true,
        linkPreviewsEnabled: true,
      },
    });
    return row;
  });
}

export async function findSlackInstallationForActor(
  actor: Actor,
  installationId: string,
  db: PrismaClient = getDb(),
): Promise<SlackInstallationSummaryRow | null> {
  return withUser(db, actor, (tx) =>
    tx.slackInstallation.findUnique({
      where: { id: installationId },
      select: {
        id: true,
        organizationId: true,
        slackTeamId: true,
        teamName: true,
        botUserId: true,
        linkPreviewsEnabled: true,
      },
    }),
  );
}

export async function updateSlackInstallationSettings(
  actor: Actor,
  installationId: string,
  input: { readonly linkPreviewsEnabled: boolean },
  db: PrismaClient = getDb(),
): Promise<SlackInstallation | null> {
  return withUser(db, actor, async (tx) => {
    const existing = await tx.slackInstallation.findUnique({
      where: { id: installationId },
      select: { id: true },
    });
    if (!existing) return null;

    const updated = await tx.slackInstallation.update({
      where: { id: installationId },
      data: { linkPreviewsEnabled: input.linkPreviewsEnabled },
      select: {
        id: true,
        slackTeamId: true,
        teamName: true,
        linkPreviewsEnabled: true,
        connectedByAccountId: true,
        createdAt: true,
      },
    });
    return toSlackInstallationDto(updated);
  });
}

export interface SaveConnectedSlackInstallationInput {
  readonly slackTeamId: string;
  readonly teamName: string;
  readonly botUserId: string;
  readonly scopes: string;
  readonly botToken: string;
  readonly refreshToken: string | null;
  readonly botTokenExpiresAt: Date | null;
  readonly now?: Date;
}

export type SaveConnectedSlackInstallationResult =
  { readonly status: "SAVED"; readonly installationId: string } | { readonly status: "TAKEN" };

/**
 * Zapisuje albo odświeża połączoną przestrzeń Slack wraz z trasą w jednej transakcji `withUser`.
 * Jeśli przestrzeń należy już do innej firmy, zwraca `TAKEN` bez żadnych zapisów.
 */
export async function saveConnectedSlackInstallation(
  actor: Actor,
  input: SaveConnectedSlackInstallationInput,
  db: PrismaClient = getDb(),
): Promise<SaveConnectedSlackInstallationResult> {
  const now = input.now ?? new Date();
  return withUser(db, actor, async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        hashtextextended('kivotasks:slack-installation:' || ${input.slackTeamId}, 0)
      )
    `;

    const existingRoutes = await tx.$queryRaw<{ organizationId: string }[]>`
      SELECT "organization_id"::text AS "organizationId"
      FROM "public"."slack_installation_routes"
      WHERE "slack_team_id" = ${input.slackTeamId}
      FOR UPDATE
    `;
    const existingRoute = existingRoutes[0];
    if (existingRoute && existingRoute.organizationId !== actor.organizationId) {
      return { status: "TAKEN" as const };
    }

    const existingInstallation = await tx.slackInstallation.findUnique({
      where: { slackTeamId: input.slackTeamId },
      select: { id: true },
    });
    const installationId = existingInstallation?.id ?? uuidv7(now.getTime());

    const botTokenEncrypted = encryptSlackToken(input.botToken, {
      organizationId: actor.organizationId,
      installationId,
      field: "bot_token",
    });
    const hasRotation = input.refreshToken !== null && input.botTokenExpiresAt !== null;
    const refreshTokenEncrypted = hasRotation
      ? encryptSlackToken(input.refreshToken, {
          organizationId: actor.organizationId,
          installationId,
          field: "refresh_token",
        })
      : null;
    const botTokenExpiresAt = hasRotation ? input.botTokenExpiresAt : null;

    if (existingInstallation) {
      await tx.slackInstallation.update({
        where: { id: installationId },
        data: {
          teamName: input.teamName,
          botUserId: input.botUserId,
          scopes: input.scopes,
          botTokenEncrypted,
          refreshTokenEncrypted,
          botTokenExpiresAt,
          updatedAt: now,
        },
      });
    } else {
      await tx.slackInstallation.create({
        data: {
          id: installationId,
          organizationId: actor.organizationId,
          slackTeamId: input.slackTeamId,
          teamName: input.teamName,
          botUserId: input.botUserId,
          scopes: input.scopes,
          botTokenEncrypted,
          refreshTokenEncrypted,
          botTokenExpiresAt,
          connectedByAccountId: actor.accountId,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    await tx.slackInstallationRoute.upsert({
      where: { slackTeamId: input.slackTeamId },
      create: {
        slackTeamId: input.slackTeamId,
        organizationId: actor.organizationId,
        createdAt: now,
      },
      update: {},
    });

    return { status: "SAVED" as const, installationId };
  });
}

export async function deleteSlackInstallationForActor(
  actor: Actor,
  installationId: string,
  db: PrismaClient = getDb(),
): Promise<{ readonly id: string; readonly botTokenEncrypted: string } | null> {
  return withUser(db, actor, async (tx) => {
    const existing = await tx.slackInstallation.findUnique({
      where: { id: installationId },
      select: { id: true, botTokenEncrypted: true },
    });
    if (!existing) return null;

    const deleted = await tx.slackInstallation.deleteMany({
      where: { id: installationId },
    });
    return deleted.count > 0 ? existing : null;
  });
}

export async function deleteSlackInstallationByTeamIdSystem(
  organizationId: string,
  slackTeamId: string,
  db: PrismaClient = getDb(),
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const deleted = await tx.slackInstallation.deleteMany({
      where: { slackTeamId },
    });
    return deleted.count > 0;
  });
}

export async function deleteSlackInstallationByIdSystem(
  organizationId: string,
  installationId: string,
  db: PrismaClient = getDb(),
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const deleted = await tx.slackInstallation.deleteMany({
      where: { id: installationId },
    });
    return deleted.count > 0;
  });
}

// ── Połączenia kont Slack (RLS) ───────────────────────────────────────────────

export async function findSlackUserLinkBySlackUserId(
  organizationId: string,
  installationId: string,
  slackUserId: string,
  db: PrismaClient = getDb(),
): Promise<{ readonly accountId: string; readonly slackUserName: string } | null> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    return tx.slackUserLink.findUnique({
      where: { installationId_slackUserId: { installationId, slackUserId } },
      select: { accountId: true, slackUserName: true },
    });
  });
}

export async function listAccountSlackLinks(actor: Actor, db: PrismaClient = getDb()): Promise<SlackAccountLink[]> {
  return withUser(db, actor, async (tx) => {
    const rows = await tx.slackUserLink.findMany({
      where: { accountId: actor.accountId },
      orderBy: [{ createdAt: "desc" }, { installationId: "asc" }],
      select: {
        installationId: true,
        slackUserId: true,
        slackUserName: true,
        createdAt: true,
        installation: { select: { teamName: true } },
      },
    });
    return rows.map((row) => ({
      installationId: row.installationId,
      slackTeamName: row.installation.teamName,
      slackUserId: row.slackUserId,
      slackUserName: row.slackUserName,
      createdAt: row.createdAt.toISOString(),
    }));
  });
}

export async function findInstallationNameForSlackTeam(
  actor: Actor,
  slackTeamId: string,
  db: PrismaClient = getDb(),
): Promise<{ readonly id: string; readonly teamName: string } | null> {
  return withUser(db, actor, (tx) =>
    tx.slackInstallation.findUnique({
      where: { slackTeamId },
      select: { id: true, teamName: true },
    }),
  );
}

/**
 * Zapisuje połączenie osoby ze Slacka z kontem `actor.accountId` w przestrzeni `slackTeamId` firmy `actor.organizationId`.
 * Jeśli to konto miało wcześniej inne połączenie w tej instalacji, zastępuje je. Zwraca `null`, gdy przestrzeń
 * nie należy do firmy osoby (dla odpowiedzi `404`).
 */
export async function upsertAccountSlackLink(
  actor: Actor,
  input: {
    readonly slackTeamId: string;
    readonly slackUserId: string;
    readonly slackUserName: string;
    readonly now?: Date;
  },
  db: PrismaClient = getDb(),
): Promise<SlackAccountLink | null> {
  const now = input.now ?? new Date();
  return withUser(db, actor, async (tx) => {
    const installation = await tx.slackInstallation.findUnique({
      where: { slackTeamId: input.slackTeamId },
      select: { id: true, teamName: true },
    });
    if (!installation) return null;

    await tx.slackUserLink.deleteMany({
      where: {
        installationId: installation.id,
        accountId: actor.accountId,
        slackUserId: { not: input.slackUserId },
      },
    });

    const saved = await tx.slackUserLink.upsert({
      where: {
        installationId_slackUserId: {
          installationId: installation.id,
          slackUserId: input.slackUserId,
        },
      },
      create: {
        organizationId: actor.organizationId,
        installationId: installation.id,
        slackUserId: input.slackUserId,
        slackUserName: input.slackUserName,
        accountId: actor.accountId,
        createdAt: now,
      },
      update: {
        accountId: actor.accountId,
        slackUserName: input.slackUserName,
      },
      select: {
        installationId: true,
        slackUserId: true,
        slackUserName: true,
        createdAt: true,
      },
    });

    return {
      installationId: saved.installationId,
      slackTeamName: installation.teamName,
      slackUserId: saved.slackUserId,
      slackUserName: saved.slackUserName,
      createdAt: saved.createdAt.toISOString(),
    };
  });
}

export async function deleteAccountSlackLink(
  actor: Actor,
  installationId: string,
  db: PrismaClient = getDb(),
): Promise<boolean> {
  return withUser(db, actor, async (tx) => {
    const deleted = await tx.slackUserLink.deleteMany({
      where: { installationId, accountId: actor.accountId },
    });
    return deleted.count > 0;
  });
}

// ── Kanał Slack zespołu (RLS) ─────────────────────────────────────────────────

async function readTeamSlackSettingsInTx(
  tx: Parameters<Parameters<typeof withUser>[2]>[0],
  teamId: string,
): Promise<TeamSlackSettings | null> {
  const team = await tx.team.findFirst({
    where: { id: teamId, archivedAt: null },
    select: { id: true },
  });
  if (!team) return null;

  const channelRow = await tx.teamSlackChannel.findUnique({
    where: { teamId },
    select: {
      installationId: true,
      channelId: true,
      channelName: true,
      isPrivate: true,
      events: true,
      pausedReason: true,
      pausedAt: true,
      updatedAt: true,
      installation: { select: { teamName: true } },
    },
  });
  const installations = await tx.slackInstallation.findMany({
    orderBy: [{ teamName: "asc" }, { createdAt: "asc" }],
    select: { id: true, teamName: true },
  });

  return {
    teamId,
    channel: channelRow
      ? {
          installationId: channelRow.installationId,
          slackTeamName: channelRow.installation.teamName,
          channelId: channelRow.channelId,
          channelName: channelRow.channelName,
          isPrivate: channelRow.isPrivate,
          events: channelRow.events,
          pausedReason: channelRow.pausedReason,
          pausedAt: channelRow.pausedAt ? channelRow.pausedAt.toISOString() : null,
          updatedAt: channelRow.updatedAt.toISOString(),
        }
      : null,
    installations,
  };
}

export async function getTeamSlackSettings(
  actor: Actor,
  teamId: string,
  db: PrismaClient = getDb(),
): Promise<TeamSlackSettings | null> {
  return withUser(db, actor, (tx) => readTeamSlackSettingsInTx(tx, teamId));
}

export async function upsertTeamSlackChannel(
  actor: Actor,
  teamId: string,
  input: {
    readonly installationId: string;
    readonly channelId: string;
    readonly channelName: string;
    readonly isPrivate: boolean;
    readonly events: readonly SlackNotificationEvent[];
    readonly now?: Date;
  },
  db: PrismaClient = getDb(),
): Promise<
  | { readonly status: "SAVED"; readonly settings: TeamSlackSettings }
  | { readonly status: "TEAM_NOT_FOUND" }
  | { readonly status: "INSTALLATION_NOT_FOUND" }
> {
  const now = input.now ?? new Date();
  return withUser(db, actor, async (tx) => {
    const team = await tx.team.findFirst({
      where: { id: teamId, archivedAt: null },
      select: { id: true },
    });
    if (!team) return { status: "TEAM_NOT_FOUND" as const };

    const installation = await tx.slackInstallation.findUnique({
      where: { id: input.installationId },
      select: { id: true },
    });
    if (!installation) return { status: "INSTALLATION_NOT_FOUND" as const };

    await tx.teamSlackChannel.upsert({
      where: { teamId },
      create: {
        organizationId: actor.organizationId,
        teamId,
        installationId: input.installationId,
        channelId: input.channelId,
        channelName: input.channelName,
        isPrivate: input.isPrivate,
        events: [...input.events],
        pausedReason: null,
        pausedAt: null,
        updatedByAccountId: actor.accountId,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        installationId: input.installationId,
        channelId: input.channelId,
        channelName: input.channelName,
        isPrivate: input.isPrivate,
        events: [...input.events],
        pausedReason: null,
        pausedAt: null,
        updatedByAccountId: actor.accountId,
        updatedAt: now,
      },
    });

    const settings = await readTeamSlackSettingsInTx(tx, teamId);
    if (!settings) return { status: "TEAM_NOT_FOUND" as const };
    return { status: "SAVED" as const, settings };
  });
}

export async function deleteTeamSlackChannel(
  actor: Actor,
  teamId: string,
  db: PrismaClient = getDb(),
): Promise<boolean> {
  return withUser(db, actor, async (tx) => {
    const team = await tx.team.findFirst({
      where: { id: teamId, archivedAt: null },
      select: { id: true },
    });
    if (!team) return false;

    await tx.teamSlackChannel.deleteMany({ where: { teamId } });
    return true;
  });
}

export async function pauseTeamSlackChannelSystem(
  organizationId: string,
  teamId: string,
  reason: SlackChannelPauseReason,
  now: Date = new Date(),
  db: PrismaClient = getDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.teamSlackChannel.updateMany({
      where: { teamId },
      data: { pausedReason: reason, pausedAt: now, updatedAt: now },
    });
  });
}

// ── Dopisywanie odpowiedzi w wątku i podglądów linków do `slack_outbox` ───────

export async function enqueueSlackThreadReply(
  organizationId: string,
  input: {
    readonly installationId: string;
    readonly issueId: string;
    readonly channelId: string;
    readonly messageTs: string;
    readonly now?: Date;
  },
  db: PrismaClient = getDb(),
): Promise<string> {
  const now = input.now ?? new Date();
  const id = uuidv7(now.getTime());
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.slackOutboxMessage.create({
      data: {
        id,
        organizationId,
        installationId: input.installationId,
        kind: "THREAD_REPLY",
        issueId: input.issueId,
        channelId: input.channelId,
        messageTs: input.messageTs,
        nextAttemptAt: now,
        createdAt: now,
      },
    });
  });
  return id;
}

export interface PendingSlackLinkUnfurl {
  readonly installationId: string;
  readonly issueId: string;
  readonly channelId: string;
  readonly messageTs: string;
  readonly unfurlId: string | null;
  readonly unfurlSource: SlackUnfurlSource | null;
  readonly url: string;
}

export async function enqueueSlackLinkUnfurls(
  organizationId: string,
  items: readonly PendingSlackLinkUnfurl[],
  now: Date = new Date(),
  db: PrismaClient = getDb(),
): Promise<number> {
  if (items.length === 0) return 0;
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.slackOutboxMessage.createMany({
      data: items.map((item) => ({
        id: uuidv7(now.getTime()),
        organizationId,
        installationId: item.installationId,
        kind: "LINK_UNFURL" as const,
        issueId: item.issueId,
        channelId: item.channelId,
        messageTs: item.messageTs,
        unfurlId: item.unfurlId,
        unfurlSource: item.unfurlSource,
        url: item.url,
        nextAttemptAt: now,
        createdAt: now,
      })),
    });
  });
  return items.length;
}

// ── Obsługa kolejki `slack_outbox` przez zadanie w tle (RLS) ──────────────────

export interface ClaimedSlackOutboxRow {
  readonly id: string;
  readonly organizationId: string;
  readonly installationId: string;
  readonly kind: "CHANNEL_NOTIFICATION" | "THREAD_REPLY" | "LINK_UNFURL";
  readonly issueId: string;
  readonly teamId: string | null;
  readonly event: SlackNotificationEvent | null;
  readonly channelId: string;
  readonly messageTs: string | null;
  readonly unfurlId: string | null;
  readonly unfurlSource: string | null;
  readonly url: string | null;
  readonly attempts: number;
}

interface RawClaimedOutboxRow {
  id: string;
  organization_id: string;
  installation_id: string;
  kind: "CHANNEL_NOTIFICATION" | "THREAD_REPLY" | "LINK_UNFURL";
  issue_id: string;
  team_id: string | null;
  event: SlackNotificationEvent | null;
  channel_id: string;
  message_ts: string | null;
  unfurl_id: string | null;
  unfurl_source: string | null;
  url: string | null;
  attempts: number;
}

/**
 * Pobiera i rezerwuje w krótkiej transakcji do `limit` należnych wierszy `PENDING` (`FOR UPDATE SKIP LOCKED`),
 * przesuwając ich `next_attempt_at` o czas dzierżawy, aby inny proces nie pobrał ich równolegle.
 */
export async function claimDueSlackOutboxMessages(
  organizationId: string,
  params: { readonly limit: number; readonly leaseMs: number; readonly now: Date },
  db: PrismaClient = getDb(),
): Promise<ClaimedSlackOutboxRow[]> {
  const leaseUntil = new Date(params.now.getTime() + params.leaseMs);
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const rows = await tx.$queryRaw<RawClaimedOutboxRow[]>`
      WITH claimed AS (
        SELECT "id"
        FROM "public"."slack_outbox"
        WHERE "state" = 'PENDING'::"public"."SlackOutboxState"
          AND "next_attempt_at" <= ${params.now}
        ORDER BY "next_attempt_at" ASC, "created_at" ASC
        LIMIT ${params.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "public"."slack_outbox" o
      SET "next_attempt_at" = ${leaseUntil}
      FROM claimed
      WHERE o."id" = claimed."id"
      RETURNING o."id"::text AS "id",
                o."organization_id"::text AS "organization_id",
                o."installation_id"::text AS "installation_id",
                o."kind"::text AS "kind",
                o."issue_id"::text AS "issue_id",
                o."team_id"::text AS "team_id",
                o."event"::text AS "event",
                o."channel_id",
                o."message_ts",
                o."unfurl_id",
                o."unfurl_source",
                o."url",
                o."attempts"
    `;
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      installationId: row.installation_id,
      kind: row.kind,
      issueId: row.issue_id,
      teamId: row.team_id,
      event: row.event,
      channelId: row.channel_id,
      messageTs: row.message_ts,
      unfurlId: row.unfurl_id,
      unfurlSource: row.unfurl_source,
      url: row.url,
      attempts: row.attempts,
    }));
  });
}

export interface SlackOutboxIssueSnapshot {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly priority: number;
  readonly stateName: string;
  readonly stateCategory: WorkflowStateCategory;
  readonly assigneeAccountId: string | null;
  readonly deletedAt: Date | null;
}

/** Odczytuje minimalne dane zadania potrzebne do złożenia wiadomości Slacka (bez opisu i komentarzy). */
export async function loadSlackOutboxIssueSnapshot(
  organizationId: string,
  issueId: string,
  db: PrismaClient = getDb(),
): Promise<SlackOutboxIssueSnapshot | null> {
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const row = await tx.issue.findUnique({
      where: { id: issueId },
      select: {
        id: true,
        number: true,
        title: true,
        priority: true,
        assigneeAccountId: true,
        deletedAt: true,
        team: { select: { key: true } },
        state: { select: { name: true, category: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      identifier: `${row.team.key}-${row.number}`,
      title: row.title,
      priority: row.priority,
      stateName: row.state.name,
      stateCategory: row.state.category,
      assigneeAccountId: row.assigneeAccountId,
      deletedAt: row.deletedAt,
    };
  });
}

export async function markSlackOutboxSent(
  organizationId: string,
  id: string,
  sentAt: Date,
  db: PrismaClient = getDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.slackOutboxMessage.updateMany({
      where: { id },
      data: { state: "SENT", sentAt, lastError: null },
    });
  });
}

export async function markSlackOutboxFailed(
  organizationId: string,
  id: string,
  params: { readonly lastError: string; readonly nextAttempts?: number },
  db: PrismaClient = getDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.slackOutboxMessage.updateMany({
      where: { id },
      data: {
        state: "FAILED",
        sentAt: null,
        lastError: params.lastError.slice(0, 100),
        ...(params.nextAttempts !== undefined ? { attempts: Math.min(100, params.nextAttempts) } : {}),
      },
    });
  });
}

export async function rescheduleSlackOutbox(
  organizationId: string,
  id: string,
  params: { readonly nextAttemptAt: Date; readonly lastError: string; readonly nextAttempts?: number },
  db: PrismaClient = getDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.slackOutboxMessage.updateMany({
      where: { id },
      data: {
        state: "PENDING",
        sentAt: null,
        nextAttemptAt: params.nextAttemptAt,
        lastError: params.lastError.slice(0, 100),
        ...(params.nextAttempts !== undefined ? { attempts: Math.min(100, params.nextAttempts) } : {}),
      },
    });
  });
}

/** Usuwa stare wiersze `slack_outbox` danej firmy (`SENT` starsze niż 7 dni, `FAILED` starsze niż 30 dni). */
export async function cleanupOrganizationSlackOutbox(
  organizationId: string,
  now: Date,
  db: PrismaClient = getDb(),
): Promise<{ readonly sentDeleted: number; readonly failedDeleted: number }> {
  const sentCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const failedCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const sent = await tx.slackOutboxMessage.deleteMany({
      where: { state: "SENT", sentAt: { lt: sentCutoff } },
    });
    const failed = await tx.slackOutboxMessage.deleteMany({
      where: { state: "FAILED", createdAt: { lt: failedCutoff } },
    });
    return { sentDeleted: sent.count, failedDeleted: failed.count };
  });
}

/** Usuwa stare wpisy z `slack_event_deliveries` (bez RLS, starsze niż 7 dni). */
export async function cleanupOldSlackEventDeliveries(now: Date, db: PrismaClient = getDb()): Promise<number> {
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const deleted = await db.slackEventDelivery.deleteMany({
    where: { receivedAt: { lt: cutoff } },
  });
  return deleted.count;
}
