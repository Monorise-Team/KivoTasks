/**
 * Katalog ścieżek API KivoTasks (`/api/v1/*`): jedno źródło prawdy dla generatora OpenAPI 3.1
 * (`openapi.ts`) i testów zgodności z kontraktem produktu (ADR-0044, ADR-0046).
 *
 * Moduł celowo nie importuje `server-only` i używa wyłącznie składni usuwalnej typów TypeScript,
 * dzięki czemu Node 24 uruchamia generator OpenAPI bez dodatkowego kompilatora.
 */
import {
  AcceptTriageInput,
  AddInitiativeProjectInput,
  AddProjectGuestInput,
  AddProjectMemberInput,
  API_PREFIX,
  AssigneeFilter,
  CommentReactionEmoji,
  CommentReactionsResult,
  CompanyDaysOff,
  CreateInitiativeInput,
  CreateIssueCommentInput,
  CreateIssueInput,
  CreateIssueRelationInput,
  CreateIssueTemplateInput,
  CreateLabelInput,
  CreateProjectInput,
  CreateProjectMilestoneInput,
  CreateProjectUpdateInput,
  CreateSavedViewInput,
  CreateTeamInput,
  CreateWorkflowStateInput,
  Cycle,
  CycleFilter,
  CycleList,
  CycleListStatus,
  DeclineTriageInput,
  GithubIntegration,
  Health,
  ImportBatch,
  ImportBatchList,
  ImportFileInput,
  ImportPreview,
  InboxFilter,
  InboxItem,
  InboxItemList,
  InboxReadAllResult,
  InboxUnreadCount,
  InitiativeDetail,
  InitiativesList,
  InitiativeStatus,
  IntakeTeamsList,
  IssueActivityList,
  IssueAttachment,
  IssueAttachmentList,
  IssueComment,
  IssueCommentList,
  IssueArchivedFilter,
  IssueSlaFilter,
  IssueDetail,
  IssueList,
  IssuePriority,
  IssuePullRequest,
  IssueRelationView,
  IssueSort,
  IssueSubscription,
  IssueTemplate,
  IssueTemplatesList,
  Label,
  LabelsList,
  LinkIssuePullRequestInput,
  Me,
  PageCursor,
  PageLimit,
  ParentFilter,
  PeopleSearchLimit,
  PeopleSearchResult,
  ProjectDetail,
  ProjectFilter,
  ProjectGuest,
  ProjectGuestsList,
  ProjectMembersList,
  ProjectMilestone,
  ProjectMilestoneFilter,
  ProjectsList,
  ProjectStatus,
  ProjectUpdate,
  ProjectUpdateList,
  SavedView,
  SavedViewsList,
  SearchIssuesResult,
  StartGithubConnectResult,
  StorageUsage,
  Team,
  TeamArchiveSettings,
  TeamSlaSettings,
  TeamCandidatesList,
  TeamCycleSettings,
  TeamGithubAutomation,
  TeamMembersList,
  TeamsList,
  TeamTriageSettings,
  UpdateCycleInput,
  UpdateInboxItemInput,
  UpdateInitiativeInput,
  UpdateIssueCommentInput,
  UpdateIssueInput,
  UpdateIssueTemplateInput,
  UpdateLabelInput,
  UpdateProjectInput,
  UpdateProjectMilestoneInput,
  UpdateProjectUpdateInput,
  UpdateSavedViewInput,
  UpdateTeamArchiveSettingsInput,
  UpdateTeamSlaSettingsInput,
  UpdateTeamCycleSettingsInput,
  UpdateTeamGithubAutomationInput,
  UpdateTeamInput,
  UpdateTeamTriageSettingsInput,
  UpdateWorkflowStateInput,
  WorkflowState,
  WorkflowStateCategory,
  WorkflowStatesList,
  IssueInsights,
  InsightsWeeks,
  ProgressHistory,
  type ErrorCode,
} from "@kivotasks/contracts";
import { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteTag =
  | "System"
  | "Session"
  | "Teams"
  | "States"
  | "Labels"
  | "Issues"
  | "Projects"
  | "Initiatives"
  | "Cycles"
  | "Triage"
  | "Comments"
  | "Attachments"
  | "Inbox"
  | "Search"
  | "Calendar"
  | "Views"
  | "Templates"
  | "Insights"
  | "Import"
  | "Integrations";

/**
 * Wymagane uwierzytelnienie trasy:
 * - `false`: publiczna (bez tokenu i bez sesji),
 * - `"session"`: wyłącznie sesja BFF przeglądarki w ciasteczku `HttpOnly`,
 * - `"user"`: token użytkownika `Bearer` albo sesja BFF przeglądarki.
 */
export type RouteAuth = false | "session" | "user";

export interface TagDefinition {
  name: RouteTag;
  description: string;
}

export const TAGS: readonly TagDefinition[] = [
  { name: "System", description: "Stan usługi KivoTasks." },
  { name: "Session", description: "Dane zalogowanej osoby, firmy i możliwości widoczne w przeglądarce (BFF)." },
  { name: "Teams", description: "Zespoły oparte na jednostkach organizacyjnych MonoriseCore i ich członkowie." },
  { name: "States", description: "Statusy obiegu zadań przypisane do zespołu." },
  { name: "Labels", description: "Etykiety zadań przypisane do zespołu." },
  { name: "Issues", description: "Zadania, podzadania, relacje, historia aktywności i obserwowanie zadań." },
  {
    name: "Projects",
    description: "Projekty ponad zespołami, ich członkowie, kamienie milowe oraz aktualizacje stanu.",
  },
  { name: "Initiatives", description: "Inicjatywy grupujące projekty firmy wokół wspólnych celów." },
  { name: "Cycles", description: "Cykle zespołów i ustawienia cykli." },
  {
    name: "Triage",
    description: "Kolejka zgłoszeń zespołu, ustawienia triage oraz przyjmowanie i odrzucanie zgłoszeń.",
  },
  { name: "Comments", description: "Komentarze w zadaniach, wzmianki (@mentions) i reakcje emoji." },
  { name: "Attachments", description: "Załączniki plików w zadaniach oraz limit miejsca na pliki firmy." },
  { name: "Inbox", description: "Skrzynka powiadomień zalogowanej osoby w KivoTasks." },
  { name: "Search", description: "Szybkie wyszukiwanie zadań po identyfikatorze i treści." },
  { name: "Calendar", description: "Kalendarz dni wolnych firmy z MonoriseCore (święta ustawowe i dni wolne firmy)." },
  { name: "Views", description: "Zapisane widoki listy zadań (osobiste oraz udostępnione zespołowi)." },
  { name: "Templates", description: "Szablony zadań zespołu." },
  {
    name: "Insights",
    description: "Statystyki zadań oraz przebieg cykli i projektów w czasie (etap 4d).",
  },
  {
    name: "Import",
    description: "Import zadań do zespołu z plików CSV oraz eksportu CSV z Jiry i cofanie importów (etap 4f).",
  },
  {
    name: "Integrations",
    description:
      "Integracja z GitHubem: połączone instalacje, automatyczne statusy zespołów i powiązania pull requestów (etap 4g).",
  },
];

export type SuccessStatus = 200 | 201 | 204;
export type ErrorStatus = 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503;
export type RouteErrors = Partial<Record<ErrorStatus, readonly ErrorCode[]>>;

export interface ParameterDefinition {
  name: string;
  in: "path" | "query";
  required: boolean;
  description: string;
  schema: z.ZodType;
}

export interface RouteDefinition {
  method: HttpMethod;
  /** Ścieżka w formacie OpenAPI (np. `/api/v1/teams/{teamId}`). */
  path: string;
  operationId: string;
  tag: RouteTag;
  summary: string;
  description?: string;
  auth: RouteAuth;
  /** Kod odpowiedzi sukcesu. */
  successStatus: SuccessStatus;
  /** Czy odpowiedź sukcesu jest owinięta w kopertę `{ data, meta, error }` (nie dotyczy 204). */
  envelope: boolean;
  /** Czy odpowiedź używa stronicowania kursorowego (`ApiListMeta` z `nextCursor`). */
  paginated?: boolean;
  /** Parametry ścieżki (`path`) i zapytania (`query`). */
  parameters?: readonly ParameterDefinition[];
  /** Nazwa i schemat treści żądania (dla POST/PUT/PATCH). */
  requestBodySchemaName?: string;
  requestBodySchema?: z.ZodType;
  /** Typ treści żądania (domyślnie `application/json`; np. `multipart/form-data` dla plików). */
  requestBodyContentType?: "application/json" | "multipart/form-data";
  /** Surowy schemat treści żądania (np. dla `multipart/form-data`, gdy brak schematu Zod). */
  requestBodyRawSchema?: Record<string, unknown>;
  requestBodyRequired?: boolean;
  requestBodyDescription?: string;
  /** Nazwa schematu danych w `components/schemas` (brak przy 204 i odpowiedziach binarnych). */
  dataSchemaName?: string;
  dataSchema?: z.ZodType;
  /** Nazwa schematu odpowiedzi w `components/schemas` dla odpowiedzi z kopertą (np. `MeResponse`). */
  responseSchemaName?: string;
  /** Czy odpowiedź sukcesu jest strumieniem binarnym (poza kopertą JSON). */
  binaryResponse?: {
    readonly contentTypes: readonly string[];
    readonly notModifiedDescription?: string;
  };
  responseDescription: string;
  errors: RouteErrors;
}

const UuidSchema = z.uuid();
const IssueIdOrIdentifierSchema = z.string().min(1).max(64);
const QueryTextSchema = z.string().max(200);
const BooleanStringParamSchema = z.enum(["true", "false"]);

const TEAM_ID_PARAM: ParameterDefinition = {
  name: "teamId",
  in: "path",
  required: true,
  description: "Identyfikator zespołu (UUID jednostki organizacyjnej z MonoriseCore).",
  schema: UuidSchema,
};

const STATE_ID_PARAM: ParameterDefinition = {
  name: "stateId",
  in: "path",
  required: true,
  description: "Identyfikator statusu obiegu (UUID).",
  schema: UuidSchema,
};

const LABEL_ID_PARAM: ParameterDefinition = {
  name: "labelId",
  in: "path",
  required: true,
  description: "Identyfikator etykiety (UUID).",
  schema: UuidSchema,
};

const ISSUE_UUID_PARAM: ParameterDefinition = {
  name: "issueId",
  in: "path",
  required: true,
  description: "Identyfikator zadania (UUID).",
  schema: UuidSchema,
};

const RELATION_ID_PARAM: ParameterDefinition = {
  name: "relationId",
  in: "path",
  required: true,
  description: "Identyfikator relacji między zadaniami (UUID).",
  schema: UuidSchema,
};

const COMMENT_ID_PARAM: ParameterDefinition = {
  name: "commentId",
  in: "path",
  required: true,
  description: "Identyfikator komentarza (UUID).",
  schema: UuidSchema,
};

const REACTION_EMOJI_PARAM: ParameterDefinition = {
  name: "emoji",
  in: "path",
  required: true,
  description: "Emoji reakcji zakodowane w URL (dozwolone: 👍, ❤️, 🎉, 😄, 👀, 🚀).",
  schema: CommentReactionEmoji,
};

const INBOX_ITEM_ID_PARAM: ParameterDefinition = {
  name: "itemId",
  in: "path",
  required: true,
  description: "Identyfikator wpisu w skrzynce powiadomień (UUID).",
  schema: UuidSchema,
};

const ATTACHMENT_ID_PARAM: ParameterDefinition = {
  name: "attachmentId",
  in: "path",
  required: true,
  description: "Identyfikator załącznika (UUID).",
  schema: UuidSchema,
};

const PROJECT_ID_PARAM: ParameterDefinition = {
  name: "projectId",
  in: "path",
  required: true,
  description: "Identyfikator projektu (UUID).",
  schema: UuidSchema,
};

const INITIATIVE_ID_PARAM: ParameterDefinition = {
  name: "initiativeId",
  in: "path",
  required: true,
  description: "Identyfikator inicjatywy (UUID).",
  schema: UuidSchema,
};

const CYCLE_ID_PARAM: ParameterDefinition = {
  name: "cycleId",
  in: "path",
  required: true,
  description: "Identyfikator cyklu zespołu (UUID).",
  schema: UuidSchema,
};

const ACCOUNT_ID_PARAM: ParameterDefinition = {
  name: "accountId",
  in: "path",
  required: true,
  description: "Identyfikator konta MonoriseCore (UUID).",
  schema: UuidSchema,
};

const ASSIGNMENT_ID_PARAM: ParameterDefinition = {
  name: "assignmentId",
  in: "path",
  required: true,
  description: "Identyfikator przypisania roli zasobowej w MonoriseCore (UUID).",
  schema: UuidSchema,
};

const MILESTONE_ID_PARAM: ParameterDefinition = {
  name: "milestoneId",
  in: "path",
  required: true,
  description: "Identyfikator kamienia milowego projektu (UUID).",
  schema: UuidSchema,
};

const PROJECT_UPDATE_ID_PARAM: ParameterDefinition = {
  name: "updateId",
  in: "path",
  required: true,
  description: "Identyfikator aktualizacji projektu (UUID).",
  schema: UuidSchema,
};

const VIEW_ID_PARAM: ParameterDefinition = {
  name: "viewId",
  in: "path",
  required: true,
  description: "Identyfikator zapisanego widoku (UUID).",
  schema: UuidSchema,
};

const TEMPLATE_ID_PARAM: ParameterDefinition = {
  name: "templateId",
  in: "path",
  required: true,
  description: "Identyfikator szablonu zadania (UUID).",
  schema: UuidSchema,
};

const IMPORT_ID_PARAM: ParameterDefinition = {
  name: "importId",
  in: "path",
  required: true,
  description: "Identyfikator importu (UUID).",
  schema: UuidSchema,
};

const INSTALLATION_ID_PARAM: ParameterDefinition = {
  name: "installationId",
  in: "path",
  required: true,
  description: "Identyfikator instalacji GitHub w KivoTasks (UUID).",
  schema: UuidSchema,
};

const PULL_REQUEST_ID_PARAM: ParameterDefinition = {
  name: "pullRequestId",
  in: "path",
  required: true,
  description: "Identyfikator pull requesta w KivoTasks (UUID).",
  schema: UuidSchema,
};

const PAGE_LIMIT_PARAM: ParameterDefinition = {
  name: "limit",
  in: "query",
  required: false,
  description: "Liczba elementów na stronie (1-100, domyślnie 50).",
  schema: PageLimit,
};

const PAGE_CURSOR_PARAM: ParameterDefinition = {
  name: "cursor",
  in: "query",
  required: false,
  description: "Nieprzezroczysty kursor następnej strony z pola `meta.nextCursor`.",
  schema: PageCursor,
};

export const ROUTES = {
  getHealth: {
    method: "GET",
    path: `${API_PREFIX}/health`,
    operationId: "getHealth",
    tag: "System",
    summary: "Stan usługi KivoTasks",
    description: "Publiczna kontrola zdrowia serwera API bez sprawdzania bazy danych i MonoriseCore.",
    auth: false,
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Health",
    dataSchema: Health,
    responseSchemaName: "HealthResponse",
    responseDescription: "Usługa działa.",
    errors: {
      500: ["INTERNAL_ERROR"],
    },
  },
  getMe: {
    method: "GET",
    path: `${API_PREFIX}/me`,
    operationId: "getMe",
    tag: "Session",
    summary: "Zalogowana osoba, firma i możliwości w KivoTasks",
    description:
      "Zwraca profil osoby i firmy pobrany z MonoriseCore (`GET /core/v1/me`) oraz pole `capabilities` wyliczone " +
      "z migawki uprawnień produktu `kivotasks`. Dostępne wyłącznie przez sesję BFF przeglądarki (ciasteczko); " +
      "wywołania z tokenem Bearer otrzymują `403 PERMISSION_DENIED`, bo profil osoby i firmy pobierają bezpośrednio z Core API.",
    auth: "session",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Me",
    dataSchema: Me,
    responseSchemaName: "MeResponse",
    responseDescription: "Profil zalogowanej osoby, firma i możliwości w interfejsie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Zespoły ───────────────────────────────────────────────────────────────

  listTeams: {
    method: "GET",
    path: `${API_PREFIX}/teams`,
    operationId: "listTeams",
    tag: "Teams",
    summary: "Lista dostępnych zespołów",
    description:
      "Zwraca zespoły, dla których zalogowana osoba ma uprawnienie `kivotasks.issues.read` albo `kivotasks.teams.manage`. " +
      "W sesji przeglądarki odświeża buforowane nazwy z jednostek Core w jednym wywołaniu best-effort.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "TeamsList",
    dataSchema: TeamsList,
    responseSchemaName: "TeamsListResponse",
    responseDescription: "Lista dostępnych zespołów.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createTeam: {
    method: "POST",
    path: `${API_PREFIX}/teams`,
    operationId: "createTeam",
    tag: "Teams",
    summary: "Utworzenie zespołu z jednostki organizacyjnej Core",
    description:
      "Zamienia aktywną jednostkę organizacyjną z MonoriseCore w zespół KivoTasks z krótkim kluczem (2-5 wielkich liter) " +
      "oraz domyślnym zestawem 6 statusów obiegu. Wymaga `kivotasks.teams.manage` w zakresie całej firmy (`ORGANIZATION`) " +
      "oraz sesji przeglądarki BFF.",
    auth: "session",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateTeamInput",
    requestBodySchema: CreateTeamInput,
    requestBodyRequired: true,
    requestBodyDescription: "Identyfikator aktywnej jednostki Core oraz krótki klucz zespołu.",
    dataSchemaName: "Team",
    dataSchema: Team,
    responseSchemaName: "TeamResponse",
    responseDescription: "Utworzony zespół.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listTeamCandidates: {
    method: "GET",
    path: `${API_PREFIX}/teams/candidates`,
    operationId: "listTeamCandidates",
    tag: "Teams",
    summary: "Aktywne jednostki Core, które nie są jeszcze zespołami",
    description:
      "Pobiera aktywne jednostki organizacyjne firmy z MonoriseCore i odfiltrowuje te, które są już zespołami KivoTasks. " +
      "Wymaga `kivotasks.teams.manage` w zakresie całej firmy (`ORGANIZATION`) oraz sesji przeglądarki BFF.",
    auth: "session",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "TeamCandidatesList",
    dataSchema: TeamCandidatesList,
    responseSchemaName: "TeamCandidatesListResponse",
    responseDescription: "Lista kandydatów na zespoły.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeam: {
    method: "PATCH",
    path: `${API_PREFIX}/teams/{teamId}`,
    operationId: "updateTeam",
    tag: "Teams",
    summary: "Zmiana klucza zespołu",
    description:
      "Zmienia krótki klucz zespołu (`kivotasks.teams.manage` dla zespołu). Identyfikatory zadań zmieniają się razem z kluczem. " +
      "Zespoły spoza zasięgu odczytu zwracają `404 NOT_FOUND` przed `403`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamInput",
    requestBodySchema: UpdateTeamInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nowy unikalny klucz zespołu (2-5 wielkich liter A-Z).",
    dataSchemaName: "Team",
    dataSchema: Team,
    responseSchemaName: "TeamResponse",
    responseDescription: "Zaktualizowany zespół.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listTeamMembers: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/members`,
    operationId: "listTeamMembers",
    tag: "Teams",
    summary: "Członkowie zespołu z aktywnym kontem",
    description:
      "Zwraca członków jednostki Core przypisanych do zespołu, którzy mają aktywne konto Monorise " +
      "(`listProductDirectoryUnitMembers` i `listProductDirectoryEmployees` przez token maszynowy Core), " +
      "wraz z bieżącą albo nadchodzącą (w ciągu 14 dni) nieobecnością z HiraHR (bez rodzaju nieobecności).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamMembersList",
    dataSchema: TeamMembersList,
    responseSchemaName: "TeamMembersListResponse",
    responseDescription: "Lista członków zespołu z kontem.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Statusy obiegu ────────────────────────────────────────────────────────

  listWorkflowStates: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/states`,
    operationId: "listWorkflowStates",
    tag: "States",
    summary: "Statusy obiegu zadań zespołu",
    description: "Zwraca aktywne statusy obiegu zespołu posortowane według pola `position`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "WorkflowStatesList",
    dataSchema: WorkflowStatesList,
    responseSchemaName: "WorkflowStatesListResponse",
    responseDescription: "Lista statusów obiegu zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createWorkflowState: {
    method: "POST",
    path: `${API_PREFIX}/teams/{teamId}/states`,
    operationId: "createWorkflowState",
    tag: "States",
    summary: "Dodanie statusu obiegu zespołu",
    description: "Tworzy nowy status w zespole (`kivotasks.teams.manage` dla zespołu).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "CreateWorkflowStateInput",
    requestBodySchema: CreateWorkflowStateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa, kategoria, token koloru i opcjonalna pozycja nowego statusu.",
    dataSchemaName: "WorkflowState",
    dataSchema: WorkflowState,
    responseSchemaName: "WorkflowStateResponse",
    responseDescription: "Utworzony status obiegu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateWorkflowState: {
    method: "PATCH",
    path: `${API_PREFIX}/teams/{teamId}/states/{stateId}`,
    operationId: "updateWorkflowState",
    tag: "States",
    summary: "Edycja statusu obiegu zespołu",
    description:
      "Aktualizuje nazwę, kategorię, kolor lub pozycję statusu (`kivotasks.teams.manage`). " +
      "Zmiana kategorii ostatniego statusu w kategorii `BACKLOG`/`UNSTARTED` kończy się `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM, STATE_ID_PARAM],
    requestBodySchemaName: "UpdateWorkflowStateInput",
    requestBodySchema: UpdateWorkflowStateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola statusu do zaktualizowania.",
    dataSchemaName: "WorkflowState",
    dataSchema: WorkflowState,
    responseSchemaName: "WorkflowStateResponse",
    responseDescription: "Zaktualizowany status obiegu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteWorkflowState: {
    method: "DELETE",
    path: `${API_PREFIX}/teams/{teamId}/states/{stateId}`,
    operationId: "deleteWorkflowState",
    tag: "States",
    summary: "Usunięcie statusu obiegu zespołu",
    description:
      "Usuwa status obiegu (`kivotasks.teams.manage`). Zwraca `409 CONFLICT`, gdy aktywne zadania używają tego statusu " +
      "albo gdy jest to ostatni status zespołu w kategorii `BACKLOG` lub `UNSTARTED`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [TEAM_ID_PARAM, STATE_ID_PARAM],
    responseDescription: "Status został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Etykiety ──────────────────────────────────────────────────────────────

  listLabels: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/labels`,
    operationId: "listLabels",
    tag: "Labels",
    summary: "Etykiety zespołu",
    description: "Zwraca aktywne etykiety należące do zespołu.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "LabelsList",
    dataSchema: LabelsList,
    responseSchemaName: "LabelsListResponse",
    responseDescription: "Lista etykiet zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createLabel: {
    method: "POST",
    path: `${API_PREFIX}/teams/{teamId}/labels`,
    operationId: "createLabel",
    tag: "Labels",
    summary: "Utworzenie etykiety zespołu",
    description:
      "Tworzy nową etykietę w zespole (`kivotasks.teams.manage`). Nazwa jest unikalna w zespole bez rozróżniania wielkości liter.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "CreateLabelInput",
    requestBodySchema: CreateLabelInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa (1-40 znaków) i token koloru etykiety.",
    dataSchemaName: "Label",
    dataSchema: Label,
    responseSchemaName: "LabelResponse",
    responseDescription: "Utworzona etykieta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateLabel: {
    method: "PATCH",
    path: `${API_PREFIX}/teams/{teamId}/labels/{labelId}`,
    operationId: "updateLabel",
    tag: "Labels",
    summary: "Edycja etykiety zespołu",
    description: "Zmienia nazwę lub kolor etykiety (`kivotasks.teams.manage`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM, LABEL_ID_PARAM],
    requestBodySchemaName: "UpdateLabelInput",
    requestBodySchema: UpdateLabelInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola etykiety do zaktualizowania.",
    dataSchemaName: "Label",
    dataSchema: Label,
    responseSchemaName: "LabelResponse",
    responseDescription: "Zaktualizowana etykieta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteLabel: {
    method: "DELETE",
    path: `${API_PREFIX}/teams/{teamId}/labels/{labelId}`,
    operationId: "deleteLabel",
    tag: "Labels",
    summary: "Usunięcie etykiety zespołu",
    description: "Usuwa etykietę z zespołu i odpina ją od zadań (`kivotasks.teams.manage`).",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [TEAM_ID_PARAM, LABEL_ID_PARAM],
    responseDescription: "Etykieta została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Zadania i relacje ─────────────────────────────────────────────────────

  listIssues: {
    method: "GET",
    path: `${API_PREFIX}/issues`,
    operationId: "listIssues",
    tag: "Issues",
    summary: "Lista zadań z filtrami, sortowaniem i stronicowaniem kursorowym",
    description:
      "Zwraca stronę zadań z dostępnych zespołów (`kivotasks.issues.read` lub `issues.write`) albo własnych zgłoszeń triage " +
      "(`requester=me`, z redakcją pól dla zespołów bez uprawnień). Domyślnie ukrywa zadania ze statusami kategorii `TRIAGE` " +
      "(chyba że podano `triage=true`, `requester=me`, `stateId` lub `stateCategory=TRIAGE`) oraz `COMPLETED`/`CANCELED` " +
      "(chyba że podano `includeCompleted=true`, `stateId` lub odpowiadające `stateCategory`) oraz zadania z archiwum " +
      "(`archived=include` dołącza je, `archived=only` zwraca tylko je, także zamknięte). " +
      "Dla `triage=true` sortuje od najstarszego (`created_at ASC, id ASC`). Stronicowanie kursorowe przez `limit` (1-100) i `meta.nextCursor`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "teamId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze zespołu (UUID).",
        schema: UuidSchema,
      },
      {
        name: "stateId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze statusu obiegu (UUID).",
        schema: UuidSchema,
      },
      {
        name: "stateCategory",
        in: "query",
        required: false,
        description:
          "Filtr po kategorii statusu (`TRIAGE`, `BACKLOG`, `UNSTARTED`, `STARTED`, `COMPLETED`, `CANCELED`).",
        schema: WorkflowStateCategory,
      },
      {
        name: "assignee",
        in: "query",
        required: false,
        description: "Filtr przypisania: `me`, `none` albo UUID konta osoby.",
        schema: AssigneeFilter,
      },
      {
        name: "labelId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze etykiety (UUID).",
        schema: UuidSchema,
      },
      {
        name: "priority",
        in: "query",
        required: false,
        description: "Filtr po priorytecie (0 brak, 1 pilny, 2 wysoki, 3 średni, 4 niski).",
        schema: IssuePriority,
      },
      {
        name: "parentId",
        in: "query",
        required: false,
        description: "Filtr po zadaniu nadrzędnym (`none` dla zadań głównych albo UUID rodzica).",
        schema: ParentFilter,
      },
      {
        name: "projectId",
        in: "query",
        required: false,
        description: "Filtr po projekcie (`none` dla zadań bez projektu albo UUID projektu).",
        schema: ProjectFilter,
      },
      {
        name: "projectMilestoneId",
        in: "query",
        required: false,
        description: "Filtr po kamieniu milowym (`none` dla zadań bez kamienia albo UUID kamienia milowego).",
        schema: ProjectMilestoneFilter,
      },
      {
        name: "cycleId",
        in: "query",
        required: false,
        description: "Filtr po cyklu zespołu (`none` dla zadań bez cyklu albo UUID cyklu).",
        schema: CycleFilter,
      },
      {
        name: "triage",
        in: "query",
        required: false,
        description:
          "Kolejka triage (`true`): tylko zadania w statusie kategorii `TRIAGE` z widocznych zespołów, od najstarszego.",
        schema: BooleanStringParamSchema,
      },
      {
        name: "requester",
        in: "query",
        required: false,
        description:
          "Własne zgłoszenia triage (`me`): zgłoszenia zalogowanej osoby w aktywnych zespołach (z redakcją dla niewidocznych zespołów).",
        schema: z.literal("me"),
      },
      {
        name: "q",
        in: "query",
        required: false,
        description: "Fraza wyszukiwania pełnotekstowego lub dokładny identyfikator zadania (np. `MAG-12`).",
        schema: QueryTextSchema,
      },
      {
        name: "includeCompleted",
        in: "query",
        required: false,
        description:
          "Czy dołączyć zadania ze statusami `COMPLETED` i `CANCELED` (`true` albo `false`, domyślnie `false`).",
        schema: BooleanStringParamSchema,
      },
      {
        name: "archived",
        in: "query",
        required: false,
        description:
          "Zadania z archiwum: `include` dołącza je do wyników, `only` zwraca tylko je (razem z zamkniętymi i anulowanymi). " +
          "Bez parametru lista pomija zadania z archiwum.",
        schema: IssueArchivedFilter,
      },
      {
        name: "sla",
        in: "query",
        required: false,
        description:
          "Zadania według SLA (etap 4e): `active` (z SLA), `at_risk` (otwarte po 80% czasu, przed terminem) albo " +
          "`breached` (przekroczone, otwarte albo zamknięte po terminie).",
        schema: IssueSlaFilter,
      },
      {
        name: "sort",
        in: "query",
        required: false,
        description:
          "Sortowanie wyników: `priority`, `updated` (domyślnie), `created`, `dueDate`, `manual` albo `sla` " +
          "(najbliższy termin SLA najpierw, zadania bez SLA na końcu).",
        schema: IssueSort,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: "Liczba zadań na stronie (1-100, domyślnie 50).",
        schema: PageLimit,
      },
      {
        name: "cursor",
        in: "query",
        required: false,
        description: "Nieprzezroczysty kursor następnej strony z pola `meta.nextCursor`.",
        schema: PageCursor,
      },
    ],
    dataSchemaName: "IssueList",
    dataSchema: IssueList,
    responseSchemaName: "IssueListResponse",
    responseDescription: "Strona listy zadań oraz kursor `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIssue: {
    method: "POST",
    path: `${API_PREFIX}/issues`,
    operationId: "createIssue",
    tag: "Issues",
    summary: "Utworzenie zadania lub zgłoszenia do triage",
    description:
      "Tworzy zadanie w zespole z atomowo przydzielonym numerem (`KEY-number`). Wymaga `kivotasks.issues.write` dla zespołu " +
      "(zespoły spoza zasięgu odczytu zwracają `404 NOT_FOUND` przed `403`). Gdy osoba ma `issues.write` w innym zespole, " +
      "a zespół docelowy ma włączony triage, tworzy zgłoszenie w statusie `TRIAGE` (tylko `teamId`, `title`, `description`, `priority`, " +
      "limit 30 zgłoszeń na godzinę, widok zgłaszającego).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateIssueInput",
    requestBodySchema: CreateIssueInput,
    requestBodyRequired: true,
    requestBodyDescription: "Dane nowego zadania lub zgłoszenia do triage.",
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Utworzone zadanie ze szczegółami.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      429: ["RATE_LIMITED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getIssue: {
    method: "GET",
    path: `${API_PREFIX}/issues/{issueId}`,
    operationId: "getIssue",
    tag: "Issues",
    summary: "Szczegóły zadania po UUID lub identyfikatorze",
    description:
      "Pobiera zadanie po UUID albo identyfikatorze (np. `MAG-12`, bez rozróżniania wielkości liter). " +
      "Dołącza etykiety, skrót zadania nadrzędnego, podzadania oraz relacje w obie strony (`BLOCKED_BY` jako odwrotny widok `BLOCKS`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "issueId",
        in: "path",
        required: true,
        description:
          "UUID zadania albo identyfikator zespołu z numerem (np. `MAG-12`, bez rozróżniania wielkości liter).",
        schema: IssueIdOrIdentifierSchema,
      },
    ],
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Szczegóły zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateIssue: {
    method: "PATCH",
    path: `${API_PREFIX}/issues/{issueId}`,
    operationId: "updateIssue",
    tag: "Issues",
    summary: "Częściowa aktualizacja zadania",
    description:
      "Aktualizuje wybrane pola zadania oraz kolejność `sortOrder` (`kivotasks.issues.write` dla zespołu). " +
      "Automatycznie ustawia albo czyści `startedAt`, `completedAt` i `canceledAt` przy zmianie kategorii statusu. " +
      "Przenoszenie zadania między zespołami zwraca `422 VALIDATION_FAILED`, a cykl w hierarchii `parentId` zwraca `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "UpdateIssueInput",
    requestBodySchema: UpdateIssueInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola zadania do aktualizacji.",
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Zaktualizowane zadanie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIssue: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}`,
    operationId: "deleteIssue",
    tag: "Issues",
    summary: "Miękkie usunięcie zadania",
    description: "Ustawia `deletedAt` na zadaniu, ukrywając je z list i wyszukiwania (`kivotasks.issues.write`).",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM],
    responseDescription: "Zadanie zostało oznaczone jako usunięte.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIssueRelation: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/relations`,
    operationId: "createIssueRelation",
    tag: "Issues",
    summary: "Dodanie relacji między zadaniami",
    description:
      "Tworzy relację (`BLOCKS`, `BLOCKED_BY`, `RELATED`, `DUPLICATE`) między dwoma zadaniami w obrębie firmy. " +
      "Dla relacji między zespołami wymaga `kivotasks.issues.write` obejmującego oba zespoły.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "CreateIssueRelationInput",
    requestBodySchema: CreateIssueRelationInput,
    requestBodyRequired: true,
    requestBodyDescription: "Powiązane zadanie i typ relacji.",
    dataSchemaName: "IssueRelationView",
    dataSchema: IssueRelationView,
    responseSchemaName: "IssueRelationViewResponse",
    responseDescription: "Utworzona relacja z perspektywy wskazanego zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIssueRelation: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}/relations/{relationId}`,
    operationId: "deleteIssueRelation",
    tag: "Issues",
    summary: "Usunięcie relacji między zadaniami",
    description: "Usuwa relację między zadaniami. Wymaga `kivotasks.issues.write` dla obu zespołów objętych relacją.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM, RELATION_ID_PARAM],
    responseDescription: "Relacja została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Komentarze, reakcje, aktywność i obserwowanie ─────────────────────────

  listIssueComments: {
    method: "GET",
    path: `${API_PREFIX}/issues/{issueId}/comments`,
    operationId: "listIssueComments",
    tag: "Comments",
    summary: "Lista komentarzy w zadaniu",
    description:
      "Zwraca komentarze zadania w kolejności chronologicznej (od najstarszego do najnowszego) ze stronicowaniem kursorowym. " +
      "Komentarze usunięte miękko mają `deleted: true` oraz `body: null`. Dostępne dla każdej osoby widzącej zadanie (w tym roli Gość).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [ISSUE_UUID_PARAM, PAGE_LIMIT_PARAM, PAGE_CURSOR_PARAM],
    dataSchemaName: "IssueCommentList",
    dataSchema: IssueCommentList,
    responseSchemaName: "IssueCommentListResponse",
    responseDescription: "Strona listy komentarzy zadania oraz `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIssueComment: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/comments`,
    operationId: "createIssueComment",
    tag: "Comments",
    summary: "Dodanie komentarza do zadania",
    description:
      "Dodaje komentarz Markdown (1-10 000 znaków) do zadania. Dostępne dla każdej osoby widzącej zadanie (`issues.read` lub `issues.write`). " +
      "Wzmianki `@[Imię Nazwisko](accountId)` są zapisywane wyłącznie dla aktywnych członków zespołu z kontem w Core; " +
      "autor oraz osoby wspomniane zostają obserwującymi zadania, a wpisy w skrzynce (`MENTIONED` / `COMMENTED`, bez duplikatów i bez sprawcy) powstają w tej samej transakcji.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "CreateIssueCommentInput",
    requestBodySchema: CreateIssueCommentInput,
    requestBodyRequired: true,
    requestBodyDescription: "Treść komentarza w formacie Markdown.",
    dataSchemaName: "IssueComment",
    dataSchema: IssueComment,
    responseSchemaName: "IssueCommentResponse",
    responseDescription: "Utworzony komentarz.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateIssueComment: {
    method: "PATCH",
    path: `${API_PREFIX}/issues/{issueId}/comments/{commentId}`,
    operationId: "updateIssueComment",
    tag: "Comments",
    summary: "Edycja własnego komentarza",
    description:
      "Zmienia treść komentarza i ustawia `editedAt`. Dozwolone wyłącznie dla autora komentarza; " +
      "zadania spoza zasięgu odczytu zwracają `404 NOT_FOUND` przed `403`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM, COMMENT_ID_PARAM],
    requestBodySchemaName: "UpdateIssueCommentInput",
    requestBodySchema: UpdateIssueCommentInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nowa treść komentarza w formacie Markdown.",
    dataSchemaName: "IssueComment",
    dataSchema: IssueComment,
    responseSchemaName: "IssueCommentResponse",
    responseDescription: "Zaktualizowany komentarz.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIssueComment: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}/comments/{commentId}`,
    operationId: "deleteIssueComment",
    tag: "Comments",
    summary: "Miękkie usunięcie komentarza",
    description:
      "Oznacza komentarz jako usunięty (`deletedAt`), ukrywając jego treść. " +
      "Własny komentarz może usunąć autor, a cudzy osoba z `kivotasks.teams.manage` na zespole zadania.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM, COMMENT_ID_PARAM],
    responseDescription: "Komentarz został oznaczony jako usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  addCommentReaction: {
    method: "PUT",
    path: `${API_PREFIX}/issues/{issueId}/comments/{commentId}/reactions/{emoji}`,
    operationId: "addCommentReaction",
    tag: "Comments",
    summary: "Dodanie reakcji emoji do komentarza",
    description:
      "Idempotentnie dodaje reakcję ze stałego zestawu (👍, ❤️, 🎉, 😄, 👀, 🚀) do aktywnego komentarza. " +
      "Dostępne dla każdej osoby widzącej zadanie (w tym roli Gość).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM, COMMENT_ID_PARAM, REACTION_EMOJI_PARAM],
    dataSchemaName: "CommentReactionsResult",
    dataSchema: CommentReactionsResult,
    responseSchemaName: "CommentReactionsResultResponse",
    responseDescription: "Aktualne podsumowanie reakcji komentarza.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  removeCommentReaction: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}/comments/{commentId}/reactions/{emoji}`,
    operationId: "removeCommentReaction",
    tag: "Comments",
    summary: "Usunięcie własnej reakcji emoji z komentarza",
    description: "Idempotentnie usuwa reakcję zalogowanej osoby z komentarza.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM, COMMENT_ID_PARAM, REACTION_EMOJI_PARAM],
    responseDescription: "Reakcja została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listIssueActivity: {
    method: "GET",
    path: `${API_PREFIX}/issues/{issueId}/activity`,
    operationId: "listIssueActivity",
    tag: "Issues",
    summary: "Strumień aktywności zadania (historia zmian i komentarze)",
    description:
      "Zwraca zdarzenia historii zadania oraz komentarze połączone chronologicznie (od najstarszego do najnowszego) " +
      "ze stronicowaniem kursorowym (`limit`, `cursor`, `meta.nextCursor`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [ISSUE_UUID_PARAM, PAGE_LIMIT_PARAM, PAGE_CURSOR_PARAM],
    dataSchemaName: "IssueActivityList",
    dataSchema: IssueActivityList,
    responseSchemaName: "IssueActivityListResponse",
    responseDescription: "Strona strumienia aktywności zadania oraz `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  subscribeIssue: {
    method: "PUT",
    path: `${API_PREFIX}/issues/{issueId}/subscription`,
    operationId: "subscribeIssue",
    tag: "Issues",
    summary: "Rozpoczęcie obserwowania zadania",
    description:
      "Idempotentnie dodaje zalogowaną osobę do obserwujących zadanie. Dostępne dla każdej osoby widzącej zadanie.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    dataSchemaName: "IssueSubscription",
    dataSchema: IssueSubscription,
    responseSchemaName: "IssueSubscriptionResponse",
    responseDescription: "Stan obserwowania zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  unsubscribeIssue: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}/subscription`,
    operationId: "unsubscribeIssue",
    tag: "Issues",
    summary: "Zakończenie obserwowania zadania",
    description: "Idempotentnie usuwa zalogowaną osobę z obserwujących zadanie.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM],
    responseDescription: "Obserwowanie zadania zostało wyłączone.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Skrzynka powiadomień ──────────────────────────────────────────────────

  listInboxItems: {
    method: "GET",
    path: `${API_PREFIX}/inbox`,
    operationId: "listInboxItems",
    tag: "Inbox",
    summary: "Lista powiadomień w skrzynce zalogowanej osoby",
    description:
      "Zwraca niezarchiwizowane powiadomienia zalogowanej osoby od najnowszych ze stronicowaniem kursorowym. " +
      "Parametr `filter=unread` zwraca wyłącznie nieprzeczytane, a `filter=all` (domyślny) wszystkie niezarchiwizowane.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "filter",
        in: "query",
        required: false,
        description: "Zakres wpisów: `unread` (nieprzeczytane) albo `all` (wszystkie niezarchiwizowane, domyślnie).",
        schema: InboxFilter,
      },
      PAGE_LIMIT_PARAM,
      PAGE_CURSOR_PARAM,
    ],
    dataSchemaName: "InboxItemList",
    dataSchema: InboxItemList,
    responseSchemaName: "InboxItemListResponse",
    responseDescription: "Strona listy powiadomień w skrzynce oraz `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getInboxUnreadCount: {
    method: "GET",
    path: `${API_PREFIX}/inbox/unread-count`,
    operationId: "getInboxUnreadCount",
    tag: "Inbox",
    summary: "Liczba nieprzeczytanych powiadomień w skrzynce",
    description: "Zwraca liczbę nieprzeczytanych i niezarchiwizowanych powiadomień zalogowanej osoby.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "InboxUnreadCount",
    dataSchema: InboxUnreadCount,
    responseSchemaName: "InboxUnreadCountResponse",
    responseDescription: "Liczba nieprzeczytanych wpisów w skrzynce.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateInboxItem: {
    method: "PATCH",
    path: `${API_PREFIX}/inbox/{itemId}`,
    operationId: "updateInboxItem",
    tag: "Inbox",
    summary: "Oznaczenie wpisu skrzynki jako przeczytany, nieprzeczytany lub zarchiwizowany",
    description:
      "Aktualizuje stan odczytu (`read`) lub archiwizacji (`archived`) własnego wpisu w skrzynce. " +
      "Wpisy należące do innych osób zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INBOX_ITEM_ID_PARAM],
    requestBodySchemaName: "UpdateInboxItemInput",
    requestBodySchema: UpdateInboxItemInput,
    requestBodyRequired: true,
    requestBodyDescription: "Docelowy stan `read` i/lub `archived`.",
    dataSchemaName: "InboxItem",
    dataSchema: InboxItem,
    responseSchemaName: "InboxItemResponse",
    responseDescription: "Zaktualizowany wpis w skrzynce.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  markAllInboxRead: {
    method: "POST",
    path: `${API_PREFIX}/inbox/read-all`,
    operationId: "markAllInboxRead",
    tag: "Inbox",
    summary: "Oznaczenie wszystkich powiadomień jako przeczytane",
    description:
      "Oznacza wszystkie nieprzeczytane, niezarchiwizowane powiadomienia zalogowanej osoby jako przeczytane.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "InboxReadAllResult",
    dataSchema: InboxReadAllResult,
    responseSchemaName: "InboxReadAllResultResponse",
    responseDescription: "Liczba oznaczonych powiadomień.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Wyszukiwanie ──────────────────────────────────────────────────────────

  searchIssues: {
    method: "GET",
    path: `${API_PREFIX}/search`,
    operationId: "searchIssues",
    tag: "Search",
    summary: "Wyszukiwanie zadań w dostępnych zespołach",
    description:
      "Zwraca do 20 zadań z zespołów objętych `kivotasks.issues.read`. Dokładne dopasowanie identyfikatora " +
      "(np. `MAG-12`) zawsze trafia na pierwsze miejsce, a za nim dopasowania pełnotekstowe z wagą tytułu przed opisem.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "q",
        in: "query",
        required: false,
        description: "Zapytanie wyszukiwania (identyfikator np. `MAG-12` albo słowa kluczowe z tytułu i opisu).",
        schema: QueryTextSchema,
      },
    ],
    dataSchemaName: "SearchIssuesResult",
    dataSchema: SearchIssuesResult,
    responseSchemaName: "SearchIssuesResultResponse",
    responseDescription: "Do 20 dopasowanych zadań.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Załączniki i limit miejsca firmy (etap 2b) ────────────────────────────

  listIssueAttachments: {
    method: "GET",
    path: `${API_PREFIX}/issues/{issueId}/attachments`,
    operationId: "listIssueAttachments",
    tag: "Attachments",
    summary: "Lista załączników zadania",
    description:
      "Zwraca aktywne załączniki zadania od najnowszych ze stronicowaniem kursorowym (`limit`, `cursor`, `meta.nextCursor`). " +
      "Wymaga prawa odczytu zadania (zadania spoza zasięgu odczytu zwracają `404 NOT_FOUND`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [ISSUE_UUID_PARAM, PAGE_LIMIT_PARAM, PAGE_CURSOR_PARAM],
    dataSchemaName: "IssueAttachmentList",
    dataSchema: IssueAttachmentList,
    responseSchemaName: "IssueAttachmentListResponse",
    responseDescription: "Strona listy załączników zadania oraz `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  uploadIssueAttachment: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/attachments`,
    operationId: "uploadIssueAttachment",
    tag: "Attachments",
    summary: "Wysłanie załącznika do zadania",
    description:
      "Przyjmuje dokładnie jeden plik w polu `file` (`multipart/form-data`), rozpoznaje typ MIME wyłącznie po bajtach " +
      "magicznych (PNG, JPEG, GIF, WebP; pozostałe jako `application/octet-stream`), sprawdza limit rozmiaru pliku (`413`) " +
      "oraz limit miejsca firmy (`409`) i zapisuje zdarzenie `ATTACHMENT_ADDED`. Wymaga `kivotasks.issues.write` na zespole zadania.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodyContentType: "multipart/form-data",
    requestBodyRawSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: {
          type: "string",
          contentMediaType: "application/octet-stream",
          description: "Plik do załączenia (maksymalny rozmiar określony przez serwer).",
        },
      },
    },
    requestBodyRequired: true,
    requestBodyDescription: "Formularz `multipart/form-data` zawierający dokładnie jedną część `file`.",
    dataSchemaName: "IssueAttachment",
    dataSchema: IssueAttachment,
    responseSchemaName: "IssueAttachmentResponse",
    responseDescription: "Zapisane metadane załącznika.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["STORAGE_QUOTA_EXCEEDED"],
      413: ["PAYLOAD_TOO_LARGE"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getAttachment: {
    method: "GET",
    path: `${API_PREFIX}/attachments/{attachmentId}`,
    operationId: "getAttachment",
    tag: "Attachments",
    summary: "Metadane załącznika",
    description:
      "Zwraca metadane aktywnego załącznika, jeśli zalogowana osoba ma prawo odczytu powiązanego zadania. " +
      "Usunięte załączniki oraz załączniki z niedostępnych lub usuniętych zadań zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ATTACHMENT_ID_PARAM],
    dataSchemaName: "IssueAttachment",
    dataSchema: IssueAttachment,
    responseSchemaName: "IssueAttachmentResponse",
    responseDescription: "Metadane załącznika.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getAttachmentContent: {
    method: "GET",
    path: `${API_PREFIX}/attachments/{attachmentId}/content`,
    operationId: "getAttachmentContent",
    tag: "Attachments",
    summary: "Pobranie zawartości załącznika",
    description:
      "Strumieniuje bajty załącznika z magazynu po sprawdzeniu dostępu do zadania przy każdym żądaniu. " +
      "Ustawia nagłówki `Content-Disposition` (`inline` wyłącznie dla PNG/JPEG/GIF/WebP), `X-Content-Type-Options: nosniff`, " +
      "`Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, " +
      "`Cache-Control: private, no-cache` oraz `ETag` (z obsługą `If-None-Match` -> `304`).",
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: [ATTACHMENT_ID_PARAM],
    binaryResponse: {
      contentTypes: ["application/octet-stream", "image/png", "image/jpeg", "image/gif", "image/webp"],
      notModifiedDescription: "Zawartość załącznika nie zmieniła się (zgodny nagłówek If-None-Match).",
    },
    responseDescription: "Strumień bajtów załącznika.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteAttachment: {
    method: "DELETE",
    path: `${API_PREFIX}/attachments/{attachmentId}`,
    operationId: "deleteAttachment",
    tag: "Attachments",
    summary: "Usunięcie załącznika",
    description:
      "Miękko usuwa załącznik (`deletedAt`), zapisuje zdarzenie `ATTACHMENT_REMOVED` w tej samej transakcji i usuwa " +
      "obiekt z magazynu po zatwierdzeniu. Dozwolone dla osoby, która wysłała plik (jeśli nadal ma `kivotasks.issues.write` " +
      "na zespole), albo osoby z `kivotasks.teams.manage` na zespole zadania.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ATTACHMENT_ID_PARAM],
    responseDescription: "Załącznik został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getStorageUsage: {
    method: "GET",
    path: `${API_PREFIX}/storage`,
    operationId: "getStorageUsage",
    tag: "Attachments",
    summary: "Zużycie miejsca na załączniki firmy",
    description:
      "Zwraca bieżące zużycie miejsca na aktywne załączniki w firmie zalogowanej osoby, limit firmy, limit pojedynczego pliku " +
      "oraz stan (`OK`, `WARNING` od 80%, `FULL` od 100%). Wymaga wyłącznie dostępu do produktu KivoTasks.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "StorageUsage",
    dataSchema: StorageUsage,
    responseSchemaName: "StorageUsageResponse",
    responseDescription: "Bieżące zużycie miejsca na załączniki firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Kalendarz dni wolnych firmy ───────────────────────────────────────────

  getCompanyDaysOff: {
    method: "GET",
    path: `${API_PREFIX}/calendar/days-off`,
    operationId: "getCompanyDaysOff",
    tag: "Calendar",
    summary: "Dni wolne firmy w roku",
    description:
      "Kalendarz dni wolnych firmy z MonoriseCore (ADR-0107): polskie święta ustawowe (`STATUTORY`) i dni wolne " +
      "wyznaczone przez firmę (`COMPANY_DAY_OFF`) z nazwami, posortowane według daty. Dostępne dla każdej zalogowanej " +
      "osoby w firmie z dostępem do KivoTasks. Gdy Core nie odpowiada, zwraca `503`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "year",
        in: "query",
        required: true,
        description: "Rok kalendarzowy (2000-2100).",
        schema: z.number().int().min(2000).max(2100),
      },
    ],
    dataSchemaName: "CompanyDaysOff",
    dataSchema: CompanyDaysOff,
    responseSchemaName: "CompanyDaysOffResponse",
    responseDescription: "Dni wolne firmy posortowane według daty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Projekty, członkowie, kamienie milowe i aktualizacje ──────────────────

  listProjects: {
    method: "GET",
    path: `${API_PREFIX}/projects`,
    operationId: "listProjects",
    tag: "Projects",
    summary: "Lista widocznych projektów",
    description:
      "Zwraca projekty, do których zalogowana osoba ma wgląd (`kivotasks.issues.read` albo `kivotasks.issues.write` " +
      "na co najmniej jednym z zespołów projektu), posortowane według `sortOrder`, a następnie nazwy. " +
      "Zarchiwizowane projekty są ukryte, chyba że podano `includeArchived=true`. Przy `includeMilestones=true` " +
      "każdy projekt zawiera pole `milestones` z kamieniami milowymi posortowanymi według `sortOrder`. Postęp liczy się po wszystkich " +
      "nieusuniętych zadaniach projektu.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "status",
        in: "query",
        required: false,
        description: "Filtr po statusie projektu.",
        schema: ProjectStatus,
      },
      {
        name: "teamId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze zespołu należącego do projektu (UUID).",
        schema: UuidSchema,
      },
      {
        name: "includeArchived",
        in: "query",
        required: false,
        description: "Czy dołączyć zarchiwizowane projekty (`true` albo `false`, domyślnie `false`).",
        schema: BooleanStringParamSchema,
      },
      {
        name: "includeMilestones",
        in: "query",
        required: false,
        description: "Czy dołączyć listę kamieni milowych projektów (`true` albo `false`, domyślnie `false`).",
        schema: BooleanStringParamSchema,
      },
      {
        name: "sharedWithMe",
        in: "query",
        required: false,
        description:
          "Gdy `true`, zwraca wyłącznie projekty udostępnione osobie jako Gość (`viewerAccess: GUEST`, ADR-0109).",
        schema: BooleanStringParamSchema,
      },
    ],
    dataSchemaName: "ProjectsList",
    dataSchema: ProjectsList,
    responseSchemaName: "ProjectsListResponse",
    responseDescription: "Lista widocznych projektów z postępem.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createProject: {
    method: "POST",
    path: `${API_PREFIX}/projects`,
    operationId: "createProject",
    tag: "Projects",
    summary: "Utworzenie projektu",
    description:
      "Tworzy projekt obejmujący co najmniej jeden aktywny zespół. Wymaga `kivotasks.projects.manage` obejmującego " +
      "każdy z wybranych zespołów. Osoba prowadząca i członkowie muszą należeć do co najmniej jednego z zespołów " +
      "projektu; osoba prowadząca jest dodawana do członków automatycznie.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateProjectInput",
    requestBodySchema: CreateProjectInput,
    requestBodyRequired: true,
    requestBodyDescription: "Dane nowego projektu.",
    dataSchemaName: "ProjectDetail",
    dataSchema: ProjectDetail,
    responseSchemaName: "ProjectDetailResponse",
    responseDescription: "Utworzony projekt ze szczegółami.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getProject: {
    method: "GET",
    path: `${API_PREFIX}/projects/{projectId}`,
    operationId: "getProject",
    tag: "Projects",
    summary: "Szczegóły projektu",
    description:
      "Zwraca szczegóły projektu (w tym zarchiwizowanego), jego zespoły, członków, kamienie milowe z postępem " +
      "oraz najnowszą nieusuniętą aktualizację. Projekty spoza zasięgu odczytu zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    dataSchemaName: "ProjectDetail",
    dataSchema: ProjectDetail,
    responseSchemaName: "ProjectDetailResponse",
    responseDescription: "Szczegóły projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateProject: {
    method: "PATCH",
    path: `${API_PREFIX}/projects/{projectId}`,
    operationId: "updateProject",
    tag: "Projects",
    summary: "Aktualizacja projektu",
    description:
      "Edytuje właściwości projektu (osoba prowadząca albo `kivotasks.projects.manage` na wszystkich zespołach projektu), " +
      "listę zespołów lub archiwizację (wyłącznie `kivotasks.projects.manage` na wszystkich bieżących i nowych zespołach). " +
      "Zarchiwizowany projekt można wyłącznie przywrócić (`archived: false`); inne zmiany zwracają `409 CONFLICT`. " +
      "Odpięcie zespołu z aktywnymi zadaniami projektu zwraca `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    requestBodySchemaName: "UpdateProjectInput",
    requestBodySchema: UpdateProjectInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola projektu do zmiany.",
    dataSchemaName: "ProjectDetail",
    dataSchema: ProjectDetail,
    responseSchemaName: "ProjectDetailResponse",
    responseDescription: "Zaktualizowany projekt.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  addProjectMember: {
    method: "POST",
    path: `${API_PREFIX}/projects/{projectId}/members`,
    operationId: "addProjectMember",
    tag: "Projects",
    summary: "Dodanie członka projektu",
    description:
      "Idempotentnie dodaje osobę (aktywnego członka co najmniej jednego zespołu projektu) do projektu i zwraca " +
      "aktualną listę członków (`200`). Wymaga roli osoby prowadzącej albo `kivotasks.projects.manage` na wszystkich " +
      "zespołach projektu.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    requestBodySchemaName: "AddProjectMemberInput",
    requestBodySchema: AddProjectMemberInput,
    requestBodyRequired: true,
    requestBodyDescription: "Identyfikator konta dodawanego członka projektu.",
    dataSchemaName: "ProjectMembersList",
    dataSchema: ProjectMembersList,
    responseSchemaName: "ProjectMembersListResponse",
    responseDescription: "Aktualna lista członków projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  removeProjectMember: {
    method: "DELETE",
    path: `${API_PREFIX}/projects/{projectId}/members/{accountId}`,
    operationId: "removeProjectMember",
    tag: "Projects",
    summary: "Usunięcie członka projektu",
    description:
      "Usuwa osobę z członków projektu (`204`). Wymaga roli osoby prowadzącej albo `kivotasks.projects.manage` na " +
      "wszystkich zespołach projektu. Próba usunięcia bieżącej osoby prowadzącej zwraca `409 CONFLICT`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [PROJECT_ID_PARAM, ACCOUNT_ID_PARAM],
    responseDescription: "Członek został usunięty z projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listProjectGuests: {
    method: "GET",
    path: `${API_PREFIX}/projects/{projectId}/guests`,
    operationId: "listProjectGuests",
    tag: "Projects",
    summary: "Lista gości projektu",
    description:
      "Zwraca gości udostępnionego projektu z MonoriseCore (`project:<id>`, rola `kivotasks.guest`, ADR-0109). " +
      "Wymaga widoczności projektu na poziomie zespołu (`canSeeProject`), inaczej `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    dataSchemaName: "ProjectGuestsList",
    dataSchema: ProjectGuestsList,
    responseSchemaName: "ProjectGuestsListResponse",
    responseDescription: "Lista gości projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  addProjectGuest: {
    method: "POST",
    path: `${API_PREFIX}/projects/{projectId}/guests`,
    operationId: "addProjectGuest",
    tag: "Projects",
    summary: "Udostępnienie projektu gościowi",
    description:
      "Nadaje osobie z firmy rolę `kivotasks.guest` na zasobie `project:<id>` w MonoriseCore (ADR-0109). " +
      "Wymaga widoczności projektu (`404` przed `403`) oraz `kivotasks.projects.manage` na wszystkich zespołach projektu. " +
      "Brak włączonego KivoTasks u osoby docelowej zwraca `409 APP_ACCESS_REQUIRED`.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    requestBodySchemaName: "AddProjectGuestInput",
    requestBodySchema: AddProjectGuestInput,
    requestBodyRequired: true,
    requestBodyDescription: "Identyfikator konta gościa oraz opcjonalna data wygaśnięcia dostępu.",
    dataSchemaName: "ProjectGuest",
    dataSchema: ProjectGuest,
    responseSchemaName: "ProjectGuestResponse",
    responseDescription: "Utworzone przypisanie gościa projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["APP_ACCESS_REQUIRED", "CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  removeProjectGuest: {
    method: "DELETE",
    path: `${API_PREFIX}/projects/{projectId}/guests/{assignmentId}`,
    operationId: "removeProjectGuest",
    tag: "Projects",
    summary: "Odebranie dostępu gościa do projektu",
    description:
      "Odbiera wskazane przypisanie roli `kivotasks.guest` należące do tego projektu w MonoriseCore (`204`, ADR-0109). " +
      "Wymaga widoczności projektu (`404` przed `403`) oraz `kivotasks.projects.manage` na wszystkich zespołach projektu. " +
      "Przypisanie z innego projektu albo nieistniejące zwraca `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [PROJECT_ID_PARAM, ASSIGNMENT_ID_PARAM],
    responseDescription: "Dostęp gościa został odebrany.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  searchPeople: {
    method: "GET",
    path: `${API_PREFIX}/people`,
    operationId: "searchPeople",
    tag: "Projects",
    summary: "Wyszukiwanie aktywnych osób w firmie",
    description:
      "Zwraca aktywne osoby z firmy posiadające konto Monorise (z buforowanego katalogu produktu MonoriseCore), " +
      "z pominięciem zalogowanej osoby, dopasowane bez rozróżniania wielkości liter i znaków diakrytycznych " +
      "oraz posortowane według nazwy. Wymaga `kivotasks.projects.manage` w co najmniej jednym zespole albo w całej firmie.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "q",
        in: "query",
        required: false,
        description: "Fraza wyszukiwania dopasowywana do imienia i nazwiska.",
        schema: QueryTextSchema,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: "Maksymalna liczba zwracanych osób (1-50, domyślnie 20).",
        schema: PeopleSearchLimit,
      },
    ],
    dataSchemaName: "PeopleSearchResult",
    dataSchema: PeopleSearchResult,
    responseSchemaName: "PeopleSearchResultResponse",
    responseDescription: "Lista dopasowanych aktywnych osób z firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createProjectMilestone: {
    method: "POST",
    path: `${API_PREFIX}/projects/{projectId}/milestones`,
    operationId: "createProjectMilestone",
    tag: "Projects",
    summary: "Utworzenie kamienia milowego projektu",
    description:
      "Dodaje kamień milowy do projektu (osoba prowadząca albo `kivotasks.projects.manage` na wszystkich zespołach projektu).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    requestBodySchemaName: "CreateProjectMilestoneInput",
    requestBodySchema: CreateProjectMilestoneInput,
    requestBodyRequired: true,
    requestBodyDescription: "Dane nowego kamienia milowego.",
    dataSchemaName: "ProjectMilestone",
    dataSchema: ProjectMilestone,
    responseSchemaName: "ProjectMilestoneResponse",
    responseDescription: "Utworzony kamień milowy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateProjectMilestone: {
    method: "PATCH",
    path: `${API_PREFIX}/projects/{projectId}/milestones/{milestoneId}`,
    operationId: "updateProjectMilestone",
    tag: "Projects",
    summary: "Aktualizacja kamienia milowego projektu",
    description:
      "Edytuje kamień milowy projektu (osoba prowadząca albo `kivotasks.projects.manage` na wszystkich zespołach projektu).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM, MILESTONE_ID_PARAM],
    requestBodySchemaName: "UpdateProjectMilestoneInput",
    requestBodySchema: UpdateProjectMilestoneInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola kamienia milowego do zmiany.",
    dataSchemaName: "ProjectMilestone",
    dataSchema: ProjectMilestone,
    responseSchemaName: "ProjectMilestoneResponse",
    responseDescription: "Zaktualizowany kamień milowy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteProjectMilestone: {
    method: "DELETE",
    path: `${API_PREFIX}/projects/{projectId}/milestones/{milestoneId}`,
    operationId: "deleteProjectMilestone",
    tag: "Projects",
    summary: "Usunięcie kamienia milowego projektu",
    description:
      "Czyści kamień milowy ze wszystkich zadań projektu (dopisując `MILESTONE_CHANGED` do historii aktywnych zadań) " +
      "i usuwa kamień milowy w tej samej transakcji (`204`).",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [PROJECT_ID_PARAM, MILESTONE_ID_PARAM],
    responseDescription: "Kamień milowy został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listProjectUpdates: {
    method: "GET",
    path: `${API_PREFIX}/projects/{projectId}/updates`,
    operationId: "listProjectUpdates",
    tag: "Projects",
    summary: "Lista aktualizacji projektu",
    description:
      "Stronicowana kursorowo lista nieusuniętych aktualizacji projektu od najnowszej (`limit`, `cursor`, `meta.nextCursor`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [PROJECT_ID_PARAM, PAGE_LIMIT_PARAM, PAGE_CURSOR_PARAM],
    dataSchemaName: "ProjectUpdateList",
    dataSchema: ProjectUpdateList,
    responseSchemaName: "ProjectUpdateListResponse",
    responseDescription: "Strona aktualizacji projektu oraz kursor `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createProjectUpdate: {
    method: "POST",
    path: `${API_PREFIX}/projects/{projectId}/updates`,
    operationId: "createProjectUpdate",
    tag: "Projects",
    summary: "Dodanie aktualizacji projektu",
    description:
      "Dodaje aktualizację projektu ze stanem (`ON_TRACK`, `AT_RISK`, `OFF_TRACK`) i treścią Markdown (1–10 000 znaków). " +
      "Dozwolone dla osoby prowadzącej, członka projektu albo osoby z `kivotasks.projects.manage` na wszystkich zespołach projektu.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    requestBodySchemaName: "CreateProjectUpdateInput",
    requestBodySchema: CreateProjectUpdateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Stan i treść aktualizacji projektu.",
    dataSchemaName: "ProjectUpdate",
    dataSchema: ProjectUpdate,
    responseSchemaName: "ProjectUpdateResponse",
    responseDescription: "Utworzona aktualizacja projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateProjectUpdate: {
    method: "PATCH",
    path: `${API_PREFIX}/projects/{projectId}/updates/{updateId}`,
    operationId: "updateProjectUpdate",
    tag: "Projects",
    summary: "Edycja aktualizacji projektu",
    description: "Edytuje stan lub treść aktualizacji projektu i ustawia `editedAt`. Dozwolone wyłącznie dla autora.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM, PROJECT_UPDATE_ID_PARAM],
    requestBodySchemaName: "UpdateProjectUpdateInput",
    requestBodySchema: UpdateProjectUpdateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola aktualizacji projektu do zmiany.",
    dataSchemaName: "ProjectUpdate",
    dataSchema: ProjectUpdate,
    responseSchemaName: "ProjectUpdateResponse",
    responseDescription: "Zaktualizowana aktualizacja projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteProjectUpdate: {
    method: "DELETE",
    path: `${API_PREFIX}/projects/{projectId}/updates/{updateId}`,
    operationId: "deleteProjectUpdate",
    tag: "Projects",
    summary: "Miękkie usunięcie aktualizacji projektu",
    description:
      "Miękko usuwa aktualizację projektu (`deletedAt`, `204`). Dozwolone dla autora albo osoby z " +
      "`kivotasks.projects.manage` na wszystkich zespołach projektu.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [PROJECT_ID_PARAM, PROJECT_UPDATE_ID_PARAM],
    responseDescription: "Aktualizacja projektu została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Cykle zespołów (etap 3c-1) ────────────────────────────────────────────

  getTeamCycleSettings: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/cycle-settings`,
    operationId: "getTeamCycleSettings",
    tag: "Cycles",
    summary: "Ustawienia cykli zespołu",
    description:
      "Zwraca konfigurację cykli zespołu (włączenie, długość w tygodniach, dzień startu ISO i liczbę przyszłych cykli).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamCycleSettings",
    dataSchema: TeamCycleSettings,
    responseSchemaName: "TeamCycleSettingsResponse",
    responseDescription: "Bieżące ustawienia cykli zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeamCycleSettings: {
    method: "PUT",
    path: `${API_PREFIX}/teams/{teamId}/cycle-settings`,
    operationId: "updateTeamCycleSettings",
    tag: "Cycles",
    summary: "Zmiana ustawień cykli zespołu",
    description:
      "Włącza, aktualizuje albo wyłącza cykle zespołu (`kivotasks.teams.manage`). Wyznacza „dziś” w strefie czasowej firmy " +
      "z MonoriseCore w trybie ścisłym (przy awarii Core zwraca `503`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamCycleSettingsInput",
    requestBodySchema: UpdateTeamCycleSettingsInput,
    requestBodyRequired: true,
    requestBodyDescription: "Docelowe ustawienia cykli zespołu.",
    dataSchemaName: "TeamCycleSettings",
    dataSchema: TeamCycleSettings,
    responseSchemaName: "TeamCycleSettingsResponse",
    responseDescription: "Zapisane ustawienia cykli zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listTeamCycles: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/cycles`,
    operationId: "listTeamCycles",
    tag: "Cycles",
    summary: "Lista cykli zespołu",
    description:
      "Zwraca cykle zespołu: dla `status=active` (domyślnie) otwarte cykle rosnąco po dacie startu, " +
      "a dla `status=completed` zamknięte cykle od najnowszych ze stronicowaniem kursorowym (`limit`, `cursor`, `meta.nextCursor`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      TEAM_ID_PARAM,
      {
        name: "status",
        in: "query",
        required: false,
        description: "Zakres listy: `active` (otwarte, domyślnie) albo `completed` (zamknięte).",
        schema: CycleListStatus,
      },
      PAGE_LIMIT_PARAM,
      PAGE_CURSOR_PARAM,
    ],
    dataSchemaName: "CycleList",
    dataSchema: CycleList,
    responseSchemaName: "CycleListResponse",
    responseDescription: "Lista cykli zespołu oraz kursor `meta.nextCursor`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getCycle: {
    method: "GET",
    path: `${API_PREFIX}/cycles/{cycleId}`,
    operationId: "getCycle",
    tag: "Cycles",
    summary: "Szczegóły cyklu",
    description:
      "Zwraca pojedynczy cykl wraz ze statusem, postępem i liczbą przeniesionych zadań (wymaga dostępu do zespołu cyklu).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CYCLE_ID_PARAM],
    dataSchemaName: "Cycle",
    dataSchema: Cycle,
    responseSchemaName: "CycleResponse",
    responseDescription: "Szczegóły cyklu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateCycle: {
    method: "PATCH",
    path: `${API_PREFIX}/cycles/{cycleId}`,
    operationId: "updateCycle",
    tag: "Cycles",
    summary: "Zmiana nazwy cyklu",
    description:
      "Ustawia albo usuwa opcjonalną nazwę cyklu (1–80 znaków; dozwolone także dla zamkniętych cykli). " +
      "Wymaga `kivotasks.issues.write` w zespole cyklu.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CYCLE_ID_PARAM],
    requestBodySchemaName: "UpdateCycleInput",
    requestBodySchema: UpdateCycleInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nowa nazwa cyklu albo `null` do wyczyszczenia.",
    dataSchemaName: "Cycle",
    dataSchema: Cycle,
    responseSchemaName: "CycleResponse",
    responseDescription: "Zaktualizowany cykl.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Archiwum zadań (etap 4b-1) ─────────────────────────────────────────────

  archiveIssue: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/archive`,
    operationId: "archiveIssue",
    tag: "Issues",
    summary: "Przeniesienie zadania do archiwum",
    description:
      "Przenosi zadanie do archiwum (`kivotasks.issues.write` w zespole zadania) i zapisuje wpis `ARCHIVED` " +
      'z `reason: "MANUAL"`. Zadanie w archiwum znika z list i tablic, zostaje w wyszukiwarce i jest tylko do odczytu: ' +
      "zmiany, komentarze, reakcje, załączniki i relacje dają `409 CONFLICT`, a usunięcie i obserwowanie działają. " +
      "Zadanie już w archiwum daje `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Zadanie w archiwum w pełnym widoku zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  unarchiveIssue: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/unarchive`,
    operationId: "unarchiveIssue",
    tag: "Issues",
    summary: "Przywrócenie zadania z archiwum",
    description:
      "Przywraca zadanie z archiwum (`kivotasks.issues.write` w zespole zadania) i zapisuje wpis `UNARCHIVED`. " +
      "Zadanie spoza archiwum daje `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Przywrócone zadanie w pełnym widoku zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getTeamArchiveSettings: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/archive-settings`,
    operationId: "getTeamArchiveSettings",
    tag: "Teams",
    summary: "Ustawienia archiwum zespołu",
    description:
      "Zwraca, po ilu miesiącach od zamknięcia albo anulowania zadanie trafia samo do archiwum (`autoArchiveMonths`), " +
      "po ilu miesiącach bez zmian zadanie z backlogu jest samo anulowane (`autoCloseMonths`, `null` = wyłączone) " +
      "oraz liczbę zadań zespołu w archiwum.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamArchiveSettings",
    dataSchema: TeamArchiveSettings,
    responseSchemaName: "TeamArchiveSettingsResponse",
    responseDescription: "Bieżące ustawienia archiwum zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeamArchiveSettings: {
    method: "PUT",
    path: `${API_PREFIX}/teams/{teamId}/archive-settings`,
    operationId: "updateTeamArchiveSettings",
    tag: "Teams",
    summary: "Zmiana ustawień archiwum zespołu",
    description:
      "Ustawia okresy samoczynnej archiwizacji i anulowania (`kivotasks.teams.manage`): 1, 3, 6, 9 albo 12 miesięcy, " +
      "`autoCloseMonths: null` wyłącza anulowanie. Zadanie w tle (`KIVOTASKS_ARCHIVE_INTERVAL_MS`) stosuje je przy kolejnym przebiegu.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamArchiveSettingsInput",
    requestBodySchema: UpdateTeamArchiveSettingsInput,
    requestBodyRequired: true,
    requestBodyDescription: "Okresy samoczynnej archiwizacji i anulowania w miesiącach.",
    dataSchemaName: "TeamArchiveSettings",
    dataSchema: TeamArchiveSettings,
    responseSchemaName: "TeamArchiveSettingsResponse",
    responseDescription: "Zapisane ustawienia archiwum zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Terminy reakcji SLA (etap 4e) ─────────────────────────────────────────

  getTeamSlaSettings: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/sla-settings`,
    operationId: "getTeamSlaSettings",
    tag: "Teams",
    summary: "Reguły SLA zespołu",
    description:
      "Zwraca czas na zamknięcie zadania dla priorytetów zespołu (1 pilny ... 4 niski) w godzinach zegarowych (`HOURS`) " +
      "albo dniach roboczych (`BUSINESS_DAYS`: poniedziałek-piątek bez dni wolnych firmy z Core). Pusta lista: zespół " +
      "nie używa SLA.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamSlaSettings",
    dataSchema: TeamSlaSettings,
    responseSchemaName: "TeamSlaSettingsResponse",
    responseDescription: "Reguły SLA zespołu od najwyższego priorytetu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeamSlaSettings: {
    method: "PUT",
    path: `${API_PREFIX}/teams/{teamId}/sla-settings`,
    operationId: "updateTeamSlaSettings",
    tag: "Teams",
    summary: "Zmiana reguł SLA zespołu",
    description:
      "Zastępuje reguły SLA zespołu (`kivotasks.teams.manage`): najwyżej jedna na priorytet, 1-720 godzin albo 1-60 dni " +
      "roboczych. Nowe reguły działają przy nowych startach SLA i zmianach priorytetu; istniejące terminy zostają. " +
      "Zadanie w tle (`KIVOTASKS_SLA_INTERVAL_MS`) zapisuje ostrzeżenie po 80% czasu i przekroczenie.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamSlaSettingsInput",
    requestBodySchema: UpdateTeamSlaSettingsInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pełna lista reguł SLA zespołu.",
    dataSchemaName: "TeamSlaSettings",
    dataSchema: TeamSlaSettings,
    responseSchemaName: "TeamSlaSettingsResponse",
    responseDescription: "Zapisane reguły SLA zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Triage (etap 3c-3a, ADR-0108) ─────────────────────────────────────────

  getTeamTriageSettings: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/triage-settings`,
    operationId: "getTeamTriageSettings",
    tag: "Triage",
    summary: "Ustawienia triage zespołu",
    description:
      "Zwraca stan triage zespołu (`enabled`), identyfikator aktywnego statusu kategorii `TRIAGE` oraz liczbę oczekujących zgłoszeń.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamTriageSettings",
    dataSchema: TeamTriageSettings,
    responseSchemaName: "TeamTriageSettingsResponse",
    responseDescription: "Bieżące ustawienia triage zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeamTriageSettings: {
    method: "PUT",
    path: `${API_PREFIX}/teams/{teamId}/triage-settings`,
    operationId: "updateTeamTriageSettings",
    tag: "Triage",
    summary: "Włączenie albo wyłączenie triage zespołu",
    description:
      "Włącza albo wyłącza kolejkę triage zespołu (`kivotasks.teams.manage`). Włączenie przywraca albo tworzy status `TRIAGE` " +
      "na pozycji 0; wyłączenie archiwizuje status `TRIAGE` i zwraca `409 CONFLICT`, gdy w kolejce czekają zgłoszenia.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamTriageSettingsInput",
    requestBodySchema: UpdateTeamTriageSettingsInput,
    requestBodyRequired: true,
    requestBodyDescription: "Docelowy stan włączenia triage w zespole.",
    dataSchemaName: "TeamTriageSettings",
    dataSchema: TeamTriageSettings,
    responseSchemaName: "TeamTriageSettingsResponse",
    responseDescription: "Zapisane ustawienia triage zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listIntakeTeams: {
    method: "GET",
    path: `${API_PREFIX}/intake-teams`,
    operationId: "listIntakeTeams",
    tag: "Triage",
    summary: "Zespoły przyjmujące zgłoszenia do triage",
    description:
      "Zwraca aktywne zespoły z włączonym triage, w których zalogowana osoba nie ma jeszcze `kivotasks.issues.write` " +
      "(wyłącznie `id`, `key`, `name`). Wymaga dostępu do produktu oraz `kivotasks.issues.write` o zakresie innym niż `NONE`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "IntakeTeamsList",
    dataSchema: IntakeTeamsList,
    responseSchemaName: "IntakeTeamsListResponse",
    responseDescription: "Lista zespołów przyjmujących zgłoszenia.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  acceptTriageIssue: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/triage/accept`,
    operationId: "acceptTriageIssue",
    tag: "Triage",
    summary: "Przyjęcie zgłoszenia z kolejki triage",
    description:
      "Przenosi zgłoszenie ze statusu kategorii `TRIAGE` do wskazanego aktywnego statusu spoza `TRIAGE` (`kivotasks.issues.write` " +
      "w zespole zadania), opcjonalnie ustawia przypisanie, priorytet, etykiety, cykl i projekt, zapisuje `TRIAGE_ACCEPTED` " +
      "oraz powiadamia zgłaszającego w skrzynce.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "AcceptTriageInput",
    requestBodySchema: AcceptTriageInput,
    requestBodyRequired: true,
    requestBodyDescription: "Docelowy status spoza `TRIAGE` oraz opcjonalne pola zadania.",
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Przyjęte zadanie w pełnym widoku zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  declineTriageIssue: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/triage/decline`,
    operationId: "declineTriageIssue",
    tag: "Triage",
    summary: "Odrzucenie zgłoszenia z kolejki triage albo oznaczenie jako duplikat",
    description:
      "Przenosi zgłoszenie ze statusu `TRIAGE` do pierwszego aktywnego statusu `CANCELED` zespołu (`kivotasks.issues.write`), " +
      "opcjonalnie dodaje komentarz i relację `DUPLICATE`, zapisuje `TRIAGE_DECLINED` oraz powiadamia zgłaszającego w skrzynce.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "DeclineTriageInput",
    requestBodySchema: DeclineTriageInput,
    requestBodyRequired: true,
    requestBodyDescription: "Opcjonalny komentarz i identyfikator zadania duplikowanego.",
    dataSchemaName: "IssueDetail",
    dataSchema: IssueDetail,
    responseSchemaName: "IssueDetailResponse",
    responseDescription: "Odrzucone zadanie w pełnym widoku zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Zapisane widoki (etap 3d-1) ───────────────────────────────────────────

  listSavedViews: {
    method: "GET",
    path: `${API_PREFIX}/views`,
    operationId: "listSavedViews",
    tag: "Views",
    summary: "Lista zapisanych widoków",
    description:
      "Bez parametru `teamId` zwraca najpierw widoki osobiste zalogowanej osoby (po `sortOrder`, następnie `createdAt`), " +
      "a potem widoki udostępnione wszystkich niezarchiwizowanych zespołów, których zadania osoba może odczytywać " +
      "(po kluczu zespołu, `sortOrder`, `createdAt`). Z parametrem `teamId` zwraca wyłącznie widoki tego zespołu (`404`, gdy zespół jest niewidoczny).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "teamId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze zespołu (UUID): zwraca wyłącznie widoki udostępnione temu zespołowi.",
        schema: UuidSchema,
      },
    ],
    dataSchemaName: "SavedViewsList",
    dataSchema: SavedViewsList,
    responseSchemaName: "SavedViewsListResponse",
    responseDescription: "Lista dostępnych zapisanych widoków.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createSavedView: {
    method: "POST",
    path: `${API_PREFIX}/views`,
    operationId: "createSavedView",
    tag: "Views",
    summary: "Utworzenie zapisanego widoku",
    description:
      "Tworzy widok osobisty (bez `teamId` albo `teamId: null`, dostępny dla każdej osoby z dostępem do KivoTasks) " +
      "albo widok udostępniony zespołowi (`kivotasks.issues.write` w zespole; `filters.teamId` jest zawsze zespołem widoku). " +
      "Limit: 50 widoków osobistych na osobę oraz 50 widoków na zespół (`409 CONFLICT`).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateSavedViewInput",
    requestBodySchema: CreateSavedViewInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa, opcjonalny opis, zespół (dla widoku zespołu), filtry listy, układ i sortowanie.",
    dataSchemaName: "SavedView",
    dataSchema: SavedView,
    responseSchemaName: "SavedViewResponse",
    responseDescription: "Utworzony zapisany widok.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getSavedView: {
    method: "GET",
    path: `${API_PREFIX}/views/{viewId}`,
    operationId: "getSavedView",
    tag: "Views",
    summary: "Szczegóły zapisanego widoku",
    description:
      "Zwraca pojedynczy zapisany widok. Widok osobisty widzi wyłącznie autor; widok zespołu widzą osoby z `issues.read` " +
      "(lub `issues.write`) w niezarchiwizowanym zespole. Niewidoczny widok zwraca `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [VIEW_ID_PARAM],
    dataSchemaName: "SavedView",
    dataSchema: SavedView,
    responseSchemaName: "SavedViewResponse",
    responseDescription: "Szczegóły zapisanego widoku.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateSavedView: {
    method: "PATCH",
    path: `${API_PREFIX}/views/{viewId}`,
    operationId: "updateSavedView",
    tag: "Views",
    summary: "Edycja zapisanego widoku",
    description:
      "Zmienia pola widoku (wymaga `viewerCanEdit`: autor dla widoku osobistego, autor z `issues.write` lub `teams.manage` dla widoku zespołu). " +
      "Zmiana udostępnienia (`teamId`) jest dostępna wyłącznie dla autora i sprawdza limit 50 widoków w zakresie docelowym (`409 CONFLICT`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [VIEW_ID_PARAM],
    requestBodySchemaName: "UpdateSavedViewInput",
    requestBodySchema: UpdateSavedViewInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola zapisanego widoku do zmiany.",
    dataSchemaName: "SavedView",
    dataSchema: SavedView,
    responseSchemaName: "SavedViewResponse",
    responseDescription: "Zaktualizowany zapisany widok.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteSavedView: {
    method: "DELETE",
    path: `${API_PREFIX}/views/{viewId}`,
    operationId: "deleteSavedView",
    tag: "Views",
    summary: "Usunięcie zapisanego widoku",
    description:
      "Trwale usuwa zapisany widok (`204`). Wymaga `viewerCanEdit` (niewidoczny widok zwraca `404`, widoczny bez prawa edycji `403`).",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [VIEW_ID_PARAM],
    responseDescription: "Widok został trwale usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Szablony zadań (etap 4a-1) ────────────────────────────────────────────

  listIssueTemplates: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/templates`,
    operationId: "listIssueTemplates",
    tag: "Templates",
    summary: "Szablony zadań zespołu",
    description:
      "Zwraca szablony zadań zespołu posortowane według `sortOrder`, a następnie `name`. " +
      "Zarchiwizowany status, etykiety i projekt oraz projekt bez tego zespołu są pomijane w odpowiedzi.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "IssueTemplatesList",
    dataSchema: IssueTemplatesList,
    responseSchemaName: "IssueTemplatesListResponse",
    responseDescription: "Lista szablonów zadań zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIssueTemplate: {
    method: "POST",
    path: `${API_PREFIX}/teams/{teamId}/templates`,
    operationId: "createIssueTemplate",
    tag: "Templates",
    summary: "Utworzenie szablonu zadania zespołu",
    description:
      "Tworzy szablon zadania w zespole (`kivotasks.teams.manage`). Nazwa jest unikalna w zespole bez rozróżniania " +
      "wielkości liter (`409 CONFLICT`), a limit wynosi 50 szablonów na zespół (`409 CONFLICT`).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "CreateIssueTemplateInput",
    requestBodySchema: CreateIssueTemplateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa, opis szablonu i domyślne pola nowego zadania.",
    dataSchemaName: "IssueTemplate",
    dataSchema: IssueTemplate,
    responseSchemaName: "IssueTemplateResponse",
    responseDescription: "Utworzony szablon zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getIssueTemplate: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/templates/{templateId}`,
    operationId: "getIssueTemplate",
    tag: "Templates",
    summary: "Szczegóły szablonu zadania zespołu",
    description:
      "Zwraca szczegóły pojedynczego szablonu zadania zespołu. Szablon spoza zespołu zwraca `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM, TEMPLATE_ID_PARAM],
    dataSchemaName: "IssueTemplate",
    dataSchema: IssueTemplate,
    responseSchemaName: "IssueTemplateResponse",
    responseDescription: "Szczegóły szablonu zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateIssueTemplate: {
    method: "PATCH",
    path: `${API_PREFIX}/teams/{teamId}/templates/{templateId}`,
    operationId: "updateIssueTemplate",
    tag: "Templates",
    summary: "Edycja szablonu zadania zespołu",
    description:
      "Aktualizuje wybrane pola szablonu zadania (`kivotasks.teams.manage`). Pole `labelIds` zastępuje całą listę " +
      "etykiet, a `null` czyści pole opcjonalne.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM, TEMPLATE_ID_PARAM],
    requestBodySchemaName: "UpdateIssueTemplateInput",
    requestBodySchema: UpdateIssueTemplateInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola szablonu zadania do zmiany.",
    dataSchemaName: "IssueTemplate",
    dataSchema: IssueTemplate,
    responseSchemaName: "IssueTemplateResponse",
    responseDescription: "Zaktualizowany szablon zadania.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIssueTemplate: {
    method: "DELETE",
    path: `${API_PREFIX}/teams/{teamId}/templates/{templateId}`,
    operationId: "deleteIssueTemplate",
    tag: "Templates",
    summary: "Usunięcie szablonu zadania zespołu",
    description: "Trwale usuwa szablon zadania z zespołu (`204`, wymaga `kivotasks.teams.manage`).",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [TEAM_ID_PARAM, TEMPLATE_ID_PARAM],
    responseDescription: "Szablon został trwale usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Inicjatywy (etap 4c-1) ────────────────────────────────────────────────

  listInitiatives: {
    method: "GET",
    path: `${API_PREFIX}/initiatives`,
    operationId: "listInitiatives",
    tag: "Initiatives",
    summary: "Lista widocznych inicjatyw",
    description:
      "Zwraca inicjatywy firmy posortowane według `sortOrder`, a następnie `createdAt`. Zarchiwizowane inicjatywy " +
      "są pomijane bez `includeArchived=true`. Osoby z dostępem do zespołów lub `projects.manage` w całej firmie widzą " +
      "wszystkie inicjatywy; goście (`RESOURCE`) tylko inicjatywy zawierające co najmniej jeden udostępniony im projekt. " +
      "Wewnątrz każdej inicjatywy uwzględniane są wyłącznie projekty spoza archiwum, które osoba może czytać.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "status",
        in: "query",
        required: false,
        description: "Filtr po statusie inicjatywy.",
        schema: InitiativeStatus,
      },
      {
        name: "includeArchived",
        in: "query",
        required: false,
        description: "Czy dołączyć zarchiwizowane inicjatywy (`true` albo `false`, domyślnie `false`).",
        schema: BooleanStringParamSchema,
      },
    ],
    dataSchemaName: "InitiativesList",
    dataSchema: InitiativesList,
    responseSchemaName: "InitiativesListResponse",
    responseDescription: "Lista widocznych inicjatyw wraz z zagregowanym postępem i kondycją.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createInitiative: {
    method: "POST",
    path: `${API_PREFIX}/initiatives`,
    operationId: "createInitiative",
    tag: "Initiatives",
    summary: "Utworzenie inicjatywy",
    description:
      "Tworzy nową inicjatywę na końcu listy (`kivotasks.projects.manage` w całej firmie). Opcjonalny właściciel musi " +
      "być aktywnym pracownikiem firmy z kontem, a wybrane projekty muszą istnieć w firmie i nie być zarchiwizowane.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateInitiativeInput",
    requestBodySchema: CreateInitiativeInput,
    requestBodyRequired: true,
    requestBodyDescription: "Dane nowej inicjatywy.",
    dataSchemaName: "InitiativeDetail",
    dataSchema: InitiativeDetail,
    responseSchemaName: "InitiativeDetailResponse",
    responseDescription: "Utworzona inicjatywa ze szczegółami.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getInitiative: {
    method: "GET",
    path: `${API_PREFIX}/initiatives/{initiativeId}`,
    operationId: "getInitiative",
    tag: "Initiatives",
    summary: "Szczegóły inicjatywy",
    description:
      "Zwraca szczegóły inicjatywy wraz z widocznymi projektami spoza archiwum, ich indywidualną kondycją oraz " +
      "zagregowanym postępem i najgorszą kondycją. Niewidoczne dla gościa lub nieistniejące inicjatywy zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INITIATIVE_ID_PARAM],
    dataSchemaName: "InitiativeDetail",
    dataSchema: InitiativeDetail,
    responseSchemaName: "InitiativeDetailResponse",
    responseDescription: "Szczegóły inicjatywy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateInitiative: {
    method: "PATCH",
    path: `${API_PREFIX}/initiatives/{initiativeId}`,
    operationId: "updateInitiative",
    tag: "Initiatives",
    summary: "Aktualizacja inicjatywy",
    description:
      "Zmienia pola inicjatywy lub jej stan archiwizacji (`kivotasks.projects.manage` w całej firmie). " +
      "Zarchiwizowaną inicjatywę można wyłącznie przywrócić (`archived: false`); inne zmiany zwracają `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INITIATIVE_ID_PARAM],
    requestBodySchemaName: "UpdateInitiativeInput",
    requestBodySchema: UpdateInitiativeInput,
    requestBodyRequired: true,
    requestBodyDescription: "Pola inicjatywy do zmiany.",
    dataSchemaName: "InitiativeDetail",
    dataSchema: InitiativeDetail,
    responseSchemaName: "InitiativeDetailResponse",
    responseDescription: "Zaktualizowana inicjatywa.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  addInitiativeProject: {
    method: "POST",
    path: `${API_PREFIX}/initiatives/{initiativeId}/projects`,
    operationId: "addInitiativeProject",
    tag: "Initiatives",
    summary: "Dodanie projektu do inicjatywy",
    description:
      "Idempotentnie przypina aktywny projekt firmy do inicjatywy (`kivotasks.projects.manage` w całej firmie). " +
      "Bez `sortOrder` projekt trafia na koniec. Zarchiwizowana inicjatywa zwraca `409 CONFLICT`, a zarchiwizowany projekt `422`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INITIATIVE_ID_PARAM],
    requestBodySchemaName: "AddInitiativeProjectInput",
    requestBodySchema: AddInitiativeProjectInput,
    requestBodyRequired: true,
    requestBodyDescription: "Identyfikator dodawanego projektu i opcjonalna kolejność.",
    dataSchemaName: "InitiativeDetail",
    dataSchema: InitiativeDetail,
    responseSchemaName: "InitiativeDetailResponse",
    responseDescription: "Szczegóły inicjatywy po dodaniu projektu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  removeInitiativeProject: {
    method: "DELETE",
    path: `${API_PREFIX}/initiatives/{initiativeId}/projects/{projectId}`,
    operationId: "removeInitiativeProject",
    tag: "Initiatives",
    summary: "Odpięcie projektu od inicjatywy",
    description:
      "Idempotentnie odpina projekt od inicjatywy (`204`, wymaga `kivotasks.projects.manage` w całej firmie). " +
      "Zarchiwizowana inicjatywa zwraca `409 CONFLICT`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [INITIATIVE_ID_PARAM, PROJECT_ID_PARAM],
    responseDescription: "Projekt został odpięty od inicjatywy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Statystyki (etap 4d) ──────────────────────────────────────────────────
  getIssueInsights: {
    method: "GET",
    path: `${API_PREFIX}/insights`,
    operationId: "getIssueInsights",
    tag: "Insights",
    summary: "Statystyki zadań",
    description:
      "Zwraca podział otwartych zadań (bez archiwum) według statusu, osoby, priorytetu, etykiety i projektu (etykiety i " +
      "projekty: 20 największych), liczbę zadań utworzonych, zamkniętych i anulowanych w kolejnych tygodniach (od " +
      "poniedziałku w strefie czasowej firmy) oraz czas realizacji (`started_at` → `completed_at`, z rozkładem) i czas od " +
      "zgłoszenia do zamknięcia (`created_at` → `completed_at`) jako medianę i 75. percentyl w godzinach dla zadań " +
      "zamkniętych w okresie. Widoczność jak na liście zadań (zespoły z `kivotasks.issues.read` lub `issues.write` i " +
      "udostępnione projekty); bez zgłoszeń w triage i usuniętych zadań. Niewidoczny zespół daje `404`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "teamId",
        in: "query",
        required: false,
        description: "Statystyki jednego zespołu (UUID).",
        schema: UuidSchema,
      },
      {
        name: "assignee",
        in: "query",
        required: false,
        description: "Filtr przypisania: `me`, `none` albo UUID konta osoby.",
        schema: AssigneeFilter,
      },
      {
        name: "labelId",
        in: "query",
        required: false,
        description: "Filtr po identyfikatorze etykiety (UUID).",
        schema: UuidSchema,
      },
      {
        name: "priority",
        in: "query",
        required: false,
        description: "Filtr po priorytecie (0 brak, 1 pilny, 2 wysoki, 3 średni, 4 niski).",
        schema: IssuePriority,
      },
      {
        name: "projectId",
        in: "query",
        required: false,
        description: "Filtr po projekcie (`none` dla zadań bez projektu albo UUID projektu).",
        schema: ProjectFilter,
      },
      {
        name: "cycleId",
        in: "query",
        required: false,
        description: "Filtr po cyklu zespołu (`none` dla zadań bez cyklu albo UUID cyklu).",
        schema: CycleFilter,
      },
      {
        name: "weeks",
        in: "query",
        required: false,
        description: "Długość okresu w tygodniach: 4, 12 (domyślnie) albo 26.",
        schema: InsightsWeeks,
      },
    ],
    dataSchemaName: "IssueInsights",
    dataSchema: IssueInsights,
    responseSchemaName: "IssueInsightsResponse",
    responseDescription: "Statystyki zadań w okresie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getCycleProgress: {
    method: "GET",
    path: `${API_PREFIX}/cycles/{cycleId}/progress`,
    operationId: "getCycleProgress",
    tag: "Insights",
    summary: "Przebieg cyklu",
    description:
      "Zwraca dla każdego dnia cyklu (od startu do końca albo do dziś) zakres, czyli zadania w cyklu na koniec dnia bez " +
      "anulowanych, i liczbę ukończonych. Przynależność w czasie pochodzi z historii zmian cyklu (`CYCLE_CHANGED`). " +
      "Dostęp jak do cyklu (`kivotasks.issues.read` lub `issues.write` w zespole, inaczej `404`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CYCLE_ID_PARAM],
    dataSchemaName: "ProgressHistory",
    dataSchema: ProgressHistory,
    responseSchemaName: "ProgressHistoryResponse",
    responseDescription: "Punkty przebiegu cyklu dzień po dniu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getProjectProgress: {
    method: "GET",
    path: `${API_PREFIX}/projects/{projectId}/progress`,
    operationId: "getProjectProgress",
    tag: "Insights",
    summary: "Przebieg projektu",
    description:
      "Zwraca na koniec każdego tygodnia (od daty startu albo utworzenia projektu do zamknięcia albo do dziś, najwyżej " +
      "52 tygodnie) zakres projektu bez anulowanych zadań i liczbę ukończonych. Przynależność w czasie pochodzi z historii " +
      "zmian projektu (`PROJECT_CHANGED`). Dostęp jak do projektu (także gość projektu), inaczej `404`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [PROJECT_ID_PARAM],
    dataSchemaName: "ProgressHistory",
    dataSchema: ProgressHistory,
    responseSchemaName: "ProgressHistoryResponse",
    responseDescription: "Punkty przebiegu projektu tydzień po tygodniu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Import z CSV i Jiry (etap 4f) ─────────────────────────────────────────
  listTeamImports: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/imports`,
    operationId: "listTeamImports",
    tag: "Import",
    summary: "Lista ostatnich importów zespołu",
    description:
      "Zwraca do 50 ostatnich importów zespołu od najnowszych wraz z liczbą aktywnych zadań z każdego importu. " +
      "Wymaga `kivotasks.teams.manage` na zespole (niewidoczny zespół daje `404`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "ImportBatchList",
    dataSchema: ImportBatchList,
    responseSchemaName: "ImportBatchListResponse",
    responseDescription: "Lista ostatnich importów zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  previewTeamImport: {
    method: "POST",
    path: `${API_PREFIX}/teams/{teamId}/imports/preview`,
    operationId: "previewTeamImport",
    tag: "Import",
    summary: "Podgląd importu zadań z CSV lub Jiry",
    description:
      "Analizuje plik CSV albo eksport CSV z Jiry, dopasowuje kolumny, statusy, osoby i etykiety oraz zwraca " +
      "podgląd pierwszych 50 wierszy i listę problemów. Niczego nie zapisuje. Wymaga `kivotasks.teams.manage`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "ImportFileInput",
    requestBodySchema: ImportFileInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa i treść pliku CSV oraz opcjonalne ręczne dopasowania kolumn, statusów i osób.",
    dataSchemaName: "ImportPreview",
    dataSchema: ImportPreview,
    responseSchemaName: "ImportPreviewResponse",
    responseDescription: "Wynik podglądu importu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createTeamImport: {
    method: "POST",
    path: `${API_PREFIX}/teams/{teamId}/imports`,
    operationId: "createTeamImport",
    tag: "Import",
    summary: "Import zadań zespołu z CSV lub Jiry",
    description:
      "Przelicza plik od nowa jak w podglądzie i tworzy wszystkie poprawne zadania w jednej transakcji (bez " +
      "powiadomień, skrzynki, e-maili i startu SLA). Wymaga `kivotasks.teams.manage` na zespole.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "ImportFileInput",
    requestBodySchema: ImportFileInput,
    requestBodyRequired: true,
    requestBodyDescription: "Nazwa i treść pliku CSV oraz opcjonalne ręczne dopasowania kolumn, statusów i osób.",
    dataSchemaName: "ImportBatch",
    dataSchema: ImportBatch,
    responseSchemaName: "ImportBatchResponse",
    responseDescription: "Podsumowanie wykonanego importu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  undoImport: {
    method: "POST",
    path: `${API_PREFIX}/imports/{importId}/undo`,
    operationId: "undoImport",
    tag: "Import",
    summary: "Cofnięcie importu zadań",
    description:
      "Miękko usuwa wszystkie aktywne zadania z tego importu nadal należące do zespołu importu, odpina ich " +
      "podzadania spoza importu i usuwa załączniki. Etykiety utworzone przez import zostają. Wymaga " +
      "`kivotasks.teams.manage` na zespole importu; ponowne cofnięcie daje `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [IMPORT_ID_PARAM],
    dataSchemaName: "ImportBatch",
    dataSchema: ImportBatch,
    responseSchemaName: "ImportBatchResponse",
    responseDescription: "Podsumowanie importu po cofnięciu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },

  // ── Integracja z GitHubem (etap 4g, ADR-0112) ─────────────────────────────
  getGithubIntegration: {
    method: "GET",
    path: `${API_PREFIX}/integrations/github`,
    operationId: "getGithubIntegration",
    tag: "Integrations",
    summary: "Stan integracji z GitHubem i połączone instalacje firmy",
    description:
      "Zwraca informację o konfiguracji aplikacji GitHub oraz listę połączonych instalacji GitHub firmy (od najnowszych) " +
      "wraz z repozytoriami posortowanymi po pełnej nazwie. Wymaga `kivotasks.integrations.manage` w całej firmie.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "GithubIntegration",
    dataSchema: GithubIntegration,
    responseSchemaName: "GithubIntegrationResponse",
    responseDescription: "Stan integracji z GitHubem i połączone instalacje.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  startGithubConnect: {
    method: "POST",
    path: `${API_PREFIX}/integrations/github/connect`,
    operationId: "startGithubConnect",
    tag: "Integrations",
    summary: "Rozpoczęcie łączenia firmy z aplikacją GitHub",
    description:
      "Zwraca adres strony instalacji aplikacji GitHub z podpisanym parametrem `state` oraz ustawia ciasteczko HttpOnly " +
      "`kivotasks_github_connect` wiążące przepływ z przeglądarką. Wymaga `kivotasks.integrations.manage` w całej firmie; " +
      "brak pełnej konfiguracji aplikacji GitHub na serwerze zwraca `503 INTERNAL_ERROR`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "StartGithubConnectResult",
    dataSchema: StartGithubConnectResult,
    responseSchemaName: "StartGithubConnectResultResponse",
    responseDescription: "Adres strony instalacji aplikacji GitHub.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  disconnectGithubInstallation: {
    method: "DELETE",
    path: `${API_PREFIX}/integrations/github/installations/{installationId}`,
    operationId: "disconnectGithubInstallation",
    tag: "Integrations",
    summary: "Odłączenie instalacji GitHub w KivoTasks",
    description:
      "Usuwa instalację GitHub w firmie wraz z jej repozytoriami, pull requestami i powiązaniami (wpisy historii " +
      "zadań zostają), a następnie best-effort odinstalowuje aplikację w GitHubie. Wymaga `kivotasks.integrations.manage` " +
      "w całej firmie.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [INSTALLATION_ID_PARAM],
    responseDescription: "Instalacja została odłączona.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getTeamGithubAutomation: {
    method: "GET",
    path: `${API_PREFIX}/teams/{teamId}/github-automation`,
    operationId: "getTeamGithubAutomation",
    tag: "Integrations",
    summary: "Automatyczne statusy zespołu dla pull requestów z GitHuba",
    description:
      "Zwraca trzy reguły zespołu w kolejności `DRAFT`, `READY`, `MERGED` wraz z efektywnym statusem docelowym " +
      "(`effectiveStateId`, wyliczanym z obiegu zespołu dla trybu `DEFAULT`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    dataSchemaName: "TeamGithubAutomation",
    dataSchema: TeamGithubAutomation,
    responseSchemaName: "TeamGithubAutomationResponse",
    responseDescription: "Reguły automatycznych statusów zespołu dla GitHuba.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateTeamGithubAutomation: {
    method: "PUT",
    path: `${API_PREFIX}/teams/{teamId}/github-automation`,
    operationId: "updateTeamGithubAutomation",
    tag: "Integrations",
    summary: "Zmiana automatycznych statusów zespołu dla pull requestów z GitHuba",
    description:
      "Aktualizuje wskazane reguły zespołu (`DEFAULT`, `NONE` albo `STATE` z aktywnym statusem zespołu spoza `TRIAGE` " +
      "i `CANCELED`; pominięte reguły zostają bez zmian). Wymaga `kivotasks.teams.manage` na zespole.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [TEAM_ID_PARAM],
    requestBodySchemaName: "UpdateTeamGithubAutomationInput",
    requestBodySchema: UpdateTeamGithubAutomationInput,
    requestBodyRequired: true,
    requestBodyDescription: "Reguły do zmiany (od 1 do 3, po jednej na zdarzenie).",
    dataSchemaName: "TeamGithubAutomation",
    dataSchema: TeamGithubAutomation,
    responseSchemaName: "TeamGithubAutomationResponse",
    responseDescription: "Zaktualizowane reguły automatycznych statusów zespołu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  linkIssuePullRequest: {
    method: "POST",
    path: `${API_PREFIX}/issues/{issueId}/pull-requests`,
    operationId: "linkIssuePullRequest",
    tag: "Integrations",
    summary: "Ręczne powiązanie pull requesta z zadaniem",
    description:
      "Łączy zadanie z pull requestem z połączonego repozytorium po jego adresie w GitHubie (`201`, albo `200`, gdy " +
      "dowolne powiązanie już istnieje). Wymaga `kivotasks.issues.write` w zespole zadania; zadania w archiwum zwracają `409`.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [ISSUE_UUID_PARAM],
    requestBodySchemaName: "LinkIssuePullRequestInput",
    requestBodySchema: LinkIssuePullRequestInput,
    requestBodyRequired: true,
    requestBodyDescription: "Adres pull requesta w GitHubie (`https://github.com/właściciel/repo/pull/numer`).",
    dataSchemaName: "IssuePullRequest",
    dataSchema: IssuePullRequest,
    responseSchemaName: "IssuePullRequestResponse",
    responseDescription: "Powiązany pull request.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  unlinkIssuePullRequest: {
    method: "DELETE",
    path: `${API_PREFIX}/issues/{issueId}/pull-requests/{pullRequestId}`,
    operationId: "unlinkIssuePullRequest",
    tag: "Integrations",
    summary: "Usunięcie ręcznego powiązania zadania z pull requestem",
    description:
      "Usuwa wyłącznie ręczne powiązanie (`204`, wymaga `kivotasks.issues.write` w zespole zadania). Powiązanie " +
      "automatyczne z GitHuba zwraca `422 VALIDATION_FAILED`, a zadanie w archiwum `409 CONFLICT`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [ISSUE_UUID_PARAM, PULL_REQUEST_ID_PARAM],
    responseDescription: "Powiązanie z pull requestem zostało usunięte.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
} as const satisfies Record<string, RouteDefinition>;

export const ROUTE_LIST: readonly RouteDefinition[] = Object.values(ROUTES);
