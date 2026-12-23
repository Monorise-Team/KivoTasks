/**
 * K-26 (ADR-0120): usunięcie danych firmy z KivoTasks po końcu umowy.
 * Prawdziwy PostgreSQL z RLS, MinIO (S3), atrapa Core, lokalna zaślepka Slacka i atrapa fetch GitHuba.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { CreateBucketCommand, HeadBucketCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  hirahrAbsenceApproved,
  hirahrEmploymentStarting,
  organizationUnitUpdated,
  uuidv7,
} from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  isCompanyRemoved,
  markCompanyRemoved,
  Prisma,
  withCompanyRemoval,
  withOutboxWorker,
  withUser,
  type Tx,
} from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAttachmentStorageKey, buildOrganizationStoragePrefix } from "@/server/attachment-helpers";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { createKivoTasksDataDeletions, DELETED_MODELS, deleteCompanyData, KEPT_MODELS } from "@/server/data-deletions";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { putObject, resetFileStorageClient } from "@/server/file-storage";
import { resetGithubInstallationTokenCacheForTests } from "@/server/github-app";
import { encryptSlackToken } from "@/server/slack-tokens";
import { startFakeSlackApiServer, type FakeSlackApiServer } from "./helpers/slack-stub";

const FAKE_CORE_URL = "http://core.data-deletions.test";
const FAKE_GITHUB_API_URL = "https://api.github.data-deletions.test";
const CLIENT = { clientId: "kivotasks-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const SLACK_ENCRYPTION_KEY = `k1:${randomBytes(32).toString("base64")}`;

const TEST_S3_ENDPOINT = process.env.KIVOTASKS_TEST_S3_ENDPOINT ?? "http://127.0.0.1:9036";
const TEST_S3_REGION = process.env.KIVOTASKS_TEST_S3_REGION ?? "eu-central-1";
const TEST_S3_BUCKET = process.env.KIVOTASKS_TEST_S3_BUCKET ?? "kivo-tasks-attachments-test";
const TEST_S3_ACCESS_KEY = process.env.KIVOTASKS_TEST_S3_ACCESS_KEY_ID ?? "kivo_tasks_storage";
const TEST_S3_SECRET_KEY = process.env.KIVOTASKS_TEST_S3_SECRET_ACCESS_KEY ?? "kivo_tasks_storage_local";

const NON_RLS_COMPANY_TABLES = new Set([
  "company_removals",
  "sessions",
  "cycle_organizations",
  "team_organizations",
  "github_installation_routes",
  "github_webhook_deliveries",
  "slack_installation_routes",
  "slack_event_deliveries",
  "person_removals",
]);

const at = (value: string) => new Date(`${value}Z`);
const randomPositiveBigInt = () => BigInt(`0x${randomBytes(6).toString("hex")}`) + 1n;
const randomSlackTeamId = () => `T${randomBytes(8).toString("hex").toUpperCase()}`;

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

interface SeededCompany {
  readonly githubInstallationId: bigint;
  readonly slackToken: string;
  readonly attachmentKey: string;
  readonly orphanKey: string;
  readonly teamId: string;
  readonly stateId: string;
  readonly outboxEventId: string;
}

const originalFetch = globalThis.fetch;

let fakeCore: FakeCore;
let slackServer: FakeSlackApiServer;
let testS3: S3Client;
let githubPrivateKeyBase64: string;
let githubDeleteCalls: string[];
let failGithubUninstall = false;

let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let anna: Person;
let jan: Person;
let ola: Person;
let ewa: Person;
let acmeSeed: SeededCompany;
let betaSeed: SeededCompany;

const addPerson = (organization: FakeOrganizationBuilder, firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = organization.addEmployee({ firstName, lastName, products: ["kivotasks"] });
  return { organizationId: organization.id, accountId, employeeId };
};

async function ensureTestBucket(): Promise<void> {
  try {
    await testS3.send(new HeadBucketCommand({ Bucket: TEST_S3_BUCKET }));
  } catch {
    try {
      await testS3.send(new CreateBucketCommand({ Bucket: TEST_S3_BUCKET }));
    } catch (error) {
      const code = (error as { name?: string; Code?: string })?.name ?? (error as { Code?: string })?.Code;
      if (code !== "BucketAlreadyOwnedByYou" && code !== "BucketAlreadyExists") {
        throw error;
      }
    }
  }
}

async function objectExistsInS3(key: string): Promise<boolean> {
  try {
    await testS3.send(new HeadObjectCommand({ Bucket: TEST_S3_BUCKET, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/** Po jednym wierszu w każdej z 53 tabel firmy (z rodzicem i podzadaniem oraz plikami w S3). */
async function addRecords(person: Person, other: Person, teamKey: string): Promise<SeededCompany> {
  const db = getDb();
  const { organizationId, accountId, employeeId } = person;
  const teamId = uuidv7();
  const stateId = uuidv7();
  const labelId = uuidv7();
  const projectId = uuidv7();
  const milestoneId = uuidv7();
  const initiativeId = uuidv7();
  const cycleId = uuidv7();
  const importBatchId = uuidv7();
  const parentIssueId = uuidv7();
  const childIssueId = uuidv7();
  const commentId = uuidv7();
  const attachmentId = uuidv7();
  const inboxItemId = uuidv7();
  const templateId = uuidv7();
  const githubInstallRowId = uuidv7();
  const githubInstallationId = randomPositiveBigInt();
  const githubRepoId = uuidv7();
  const githubRepositoryId = randomPositiveBigInt();
  const githubPrId = uuidv7();
  const githubPullRequestId = randomPositiveBigInt();
  const slackInstallId = uuidv7();
  const slackTeamId = randomSlackTeamId();
  const slackToken = `xoxb-test-${randomBytes(8).toString("hex")}`;
  const personListId = uuidv7();
  const outboxEventId = uuidv7();
  const attachmentKey = buildAttachmentStorageKey({ organizationId, issueId: parentIssueId, attachmentId });
  const orphanKey = `${buildOrganizationStoragePrefix(organizationId)}issues/orphan/attachments/orphan-1`;
  const sentAt = at("2026-12-20T10:00:00");

  await db.teamOrganization.create({ data: { organizationId } });
  await db.cycleOrganization.create({ data: { organizationId } });
  await db.session.create({
    data: { id: uuidv7(), accountId, organizationId, expiresAt: at("2027-01-01T00:00:00"), data: "zaszyfrowane" },
  });
  await db.githubWebhookDelivery.create({
    data: {
      deliveryId: uuidv7(),
      event: "pull_request",
      action: "opened",
      githubInstallationId,
      organizationId,
      result: "PROCESSED",
      receivedAt: sentAt,
    },
  });
  await db.slackEventDelivery.create({
    data: {
      eventId: uuidv7(),
      eventType: "link_shared",
      slackTeamId,
      organizationId,
      result: "PROCESSED",
      receivedAt: sentAt,
    },
  });
  await db.personRemoval.create({
    data: {
      requestId: uuidv7(),
      organizationId,
      employeeId: uuidv7(),
      confirmedAt: at("2026-12-22T10:00:00"),
    },
  });

  await withUser(db, person, async (tx) => {
    await tx.outboxEvent.create({
      data: {
        id: outboxEventId,
        organizationId,
        type: "kivotasks.time_log.daily_total_changed",
        version: 1,
        resourceType: "employee_day",
        resourceId: `${employeeId}:2026-12-20`,
        resourceVersion: 1,
        payload: { employeeId, date: "2026-12-20", minutes: 60 },
        occurredAt: sentAt,
        publishedAt: sentAt,
      },
    });
    await tx.employeeAbsence.create({
      data: {
        organizationId,
        resourceId: uuidv7(),
        employeeId,
        startDate: at("2026-12-10T00:00:00"),
        endDate: at("2026-12-11T00:00:00"),
        resourceVersion: 1,
      },
    });
    await tx.personEmployment.create({
      data: {
        organizationId,
        resourceId: uuidv7(),
        employeeId,
        startDate: at("2026-12-01T00:00:00"),
        startVersion: 1,
        endVersion: 0,
      },
    });

    await tx.team.create({ data: { id: teamId, organizationId, key: teamKey, name: "Zespół" } });
    await tx.workflowState.create({
      data: { id: stateId, organizationId, teamId, name: "W toku", category: "STARTED", color: "blue", position: 0 },
    });
    await tx.label.create({ data: { id: labelId, organizationId, teamId, name: "Pilne", color: "red" } });

    await tx.project.create({
      data: { id: projectId, organizationId, name: "Projekt", color: "blue", creatorAccountId: accountId },
    });
    await tx.projectTeam.create({ data: { organizationId, projectId, teamId } });
    await tx.projectMember.create({ data: { organizationId, projectId, accountId } });
    await tx.projectMilestone.create({ data: { id: milestoneId, organizationId, projectId, name: "Kamień" } });
    await tx.projectUpdate.create({
      data: {
        id: uuidv7(),
        organizationId,
        projectId,
        authorAccountId: accountId,
        health: "ON_TRACK",
        body: "Zgodnie z planem",
      },
    });

    await tx.initiative.create({
      data: { id: initiativeId, organizationId, name: "Inicjatywa", creatorAccountId: accountId },
    });
    await tx.initiativeProject.create({ data: { organizationId, initiativeId, projectId } });

    await tx.cycle.create({
      data: {
        id: cycleId,
        organizationId,
        teamId,
        number: 1,
        startsOn: at("2026-12-14T00:00:00"),
        endsOn: at("2026-12-27T00:00:00"),
      },
    });
    await tx.importBatch.create({
      data: {
        id: importBatchId,
        organizationId,
        teamId,
        source: "CSV",
        status: "COMPLETED",
        fileName: "zadania.csv",
        fileSize: 120,
        rowCount: 1,
        importedCount: 1,
        skippedCount: 0,
        createdByAccountId: accountId,
      },
    });

    await tx.issue.create({
      data: {
        id: parentIssueId,
        organizationId,
        teamId,
        number: 1,
        title: "Zadanie nadrzędne",
        stateId,
        priority: 2,
        creatorAccountId: accountId,
        projectId,
        projectMilestoneId: milestoneId,
        cycleId,
        importBatchId,
      },
    });
    await tx.issue.create({
      data: {
        id: childIssueId,
        organizationId,
        teamId,
        number: 2,
        title: "Podzadanie",
        stateId,
        priority: 3,
        creatorAccountId: accountId,
        parentId: parentIssueId,
      },
    });
    await tx.issueLabel.create({ data: { issueId: parentIssueId, labelId, organizationId, teamId } });
    await tx.issueRelation.create({
      data: { id: uuidv7(), organizationId, issueId: parentIssueId, relatedIssueId: childIssueId, type: "BLOCKS" },
    });
    await tx.issueComment.create({
      data: { id: commentId, organizationId, teamId, issueId: parentIssueId, authorAccountId: accountId, body: "Ok" },
    });
    await tx.commentMention.create({ data: { commentId, accountId: other.accountId, organizationId } });
    await tx.commentReaction.create({ data: { id: uuidv7(), organizationId, commentId, accountId, emoji: "👍" } });
    await tx.issueEvent.create({
      data: {
        id: uuidv7(),
        organizationId,
        teamId,
        issueId: parentIssueId,
        actorAccountId: accountId,
        type: "CREATED",
        after: { title: "Zadanie nadrzędne" },
      },
    });
    await tx.issueAttachment.create({
      data: {
        id: attachmentId,
        organizationId,
        teamId,
        issueId: parentIssueId,
        uploaderAccountId: accountId,
        fileName: "plik.txt",
        contentType: "application/octet-stream",
        sizeBytes: 5,
        sha256: "a".repeat(64),
        storageKey: attachmentKey,
      },
    });
    await tx.issueSubscriber.create({ data: { issueId: parentIssueId, accountId, organizationId } });
    await tx.inboxItem.create({
      data: {
        id: inboxItemId,
        organizationId,
        recipientAccountId: other.accountId,
        kind: "ASSIGNED",
        issueId: parentIssueId,
        actorAccountId: accountId,
      },
    });
    // Wyzwalacz dopisał wiersz kolejki jako PENDING; oznaczamy go jako wysłany, żeby nie podjęły go inne testy.
    await tx.inboxEmailOutbox.update({
      where: { inboxItemId },
      data: { state: "SENT", sentAt },
    });

    await tx.savedView.create({
      data: {
        id: uuidv7(),
        organizationId,
        ownerAccountId: accountId,
        teamId,
        name: "Widok",
        filters: { teamId },
      },
    });
    await tx.issueTemplate.create({
      data: {
        id: templateId,
        organizationId,
        teamId,
        name: "Szablon",
        stateId,
        projectId,
        createdByAccountId: accountId,
      },
    });
    await tx.issueTemplateLabel.create({ data: { templateId, labelId, organizationId, teamId } });
    await tx.issueTemplateSubtask.create({
      data: { id: uuidv7(), organizationId, teamId, templateId, position: 0, title: "Krok", assigneeKind: "NONE" },
    });
    await tx.teamSlaRule.create({ data: { organizationId, teamId, priority: 1, unit: "HOURS", amount: 8 } });

    await tx.githubInstallation.create({
      data: {
        id: githubInstallRowId,
        organizationId,
        githubInstallationId,
        accountLogin: teamKey.toLowerCase(),
        accountType: "ORGANIZATION",
        repositorySelection: "ALL",
        connectedByAccountId: accountId,
      },
    });
    await tx.githubInstallationRoute.create({ data: { githubInstallationId, organizationId } });
    await tx.githubRepository.create({
      data: {
        id: githubRepoId,
        organizationId,
        installationId: githubInstallRowId,
        githubRepositoryId,
        fullName: `${teamKey.toLowerCase()}/repo`,
      },
    });
    await tx.githubPullRequest.create({
      data: {
        id: githubPrId,
        organizationId,
        repositoryId: githubRepoId,
        githubPullRequestId,
        number: 1,
        title: "Zmiana",
        url: `https://github.com/${teamKey.toLowerCase()}/repo/pull/1`,
        state: "OPEN",
        headBranch: "feat/x",
        githubUpdatedAt: sentAt,
      },
    });
    await tx.issuePullRequest.create({
      data: {
        organizationId,
        issueId: parentIssueId,
        pullRequestId: githubPrId,
        kind: "REFERENCES",
        source: "MANUAL",
        createdByAccountId: accountId,
      },
    });
    await tx.teamGithubAutomation.create({ data: { organizationId, teamId, event: "MERGED", stateId } });

    await tx.slackInstallation.create({
      data: {
        id: slackInstallId,
        organizationId,
        slackTeamId,
        teamName: `Slack ${teamKey}`,
        botUserId: "U0BOT0001",
        scopes: "commands",
        botTokenEncrypted: encryptSlackToken(slackToken, {
          organizationId,
          installationId: slackInstallId,
          field: "bot_token",
        }),
        connectedByAccountId: accountId,
      },
    });
    await tx.slackInstallationRoute.create({ data: { slackTeamId, organizationId } });
    await tx.slackUserLink.create({
      data: {
        organizationId,
        installationId: slackInstallId,
        slackUserId: "U0USER001",
        slackUserName: "anna",
        accountId,
      },
    });
    await tx.teamSlackChannel.create({
      data: {
        organizationId,
        teamId,
        installationId: slackInstallId,
        channelId: "C0123",
        channelName: "ogolny",
        isPrivate: false,
        events: ["ISSUE_CREATED"],
        updatedByAccountId: accountId,
      },
    });
    await tx.slackOutboxMessage.create({
      data: {
        id: uuidv7(),
        organizationId,
        installationId: slackInstallId,
        kind: "CHANNEL_NOTIFICATION",
        issueId: parentIssueId,
        teamId,
        event: "ISSUE_CREATED",
        channelId: "C0123",
        state: "SENT",
        sentAt,
      },
    });

    await tx.issueTimeEntry.create({
      data: {
        id: uuidv7(),
        organizationId,
        issueId: parentIssueId,
        accountId,
        employeeId,
        workDate: at("2026-12-20T00:00:00"),
        minutes: 60,
        source: "MANUAL",
      },
    });
    await tx.issueTimer.create({
      data: { organizationId, accountId, employeeId, issueId: parentIssueId, startedAt: at("2026-12-22T08:00:00") },
    });

    await tx.personListRule.create({
      data: { organizationId, teamId, kind: "COMPANY_JOIN", templateId, updatedByAccountId: accountId },
    });
    await tx.personList.create({
      data: {
        id: personListId,
        organizationId,
        teamId,
        kind: "COMPANY_JOIN",
        employeeId,
        templateId,
        creatorAccountId: accountId,
        source: "CORE",
        occurredAt: sentAt,
        status: "CREATED",
        issueId: parentIssueId,
        syncAt: null,
      },
    });
    await tx.personListItem.create({
      data: { organizationId, listId: personListId, issueId: parentIssueId, isParent: true, assigneeKind: "NONE" },
    });
  });

  const payload = new TextEncoder().encode("hello");
  await putObject(attachmentKey, payload, "application/octet-stream");
  await putObject(orphanKey, payload, "application/octet-stream");

  return { githubInstallationId, slackToken, attachmentKey, orphanKey, teamId, stateId, outboxEventId };
}

/** Liczba wierszy firmy w każdej tabeli bazy z kolumną `organization_id`, widziana w trybie podanym w `run`. */
async function countRows(
  organizationId: string,
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
): Promise<Record<string, number>> {
  const tables = await getDb().$queryRaw<{ schema: string; name: string }[]>`
    SELECT c.table_schema AS "schema", c.table_name AS "name"
    FROM information_schema.columns c
    WHERE c.column_name = 'organization_id' AND c.table_schema IN ('public', 'auth')
    ORDER BY c.table_name`;
  return run(async (tx) => {
    const counts: Record<string, number> = {};
    for (const { schema, name } of tables) {
      const [row] = await tx.$queryRawUnsafe<{ count: number }[]>(
        `SELECT count(*)::int AS "count" FROM "${schema}"."${name}" WHERE "organization_id" = $1::uuid`,
        organizationId,
      );
      counts[name] = row!.count;
    }
    return counts;
  });
}

const removedCompanyRows = (organizationId: string) =>
  countRows(organizationId, (fn) => withCompanyRemoval(getDb(), organizationId, fn));

const betaRows = () => countRows(beta.id, (fn) => withUser(getDb(), ola, fn));

describe("usunięcie danych firmy", () => {
  beforeAll(async () => {
    setCoreRetryForTests(false);
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    githubPrivateKeyBase64 = Buffer.from(
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      "utf8",
    ).toString("base64");
    slackServer = await startFakeSlackApiServer();
    testS3 = new S3Client({
      endpoint: TEST_S3_ENDPOINT,
      region: TEST_S3_REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: TEST_S3_ACCESS_KEY, secretAccessKey: TEST_S3_SECRET_KEY },
    });
    await ensureTestBucket();
    fakeCore = await createFakeCore({
      issuer: FAKE_CORE_URL,
      coreApiUrl: FAKE_CORE_URL,
      products: [
        { key: "kivotasks", ...CLIENT, scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_DATA_REQUESTS_WRITE_SCOPE] },
      ],
    });
  });

  beforeEach(async () => {
    fakeCore.reset();
    slackServer.reset();
    githubDeleteCalls = [];
    failGithubUninstall = false;

    vi.stubEnv("CORE_AUTH_URL", FAKE_CORE_URL);
    vi.stubEnv("CORE_API_URL", FAKE_CORE_URL);
    vi.stubEnv("KIVOTASKS_S3_ENDPOINT", TEST_S3_ENDPOINT);
    vi.stubEnv("KIVOTASKS_S3_REGION", TEST_S3_REGION);
    vi.stubEnv("KIVOTASKS_S3_BUCKET", TEST_S3_BUCKET);
    vi.stubEnv("KIVOTASKS_S3_FORCE_PATH_STYLE", "true");
    vi.stubEnv("KIVOTASKS_S3_ACCESS_KEY_ID", TEST_S3_ACCESS_KEY);
    vi.stubEnv("KIVOTASKS_S3_SECRET_ACCESS_KEY", TEST_S3_SECRET_KEY);
    vi.stubEnv("SLACK_SIGNING_SECRET", "sekret-podpisu-slack-test");
    vi.stubEnv("SLACK_STATE_SECRET", "sekret-stanu-slack-test");
    vi.stubEnv("SLACK_TOKEN_ENCRYPTION_KEYS", SLACK_ENCRYPTION_KEY);
    vi.stubEnv("SLACK_API_URL", slackServer.baseUrl);
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "sekret-webhooka-github-test");
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_SLUG", "kivotasks-test");
    vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv23liTestClientId");
    vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "sekret-klienta-github-test");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", githubPrivateKeyBase64);
    vi.stubEnv("GITHUB_CONNECT_STATE_SECRET", "sekret-state-github-test");
    vi.stubEnv("GITHUB_API_URL", FAKE_GITHUB_API_URL);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(FAKE_CORE_URL)) {
        return fakeCore.fetch(input, init);
      }
      if (url.startsWith(`${FAKE_GITHUB_API_URL}/app/installations/`)) {
        githubDeleteCalls.push(`${init?.method ?? "GET"} ${url}`);
        if (failGithubUninstall) {
          return new Response(JSON.stringify({ message: "error" }), { status: 500 });
        }
        return new Response(null, { status: 204 });
      }
      return originalFetch(input, init);
    });

    resetMachineCoreTokenCache();
    resetFileStorageClient();
    resetGithubInstallationTokenCacheForTests();

    acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
    acme.grantEntitlement("kivotasks");
    beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("kivotasks");
    anna = addPerson(acme, "Anna", "Nowak");
    jan = addPerson(acme, "Jan", "Kowalski");
    ola = addPerson(beta, "Ola", "Obca");
    ewa = addPerson(beta, "Ewa", "Obca");
    acmeSeed = await addRecords(anna, jan, "MAG");
    betaSeed = await addRecords(ola, ewa, "BET");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const { id } of [acme, beta]) {
      await deleteCompanyData(getDb(), { organizationId: id, requestId: uuidv7() });
    }
    resetFileStorageClient();
    resetGithubInstallationTokenCacheForTests();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await slackServer.close();
    testS3.destroy();
    setCoreRetryForTests();
    await getDb().$disconnect();
  });

  it("usuwa wszystko, co KivoTasks ma o firmie, i potwierdza to w Core, a dane i pliki innej firmy zostawia", async () => {
    const { company_removals: betaMarkersBefore, ...before } = await betaRows();
    expect(betaMarkersBefore).toBe(0);
    expect(Object.keys(before)).toHaveLength(DELETED_MODELS.length);
    expect(Object.values(before).every((count) => count >= 1)).toBe(true);
    const { id } = fakeCore.requestDataDeletion(acme.id);

    await createKivoTasksDataDeletions().runOnce();

    const { company_removals: markers, ...rows } = await removedCompanyRows(acme.id);
    expect(markers).toBe(1);
    expect(Object.keys(rows)).toHaveLength(DELETED_MODELS.length);
    expect(rows).toEqual(Object.fromEntries(Object.keys(rows).map((name) => [name, 0])));
    expect(fakeCore.dataRequests(acme.id)).toMatchObject([
      { id, products: [{ product: "kivotasks", status: "COMPLETED", retention: null }] },
    ]);
    expect(await objectExistsInS3(acmeSeed.attachmentKey)).toBe(false);
    expect(await objectExistsInS3(acmeSeed.orphanKey)).toBe(false);
    expect(await objectExistsInS3(betaSeed.attachmentKey)).toBe(true);
    expect(await objectExistsInS3(betaSeed.orphanKey)).toBe(true);
    expect(
      slackServer.calls.some(
        (call) => call.method === "auth.revoke" && call.authorization === `Bearer ${acmeSeed.slackToken}`,
      ),
    ).toBe(true);
    expect(githubDeleteCalls).toEqual([
      `DELETE ${FAKE_GITHUB_API_URL}/app/installations/${acmeSeed.githubInstallationId.toString()}`,
    ]);
    const { company_removals: betaMarkersAfter, ...after } = await betaRows();
    expect(betaMarkersAfter).toBe(0);
    expect(after).toEqual(before);
  });

  it("powtórzone zlecenie nie woła integracji ponownie, a spóźnione zdarzenia niczego nie odtwarzają", async () => {
    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    slackServer.reset();
    githubDeleteCalls = [];

    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    expect(slackServer.calls).toEqual([]);
    expect(githubDeleteCalls).toEqual([]);

    const envelope = { organizationId: acme.id, resourceVersion: 5, occurredAt: at("2026-12-20T10:00:00") };
    const consumer = createCoreEventConsumer(getDb());
    const late = [
      hirahrAbsenceApproved.create({
        ...envelope,
        source: "hirahr",
        resourceType: "absence",
        resourceId: uuidv7(),
        data: { employeeId: anna.employeeId, startDate: "2026-12-28", endDate: "2026-12-29" },
      }),
      hirahrEmploymentStarting.create({
        ...envelope,
        source: "hirahr",
        resourceType: "employment",
        resourceId: uuidv7(),
        data: { employeeId: anna.employeeId, startDate: "2027-01-04", cancelled: false },
      }),
      organizationUnitUpdated.create({
        ...envelope,
        source: "core",
        resourceType: "unit",
        resourceId: acmeSeed.teamId,
        data: { name: "Nowa nazwa", type: "TEAM", status: "ACTIVE", parentId: null },
      }),
    ];
    for (const event of late) expect(await consumer.handle(event)).toBe("processed");
    fakeCore.anonymizeEmployee(acme.id, anna.employeeId);
    const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "kivotasks" }, query: {} });
    for (const event of page.items) await consumer.handle(event);

    const { company_removals: _marker, ...rows } = await removedCompanyRows(acme.id);
    expect(Object.values(rows).every((count) => count === 0)).toBe(true);
  });

  it("pomija odinstalowanie GitHuba przy współdzielonej trasie i kończy usuwanie mimo błędów sieci", async () => {
    const db = getDb();
    slackServer.on("auth.revoke", () => ({ status: 500, body: { ok: false, error: "internal_error" } }));
    failGithubUninstall = true;
    const findRouteSpy = vi.spyOn(db.githubInstallationRoute, "findFirst").mockResolvedValue({
      githubInstallationId: acmeSeed.githubInstallationId,
      organizationId: beta.id,
      createdAt: at("2026-12-01T10:00:00"),
    });

    await deleteCompanyData(db, { organizationId: acme.id, requestId: uuidv7() });
    expect(findRouteSpy).toHaveBeenCalledTimes(1);
    expect(githubDeleteCalls).toEqual([]);
    const { company_removals: markers, ...rows } = await removedCompanyRows(acme.id);
    expect(markers).toBe(1);
    expect(Object.values(rows).every((count) => count === 0)).toBe(true);

    findRouteSpy.mockRestore();
    await deleteCompanyData(db, { organizationId: beta.id, requestId: uuidv7() });
    const { company_removals: betaMarkers, ...betaAfter } = await removedCompanyRows(beta.id);
    expect(betaMarkers).toBe(1);
    expect(Object.values(betaAfter).every((count) => count === 0)).toBe(true);
  });

  it("czeka na zapis zdarzenia, które już trwa", async () => {
    let finishEvent = () => {};
    const eventPaused = new Promise<void>((resolve) => (finishEvent = resolve));
    let eventStarted = () => {};
    const started = new Promise<void>((resolve) => (eventStarted = resolve));
    const event = getDb().$transaction(async (tx) => {
      expect(await isCompanyRemoved(tx, acme.id)).toBe(false);
      eventStarted();
      await eventPaused;
    });
    await started;
    let marked = false;
    const marking = markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() }).then(() => {
      marked = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(marked).toBe(false);
    finishEvent();
    await Promise.all([event, marking]);
    expect(await getDb().$transaction((tx) => isCompanyRemoved(tx, acme.id))).toBe(true);
  });

  it("baza nie usuwa danych firmy bez zlecenia ani danych innej firmy", async () => {
    const allCounts = await removedCompanyRows(acme.id);
    const hidden = Object.entries(allCounts).filter(([name]) => !NON_RLS_COMPANY_TABLES.has(name));
    expect(hidden).toHaveLength(45);
    expect(hidden.every(([, count]) => count === 0)).toBe(true);
    expect(await withCompanyRemoval(getDb(), acme.id, (tx) => tx.issue.deleteMany())).toEqual({ count: 0 });
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) => tx.personRemoval.deleteMany({ where: { organizationId: acme.id } })),
    ).rejects.toThrow(/znika tylko razem z firmą/);

    await markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    const before = await betaRows();
    await withCompanyRemoval(getDb(), acme.id, async (tx) => {
      expect(await tx.issue.deleteMany({ where: { organizationId: beta.id } })).toEqual({ count: 0 });
      expect(await tx.issue.updateMany({ data: { title: "zmiana" } })).toEqual({ count: 0 });
    });
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) =>
        tx.label.create({
          data: { id: uuidv7(), organizationId: acme.id, teamId: acmeSeed.teamId, name: "Nowa", color: "blue" },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) => tx.personRemoval.deleteMany({ where: { organizationId: beta.id } })),
    ).rejects.toThrow(/znika tylko razem z firmą/);
    expect(await betaRows()).toEqual(before);

    // Zwykły kontekst firmy i proces wysyłający nadal nie mogą usuwać z outbox_events
    expect(
      await withUser(getDb(), anna, (tx) => tx.outboxEvent.deleteMany({ where: { id: acmeSeed.outboxEventId } })),
    ).toEqual({ count: 0 });
    expect(
      await withOutboxWorker(getDb(), (tx) => tx.outboxEvent.deleteMany({ where: { id: acmeSeed.outboxEventId } })),
    ).toEqual({ count: 0 });
  });

  it("zna każdą tabelę, a każda tabela z RLS pozwala na usunięcie firmy", async () => {
    expect([...DELETED_MODELS, ...Object.keys(KEPT_MODELS)].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
    const unprotected = await getDb().$queryRaw<{ name: string }[]>`
      SELECT c.relname AS "name" FROM pg_class c
      WHERE c.relrowsecurity
        AND (SELECT count(*) FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polname IN ('company_removal_select', 'company_removal_delete')) <> 2`;
    expect(unprotected).toEqual([]);
  });
});
