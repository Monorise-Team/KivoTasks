import "server-only";
import { flushTimeOutbox } from "./time-events";
import { ImportFileInput, type ImportBatch, type ImportBatchList, type ImportPreview } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import { deleteAttachmentObjectsBestEffort } from "./attachments-service";
import type { Caller } from "./auth";
import { listTeamMembersWithAccount } from "./core-directory";
import { parseImportCsv } from "./import-csv";
import { buildImportPlan } from "./import-helpers";
import { prismaImportsStore } from "./imports-store-prisma";
import { resolveOrganizationToday } from "./organization-time-zone";
import { canManageTeam, canReadTeam, requireAuthorizedSnapshot } from "./permissions";
import { requireTeamAccess } from "./teams-service";

const TEAM_NOT_FOUND_MESSAGE = "Nie znaleziono zespołu";

/** Lista ostatnich (maks. 50) importów zespołu od najnowszych; wymaga `teams.manage`. */
export async function listTeamImports(caller: Caller, teamId: string): Promise<ImportBatchList> {
  await requireTeamAccess(caller, teamId, "manage");
  const imports = await prismaImportsStore.listImportBatches(caller, teamId);
  return { imports };
}

/** Podgląd importu pliku CSV / Jiry (niczego nie zapisuje); wymaga `teams.manage`. */
export async function previewTeamImport(caller: Caller, teamId: string, rawInput: unknown): Promise<ImportPreview> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = ImportFileInput.parse(rawInput);
  const csv = parseImportCsv(input.content);

  const [context, members, { timeZone, now }] = await Promise.all([
    prismaImportsStore.readTeamImportContext(caller, teamId),
    listTeamMembersWithAccount(caller.organizationId, teamId),
    resolveOrganizationToday(caller.organizationId, { mode: "lenient" }),
  ]);

  if (!context) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }

  const plan = buildImportPlan({
    fileName: input.fileName,
    csv,
    states: context.states,
    labels: context.labels,
    members,
    timeZone,
    now,
    mapping: input.mapping,
    statusMap: input.statusMap,
    assigneeMap: input.assigneeMap,
  });

  return plan.preview;
}

/**
 * Wykonuje import pliku CSV / Jiry w jednej transakcji (przelicza całość od nowa z pliku,
 * bez powiadomień, bez skrzynki i bez startu SLA); wymaga `teams.manage`.
 */
export async function createTeamImport(caller: Caller, teamId: string, rawInput: unknown): Promise<ImportBatch> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = ImportFileInput.parse(rawInput);
  const csv = parseImportCsv(input.content);

  const [members, { timeZone, now }] = await Promise.all([
    listTeamMembersWithAccount(caller.organizationId, teamId),
    resolveOrganizationToday(caller.organizationId, { mode: "lenient" }),
  ]);

  return prismaImportsStore.createImportBatch(caller, {
    teamId,
    fileName: input.fileName,
    csv,
    members,
    timeZone,
    now,
    mapping: input.mapping,
    statusMap: input.statusMap,
    assigneeMap: input.assigneeMap,
  });
}

/**
 * Cofa import: miękko usuwa aktywne zadania tego importu nadal należące do jego zespołu,
 * odpina podzadania spoza importu i usuwa obiekty załączników z S3 best-effort po zatwierdzeniu.
 */
export async function undoTeamImport(caller: Caller, importId: string): Promise<ImportBatch> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const result = await prismaImportsStore.undoImportBatch(caller, importId, {
    canReadTeam: (teamId) => canReadTeam(snapshot, teamId),
    canManageTeam: (teamId) => canManageTeam(snapshot, teamId),
  });

  if (result.deletedAttachmentKeys.length > 0) {
    await deleteAttachmentObjectsBestEffort(result.deletedAttachmentKeys);
  }
  if (result.timeTotalsChanged) {
    await flushTimeOutbox({ organizationId: caller.organizationId });
  }

  return result.batch;
}
