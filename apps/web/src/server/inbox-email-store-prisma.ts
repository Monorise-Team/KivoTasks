import "server-only";
import { setTransactionOrganization, type PrismaClient } from "@kivotasks/db";
import { buildCommentExcerpt } from "./collaboration-helpers";
import { getDb } from "./db";
import { INBOX_EMAIL_COMMENT_EXCERPT_LENGTH, isEmailInboxKind, type EmailInboxKind } from "./inbox-email-messages";
import { formatIssueIdentifier } from "./issue-helpers";

/** Zarezerwowany wiersz kolejki e-maili z danymi potrzebnymi do zbudowania treści (K-14). */
export interface ClaimedInboxEmail {
  readonly inboxItemId: string;
  readonly attempts: number;
  readonly createdAt: Date;
  readonly kind: EmailInboxKind | null;
  readonly recipientAccountId: string;
  readonly actorAccountId: string | null;
  readonly identifier: string;
  readonly issueTitle: string;
  readonly teamName: string | null;
  readonly issueDeleted: boolean;
  /** `true`, gdy wpis dotyczy komentarza, a komentarz jest już usunięty. */
  readonly commentDeleted: boolean;
  readonly commentExcerpt: string | null;
  readonly dueDate: string | null;
}

interface RawClaimedRow {
  inboxItemId: string;
  attempts: number;
  createdAt: Date;
}

interface RawSnapshotRow {
  inboxItemId: string;
  kind: string;
  recipientAccountId: string;
  actorAccountId: string | null;
  commentId: string | null;
  commentBody: string | null;
  commentDeletedAt: Date | null;
  dueDate: string | null;
  issueNumber: number;
  issueTitle: string;
  issueDeletedAt: Date | null;
  teamKey: string;
  teamName: string | null;
}

/**
 * W krótkiej transakcji firmy rezerwuje do `limit` należnych wierszy `PENDING` (`FOR UPDATE SKIP LOCKED` i dzierżawa
 * przez przesunięcie `next_attempt_at`), więc pętla w tle i wysyłka zaraz po zapisie nie wyślą tego samego wiersza
 * równolegle. Zwraca dane wpisu, zadania, zespołu i początek komentarza ze wzmiankami.
 */
export async function claimDueInboxEmails(
  organizationId: string,
  params: { readonly limit: number; readonly leaseMs: number; readonly now: Date },
  db: PrismaClient = getDb(),
): Promise<ClaimedInboxEmail[]> {
  const leaseUntil = new Date(params.now.getTime() + params.leaseMs);
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const claimed = await tx.$queryRaw<RawClaimedRow[]>`
      WITH claimed AS (
        SELECT "inbox_item_id"
        FROM "public"."inbox_email_outbox"
        WHERE "state" = 'PENDING'::"public"."InboxEmailState"
          AND "next_attempt_at" <= ${params.now}
        ORDER BY "next_attempt_at" ASC, "created_at" ASC
        LIMIT ${params.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "public"."inbox_email_outbox" o
      SET "next_attempt_at" = ${leaseUntil}
      FROM claimed
      WHERE o."inbox_item_id" = claimed."inbox_item_id"
      RETURNING o."inbox_item_id"::text AS "inboxItemId", o."attempts"::int AS "attempts", o."created_at" AS "createdAt"
    `;
    if (claimed.length === 0) return [];

    const ids = claimed.map((row) => row.inboxItemId);
    const snapshots = await tx.$queryRaw<RawSnapshotRow[]>`
      SELECT ii."id"::text AS "inboxItemId",
             ii."kind"::text AS "kind",
             ii."recipient_account_id"::text AS "recipientAccountId",
             ii."actor_account_id"::text AS "actorAccountId",
             ii."comment_id"::text AS "commentId",
             c."body" AS "commentBody",
             c."deleted_at" AS "commentDeletedAt",
             to_char(ii."due_date", 'YYYY-MM-DD') AS "dueDate",
             i."number" AS "issueNumber",
             i."title" AS "issueTitle",
             i."deleted_at" AS "issueDeletedAt",
             t."key" AS "teamKey",
             t."name" AS "teamName"
      FROM "public"."inbox_items" ii
      JOIN "public"."issues" i ON i."organization_id" = ii."organization_id" AND i."id" = ii."issue_id"
      JOIN "public"."teams" t ON t."organization_id" = i."organization_id" AND t."id" = i."team_id"
      LEFT JOIN "public"."issue_comments" c ON c."organization_id" = ii."organization_id" AND c."id" = ii."comment_id"
      WHERE ii."id" = ANY(${ids}::uuid[])
    `;

    const activeCommentIds = [
      ...new Set(
        snapshots
          .filter((row) => row.commentId !== null && row.commentDeletedAt === null)
          .map((row) => row.commentId as string),
      ),
    ];
    const mentionsByComment = new Map<string, string[]>();
    if (activeCommentIds.length > 0) {
      const mentionRows = await tx.$queryRaw<{ commentId: string; accountId: string }[]>`
        SELECT "comment_id"::text AS "commentId", "account_id"::text AS "accountId"
        FROM "public"."comment_mentions"
        WHERE "comment_id" = ANY(${activeCommentIds}::uuid[])
      `;
      for (const row of mentionRows) {
        const list = mentionsByComment.get(row.commentId);
        if (list) list.push(row.accountId);
        else mentionsByComment.set(row.commentId, [row.accountId]);
      }
    }

    const snapshotById = new Map(snapshots.map((row) => [row.inboxItemId, row]));
    const result: ClaimedInboxEmail[] = [];
    for (const row of claimed) {
      const snapshot = snapshotById.get(row.inboxItemId);
      // Wpis usunięty między rezerwacją a odczytem: kaskada usunie też wiersz kolejki
      if (!snapshot) continue;
      const commentActive = snapshot.commentId !== null && snapshot.commentDeletedAt === null;
      result.push({
        inboxItemId: row.inboxItemId,
        attempts: row.attempts,
        createdAt: row.createdAt,
        kind: isEmailInboxKind(snapshot.kind) ? snapshot.kind : null,
        recipientAccountId: snapshot.recipientAccountId,
        actorAccountId: snapshot.actorAccountId,
        identifier: formatIssueIdentifier(snapshot.teamKey, snapshot.issueNumber),
        issueTitle: snapshot.issueTitle,
        teamName: snapshot.teamName,
        issueDeleted: snapshot.issueDeletedAt !== null,
        commentDeleted: snapshot.commentId !== null && snapshot.commentDeletedAt !== null,
        commentExcerpt: commentActive
          ? buildCommentExcerpt(
              snapshot.commentBody,
              mentionsByComment.get(snapshot.commentId as string) ?? [],
              INBOX_EMAIL_COMMENT_EXCERPT_LENGTH,
            )
          : null,
        dueDate: snapshot.dueDate,
      });
    }
    return result;
  });
}

/** Wynik wysyłki jednego wiersza kolejki. */
export type InboxEmailOutcome =
  | { readonly inboxItemId: string; readonly state: "SENT"; readonly attempts: number }
  | {
      readonly inboxItemId: string;
      readonly state: "PENDING";
      readonly attempts: number;
      readonly nextAttemptAt: Date;
      readonly lastError: string;
    }
  | { readonly inboxItemId: string; readonly state: "FAILED"; readonly attempts: number; readonly lastError: string };

/** Zapisuje wyniki wysyłki w jednej krótkiej transakcji firmy. */
export async function saveInboxEmailOutcomes(
  organizationId: string,
  outcomes: readonly InboxEmailOutcome[],
  now: Date,
  db: PrismaClient = getDb(),
): Promise<void> {
  if (outcomes.length === 0) return;
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    for (const outcome of outcomes) {
      if (outcome.state === "SENT") {
        await tx.inboxEmailOutbox.updateMany({
          where: { inboxItemId: outcome.inboxItemId, state: "PENDING" },
          data: { state: "SENT", attempts: outcome.attempts, sentAt: now, lastError: null },
        });
      } else if (outcome.state === "PENDING") {
        await tx.inboxEmailOutbox.updateMany({
          where: { inboxItemId: outcome.inboxItemId, state: "PENDING" },
          data: { attempts: outcome.attempts, nextAttemptAt: outcome.nextAttemptAt, lastError: outcome.lastError },
        });
      } else {
        await tx.inboxEmailOutbox.updateMany({
          where: { inboxItemId: outcome.inboxItemId, state: "PENDING" },
          data: { state: "FAILED", attempts: outcome.attempts, lastError: outcome.lastError },
        });
      }
    }
  });
}

/** Usuwa stare wiersze kolejki: wysłane po 7 dniach, nieudane po 30 dniach. */
export async function cleanupOldInboxEmails(
  organizationId: string,
  now: Date,
  db: PrismaClient = getDb(),
): Promise<number> {
  const sentBefore = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const failedBefore = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const removed = await tx.inboxEmailOutbox.deleteMany({
      where: {
        OR: [
          { state: "SENT", sentAt: { lt: sentBefore } },
          { state: "FAILED", createdAt: { lt: failedBefore } },
        ],
      },
    });
    return removed.count;
  });
}
