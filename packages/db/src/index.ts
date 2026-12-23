import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/prisma/client.js";

export {
  InboxItemKind,
  IssueEventType,
  IssueRelationType,
  PersonListKind,
  PersonListSource,
  PersonListStatus,
  Prisma,
  PrismaClient,
  ProjectHealth,
  ProjectStatus,
  TemplateSubtaskAssignee,
  TimeEntrySource,
  WorkflowStateCategory,
} from "./generated/prisma/client.js";
export type * from "./generated/prisma/models.js";
export { uuidv7 } from "./ids.js";

/** Klient transakcji: to samo API co PrismaClient, bez metod sterujących połączeniem. */
export type Tx = Prisma.TransactionClient;

export interface CreateDbOptions {
  /** Maksymalna liczba połączeń w puli `pg.Pool` (domyślnie jak w `pg`). */
  max?: number;
}

/**
 * Klient bazy kivo_tasks. Serwer łączy się rolą kivo_tasks_app (bez uprawnień właściciela tabel i bez
 * BYPASSRLS), więc tabele domenowe z RLS są dostępne wyłącznie przez withUser (ADR-0037).
 */
export function createDb(connectionString: string, options?: CreateDbOptions): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      ...(options?.max !== undefined ? { max: options.max } : {}),
    }),
  });
}

/** Kto działa: konto Monorise i jego firma, zawsze z tokenu albo sesji Core, nigdy z treści żądania. */
export interface Actor {
  organizationId: string;
  accountId: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new Error(`Nieprawidłowy UUID w ${label}`);
  }
  return value;
}

/**
 * Ustawia zmienną lokalną transakcji `app.organization_id` dla operacji systemowych przypisanych
 * do firmy (np. odbiorca kanału zdarzeń Core bez zalogowanej osoby). Wartość znika po zakończeniu
 * transakcji, więc nie przecieka między połączeniami z puli.
 */
export async function setTransactionOrganization(tx: Pick<Tx, "$executeRaw">, organizationId: string): Promise<void> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  await tx.$executeRaw`SELECT set_config('app.organization_id', ${validOrganizationId}, true)`;
}

/**
 * Działanie w imieniu osoby z firmy. Ustawia zmienne transakcji `app.organization_id` i `app.account_id`,
 * z których korzystają polityki RLS; po transakcji wartości znikają, więc nie przeciekają między
 * połączeniami z puli.
 *
 * `options.timeout` wydłuża limit transakcji (domyślnie 5 s w Prismie) dla rzadkich dużych zapisów, np. importu
 * 5000 zadań z CSV (etap 4f).
 */
export async function withUser<T>(
  db: PrismaClient,
  actor: Actor,
  fn: (tx: Tx) => Promise<T>,
  options?: WithUserOptions,
): Promise<T> {
  const organizationId = assertUuid(actor.organizationId, "actor.organizationId");
  const accountId = assertUuid(actor.accountId, "actor.accountId");
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true),
                                set_config('app.account_id', ${accountId}, true)`;
      return fn(tx);
    },
    options?.timeout === undefined ? undefined : { timeout: options.timeout },
  );
}

/**
 * Eksport danych firmy (K-26, ADR-0120): odczyt wszystkich danych jednej firmy bez osoby. Transakcja jest tylko
 * do odczytu, a firmę wskazuje Core w odebranym zleceniu.
 */
export async function withCompanyExport<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${validOrganizationId}, true),
                                set_config('app.account_id', '', true)`;
    return fn(tx);
  });
}

/**
 * Proces wysyłający outbox zdarzeń do Core (ADR-0115, wzór HiraHR). Czyści firmę i osobę w transakcji i ustawia
 * `app.outbox_worker`, więc polityki RLS pozwalają wyłącznie odczytać oczekujące zdarzenia wszystkich firm i zapisać
 * wynik wysyłki (bez prawa do INSERT i bez możliwości zmiany treści koperty). Inne tabele domenowe są wtedy niewidoczne.
 */
export async function withOutboxWorker<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.organization_id', '', true),
                                set_config('app.account_id', '', true),
                                set_config('app.outbox_worker', 'true', true)`;
    return fn(tx);
  });
}

/** Opcje transakcji `withUser`. */
export interface WithUserOptions {
  /** Najdłuższy czas transakcji w milisekundach (domyślnie 5000). */
  timeout?: number;
}
