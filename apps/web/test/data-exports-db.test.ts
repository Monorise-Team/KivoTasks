/**
 * K-26 (ADR-0120): część KivoTasks w eksporcie danych firmy. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import { uuidv7 } from "@monorise-team/events";
import { CoreApiError } from "@monorise-team/sdk";
import type { ExportFile, ExportWriter } from "@monorise-team/sdk/exports";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { Prisma, withCompanyExport, withUser, type Actor } from "@kivotasks/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import {
  collectCompanyData,
  createKivoTasksDataExports,
  EXPORTED_MODELS,
  NOT_EXPORTED_MODELS,
  type CollectOptions,
} from "@/server/data-exports";
import { getDb } from "@/server/db";
import { prismaIssuesStore } from "@/server/issues-store-prisma";

const FAKE_CORE_URL = "http://core.data-exports.test";
const CLIENT = { clientId: "kivotasks-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const at = (value: string) => new Date(`${value}Z`);

interface Person extends Actor {
  employeeId: string;
}

type Row = Record<string, unknown>;

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let acmeTeamId: string;
let betaTeamId: string;
let anna: Person;
let jan: Person;
let olaBeta: Person;

const addPerson = (
  organization: FakeOrganizationBuilder,
  firstName: string,
  lastName: string,
  unitId: string,
): Person => {
  const { accountId, employeeId } = organization.addEmployee({
    firstName,
    lastName,
    products: ["kivotasks"],
    unitIds: [unitId],
  });
  return { organizationId: organization.id, accountId, employeeId };
};

/** Zbiera tabele i pliki do pamięci. */
async function collect(organizationId: string, options: Partial<CollectOptions> = {}) {
  const tables = new Map<string, Row[]>();
  const files: ExportFile[] = [];
  const folders = new Map<string, string>();
  const writer: ExportWriter = {
    addTable: async ({ name, columns, rows }) => {
      const list: Row[] = [];
      for await (const row of rows) {
        list.push(Object.fromEntries(columns.map(({ key, value }) => [key, value(row)])));
      }
      tables.set(name, list);
    },
    addFile: async (file) => {
      files.push(file);
    },
    describeFolder: (folder, description) => {
      folders.set(folder, description);
    },
  };
  const job = { organizationId, organizationName: "Acme", exportId: uuidv7(), attempt: 1 };
  await collectCompanyData(writer, job, new AbortController().signal, {
    db: getDb(),
    core: getMachineCoreClient(),
    readAttachment: async () => null,
    ...options,
  });
  return { tables, files, folders };
}

describe("eksport danych firmy", () => {
  beforeAll(async () => {
    setCoreRetryForTests(false);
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
    vi.stubEnv("CORE_AUTH_URL", FAKE_CORE_URL);
    vi.stubEnv("CORE_API_URL", FAKE_CORE_URL);
    vi.stubGlobal("fetch", fakeCore.fetch);
    resetMachineCoreTokenCache();

    acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
    acme.grantEntitlement("kivotasks");
    acmeTeamId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
    anna = addPerson(acme, "Anna", "Nowak", acmeTeamId);
    jan = addPerson(acme, "Jan", "Kowalski", acmeTeamId);

    beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("kivotasks");
    betaTeamId = beta.addUnit({ name: "Sekretny Beta", type: "TEAM" }).id;
    olaBeta = addPerson(beta, "Ola", "Obca", betaTeamId);

    await prismaIssuesStore.createTeamWithDefaultStates(anna, { id: acmeTeamId, key: "MAG", name: "Magazyn" });
    await prismaIssuesStore.createTeamWithDefaultStates(olaBeta, {
      id: betaTeamId,
      key: "BET",
      name: "Sekretny Beta",
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const db = getDb();
    for (const actor of [anna, olaBeta]) {
      await withUser(db, actor, async (tx) => {
        await tx.savedView.deleteMany({});
        await tx.teamSlackChannel.deleteMany({});
        await tx.slackInstallation.deleteMany({});
        await tx.issueAttachment.deleteMany({});
        await tx.issue.deleteMany({});
        await tx.project.deleteMany({});
        await tx.label.deleteMany({});
        await tx.workflowState.deleteMany({});
        await tx.team.deleteMany({});
      });
      await db.session.deleteMany({ where: { organizationId: actor.organizationId } });
      await db.teamOrganization.deleteMany({ where: { organizationId: actor.organizationId } });
    }
  });

  afterAll(async () => {
    setCoreRetryForTests();
    await getDb().$disconnect();
  });

  it("odbiera zlecenie z Core, wysyła archiwum i potwierdza swoją część", async () => {
    await prismaIssuesStore.createIssue(anna, {
      teamId: acmeTeamId,
      title: "Przegląd magazynu",
      description: null,
      priority: 2,
      assigneeAccountId: jan.accountId,
      creatorAccountId: anna.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });
    const { id } = fakeCore.requestDataExport(acme.id);
    await createKivoTasksDataExports().runOnce();
    expect(fakeCore.dataExports(acme.id)).toMatchObject([
      {
        id,
        parts: [
          { product: null, completedAt: null },
          { product: "kivotasks", completedAt: expect.any(String), files: [{ name: "kivotasks-1.zip" }] },
        ],
      },
    ]);
  });

  it("oddaje dane Acme bez danych Bety, widoków prywatnych ani sekretów", async () => {
    const db = getDb();
    const issue = await prismaIssuesStore.createIssue(anna, {
      teamId: acmeTeamId,
      title: "Wymiana skanera",
      description: "Opis w **Markdown**",
      priority: 1,
      assigneeAccountId: jan.accountId,
      creatorAccountId: anna.accountId,
      labelIds: [],
      dueDate: "2026-12-30",
      estimate: 3,
      parentId: null,
    });
    await prismaIssuesStore.createIssue(olaBeta, {
      teamId: betaTeamId,
      title: "Tajne Beta",
      description: null,
      priority: 2,
      assigneeAccountId: olaBeta.accountId,
      creatorAccountId: olaBeta.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });

    const labelId = uuidv7();
    const attachmentPresentId = uuidv7();
    const attachmentMissingId = uuidv7();
    const presentKey = `organizations/${acme.id}/issues/${issue.id}/attachments/${attachmentPresentId}`;
    const missingKey = `organizations/${acme.id}/issues/${issue.id}/attachments/${attachmentMissingId}`;
    const slackSecret = "v1.k1.sekretny-token-slacka";
    const sessionSecret = "zaszyfrowane-tokeny-sesji";
    const installationId = uuidv7();

    await withUser(db, anna, async (tx) => {
      await tx.label.create({
        data: { id: labelId, organizationId: acme.id, teamId: acmeTeamId, name: "Pilne", color: "red" },
      });
      await tx.issueLabel.create({
        data: { issueId: issue.id, labelId, organizationId: acme.id, teamId: acmeTeamId },
      });
      await tx.issueComment.createMany({
        data: [
          { body: "Skaner zamówiony", deletedAt: null },
          { body: "Usunięta treść", deletedAt: at("2026-12-20T10:00:00") },
        ].map((comment) => ({
          id: uuidv7(),
          organizationId: acme.id,
          teamId: acmeTeamId,
          issueId: issue.id,
          authorAccountId: jan.accountId,
          ...comment,
        })),
      });
      await tx.issueAttachment.create({
        data: {
          id: attachmentPresentId,
          organizationId: acme.id,
          teamId: acmeTeamId,
          issueId: issue.id,
          uploaderAccountId: anna.accountId,
          fileName: "raport.txt",
          contentType: "application/octet-stream",
          sizeBytes: 5,
          sha256: "a".repeat(64),
          storageKey: presentKey,
        },
      });
      await tx.issueAttachment.create({
        data: {
          id: attachmentMissingId,
          organizationId: acme.id,
          teamId: acmeTeamId,
          issueId: issue.id,
          uploaderAccountId: anna.accountId,
          fileName: "brakujacy.txt",
          contentType: "application/octet-stream",
          sizeBytes: 5,
          sha256: "b".repeat(64),
          storageKey: missingKey,
        },
      });
      await tx.savedView.create({
        data: { id: uuidv7(), organizationId: acme.id, ownerAccountId: anna.accountId, teamId: null, name: "Prywatny" },
      });
      await tx.savedView.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          ownerAccountId: anna.accountId,
          teamId: acmeTeamId,
          name: "Wspólny widok",
        },
      });
      await tx.slackInstallation.create({
        data: {
          id: installationId,
          organizationId: acme.id,
          slackTeamId: `T${installationId.replaceAll("-", "").slice(-20).toUpperCase()}`,
          teamName: "Acme Slack",
          botUserId: "U0BOT0001",
          scopes: "commands",
          botTokenEncrypted: slackSecret,
          connectedByAccountId: anna.accountId,
        },
      });
      await tx.teamSlackChannel.create({
        data: {
          organizationId: acme.id,
          teamId: acmeTeamId,
          installationId,
          channelId: "C0123",
          channelName: "magazyn",
          isPrivate: false,
          events: ["ISSUE_CREATED"],
          updatedByAccountId: anna.accountId,
        },
      });
    });
    await db.session.create({
      data: {
        id: uuidv7(),
        accountId: anna.accountId,
        organizationId: acme.id,
        expiresAt: at("2027-01-01T00:00:00"),
        data: sessionSecret,
      },
    });

    const bytes = new TextEncoder().encode("hello");
    const { tables, files } = await collect(acme.id, {
      readAttachment: async (storageKey) => (storageKey === presentKey ? bytes : null),
    });

    expect(tables.get("zadania")).toMatchObject([
      {
        key: "MAG-1",
        title: "Wymiana skanera",
        description: "Opis w **Markdown**",
        team: "Magazyn",
        priority: "Pilny",
        assignee: "Jan Kowalski",
        assigneeEmployeeId: jan.employeeId,
        creator: "Anna Nowak",
        dueDate: "2026-12-30",
        labels: "Pilne",
      },
    ]);
    expect(tables.get("komentarze")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issueKey: "MAG-1", author: "Jan Kowalski", body: "Skaner zamówiony" }),
        expect.objectContaining({ issueKey: "MAG-1", body: null, deletedAt: at("2026-12-20T10:00:00") }),
      ]),
    );
    expect(tables.get("widoki")).toMatchObject([{ name: "Wspólny widok", team: "Magazyn" }]);
    expect(tables.get("slack-kanaly")).toMatchObject([
      { team: "Magazyn", workspaceName: "Acme Slack", channelName: "magazyn", events: "Nowe zadanie" },
    ]);
    expect(tables.get("zalaczniki")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: attachmentPresentId,
          fileIncluded: true,
          archivePath: "zalaczniki/MAG-1/raport.txt",
        }),
        expect.objectContaining({ id: attachmentMissingId, fileIncluded: false, archivePath: null }),
      ]),
    );
    expect(files).toEqual([{ path: "zalaczniki/MAG-1/raport.txt", data: bytes }]);

    const serialized = JSON.stringify([...tables.values()]);
    expect(serialized).not.toContain("Tajne Beta");
    expect(serialized).not.toContain("Prywatny");
    expect(serialized).not.toContain(slackSecret);
    expect(serialized).not.toContain(sessionSecret);
    expect(serialized).not.toContain(presentKey);
    expect(serialized).not.toContain(missingKey);
  });

  it("przerywa próbę przy innym błędzie magazynu plików", async () => {
    const issue = await prismaIssuesStore.createIssue(anna, {
      teamId: acmeTeamId,
      title: "Plik z awarią",
      description: null,
      priority: 0,
      assigneeAccountId: null,
      creatorAccountId: anna.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });
    const attachmentId = uuidv7();
    await withUser(getDb(), anna, (tx) =>
      tx.issueAttachment.create({
        data: {
          id: attachmentId,
          organizationId: acme.id,
          teamId: acmeTeamId,
          issueId: issue.id,
          uploaderAccountId: anna.accountId,
          fileName: "plik.bin",
          contentType: "application/octet-stream",
          sizeBytes: 1,
          sha256: "c".repeat(64),
          storageKey: `organizations/${acme.id}/issues/${issue.id}/attachments/${attachmentId}`,
        },
      }),
    );

    await expect(
      collect(acme.id, {
        readAttachment: async () => {
          throw new Error("Magazyn chwilowo niedostępny");
        },
      }),
    ).rejects.toThrow("Magazyn chwilowo niedostępny");
  });

  it("czyta duże tabele stronami, bez zgubionych i powtórzonych wierszy", async () => {
    const numbers = [1, 2, 3, 4, 5];
    for (const n of numbers) {
      await prismaIssuesStore.createIssue(anna, {
        teamId: acmeTeamId,
        title: `Zadanie ${n}`,
        description: null,
        priority: 0,
        assigneeAccountId: null,
        creatorAccountId: anna.accountId,
        labelIds: [],
        dueDate: null,
        estimate: null,
        parentId: null,
      });
    }
    for (const pageSize of [2, 5]) {
      const { tables } = await collect(acme.id, { pageSize });
      const rows = tables.get("zadania")!;
      expect(rows.map((row) => row.number).sort((a, b) => Number(a) - Number(b))).toEqual(numbers);
    }
  });

  it("po końcu dostępu oddaje dane bez nazwisk, a przy awarii Core przerywa próbę", async () => {
    await prismaIssuesStore.createIssue(anna, {
      teamId: acmeTeamId,
      title: "Bez nazwisk",
      description: null,
      priority: 0,
      assigneeAccountId: jan.accountId,
      creatorAccountId: anna.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });
    const failing = (status: number) => ({
      listProductDirectoryEmployees: () =>
        Promise.reject(new CoreApiError({ status, code: "X", message: "Odmowa", details: [], requestId: "r" })),
    });
    const { tables } = await collect(acme.id, { core: failing(403) });
    expect(tables.get("zadania")).toMatchObject([{ assignee: undefined, assigneeAccountId: jan.accountId }]);
    await expect(collect(acme.id, { core: failing(503) })).rejects.toThrow("Odmowa");
  });

  it("nie pozwala nic zapisać w transakcji eksportu", async () => {
    await expect(
      withCompanyExport(getDb(), acme.id, (tx) => tx.team.deleteMany({ where: { organizationId: acme.id } })),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("zna każdą tabelę w bazie", () => {
    expect([...EXPORTED_MODELS, ...Object.keys(NOT_EXPORTED_MODELS)].sort()).toEqual(
      Object.keys(Prisma.ModelName).sort(),
    );
  });
});
