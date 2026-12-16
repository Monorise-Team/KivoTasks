/**
 * Kolejka wiadomości Slacka (etap 4h-1, ADR-0114) na prawdziwej bazie: zmiany zadań dopisują powiadomienia zespołu
 * z kanałem Slack w tej samej transakcji, a dane Slacka jednej firmy są niewidoczne dla innej (RLS).
 */
import { uuidv7, withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/server/db";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import type { IssueReadScope } from "@/server/permissions";
import { enqueueSlackSlaBreaches } from "@/server/slack-outbox-store";

const ALL_TEAMS: IssueReadScope = { teams: "ALL", guestProjectIds: [] };
const actors: Actor[] = [];

function newActor(): Actor {
  const actor = { organizationId: uuidv7(), accountId: uuidv7() };
  actors.push(actor);
  return actor;
}

afterEach(async () => {
  for (const actor of actors.splice(0)) {
    await withUser(getDb(), actor, async (tx) => {
      await tx.$executeRaw`DELETE FROM "public"."slack_installations"`;
      await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
      await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
      await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
      await tx.issue.deleteMany({});
      await tx.workflowState.deleteMany({});
      await tx.team.deleteMany({});
    });
  }
});

afterAll(async () => {
  await getDb().$disconnect();
});

async function seedTeamWithChannel(actor: Actor, events: string[]) {
  const team = await prismaIssuesStore.createTeamWithDefaultStates(actor, {
    id: uuidv7(),
    key: "MAG",
    name: "Magazyn",
  });
  const installationId = uuidv7();
  const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
  await withUser(getDb(), actor, async (tx) => {
    await tx.slackInstallation.create({
      data: {
        id: installationId,
        organizationId: actor.organizationId,
        slackTeamId,
        teamName: "Acme",
        botUserId: "U0BOT0001",
        scopes: "commands,chat:write",
        botTokenEncrypted: "v1.k1.test.test.test",
        connectedByAccountId: actor.accountId,
        route: { create: { organizationId: actor.organizationId } },
      },
    });
    await tx.$executeRaw`
      INSERT INTO "public"."team_slack_channels"
        ("organization_id", "team_id", "installation_id", "channel_id", "channel_name", "is_private", "events",
         "updated_by_account_id", "updated_at")
      VALUES (${actor.organizationId}::uuid, ${team.id}::uuid, ${installationId}::uuid, 'C0MAGAZYN', 'magazyn-zadania',
              false, ${events}::"public"."SlackNotificationEvent"[], ${actor.accountId}::uuid, now())
    `;
  });
  const states = await withUser(getDb(), actor, (tx) =>
    tx.workflowState.findMany({ where: { teamId: team.id }, orderBy: { position: "asc" } }),
  );
  return { team, installationId, slackTeamId, states };
}

async function outbox(actor: Actor) {
  return withUser(getDb(), actor, (tx) =>
    tx.slackOutboxMessage.findMany({
      orderBy: { createdAt: "asc" },
      select: { kind: true, event: true, issueId: true },
    }),
  );
}

function createIssue(actor: Actor, teamId: string, title: string) {
  return prismaIssuesStore.createIssue(actor, {
    teamId,
    title,
    description: null,
    priority: 2,
    assigneeAccountId: null,
    creatorAccountId: actor.accountId,
    labelIds: [],
    dueDate: null,
    estimate: null,
    parentId: null,
  });
}

describe("kolejka wiadomości Slacka", () => {
  it("nowe zadanie i jego zakończenie trafiają do kolejki zespołu tylko raz", async () => {
    const actor = newActor();
    const { team, states } = await seedTeamWithChannel(actor, ["ISSUE_CREATED", "ISSUE_COMPLETED"]);
    const done = states.find((state) => state.category === "COMPLETED")!;
    const canceled = states.find((state) => state.category === "CANCELED")!;
    const started = states.find((state) => state.category === "STARTED")!;

    const issue = await createIssue(actor, team.id, "Wymiana skanera");
    expect(await outbox(actor)).toEqual([{ kind: "CHANNEL_NOTIFICATION", event: "ISSUE_CREATED", issueId: issue.id }]);

    await prismaIssuesStore.updateIssue(actor, issue.id, { stateId: started.id }, ALL_TEAMS);
    expect(await outbox(actor)).toHaveLength(1);

    await prismaIssuesStore.updateIssue(actor, issue.id, { stateId: done.id }, ALL_TEAMS);
    // Z „Zrobione” na „Anulowane”: zadanie było już zakończone, więc bez drugiej wiadomości.
    await prismaIssuesStore.updateIssue(actor, issue.id, { stateId: canceled.id }, ALL_TEAMS);
    expect(await outbox(actor)).toEqual([
      { kind: "CHANNEL_NOTIFICATION", event: "ISSUE_CREATED", issueId: issue.id },
      { kind: "CHANNEL_NOTIFICATION", event: "ISSUE_COMPLETED", issueId: issue.id },
    ]);
  });

  it("pomija zdarzenia spoza wybranych, wstrzymany kanał i zespół bez kanału", async () => {
    const actor = newActor();
    const { team, states } = await seedTeamWithChannel(actor, ["SLA_BREACHED"]);
    const done = states.find((state) => state.category === "COMPLETED")!;
    const issue = await createIssue(actor, team.id, "Bez powiadomień");
    await prismaIssuesStore.updateIssue(actor, issue.id, { stateId: done.id }, ALL_TEAMS);
    expect(await outbox(actor)).toEqual([]);

    await enqueueSlackSlaBreachesAs(actor, [{ id: issue.id, teamId: team.id }]);
    expect(await outbox(actor)).toEqual([{ kind: "CHANNEL_NOTIFICATION", event: "SLA_BREACHED", issueId: issue.id }]);

    await withUser(getDb(), actor, (tx) =>
      tx.teamSlackChannel.update({
        where: { teamId: team.id },
        data: { pausedReason: "EXTERNALLY_SHARED", pausedAt: new Date() },
      }),
    );
    await enqueueSlackSlaBreachesAs(actor, [{ id: issue.id, teamId: team.id }]);
    expect(await outbox(actor)).toHaveLength(1);

    const other = await prismaIssuesStore.createTeamWithDefaultStates(actor, {
      id: uuidv7(),
      key: "BIU",
      name: "Biuro",
    });
    await createIssue(actor, other.id, "Zespół bez kanału");
    expect(await outbox(actor)).toHaveLength(1);
  });

  it("dane Slacka firmy A są niewidoczne dla firmy B, a tokeny nie trafiają do zadań", async () => {
    const acme = newActor();
    const other = newActor();
    const { team } = await seedTeamWithChannel(acme, ["ISSUE_CREATED"]);
    await createIssue(acme, team.id, "Poufne zadanie firmy A");
    await withUser(getDb(), acme, async (tx) => {
      const installation = await tx.slackInstallation.findFirstOrThrow({});
      await tx.slackUserLink.create({
        data: {
          organizationId: acme.organizationId,
          installationId: installation.id,
          slackUserId: "U0JAN0001",
          slackUserName: "jan",
          accountId: acme.accountId,
        },
      });
    });

    const counts = await withUser(getDb(), other, async (tx) => ({
      installations: await tx.slackInstallation.count(),
      links: await tx.slackUserLink.count(),
      channels: await tx.teamSlackChannel.count(),
      outbox: await tx.slackOutboxMessage.count(),
    }));
    expect(counts).toEqual({ installations: 0, links: 0, channels: 0, outbox: 0 });

    await expect(
      withUser(getDb(), other, (tx) =>
        tx.slackInstallation.create({
          data: {
            id: uuidv7(),
            organizationId: acme.organizationId,
            slackTeamId: "T0OBCA0001",
            teamName: "Podszywanie",
            botUserId: "U0BOT0002",
            scopes: "commands",
            botTokenEncrypted: "v1.k1.x.x.x",
            connectedByAccountId: other.accountId,
          },
        }),
      ),
    ).rejects.toThrow();
  });
});

function enqueueSlackSlaBreachesAs(actor: Actor, issues: { id: string; teamId: string }[]) {
  return withUser(getDb(), actor, (tx) =>
    enqueueSlackSlaBreaches(tx, { organizationId: actor.organizationId, issues, now: new Date() }),
  );
}
