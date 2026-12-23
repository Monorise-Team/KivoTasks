import { afterAll, describe, expect, it } from "vitest";
import {
  createDb,
  Prisma,
  setTransactionOrganization,
  uuidv7,
  withOutboxWorker,
  withUser,
  type Actor,
} from "../src/index.js";

// Rola aplikacji (kivo_tasks_app): RLS obowiązuje ją zawsze. Lokalnie: pnpm db:up && pnpm db:migrate.
const url =
  process.env.KIVOTASKS_TEST_APP_DATABASE_URL ??
  "postgresql://kivo_tasks_app:kivo_tasks_app@localhost:5436/kivo_tasks_test";
const db = createDb(url, { max: 12 });

const acme = uuidv7();
const globex = uuidv7();
const anna: Actor = { organizationId: acme, accountId: uuidv7() };
const bartek: Actor = { organizationId: acme, accountId: uuidv7() };
const celina: Actor = { organizationId: globex, accountId: uuidv7() };

const DOMAIN_TABLES = [
  "teams",
  "workflow_states",
  "labels",
  "issues",
  "issue_labels",
  "issue_relations",
  "issue_comments",
  "comment_mentions",
  "comment_reactions",
  "issue_events",
  "issue_subscribers",
  "inbox_items",
  "issue_attachments",
  "employee_absences",
  "projects",
  "project_teams",
  "project_members",
  "project_milestones",
  "project_updates",
  "github_installations",
  "github_repositories",
  "github_pull_requests",
  "issue_pull_requests",
  "team_github_automations",
  "issue_time_entries",
  "issue_timers",
  "outbox_events",
  "inbox_email_outbox",
  "issue_template_subtasks",
  "person_list_rules",
  "person_employments",
  "person_lists",
  "person_list_items",
] as const;

function expectForeignKeyError(error: unknown): void {
  expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  const known = error as Prisma.PrismaClientKnownRequestError;
  const isFk = known.code === "P2003" || (known.code === "P2010" && /23503|foreign key/i.test(known.message));
  expect(isFk, `Oczekiwano błędu klucza obcego (P2003 / 23503), otrzymano ${known.code}: ${known.message}`).toBe(true);
}

afterAll(async () => {
  for (const actor of [anna, celina]) {
    await withUser(db, actor, async (tx) => {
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
      await tx.issue.updateMany({
        where: {
          OR: [{ parentId: { not: null } }, { projectId: { not: null } }, { projectMilestoneId: { not: null } }],
        },
        data: { parentId: null, projectId: null, projectMilestoneId: null },
      });
      await tx.personListItem.deleteMany({});
      await tx.personList.deleteMany({});
      await tx.personEmployment.deleteMany({});
      await tx.personListRule.deleteMany({});
      await tx.issueTemplate.deleteMany({});
      await tx.issue.deleteMany({});
      await tx.projectUpdate.deleteMany({});
      await tx.projectMilestone.deleteMany({});
      await tx.projectMember.deleteMany({});
      await tx.projectTeam.deleteMany({});
      await tx.project.deleteMany({});
      await tx.label.deleteMany({});
      await tx.workflowState.deleteMany({});
      await tx.team.deleteMany({});
    });
  }
  await db.session.deleteMany({ where: { organizationId: { in: [acme, globex] } } });
  await db.processedEvent.deleteMany({ where: { consumer: "kivotasks-rls-test" } });
  await db.eventFeedCursor.deleteMany({ where: { id: "core-rls-test" } });
  await db.$disconnect();
});

describe("RLS i uprawnienia roli aplikacji kivo_tasks_app", () => {
  it("rola kivo_tasks_app nie jest superużytkownikiem i nie ma BYPASSRLS", async () => {
    const rows = await db.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  });

  it("każda tabela domenowa ma włączone i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY)", async () => {
    const rows = await db.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${[...DOMAIN_TABLES]}::text[])
      ORDER BY c.relname
    `;
    expect(rows).toEqual(
      [...DOMAIN_TABLES].sort().map((relname) => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
      })),
    );
  });

  it("withUser ustawia current_organization_id() i current_account_id() wyłącznie na czas transakcji", async () => {
    const inside = await withUser(
      db,
      anna,
      (tx) =>
        tx.$queryRaw<{ organizationId: string | null; accountId: string | null }[]>`
        SELECT "public"."current_organization_id"()::text AS "organizationId",
               "public"."current_account_id"()::text AS "accountId"
      `,
    );
    expect(inside).toEqual([{ organizationId: anna.organizationId, accountId: anna.accountId }]);

    const outside = await db.$queryRaw<{ organizationId: string | null; accountId: string | null }[]>`
      SELECT "public"."current_organization_id"()::text AS "organizationId",
             "public"."current_account_id"()::text AS "accountId"
    `;
    expect(outside).toEqual([{ organizationId: null, accountId: null }]);
  });

  it("withUser z `readOnly` (tryb wsparcia, ADR-0119) czyta, ale niczego nie zapisze", async () => {
    const operator: Actor = { organizationId: acme, accountId: uuidv7(), readOnly: true };
    const data = { id: uuidv7(), organizationId: acme, key: "WSP", name: "Wsparcie" };
    await expect(withUser(db, operator, (tx) => tx.team.count())).resolves.toBeGreaterThanOrEqual(0);
    await expect(withUser(db, operator, (tx) => tx.team.create({ data }))).rejects.toThrow(/read-only transaction/);
    await expect(
      withUser(db, operator, async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ WRITE`;
        return tx.team.create({ data });
      }),
    ).rejects.toThrow();
  });

  it("odrzuca niepoprawny UUID w withUser przed wysłaniem zapytania do bazy", async () => {
    await expect(
      withUser(db, { organizationId: "nie-uuid", accountId: anna.accountId }, async () => true),
    ).rejects.toThrow(/UUID/);
    await expect(
      withUser(db, { organizationId: anna.organizationId, accountId: "nie-uuid" }, async () => true),
    ).rejects.toThrow(/UUID/);
  });

  it("izoluje odczyt i zapis między firmami we wszystkich tabelach domenowych etapu 1a", async () => {
    const teamId = uuidv7();
    const stateId = uuidv7();
    const labelId = uuidv7();
    const issue1Id = uuidv7();
    const issue2Id = uuidv7();
    const relationId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.team.create({
        data: { id: teamId, organizationId: acme, key: "MAG", name: "Magazyn", nextIssueNumber: 3 },
      });
      await tx.workflowState.create({
        data: {
          id: stateId,
          organizationId: acme,
          teamId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.label.create({
        data: { id: labelId, organizationId: acme, teamId, name: "Pilne", color: "red" },
      });
      await tx.issue.create({
        data: {
          id: issue1Id,
          organizationId: acme,
          teamId,
          number: 1,
          title: "Przegląd strefy przyjęć",
          description: "Sprawdzić bramę numer 2",
          stateId,
          priority: 2,
          creatorAccountId: anna.accountId,
          sortOrder: 1000,
        },
      });
      await tx.issue.create({
        data: {
          id: issue2Id,
          organizationId: acme,
          teamId,
          number: 2,
          title: "Zamówienie etykiet",
          stateId,
          priority: 3,
          creatorAccountId: anna.accountId,
          sortOrder: 2000,
        },
      });
      await tx.issueLabel.create({
        data: { issueId: issue1Id, labelId, organizationId: acme, teamId },
      });
      await tx.issueRelation.create({
        data: {
          id: relationId,
          organizationId: acme,
          issueId: issue1Id,
          relatedIssueId: issue2Id,
          type: "BLOCKS",
        },
      });
    });

    // Inna osoba z tej samej firmy (Bartek z Acme) widzi dane firmy Acme
    const bartekCounts = await withUser(db, bartek, async (tx) => ({
      teams: await tx.team.count(),
      states: await tx.workflowState.count(),
      labels: await tx.label.count(),
      issues: await tx.issue.count(),
      issueLabels: await tx.issueLabel.count(),
      issueRelations: await tx.issueRelation.count(),
    }));
    expect(bartekCounts).toEqual({
      teams: 1,
      states: 1,
      labels: 1,
      issues: 2,
      issueLabels: 1,
      issueRelations: 1,
    });

    // Osoba z innej firmy (Celina z Globex) nie widzi ani jednego wiersza w żadnej tabeli
    const celinaCounts = await withUser(db, celina, async (tx) => ({
      teams: await tx.team.count(),
      states: await tx.workflowState.count(),
      labels: await tx.label.count(),
      issues: await tx.issue.count(),
      issueLabels: await tx.issueLabel.count(),
      issueRelations: await tx.issueRelation.count(),
    }));
    expect(celinaCounts).toEqual({
      teams: 0,
      states: 0,
      labels: 0,
      issues: 0,
      issueLabels: 0,
      issueRelations: 0,
    });

    // Zapytania bez withUser również nic nie widzą
    expect(await db.team.count()).toBe(0);
    expect(await db.workflowState.count()).toBe(0);
    expect(await db.label.count()).toBe(0);
    expect(await db.issue.count()).toBe(0);
    expect(await db.issueLabel.count()).toBe(0);
    expect(await db.issueRelation.count()).toBe(0);

    // Zapis wiersza z cudzym organization_id zostaje odrzucony przez WITH CHECK na każdej z 6 tabel
    await expect(
      withUser(db, celina, (tx) =>
        tx.team.create({ data: { id: uuidv7(), organizationId: acme, key: "OBC", name: "Obcy" } }),
      ),
    ).rejects.toThrow();

    await expect(
      withUser(db, celina, (tx) =>
        tx.workflowState.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId,
            name: "Obcy",
            category: "BACKLOG",
            color: "gray",
            position: 9,
          },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withUser(db, celina, (tx) =>
        tx.label.create({ data: { id: uuidv7(), organizationId: acme, teamId, name: "Obca", color: "blue" } }),
      ),
    ).rejects.toThrow();

    await expect(
      withUser(db, celina, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId,
            number: 99,
            title: "Obce zadanie",
            stateId,
            creatorAccountId: celina.accountId,
          },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withUser(db, celina, (tx) =>
        tx.issueLabel.create({ data: { issueId: issue2Id, labelId, organizationId: acme, teamId } }),
      ),
    ).rejects.toThrow();

    await expect(
      withUser(db, celina, (tx) =>
        tx.issueRelation.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            issueId: issue2Id,
            relatedIssueId: issue1Id,
            type: "RELATED",
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it("złożone klucze obce blokują odwołania między firmami oraz między zespołami w ramach jednej firmy", async () => {
    const acmeTeamAId = uuidv7();
    const acmeTeamBId = uuidv7();
    const acmeStateAId = uuidv7();
    const acmeStateBId = uuidv7();
    const acmeLabelAId = uuidv7();
    const acmeLabelBId = uuidv7();
    const acmeIssueAId = uuidv7();
    const acmeIssueBId = uuidv7();

    const globexTeamId = uuidv7();
    const globexStateId = uuidv7();
    const globexLabelId = uuidv7();
    const globexIssueId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.team.create({ data: { id: acmeTeamAId, organizationId: acme, key: "FKA", name: "FK Zespół A" } });
      await tx.team.create({ data: { id: acmeTeamBId, organizationId: acme, key: "FKB", name: "FK Zespół B" } });
      await tx.workflowState.create({
        data: {
          id: acmeStateAId,
          organizationId: acme,
          teamId: acmeTeamAId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.workflowState.create({
        data: {
          id: acmeStateBId,
          organizationId: acme,
          teamId: acmeTeamBId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.label.create({
        data: { id: acmeLabelAId, organizationId: acme, teamId: acmeTeamAId, name: "A", color: "blue" },
      });
      await tx.label.create({
        data: { id: acmeLabelBId, organizationId: acme, teamId: acmeTeamBId, name: "B", color: "green" },
      });
      await tx.issue.create({
        data: {
          id: acmeIssueAId,
          organizationId: acme,
          teamId: acmeTeamAId,
          number: 1,
          title: "Zadanie A",
          stateId: acmeStateAId,
          creatorAccountId: anna.accountId,
        },
      });
      await tx.issue.create({
        data: {
          id: acmeIssueBId,
          organizationId: acme,
          teamId: acmeTeamBId,
          number: 1,
          title: "Zadanie B",
          stateId: acmeStateBId,
          creatorAccountId: anna.accountId,
        },
      });
    });

    await withUser(db, celina, async (tx) => {
      await tx.team.create({ data: { id: globexTeamId, organizationId: globex, key: "GLX", name: "Globex" } });
      await tx.workflowState.create({
        data: {
          id: globexStateId,
          organizationId: globex,
          teamId: globexTeamId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.label.create({
        data: { id: globexLabelId, organizationId: globex, teamId: globexTeamId, name: "G", color: "red" },
      });
      await tx.issue.create({
        data: {
          id: globexIssueId,
          organizationId: globex,
          teamId: globexTeamId,
          number: 1,
          title: "Zadanie Globex",
          stateId: globexStateId,
          creatorAccountId: celina.accountId,
        },
      });
    });

    // Jako firma Globex (organization_id = globex przechodzi RLS): próba wskazania ID z Acme musi polec na FK
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.workflowState.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            teamId: acmeTeamAId,
            name: "Wstrzyknięty",
            category: "BACKLOG",
            color: "gray",
            position: 1,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.label.create({
          data: { id: uuidv7(), organizationId: globex, teamId: acmeTeamAId, name: "Wstrzyknięta", color: "red" },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            teamId: acmeTeamAId,
            number: 2,
            title: "Obcy zespół",
            stateId: acmeStateAId,
            creatorAccountId: celina.accountId,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            teamId: globexTeamId,
            number: 2,
            title: "Obcy status",
            stateId: acmeStateAId,
            creatorAccountId: celina.accountId,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            teamId: globexTeamId,
            number: 3,
            title: "Obcy rodzic",
            stateId: globexStateId,
            parentId: acmeIssueAId,
            creatorAccountId: celina.accountId,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issueLabel.create({
          data: { issueId: acmeIssueAId, labelId: globexLabelId, organizationId: globex, teamId: globexTeamId },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issueLabel.create({
          data: { issueId: globexIssueId, labelId: acmeLabelAId, organizationId: globex, teamId: globexTeamId },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issueRelation.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            issueId: globexIssueId,
            relatedIssueId: acmeIssueAId,
            type: "RELATED",
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issueRelation.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            issueId: acmeIssueAId,
            relatedIssueId: globexIssueId,
            type: "BLOCKS",
          },
        }),
      ).catch((e) => e),
    );

    // W obrębie tej samej firmy (Acme): status, rodzic i etykieta z innego zespołu muszą polec na FK
    expectForeignKeyError(
      await withUser(db, anna, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            number: 2,
            title: "Status innego zespołu",
            stateId: acmeStateBId,
            creatorAccountId: anna.accountId,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, anna, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            number: 3,
            title: "Rodzic innego zespołu",
            stateId: acmeStateAId,
            parentId: acmeIssueBId,
            creatorAccountId: anna.accountId,
          },
        }),
      ).catch((e) => e),
    );

    expectForeignKeyError(
      await withUser(db, anna, (tx) =>
        tx.issueLabel.create({
          data: { issueId: acmeIssueAId, labelId: acmeLabelBId, organizationId: acme, teamId: acmeTeamAId },
        }),
      ).catch((e) => e),
    );

    // Unikalny indeks pary RELATED blokuje odwrotny duplikat na poziomie bazy
    await withUser(db, anna, (tx) =>
      tx.issueRelation.create({
        data: {
          id: uuidv7(),
          organizationId: acme,
          issueId: acmeIssueAId,
          relatedIssueId: acmeIssueBId,
          type: "RELATED",
        },
      }),
    );
    const reverseRelatedErr = await withUser(db, anna, (tx) =>
      tx.issueRelation.create({
        data: {
          id: uuidv7(),
          organizationId: acme,
          issueId: acmeIssueBId,
          relatedIssueId: acmeIssueAId,
          type: "RELATED",
        },
      }),
    ).catch((e) => e);
    expect(reverseRelatedErr).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((reverseRelatedErr as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");

    // ── Tabele etapu 2a: RLS i złożone klucze obce (między firmami, między zespołami i między zadaniami) ──
    const acmeCommentAId = uuidv7();
    const acmeCommentBId = uuidv7();
    const acmeEventAId = uuidv7();
    const acmeInboxId = uuidv7();
    const acmeReactionId = uuidv7();
    const now = new Date();

    await withUser(db, anna, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "public"."issue_comments"
          ("id", "organization_id", "team_id", "issue_id", "author_account_id", "body", "created_at", "updated_at")
        VALUES
          (${acmeCommentAId}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, 'Komentarz A', ${now}, ${now}),
          (${acmeCommentBId}::uuid, ${acme}::uuid, ${acmeTeamBId}::uuid, ${acmeIssueBId}::uuid, ${anna.accountId}::uuid, 'Komentarz B', ${now}, ${now})
      `;
      await tx.$executeRaw`
        INSERT INTO "public"."comment_mentions" ("comment_id", "account_id", "organization_id", "created_at")
        VALUES (${acmeCommentAId}::uuid, ${bartek.accountId}::uuid, ${acme}::uuid, ${now})
      `;
      await tx.$executeRaw`
        INSERT INTO "public"."comment_reactions" ("id", "organization_id", "comment_id", "account_id", "emoji", "created_at")
        VALUES (${acmeReactionId}::uuid, ${acme}::uuid, ${acmeCommentAId}::uuid, ${bartek.accountId}::uuid, '👍', ${now})
      `;
      await tx.$executeRaw`
        INSERT INTO "public"."issue_events" ("id", "organization_id", "team_id", "issue_id", "actor_account_id", "type", "before", "after", "created_at")
        VALUES (${acmeEventAId}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, 'CREATED'::"public"."IssueEventType", NULL, '{"title":"Zadanie A"}'::jsonb, ${now})
      `;
      await tx.$executeRaw`
        INSERT INTO "public"."issue_subscribers" ("issue_id", "account_id", "organization_id", "created_at")
        VALUES (${acmeIssueAId}::uuid, ${bartek.accountId}::uuid, ${acme}::uuid, ${now})
      `;
      await tx.$executeRaw`
        INSERT INTO "public"."inbox_items" ("id", "organization_id", "recipient_account_id", "kind", "issue_id", "actor_account_id", "comment_id", "created_at")
        VALUES (${acmeInboxId}::uuid, ${acme}::uuid, ${bartek.accountId}::uuid, 'MENTIONED'::"public"."InboxItemKind", ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, ${acmeCommentAId}::uuid, ${now})
      `;
    });

    // Celina (Globex) nie widzi żadnego wiersza etapu 2a z Acme, a zapytania bez withUser również zwracają 0
    const countCollabTables = async (runner: Pick<typeof db, "$queryRaw">) => {
      const [c, m, r, e, s, i] = await Promise.all([
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."issue_comments"`,
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."comment_mentions"`,
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."comment_reactions"`,
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."issue_events"`,
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."issue_subscribers"`,
        runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."inbox_items"`,
      ]);
      return {
        comments: c[0]!.n,
        mentions: m[0]!.n,
        reactions: r[0]!.n,
        events: e[0]!.n,
        subscribers: s[0]!.n,
        inbox: i[0]!.n,
      };
    };

    expect(await withUser(db, bartek, (tx) => countCollabTables(tx))).toEqual({
      comments: 2,
      mentions: 1,
      reactions: 1,
      events: 1,
      subscribers: 1,
      inbox: 1,
    });
    expect(await withUser(db, celina, (tx) => countCollabTables(tx))).toEqual({
      comments: 0,
      mentions: 0,
      reactions: 0,
      events: 0,
      subscribers: 0,
      inbox: 0,
    });
    expect(await countCollabTables(db)).toEqual({
      comments: 0,
      mentions: 0,
      reactions: 0,
      events: 0,
      subscribers: 0,
      inbox: 0,
    });

    // Zapis z cudzym organization_id odrzucony przez RLS WITH CHECK na wszystkich 6 nowych tabelach
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_comments" ("id","organization_id","team_id","issue_id","author_account_id","body","created_at","updated_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueAId}::uuid, ${celina.accountId}::uuid, 'Obcy', ${now}, ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."comment_mentions" ("comment_id","account_id","organization_id","created_at") VALUES (${acmeCommentAId}::uuid, ${celina.accountId}::uuid, ${acme}::uuid, ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."comment_reactions" ("id","organization_id","comment_id","account_id","emoji","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeCommentAId}::uuid, ${celina.accountId}::uuid, '🚀', ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_events" ("id","organization_id","team_id","issue_id","actor_account_id","type","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueAId}::uuid, ${celina.accountId}::uuid, 'DELETED'::"public"."IssueEventType", ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_subscribers" ("issue_id","account_id","organization_id","created_at") VALUES (${acmeIssueAId}::uuid, ${celina.accountId}::uuid, ${acme}::uuid, ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."inbox_items" ("id","organization_id","recipient_account_id","kind","issue_id","actor_account_id","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${bartek.accountId}::uuid, 'ASSIGNED'::"public"."InboxItemKind", ${acmeIssueAId}::uuid, ${celina.accountId}::uuid, ${now})`,
      ),
    ).rejects.toThrow();

    // Złożone klucze obce między firmami (organization_id = globex przechodzi RLS, ale wskazuje rekord Acme)
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_comments" ("id","organization_id","team_id","issue_id","author_account_id","body","created_at","updated_at") VALUES (${uuidv7()}::uuid, ${globex}::uuid, ${globexTeamId}::uuid, ${acmeIssueAId}::uuid, ${celina.accountId}::uuid, 'Obcy komentarz', ${now}, ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."comment_mentions" ("comment_id","account_id","organization_id","created_at") VALUES (${acmeCommentAId}::uuid, ${celina.accountId}::uuid, ${globex}::uuid, ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."comment_reactions" ("id","organization_id","comment_id","account_id","emoji","created_at") VALUES (${uuidv7()}::uuid, ${globex}::uuid, ${acmeCommentAId}::uuid, ${celina.accountId}::uuid, '👍', ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_events" ("id","organization_id","team_id","issue_id","actor_account_id","type","created_at") VALUES (${uuidv7()}::uuid, ${globex}::uuid, ${globexTeamId}::uuid, ${acmeIssueAId}::uuid, ${celina.accountId}::uuid, 'CREATED'::"public"."IssueEventType", ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_subscribers" ("issue_id","account_id","organization_id","created_at") VALUES (${acmeIssueAId}::uuid, ${celina.accountId}::uuid, ${globex}::uuid, ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."inbox_items" ("id","organization_id","recipient_account_id","kind","issue_id","actor_account_id","created_at") VALUES (${uuidv7()}::uuid, ${globex}::uuid, ${celina.accountId}::uuid, 'ASSIGNED'::"public"."InboxItemKind", ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        celina,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."inbox_items" ("id","organization_id","recipient_account_id","kind","issue_id","actor_account_id","comment_id","created_at") VALUES (${uuidv7()}::uuid, ${globex}::uuid, ${celina.accountId}::uuid, 'MENTIONED'::"public"."InboxItemKind", ${globexIssueId}::uuid, ${anna.accountId}::uuid, ${acmeCommentAId}::uuid, ${now})`,
      ).catch((e) => e),
    );

    // Złożone klucze obce między zespołami i zadaniami w tej samej firmie (Acme)
    expectForeignKeyError(
      await withUser(
        db,
        anna,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_comments" ("id","organization_id","team_id","issue_id","author_account_id","body","created_at","updated_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueBId}::uuid, ${anna.accountId}::uuid, 'Zły zespół', ${now}, ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        anna,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."issue_events" ("id","organization_id","team_id","issue_id","actor_account_id","type","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeTeamAId}::uuid, ${acmeIssueBId}::uuid, ${anna.accountId}::uuid, 'CREATED'::"public"."IssueEventType", ${now})`,
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(
        db,
        anna,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."inbox_items" ("id","organization_id","recipient_account_id","kind","issue_id","actor_account_id","comment_id","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${bartek.accountId}::uuid, 'COMMENTED'::"public"."InboxItemKind", ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, ${acmeCommentBId}::uuid, ${now})`,
      ).catch((e) => e),
    );

    // Ograniczenia CHECK: niedozwolone emoji oraz zakaz wpisu skrzynki dla sprawcy
    await expect(
      withUser(
        db,
        anna,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."comment_reactions" ("id","organization_id","comment_id","account_id","emoji","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${acmeCommentAId}::uuid, ${anna.accountId}::uuid, '🔥', ${now})`,
      ),
    ).rejects.toThrow();
    await expect(
      withUser(
        db,
        anna,
        (tx) =>
          tx.$executeRaw`INSERT INTO "public"."inbox_items" ("id","organization_id","recipient_account_id","kind","issue_id","actor_account_id","created_at") VALUES (${uuidv7()}::uuid, ${acme}::uuid, ${anna.accountId}::uuid, 'ASSIGNED'::"public"."InboxItemKind", ${acmeIssueAId}::uuid, ${anna.accountId}::uuid, ${now})`,
      ),
    ).rejects.toThrow();

    // ── Tabela etapu 2b: issue_attachments (RLS, złożone FK i ograniczenia CHECK) ──
    const acmeAttachmentId = uuidv7();
    const validSha256 = "a".repeat(64);
    await withUser(db, anna, (tx) =>
      tx.issueAttachment.create({
        data: {
          id: acmeAttachmentId,
          organizationId: acme,
          teamId: acmeTeamAId,
          issueId: acmeIssueAId,
          uploaderAccountId: anna.accountId,
          fileName: "zrzut.png",
          contentType: "image/png",
          sizeBytes: 512,
          sha256: validSha256,
          storageKey: `organizations/${acme}/issues/${acmeIssueAId}/attachments/${acmeAttachmentId}`,
        },
      }),
    );

    // Brak kontekstu -> 0 wierszy; inna firma (Globex) -> 0 wierszy; ta sama firma (Bartek) -> 1 wiersz
    expect(await db.issueAttachment.count()).toBe(0);
    expect(await withUser(db, celina, (tx) => tx.issueAttachment.count())).toBe(0);
    expect(await withUser(db, bartek, (tx) => tx.issueAttachment.count())).toBe(1);

    // Zapis z cudzym organization_id odrzucony przez RLS WITH CHECK
    await expect(
      withUser(db, celina, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            issueId: acmeIssueAId,
            uploaderAccountId: celina.accountId,
            fileName: "obcy.png",
            contentType: "image/png",
            sizeBytes: 128,
            sha256: validSha256,
            storageKey: `organizations/${acme}/issues/${acmeIssueAId}/attachments/${uuidv7()}`,
          },
        }),
      ),
    ).rejects.toThrow();

    // Złożony klucz obcy odrzuca wskazanie zadania z innej firmy lub innego zespołu
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            teamId: globexTeamId,
            issueId: acmeIssueAId,
            uploaderAccountId: celina.accountId,
            fileName: "obca-firma.png",
            contentType: "image/png",
            sizeBytes: 128,
            sha256: validSha256,
            storageKey: `organizations/${globex}/issues/${acmeIssueAId}/attachments/${uuidv7()}`,
          },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, anna, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            issueId: acmeIssueBId,
            uploaderAccountId: anna.accountId,
            fileName: "zly-zespol.png",
            contentType: "image/png",
            sizeBytes: 128,
            sha256: validSha256,
            storageKey: `organizations/${acme}/issues/${acmeIssueBId}/attachments/${uuidv7()}`,
          },
        }),
      ).catch((e) => e),
    );

    // Ograniczenia CHECK: size_bytes > 0, dozwolony content_type i format sha256
    await expect(
      withUser(db, anna, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            issueId: acmeIssueAId,
            uploaderAccountId: anna.accountId,
            fileName: "pusty.png",
            contentType: "image/png",
            sizeBytes: 0,
            sha256: validSha256,
            storageKey: `organizations/${acme}/issues/${acmeIssueAId}/attachments/${uuidv7()}`,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, anna, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            issueId: acmeIssueAId,
            uploaderAccountId: anna.accountId,
            fileName: "ikona.svg",
            contentType: "image/svg+xml",
            sizeBytes: 64,
            sha256: validSha256,
            storageKey: `organizations/${acme}/issues/${acmeIssueAId}/attachments/${uuidv7()}`,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, anna, (tx) =>
        tx.issueAttachment.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            issueId: acmeIssueAId,
            uploaderAccountId: anna.accountId,
            fileName: "zly-hash.bin",
            contentType: "application/octet-stream",
            sizeBytes: 64,
            sha256: "INVALID",
            storageKey: `organizations/${acme}/issues/${acmeIssueAId}/attachments/${uuidv7()}`,
          },
        }),
      ),
    ).rejects.toThrow();

    // ── Tabela integracji K-05: employee_absences (RLS, setTransactionOrganization i ograniczenia CHECK) ──
    const acmeEmployeeId = uuidv7();
    const acmeAbsenceId = uuidv7();
    await db.$transaction(async (tx) => {
      await setTransactionOrganization(tx, acme);
      await tx.employeeAbsence.create({
        data: {
          organizationId: acme,
          resourceId: acmeAbsenceId,
          employeeId: acmeEmployeeId,
          startDate: new Date("2026-12-07T00:00:00.000Z"),
          endDate: new Date("2026-12-11T00:00:00.000Z"),
          resourceVersion: 1,
        },
      });
    });

    // Brak kontekstu -> 0 wierszy; inna firma (Globex) -> 0 wierszy; ta sama firma (Bartek) -> 1 wiersz
    expect(await db.employeeAbsence.count()).toBe(0);
    expect(await withUser(db, celina, (tx) => tx.employeeAbsence.count())).toBe(0);
    expect(await withUser(db, bartek, (tx) => tx.employeeAbsence.count())).toBe(1);

    // Zapis z cudzym organization_id odrzucony przez RLS WITH CHECK
    await expect(
      withUser(db, celina, (tx) =>
        tx.employeeAbsence.create({
          data: {
            organizationId: acme,
            resourceId: uuidv7(),
            employeeId: acmeEmployeeId,
            startDate: new Date("2026-12-10T00:00:00.000Z"),
            endDate: new Date("2026-12-12T00:00:00.000Z"),
            resourceVersion: 1,
          },
        }),
      ),
    ).rejects.toThrow();

    // Ograniczenia CHECK: end_date >= start_date, resource_version >= 0 oraz niepusty resource_id
    await expect(
      withUser(db, anna, (tx) =>
        tx.employeeAbsence.create({
          data: {
            organizationId: acme,
            resourceId: uuidv7(),
            employeeId: acmeEmployeeId,
            startDate: new Date("2026-12-12T00:00:00.000Z"),
            endDate: new Date("2026-12-10T00:00:00.000Z"),
            resourceVersion: 1,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, anna, (tx) =>
        tx.employeeAbsence.create({
          data: {
            organizationId: acme,
            resourceId: uuidv7(),
            employeeId: acmeEmployeeId,
            startDate: new Date("2026-12-10T00:00:00.000Z"),
            endDate: new Date("2026-12-12T00:00:00.000Z"),
            resourceVersion: -1,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, anna, (tx) =>
        tx.employeeAbsence.create({
          data: {
            organizationId: acme,
            resourceId: "",
            employeeId: acmeEmployeeId,
            startDate: new Date("2026-12-10T00:00:00.000Z"),
            endDate: new Date("2026-12-12T00:00:00.000Z"),
            resourceVersion: 1,
          },
        }),
      ),
    ).rejects.toThrow();

    // ── Tabele projektów etapu 3a (RLS, złożone klucze obce i ograniczenia CHECK) ──
    const acmeProject1Id = uuidv7();
    const acmeProject2Id = uuidv7();
    const acmeMilestone1Id = uuidv7();
    const acmeMilestone2Id = uuidv7();
    const acmeUpdate1Id = uuidv7();
    const globexProjectId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.project.create({
        data: {
          id: acmeProject1Id,
          organizationId: acme,
          name: "Projekt RLS 1",
          color: "blue",
          creatorAccountId: anna.accountId,
          startDate: new Date("2026-12-01T00:00:00.000Z"),
          targetDate: new Date("2026-12-31T00:00:00.000Z"),
        },
      });
      await tx.project.create({
        data: {
          id: acmeProject2Id,
          organizationId: acme,
          name: "Projekt RLS 2",
          color: "green",
          creatorAccountId: anna.accountId,
        },
      });
      await tx.projectTeam.create({
        data: { organizationId: acme, projectId: acmeProject1Id, teamId: acmeTeamAId },
      });
      await tx.projectMember.create({
        data: { organizationId: acme, projectId: acmeProject1Id, accountId: bartek.accountId },
      });
      await tx.projectMilestone.create({
        data: {
          id: acmeMilestone1Id,
          organizationId: acme,
          projectId: acmeProject1Id,
          name: "Kamień 1",
        },
      });
      await tx.projectMilestone.create({
        data: {
          id: acmeMilestone2Id,
          organizationId: acme,
          projectId: acmeProject2Id,
          name: "Kamień 2",
        },
      });
      await tx.projectUpdate.create({
        data: {
          id: acmeUpdate1Id,
          organizationId: acme,
          projectId: acmeProject1Id,
          authorAccountId: anna.accountId,
          health: "ON_TRACK",
          body: "Wszystko zgodnie z planem",
        },
      });
    });

    await withUser(db, celina, async (tx) => {
      await tx.project.create({
        data: {
          id: globexProjectId,
          organizationId: globex,
          name: "Projekt Globex",
          color: "purple",
          creatorAccountId: celina.accountId,
        },
      });
    });

    const countProjectTables = async (runner: Pick<typeof db, "$queryRaw">) => {
      const p = await runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."projects"`;
      const pt = await runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."project_teams"`;
      const pm = await runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."project_members"`;
      const ml = await runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."project_milestones"`;
      const pu = await runner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "public"."project_updates"`;
      return {
        projects: p[0]!.n,
        projectTeams: pt[0]!.n,
        projectMembers: pm[0]!.n,
        projectMilestones: ml[0]!.n,
        projectUpdates: pu[0]!.n,
      };
    };

    // Brak kontekstu -> 0; inna firma (Globex) widzi wyłącznie swój projekt; Bartek (Acme) widzi dane Acme
    expect(await countProjectTables(db)).toEqual({
      projects: 0,
      projectTeams: 0,
      projectMembers: 0,
      projectMilestones: 0,
      projectUpdates: 0,
    });
    expect(await withUser(db, bartek, (tx) => countProjectTables(tx))).toEqual({
      projects: 2,
      projectTeams: 1,
      projectMembers: 1,
      projectMilestones: 2,
      projectUpdates: 1,
    });
    expect(await withUser(db, celina, (tx) => countProjectTables(tx))).toEqual({
      projects: 1,
      projectTeams: 0,
      projectMembers: 0,
      projectMilestones: 0,
      projectUpdates: 0,
    });

    // Zapis z cudzym organization_id odrzucony przez RLS WITH CHECK na wszystkich 5 tabelach projektów
    await expect(
      withUser(db, celina, (tx) =>
        tx.project.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            name: "Obcy projekt",
            color: "red",
            creatorAccountId: celina.accountId,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, celina, (tx) =>
        tx.projectTeam.create({
          data: { organizationId: acme, projectId: acmeProject1Id, teamId: acmeTeamBId },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, celina, (tx) =>
        tx.projectMember.create({
          data: { organizationId: acme, projectId: acmeProject1Id, accountId: celina.accountId },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, celina, (tx) =>
        tx.projectMilestone.create({
          data: { id: uuidv7(), organizationId: acme, projectId: acmeProject1Id, name: "Obcy kamień" },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, celina, (tx) =>
        tx.projectUpdate.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            projectId: acmeProject1Id,
            authorAccountId: celina.accountId,
            health: "OFF_TRACK",
            body: "Obca aktualizacja",
          },
        }),
      ),
    ).rejects.toThrow();

    // Złożone klucze obce odrzucają odwołania między firmami na wszystkich tabelach projektów i zadaniach
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.projectTeam.create({
          data: { organizationId: globex, projectId: acmeProject1Id, teamId: globexTeamId },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.projectTeam.create({
          data: { organizationId: globex, projectId: globexProjectId, teamId: acmeTeamAId },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.projectMember.create({
          data: { organizationId: globex, projectId: acmeProject1Id, accountId: celina.accountId },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.projectMilestone.create({
          data: { id: uuidv7(), organizationId: globex, projectId: acmeProject1Id, name: "Wstrzyknięty kamień" },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.projectUpdate.create({
          data: {
            id: uuidv7(),
            organizationId: globex,
            projectId: acmeProject1Id,
            authorAccountId: celina.accountId,
            health: "ON_TRACK",
            body: "Wstrzyknięta aktualizacja",
          },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, celina, (tx) =>
        tx.issue.update({
          where: { id: globexIssueId },
          data: { projectId: acmeProject1Id },
        }),
      ).catch((e) => e),
    );

    // Złożony klucz obcy kamienia milowego (organization_id, project_id, project_milestone_id) odrzuca kamień innego projektu
    expectForeignKeyError(
      await withUser(db, anna, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            number: 10,
            title: "Kamień z innego projektu",
            stateId: acmeStateAId,
            creatorAccountId: anna.accountId,
            projectId: acmeProject1Id,
            projectMilestoneId: acmeMilestone2Id,
          },
        }),
      ).catch((e) => e),
    );

    // Ograniczenie CHECK issues_milestone_requires_project_check: kamień milowy wymaga ustawionego project_id
    await expect(
      withUser(db, anna, (tx) =>
        tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: acmeTeamAId,
            number: 11,
            title: "Kamień bez projektu",
            stateId: acmeStateAId,
            creatorAccountId: anna.accountId,
            projectId: null,
            projectMilestoneId: acmeMilestone1Id,
          },
        }),
      ),
    ).rejects.toThrow(/issues_milestone_requires_project_check|23514|check/i);

    // Ograniczenie CHECK projects_dates_order_check: target_date >= start_date
    await expect(
      withUser(db, anna, (tx) =>
        tx.project.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            name: "Odwrócone daty",
            color: "orange",
            creatorAccountId: anna.accountId,
            startDate: new Date("2026-12-20T00:00:00.000Z"),
            targetDate: new Date("2026-12-10T00:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toThrow(/projects_dates_order_check|23514|check/i);
  });

  it("atomowo przydziela kolejne numery zadań przy równoległym tworzeniu bez kolizji i luk", async () => {
    const parallelTeamId = uuidv7();
    const parallelStateId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.team.create({
        data: { id: parallelTeamId, organizationId: acme, key: "PAR", name: "Równoległy", nextIssueNumber: 1 },
      });
      await tx.workflowState.create({
        data: {
          id: parallelStateId,
          organizationId: acme,
          teamId: parallelTeamId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
    });

    const createOne = (index: number) =>
      withUser(db, anna, async (tx) => {
        const rows = await tx.$queryRaw<{ number: number }[]>`
          UPDATE "public"."teams"
          SET "next_issue_number" = "next_issue_number" + 1,
              "updated_at" = CURRENT_TIMESTAMP
          WHERE "id" = ${parallelTeamId}::uuid
            AND "archived_at" IS NULL
          RETURNING ("next_issue_number" - 1) AS "number"
        `;
        const number = rows[0]!.number;
        await tx.issue.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            teamId: parallelTeamId,
            number,
            title: `Zadanie równoległe ${index}`,
            stateId: parallelStateId,
            creatorAccountId: anna.accountId,
            sortOrder: number * 1000,
          },
        });
        return number;
      });

    const numbers = await Promise.all(Array.from({ length: 12 }, (_, i) => createOne(i)));
    expect([...numbers].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // Wycofana transakcja nie zostawia luki w numeracji
    await expect(
      withUser(db, anna, async (tx) => {
        await tx.$queryRaw`
          UPDATE "public"."teams"
          SET "next_issue_number" = "next_issue_number" + 1,
              "updated_at" = CURRENT_TIMESTAMP
          WHERE "id" = ${parallelTeamId}::uuid
          RETURNING ("next_issue_number" - 1) AS "number"
        `;
        throw new Error("celowe wycofanie transakcji");
      }),
    ).rejects.toThrow(/celowe wycofanie/);

    const nextNumber = await createOne(13);
    expect(nextNumber).toBe(13);

    const team = await withUser(db, anna, (tx) => tx.team.findUnique({ where: { id: parallelTeamId } }));
    expect(team?.nextIssueNumber).toBe(14);
  });

  it("uzupełnienie obserwujących (backfill z migracji 20261127050000) dodaje twórcę i przypisanego aktywnych zadań oraz jest idempotentne", async () => {
    const backfillTeamId = uuidv7();
    const backfillStateId = uuidv7();
    const activeAssignedIssueId = uuidv7();
    const activeSelfIssueId = uuidv7();
    const deletedIssueId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.team.create({
        data: { id: backfillTeamId, organizationId: acme, key: "BFL", name: "Backfill", nextIssueNumber: 4 },
      });
      await tx.workflowState.create({
        data: {
          id: backfillStateId,
          organizationId: acme,
          teamId: backfillTeamId,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.issue.createMany({
        data: [
          {
            id: activeAssignedIssueId,
            organizationId: acme,
            teamId: backfillTeamId,
            number: 1,
            title: "Aktywne z przypisanym",
            stateId: backfillStateId,
            creatorAccountId: anna.accountId,
            assigneeAccountId: bartek.accountId,
          },
          {
            id: activeSelfIssueId,
            organizationId: acme,
            teamId: backfillTeamId,
            number: 2,
            title: "Aktywne przypisane sobie",
            stateId: backfillStateId,
            creatorAccountId: anna.accountId,
            assigneeAccountId: anna.accountId,
          },
          {
            id: deletedIssueId,
            organizationId: acme,
            teamId: backfillTeamId,
            number: 3,
            title: "Usunięte zadanie",
            stateId: backfillStateId,
            creatorAccountId: anna.accountId,
            assigneeAccountId: bartek.accountId,
            deletedAt: new Date(),
          },
        ],
      });

      // Uruchamiamy dokładnie instrukcje backfillu z migracji dwukrotnie, aby potwierdzić wynik i idempotentność
      for (let run = 0; run < 2; run++) {
        await tx.$executeRaw`
          INSERT INTO "public"."issue_subscribers" ("issue_id", "account_id", "organization_id", "created_at")
          SELECT "id", "creator_account_id", "organization_id", "created_at"
          FROM "public"."issues"
          WHERE "deleted_at" IS NULL AND "team_id" = ${backfillTeamId}::uuid
          ON CONFLICT ("issue_id", "account_id") DO NOTHING
        `;
        await tx.$executeRaw`
          INSERT INTO "public"."issue_subscribers" ("issue_id", "account_id", "organization_id", "created_at")
          SELECT "id", "assignee_account_id", "organization_id", "created_at"
          FROM "public"."issues"
          WHERE "deleted_at" IS NULL
            AND "assignee_account_id" IS NOT NULL
            AND "team_id" = ${backfillTeamId}::uuid
          ON CONFLICT ("issue_id", "account_id") DO NOTHING
        `;
      }

      const rows = await tx.$queryRaw<{ issueId: string; accountId: string }[]>`
        SELECT "issue_id"::text AS "issueId", "account_id"::text AS "accountId"
        FROM "public"."issue_subscribers"
        WHERE "issue_id" = ANY(${[activeAssignedIssueId, activeSelfIssueId, deletedIssueId]}::uuid[])
        ORDER BY "issue_id" ASC, "account_id" ASC
      `;

      const expected = [
        { issueId: activeAssignedIssueId, accountId: anna.accountId },
        { issueId: activeAssignedIssueId, accountId: bartek.accountId },
        { issueId: activeSelfIssueId, accountId: anna.accountId },
      ].sort((a, b) => a.issueId.localeCompare(b.issueId) || a.accountId.localeCompare(b.accountId));

      expect(rows).toEqual(expected);
    });
  });

  it("sesje przeglądarki i tabele kanału zdarzeń są dostępne dla kivo_tasks_app bez ustawionej firmy", async () => {
    const sessionId = `skrot-${uuidv7()}`;
    await db.session.create({
      data: {
        id: sessionId,
        accountId: anna.accountId,
        organizationId: acme,
        expiresAt: new Date(Date.now() + 60_000),
        data: "x",
      },
    });
    expect((await db.session.findUnique({ where: { id: sessionId } }))?.accountId).toBe(anna.accountId);
    await db.session.delete({ where: { id: sessionId } });

    await db.eventFeedCursor.upsert({
      where: { id: "core-rls-test" },
      create: { id: "core-rls-test", sequence: "42" },
      update: { sequence: "42" },
    });
    expect((await db.eventFeedCursor.findUnique({ where: { id: "core-rls-test" } }))?.sequence).toBe("42");

    const eventId = uuidv7();
    await db.processedEvent.create({
      data: { consumer: "kivotasks-rls-test", eventId, processedAt: new Date() },
    });
    expect(
      await db.processedEvent.findUnique({
        where: { consumer_eventId: { consumer: "kivotasks-rls-test", eventId } },
      }),
    ).not.toBeNull();
  });

  it("instalacja GitHub jest widoczna tylko w swojej firmie, a jej trasa i dziennik webhooków działają bez firmy", async () => {
    const installationId = uuidv7();
    const githubInstallationId = BigInt(Date.now());
    const installation = {
      githubInstallationId,
      accountLogin: "acme",
      accountType: "ORGANIZATION",
      repositorySelection: "ALL",
      connectedByAccountId: anna.accountId,
    } as const;
    await withUser(db, anna, (tx) =>
      tx.githubInstallation.create({ data: { ...installation, id: installationId, organizationId: acme } }),
    );
    await db.githubInstallationRoute.create({ data: { githubInstallationId, organizationId: acme } });
    expect((await db.githubInstallationRoute.findUnique({ where: { githubInstallationId } }))?.organizationId).toBe(
      acme,
    );

    expect(
      await withUser(db, celina, (tx) => tx.githubInstallation.findMany({ where: { id: installationId } })),
    ).toEqual([]);
    await expect(
      withUser(db, celina, (tx) =>
        tx.githubInstallation.create({
          data: {
            ...installation,
            githubInstallationId: githubInstallationId + 1n,
            id: uuidv7(),
            organizationId: acme,
          },
        }),
      ),
    ).rejects.toThrow();

    const deliveryId = `rls-${uuidv7()}`;
    await db.githubWebhookDelivery.create({
      data: { deliveryId, event: "ping", githubInstallationId, organizationId: acme, result: "IGNORED" },
    });
    await db.githubWebhookDelivery.delete({ where: { deliveryId } });

    await withUser(db, anna, (tx) => tx.githubInstallation.delete({ where: { id: installationId } }));
    expect(await db.githubInstallationRoute.findUnique({ where: { githubInstallationId } })).toBeNull();
  });

  it("rola aplikacji nie widzi historii migracji", async () => {
    await expect(db.$queryRaw`SELECT count(*) FROM public._prisma_migrations`).rejects.toThrow(/permission denied/);
  });
});

describe("RLS i ograniczenia czasu pracy na zadaniach oraz outboxu zdarzeń (K-09, ADR-0115)", () => {
  // Osobne firmy, żeby klucz zespołu nie zderzał się z innymi testami
  const firmA = uuidv7();
  const firmB = uuidv7();
  const ania: Actor = { organizationId: firmA, accountId: uuidv7() };
  const cyryl: Actor = { organizationId: firmB, accountId: uuidv7() };
  const aniaEmployee = uuidv7();
  const cyrylEmployee = uuidv7();
  const now = new Date("2026-12-16T08:00:00.000Z");

  async function seedIssue(actor: Actor): Promise<string> {
    const teamId = uuidv7();
    const stateId = uuidv7();
    const issueId = uuidv7();
    await withUser(db, actor, async (tx) => {
      await tx.team.create({
        data: { id: teamId, organizationId: actor.organizationId, key: "CZS", name: "Czas", nextIssueNumber: 2 },
      });
      await tx.workflowState.create({
        data: {
          id: stateId,
          organizationId: actor.organizationId,
          teamId,
          name: "W toku",
          category: "STARTED",
          color: "blue",
          position: 0,
        },
      });
      await tx.issue.create({
        data: {
          id: issueId,
          organizationId: actor.organizationId,
          teamId,
          number: 1,
          title: "Wymiana akumulatora",
          stateId,
          priority: 2,
          creatorAccountId: actor.accountId,
          sortOrder: 1000,
        },
      });
    });
    return issueId;
  }

  it("zwykły kontekst firmy i proces wysyłający nie mogą usuwać wierszy outboxu zdarzeń", async () => {
    const id = uuidv7();
    const publishedAt = new Date("2026-12-16T08:00:05.000Z");
    await withUser(db, ania, (tx) =>
      tx.outboxEvent.create({
        data: {
          id,
          organizationId: firmA,
          type: "kivotasks.time_log.daily_total_changed",
          version: 1,
          resourceType: "employee_day",
          resourceId: `${aniaEmployee}:2098-12-15`,
          resourceVersion: 1,
          payload: { employeeId: aniaEmployee, date: "2098-12-15", minutes: 90 },
          occurredAt: now,
          nextAttemptAt: now,
          publishedAt,
        },
      }),
    );

    expect(await withUser(db, ania, (tx) => tx.outboxEvent.deleteMany({ where: { id } }))).toEqual({ count: 0 });
    expect(await withOutboxWorker(db, (tx) => tx.outboxEvent.deleteMany({ where: { id } }))).toEqual({ count: 0 });
  });

  it("izoluje wpisy czasu i liczniki między firmami i pilnuje zakresu minut, notatki i odcinka licznika", async () => {
    const issueA = await seedIssue(ania);
    const issueB = await seedIssue(cyryl);
    const entryA = uuidv7();
    const entryB = uuidv7();

    await withUser(db, ania, async (tx) => {
      await tx.issueTimeEntry.create({
        data: {
          id: entryA,
          organizationId: firmA,
          issueId: issueA,
          accountId: ania.accountId,
          employeeId: aniaEmployee,
          workDate: new Date("2026-12-16"),
          minutes: 90,
          note: "Rozmowa z serwisem",
          source: "TIMER",
          startedAt: new Date("2026-12-16T07:10:00.000Z"),
          endedAt: new Date("2026-12-16T08:40:00.000Z"),
        },
      });
      await tx.issueTimer.create({
        data: {
          organizationId: firmA,
          accountId: ania.accountId,
          employeeId: aniaEmployee,
          issueId: issueA,
          startedAt: now,
        },
      });
    });
    await withUser(db, cyryl, (tx) =>
      tx.issueTimeEntry.create({
        data: {
          id: entryB,
          organizationId: firmB,
          issueId: issueB,
          accountId: cyryl.accountId,
          employeeId: cyrylEmployee,
          workDate: new Date("2026-12-16"),
          minutes: 45,
          source: "MANUAL",
        },
      }),
    );

    const ids = { id: { in: [entryA, entryB] } };
    expect(await withUser(db, ania, (tx) => tx.issueTimeEntry.count({ where: ids }))).toBe(1);
    expect(await withUser(db, cyryl, (tx) => tx.issueTimeEntry.count({ where: ids }))).toBe(1);
    expect(await db.issueTimeEntry.count({ where: ids })).toBe(0);
    expect(await withUser(db, cyryl, (tx) => tx.issueTimer.count({ where: { organizationId: firmA } }))).toBe(0);

    // Cudza firma, zadanie z innej firmy (klucz obcy z organization_id), drugi licznik tej samej osoby
    await expect(
      withUser(db, cyryl, (tx) =>
        tx.issueTimeEntry.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            issueId: issueA,
            accountId: cyryl.accountId,
            employeeId: cyrylEmployee,
            workDate: new Date("2026-12-16"),
            minutes: 10,
            source: "MANUAL",
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, cyryl, (tx) =>
        tx.issueTimeEntry.create({
          data: {
            id: uuidv7(),
            organizationId: firmB,
            issueId: issueA,
            accountId: cyryl.accountId,
            employeeId: cyrylEmployee,
            workDate: new Date("2026-12-16"),
            minutes: 10,
            source: "MANUAL",
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, ania, (tx) =>
        tx.issueTimer.create({
          data: {
            organizationId: firmA,
            accountId: ania.accountId,
            employeeId: aniaEmployee,
            issueId: issueA,
            startedAt: now,
          },
        }),
      ),
    ).rejects.toThrow();

    // CHECK: minuty 1–1440, notatka do 500 znaków, wpis ręczny bez odcinka, odcinek licznika najwyżej 24 h
    const base = {
      organizationId: firmA,
      issueId: issueA,
      accountId: ania.accountId,
      employeeId: aniaEmployee,
      workDate: new Date("2026-12-16"),
    };
    const invalid = [
      { ...base, minutes: 0, source: "MANUAL" as const },
      { ...base, minutes: 1441, source: "MANUAL" as const },
      { ...base, minutes: 10, note: "x".repeat(501), source: "MANUAL" as const },
      { ...base, minutes: 10, note: "", source: "MANUAL" as const },
      { ...base, minutes: 10, source: "MANUAL" as const, startedAt: now, endedAt: new Date(now.getTime() + 600_000) },
      { ...base, minutes: 10, source: "TIMER" as const },
      { ...base, minutes: 10, source: "TIMER" as const, startedAt: now, endedAt: now },
      {
        ...base,
        minutes: 1440,
        source: "TIMER" as const,
        startedAt: now,
        endedAt: new Date(now.getTime() + 25 * 3_600_000),
      },
    ];
    for (const data of invalid) {
      await expect(
        withUser(db, ania, (tx) => tx.issueTimeEntry.create({ data: { id: uuidv7(), ...data } })),
      ).rejects.toThrow();
    }
  });

  it("izoluje outbox w withUser, a withOutboxWorker widzi i oznacza wysyłkę bez INSERT i bez zmiany koperty", async () => {
    const eventA = uuidv7();
    const eventB = uuidv7();
    const resourceA = `${aniaEmployee}:2098-12-16`;
    const envelope = (
      organizationId: string,
      id: string,
      resourceId: string,
      employeeId: string,
      resourceVersion = 1,
    ) => ({
      id,
      organizationId,
      type: "kivotasks.time_log.daily_total_changed",
      version: 1,
      resourceType: "employee_day",
      resourceId,
      resourceVersion,
      payload: { employeeId, date: "2098-12-16", minutes: 90 },
      occurredAt: now,
      nextAttemptAt: now,
    });

    await withUser(db, ania, (tx) => tx.outboxEvent.create({ data: envelope(firmA, eventA, resourceA, aniaEmployee) }));
    await withUser(db, cyryl, (tx) =>
      tx.outboxEvent.create({ data: envelope(firmB, eventB, `${cyrylEmployee}:2098-12-16`, cyrylEmployee) }),
    );

    const ids = { id: { in: [eventA, eventB] } };
    expect(await withUser(db, ania, (tx) => tx.outboxEvent.count({ where: ids }))).toBe(1);
    expect(await withUser(db, cyryl, (tx) => tx.outboxEvent.count({ where: ids }))).toBe(1);
    expect(await db.outboxEvent.count({ where: ids })).toBe(0);

    // Firma nie zapisze zdarzenia dla innej firmy
    await expect(
      withUser(db, ania, (tx) =>
        tx.outboxEvent.create({ data: envelope(firmB, uuidv7(), `${cyrylEmployee}:2098-12-17`, cyrylEmployee) }),
      ),
    ).rejects.toThrow();

    // Proces wysyłający widzi oba wiersze i oznacza wysyłkę, ale nie widzi wpisów czasu i nie dopisze zdarzenia
    expect(await withOutboxWorker(db, (tx) => tx.outboxEvent.count({ where: ids }))).toBe(2);
    expect(await withOutboxWorker(db, (tx) => tx.issueTimeEntry.count())).toBe(0);
    await withOutboxWorker(db, (tx) =>
      tx.outboxEvent.updateMany({ where: ids, data: { publishedAt: new Date("2026-12-16T08:00:05.000Z") } }),
    );
    expect(await db.outboxEvent.count({ where: ids })).toBe(0);
    await expect(
      withOutboxWorker(db, (tx) =>
        tx.outboxEvent.create({ data: envelope(firmA, uuidv7(), `${aniaEmployee}:2098-12-18`, aniaEmployee) }),
      ),
    ).rejects.toThrow();

    // Koperta jest niezmienna, obcy prefiks typu i powtórzona wersja zasobu są odrzucane
    await expect(
      withOutboxWorker(db, (tx) => tx.outboxEvent.update({ where: { id: eventA }, data: { payload: { minutes: 1 } } })),
    ).rejects.toThrow(/niezmienna/);
    await expect(
      withUser(db, ania, (tx) =>
        tx.outboxEvent.create({
          data: {
            ...envelope(firmA, uuidv7(), `${aniaEmployee}:2098-12-19`, aniaEmployee),
            type: "hirahr.absence.approved",
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, ania, (tx) => tx.outboxEvent.create({ data: envelope(firmA, uuidv7(), resourceA, aniaEmployee) })),
    ).rejects.toThrow();
  });
});

describe("Kolejka e-maili o wpisach w skrzynce i przypomnienia o terminach (K-14)", () => {
  const firmA = uuidv7();
  const firmB = uuidv7();
  const ania: Actor = { organizationId: firmA, accountId: uuidv7() };
  const jan: Actor = { organizationId: firmA, accountId: uuidv7() };
  const cyryl: Actor = { organizationId: firmB, accountId: uuidv7() };

  let teamCounter = 0;

  async function seedIssue(actor: Actor): Promise<string> {
    teamCounter += 1;
    const teamId = uuidv7();
    const stateId = uuidv7();
    const issueId = uuidv7();
    await withUser(db, actor, async (tx) => {
      await tx.team.create({
        data: {
          id: teamId,
          organizationId: actor.organizationId,
          key: `PW${String.fromCharCode(64 + teamCounter)}`,
          name: "Powiadomienia",
          nextIssueNumber: 2,
        },
      });
      await tx.workflowState.create({
        data: {
          id: stateId,
          organizationId: actor.organizationId,
          teamId,
          name: "W toku",
          category: "STARTED",
          color: "blue",
          position: 0,
        },
      });
      await tx.issue.create({
        data: {
          id: issueId,
          organizationId: actor.organizationId,
          teamId,
          number: 1,
          title: "Sprawdzić skaner",
          stateId,
          priority: 2,
          creatorAccountId: actor.accountId,
          sortOrder: 1000,
        },
      });
    });
    return issueId;
  }

  it("wyzwalacz dodaje do kolejki tylko wpisy z kategorią e-mail, a kolejka jest izolowana między firmami", async () => {
    const issueA = await seedIssue(jan);
    const issueB = await seedIssue(cyryl);
    const mentioned = uuidv7();
    const triage = uuidv7();
    const slaWarning = uuidv7();
    const timerStopped = uuidv7();
    const assignedB = uuidv7();

    await withUser(db, jan, async (tx) => {
      await tx.inboxItem.createMany({
        data: [
          {
            id: mentioned,
            organizationId: firmA,
            recipientAccountId: ania.accountId,
            kind: "MENTIONED",
            issueId: issueA,
            actorAccountId: jan.accountId,
          },
          {
            id: triage,
            organizationId: firmA,
            recipientAccountId: ania.accountId,
            kind: "TRIAGE_ACCEPTED",
            issueId: issueA,
            actorAccountId: jan.accountId,
          },
          {
            id: slaWarning,
            organizationId: firmA,
            recipientAccountId: ania.accountId,
            kind: "SLA_WARNING",
            issueId: issueA,
          },
          {
            id: timerStopped,
            organizationId: firmA,
            recipientAccountId: ania.accountId,
            kind: "TIMER_AUTO_STOPPED",
            issueId: issueA,
          },
        ],
      });
    });
    await withUser(db, cyryl, (tx) =>
      tx.inboxItem.create({
        data: {
          id: assignedB,
          organizationId: firmB,
          recipientAccountId: uuidv7(),
          kind: "ASSIGNED",
          issueId: issueB,
          actorAccountId: cyryl.accountId,
        },
      }),
    );

    const all = { inboxItemId: { in: [mentioned, triage, slaWarning, timerStopped, assignedB] } };
    const firmARows = await withUser(db, ania, (tx) =>
      tx.inboxEmailOutbox.findMany({
        where: all,
        select: { inboxItemId: true, state: true, attempts: true, sentAt: true },
      }),
    );
    expect(firmARows.map((row) => row.inboxItemId).sort()).toEqual([mentioned, slaWarning].sort());
    expect(firmARows.every((row) => row.state === "PENDING" && row.attempts === 0 && row.sentAt === null)).toBe(true);
    expect(await withUser(db, cyryl, (tx) => tx.inboxEmailOutbox.count({ where: all }))).toBe(1);
    expect(await db.inboxEmailOutbox.count({ where: all })).toBe(0);

    // Inna firma nie zmieni cudzej kolejki ani nie doda do niej wiersza
    expect(
      await withUser(db, cyryl, (tx) =>
        tx.inboxEmailOutbox.updateMany({ where: { inboxItemId: mentioned }, data: { attempts: 5 } }),
      ),
    ).toEqual({ count: 0 });
    await expect(
      withUser(db, cyryl, (tx) => tx.inboxEmailOutbox.create({ data: { inboxItemId: triage, organizationId: firmA } })),
    ).rejects.toThrow();

    // Stan SENT tylko z datą wysyłki; usunięcie wpisu usuwa wiersz kolejki
    await expect(
      withUser(db, ania, (tx) =>
        tx.inboxEmailOutbox.update({ where: { inboxItemId: mentioned }, data: { state: "SENT" } }),
      ),
    ).rejects.toThrow();
    await withUser(db, ania, (tx) => tx.inboxItem.delete({ where: { id: mentioned } }));
    expect(await withUser(db, ania, (tx) => tx.inboxEmailOutbox.count({ where: all }))).toBe(1);
  });

  it("daje jedno przypomnienie na zadanie, osobę, rodzaj i termin, a termin tylko przy przypomnieniach", async () => {
    const issueA = await seedIssue(jan);
    const reminder = (kind: "DUE_SOON" | "OVERDUE", dueDate: string) => ({
      id: uuidv7(),
      organizationId: firmA,
      recipientAccountId: ania.accountId,
      kind,
      issueId: issueA,
      dueDate: new Date(dueDate),
    });

    const first = reminder("DUE_SOON", "2026-12-21");
    await withUser(db, jan, (tx) => tx.inboxItem.create({ data: first }));
    expect(await withUser(db, ania, (tx) => tx.inboxEmailOutbox.count({ where: { inboxItemId: first.id } }))).toBe(1);

    await expect(
      withUser(db, jan, (tx) => tx.inboxItem.create({ data: reminder("DUE_SOON", "2026-12-21") })),
    ).rejects.toThrow();
    await withUser(db, jan, async (tx) => {
      await tx.inboxItem.create({ data: reminder("OVERDUE", "2026-12-21") });
      await tx.inboxItem.create({ data: reminder("DUE_SOON", "2026-12-28") });
    });

    await expect(
      withUser(db, jan, (tx) =>
        tx.inboxItem.create({
          data: { ...reminder("DUE_SOON", "2026-12-30"), kind: "MENTIONED", actorAccountId: jan.accountId },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, jan, (tx) =>
        tx.inboxItem.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            recipientAccountId: ania.accountId,
            kind: "OVERDUE",
            issueId: issueA,
          },
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("Podzadania szablonów zadań (etap 4a, K-07)", () => {
  const firmA = uuidv7();
  const firmB = uuidv7();
  const ania: Actor = { organizationId: firmA, accountId: uuidv7() };
  const cyryl: Actor = { organizationId: firmB, accountId: uuidv7() };

  afterAll(async () => {
    for (const actor of [ania, cyryl]) {
      await withUser(db, actor, async (tx) => {
        await tx.issueTemplateSubtask.deleteMany({});
        await tx.issueTemplate.deleteMany({});
        await tx.team.deleteMany({});
      });
    }
  });

  it("izoluje podzadania szablonów między firmami, pilnuje złożonych FK, CHECK i kaskadowego usuwania", async () => {
    const teamA1 = uuidv7();
    const teamA2 = uuidv7();
    const teamB = uuidv7();
    const templateA1 = uuidv7();
    const templateA2 = uuidv7();
    const templateB = uuidv7();
    const subtaskA = uuidv7();
    const subtaskB = uuidv7();

    await withUser(db, ania, async (tx) => {
      await tx.team.create({ data: { id: teamA1, organizationId: firmA, key: "TPL", name: "IT" } });
      await tx.team.create({ data: { id: teamA2, organizationId: firmA, key: "HRX", name: "Kadry" } });
      await tx.issueTemplate.create({
        data: {
          id: templateA1,
          organizationId: firmA,
          teamId: teamA1,
          name: "Wdrożenie",
          createdByAccountId: ania.accountId,
        },
      });
      await tx.issueTemplate.create({
        data: {
          id: templateA2,
          organizationId: firmA,
          teamId: teamA2,
          name: "Odejście",
          createdByAccountId: ania.accountId,
        },
      });
      await tx.issueTemplateSubtask.create({
        data: {
          id: subtaskA,
          organizationId: firmA,
          teamId: teamA1,
          templateId: templateA1,
          position: 0,
          title: "Przygotuj laptop",
          description: "Zainstalować system",
          assigneeKind: "ACCOUNT",
          assigneeAccountId: ania.accountId,
          dueOffsetDays: -3,
        },
      });
    });

    await withUser(db, cyryl, async (tx) => {
      await tx.team.create({ data: { id: teamB, organizationId: firmB, key: "GLB", name: "Globex" } });
      await tx.issueTemplate.create({
        data: {
          id: templateB,
          organizationId: firmB,
          teamId: teamB,
          name: "Wdrożenie B",
          createdByAccountId: cyryl.accountId,
        },
      });
      await tx.issueTemplateSubtask.create({
        data: {
          id: subtaskB,
          organizationId: firmB,
          teamId: teamB,
          templateId: templateB,
          position: 0,
          title: "Karta dostępu",
          assigneeKind: "PERSON",
          dueOffsetDays: 0,
        },
      });
    });

    // Izolacja RLS między firmami i brak dostępu bez withUser
    const scope = { id: { in: [subtaskA, subtaskB] } };
    expect(await withUser(db, ania, (tx) => tx.issueTemplateSubtask.count({ where: scope }))).toBe(1);
    expect(await withUser(db, cyryl, (tx) => tx.issueTemplateSubtask.count({ where: scope }))).toBe(1);
    expect(await db.issueTemplateSubtask.count({ where: scope })).toBe(0);

    // Zapis z cudzym organization_id odrzucony przez WITH CHECK
    await expect(
      withUser(db, cyryl, (tx) =>
        tx.issueTemplateSubtask.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            teamId: teamA1,
            templateId: templateA1,
            position: 1,
            title: "Obce podzadanie",
          },
        }),
      ),
    ).rejects.toThrow();

    // Złożony klucz obcy blokuje odwołanie do szablonu z innej firmy i z innego zespołu
    expectForeignKeyError(
      await withUser(db, cyryl, (tx) =>
        tx.issueTemplateSubtask.create({
          data: {
            id: uuidv7(),
            organizationId: firmB,
            teamId: teamB,
            templateId: templateA1,
            position: 1,
            title: "Obcy szablon",
          },
        }),
      ).catch((e) => e),
    );
    expectForeignKeyError(
      await withUser(db, ania, (tx) =>
        tx.issueTemplateSubtask.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            teamId: teamA2,
            templateId: templateA1,
            position: 1,
            title: "Zły zespół",
          },
        }),
      ).catch((e) => e),
    );

    // Unikalna pozycja w szablonie
    await expect(
      withUser(db, ania, (tx) =>
        tx.issueTemplateSubtask.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            teamId: teamA1,
            templateId: templateA1,
            position: 0,
            title: "Duplikat pozycji",
          },
        }),
      ),
    ).rejects.toThrow();

    // Ograniczenia CHECK: pozycja, długość tytułu i opisu, spójność osoby przypisanej, zakres przesunięcia
    const base = {
      organizationId: firmA,
      teamId: teamA1,
      templateId: templateA1,
      title: "Poprawne",
    };
    const invalidRows = [
      { ...base, position: -1 },
      { ...base, position: 50 },
      { ...base, position: 1, title: "" },
      { ...base, position: 1, title: "x".repeat(256) },
      { ...base, position: 1, description: "x".repeat(10_001) },
      { ...base, position: 1, assigneeKind: "ACCOUNT" as const, assigneeAccountId: null },
      { ...base, position: 1, assigneeKind: "NONE" as const, assigneeAccountId: ania.accountId },
      { ...base, position: 1, assigneeKind: "PERSON" as const, assigneeAccountId: ania.accountId },
      { ...base, position: 1, assigneeKind: "PERSON_MANAGER" as const, assigneeAccountId: ania.accountId },
      { ...base, position: 1, dueOffsetDays: -61 },
      { ...base, position: 1, dueOffsetDays: 61 },
    ];
    for (const data of invalidRows) {
      await expect(
        withUser(db, ania, (tx) => tx.issueTemplateSubtask.create({ data: { id: uuidv7(), ...data } })),
      ).rejects.toThrow();
    }

    // Usunięcie szablonu kaskadowo usuwa jego podzadania
    await withUser(db, ania, (tx) => tx.issueTemplate.delete({ where: { id: templateA1 } }));
    expect(await withUser(db, ania, (tx) => tx.issueTemplateSubtask.count({ where: { id: subtaskA } }))).toBe(0);
  });

  it("izoluje tabele reguł i list przyjęć i odejść, wymusza FK oraz częściowy indeks unikalny", async () => {
    const firmA = uuidv7();
    const firmB = uuidv7();
    const ania: Actor = { organizationId: firmA, accountId: uuidv7() };
    const cyryl: Actor = { organizationId: firmB, accountId: uuidv7() };
    const teamA1 = uuidv7();
    const teamA2 = uuidv7();
    const teamB = uuidv7();
    const stateA = uuidv7();
    const issueA = uuidv7();
    const templateA1 = uuidv7();
    const templateA2 = uuidv7();
    const templateB = uuidv7();
    const employeeA = uuidv7();
    const employeeB = uuidv7();
    const employmentA = uuidv7();
    const employmentB = uuidv7();
    const listA1 = uuidv7();
    const listB = uuidv7();

    await withUser(db, ania, async (tx) => {
      await tx.team.create({ data: { id: teamA1, organizationId: firmA, key: "IT", name: "IT" } });
      await tx.team.create({ data: { id: teamA2, organizationId: firmA, key: "HR", name: "Kadry" } });
      await tx.workflowState.create({
        data: {
          id: stateA,
          organizationId: firmA,
          teamId: teamA1,
          name: "Backlog",
          category: "BACKLOG",
          color: "gray",
          position: 0,
        },
      });
      await tx.issue.create({
        data: {
          id: issueA,
          organizationId: firmA,
          teamId: teamA1,
          number: 1,
          title: "Wdrożenie: Jan Kowalski",
          stateId: stateA,
          creatorAccountId: ania.accountId,
        },
      });
      await tx.issueTemplate.create({
        data: {
          id: templateA1,
          organizationId: firmA,
          teamId: teamA1,
          name: "Wdrożenie IT",
          createdByAccountId: ania.accountId,
        },
      });
      await tx.issueTemplate.create({
        data: {
          id: templateA2,
          organizationId: firmA,
          teamId: teamA2,
          name: "Wdrożenie HR",
          createdByAccountId: ania.accountId,
        },
      });
      await tx.personListRule.create({
        data: {
          organizationId: firmA,
          teamId: teamA1,
          kind: "COMPANY_JOIN",
          templateId: templateA1,
          updatedByAccountId: ania.accountId,
        },
      });
      await tx.personEmployment.create({
        data: {
          organizationId: firmA,
          resourceId: employmentA,
          employeeId: employeeA,
          startDate: new Date("2027-01-05"),
          startVersion: 1,
        },
      });
      await tx.personList.create({
        data: {
          id: listA1,
          organizationId: firmA,
          teamId: teamA1,
          kind: "COMPANY_JOIN",
          employeeId: employeeA,
          templateId: templateA1,
          creatorAccountId: ania.accountId,
          source: "HIRAHR",
          employmentResourceId: employmentA,
          occurredAt: new Date("2026-12-22T09:00:00.000Z"),
          referenceDate: new Date("2027-01-05"),
          status: "PENDING",
          issueId: issueA,
          syncAt: new Date("2026-12-22T09:05:00.000Z"),
        },
      });
      await tx.personListItem.create({
        data: {
          organizationId: firmA,
          listId: listA1,
          issueId: issueA,
          isParent: true,
          assigneeKind: "PERSON",
          dueOffsetDays: 0,
          plannedDueDate: new Date("2027-01-05"),
        },
      });
    });

    await withUser(db, cyryl, async (tx) => {
      await tx.team.create({ data: { id: teamB, organizationId: firmB, key: "GLB", name: "Globex" } });
      await tx.issueTemplate.create({
        data: {
          id: templateB,
          organizationId: firmB,
          teamId: teamB,
          name: "Wdrożenie B",
          createdByAccountId: cyryl.accountId,
        },
      });
      await tx.personListRule.create({
        data: {
          organizationId: firmB,
          teamId: teamB,
          kind: "COMPANY_JOIN",
          templateId: templateB,
          updatedByAccountId: cyryl.accountId,
        },
      });
      await tx.personEmployment.create({
        data: {
          organizationId: firmB,
          resourceId: employmentB,
          employeeId: employeeB,
          startDate: new Date("2027-02-01"),
          startVersion: 1,
        },
      });
      await tx.personList.create({
        data: {
          id: listB,
          organizationId: firmB,
          teamId: teamB,
          kind: "COMPANY_JOIN",
          employeeId: employeeB,
          creatorAccountId: cyryl.accountId,
          source: "CORE",
          occurredAt: new Date("2026-12-22T09:00:00.000Z"),
        },
      });
    });

    try {
      // Izolacja RLS między firmami i brak dostępu bez withUser
      expect(
        await withUser(db, ania, (tx) => tx.personListRule.count({ where: { teamId: { in: [teamA1, teamB] } } })),
      ).toBe(1);
      expect(
        await withUser(db, cyryl, (tx) => tx.personListRule.count({ where: { teamId: { in: [teamA1, teamB] } } })),
      ).toBe(1);
      expect(await db.personListRule.count({ where: { teamId: { in: [teamA1, teamB] } } })).toBe(0);

      expect(
        await withUser(db, ania, (tx) =>
          tx.personEmployment.count({ where: { resourceId: { in: [employmentA, employmentB] } } }),
        ),
      ).toBe(1);
      expect(
        await withUser(db, cyryl, (tx) =>
          tx.personEmployment.count({ where: { resourceId: { in: [employmentA, employmentB] } } }),
        ),
      ).toBe(1);
      expect(await db.personEmployment.count({ where: { resourceId: { in: [employmentA, employmentB] } } })).toBe(0);

      expect(await withUser(db, ania, (tx) => tx.personList.count({ where: { id: { in: [listA1, listB] } } }))).toBe(1);
      expect(await withUser(db, cyryl, (tx) => tx.personList.count({ where: { id: { in: [listA1, listB] } } }))).toBe(
        1,
      );
      expect(await db.personList.count({ where: { id: { in: [listA1, listB] } } })).toBe(0);

      expect(
        await withUser(db, ania, (tx) => tx.personListItem.count({ where: { listId: { in: [listA1, listB] } } })),
      ).toBe(1);
      expect(
        await withUser(db, cyryl, (tx) => tx.personListItem.count({ where: { listId: { in: [listA1, listB] } } })),
      ).toBe(0);
      expect(await db.personListItem.count({ where: { listId: { in: [listA1, listB] } } })).toBe(0);

      // Zapis z cudzym organization_id odrzucony przez WITH CHECK
      await expect(
        withUser(db, cyryl, (tx) =>
          tx.personListRule.create({
            data: {
              organizationId: firmA,
              teamId: teamA2,
              kind: "TEAM_JOIN",
              templateId: templateA2,
              updatedByAccountId: cyryl.accountId,
            },
          }),
        ),
      ).rejects.toThrow();

      // Reguła nie może wskazać szablonu innego zespołu
      expectForeignKeyError(
        await withUser(db, ania, (tx) =>
          tx.personListRule.create({
            data: {
              organizationId: firmA,
              teamId: teamA1,
              kind: "TEAM_JOIN",
              templateId: templateA2,
              updatedByAccountId: ania.accountId,
            },
          }),
        ).catch((e) => e),
      );

      // ON DELETE NO ACTION blokuje usunięcie szablonu używanego przez regułę
      expectForeignKeyError(
        await withUser(db, ania, (tx) => tx.issueTemplate.delete({ where: { id: templateA1 } })).catch((e) => e),
      );

      // Częściowy indeks unikalny: druga aktywna lista dla tego samego zatrudnienia jest odrzucana
      await expect(
        withUser(db, ania, (tx) =>
          tx.personList.create({
            data: {
              id: uuidv7(),
              organizationId: firmA,
              teamId: teamA1,
              kind: "COMPANY_JOIN",
              employeeId: employeeA,
              creatorAccountId: ania.accountId,
              source: "HIRAHR",
              employmentResourceId: employmentA,
              occurredAt: new Date("2026-12-22T09:10:00.000Z"),
              status: "PENDING",
            },
          }),
        ),
      ).rejects.toThrow();

      // Po oznaczeniu pierwszej listy jako CANCELLED można utworzyć drugą listę dla tego samego zatrudnienia
      await withUser(db, ania, (tx) => tx.personList.update({ where: { id: listA1 }, data: { status: "CANCELLED" } }));
      const listA2 = uuidv7();
      await withUser(db, ania, (tx) =>
        tx.personList.create({
          data: {
            id: listA2,
            organizationId: firmA,
            teamId: teamA1,
            kind: "COMPANY_JOIN",
            employeeId: employeeA,
            creatorAccountId: ania.accountId,
            source: "HIRAHR",
            employmentResourceId: employmentA,
            occurredAt: new Date("2026-12-22T09:15:00.000Z"),
            status: "PENDING",
          },
        }),
      );

      // Po ustawieniu cancel_requested_at również można utworzyć kolejną aktywną listę
      await withUser(db, ania, (tx) =>
        tx.personList.update({
          where: { id: listA2 },
          data: { cancelRequestedAt: new Date("2026-12-22T09:20:00.000Z") },
        }),
      );
      await withUser(db, ania, (tx) =>
        tx.personList.create({
          data: {
            id: uuidv7(),
            organizationId: firmA,
            teamId: teamA1,
            kind: "COMPANY_JOIN",
            employeeId: employeeA,
            creatorAccountId: ania.accountId,
            source: "HIRAHR",
            employmentResourceId: employmentA,
            occurredAt: new Date("2026-12-22T09:25:00.000Z"),
            status: "PENDING",
          },
        }),
      );

      // Ograniczenia CHECK
      await expect(
        withUser(db, ania, (tx) =>
          tx.personEmployment.create({
            data: { organizationId: firmA, resourceId: uuidv7(), employeeId: employeeA, startVersion: -1 },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        withUser(db, ania, (tx) =>
          tx.personList.create({
            data: {
              id: uuidv7(),
              organizationId: firmA,
              teamId: teamA1,
              kind: "COMPANY_LEAVE",
              employeeId: employeeA,
              creatorAccountId: ania.accountId,
              source: "CORE",
              occurredAt: new Date("2026-12-22T09:30:00.000Z"),
              attempts: -1,
            },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        withUser(db, ania, (tx) =>
          tx.personListItem.create({
            data: {
              organizationId: firmA,
              listId: listA2,
              issueId: issueA,
              assigneeKind: "NONE",
              dueOffsetDays: 61,
            },
          }),
        ),
      ).rejects.toThrow();

      // Usunięcie zadania kaskadowo usuwa person_list_items i powiązaną listę
      await withUser(db, ania, (tx) => tx.issue.delete({ where: { id: issueA } }));
      expect(await withUser(db, ania, (tx) => tx.personListItem.count({ where: { listId: listA1 } }))).toBe(0);
      expect(await withUser(db, ania, (tx) => tx.personList.count({ where: { id: listA1 } }))).toBe(0);
    } finally {
      for (const actor of [ania, cyryl]) {
        await withUser(db, actor, async (tx) => {
          await tx.personListItem.deleteMany({});
          await tx.personList.deleteMany({});
          await tx.personEmployment.deleteMany({});
          await tx.personListRule.deleteMany({});
          await tx.issueTemplate.deleteMany({});
          await tx.issue.deleteMany({});
          await tx.workflowState.deleteMany({});
          await tx.team.deleteMany({});
        });
      }
    }
  });
});
