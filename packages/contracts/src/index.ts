/**
 * Kontrakt API KivoTasks (`https://kivo.monorise.studio/api/v1`): schematy i typy wspólne dla serwera
 * i przeglądarki. Format odpowiedzi jak w standardzie API Monorise: `{ data, meta, error }`.
 */
import { z } from "zod";
import { IssueSla, IssueSlaFilter } from "./sla.js";

export const API_PREFIX = "/api/v1";

/** Klient OAuth aplikacji na telefon w MonoriseCore (ADR-0124). */
export const MOBILE_CLIENT_ID = "kivotasks-mobile";

/** Aplikacja na telefon podaje tu siebie i swoją wersję, np. `kivotasks-mobile/1.2.0` (ADR-0047). */
export const CLIENT_VERSION_HEADER = "X-Monorise-Client";

// ── Odpowiedzi, błędy i stronicowanie ───────────────────────────────────────

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "PRODUCT_ACCESS_REQUIRED",
  "APP_ACCESS_REQUIRED",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "STORAGE_QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "CLIENT_VERSION_UNSUPPORTED",
  "INTERNAL_ERROR",
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorDetail = z.object({
  field: z.string().optional(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetail>;

export const ApiErrorBody = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.array(ApiErrorDetail),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

export const ApiMeta = z.object({
  requestId: z.string(),
});
export type ApiMeta = z.infer<typeof ApiMeta>;

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

export const PageLimit = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT);
export const PageCursor = z.string().min(1).max(256);

export const ApiListMeta = ApiMeta.extend({
  nextCursor: z.string().nullable(),
});
export type ApiListMeta = z.infer<typeof ApiListMeta>;

/** Koperta udanej odpowiedzi API KivoTasks: `{ data, meta, error: null }` (ADR-0044). */
export function apiSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiMeta,
    error: z.null(),
  });
}

/** Koperta udanej odpowiedzi listy ze stronicowaniem kursorowym (`meta.nextCursor`). */
export function apiListSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiListMeta,
    error: z.null(),
  });
}

/** Koperta odpowiedzi błędu API KivoTasks: `{ data: null, meta, error }` (ADR-0044). */
export function apiErrorSchema<T extends z.ZodType = typeof ApiErrorBody>(error?: T) {
  return z.object({
    data: z.null(),
    meta: ApiMeta,
    error: (error ?? ApiErrorBody) as T,
  });
}

export const ApiErrorResponse = apiErrorSchema();
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;

export interface ApiResponse<T> {
  data: T | null;
  meta: { requestId?: string; nextCursor?: string | null; [key: string]: unknown };
  error: ApiErrorBody | null;
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
}

export const Health = z.object({
  status: z.literal("ok"),
  version: z.string().nullable(),
});
export type Health = z.infer<typeof Health>;

// ── Zalogowana osoba i firma (z MonoriseCore) ───────────────────────────────

export const Capabilities = z.object({
  hasProductAccess: z.boolean(),
  readIssues: z.boolean(),
  writeIssues: z.boolean(),
  commentIssues: z.boolean(),
  manageTeams: z.boolean(),
  createTeams: z.boolean(),
  manageProjects: z.boolean(),
  manageInitiatives: z.boolean(),
  /** Połączenie firmy z GitHubem (`kivotasks.integrations.manage` w zakresie całej firmy, etap 4g). */
  manageIntegrations: z.boolean(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const Me = z.object({
  account: z.object({
    id: z.string(),
    /** `null` w trybie wsparcia: operator nie ma konta w firmie. */
    email: z.string().nullable(),
  }),
  employee: z.object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    fullName: z.string(),
    jobTitle: z.string().nullable(),
  }),
  organization: z.object({
    id: z.string(),
    name: z.string(),
  }),
  /** Aplikacje osoby w firmie z `GET /core/v1/me` na potrzeby przełącznika aplikacji (ADR-0118). */
  apps: z.object({
    products: z.array(z.string()),
    portal: z.boolean(),
  }),
  /** Tryb wsparcia (ADR-0119): operator Monorise ogląda dane firmy do końca zgody Ownera. Dla osób z firmy `null`. */
  support: z.object({ expiresAt: z.iso.datetime() }).nullable(),
  capabilities: Capabilities,
});
export type Me = z.infer<typeof Me>;

// ── Wspólne typy domenowe etapu 1a ──────────────────────────────────────────

export const COLOR_TOKENS = [
  "gray",
  "blue",
  "cyan",
  "teal",
  "green",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
] as const;
export const ColorToken = z.enum(COLOR_TOKENS);
export type ColorToken = z.infer<typeof ColorToken>;

export const TEAM_KEY_REGEX = /^[A-Z]{2,5}$/;
export const TeamKey = z
  .string()
  .trim()
  .regex(TEAM_KEY_REGEX, "Klucz zespołu musi składać się z 2 do 5 wielkich liter A-Z");
export type TeamKey = z.infer<typeof TeamKey>;

export const ISSUE_IDENTIFIER_REGEX = /^[A-Za-z]{2,5}-[1-9]\d*$/;

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isRealCalendarDate(value: string): boolean {
  if (!DATE_ONLY_REGEX.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

export const DateOnlyString = z
  .string()
  .regex(DATE_ONLY_REGEX, "Podaj datę w formacie RRRR-MM-DD")
  .refine(isRealCalendarDate, "Podaj poprawną datę kalendarzową");
export type DateOnlyString = z.infer<typeof DateOnlyString>;

/** Górna granica pozycji statusu (kolumna INTEGER w bazie, z zapasem na kolejne statusy). */
export const WORKFLOW_STATE_POSITION_MAX = 1_000_000;

/**
 * Kategorie statusów w kolejności obiegu. `TRIAGE` (etap 3c-3, ADR-0108) to kolejka zgłoszeń zespołu: co najwyżej
 * jeden aktywny status tej kategorii w zespole, tworzony i archiwizowany przez ustawienia triage zespołu.
 */
export const WORKFLOW_STATE_CATEGORIES = [
  "TRIAGE",
  "BACKLOG",
  "UNSTARTED",
  "STARTED",
  "COMPLETED",
  "CANCELED",
] as const;
export const WorkflowStateCategory = z.enum(WORKFLOW_STATE_CATEGORIES);
export type WorkflowStateCategory = z.infer<typeof WorkflowStateCategory>;

/** Kategorie, które można wybrać przy tworzeniu i edycji statusu (status triage zarządzają ustawienia triage). */
export const EDITABLE_WORKFLOW_STATE_CATEGORIES = ["BACKLOG", "UNSTARTED", "STARTED", "COMPLETED", "CANCELED"] as const;
export const EditableWorkflowStateCategory = z.enum(EDITABLE_WORKFLOW_STATE_CATEGORIES, {
  error: "Status triage włącza się w ustawieniach triage zespołu",
});
export type EditableWorkflowStateCategory = z.infer<typeof EditableWorkflowStateCategory>;

export interface DefaultWorkflowStateDefinition {
  readonly name: string;
  readonly category: WorkflowStateCategory;
  readonly color: ColorToken;
  readonly position: number;
}

export const DEFAULT_WORKFLOW_STATES = [
  { name: "Backlog", category: "BACKLOG", color: "gray", position: 0 },
  { name: "Do zrobienia", category: "UNSTARTED", color: "blue", position: 1 },
  { name: "W toku", category: "STARTED", color: "yellow", position: 2 },
  { name: "Do przeglądu", category: "STARTED", color: "purple", position: 3 },
  { name: "Zrobione", category: "COMPLETED", color: "green", position: 4 },
  { name: "Anulowane", category: "CANCELED", color: "red", position: 5 },
] as const satisfies readonly DefaultWorkflowStateDefinition[];

/** Status kolejki triage tworzony przy pierwszym włączeniu triage (pozycja przed pierwszym statusem zespołu). */
export const TRIAGE_WORKFLOW_STATE = { name: "Triage", category: "TRIAGE", color: "gray" } as const satisfies Omit<
  DefaultWorkflowStateDefinition,
  "position"
>;

export const ISSUE_PRIORITIES = [0, 1, 2, 3, 4] as const;
export type IssuePriorityValue = (typeof ISSUE_PRIORITIES)[number];
export const IssuePriority = z.number().int().min(0).max(4);
export type IssuePriority = z.infer<typeof IssuePriority>;

export const ISSUE_PRIORITY_LABELS: Record<IssuePriorityValue, string> = {
  0: "Brak",
  1: "Pilny",
  2: "Wysoki",
  3: "Średni",
  4: "Niski",
};

export const ISSUE_RELATION_TYPES = ["BLOCKS", "RELATED", "DUPLICATE"] as const;
export const IssueRelationType = z.enum(ISSUE_RELATION_TYPES);
export type IssueRelationType = z.infer<typeof IssueRelationType>;

export const ISSUE_RELATION_VIEW_TYPES = ["BLOCKS", "BLOCKED_BY", "RELATED", "DUPLICATE"] as const;
export const IssueRelationViewType = z.enum(ISSUE_RELATION_VIEW_TYPES);
export type IssueRelationViewType = z.infer<typeof IssueRelationViewType>;

export const ISSUE_RELATION_DIRECTIONS = ["OUTGOING", "INCOMING"] as const;
export const IssueRelationDirection = z.enum(ISSUE_RELATION_DIRECTIONS);
export type IssueRelationDirection = z.infer<typeof IssueRelationDirection>;

/** `sla`: najbliższy termin SLA najpierw, zadania bez SLA na końcu (etap 4e). */
export const ISSUE_SORT_OPTIONS = ["priority", "updated", "created", "dueDate", "manual", "sla"] as const;
export const IssueSort = z.enum(ISSUE_SORT_OPTIONS);
export type IssueSort = z.infer<typeof IssueSort>;

export const ISSUE_GROUP_BY_OPTIONS = ["status", "assignee", "priority", "project", "cycle", "label", "none"] as const;
export const IssueGroupBy = z.enum(ISSUE_GROUP_BY_OPTIONS);
export type IssueGroupBy = z.infer<typeof IssueGroupBy>;

// ── Zespoły ─────────────────────────────────────────────────────────────────

export const Team = z.object({
  id: z.string(),
  organizationId: z.string(),
  key: z.string(),
  name: z.string(),
  nextIssueNumber: z.number().int(),
  cyclesEnabled: z.boolean(),
  /** Zespół przyjmuje zgłoszenia od osób spoza zespołu do kolejki triage (ADR-0108). */
  triageEnabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
});
export type Team = z.infer<typeof Team>;

export const TeamsList = z.object({
  teams: z.array(Team),
});
export type TeamsList = z.infer<typeof TeamsList>;

export const CreateTeamInput = z.object({
  unitId: z.uuid("Podaj poprawny identyfikator jednostki organizacyjnej"),
  key: TeamKey,
});
export type CreateTeamInput = z.input<typeof CreateTeamInput>;

export const UpdateTeamInput = z.object({
  key: TeamKey,
});
export type UpdateTeamInput = z.input<typeof UpdateTeamInput>;

export const CoreUnitType = z.enum(["BRANCH", "DEPARTMENT", "TEAM"]);
export type CoreUnitType = z.infer<typeof CoreUnitType>;

export const TeamCandidate = z.object({
  id: z.string(),
  name: z.string(),
  type: CoreUnitType,
  parentId: z.string().nullable(),
});
export type TeamCandidate = z.infer<typeof TeamCandidate>;

export const TeamCandidatesList = z.object({
  candidates: z.array(TeamCandidate),
});
export type TeamCandidatesList = z.infer<typeof TeamCandidatesList>;

export const MemberAbsence = z.object({
  startDate: DateOnlyString,
  endDate: DateOnlyString,
});
export type MemberAbsence = z.infer<typeof MemberAbsence>;

export const TeamMember = z.object({
  accountId: z.string(),
  employeeId: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  absence: MemberAbsence.nullable(),
});
export type TeamMember = z.infer<typeof TeamMember>;

export const TeamMembersList = z.object({
  members: z.array(TeamMember),
});
export type TeamMembersList = z.infer<typeof TeamMembersList>;

// ── Statusy obiegu zadań ────────────────────────────────────────────────────

export const WorkflowState = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  name: z.string(),
  category: WorkflowStateCategory,
  color: ColorToken,
  position: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkflowState = z.infer<typeof WorkflowState>;

export const WorkflowStatesList = z.object({
  states: z.array(WorkflowState),
});
export type WorkflowStatesList = z.infer<typeof WorkflowStatesList>;

export const CreateWorkflowStateInput = z.object({
  name: z.string().trim().min(1, "Nazwa statusu jest wymagana").max(40, "Nazwa statusu może mieć najwyżej 40 znaków"),
  category: EditableWorkflowStateCategory,
  color: ColorToken,
  position: z.number().int().min(0).max(WORKFLOW_STATE_POSITION_MAX).optional(),
});
export type CreateWorkflowStateInput = z.input<typeof CreateWorkflowStateInput>;

export const UpdateWorkflowStateInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nazwa statusu nie może być pusta")
    .max(40, "Nazwa statusu może mieć najwyżej 40 znaków")
    .optional(),
  category: EditableWorkflowStateCategory.optional(),
  color: ColorToken.optional(),
  position: z.number().int().min(0).max(WORKFLOW_STATE_POSITION_MAX).optional(),
});
export type UpdateWorkflowStateInput = z.input<typeof UpdateWorkflowStateInput>;

// ── Etykiety ────────────────────────────────────────────────────────────────

export const Label = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  name: z.string(),
  color: ColorToken,
  createdAt: z.string(),
});
export type Label = z.infer<typeof Label>;

export const LabelsList = z.object({
  labels: z.array(Label),
});
export type LabelsList = z.infer<typeof LabelsList>;

export const CreateLabelInput = z.object({
  name: z.string().trim().min(1, "Nazwa etykiety jest wymagana").max(40, "Nazwa etykiety może mieć najwyżej 40 znaków"),
  color: ColorToken,
});
export type CreateLabelInput = z.input<typeof CreateLabelInput>;

export const UpdateLabelInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nazwa etykiety nie może być pusta")
    .max(40, "Nazwa etykiety może mieć najwyżej 40 znaków")
    .optional(),
  color: ColorToken.optional(),
});
export type UpdateLabelInput = z.input<typeof UpdateLabelInput>;

// ── Zadania, relacje i wyszukiwanie ─────────────────────────────────────────

export const IssueStateSummary = z.object({
  id: z.string(),
  name: z.string(),
  category: WorkflowStateCategory,
  color: ColorToken,
  position: z.number().int(),
});
export type IssueStateSummary = z.infer<typeof IssueStateSummary>;

export const IssueLabelSummary = z.object({
  id: z.string(),
  name: z.string(),
  color: ColorToken,
});
export type IssueLabelSummary = z.infer<typeof IssueLabelSummary>;

export const IssueProjectSummary = z.object({
  id: z.string(),
  name: z.string(),
  color: ColorToken,
});
export type IssueProjectSummary = z.infer<typeof IssueProjectSummary>;

export const IssueMilestoneSummary = z.object({
  id: z.string(),
  name: z.string(),
});
export type IssueMilestoneSummary = z.infer<typeof IssueMilestoneSummary>;

export const IssueCycleSummary = z.object({
  id: z.string(),
  number: z.number().int().min(1),
  name: z.string().nullable(),
  startsOn: DateOnlyString,
  endsOn: DateOnlyString,
});
export type IssueCycleSummary = z.infer<typeof IssueCycleSummary>;

export const IssueReference = z.object({
  id: z.string(),
  teamId: z.string(),
  identifier: z.string(),
  number: z.number().int(),
  title: z.string(),
  priority: IssuePriority,
  state: IssueStateSummary,
  assigneeAccountId: z.string().nullable(),
});
export type IssueReference = z.infer<typeof IssueReference>;

export const IssueRelationView = z.object({
  id: z.string(),
  type: IssueRelationViewType,
  direction: IssueRelationDirection,
  relatedIssue: IssueReference,
  createdAt: z.string(),
});
export type IssueRelationView = z.infer<typeof IssueRelationView>;

export const IssueListItem = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  identifier: z.string(),
  number: z.number().int(),
  title: z.string(),
  stateId: z.string(),
  state: IssueStateSummary,
  priority: IssuePriority,
  assigneeAccountId: z.string().nullable(),
  creatorAccountId: z.string(),
  /** Osoba spoza zespołu, która zgłosiła zadanie do triage (ADR-0108); `null` dla zwykłych zadań. */
  requesterAccountId: z.string().nullable(),
  dueDate: z.string().nullable(),
  estimate: z.number().int().nullable(),
  parentId: z.string().nullable(),
  project: IssueProjectSummary.nullable(),
  milestone: IssueMilestoneSummary.nullable(),
  cycle: IssueCycleSummary.nullable(),
  sortOrder: z.number(),
  labels: z.array(IssueLabelSummary),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  canceledAt: z.string().nullable(),
  /** Zadanie w archiwum (etap 4b-1): tylko do odczytu, dopóki ktoś go nie przywróci; `null` poza archiwum. */
  archivedAt: z.string().nullable(),
  /** Termin reakcji (etap 4e); `null`, gdy zadanie nie ma SLA. */
  sla: IssueSla.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IssueListItem = z.infer<typeof IssueListItem>;

export const IssueList = z.array(IssueListItem);
export type IssueList = z.infer<typeof IssueList>;

/**
 * Dostęp osoby oglądającej zadanie: `TEAM` z uprawnień do zespołu, `GUEST` z udostępnienia projektu
 * (ADR-0109: podgląd i komentowanie w udostępnionym projekcie bez cyklu i zadań spoza projektu),
 * `REQUESTER` tylko jako zgłaszający (ADR-0108: podgląd własnego zgłoszenia i komentowanie, bez etykiet,
 * cyklu, projektu i zadań zespołu).
 */
export const ISSUE_VIEWER_ACCESS = ["TEAM", "GUEST", "REQUESTER"] as const;
export const IssueViewerAccess = z.enum(ISSUE_VIEWER_ACCESS);
export type IssueViewerAccess = z.infer<typeof IssueViewerAccess>;

/** Źródło importu zadań (etap 4f): zwykły plik CSV albo eksport CSV z Jiry (rozpoznany po kolumnach). */
export const IMPORT_SOURCES = ["CSV", "JIRA"] as const;
export const ImportSource = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSource>;

/** Stan pull requesta z GitHuba widoczny przy zadaniu (etap 4g, ADR-0112). */
export const GITHUB_PULL_REQUEST_STATES = ["DRAFT", "OPEN", "MERGED", "CLOSED"] as const;
export const GithubPullRequestState = z.enum(GITHUB_PULL_REQUEST_STATES);
export type GithubPullRequestState = z.infer<typeof GithubPullRequestState>;

/** Powiązanie zamykające (gałąź albo `Fixes MAG-12`: przesuwa status) albo zwykłe (`Refs MAG-12`: tylko pokazuje). */
export const GITHUB_LINK_KINDS = ["CLOSES", "REFERENCES"] as const;
export const GithubLinkKind = z.enum(GITHUB_LINK_KINDS);
export type GithubLinkKind = z.infer<typeof GithubLinkKind>;

/** Skąd pochodzi powiązanie: nazwa gałęzi, tytuł, opis pull requesta albo dodane ręcznie w KivoTasks. */
export const GITHUB_LINK_SOURCES = ["BRANCH", "TITLE", "DESCRIPTION", "MANUAL"] as const;
export const GithubLinkSource = z.enum(GITHUB_LINK_SOURCES);
export type GithubLinkSource = z.infer<typeof GithubLinkSource>;

/** Pull request powiązany z zadaniem (etap 4g); bez opisu, kodu i komentarzy. */
export const IssuePullRequest = z.object({
  /** Identyfikator pull requesta w KivoTasks (do usunięcia powiązania). */
  id: z.string(),
  /** Repozytorium `właściciel/nazwa`, np. `acme/skaner`. */
  repository: z.string(),
  number: z.number().int(),
  title: z.string(),
  /** Adres pull requesta w GitHubie. */
  url: z.string(),
  state: GithubPullRequestState,
  headBranch: z.string(),
  authorLogin: z.string().nullable(),
  kind: GithubLinkKind,
  source: GithubLinkSource,
  mergedAt: z.string().nullable(),
  /** Ostatnia zmiana pull requesta w GitHubie. */
  updatedAt: z.string(),
});
export type IssuePullRequest = z.infer<typeof IssuePullRequest>;

export const IssueDetail = IssueListItem.extend({
  description: z.string().nullable(),
  /** Źródło importu, z którego pochodzi zadanie (etap 4f); `null` dla zadań utworzonych w KivoTasks. */
  importSource: ImportSource.nullable(),
  /** Klucz zadania w źródle importu, np. `WH-104` z Jiry; tylko odnośnik, `null` bez klucza albo poza importem. */
  importKey: z.string().nullable(),
  /**
   * Odnośnik do wiadomości w Slacku, z której utworzono zadanie (etap 4h, ADR-0114), np.
   * `https://acme.slack.com/archives/C0123/p1734264000000100`; `null` dla zadań spoza Slacka i dla zgłaszającego.
   */
  slackMessageUrl: z.string().nullable(),
  /** Pull requesty z GitHuba powiązane z zadaniem (etap 4g), od ostatnio zmienionych; pusta lista dla zgłaszającego. */
  pullRequests: z.array(IssuePullRequest),
  parent: IssueReference.nullable(),
  children: z.array(IssueReference),
  relations: z.array(IssueRelationView),
  isSubscribed: z.boolean(),
  viewerAccess: IssueViewerAccess,
  viewerCanComment: z.boolean(),
});
export type IssueDetail = z.infer<typeof IssueDetail>;

export const CreateIssueInput = z
  .object({
    teamId: z.uuid("Podaj poprawny identyfikator zespołu"),
    title: z
      .string()
      .trim()
      .min(1, "Tytuł zadania jest wymagany")
      .max(255, "Tytuł zadania może mieć najwyżej 255 znaków"),
    description: z.string().max(50_000, "Opis może mieć najwyżej 50 000 znaków").nullable().optional(),
    stateId: z.uuid("Podaj poprawny identyfikator statusu").optional(),
    priority: IssuePriority.optional(),
    assigneeAccountId: z.uuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
    labelIds: z.array(z.uuid("Podaj poprawny identyfikator etykiety")).max(50).optional(),
    dueDate: DateOnlyString.nullable().optional(),
    estimate: z.number().int().min(0).max(100).nullable().optional(),
    parentId: z.uuid("Podaj poprawny identyfikator zadania nadrzędnego").nullable().optional(),
    projectId: z.uuid("Podaj poprawny identyfikator projektu").nullable().optional(),
    projectMilestoneId: z.uuid("Podaj poprawny identyfikator kamienia milowego").nullable().optional(),
    cycleId: z.uuid("Podaj poprawny identyfikator cyklu").nullable().optional(),
    /**
     * Szablon tego samego zespołu, którego podzadania powstaną razem z zadaniem w jednej transakcji (etap 4a,
     * ADR-0123). Z szablonu pochodzą wyłącznie podzadania; wszystkie pola samego zadania pochodzą z żądania.
     */
    subtasksTemplateId: z.uuid("Podaj poprawny identyfikator szablonu").nullable().optional(),
  })
  .refine((data) => !data.projectMilestoneId || Boolean(data.projectId), {
    path: ["projectMilestoneId"],
    message: "Kamień milowy wymaga przypisania zadania do projektu",
  });
export type CreateIssueInput = z.input<typeof CreateIssueInput>;

export const UpdateIssueInput = z
  .object({
    teamId: z.uuid("Podaj poprawny identyfikator zespołu").optional(),
    title: z
      .string()
      .trim()
      .min(1, "Tytuł zadania nie może być pusty")
      .max(255, "Tytuł zadania może mieć najwyżej 255 znaków")
      .optional(),
    description: z.string().max(50_000, "Opis może mieć najwyżej 50 000 znaków").nullable().optional(),
    stateId: z.uuid("Podaj poprawny identyfikator statusu").optional(),
    priority: IssuePriority.optional(),
    assigneeAccountId: z.uuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
    labelIds: z.array(z.uuid("Podaj poprawny identyfikator etykiety")).max(50).optional(),
    dueDate: DateOnlyString.nullable().optional(),
    estimate: z.number().int().min(0).max(100).nullable().optional(),
    parentId: z.uuid("Podaj poprawny identyfikator zadania nadrzędnego").nullable().optional(),
    projectId: z.uuid("Podaj poprawny identyfikator projektu").nullable().optional(),
    projectMilestoneId: z.uuid("Podaj poprawny identyfikator kamienia milowego").nullable().optional(),
    cycleId: z.uuid("Podaj poprawny identyfikator cyklu").nullable().optional(),
    sortOrder: z.number().finite().optional(),
  })
  .refine(
    (data) => !(data.projectId === null && data.projectMilestoneId !== undefined && data.projectMilestoneId !== null),
    {
      path: ["projectMilestoneId"],
      message: "Kamień milowy wymaga przypisania zadania do projektu",
    },
  );
export type UpdateIssueInput = z.input<typeof UpdateIssueInput>;

export const CreateIssueRelationInput = z.object({
  relatedIssueId: z.uuid("Podaj poprawny identyfikator powiązanego zadania"),
  type: IssueRelationViewType,
});
export type CreateIssueRelationInput = z.input<typeof CreateIssueRelationInput>;

export const AssigneeFilter = z.union([
  z.literal("me"),
  z.literal("none"),
  z.uuid("Podaj 'me', 'none' lub poprawny identyfikator konta"),
]);
export type AssigneeFilter = z.infer<typeof AssigneeFilter>;

export const ParentFilter = z.union([
  z.literal("none"),
  z.uuid("Podaj 'none' lub poprawny identyfikator zadania nadrzędnego"),
]);
export type ParentFilter = z.infer<typeof ParentFilter>;

export const ProjectFilter = z.union([z.literal("none"), z.uuid("Podaj 'none' lub poprawny identyfikator projektu")]);
export type ProjectFilter = z.infer<typeof ProjectFilter>;

export const ProjectMilestoneFilter = z.union([
  z.literal("none"),
  z.uuid("Podaj 'none' lub poprawny identyfikator kamienia milowego"),
]);
export type ProjectMilestoneFilter = z.infer<typeof ProjectMilestoneFilter>;

export const CycleFilter = z.union([z.literal("none"), z.uuid("Podaj 'none' lub poprawny identyfikator cyklu")]);
export type CycleFilter = z.infer<typeof CycleFilter>;

export const BooleanQueryParam = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .transform((value) => value === true || value === "true");

/**
 * Zadania w archiwum na liście: bez parametru lista ich nie pokazuje, `include` dokłada je do wyników,
 * a `only` zwraca tylko je (strona „Archiwum” zespołu).
 */
export const ISSUE_ARCHIVED_FILTERS = ["include", "only"] as const;
export const IssueArchivedFilter = z.enum(ISSUE_ARCHIVED_FILTERS);
export type IssueArchivedFilter = z.infer<typeof IssueArchivedFilter>;

export const IssueListQuery = z.object({
  teamId: z.uuid("Podaj poprawny identyfikator zespołu").optional(),
  stateId: z.uuid("Podaj poprawny identyfikator statusu").optional(),
  stateCategory: WorkflowStateCategory.optional(),
  assignee: AssigneeFilter.optional(),
  labelId: z.uuid("Podaj poprawny identyfikator etykiety").optional(),
  priority: z.coerce.number().int().min(0).max(4).optional(),
  parentId: ParentFilter.optional(),
  projectId: ProjectFilter.optional(),
  projectMilestoneId: ProjectMilestoneFilter.optional(),
  cycleId: CycleFilter.optional(),
  /** Kolejka triage: tylko zadania w statusie kategorii `TRIAGE`, od najstarszego (ADR-0108). */
  triage: BooleanQueryParam.optional(),
  /** `me`: moje zgłoszenia do triage innych zespołów (także bez uprawnień do zespołu). */
  requester: z.literal("me", { error: "Podaj 'me'" }).optional(),
  q: z.string().trim().max(200).optional(),
  includeCompleted: BooleanQueryParam.optional(),
  archived: IssueArchivedFilter.optional(),
  /** Zadania według SLA (etap 4e): `active`, `at_risk` albo `breached`. */
  sla: IssueSlaFilter.optional(),
  sort: IssueSort.default("updated"),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type IssueListQuery = z.input<typeof IssueListQuery>;
export type ParsedIssueListQuery = z.infer<typeof IssueListQuery>;

export const SearchIssuesQuery = z.object({
  q: z.string().trim().max(200).default(""),
});
export type SearchIssuesQuery = z.input<typeof SearchIssuesQuery>;

export const SearchIssuesResult = z.object({
  issues: z.array(IssueListItem),
});
export type SearchIssuesResult = z.infer<typeof SearchIssuesResult>;

// ── Współpraca etapu 2a: komentarze, reakcje, historia, obserwujący i skrzynka ──

export const COMMENT_REACTION_EMOJIS = ["👍", "❤️", "🎉", "😄", "👀", "🚀"] as const;
export const CommentReactionEmoji = z.enum(COMMENT_REACTION_EMOJIS);
export type CommentReactionEmoji = z.infer<typeof CommentReactionEmoji>;

export const ISSUE_EVENT_TYPES = [
  "CREATED",
  "TITLE_CHANGED",
  "DESCRIPTION_CHANGED",
  "STATE_CHANGED",
  "PRIORITY_CHANGED",
  "ASSIGNEE_CHANGED",
  "LABELS_CHANGED",
  "DUE_DATE_CHANGED",
  "ESTIMATE_CHANGED",
  "PARENT_CHANGED",
  "RELATION_ADDED",
  "RELATION_REMOVED",
  "DELETED",
  "ATTACHMENT_ADDED",
  "ATTACHMENT_REMOVED",
  "PROJECT_CHANGED",
  "MILESTONE_CHANGED",
  "CYCLE_CHANGED",
  /** Zespół przyjął zgłoszenie (ADR-0108): `before`/`after` = `{ stateId, stateName }`. */
  "TRIAGE_ACCEPTED",
  /**
   * Zespół odrzucił zgłoszenie (ADR-0108): `before` = `{ stateId, stateName }`, `after` = `{ stateId, stateName,
   * reason: "DECLINED" | "DUPLICATE", duplicateOfId, duplicateOfIdentifier, duplicateOfTeamId }` (pola duplikatu
   * `null` przy zwykłym odrzuceniu i ukryte, gdy osoba nie widzi zespołu duplikatu).
   */
  "TRIAGE_DECLINED",
  /**
   * Zadanie trafiło do archiwum (etap 4b-1): `after` = `{ reason: "MANUAL" | "AUTO" }`; przy `AUTO` wpis jest
   * systemowy (`actorAccountId` puste).
   */
  "ARCHIVED",
  /** Zadanie wróciło z archiwum (etap 4b-1). */
  "UNARCHIVED",
  /**
   * Pull request powiązany z zadaniem (etap 4g): `after` = `{ pullRequestId, repository, number, title, url, kind,
   * source: "GITHUB" | "MANUAL", linkSource }`; wpis systemowy (`actorAccountId` puste), gdy powiązanie przyszło z GitHuba.
   */
  "PULL_REQUEST_LINKED",
  /**
   * Powiązanie zadania z pull requestem usunięte (ręcznie albo przez aktualizację tekstu PR w GitHubie): `before` =
   * `{ pullRequestId, repository, number, title, url, kind, source: "GITHUB" | "MANUAL", linkSource }`; wpis systemowy
   * (`actorAccountId` puste), gdy usunięcie przyszło z GitHuba.
   */
  "PULL_REQUEST_UNLINKED",
] as const;
export const IssueEventType = z.enum(ISSUE_EVENT_TYPES);
export type IssueEventType = z.infer<typeof IssueEventType>;

/** `TRIAGE_ACCEPTED` i `TRIAGE_DECLINED` trafiają do zgłaszającego po rozpatrzeniu zgłoszenia (ADR-0108). */
/**
 * `SLA_WARNING` (minęło 80% czasu SLA) i `SLA_BREACHED` (minął termin SLA) to wpisy systemowe zadania w tle SLA
 * dla osoby przypisanej (etap 4e), bez osoby wykonującej (`actorAccountId` puste). `TIMER_AUTO_STOPPED` to wpis
 * systemowy dla osoby, której licznik czasu pracy zatrzymał się sam po 12 godzinach (K-09, ADR-0115).
 */
export const INBOX_ITEM_KINDS = [
  "ASSIGNED",
  "MENTIONED",
  "COMMENTED",
  "TRIAGE_ACCEPTED",
  "TRIAGE_DECLINED",
  "SLA_WARNING",
  "SLA_BREACHED",
  "TIMER_AUTO_STOPPED",
  "DUE_SOON",
  "OVERDUE",
] as const;
export const InboxItemKind = z.enum(INBOX_ITEM_KINDS);
export type InboxItemKind = z.infer<typeof InboxItemKind>;

export const INBOX_FILTERS = ["unread", "all"] as const;
export const InboxFilter = z.enum(INBOX_FILTERS);
export type InboxFilter = z.infer<typeof InboxFilter>;

// ── Powiadomienia e-mail i na telefon (K-14, ADR-0124) ──────────────────────

/**
 * Kategorie powiadomień KivoTasks w katalogu MonoriseCore (ADR-0048), w kolejności ekranu ustawień. Każdą osoba
 * wyłącza osobno, i to osobno dla e-maila i telefonu; domyślnie wszystko jest włączone. Te same ustawienia są
 * w Portalu.
 */
export const KIVOTASKS_NOTIFICATION_CATEGORIES = [
  "kivotasks.assignments",
  "kivotasks.mentions",
  "kivotasks.comments",
  "kivotasks.deadlines",
  "kivotasks.sla",
] as const;
export const NotificationCategory = z.enum(KIVOTASKS_NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof NotificationCategory>;

export const NotificationPreference = z.object({
  category: NotificationCategory,
  /** Nazwa kategorii z katalogu Core, np. „Wzmianki w KivoTasks”. */
  name: z.string(),
  description: z.string(),
  /** E-mail. */
  enabled: z.boolean(),
  /** Telefon; `null`, gdy kategoria nie ma powiadomień push. */
  pushEnabled: z.boolean().nullable(),
  /** `false` oznacza powiadomienie obowiązkowe, którego nie da się wyłączyć. */
  optional: z.boolean(),
});
export type NotificationPreference = z.infer<typeof NotificationPreference>;

export const NotificationPreferenceList = z.object({
  preferences: z.array(NotificationPreference),
});
export type NotificationPreferenceList = z.infer<typeof NotificationPreferenceList>;

export const UpdateNotificationPreferenceInput = z
  .object({
    enabled: z.boolean().optional(),
    pushEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(({ enabled, pushEnabled }) => enabled !== undefined || pushEnabled !== undefined, {
    message: "Podaj ustawienie e-maila albo telefonu",
  });
export type UpdateNotificationPreferenceInput = z.input<typeof UpdateNotificationPreferenceInput>;

export const CommentReactionSummary = z.object({
  emoji: CommentReactionEmoji,
  count: z.number().int().min(1),
  reactedByMe: z.boolean(),
});
export type CommentReactionSummary = z.infer<typeof CommentReactionSummary>;

export const IssueComment = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  issueId: z.string(),
  authorAccountId: z.string(),
  authorName: z.string().nullable(),
  body: z.string().nullable(),
  deleted: z.boolean(),
  mentionedAccountIds: z.array(z.string()),
  reactions: z.array(CommentReactionSummary),
  createdAt: z.string(),
  updatedAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
});
export type IssueComment = z.infer<typeof IssueComment>;

export const IssueCommentList = z.array(IssueComment);
export type IssueCommentList = z.infer<typeof IssueCommentList>;

export const CreateIssueCommentInput = z.object({
  body: z
    .string()
    .min(1, "Treść komentarza jest wymagana")
    .max(10_000, "Komentarz może mieć najwyżej 10 000 znaków")
    .refine((value) => !value.includes("\u0000"), "Treść komentarza nie może zawierać znaku NUL")
    .refine((value) => value.trim().length > 0, "Treść komentarza jest wymagana"),
});
export type CreateIssueCommentInput = z.input<typeof CreateIssueCommentInput>;

export const UpdateIssueCommentInput = z.object({
  body: z
    .string()
    .min(1, "Treść komentarza nie może być pusta")
    .max(10_000, "Komentarz może mieć najwyżej 10 000 znaków")
    .refine((value) => !value.includes("\u0000"), "Treść komentarza nie może zawierać znaku NUL")
    .refine((value) => value.trim().length > 0, "Treść komentarza nie może być pusta"),
});
export type UpdateIssueCommentInput = z.input<typeof UpdateIssueCommentInput>;

export const CommentReactionsResult = z.object({
  commentId: z.string(),
  reactions: z.array(CommentReactionSummary),
});
export type CommentReactionsResult = z.infer<typeof CommentReactionsResult>;

export const IssueCommentsQuery = z.object({
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type IssueCommentsQuery = z.input<typeof IssueCommentsQuery>;
export type ParsedIssueCommentsQuery = z.infer<typeof IssueCommentsQuery>;

export const IssueEventPayload = z.record(z.string(), z.unknown()).nullable();
export type IssueEventPayload = z.infer<typeof IssueEventPayload>;

export const IssueEvent = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  issueId: z.string(),
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  type: IssueEventType,
  before: IssueEventPayload,
  after: IssueEventPayload,
  createdAt: z.string(),
});
export type IssueEvent = z.infer<typeof IssueEvent>;

export const IssueActivityCommentItem = z.object({
  kind: z.literal("comment"),
  id: z.string(),
  createdAt: z.string(),
  comment: IssueComment,
});
export type IssueActivityCommentItem = z.infer<typeof IssueActivityCommentItem>;

export const IssueActivityEventItem = z.object({
  kind: z.literal("event"),
  id: z.string(),
  createdAt: z.string(),
  event: IssueEvent,
});
export type IssueActivityEventItem = z.infer<typeof IssueActivityEventItem>;

export const IssueActivityItem = z.discriminatedUnion("kind", [IssueActivityCommentItem, IssueActivityEventItem]);
export type IssueActivityItem = z.infer<typeof IssueActivityItem>;

export const IssueActivityList = z.array(IssueActivityItem);
export type IssueActivityList = z.infer<typeof IssueActivityList>;

export const IssueActivityQuery = z.object({
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type IssueActivityQuery = z.input<typeof IssueActivityQuery>;
export type ParsedIssueActivityQuery = z.infer<typeof IssueActivityQuery>;

export const IssueSubscription = z.object({
  issueId: z.string(),
  isSubscribed: z.boolean(),
});
export type IssueSubscription = z.infer<typeof IssueSubscription>;

export const InboxIssueSummary = z.object({
  id: z.string(),
  teamId: z.string(),
  identifier: z.string(),
  number: z.number().int(),
  title: z.string(),
  state: IssueStateSummary,
});
export type InboxIssueSummary = z.infer<typeof InboxIssueSummary>;

export const InboxItem = z.object({
  id: z.string(),
  organizationId: z.string(),
  recipientAccountId: z.string(),
  kind: InboxItemKind,
  issueId: z.string(),
  issue: InboxIssueSummary,
  /** Osoba wykonująca; `null` we wpisach systemowych (SLA). */
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  commentId: z.string().nullable(),
  commentExcerpt: z.string().nullable(),
  /** Termin zadania (`RRRR-MM-DD`), którego dotyczy przypomnienie `DUE_SOON` albo `OVERDUE` (K-14); inaczej `null`. */
  dueDate: z.string().nullable(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
});
export type InboxItem = z.infer<typeof InboxItem>;

export const InboxItemList = z.array(InboxItem);
export type InboxItemList = z.infer<typeof InboxItemList>;

export const InboxListQuery = z.object({
  filter: InboxFilter.default("all"),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type InboxListQuery = z.input<typeof InboxListQuery>;
export type ParsedInboxListQuery = z.infer<typeof InboxListQuery>;

export const InboxUnreadCount = z.object({
  unreadCount: z.number().int().min(0),
});
export type InboxUnreadCount = z.infer<typeof InboxUnreadCount>;

export const UpdateInboxItemInput = z
  .object({
    read: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((data) => data.read !== undefined || data.archived !== undefined, "Podaj co najmniej jedno pole do zmiany");
export type UpdateInboxItemInput = z.input<typeof UpdateInboxItemInput>;

export const InboxReadAllResult = z.object({
  updatedCount: z.number().int().min(0),
});
export type InboxReadAllResult = z.infer<typeof InboxReadAllResult>;

// ── Triage (etap 3c-3, ADR-0108) ────────────────────────────────────────────

/** Najwięcej zgłoszeń do triage innych zespołów na osobę w ciągu godziny (więcej daje `429`). */
export const TRIAGE_REQUESTS_PER_HOUR = 30;

/** Pola, które może podać zgłaszający spoza zespołu w `POST /issues`; pozostałe dają `422`. */
export const TRIAGE_REQUEST_FIELDS = ["teamId", "title", "description", "priority"] as const;

export const TeamTriageSettings = z.object({
  enabled: z.boolean(),
  /** Status kolejki triage zespołu (`null`, gdy triage nie był nigdy włączony albo jest wyłączony). */
  stateId: z.string().nullable(),
  /** Liczba zgłoszeń czekających w kolejce triage. */
  pendingCount: z.number().int().min(0),
});
export type TeamTriageSettings = z.infer<typeof TeamTriageSettings>;

export const UpdateTeamTriageSettingsInput = z.object({
  enabled: z.boolean(),
});
export type UpdateTeamTriageSettingsInput = z.input<typeof UpdateTeamTriageSettingsInput>;

// ── Archiwum zadań (etap 4b-1, ADR-0103) ─────────────────────────────────────

/** Dozwolone okresy samoczynnej archiwizacji i anulowania, w miesiącach. */
export const TEAM_ARCHIVE_MONTHS = [1, 3, 6, 9, 12] as const;
export const TeamArchiveMonths = z.literal(TEAM_ARCHIVE_MONTHS, { error: "Podaj 1, 3, 6, 9 albo 12 miesięcy" });
export type TeamArchiveMonths = z.infer<typeof TeamArchiveMonths>;

/**
 * Ustawienia archiwum zespołu. Zadanie w tle archiwizuje zadania zamknięte albo anulowane ponad `autoArchiveMonths`
 * miesięcy temu, a przy włączonym `autoCloseMonths` anuluje zadania z backlogu bez zmian przez tyle miesięcy
 * (wpis systemowy `STATE_CHANGED` z `after.reason = "AUTO_CLOSE"`).
 */
export const TeamArchiveSettings = z.object({
  autoArchiveMonths: TeamArchiveMonths,
  /** `null`: samoczynne anulowanie wyłączone. */
  autoCloseMonths: TeamArchiveMonths.nullable(),
  /** Liczba zadań zespołu w archiwum. */
  archivedCount: z.number().int().min(0),
});
export type TeamArchiveSettings = z.infer<typeof TeamArchiveSettings>;

export const UpdateTeamArchiveSettingsInput = z.object({
  autoArchiveMonths: TeamArchiveMonths,
  autoCloseMonths: TeamArchiveMonths.nullable(),
});
export type UpdateTeamArchiveSettingsInput = z.input<typeof UpdateTeamArchiveSettingsInput>;

/** Zespół, do którego można zgłosić sprawę spoza zespołu (tylko klucz i nazwa, ADR-0108). */
export const IntakeTeam = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});
export type IntakeTeam = z.infer<typeof IntakeTeam>;

export const IntakeTeamsList = z.object({
  teams: z.array(IntakeTeam),
});
export type IntakeTeamsList = z.infer<typeof IntakeTeamsList>;

export const AcceptTriageInput = z
  .object({
    /** Status docelowy w zespole zgłoszenia (nie kategorii `TRIAGE`). */
    stateId: z.uuid("Podaj poprawny identyfikator statusu"),
    assigneeAccountId: z.uuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
    priority: IssuePriority.optional(),
    labelIds: z.array(z.uuid("Podaj poprawny identyfikator etykiety")).max(50).optional(),
    cycleId: z.uuid("Podaj poprawny identyfikator cyklu").nullable().optional(),
    projectId: z.uuid("Podaj poprawny identyfikator projektu").nullable().optional(),
  })
  .strict();
export type AcceptTriageInput = z.input<typeof AcceptTriageInput>;

export const TRIAGE_DECLINE_REASONS = ["DECLINED", "DUPLICATE"] as const;
export const TriageDeclineReason = z.enum(TRIAGE_DECLINE_REASONS);
export type TriageDeclineReason = z.infer<typeof TriageDeclineReason>;

export const DeclineTriageInput = z
  .object({
    /** Wyjaśnienie dla zgłaszającego, zapisane jako zwykły komentarz w zadaniu. */
    comment: z
      .string()
      .trim()
      .min(1, "Komentarz nie może być pusty")
      .max(10_000, "Komentarz może mieć najwyżej 10 000 znaków")
      .optional(),
    /** Zadanie, którego to zgłoszenie jest duplikatem (powód `DUPLICATE` i relacja `DUPLICATE`). */
    duplicateOfId: z.uuid("Podaj poprawny identyfikator zadania").optional(),
  })
  .strict();
export type DeclineTriageInput = z.input<typeof DeclineTriageInput>;

// ── Załączniki i limit miejsca (etap 2b) ────────────────────────────────────

export const ATTACHMENT_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/octet-stream",
] as const;
export const AttachmentContentType = z.enum(ATTACHMENT_CONTENT_TYPES);
export type AttachmentContentType = z.infer<typeof AttachmentContentType>;

export const IssueAttachmentUploader = z.object({
  accountId: z.string(),
  name: z.string(),
});
export type IssueAttachmentUploader = z.infer<typeof IssueAttachmentUploader>;

export const IssueAttachment = z.object({
  id: z.string(),
  issueId: z.string(),
  fileName: z.string(),
  contentType: AttachmentContentType,
  sizeBytes: z.number().int().min(1),
  uploader: IssueAttachmentUploader,
  createdAt: z.string(),
  contentUrl: z.string(),
  inline: z.boolean(),
  canDelete: z.boolean(),
});
export type IssueAttachment = z.infer<typeof IssueAttachment>;

export const IssueAttachmentList = z.array(IssueAttachment);
export type IssueAttachmentList = z.infer<typeof IssueAttachmentList>;

export const IssueAttachmentsQuery = z.object({
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type IssueAttachmentsQuery = z.input<typeof IssueAttachmentsQuery>;
export type ParsedIssueAttachmentsQuery = z.infer<typeof IssueAttachmentsQuery>;

export const IssueAttachmentEventPayload = z.object({
  attachmentId: z.string(),
  fileName: z.string(),
  sizeBytes: z.number().int().min(1),
  contentType: AttachmentContentType,
});
export type IssueAttachmentEventPayload = z.infer<typeof IssueAttachmentEventPayload>;

export const STORAGE_USAGE_STATES = ["OK", "WARNING", "FULL"] as const;
export const StorageUsageState = z.enum(STORAGE_USAGE_STATES);
export type StorageUsageState = z.infer<typeof StorageUsageState>;

/** Miejsce na pliki firmy, wspólne dla wszystkich aplikacji (ADR-0121). */
export const StorageUsage = z.object({
  /** Pliki firmy we wszystkich aplikacjach; gdy `quotaBytes` jest puste, tylko pliki KivoTasks. */
  usedBytes: z.number().int().min(0),
  /** Limit firmy z Core; `null`, gdy Core nie odpowiada. Pliki są wtedy przyjmowane. */
  quotaBytes: z.number().int().min(0).nullable(),
  maxFileBytes: z.number().int().min(1),
  usedRatio: z.number().min(0),
  state: StorageUsageState,
});
export type StorageUsage = z.infer<typeof StorageUsage>;

// ── Kalendarz dni wolnych firmy (K-05, ADR-0107) ────────────────────────────

export const COMPANY_DAY_OFF_KINDS = ["STATUTORY", "COMPANY_DAY_OFF"] as const;
export const CompanyDayOffKind = z.enum(COMPANY_DAY_OFF_KINDS);
export type CompanyDayOffKind = z.infer<typeof CompanyDayOffKind>;

export const CompanyDayOff = z.object({
  date: DateOnlyString,
  kind: CompanyDayOffKind,
  name: z.string(),
});
export type CompanyDayOff = z.infer<typeof CompanyDayOff>;

export const CompanyDaysOff = z.object({
  year: z.number().int().min(2000).max(2100),
  days: z.array(CompanyDayOff),
});
export type CompanyDaysOff = z.infer<typeof CompanyDaysOff>;

export const CompanyDaysOffQuery = z.object({
  year: z.union([
    z.number().int().min(2000).max(2100),
    z
      .string()
      .regex(/^\d{4}$/, "Podaj czterocyfrowy rok (2000-2100)")
      .transform((value) => Number(value))
      .pipe(z.number().int().min(2000).max(2100)),
  ]),
});
export type CompanyDaysOffQuery = z.input<typeof CompanyDaysOffQuery>;

// ── Projekty, kamienie milowe i aktualizacje (etap 3a, ADR-0103) ────────────

export const PROJECT_STATUSES = ["BACKLOG", "PLANNED", "STARTED", "PAUSED", "COMPLETED", "CANCELED"] as const;
export const ProjectStatus = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const PROJECT_HEALTHS = ["ON_TRACK", "AT_RISK", "OFF_TRACK"] as const;
export const ProjectHealth = z.enum(PROJECT_HEALTHS);
export type ProjectHealth = z.infer<typeof ProjectHealth>;

export const ProjectProgress = z.object({
  total: z.number().int().min(0),
  completed: z.number().int().min(0),
  canceled: z.number().int().min(0),
  percent: z.number().int().min(0).max(100),
});
export type ProjectProgress = z.infer<typeof ProjectProgress>;

export const ProjectPerson = z.object({
  accountId: z.string(),
  name: z.string(),
});
export type ProjectPerson = z.infer<typeof ProjectPerson>;

export const ProjectTeamSummary = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});
export type ProjectTeamSummary = z.infer<typeof ProjectTeamSummary>;

export const ProjectMilestone = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  targetDate: DateOnlyString.nullable(),
  sortOrder: z.number(),
  progress: ProjectProgress,
});
export type ProjectMilestone = z.infer<typeof ProjectMilestone>;

export const ProjectTimelineMilestone = z.object({
  id: z.string(),
  name: z.string(),
  targetDate: DateOnlyString.nullable(),
});
export type ProjectTimelineMilestone = z.infer<typeof ProjectTimelineMilestone>;

export const ProjectUpdate = z.object({
  id: z.string(),
  projectId: z.string(),
  author: ProjectPerson,
  health: ProjectHealth,
  body: z.string(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
});
export type ProjectUpdate = z.infer<typeof ProjectUpdate>;

export const ProjectUpdateList = z.array(ProjectUpdate);
export type ProjectUpdateList = z.infer<typeof ProjectUpdateList>;

export const PROJECT_VIEWER_ACCESS = ["TEAM", "GUEST"] as const;
export const ProjectViewerAccess = z.enum(PROJECT_VIEWER_ACCESS);
export type ProjectViewerAccess = z.infer<typeof ProjectViewerAccess>;

export const ProjectSummary = z.object({
  id: z.string(),
  name: z.string(),
  color: ColorToken,
  status: ProjectStatus,
  lead: ProjectPerson.nullable(),
  teams: z.array(ProjectTeamSummary),
  startDate: DateOnlyString.nullable(),
  targetDate: DateOnlyString.nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  canceledAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  sortOrder: z.number(),
  progress: ProjectProgress,
  milestones: z.array(ProjectTimelineMilestone).optional(),
  viewerAccess: ProjectViewerAccess,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const ProjectsList = z.object({
  projects: z.array(ProjectSummary),
});
export type ProjectsList = z.infer<typeof ProjectsList>;

export const ProjectDetail = ProjectSummary.extend({
  description: z.string().nullable(),
  members: z.array(ProjectPerson),
  milestones: z.array(ProjectMilestone),
  latestUpdate: ProjectUpdate.nullable(),
  creatorAccountId: z.string(),
  canManageGuests: z.boolean(),
});
export type ProjectDetail = z.infer<typeof ProjectDetail>;

export const ProjectMembersList = z.object({
  members: z.array(ProjectPerson),
});
export type ProjectMembersList = z.infer<typeof ProjectMembersList>;

export const ProjectGuest = z.object({
  assignmentId: z.string(),
  accountId: z.string(),
  name: z.string(),
  validUntil: z.string().nullable(),
  grantedByAccountId: z.string(),
  grantedByName: z.string(),
  createdAt: z.string(),
});
export type ProjectGuest = z.infer<typeof ProjectGuest>;

export const ProjectGuestsList = z.object({
  guests: z.array(ProjectGuest),
});
export type ProjectGuestsList = z.infer<typeof ProjectGuestsList>;

export const DEFAULT_PEOPLE_SEARCH_LIMIT = 20;
export const MAX_PEOPLE_SEARCH_LIMIT = 50;

export const PeopleSearchLimit = z.coerce
  .number()
  .int()
  .min(1, "Limit musi wynosić co najmniej 1")
  .max(MAX_PEOPLE_SEARCH_LIMIT, `Limit może wynosić najwyżej ${MAX_PEOPLE_SEARCH_LIMIT}`)
  .default(DEFAULT_PEOPLE_SEARCH_LIMIT);

export const OrganizationPerson = ProjectPerson;
export type OrganizationPerson = ProjectPerson;

export const PeopleSearchQuery = z.object({
  q: z.string().trim().max(200).default(""),
  limit: PeopleSearchLimit,
});
export type PeopleSearchQuery = z.input<typeof PeopleSearchQuery>;
export type ParsedPeopleSearchQuery = z.infer<typeof PeopleSearchQuery>;

export const PeopleSearchResult = z.object({
  people: z.array(OrganizationPerson),
});
export type PeopleSearchResult = z.infer<typeof PeopleSearchResult>;

const NormalizedUuid = (message: string) => z.uuid(message).transform((value) => value.toLowerCase());

const ProjectTeamIds = z
  .array(NormalizedUuid("Podaj poprawny identyfikator zespołu"))
  .min(1, "Projekt musi mieć co najmniej jeden zespół")
  .max(100, "Projekt może mieć najwyżej 100 zespołów")
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    "Lista zespołów nie może zawierać duplikatów",
  );

const ProjectMemberAccountIds = z
  .array(NormalizedUuid("Podaj poprawny identyfikator członka projektu"))
  .max(200, "Projekt może mieć najwyżej 200 członków")
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    "Lista członków nie może zawierać duplikatów",
  );

export const CreateProjectInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Nazwa projektu jest wymagana")
      .max(80, "Nazwa projektu może mieć najwyżej 80 znaków")
      .refine((value) => !value.includes("\u0000"), "Nazwa projektu nie może zawierać znaku NUL"),
    description: z
      .string()
      .max(10_000, "Opis projektu może mieć najwyżej 10 000 znaków")
      .refine((value) => !value.includes("\u0000"), "Opis projektu nie może zawierać znaku NUL")
      .nullable()
      .optional(),
    color: ColorToken.default("blue"),
    status: ProjectStatus.default("PLANNED"),
    leadAccountId: NormalizedUuid("Podaj poprawny identyfikator osoby prowadzącej").nullable().optional(),
    startDate: DateOnlyString.nullable().optional(),
    targetDate: DateOnlyString.nullable().optional(),
    teamIds: ProjectTeamIds,
    memberAccountIds: ProjectMemberAccountIds.optional(),
  })
  .refine((data) => !data.startDate || !data.targetDate || data.targetDate >= data.startDate, {
    path: ["targetDate"],
    message: "Data docelowa nie może być wcześniejsza niż data rozpoczęcia",
  });
export type CreateProjectInput = z.input<typeof CreateProjectInput>;

export const UpdateProjectInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Nazwa projektu nie może być pusta")
      .max(80, "Nazwa projektu może mieć najwyżej 80 znaków")
      .refine((value) => !value.includes("\u0000"), "Nazwa projektu nie może zawierać znaku NUL")
      .optional(),
    description: z
      .string()
      .max(10_000, "Opis projektu może mieć najwyżej 10 000 znaków")
      .refine((value) => !value.includes("\u0000"), "Opis projektu nie może zawierać znaku NUL")
      .nullable()
      .optional(),
    color: ColorToken.optional(),
    status: ProjectStatus.optional(),
    leadAccountId: NormalizedUuid("Podaj poprawny identyfikator osoby prowadzącej").nullable().optional(),
    startDate: DateOnlyString.nullable().optional(),
    targetDate: DateOnlyString.nullable().optional(),
    sortOrder: z.number().finite().optional(),
    teamIds: ProjectTeamIds.optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.color !== undefined ||
      data.status !== undefined ||
      data.leadAccountId !== undefined ||
      data.startDate !== undefined ||
      data.targetDate !== undefined ||
      data.sortOrder !== undefined ||
      data.teamIds !== undefined ||
      data.archived !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  )
  .refine((data) => !data.startDate || !data.targetDate || data.targetDate >= data.startDate, {
    path: ["targetDate"],
    message: "Data docelowa nie może być wcześniejsza niż data rozpoczęcia",
  });
export type UpdateProjectInput = z.input<typeof UpdateProjectInput>;

export const AddProjectMemberInput = z.object({
  accountId: NormalizedUuid("Podaj poprawny identyfikator konta"),
});
export type AddProjectMemberInput = z.input<typeof AddProjectMemberInput>;

export const AddProjectGuestInput = z.object({
  accountId: NormalizedUuid("Podaj poprawny identyfikator konta"),
  validUntil: z.iso
    .datetime({ offset: true, message: "Podaj poprawną datę wygaśnięcia w formacie ISO 8601" })
    .nullable()
    .optional(),
});
export type AddProjectGuestInput = z.input<typeof AddProjectGuestInput>;

export const CreateProjectMilestoneInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nazwa kamienia milowego jest wymagana")
    .max(80, "Nazwa kamienia milowego może mieć najwyżej 80 znaków")
    .refine((value) => !value.includes("\u0000"), "Nazwa kamienia milowego nie może zawierać znaku NUL"),
  description: z
    .string()
    .max(2_000, "Opis kamienia milowego może mieć najwyżej 2 000 znaków")
    .refine((value) => !value.includes("\u0000"), "Opis kamienia milowego nie może zawierać znaku NUL")
    .nullable()
    .optional(),
  targetDate: DateOnlyString.nullable().optional(),
  sortOrder: z.number().finite().optional(),
});
export type CreateProjectMilestoneInput = z.input<typeof CreateProjectMilestoneInput>;

export const UpdateProjectMilestoneInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Nazwa kamienia milowego nie może być pusta")
      .max(80, "Nazwa kamienia milowego może mieć najwyżej 80 znaków")
      .refine((value) => !value.includes("\u0000"), "Nazwa kamienia milowego nie może zawierać znaku NUL")
      .optional(),
    description: z
      .string()
      .max(2_000, "Opis kamienia milowego może mieć najwyżej 2 000 znaków")
      .refine((value) => !value.includes("\u0000"), "Opis kamienia milowego nie może zawierać znaku NUL")
      .nullable()
      .optional(),
    targetDate: DateOnlyString.nullable().optional(),
    sortOrder: z.number().finite().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.targetDate !== undefined ||
      data.sortOrder !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateProjectMilestoneInput = z.input<typeof UpdateProjectMilestoneInput>;

export const CreateProjectUpdateInput = z.object({
  health: ProjectHealth,
  body: z
    .string()
    .min(1, "Treść aktualizacji jest wymagana")
    .max(10_000, "Aktualizacja może mieć najwyżej 10 000 znaków")
    .refine((value) => !value.includes("\u0000"), "Treść aktualizacji nie może zawierać znaku NUL")
    .refine((value) => value.trim().length > 0, "Treść aktualizacji jest wymagana"),
});
export type CreateProjectUpdateInput = z.input<typeof CreateProjectUpdateInput>;

export const UpdateProjectUpdateInput = z
  .object({
    health: ProjectHealth.optional(),
    body: z
      .string()
      .min(1, "Treść aktualizacji nie może być pusta")
      .max(10_000, "Aktualizacja może mieć najwyżej 10 000 znaków")
      .refine((value) => !value.includes("\u0000"), "Treść aktualizacji nie może zawierać znaku NUL")
      .refine((value) => value.trim().length > 0, "Treść aktualizacji nie może być pusta")
      .optional(),
  })
  .refine((data) => data.health !== undefined || data.body !== undefined, "Podaj co najmniej jedno pole do zmiany");
export type UpdateProjectUpdateInput = z.input<typeof UpdateProjectUpdateInput>;

export const ProjectListQuery = z.object({
  status: ProjectStatus.optional(),
  teamId: NormalizedUuid("Podaj poprawny identyfikator zespołu").optional(),
  includeArchived: BooleanQueryParam.default(false),
  includeMilestones: BooleanQueryParam.default(false),
  sharedWithMe: BooleanQueryParam.default(false),
});
export type ProjectListQuery = z.input<typeof ProjectListQuery>;
export type ParsedProjectListQuery = z.infer<typeof ProjectListQuery>;

export const ProjectUpdatesQuery = z.object({
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type ProjectUpdatesQuery = z.input<typeof ProjectUpdatesQuery>;
export type ParsedProjectUpdatesQuery = z.infer<typeof ProjectUpdatesQuery>;

// ── Inicjatywy (etap 4c-1, ADR-0103) ────────────────────────────────────────
//
// Inicjatywa łączy projekty firmy wokół jednego celu, np. „Otwarcie oddziału w Gdańsku” (właściciel Anna, termin
// 31 marca) z projektami „Nowy magazyn w Gdańsku” i „Rekrutacja zespołu”. Zakłada i zmienia ją `projects.manage`
// w całej firmie. Listę widzi każdy z dostępem do zespołów KivoTasks, a gość (ADR-0109) tylko inicjatywy
// z udostępnionym mu projektem. W inicjatywie, jej liczbach i postępie są tylko projekty, które osoba może czytać.

export const INITIATIVE_STATUSES = ["PLANNED", "ACTIVE", "COMPLETED"] as const;
export const InitiativeStatus = z.enum(INITIATIVE_STATUSES);
export type InitiativeStatus = z.infer<typeof InitiativeStatus>;

/** Najwięcej projektów w jednej inicjatywie. */
export const MAX_INITIATIVE_PROJECTS = 100;

const InitiativeName = (requiredMessage: string) =>
  z
    .string()
    .trim()
    .min(1, requiredMessage)
    .max(80, "Nazwa inicjatywy może mieć najwyżej 80 znaków")
    .refine((value) => !value.includes("\u0000"), "Nazwa inicjatywy nie może zawierać znaku NUL");

const InitiativeDescription = z
  .string()
  .max(10_000, "Opis inicjatywy może mieć najwyżej 10 000 znaków")
  .refine((value) => !value.includes("\u0000"), "Opis inicjatywy nie może zawierać znaku NUL");

export const InitiativeSummary = z.object({
  id: z.string(),
  name: z.string(),
  status: InitiativeStatus,
  owner: ProjectPerson.nullable(),
  targetDate: DateOnlyString.nullable(),
  sortOrder: z.number(),
  archivedAt: z.string().nullable(),
  /** Widoczne dla osoby projekty spoza archiwum, w kolejności w inicjatywie (do mapy drogowej). */
  projectIds: z.array(z.string()),
  /** Suma postępu widocznych projektów spoza archiwum. */
  progress: ProjectProgress,
  /** Najgorszy stan z ostatnich aktualizacji widocznych projektów; `null`, gdy żaden nie ma aktualizacji. */
  health: ProjectHealth.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InitiativeSummary = z.infer<typeof InitiativeSummary>;

export const InitiativesList = z.object({
  initiatives: z.array(InitiativeSummary),
});
export type InitiativesList = z.infer<typeof InitiativesList>;

/** Projekt na stronie inicjatywy: podsumowanie projektu i stan z jego ostatniej aktualizacji. */
export const InitiativeProject = ProjectSummary.extend({
  health: ProjectHealth.nullable(),
});
export type InitiativeProject = z.infer<typeof InitiativeProject>;

export const InitiativeDetail = InitiativeSummary.extend({
  description: z.string().nullable(),
  creatorAccountId: z.string(),
  /** Widoczne dla osoby projekty spoza archiwum, w kolejności w inicjatywie. */
  projects: z.array(InitiativeProject),
  /** Czy osoba może zmieniać inicjatywę i jej projekty (`projects.manage` w całej firmie). */
  canManage: z.boolean(),
});
export type InitiativeDetail = z.infer<typeof InitiativeDetail>;

export const InitiativeListQuery = z.object({
  status: InitiativeStatus.optional(),
  includeArchived: BooleanQueryParam.default(false),
});
export type InitiativeListQuery = z.input<typeof InitiativeListQuery>;
export type ParsedInitiativeListQuery = z.infer<typeof InitiativeListQuery>;

export const CreateInitiativeInput = z.object({
  name: InitiativeName("Nazwa inicjatywy jest wymagana"),
  description: InitiativeDescription.nullable().optional(),
  status: InitiativeStatus.default("PLANNED"),
  ownerAccountId: NormalizedUuid("Podaj poprawny identyfikator właściciela").nullable().optional(),
  targetDate: DateOnlyString.nullable().optional(),
  projectIds: z
    .array(NormalizedUuid("Podaj poprawny identyfikator projektu"))
    .max(MAX_INITIATIVE_PROJECTS, `Inicjatywa może mieć najwyżej ${MAX_INITIATIVE_PROJECTS} projektów`)
    .optional(),
});
export type CreateInitiativeInput = z.input<typeof CreateInitiativeInput>;

export const UpdateInitiativeInput = z
  .object({
    name: InitiativeName("Nazwa inicjatywy nie może być pusta").optional(),
    description: InitiativeDescription.nullable().optional(),
    status: InitiativeStatus.optional(),
    ownerAccountId: NormalizedUuid("Podaj poprawny identyfikator właściciela").nullable().optional(),
    targetDate: DateOnlyString.nullable().optional(),
    sortOrder: z.number().finite().optional(),
    archived: z.boolean().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), "Podaj co najmniej jedno pole do zmiany");
export type UpdateInitiativeInput = z.input<typeof UpdateInitiativeInput>;

/** Dodanie projektu do inicjatywy; bez `sortOrder` projekt trafia na koniec. */
export const AddInitiativeProjectInput = z.object({
  projectId: NormalizedUuid("Podaj poprawny identyfikator projektu"),
  sortOrder: z.number().finite().optional(),
});
export type AddInitiativeProjectInput = z.input<typeof AddInitiativeProjectInput>;

// ── Cykle zespołów (etap 3c-1, ADR-0103) ────────────────────────────────────

export const CYCLE_STATUSES = ["CURRENT", "UPCOMING", "COMPLETED"] as const;
export const CycleStatus = z.enum(CYCLE_STATUSES);
export type CycleStatus = z.infer<typeof CycleStatus>;

export const CYCLE_LIST_STATUSES = ["active", "completed"] as const;
export const CycleListStatus = z.enum(CYCLE_LIST_STATUSES);
export type CycleListStatus = z.infer<typeof CycleListStatus>;

export const TeamCycleSettings = z.object({
  enabled: z.boolean(),
  durationWeeks: z
    .number()
    .int()
    .min(1, "Długość cyklu to co najmniej 1 tydzień")
    .max(8, "Długość cyklu to najwyżej 8 tygodni"),
  startWeekday: z
    .number()
    .int()
    .min(1, "Dzień startu musi być w zakresie 1–7")
    .max(7, "Dzień startu musi być w zakresie 1–7"),
  upcomingCount: z
    .number()
    .int()
    .min(1, "Liczba przyszłych cykli to co najmniej 1")
    .max(6, "Liczba przyszłych cykli to najwyżej 6"),
});
export type TeamCycleSettings = z.infer<typeof TeamCycleSettings>;

export const UpdateTeamCycleSettingsInput = z.object({
  enabled: z.boolean(),
  durationWeeks: z
    .number()
    .int()
    .min(1, "Długość cyklu to co najmniej 1 tydzień")
    .max(8, "Długość cyklu to najwyżej 8 tygodni"),
  startWeekday: z
    .number()
    .int()
    .min(1, "Dzień startu musi być w zakresie 1–7")
    .max(7, "Dzień startu musi być w zakresie 1–7"),
  upcomingCount: z
    .number()
    .int()
    .min(1, "Liczba przyszłych cykli to co najmniej 1")
    .max(6, "Liczba przyszłych cykli to najwyżej 6"),
});
export type UpdateTeamCycleSettingsInput = z.input<typeof UpdateTeamCycleSettingsInput>;

export const Cycle = z.object({
  id: z.string(),
  teamId: z.string(),
  number: z.number().int().min(1),
  name: z.string().nullable(),
  startsOn: DateOnlyString,
  endsOn: DateOnlyString,
  status: CycleStatus,
  completedAt: z.string().nullable(),
  progress: ProjectProgress,
  rolledOverCount: z.number().int().min(0).nullable(),
});
export type Cycle = z.infer<typeof Cycle>;

export const CycleList = z.array(Cycle);
export type CycleList = z.infer<typeof CycleList>;

export const CycleListQuery = z.object({
  status: CycleListStatus.default("active"),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type CycleListQuery = z.input<typeof CycleListQuery>;
export type ParsedCycleListQuery = z.infer<typeof CycleListQuery>;

export const UpdateCycleInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nazwa cyklu nie może być pusta")
    .max(80, "Nazwa cyklu może mieć najwyżej 80 znaków")
    .refine((value) => !value.includes("\u0000"), "Nazwa cyklu nie może zawierać znaku NUL")
    .nullable(),
});
export type UpdateCycleInput = z.input<typeof UpdateCycleInput>;

// ── Zapisane widoki (etap 3d-1, ADR-0103, plan `Plans/kivotasks-stage-3/plan.md`) ─────────────────

export const SAVED_VIEW_LAYOUTS = ["LIST", "BOARD"] as const;
export const SavedViewLayout = z.enum(SAVED_VIEW_LAYOUTS);
export type SavedViewLayout = z.infer<typeof SavedViewLayout>;

/** `PERSONAL`: widok widzi tylko autor. `TEAM`: widok udostępniony osobom z `issues.read` w zespole. */
export const SAVED_VIEW_SCOPES = ["PERSONAL", "TEAM"] as const;
export const SavedViewScope = z.enum(SAVED_VIEW_SCOPES);
export type SavedViewScope = z.infer<typeof SavedViewScope>;

export const MAX_SAVED_VIEWS_PER_OWNER = 50;
export const MAX_SAVED_VIEWS_PER_TEAM = 50;

const SavedViewName = z
  .string()
  .trim()
  .min(1, "Nazwa widoku jest wymagana")
  .max(80, "Nazwa widoku może mieć najwyżej 80 znaków")
  .refine((value) => !value.includes("\u0000"), "Nazwa widoku nie może zawierać znaku NUL");

const SavedViewDescription = z
  .string()
  .max(500, "Opis widoku może mieć najwyżej 500 znaków")
  .refine((value) => !value.includes("\u0000"), "Opis widoku nie może zawierać znaku NUL")
  .nullable();

/**
 * Filtry zapisanego widoku: te same pola co filtry listy zadań (`IssueListQuery`), bez stronicowania i sortowania.
 * `assignee: "me"` oznacza osobę, która otwiera widok. W widoku zespołu `teamId` jest zawsze zespołem widoku.
 */
export const SavedViewFilters = z
  .object({
    teamId: NormalizedUuid("Podaj poprawny identyfikator zespołu").optional(),
    stateId: NormalizedUuid("Podaj poprawny identyfikator statusu").optional(),
    stateCategory: WorkflowStateCategory.optional(),
    assignee: AssigneeFilter.transform((value) => value.toLowerCase()).optional(),
    labelId: NormalizedUuid("Podaj poprawny identyfikator etykiety").optional(),
    priority: z.number().int().min(0).max(4).optional(),
    projectId: ProjectFilter.transform((value) => value.toLowerCase()).optional(),
    cycleId: CycleFilter.transform((value) => value.toLowerCase()).optional(),
    q: z.string().trim().max(200, "Wyszukiwana fraza może mieć najwyżej 200 znaków").optional(),
    includeCompleted: z.boolean().optional(),
    sla: IssueSlaFilter.optional(),
    groupBy: IssueGroupBy.optional(),
  })
  .strict();
export type SavedViewFilters = z.infer<typeof SavedViewFilters>;
export type SavedViewFiltersInput = z.input<typeof SavedViewFilters>;

export const SavedView = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  scope: SavedViewScope,
  /** Zespół widoku udostępnionego; `null` dla widoku osobistego. */
  team: ProjectTeamSummary.nullable(),
  owner: ProjectPerson,
  filters: SavedViewFilters,
  layout: SavedViewLayout,
  sort: IssueSort,
  sortOrder: z.number(),
  /** Czy osoba pytająca może zmienić i usunąć widok. */
  viewerCanEdit: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SavedView = z.infer<typeof SavedView>;

export const SavedViewsList = z.object({
  views: z.array(SavedView),
});
export type SavedViewsList = z.infer<typeof SavedViewsList>;

export const SavedViewListQuery = z.object({
  /** Tylko widoki udostępnione temu zespołowi. Bez parametru: moje widoki osobiste i widoki zespołów, które widzę. */
  teamId: NormalizedUuid("Podaj poprawny identyfikator zespołu").optional(),
});
export type SavedViewListQuery = z.input<typeof SavedViewListQuery>;
export type ParsedSavedViewListQuery = z.infer<typeof SavedViewListQuery>;

const BOARD_REQUIRES_TEAM_MESSAGE = "Układ tablicy wymaga zespołu w filtrach albo widoku zespołu";

export const CreateSavedViewInput = z
  .object({
    name: SavedViewName,
    description: SavedViewDescription.optional(),
    /** Zespół, któremu udostępniamy widok; bez niego (albo `null`) powstaje widok osobisty. */
    teamId: NormalizedUuid("Podaj poprawny identyfikator zespołu").nullable().optional(),
    filters: SavedViewFilters.default({}),
    layout: SavedViewLayout.default("LIST"),
    sort: IssueSort.default("updated"),
    sortOrder: z.number().finite().optional(),
  })
  .refine((data) => data.layout !== "BOARD" || Boolean(data.teamId) || Boolean(data.filters.teamId), {
    path: ["layout"],
    message: BOARD_REQUIRES_TEAM_MESSAGE,
  });
export type CreateSavedViewInput = z.input<typeof CreateSavedViewInput>;

/**
 * Zmiana widoku. `teamId`: identyfikator zespołu udostępnia widok osobisty zespołowi, `null` cofa udostępnienie
 * (tylko autor). Serwis sprawdza wymóg zespołu dla tablicy na stanie po zmianie.
 */
export const UpdateSavedViewInput = z
  .object({
    name: SavedViewName.optional(),
    description: SavedViewDescription.optional(),
    teamId: NormalizedUuid("Podaj poprawny identyfikator zespołu").nullable().optional(),
    filters: SavedViewFilters.optional(),
    layout: SavedViewLayout.optional(),
    sort: IssueSort.optional(),
    sortOrder: z.number().finite().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.teamId !== undefined ||
      data.filters !== undefined ||
      data.layout !== undefined ||
      data.sort !== undefined ||
      data.sortOrder !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateSavedViewInput = z.input<typeof UpdateSavedViewInput>;

// ── Szablony zadań (etap 4a-1, ADR-0103) ─────────────────────────────────────

/** Najwięcej szablonów w jednym zespole. */
export const ISSUE_TEMPLATES_PER_TEAM_LIMIT = 50;

/** Najwięcej podzadań w jednym szablonie zadania. */
export const ISSUE_TEMPLATE_SUBTASKS_LIMIT = 50;

/** Maksymalne bezwzględne przesunięcie terminu podzadania szablonu w dniach roboczych (-60..60). */
export const TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT = 60;

/**
 * Kto dostaje podzadanie utworzone z szablonu (etap 4a, ADR-0123, K-07).
 * `PERSON` to osoba, której dotyczy lista (nowy albo odchodzący pracownik); `PERSON_MANAGER` to kierownik działu,
 * do którego trafia osoba. Przy ręcznym użyciu szablonu obie wartości oznaczają brak przypisania.
 */
export const TEMPLATE_SUBTASK_ASSIGNEE_KINDS = ["NONE", "ACCOUNT", "PERSON", "PERSON_MANAGER"] as const;
export const TemplateSubtaskAssigneeKind = z.enum(TEMPLATE_SUBTASK_ASSIGNEE_KINDS);
export type TemplateSubtaskAssigneeKind = z.infer<typeof TemplateSubtaskAssigneeKind>;

export const IssueTemplateSubtask = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  assigneeKind: TemplateSubtaskAssigneeKind,
  assigneeAccountId: z.string().nullable(),
  /** Przesunięcie terminu w dniach roboczych firmy względem daty odniesienia (`0` = ta data, `null` = bez terminu). */
  dueOffsetDays: z.number().int().nullable(),
});
export type IssueTemplateSubtask = z.infer<typeof IssueTemplateSubtask>;

const IssueTemplateSubtaskTitle = z
  .string()
  .trim()
  .min(1, "Tytuł podzadania jest wymagany")
  .max(255, "Tytuł podzadania może mieć najwyżej 255 znaków")
  .refine((value) => !value.includes("\u0000"), "Tytuł podzadania nie może zawierać znaku NUL");

const IssueTemplateSubtaskDescription = z
  .string()
  .max(10_000, "Opis podzadania może mieć najwyżej 10 000 znaków")
  .refine((value) => !value.includes("\u0000"), "Opis podzadania nie może zawierać znaku NUL")
  .nullable();

const IssueTemplateSubtaskDueOffset = z
  .number()
  .int("Przesunięcie terminu musi być liczbą całkowitą dni roboczych")
  .min(
    -TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT,
    `Przesunięcie terminu nie może być mniejsze niż -${TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT} dni roboczych`,
  )
  .max(
    TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT,
    `Przesunięcie terminu nie może być większe niż ${TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT} dni roboczych`,
  )
  .nullable();

export const IssueTemplateSubtaskInput = z
  .object({
    title: IssueTemplateSubtaskTitle,
    description: IssueTemplateSubtaskDescription.optional(),
    assigneeKind: TemplateSubtaskAssigneeKind.default("NONE"),
    assigneeAccountId: NormalizedUuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
    dueOffsetDays: IssueTemplateSubtaskDueOffset.optional(),
  })
  .refine(
    (data) =>
      data.assigneeKind !== "ACCOUNT" || (data.assigneeAccountId !== null && data.assigneeAccountId !== undefined),
    {
      path: ["assigneeAccountId"],
      message: "Wybierz osobę przypisaną dla podzadania przypisanego do konta",
    },
  )
  .refine(
    (data) =>
      data.assigneeKind === "ACCOUNT" || data.assigneeAccountId === null || data.assigneeAccountId === undefined,
    {
      path: ["assigneeAccountId"],
      message: "Osobę przypisaną można wskazać tylko przy przypisaniu do konta",
    },
  );
export type IssueTemplateSubtaskInput = z.input<typeof IssueTemplateSubtaskInput>;

const IssueTemplateSubtasksInput = z
  .array(IssueTemplateSubtaskInput)
  .max(ISSUE_TEMPLATE_SUBTASKS_LIMIT, `Szablon może mieć najwyżej ${ISSUE_TEMPLATE_SUBTASKS_LIMIT} podzadań`);

const IssueTemplateName = z
  .string()
  .trim()
  .min(1, "Nazwa szablonu jest wymagana")
  .max(80, "Nazwa szablonu może mieć najwyżej 80 znaków")
  .refine((value) => !value.includes("\u0000"), "Nazwa szablonu nie może zawierać znaku NUL");

const IssueTemplateDescription = z
  .string()
  .max(500, "Opis szablonu może mieć najwyżej 500 znaków")
  .refine((value) => !value.includes("\u0000"), "Opis szablonu nie może zawierać znaku NUL")
  .nullable();

/** Tytuł nowego zadania; pusty, gdy tytuł wpisuje osoba w formularzu. */
const IssueTemplateTitle = z
  .string()
  .max(255, "Tytuł w szablonie może mieć najwyżej 255 znaków")
  .refine((value) => !value.includes("\u0000"), "Tytuł w szablonie nie może zawierać znaku NUL");

const IssueTemplateIssueDescription = z
  .string()
  .max(50_000, "Opis zadania w szablonie może mieć najwyżej 50 000 znaków")
  .refine((value) => !value.includes("\u0000"), "Opis zadania w szablonie nie może zawierać znaku NUL")
  .nullable();

const IssueTemplateEstimate = z.number().int().min(0).max(100).nullable();

const IssueTemplateLabelIds = z
  .array(NormalizedUuid("Podaj poprawny identyfikator etykiety"))
  .max(50, "Szablon może mieć najwyżej 50 etykiet")
  .transform((ids) => [...new Set(ids)]);

/**
 * Szablon zadania zespołu. Interfejs wypełnia nim formularz nowego zadania i wysyła zwykłe `POST /issues`.
 * API zwraca tylko wartości, których da się użyć: status, etykiety i projekt w archiwum oraz projekt, do którego
 * zespół już nie należy, przychodzą jako puste. Osobę przypisaną sprawdza formularz z listą członków zespołu.
 */
export const IssueTemplate = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  title: z.string(),
  issueDescription: z.string().nullable(),
  state: IssueStateSummary.nullable(),
  priority: IssuePriority,
  estimate: z.number().int().nullable(),
  assigneeAccountId: z.string().nullable(),
  project: IssueProjectSummary.nullable(),
  labels: z.array(IssueLabelSummary),
  /** Podzadania szablonu w kolejności pozycji. */
  subtasks: z.array(IssueTemplateSubtask),
  sortOrder: z.number(),
  createdByAccountId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IssueTemplate = z.infer<typeof IssueTemplate>;

export const IssueTemplatesList = z.object({
  templates: z.array(IssueTemplate),
});
export type IssueTemplatesList = z.infer<typeof IssueTemplatesList>;

export const CreateIssueTemplateInput = z.object({
  name: IssueTemplateName,
  description: IssueTemplateDescription.optional(),
  title: IssueTemplateTitle.default(""),
  issueDescription: IssueTemplateIssueDescription.optional(),
  /** Status nowego zadania z tego zespołu; bez niego zadanie dostaje domyślny status zespołu. */
  stateId: NormalizedUuid("Podaj poprawny identyfikator statusu").nullable().optional(),
  priority: IssuePriority.default(0),
  estimate: IssueTemplateEstimate.optional(),
  assigneeAccountId: NormalizedUuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
  /** Projekt, do którego należy zespół szablonu. */
  projectId: NormalizedUuid("Podaj poprawny identyfikator projektu").nullable().optional(),
  /** Etykiety zespołu szablonu (powtórzenia są usuwane). */
  labelIds: IssueTemplateLabelIds.default([]),
  /** Podzadania szablonu w kolejności tworzenia (maks. 50). */
  subtasks: IssueTemplateSubtasksInput.default([]),
  sortOrder: z.number().finite().optional(),
});
export type CreateIssueTemplateInput = z.input<typeof CreateIssueTemplateInput>;

/** Zmiana szablonu; `labelIds` i `subtasks` zastępują całe listy, a `null` czyści pole. */
export const UpdateIssueTemplateInput = z
  .object({
    name: IssueTemplateName.optional(),
    description: IssueTemplateDescription.optional(),
    title: IssueTemplateTitle.optional(),
    issueDescription: IssueTemplateIssueDescription.optional(),
    stateId: NormalizedUuid("Podaj poprawny identyfikator statusu").nullable().optional(),
    priority: IssuePriority.optional(),
    estimate: IssueTemplateEstimate.optional(),
    assigneeAccountId: NormalizedUuid("Podaj poprawny identyfikator osoby przypisanej").nullable().optional(),
    projectId: NormalizedUuid("Podaj poprawny identyfikator projektu").nullable().optional(),
    labelIds: IssueTemplateLabelIds.optional(),
    /** Zastępuje całą listę podzadań szablonu (maks. 50). */
    subtasks: IssueTemplateSubtasksInput.optional(),
    sortOrder: z.number().finite().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), "Podaj co najmniej jedno pole do zmiany");
export type UpdateIssueTemplateInput = z.input<typeof UpdateIssueTemplateInput>;

// ── Reguły list przyjęć i odejść (etap 5a-1, K-07, ADR-0123) ──────────────────────────────────────

/** Rodzaj reguły automatycznej listy zadań zespołu w stałej kolejności odpowiedzi API. */
export const PERSON_LIST_KINDS = ["COMPANY_JOIN", "TEAM_JOIN", "COMPANY_LEAVE"] as const;
export const PersonListKind = z.enum(PERSON_LIST_KINDS);
export type PersonListKind = z.infer<typeof PersonListKind>;

export const PersonListRuleTemplate = z.object({
  id: z.string(),
  name: z.string(),
  subtaskCount: z.number().int().min(0),
});
export type PersonListRuleTemplate = z.infer<typeof PersonListRuleTemplate>;

export const PersonListRule = z.object({
  kind: PersonListKind,
  template: PersonListRuleTemplate.nullable(),
  updatedAt: z.string().nullable(),
  canManage: z.boolean(),
});
export type PersonListRule = z.infer<typeof PersonListRule>;

export const TeamPersonListRules = z.object({
  rules: z.array(PersonListRule),
});
export type TeamPersonListRules = z.infer<typeof TeamPersonListRules>;

export const UpdatePersonListRuleInput = z
  .object({
    /** Identyfikator szablonu tego zespołu; `null` wyłącza regułę. */
    templateId: NormalizedUuid("Podaj poprawny identyfikator szablonu").nullable(),
  })
  .strict();
export type UpdatePersonListRuleInput = z.input<typeof UpdatePersonListRuleInput>;

// ── Statystyki etapu 4d: podział otwartych zadań, tempo tygodniowe, czas realizacji i przebieg w czasie ──

/** Długość okresu statystyk w tygodniach (od poniedziałku, w strefie czasowej firmy). */
export const INSIGHTS_WEEK_OPTIONS = [4, 12, 26] as const;
export const InsightsWeeks = z.coerce
  .number()
  .int()
  .refine((value) => (INSIGHTS_WEEK_OPTIONS as readonly number[]).includes(value), "Podaj 4, 12 albo 26 tygodni");

/** Filtry statystyk: te same co na liście zadań, plus długość okresu. */
export const IssueInsightsQuery = z.object({
  teamId: z.uuid("Podaj poprawny identyfikator zespołu").optional(),
  assignee: AssigneeFilter.optional(),
  labelId: z.uuid("Podaj poprawny identyfikator etykiety").optional(),
  priority: z.coerce.number().int().min(0).max(4).optional(),
  projectId: ProjectFilter.optional(),
  cycleId: CycleFilter.optional(),
  weeks: InsightsWeeks.default(12),
});
export type IssueInsightsQuery = z.input<typeof IssueInsightsQuery>;
export type ParsedIssueInsightsQuery = z.infer<typeof IssueInsightsQuery>;

/** Przedziały czasu realizacji w rozkładzie (od „W toku” do „Zrobione”). */
export const INSIGHTS_DURATION_BUCKETS = ["under_1d", "1_3d", "3_7d", "1_2w", "over_2w"] as const;
export const InsightsDurationBucket = z.enum(INSIGHTS_DURATION_BUCKETS);
export type InsightsDurationBucket = z.infer<typeof InsightsDurationBucket>;

export const InsightsDuration = z.object({
  /** Liczba zamkniętych zadań, z których liczono czas. */
  count: z.number().int(),
  medianHours: z.number().nullable(),
  p75Hours: z.number().nullable(),
});
export type InsightsDuration = z.infer<typeof InsightsDuration>;

export const IssueInsights = z.object({
  range: z.object({
    /** Poniedziałek pierwszego tygodnia i ostatni dzień okresu (dziś), `YYYY-MM-DD`. */
    from: z.string(),
    to: z.string(),
    weeks: z.number().int(),
    timeZone: z.string(),
  }),
  open: z.object({
    total: z.number().int(),
    byState: z.array(
      z.object({
        stateId: z.string(),
        teamId: z.string(),
        name: z.string(),
        category: WorkflowStateCategory,
        color: ColorToken,
        count: z.number().int(),
      }),
    ),
    byAssignee: z.array(z.object({ accountId: z.string().nullable(), count: z.number().int() })),
    byPriority: z.array(z.object({ priority: IssuePriority, count: z.number().int() })),
    byLabel: z.array(z.object({ labelId: z.string(), name: z.string(), color: ColorToken, count: z.number().int() })),
    byProject: z.array(
      z.object({ projectId: z.string().nullable(), name: z.string().nullable(), count: z.number().int() }),
    ),
  }),
  /** Zadania utworzone, zamknięte jako zrobione i anulowane w kolejnych tygodniach okresu. */
  weekly: z.array(
    z.object({
      weekStart: z.string(),
      created: z.number().int(),
      completed: z.number().int(),
      canceled: z.number().int(),
    }),
  ),
  /** Od pierwszego statusu „W toku” do zamknięcia (`started_at` → `completed_at`), z rozkładem. */
  cycleTime: InsightsDuration.extend({
    buckets: z.array(z.object({ bucket: InsightsDurationBucket, count: z.number().int() })),
  }),
  /** Od zgłoszenia do zamknięcia (`created_at` → `completed_at`). */
  leadTime: InsightsDuration,
});
export type IssueInsights = z.infer<typeof IssueInsights>;

/** Jeden punkt przebiegu: zakres (zadania w cyklu albo projekcie bez anulowanych) i ukończone do końca dnia. */
export const ProgressPoint = z.object({
  date: z.string(),
  scope: z.number().int(),
  completed: z.number().int(),
});
export type ProgressPoint = z.infer<typeof ProgressPoint>;

export const ProgressHistory = z.object({
  /** `day` dla cyklu, `week` dla projektu (punkt na koniec każdego tygodnia). */
  interval: z.enum(["day", "week"]),
  timeZone: z.string(),
  points: z.array(ProgressPoint),
});
export type ProgressHistory = z.infer<typeof ProgressHistory>;

// ── Import zadań z CSV i Jiry (etap 4f-1, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`) ─────────────

/** Największy plik importu w bajtach UTF-8 (5 MB). */
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Najwięcej wierszy danych (bez nagłówka) w jednym pliku. */
export const IMPORT_MAX_ROWS = 5000;
/** Najwięcej kolumn w pliku. */
export const IMPORT_MAX_COLUMNS = 500;
/** Najwięcej nowych etykiet zespołu, które może utworzyć jeden import. */
export const IMPORT_MAX_NEW_LABELS = 100;
/** Ile pierwszych wierszy wraca w podglądzie. */
export const IMPORT_PREVIEW_ROWS = 50;
/** Najwięcej problemów zwracanych w podglądzie (licznik `problemCount` obejmuje wszystkie). */
export const IMPORT_MAX_PROBLEMS = 200;

export const IMPORT_BATCH_STATUSES = ["COMPLETED", "UNDONE"] as const;
export const ImportBatchStatus = z.enum(IMPORT_BATCH_STATUSES);
export type ImportBatchStatus = z.infer<typeof ImportBatchStatus>;

/**
 * Pola zadania, do których można dopasować kolumny pliku. `externalKey` to klucz w źródle (np. `WH-104` z Jiry),
 * `createdAt` i `completedAt` to daty utworzenia i zamknięcia w źródle (np. `Created` i `Resolved` z Jiry).
 */
export const IMPORT_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "assignee",
  "labels",
  "dueDate",
  "estimate",
  "createdAt",
  "completedAt",
  "externalKey",
] as const;
export const ImportField = z.enum(IMPORT_FIELDS);
export type ImportField = z.infer<typeof ImportField>;

/** Numer kolumny w pliku liczony od 0 (nagłówki mogą się powtarzać, np. kilka kolumn `Labels` w eksporcie z Jiry). */
const ImportColumnIndex = z
  .number()
  .int()
  .min(0)
  .max(IMPORT_MAX_COLUMNS - 1);

/** Dopasowanie kolumn do pól zadania; `null` = pole nie jest importowane, etykiety mogą pochodzić z kilku kolumn. */
export const ImportColumnMapping = z.object({
  title: ImportColumnIndex.nullable(),
  description: ImportColumnIndex.nullable(),
  status: ImportColumnIndex.nullable(),
  priority: ImportColumnIndex.nullable(),
  assignee: ImportColumnIndex.nullable(),
  labels: z
    .array(ImportColumnIndex)
    .max(20, "Etykiety mogą pochodzić z najwyżej 20 kolumn")
    .transform((indexes) => [...new Set(indexes)]),
  dueDate: ImportColumnIndex.nullable(),
  estimate: ImportColumnIndex.nullable(),
  createdAt: ImportColumnIndex.nullable(),
  completedAt: ImportColumnIndex.nullable(),
  externalKey: ImportColumnIndex.nullable(),
});
export type ImportColumnMapping = z.output<typeof ImportColumnMapping>;
export type ImportColumnMappingInput = z.input<typeof ImportColumnMapping>;

/** Wartość z pliku (po obcięciu spacji) jako klucz ręcznego dopasowania statusu albo osoby. */
const ImportValueMap = (message: string) =>
  z
    .record(z.string().max(255), NormalizedUuid(message).nullable())
    .refine((map) => Object.keys(map).length <= 1000, "Najwyżej 1000 dopasowanych wartości");

/**
 * Plik i wybory osoby. Przeglądarka czyta plik jako tekst (UTF-8, a gdy się nie da, Windows-1250 z polskiego Excela),
 * a serwer sprawdza limit bajtów, rozpoznaje separator (przecinek, średnik albo tabulator) i eksport z Jiry.
 * Ten sam kształt idzie do podglądu i do importu, więc import zawsze liczy wynik od nowa z pliku.
 */
export const ImportFileInput = z.object({
  fileName: z
    .string()
    .trim()
    .min(1, "Nazwa pliku jest wymagana")
    .max(255, "Nazwa pliku może mieć najwyżej 255 znaków")
    .refine((value) => !value.includes("\u0000"), "Nazwa pliku nie może zawierać znaku NUL"),
  content: z.string().min(1, "Plik jest pusty").max(IMPORT_MAX_FILE_BYTES, "Plik może mieć najwyżej 5 MB"),
  /** Brak = dopasowanie automatyczne po nagłówkach (polskich, angielskich i z Jiry). */
  mapping: ImportColumnMapping.optional(),
  /** Status zespołu dla wartości z kolumny statusu (`null` = status domyślny). Wartości bez klucza dopasowuje serwer. */
  statusMap: ImportValueMap("Podaj poprawny identyfikator statusu").optional(),
  /** Osoba z zespołu dla wartości z kolumny osoby (`null` = bez osoby). Wartości bez klucza dopasowuje serwer. */
  assigneeMap: ImportValueMap("Podaj poprawny identyfikator osoby").optional(),
});
export type ImportFileInput = z.input<typeof ImportFileInput>;

export const ImportColumn = z.object({
  index: z.number().int(),
  header: z.string(),
  /** Do 3 pierwszych niepustych wartości, każda skrócona do 100 znaków. */
  samples: z.array(z.string()),
});
export type ImportColumn = z.infer<typeof ImportColumn>;

/** Jak dopasowano wartość: po nazwie, po znanej nazwie z Jiry (kategoria statusu), ręcznie albo wcale. */
export const IMPORT_MATCH_KINDS = ["NAME", "CATEGORY", "MANUAL", "NONE"] as const;
export const ImportMatchKind = z.enum(IMPORT_MATCH_KINDS);
export type ImportMatchKind = z.infer<typeof ImportMatchKind>;

/** Wartość z kolumny statusu; `stateId` to status zespołu, do którego trafią zadania (`NONE` = status domyślny). */
export const ImportStatusMatch = z.object({
  value: z.string(),
  count: z.number().int(),
  stateId: z.string(),
  match: ImportMatchKind,
});
export type ImportStatusMatch = z.infer<typeof ImportStatusMatch>;

/** Wartość z kolumny osoby (imię i nazwisko z Jiry); `accountId` `null` = zadania bez osoby przypisanej. */
export const ImportAssigneeMatch = z.object({
  value: z.string(),
  count: z.number().int(),
  accountId: z.string().nullable(),
  match: ImportMatchKind,
});
export type ImportAssigneeMatch = z.infer<typeof ImportAssigneeMatch>;

/** Etykieta z pliku; `labelId` `null` = import utworzy nową etykietę w zespole. */
export const ImportLabelMatch = z.object({
  name: z.string(),
  count: z.number().int(),
  labelId: z.string().nullable(),
});
export type ImportLabelMatch = z.infer<typeof ImportLabelMatch>;

export const IMPORT_PROBLEM_SEVERITIES = ["ERROR", "WARNING"] as const;
export const ImportProblemSeverity = z.enum(IMPORT_PROBLEM_SEVERITIES);
export type ImportProblemSeverity = z.infer<typeof ImportProblemSeverity>;

/** Problem w wierszu: `ERROR` pomija wiersz (np. pusty tytuł), `WARNING` importuje z wartością zastępczą. */
export const ImportProblem = z.object({
  /** Numer wiersza w pliku, nagłówek to wiersz 1. */
  line: z.number().int(),
  field: ImportField.nullable(),
  severity: ImportProblemSeverity,
  message: z.string(),
});
export type ImportProblem = z.infer<typeof ImportProblem>;

/** Wiersz podglądu po dopasowaniu, tak jak trafi do zespołu. */
export const ImportPreviewRow = z.object({
  line: z.number().int(),
  title: z.string(),
  stateId: z.string(),
  priority: IssuePriority,
  assigneeAccountId: z.string().nullable(),
  labels: z.array(z.string()),
  dueDate: z.string().nullable(),
  estimate: z.number().int().nullable(),
  externalKey: z.string().nullable(),
  /** Wiersz z błędem nie zostanie zaimportowany. */
  skipped: z.boolean(),
});
export type ImportPreviewRow = z.infer<typeof ImportPreviewRow>;

/** Wynik podglądu (`POST /teams/{teamId}/imports/preview`); niczego nie zapisuje. */
export const ImportPreview = z.object({
  source: ImportSource,
  fileName: z.string(),
  /** Rozmiar treści w bajtach UTF-8. */
  fileSize: z.number().int(),
  delimiter: z.enum([",", ";", "\t"]),
  rowCount: z.number().int(),
  columns: z.array(ImportColumn),
  mapping: ImportColumnMapping,
  statuses: z.array(ImportStatusMatch),
  assignees: z.array(ImportAssigneeMatch),
  labels: z.array(ImportLabelMatch),
  rows: z.array(ImportPreviewRow),
  importableCount: z.number().int(),
  skippedCount: z.number().int(),
  problems: z.array(ImportProblem),
  problemCount: z.number().int(),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

/** Import zespołu (`POST /teams/{teamId}/imports` i lista ostatnich importów). */
export const ImportBatch = z.object({
  id: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  source: ImportSource,
  status: ImportBatchStatus,
  fileName: z.string(),
  fileSize: z.number().int(),
  rowCount: z.number().int(),
  importedCount: z.number().int(),
  skippedCount: z.number().int(),
  createdLabelCount: z.number().int(),
  createdByAccountId: z.string(),
  createdAt: z.string(),
  undoneAt: z.string().nullable(),
  undoneByAccountId: z.string().nullable(),
  /** Zadania z importu, które są nadal w zespole importu i nie są usunięte; cofnięcie usunie właśnie je. */
  activeIssueCount: z.number().int(),
});
export type ImportBatch = z.infer<typeof ImportBatch>;

export const ImportBatchList = z.object({
  imports: z.array(ImportBatch),
});
export type ImportBatchList = z.infer<typeof ImportBatchList>;

// ── Integracja z GitHubem (etap 4g-1, ADR-0112, plan `Plans/kivotasks-stage-4/plan.md`) ─────────────────────────

export const GITHUB_ACCOUNT_TYPES = ["ORGANIZATION", "USER"] as const;
export const GithubAccountType = z.enum(GITHUB_ACCOUNT_TYPES);
export type GithubAccountType = z.infer<typeof GithubAccountType>;

export const GITHUB_REPOSITORY_SELECTIONS = ["ALL", "SELECTED"] as const;
export const GithubRepositorySelection = z.enum(GITHUB_REPOSITORY_SELECTIONS);
export type GithubRepositorySelection = z.infer<typeof GithubRepositorySelection>;

export const GithubRepository = z.object({
  id: z.string(),
  /** `właściciel/nazwa`, np. `acme/skaner`. */
  fullName: z.string(),
});
export type GithubRepository = z.infer<typeof GithubRepository>;

/** Instalacja aplikacji GitHub „KivoTasks” połączona z firmą. */
export const GithubInstallation = z.object({
  id: z.string(),
  githubInstallationId: z.number().int(),
  /** Login organizacji albo osoby w GitHubie, np. `acme`. */
  accountLogin: z.string(),
  accountType: GithubAccountType,
  repositorySelection: GithubRepositorySelection,
  connectedByAccountId: z.string(),
  createdAt: z.string(),
  /** Zawieszona w GitHubie: zdarzenia są pomijane do odwieszenia. */
  suspendedAt: z.string().nullable(),
  repositories: z.array(GithubRepository),
});
export type GithubInstallation = z.infer<typeof GithubInstallation>;

/**
 * Stan integracji z GitHubem w firmie; `configured` = serwer ma wszystkie ustawienia aplikacji GitHub
 * (numer, nazwę, klienta, klucz prywatny, sekret webhooka i sekret `state`), więc działa „Połącz z GitHubem”.
 */
export const GithubIntegration = z.object({
  configured: z.boolean(),
  installations: z.array(GithubInstallation),
});
export type GithubIntegration = z.infer<typeof GithubIntegration>;

/** Początek „Połącz z GitHubem” (etap 4g-2): adres strony instalacji aplikacji z podpisanym `state`. */
export const StartGithubConnectResult = z.object({
  url: z.string(),
});
export type StartGithubConnectResult = z.infer<typeof StartGithubConnectResult>;

/**
 * Powód nieudanego połączenia w parametrze `reason` po powrocie z GitHuba (`/settings/integrations?github=error&reason=…`):
 * `STATE` — link wygasł albo nie pochodzi z tej sesji, `DENIED` — osoba anulowała w GitHubie,
 * `NO_ACCESS` — osoba nie ma dostępu do tej instalacji, `TAKEN` — instalacja należy do innej firmy,
 * `REQUESTED` — instalacja czeka na zgodę administratora organizacji GitHub, `NOT_CONFIGURED` — serwer bez ustawień aplikacji,
 * `FORBIDDEN` — brak uprawnienia `kivotasks.integrations.manage` w całej firmie, `UNAVAILABLE` — GitHub nie odpowiedział.
 */
export const GITHUB_CONNECT_ERRORS = [
  "STATE",
  "DENIED",
  "NO_ACCESS",
  "TAKEN",
  "REQUESTED",
  "NOT_CONFIGURED",
  "FORBIDDEN",
  "UNAVAILABLE",
] as const;
export const GithubConnectError = z.enum(GITHUB_CONNECT_ERRORS);
export type GithubConnectError = z.infer<typeof GithubConnectError>;

/** Zdarzenie pull requesta, które może przesunąć status zadania: szkic, gotowy do przeglądu, scalony. */
export const GITHUB_AUTOMATION_EVENTS = ["DRAFT", "READY", "MERGED"] as const;
export const GithubAutomationEvent = z.enum(GITHUB_AUTOMATION_EVENTS);
export type GithubAutomationEvent = z.infer<typeof GithubAutomationEvent>;

/** `DEFAULT` = ustawienie domyślne z ADR-0112, `STATE` = wybrany status, `NONE` = bez zmiany statusu. */
export const GITHUB_AUTOMATION_MODES = ["DEFAULT", "STATE", "NONE"] as const;
export const GithubAutomationMode = z.enum(GITHUB_AUTOMATION_MODES);
export type GithubAutomationMode = z.infer<typeof GithubAutomationMode>;

export const TeamGithubAutomationRule = z.object({
  event: GithubAutomationEvent,
  mode: GithubAutomationMode,
  /** Wybrany status (tylko przy `STATE`). */
  stateId: z.string().nullable(),
  /** Status, na który zadanie faktycznie przejdzie (dla `DEFAULT` wyliczony z obiegu zespołu); `null` = bez zmiany. */
  effectiveStateId: z.string().nullable(),
});
export type TeamGithubAutomationRule = z.infer<typeof TeamGithubAutomationRule>;

/** Automatyczne statusy zespołu dla pull requestów, zawsze trzy reguły w kolejności `DRAFT`, `READY`, `MERGED`. */
export const TeamGithubAutomation = z.object({
  teamId: z.string(),
  rules: z.array(TeamGithubAutomationRule),
});
export type TeamGithubAutomation = z.infer<typeof TeamGithubAutomation>;

const TeamGithubAutomationRuleInput = z
  .object({
    event: GithubAutomationEvent,
    mode: GithubAutomationMode,
    stateId: NormalizedUuid("Podaj poprawny identyfikator statusu").nullable().optional(),
  })
  .refine((rule) => (rule.mode === "STATE") === (rule.stateId !== null && rule.stateId !== undefined), {
    message: "Status podaje się tylko przy wybranym statusie",
    path: ["stateId"],
  });

export const UpdateTeamGithubAutomationInput = z.object({
  rules: z
    .array(TeamGithubAutomationRuleInput)
    .min(1, "Podaj co najmniej jedną regułę")
    .max(3, "Zespół ma trzy reguły")
    .refine(
      (rules) => new Set(rules.map((rule) => rule.event)).size === rules.length,
      "Każde zdarzenie może wystąpić raz",
    ),
});
export type UpdateTeamGithubAutomationInput = z.input<typeof UpdateTeamGithubAutomationInput>;

/** Ręczne powiązanie zadania z pull requestem z połączonego repozytorium po adresie (`https://github.com/acme/skaner/pull/7`). */
export const LinkIssuePullRequestInput = z.object({
  url: z.string().trim().min(1, "Wklej adres pull requesta").max(500, "Adres może mieć najwyżej 500 znaków"),
});
export type LinkIssuePullRequestInput = z.input<typeof LinkIssuePullRequestInput>;

// ── Integracja ze Slackiem (etap 4h-1, ADR-0114, plan `Plans/kivotasks-stage-4/plan.md`) ─────────────────────────

/** Identyfikator ze Slacka (przestrzeń `T…`, osoba `U…`, kanał `C…`): wielkie litery i cyfry. */
const SlackId = (message: string) =>
  z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{2,32}$/, message);

/**
 * Zdarzenie zespołu wysyłane na kanał Slack: nowe zadanie (utworzone poza triage albo przyjęte z triage), nowe
 * zadanie w triage, zadanie zakończone (status kategorii „Zrobione” albo „Anulowane”), przekroczony termin SLA.
 */
export const SLACK_NOTIFICATION_EVENTS = [
  "ISSUE_CREATED",
  "TRIAGE_CREATED",
  "ISSUE_COMPLETED",
  "SLA_BREACHED",
] as const;
export const SlackNotificationEvent = z.enum(SLACK_NOTIFICATION_EVENTS);
export type SlackNotificationEvent = z.infer<typeof SlackNotificationEvent>;

/** Powód wstrzymania wysyłki: kanał współdzielony z inną firmą (Slack Connect) albo kanał niedostępny. */
export const SLACK_CHANNEL_PAUSE_REASONS = ["EXTERNALLY_SHARED", "CHANNEL_UNAVAILABLE"] as const;
export const SlackChannelPauseReason = z.enum(SLACK_CHANNEL_PAUSE_REASONS);
export type SlackChannelPauseReason = z.infer<typeof SlackChannelPauseReason>;

/** Przestrzeń Slack połączona z firmą (bez tokenów, które nigdy nie opuszczają serwera). */
export const SlackInstallation = z.object({
  id: z.string(),
  /** Identyfikator przestrzeni w Slacku, np. `T0123ABCD`. */
  slackTeamId: z.string(),
  /** Nazwa przestrzeni w Slacku, np. `Acme`. */
  teamName: z.string(),
  /** Podgląd linków do zadań w tej przestrzeni. */
  linkPreviewsEnabled: z.boolean(),
  connectedByAccountId: z.string(),
  createdAt: z.string(),
});
export type SlackInstallation = z.infer<typeof SlackInstallation>;

/**
 * Stan integracji ze Slackiem w firmie. `configured` = serwer ma sekret podpisywania, sekret stanu i klucze
 * szyfrowania tokenów, więc przyjmuje żądania Slacka; `connectAvailable` = do tego identyfikator i sekret klienta,
 * więc działa „Połącz ze Slackiem” (etap 4h-2).
 */
export const SlackIntegration = z.object({
  configured: z.boolean(),
  connectAvailable: z.boolean(),
  installations: z.array(SlackInstallation),
});
export type SlackIntegration = z.infer<typeof SlackIntegration>;

/** Adres autoryzacji OAuth Slacka z podpisanym `state` (przycisk „Połącz ze Slackiem”). */
export const StartSlackConnectResult = z.object({
  url: z.string(),
});
export type StartSlackConnectResult = z.infer<typeof StartSlackConnectResult>;

/**
 * Powód nieudanego połączenia w parametrze `reason` po powrocie ze Slacka (`/settings/integrations?slack=error&reason=…`):
 * `STATE` — link wygasł albo nie pochodzi z tej sesji, `DENIED` — osoba anulowała w Slacku,
 * `FORBIDDEN` — osoba straciła uprawnienie, `TAKEN` — przestrzeń jest połączona z inną firmą,
 * `FAILED` — Slack nie wymienił kodu albo zabrakło konfiguracji.
 */
export const SLACK_CONNECT_ERROR_REASONS = ["STATE", "DENIED", "FORBIDDEN", "TAKEN", "FAILED"] as const;
export const SlackConnectErrorReason = z.enum(SLACK_CONNECT_ERROR_REASONS);
export type SlackConnectErrorReason = z.infer<typeof SlackConnectErrorReason>;

export const UpdateSlackInstallationInput = z.object({
  linkPreviewsEnabled: z.boolean(),
});
export type UpdateSlackInstallationInput = z.input<typeof UpdateSlackInstallationInput>;

/** Kanał przestrzeni do wyboru w ustawieniach zespołu (bez zarchiwizowanych i współdzielonych z innymi firmami). */
export const SlackChannelOption = z.object({
  id: z.string(),
  /** Nazwa bez `#`, np. `magazyn-zadania`. */
  name: z.string(),
  isPrivate: z.boolean(),
});
export type SlackChannelOption = z.infer<typeof SlackChannelOption>;

export const SlackChannelOptionList = z.object({
  channels: z.array(SlackChannelOption),
});
export type SlackChannelOptionList = z.infer<typeof SlackChannelOptionList>;

/** Kanał Slack zespołu na powiadomienia. */
export const TeamSlackChannel = z.object({
  installationId: z.string(),
  /** Nazwa przestrzeni Slack, do której należy kanał. */
  slackTeamName: z.string(),
  channelId: z.string(),
  channelName: z.string(),
  isPrivate: z.boolean(),
  events: z.array(SlackNotificationEvent),
  /** Wysyłka wstrzymana; `null` = działa. Zapis ustawień zdejmuje wstrzymanie. */
  pausedReason: SlackChannelPauseReason.nullable(),
  pausedAt: z.string().nullable(),
  updatedAt: z.string(),
});
export type TeamSlackChannel = z.infer<typeof TeamSlackChannel>;

/** Ustawienia Slacka zespołu: wybrany kanał (albo `null`) i przestrzenie firmy do wyboru. */
export const TeamSlackSettings = z.object({
  teamId: z.string(),
  channel: TeamSlackChannel.nullable(),
  installations: z.array(z.object({ id: z.string(), teamName: z.string() })),
});
export type TeamSlackSettings = z.infer<typeof TeamSlackSettings>;

/** Wybór kanału zespołu; nazwę i rodzaj kanału serwer sprawdza w Slacku (nie ufa danym z przeglądarki). */
export const UpdateTeamSlackChannelInput = z.object({
  installationId: NormalizedUuid("Wybierz przestrzeń Slack"),
  channelId: SlackId("Wybierz kanał"),
  events: z
    .array(SlackNotificationEvent)
    .min(1, "Wybierz co najmniej jedno zdarzenie")
    .max(SLACK_NOTIFICATION_EVENTS.length)
    .refine((events) => new Set(events).size === events.length, "Każde zdarzenie może wystąpić raz"),
});
export type UpdateTeamSlackChannelInput = z.input<typeof UpdateTeamSlackChannelInput>;

/** Połączenie własnego konta Monorise z osobą w przestrzeni Slack. */
export const SlackAccountLink = z.object({
  installationId: z.string(),
  slackTeamName: z.string(),
  slackUserId: z.string(),
  /** Nazwa osoby w Slacku z chwili połączenia, np. `jan`. */
  slackUserName: z.string(),
  createdAt: z.string(),
});
export type SlackAccountLink = z.infer<typeof SlackAccountLink>;

export const SlackAccountLinkList = z.object({
  links: z.array(SlackAccountLink),
});
export type SlackAccountLinkList = z.infer<typeof SlackAccountLinkList>;

/** Token z przycisku „Połącz konto” w Slacku (podpisany, ważny 10 minut). */
export const SlackLinkTokenInput = z.object({
  token: z.string().trim().min(1, "Brak tokenu połączenia").max(2000, "Niepoprawny token połączenia"),
});
export type SlackLinkTokenInput = z.input<typeof SlackLinkTokenInput>;

/** Podgląd przed potwierdzeniem połączenia: której przestrzeni i osoby w Slacku dotyczy link. */
export const SlackLinkPreview = z.object({
  slackTeamName: z.string(),
  slackUserName: z.string(),
  expiresAt: z.string(),
});
export type SlackLinkPreview = z.infer<typeof SlackLinkPreview>;

export * from "./permissions.js";
export * from "./sla.js";
export * from "./time.js";
