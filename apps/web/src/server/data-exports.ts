import "server-only";
import { CoreApiError, paginate, type CoreClient } from "@monorise-team/sdk";
import {
  createDataExports,
  type DataExportJob,
  type DataExports,
  type ExportColumn,
  type ExportWriter,
} from "@monorise-team/sdk/exports";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { withCompanyExport, type PrismaClient, type Tx } from "@kivotasks/db";
import { ApiFailure } from "./api";
import { sanitizeAttachmentFileName } from "./attachment-helpers";
import { config } from "./config";
import { getDataRequestsCoreClient, getMachineCoreClient } from "./core";
import { exportIssueTables } from "./data-export-tables";
import { exportIntegrationTables } from "./data-export-tables-integrations";
import { exportPlanningTables } from "./data-export-tables-planning";
import { getDb } from "./db";
import { getObject } from "./file-storage";

/**
 * Część KivoTasks w eksporcie danych firmy (K-26, ADR-0120): zespoły, zadania z załącznikami, projekty,
 * inicjatywy, cykle, szablony, SLA, czas pracy, listy przyjęć i odejść, importy oraz ustawienia integracji.
 * Nową tabelę w bazie dopisz tutaj albo do `NOT_EXPORTED_MODELS`; pilnuje tego test.
 */

export const EXPORTED_MODELS = [
  "Team",
  "WorkflowState",
  "Label",
  "Issue",
  "IssueLabel",
  "IssueRelation",
  "IssueComment",
  "CommentReaction",
  "IssueEvent",
  "IssueAttachment",
  "IssueSubscriber",
  "Project",
  "ProjectTeam",
  "ProjectMember",
  "ProjectMilestone",
  "ProjectUpdate",
  "Initiative",
  "InitiativeProject",
  "Cycle",
  "IssueTemplate",
  "IssueTemplateLabel",
  "IssueTemplateSubtask",
  "TeamSlaRule",
  "IssueTimeEntry",
  "PersonList",
  "PersonListItem",
  "PersonListRule",
  "ImportBatch",
  "GithubInstallation",
  "GithubRepository",
  "GithubPullRequest",
  "IssuePullRequest",
  "TeamGithubAutomation",
  "TeamSlackChannel",
  "SavedView",
] as const;

/** Tabele, których celowo nie ma w eksporcie, z powodem. */
export const NOT_EXPORTED_MODELS: Readonly<Record<string, string>> = {
  Session: "sesje i zaszyfrowane tokeny",
  EventFeedCursor: "stan techniczny odbioru zdarzeń",
  ProcessedEvent: "stan techniczny odbioru zdarzeń",
  CommentMention: "indeks wzmianek zapisanych już w treści komentarzy",
  InboxItem: "osobista skrzynka powiadomień, nie dane firmy",
  InboxEmailOutbox: "kolejka techniczna wysyłki e-maili",
  EmployeeAbsence: "kopia z HiraHR, który eksportuje oryginał",
  CycleOrganization: "indeks techniczny firm z włączonymi cyklami",
  TeamOrganization: "indeks techniczny firm z zespołami",
  GithubInstallationRoute: "trasa techniczna webhooków GitHuba",
  GithubWebhookDelivery: "dziennik techniczny dostarczeń webhooków GitHuba",
  SlackInstallation: "zawiera zaszyfrowane tokeny Slacka (nazwa przestrzeni jest w tabeli slack-kanaly)",
  SlackInstallationRoute: "trasa techniczna zdarzeń Slacka",
  SlackUserLink: "osobiste powiązanie konta ze Slackiem",
  SlackOutboxMessage: "kolejka techniczna wiadomości do Slacka",
  SlackEventDelivery: "dziennik techniczny zdarzeń Slacka",
  IssueTimer: "tymczasowy działający licznik czasu osoby",
  OutboxEvent: "kolejka techniczna zdarzeń dla Core",
  PersonEmployment: "kopia z HiraHR, który eksportuje oryginał",
  PersonRemoval: "stan zleceń, które eksportuje Core",
  CompanyRemoval: "znacznik firmy, której dane już usunięto",
};

/** Odczyt bajtów załącznika z magazynu; `null` oznacza brak obiektu w magazynie. */
export type ReadAttachmentBytes = (storageKey: string, signal: AbortSignal) => Promise<Uint8Array | null>;

export interface CollectOptions {
  readonly db: PrismaClient;
  readonly core: Pick<CoreClient, "listProductDirectoryEmployees">;
  readonly readAttachment?: ReadAttachmentBytes;
  readonly pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 500;

export interface AccountInfo {
  readonly name: string;
  readonly employeeId: string;
}

export interface PeopleDirectory {
  readonly byEmployee: ReadonlyMap<string, string>;
  readonly byAccount: ReadonlyMap<string, AccountInfo>;
}

export interface TeamRef {
  readonly key: string;
  readonly name: string;
}

export interface CycleRef {
  readonly number: number;
  readonly name: string | null;
}

export interface ReferenceMaps {
  readonly teams: ReadonlyMap<string, TeamRef>;
  readonly states: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, string>;
  readonly projects: ReadonlyMap<string, string>;
  readonly milestones: ReadonlyMap<string, string>;
  readonly cycles: ReadonlyMap<string, CycleRef>;
  readonly initiatives: ReadonlyMap<string, string>;
  readonly templates: ReadonlyMap<string, string>;
  readonly githubInstallations: ReadonlyMap<string, string>;
  readonly githubRepos: ReadonlyMap<string, string>;
  readonly slackInstallations: ReadonlyMap<string, string>;
}

export interface ExportContext {
  readonly db: PrismaClient;
  readonly organizationId: string;
  readonly pageSize: number;
  readonly signal: AbortSignal;
  readonly people: PeopleDirectory;
  readonly refs: ReferenceMaps;
  readonly readAttachment: ReadAttachmentBytes;
}

/**
 * Domyślny odczyt załącznika z magazynu S3. Brak obiektu (`404`) zwraca `null`, aby wiersz w tabeli został
 * z `fileIncluded = false`. Każdy inny błąd przerywa próbę i wraca do ponowienia przez Core.
 */
const defaultReadAttachment: ReadAttachmentBytes = async (storageKey, signal) => {
  try {
    const object = await getObject(storageKey, { abortSignal: signal });
    return new Uint8Array(await new Response(object.body).arrayBuffer());
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 404) {
      return null;
    }
    throw error;
  }
};

/**
 * Imiona i nazwiska z Core. Gdy dostęp firmy do KivoTasks już się skończył (`403`/`404`), zostają same
 * identyfikatory, które łączą się z plikami `pracownicy` i `konta` z części Core.
 */
async function loadPeople(
  core: CollectOptions["core"],
  organizationId: string,
  signal: AbortSignal,
): Promise<PeopleDirectory> {
  const byEmployee = new Map<string, string>();
  const byAccount = new Map<string, AccountInfo>();
  try {
    for await (const person of paginate(core.listProductDirectoryEmployees, {
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId, limit: 100 },
      signal,
    })) {
      const name = `${person.firstName} ${person.lastName}`.trim();
      byEmployee.set(person.id, name);
      if (person.accountId) {
        byAccount.set(person.accountId, { name, employeeId: person.id });
      }
    }
  } catch (error) {
    if (!(error instanceof CoreApiError) || (error.status !== 403 && error.status !== 404)) throw error;
  }
  return { byEmployee, byAccount };
}

/** Odczytuje małe słowniki jednej firmy raz na eksport; dla Slacka wybiera wyłącznie nazwę przestrzeni, bez tokenów. */
async function loadReferenceMaps(
  db: PrismaClient,
  organizationId: string,
  signal: AbortSignal,
): Promise<ReferenceMaps> {
  signal.throwIfAborted();
  return withCompanyExport(db, organizationId, async (tx) => {
    const [
      teams,
      states,
      labels,
      projects,
      milestones,
      cycles,
      initiatives,
      templates,
      githubInstallations,
      githubRepos,
      slackInstallations,
    ] = await Promise.all([
      tx.team.findMany({ where: { organizationId }, select: { id: true, key: true, name: true } }),
      tx.workflowState.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.label.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.project.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.projectMilestone.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.cycle.findMany({ where: { organizationId }, select: { id: true, number: true, name: true } }),
      tx.initiative.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.issueTemplate.findMany({ where: { organizationId }, select: { id: true, name: true } }),
      tx.githubInstallation.findMany({ where: { organizationId }, select: { id: true, accountLogin: true } }),
      tx.githubRepository.findMany({ where: { organizationId }, select: { id: true, fullName: true } }),
      tx.slackInstallation.findMany({ where: { organizationId }, select: { id: true, teamName: true } }),
    ]);

    return {
      teams: new Map(teams.map((row) => [row.id, { key: row.key, name: row.name }])),
      states: new Map(states.map((row) => [row.id, row.name])),
      labels: new Map(labels.map((row) => [row.id, row.name])),
      projects: new Map(projects.map((row) => [row.id, row.name])),
      milestones: new Map(milestones.map((row) => [row.id, row.name])),
      cycles: new Map(cycles.map((row) => [row.id, { number: row.number, name: row.name }])),
      initiatives: new Map(initiatives.map((row) => [row.id, row.name])),
      templates: new Map(templates.map((row) => [row.id, row.name])),
      githubInstallations: new Map(githubInstallations.map((row) => [row.id, row.accountLogin])),
      githubRepos: new Map(githubRepos.map((row) => [row.id, row.fullName])),
      slackInstallations: new Map(slackInstallations.map((row) => [row.id, row.teamName])),
    };
  });
}

/** Wiersze stronami, każda w krótkiej transakcji, żeby duża firma nie zajęła pamięci ani połączenia z bazą. */
export async function* readPages<T>(
  ctx: Pick<ExportContext, "db" | "organizationId" | "pageSize" | "signal">,
  read: (tx: Tx, after: T | undefined, take: number) => Promise<T[]>,
): AsyncGenerator<T> {
  let after: T | undefined;
  do {
    ctx.signal.throwIfAborted();
    const page = await withCompanyExport(ctx.db, ctx.organizationId, (tx) => read(tx, after, ctx.pageSize));
    yield* page;
    after = page.length === ctx.pageSize ? page.at(-1) : undefined;
  } while (after);
}

/**
 * Wiersze tabel z kluczem złożonym `(teamId, enum)`, dla których Prisma nie ma filtru `gt` na typie wyliczeniowym.
 * Czyta po kilka zespołów na transakcję, zachowując stały porządek bez `skip`.
 */
export async function* readPagesByTeam<T>(
  ctx: Pick<ExportContext, "db" | "organizationId" | "pageSize" | "signal" | "refs">,
  rowsPerTeam: number,
  read: (tx: Tx, teamIds: string[]) => Promise<T[]>,
): AsyncGenerator<T> {
  const teamIds = [...ctx.refs.teams.keys()].sort();
  const teamsPerPage = Math.max(1, Math.floor(ctx.pageSize / rowsPerTeam));
  for (let offset = 0; offset < teamIds.length; offset += teamsPerPage) {
    ctx.signal.throwIfAborted();
    const batch = teamIds.slice(offset, offset + teamsPerPage);
    const page = await withCompanyExport(ctx.db, ctx.organizationId, (tx) => read(tx, batch));
    yield* page;
  }
}

/** Kolumny osoby identyfikowanej przez konto Monorise: imię i nazwisko, pracownik Core i konto. */
export function accountColumns<T>(
  people: PeopleDirectory,
  keyPrefix: string,
  labelPrefix: string,
  getAccountId: (row: T) => string | null | undefined,
): readonly ExportColumn<T>[] {
  return [
    {
      key: keyPrefix,
      label: labelPrefix,
      value: (row) => {
        const id = getAccountId(row);
        return id ? people.byAccount.get(id)?.name : null;
      },
    },
    {
      key: `${keyPrefix}EmployeeId`,
      label: `Identyfikator pracownika (${labelPrefix.toLowerCase()})`,
      value: (row) => {
        const id = getAccountId(row);
        return id ? (people.byAccount.get(id)?.employeeId ?? null) : null;
      },
    },
    {
      key: `${keyPrefix}AccountId`,
      label: `Identyfikator konta (${labelPrefix.toLowerCase()})`,
      value: (row) => getAccountId(row) ?? null,
    },
  ];
}

/** Kolumny osoby identyfikowanej przez pracownika Core: imię i nazwisko oraz identyfikator pracownika. */
export function employeeColumns<T>(
  people: PeopleDirectory,
  keyPrefix: string,
  labelPrefix: string,
  getEmployeeId: (row: T) => string | null | undefined,
): readonly ExportColumn<T>[] {
  return [
    {
      key: keyPrefix,
      label: labelPrefix,
      value: (row) => {
        const id = getEmployeeId(row);
        return id ? (people.byEmployee.get(id) ?? null) : null;
      },
    },
    {
      key: `${keyPrefix}EmployeeId`,
      label: `Identyfikator pracownika (${labelPrefix.toLowerCase()})`,
      value: (row) => getEmployeeId(row) ?? null,
    },
  ];
}

/** Formatuje datę kalendarzową (`@db.Date`) do postaci `YYYY-MM-DD`. */
export function formatDateOnly(date: Date | null | undefined): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/** Formatuje wartość JSON do zwartego napisu w komórce eksportu. */
export function formatJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/** Buduje klucz zadania, np. `MAG-12`, na podstawie identyfikatora zespołu i numeru. */
export function formatIssueKey(refs: ReferenceMaps, teamId: string, number: number): string {
  const key = refs.teams.get(teamId)?.key;
  return key ? `${key}-${number}` : String(number);
}

/** Formatuje etykietę cyklu na podstawie jego nazwy albo numeru. */
export function formatCycleLabel(refs: ReferenceMaps, cycleId: string | null): string | null {
  if (!cycleId) return null;
  const cycle = refs.cycles.get(cycleId);
  if (!cycle) return null;
  return cycle.name?.trim() || `Cykl ${cycle.number}`;
}

function sanitizeArchiveSegment(raw: string, treatAsFileName: boolean): string {
  const base = treatAsFileName ? sanitizeAttachmentFileName(raw) : raw.toWellFormed().normalize("NFC");
  let cleaned = "";
  for (let i = 0; i < base.length; i += 1) {
    const code = base.charCodeAt(i);
    const ch = base[i]!;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    if (
      (!treatAsFileName && (ch === "/" || ch === "\\")) ||
      ch === ":" ||
      ch === "*" ||
      ch === "?" ||
      ch === '"' ||
      ch === "<" ||
      ch === ">" ||
      ch === "|"
    ) {
      cleaned += "_";
    } else {
      cleaned += ch;
    }
  }
  const trimmed = cleaned
    .trim()
    .replace(/^\.+/, "")
    .trim()
    .replace(/[. ]+$/, "");
  if (trimmed.length === 0) return treatAsFileName ? "plik" : "zadanie";
  return trimmed.slice(0, 150);
}

function splitFileExtension(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { stem: fileName, ext: "" };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

/**
 * Buduje ścieżkę pliku w archiwum pod `zalaczniki/<klucz zadania>/<nazwa pliku>`.
 * Przy powtórzeniu tej samej nazwy w jednym zadaniu dopisuje skrót identyfikatora załącznika przed rozszerzeniem.
 */
export function buildAttachmentArchivePath(
  issueKey: string,
  fileName: string,
  attachmentId: string,
  usedPaths: Set<string>,
): string {
  const safeIssueKey = sanitizeArchiveSegment(issueKey, false);
  const safeFileName = sanitizeArchiveSegment(fileName, true);
  const dir = `zalaczniki/${safeIssueKey}`;
  const candidate = `${dir}/${safeFileName}`;
  if (!usedPaths.has(candidate.toLowerCase())) {
    usedPaths.add(candidate.toLowerCase());
    return candidate;
  }

  const { stem, ext } = splitFileExtension(safeFileName);
  const suffix = `-${attachmentId.slice(0, 8)}`;
  const maxStem = Math.max(1, 150 - ext.length - suffix.length);
  const deduped = `${dir}/${stem.slice(0, maxStem)}${suffix}${ext}`;
  if (!usedPaths.has(deduped.toLowerCase())) {
    usedPaths.add(deduped.toLowerCase());
    return deduped;
  }

  let index = 2;
  while (true) {
    const extra = `-${index}`;
    const maxIndexedStem = Math.max(1, 150 - ext.length - suffix.length - extra.length);
    const next = `${dir}/${stem.slice(0, maxIndexedStem)}${suffix}${extra}${ext}`;
    if (!usedPaths.has(next.toLowerCase())) {
      usedPaths.add(next.toLowerCase());
      return next;
    }
    index += 1;
  }
}

/** Zapisuje wszystkie tabele i załączniki jednej firmy do archiwum eksportu. */
export async function collectCompanyData(
  writer: ExportWriter,
  job: DataExportJob,
  signal: AbortSignal,
  { db, core, readAttachment = defaultReadAttachment, pageSize = DEFAULT_PAGE_SIZE }: CollectOptions,
): Promise<void> {
  const { organizationId } = job;
  const people = await loadPeople(core, organizationId, signal);
  const refs = await loadReferenceMaps(db, organizationId, signal);
  const ctx: ExportContext = { db, organizationId, pageSize, signal, people, refs, readAttachment };

  await exportIssueTables(writer, ctx);
  await exportPlanningTables(writer, ctx);
  await exportIntegrationTables(writer, ctx);
}

export function createKivoTasksDataExports(): DataExports {
  return createDataExports({
    core: getDataRequestsCoreClient(),
    productKey: KIVOTASKS_PERMISSIONS.product,
    title: "KivoTasks",
    collect: (writer, job, signal) =>
      collectCompanyData(writer, job, signal, { db: getDb(), core: getMachineCoreClient() }),
    intervalMs: config.dataExportsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[kivotasks.data-exports] Eksport ${job?.exportId ?? "(odbiór z Core)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __kivotasksDataExports?: DataExports };

/** Przygotowuje części eksportu zlecone przez Core, gdy `config.dataExportsIntervalMs > 0`. */
export function startDataExports(): void {
  if (processGlobal.__kivotasksDataExports || config.dataExportsIntervalMs <= 0) return;
  processGlobal.__kivotasksDataExports = createKivoTasksDataExports();
  processGlobal.__kivotasksDataExports.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_export.requested`. */
export function wakeDataExports(): void {
  processGlobal.__kivotasksDataExports?.wake();
}
