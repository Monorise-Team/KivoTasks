/**
 * Testy separacji firm na bazie PostgreSQL (ADR-0037) za pomocą `checkTenantIsolation`
 * z `@monorise-team/testing` dla tabel domenowych etapu 1a (`teams`, `workflow_states`, `labels`,
 * `issues`, `issue_labels`, `issue_relations`) oraz równoległej numeracji przez `prismaIssuesStore`.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`, rola `kivo_tasks_app` z RLS).
 */
import { checkTenantIsolation, formatViolations } from "@monorise-team/testing";
import { uuidv7, withUser, type Actor } from "@kivotasks/db";
import { ApiFailure } from "@/server/api";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db";
import { prismaCyclesStore } from "@/server/cycles-store-prisma";
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import { prismaProjectsStore } from "@/server/projects-store-prisma";
import { prismaSavedViewsStore } from "@/server/saved-views-store-prisma";
import { replaceTeamSlaRules } from "@/server/sla-store-prisma";

afterAll(async () => {
  await getDb().$disconnect();
});

async function cleanupTenant(actor: Actor): Promise<void> {
  await withUser(getDb(), actor, async (tx) => {
    await tx.$executeRaw`DELETE FROM "public"."slack_installations"`;
    await tx.employeeAbsence.deleteMany({});
    await tx.$executeRaw`DELETE FROM "public"."issue_attachments"`;
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_reactions"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_mentions"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_comments"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.issueRelation.deleteMany({});
    await tx.issueLabel.deleteMany({});
    await tx.issue.updateMany({ where: { parentId: { not: null } }, data: { parentId: null } });
    await tx.issue.deleteMany({});
    await tx.cycle.deleteMany({});
    await tx.projectUpdate.deleteMany({});
    await tx.projectMilestone.deleteMany({});
    await tx.projectMember.deleteMany({});
    await tx.projectTeam.deleteMany({});
    await tx.personListItem.deleteMany({});
    await tx.personList.deleteMany({});
    await tx.personEmployment.deleteMany({});
    await tx.personListRule.deleteMany({});
    await tx.issueTemplate.deleteMany({});
    await tx.project.deleteMany({});
    await tx.savedView.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await getDb().cycleOrganization.deleteMany({ where: { organizationId: actor.organizationId } });
}

describe("Separacja firm w bazie danych (checkTenantIsolation, ADR-0037)", () => {
  it("withUser: firma B nigdy nie odczytuje zespołów, statusów, etykiet, zadań ani relacji firmy A", async () => {
    const db = getDb();
    const actorsByTenant = new Map<string, Actor>();

    const actorFor = (tenantId: string): Actor => {
      let actor = actorsByTenant.get(tenantId);
      if (!actor) {
        actor = { organizationId: tenantId, accountId: uuidv7() };
        actorsByTenant.set(tenantId, actor);
      }
      return actor;
    };

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        const actor = actorFor(tenantId);
        const team = await prismaIssuesStore.createTeamWithDefaultStates(actor, {
          id: uuidv7(),
          key: "MAG",
          name: "Magazyn",
        });
        await prismaCyclesStore.updateTeamCycleSettings(
          actor,
          team.id,
          { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
          { today: "2026-12-07", now: new Date("2026-12-07T09:00:00.000Z") },
        );
        const label = await prismaIssuesStore.createLabel(actor, {
          teamId: team.id,
          name: "Pilne",
          color: "red",
        });
        const project = await prismaProjectsStore.createProject(actor, {
          name: "Projekt firmy A",
          description: "Opis poufny projektu",
          color: "blue",
          status: "STARTED",
          leadAccountId: actor.accountId,
          startDate: "2026-12-01",
          targetDate: "2026-12-31",
          teamIds: [team.id],
          memberAccountIds: [actor.accountId],
        });
        const milestone = await prismaProjectsStore.createProjectMilestone(
          actor,
          {
            projectId: project.id,
            name: "Etap 1",
            description: "Pierwszy etap",
            targetDate: "2026-12-15",
          },
          () => {},
        );
        await prismaProjectsStore.createProjectUpdate(
          actor,
          {
            projectId: project.id,
            health: "ON_TRACK",
            body: "Poufna aktualizacja firmy A",
          },
          () => {},
        );
        const issue1 = await prismaIssuesStore.createIssue(actor, {
          teamId: team.id,
          title: "Zadanie 1 firmy A",
          description: "Opis poufny",
          priority: 1,
          assigneeAccountId: null,
          creatorAccountId: actor.accountId,
          labelIds: [label.id],
          dueDate: "2026-12-01",
          estimate: 3,
          parentId: null,
          projectId: project.id,
          projectMilestoneId: milestone?.id ?? null,
        });
        const issue2 = await prismaIssuesStore.createIssue(actor, {
          teamId: team.id,
          title: "Zadanie 2 firmy A",
          description: null,
          priority: 2,
          assigneeAccountId: null,
          creatorAccountId: actor.accountId,
          labelIds: [],
          dueDate: null,
          estimate: null,
          parentId: issue1.id,
        });
        await prismaIssuesStore.createIssueRelation(actor, {
          viewerIssueId: issue1.id,
          storedIssueId: issue1.id,
          storedRelatedIssueId: issue2.id,
          storedType: "BLOCKS",
        });
        const colleagueId = uuidv7();
        const comment = await prismaIssuesStore.createIssueComment(actor, {
          issueId: issue1.id,
          teamId: team.id,
          body: `Współpraca @[Kolega](${colleagueId})`,
          mentionedAccountIds: [colleagueId],
        });
        await prismaIssuesStore.addCommentReaction(actor, {
          issueId: issue1.id,
          commentId: comment.id,
          emoji: "👍",
        });
        const attachmentId = uuidv7();
        await prismaIssuesStore.createIssueAttachment(actor, {
          id: attachmentId,
          issueId: issue1.id,
          teamId: team.id,
          fileName: "zrzut.png",
          contentType: "image/png",
          sizeBytes: 512,
          sha256: "a".repeat(64),
          storageKey: `organizations/${tenantId}/issues/${issue1.id}/attachments/${attachmentId}`,
          quotaBytes: 1_000_000,
        });
        await withUser(db, actor, (tx) =>
          tx.employeeAbsence.create({
            data: {
              organizationId: tenantId,
              resourceId: uuidv7(),
              employeeId: uuidv7(),
              startDate: new Date("2026-12-07T00:00:00.000Z"),
              endDate: new Date("2026-12-11T00:00:00.000Z"),
              resourceVersion: 1,
            },
          }),
        );
        await prismaSavedViewsStore.createSavedView(actor, {
          teamId: null,
          name: "Moje pilne firmy A",
          description: "Widok osobisty firmy A",
          filters: { priority: 1, assignee: "me" },
          layout: "LIST",
          sort: "priority",
        });
        await prismaSavedViewsStore.createSavedView(actor, {
          teamId: team.id,
          name: "Reklamacje firmy A",
          description: null,
          filters: { teamId: team.id, labelId: label.id },
          layout: "BOARD",
          sort: "updated",
        });
        await replaceTeamSlaRules(actor, team.id, [{ priority: 1, unit: "HOURS", amount: 8 }]);
        await withUser(db, actor, (tx) =>
          tx.importBatch.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              teamId: team.id,
              source: "JIRA",
              fileName: "jira-firma-a.csv",
              fileSize: 120,
              rowCount: 1,
              importedCount: 1,
              skippedCount: 0,
              createdByAccountId: actor.accountId,
            },
          }),
        );
        await withUser(db, actor, async (tx) => {
          const installationId = uuidv7();
          await tx.slackInstallation.create({
            data: {
              id: installationId,
              organizationId: actor.organizationId,
              slackTeamId: `T${installationId.replace(/-/g, "").slice(-12).toUpperCase()}`,
              teamName: "Acme firmy A",
              botUserId: "U0BOT0001",
              scopes: "commands,chat:write",
              botTokenEncrypted: "v1.k1.test.test.test",
              connectedByAccountId: actor.accountId,
            },
          });
          await tx.slackUserLink.create({
            data: {
              organizationId: actor.organizationId,
              installationId,
              slackUserId: "U0ANNA001",
              slackUserName: "anna",
              accountId: actor.accountId,
            },
          });
          await tx.teamSlackChannel.create({
            data: {
              organizationId: actor.organizationId,
              teamId: team.id,
              installationId,
              channelId: "C0MAGAZYN",
              channelName: "magazyn-zadania",
              isPrivate: false,
              events: ["ISSUE_CREATED"],
              updatedByAccountId: actor.accountId,
            },
          });
          await tx.slackOutboxMessage.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              installationId,
              kind: "CHANNEL_NOTIFICATION",
              issueId: issue1.id,
              teamId: team.id,
              event: "ISSUE_CREATED",
              channelId: "C0MAGAZYN",
            },
          });
          // Czas pracy na zadaniach i outbox zdarzeń dla Core (K-09, ADR-0115); wiersze outboxu zostają po teście,
          // bo rola aplikacji nie ma prawa DELETE.
          const employeeId = uuidv7();
          await tx.issueTimeEntry.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              issueId: issue1.id,
              accountId: actor.accountId,
              employeeId,
              workDate: new Date("2026-12-16"),
              minutes: 45,
              note: "Rozmowa z serwisem",
              source: "MANUAL",
            },
          });
          await tx.issueTimer.create({
            data: {
              organizationId: actor.organizationId,
              accountId: actor.accountId,
              employeeId,
              issueId: issue1.id,
              startedAt: new Date("2026-12-16T09:00:00.000Z"),
            },
          });
          await tx.outboxEvent.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              type: "kivotasks.time_log.daily_total_changed",
              version: 1,
              resourceType: "employee_day",
              resourceId: `${employeeId}:2026-12-16`,
              resourceVersion: 1,
              payload: { employeeId, date: "2026-12-16", minutes: 45 },
              occurredAt: new Date("2026-12-16T09:00:00.000Z"),
            },
          });
          const templateId = uuidv7();
          await tx.issueTemplate.create({
            data: {
              id: templateId,
              organizationId: actor.organizationId,
              teamId: team.id,
              name: "Wdrożenie firmy A",
              createdByAccountId: actor.accountId,
            },
          });
          await tx.issueTemplateSubtask.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              teamId: team.id,
              templateId,
              position: 0,
              title: "Przygotuj stanowisko",
              assigneeKind: "NONE",
            },
          });
          await tx.personListRule.create({
            data: {
              organizationId: actor.organizationId,
              teamId: team.id,
              kind: "COMPANY_JOIN",
              templateId,
              updatedByAccountId: actor.accountId,
            },
          });
          const employmentId = uuidv7();
          const personEmployeeId = uuidv7();
          await tx.personEmployment.create({
            data: {
              organizationId: actor.organizationId,
              resourceId: employmentId,
              employeeId: personEmployeeId,
              startDate: new Date("2027-01-05"),
              startVersion: 1,
            },
          });
          const listId = uuidv7();
          await tx.personList.create({
            data: {
              id: listId,
              organizationId: actor.organizationId,
              teamId: team.id,
              kind: "COMPANY_JOIN",
              employeeId: personEmployeeId,
              templateId,
              creatorAccountId: actor.accountId,
              source: "HIRAHR",
              employmentResourceId: employmentId,
              occurredAt: new Date("2026-12-22T09:00:00.000Z"),
              referenceDate: new Date("2027-01-05"),
              issueId: issue1.id,
            },
          });
          await tx.personListItem.create({
            data: {
              organizationId: actor.organizationId,
              listId,
              issueId: issue1.id,
              isParent: true,
              assigneeKind: "PERSON",
              dueOffsetDays: 0,
            },
          });
        });
      },
      readAsTenant: async (tenantId) => {
        const actor = actorFor(tenantId);
        const allRows = await withUser(db, actor, async (tx) => [
          ...(await tx.team.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.workflowState.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.label.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.issue.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.issueLabel.findMany({ select: { issueId: true, labelId: true, organizationId: true } })),
          ...(await tx.issueRelation.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.$queryRaw<{ id: string; organizationId: string }[]>`
            SELECT "id"::text AS "id", "organization_id"::text AS "organizationId" FROM "public"."issue_comments"
          `),
          ...(await tx.$queryRaw<{ commentId: string; accountId: string; organizationId: string }[]>`
            SELECT "comment_id"::text AS "commentId", "account_id"::text AS "accountId", "organization_id"::text AS "organizationId" FROM "public"."comment_mentions"
          `),
          ...(await tx.$queryRaw<{ id: string; organizationId: string }[]>`
            SELECT "id"::text AS "id", "organization_id"::text AS "organizationId" FROM "public"."comment_reactions"
          `),
          ...(await tx.$queryRaw<{ id: string; organizationId: string }[]>`
            SELECT "id"::text AS "id", "organization_id"::text AS "organizationId" FROM "public"."issue_events"
          `),
          ...(await tx.$queryRaw<{ issueId: string; accountId: string; organizationId: string }[]>`
            SELECT "issue_id"::text AS "issueId", "account_id"::text AS "accountId", "organization_id"::text AS "organizationId" FROM "public"."issue_subscribers"
          `),
          ...(await tx.$queryRaw<{ id: string; organizationId: string }[]>`
            SELECT "id"::text AS "id", "organization_id"::text AS "organizationId" FROM "public"."inbox_items"
          `),
          ...(await tx.$queryRaw<{ id: string; organizationId: string }[]>`
            SELECT "id"::text AS "id", "organization_id"::text AS "organizationId" FROM "public"."issue_attachments"
          `),
          ...(await tx.employeeAbsence.findMany({ select: { resourceId: true, organizationId: true } })),
          ...(await tx.project.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.projectTeam.findMany({ select: { projectId: true, teamId: true, organizationId: true } })),
          ...(await tx.projectMember.findMany({ select: { projectId: true, accountId: true, organizationId: true } })),
          ...(await tx.projectMilestone.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.projectUpdate.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.cycle.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.savedView.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.teamSlaRule.findMany({ select: { teamId: true, priority: true, organizationId: true } })),
          ...(await tx.importBatch.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.slackInstallation.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.slackUserLink.findMany({ select: { slackUserId: true, organizationId: true } })),
          ...(await tx.teamSlackChannel.findMany({ select: { teamId: true, organizationId: true } })),
          ...(await tx.slackOutboxMessage.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.issueTimeEntry.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.issueTimer.findMany({ select: { accountId: true, organizationId: true } })),
          ...(await tx.outboxEvent.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.issueTemplateSubtask.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.personListRule.findMany({ select: { teamId: true, kind: true, organizationId: true } })),
          ...(await tx.personEmployment.findMany({ select: { resourceId: true, organizationId: true } })),
          ...(await tx.personList.findMany({ select: { id: true, organizationId: true } })),
          ...(await tx.personListItem.findMany({ select: { listId: true, issueId: true, organizationId: true } })),
        ]);
        return allRows;
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          const actor = actorsByTenant.get(tenantId);
          if (actor) {
            await cleanupTenant(actor);
          }
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("prismaIssuesStore.createIssue przydziela unikalne kolejne numery bez luk przy równoległym tworzeniu", async () => {
    const actor: Actor = { organizationId: uuidv7(), accountId: uuidv7() };
    const teamId = uuidv7();
    try {
      await prismaIssuesStore.createTeamWithDefaultStates(actor, {
        id: teamId,
        key: "MAG",
        name: "Magazyn",
      });

      const created = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          prismaIssuesStore.createIssue(actor, {
            teamId,
            title: `Zadanie równoległe ${idx + 1}`,
            description: null,
            priority: 2,
            assigneeAccountId: null,
            creatorAccountId: actor.accountId,
            labelIds: [],
            dueDate: null,
            estimate: null,
            parentId: null,
          }),
        ),
      );

      const numbers = created.map((item) => item.number).sort((a, b) => a - b);
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      const search = await prismaIssuesStore.searchIssues(actor, {
        readScope: { teams: "ALL", guestProjectIds: [] },
        identifier: { key: "MAG", number: 5 },
        tsQuery: "równoległe:*",
        limit: 20,
      });
      expect(search[0]?.identifier).toBe("MAG-5");
    } finally {
      await cleanupTenant(actor);
    }
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function expectApiFailure(promise: Promise<unknown>, status: number): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiFailure);
  expect((error as ApiFailure).status).toBe(status);
}

describe("Blokady przy archiwizacji statusu (wyścig z przypisaniem zadania)", () => {
  async function teamWithStartedState(actor: Actor): Promise<{ teamId: string; stateId: string }> {
    const teamId = uuidv7();
    await prismaIssuesStore.createTeamWithDefaultStates(actor, { id: teamId, key: "MAG", name: "Magazyn" });
    const states = await prismaIssuesStore.listWorkflowStates(actor, teamId);
    const started = states.find((state) => state.category === "STARTED");
    if (!started) throw new Error("Brak statusu STARTED");
    return { teamId, stateId: started.id };
  }

  it("archiwizacja czeka na transakcję, która właśnie przypisuje status, i wtedy odmawia (409)", async () => {
    const actor: Actor = { organizationId: uuidv7(), accountId: uuidv7() };
    try {
      const { teamId, stateId } = await teamWithStartedState(actor);
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => (markLocked = resolve));

      // Transakcja A trzyma status FOR SHARE (jak createIssue) i dopiero po chwili zapisuje zadanie
      const assigning = withUser(getDb(), actor, async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "public"."workflow_states" WHERE "id" = ${stateId}::uuid FOR SHARE`;
        markLocked();
        await sleep(300);
        await tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: actor.organizationId,
            teamId,
            number: 999,
            title: "Zadanie w trakcie zapisu",
            stateId,
            creatorAccountId: actor.accountId,
          },
        });
      });

      await locked;
      await expectApiFailure(prismaIssuesStore.deleteWorkflowState(actor, teamId, stateId), 409);
      await assigning;

      const states = await prismaIssuesStore.listWorkflowStates(actor, teamId);
      expect(states.some((state) => state.id === stateId)).toBe(true);
    } finally {
      await cleanupTenant(actor);
    }
  });

  it("nowe zadanie czeka na trwającą archiwizację statusu i wtedy go odrzuca (422)", async () => {
    const actor: Actor = { organizationId: uuidv7(), accountId: uuidv7() };
    try {
      const { teamId, stateId } = await teamWithStartedState(actor);
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => (markLocked = resolve));

      // Transakcja B archiwizuje status (jak deleteWorkflowState) i zatwierdza po chwili
      const archiving = withUser(getDb(), actor, async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "public"."workflow_states" WHERE "id" = ${stateId}::uuid FOR UPDATE`;
        markLocked();
        await sleep(300);
        await tx.workflowState.update({ where: { id: stateId }, data: { archivedAt: new Date() } });
      });

      await locked;
      await expectApiFailure(
        prismaIssuesStore.createIssue(actor, {
          teamId,
          title: "Zadanie do zarchiwizowanego statusu",
          description: null,
          stateId,
          priority: 0,
          assigneeAccountId: null,
          creatorAccountId: actor.accountId,
          labelIds: [],
          dueDate: null,
          estimate: null,
          parentId: null,
        }),
        422,
      );
      await archiving;
    } finally {
      await cleanupTenant(actor);
    }
  });
});
