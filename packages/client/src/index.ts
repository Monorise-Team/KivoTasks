/**
 * Typowany klient API KivoTasks dla przeglądarki (sesja BFF w ciasteczku HttpOnly, ADR-0050)
 * oraz wywołań z tokenem Bearer (`getToken`).
 */
import {
  API_PREFIX,
  CLIENT_VERSION_HEADER,
  MOBILE_CLIENT_ID,
  type AddInitiativeProjectInput,
  type AddProjectGuestInput,
  type AddProjectMemberInput,
  type ApiErrorBody,
  type ApiResponse,
  type Capabilities,
  type CommentReactionEmoji,
  type NotificationCategory,
  type NotificationPreference,
  type NotificationPreferenceList,
  type UpdateNotificationPreferenceInput,
  type CommentReactionsResult,
  type CompanyDaysOff,
  type CreateInitiativeInput,
  type CreateIssueCommentInput,
  type CreateIssueInput,
  type CreateIssueRelationInput,
  type CreateLabelInput,
  type CreateProjectInput,
  type CreateProjectMilestoneInput,
  type CreateProjectUpdateInput,
  type CreateTeamInput,
  type CreateWorkflowStateInput,
  type CreateTimeEntryInput,
  type Cycle,
  type CycleListQuery,
  type ErrorCode,
  type IssueTime,
  type IssueTimeEntry,
  type RunningTimer,
  type StoppedTimer,
  type TimeTotal,
  type UpdateTimeEntryInput,
  type GithubIntegration,
  type Health,
  type SlackAccountLink,
  type SlackAccountLinkList,
  type SlackChannelOptionList,
  type SlackInstallation,
  type SlackIntegration,
  type SlackLinkPreview,
  type SlackLinkTokenInput,
  type StartSlackConnectResult,
  type TeamSlackSettings,
  type UpdateSlackInstallationInput,
  type UpdateTeamSlackChannelInput,
  type StartGithubConnectResult,
  type LinkIssuePullRequestInput,
  type TeamGithubAutomation,
  type UpdateTeamGithubAutomationInput,
  type ImportBatch,
  type ImportBatchList,
  type ImportFileInput,
  type ImportPreview,
  type IssuePullRequest,
  type InboxItem,
  type InboxListQuery,
  type InboxReadAllResult,
  type InboxUnreadCount,
  type InitiativeDetail,
  type InitiativeListQuery,
  type InitiativesList,
  type IssueActivityItem,
  type IssueActivityQuery,
  type IssueAttachment,
  type IssueAttachmentsQuery,
  type IssueComment,
  type IssueCommentsQuery,
  type IssueDetail,
  type IssueListItem,
  type IssueInsights,
  type IssueInsightsQuery,
  type ProgressHistory,
  type IssueListQuery,
  type IssueRelationView,
  type IssueSubscription,
  type Label,
  type LabelsList,
  type Me,
  type PaginatedResult,
  type PeopleSearchQuery,
  type PeopleSearchResult,
  type ProjectDetail,
  type ProjectGuest,
  type ProjectGuestsList,
  type ProjectListQuery,
  type ProjectMembersList,
  type ProjectMilestone,
  type ProjectsList,
  type ProjectUpdate,
  type ProjectUpdatesQuery,
  type SearchIssuesResult,
  type StorageUsage,
  type Team,
  type TeamCandidatesList,
  type TeamCycleSettings,
  type TeamMembersList,
  type TeamsList,
  type UpdateCycleInput,
  type UpdateInboxItemInput,
  type UpdateInitiativeInput,
  type UpdateIssueCommentInput,
  type UpdateIssueInput,
  type UpdateLabelInput,
  type UpdateProjectInput,
  type UpdateProjectMilestoneInput,
  type UpdateProjectUpdateInput,
  type UpdateTeamCycleSettingsInput,
  type UpdateTeamInput,
  type UpdateWorkflowStateInput,
  type WorkflowState,
  type WorkflowStatesList,
  type AcceptTriageInput,
  type DeclineTriageInput,
  type IntakeTeamsList,
  type TeamTriageSettings,
  type UpdateTeamTriageSettingsInput,
  type CreateSavedViewInput,
  type SavedView,
  type SavedViewListQuery,
  type SavedViewsList,
  type TeamArchiveSettings,
  type TeamSlaSettings,
  type UpdateTeamArchiveSettingsInput,
  type UpdateTeamSlaSettingsInput,
  type UpdateSavedViewInput,
  type CreateIssueTemplateInput,
  type IssueTemplate,
  type IssueTemplatesList,
  type UpdateIssueTemplateInput,
  type PersonListKind,
  type PersonListRule,
  type TeamPersonListRules,
  type UpdatePersonListRuleInput,
} from "@kivotasks/contracts";

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ApiErrorBody["details"];

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
    this.details = body.details;
  }
}

export interface ClientOptions {
  /** Adres serwera, np. `https://kivo.monorise.studio`; pusty w przeglądarce (ten sam adres). */
  baseUrl?: string;
  /** Opcjonalny token Bearer; przeglądarka go nie używa (korzysta z ciasteczka sesji BFF). */
  getToken?: () => string | null | Promise<string | null>;
  /** Wersja aplikacji na telefon, np. `1.2.0`; serwer zatrzymuje wersje z luką (`CLIENT_VERSION_UNSUPPORTED`). */
  mobileVersion?: string;
  fetch?: typeof fetch;
}

export type KivoTasksClient = ReturnType<typeof createClient>;

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/** Zwraca względny lub pełny adres pobierania zawartości załącznika. */
export function attachmentContentUrl(attachmentId: string, baseUrl = ""): string {
  return `${baseUrl}${API_PREFIX}/attachments/${encodeSegment(attachmentId)}/content`;
}

function buildIssueListQuery(query?: IssueListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.teamId !== undefined) params.set("teamId", query.teamId);
  if (query.stateId !== undefined) params.set("stateId", query.stateId);
  if (query.stateCategory !== undefined) params.set("stateCategory", query.stateCategory);
  if (query.assignee !== undefined) params.set("assignee", query.assignee);
  if (query.labelId !== undefined) params.set("labelId", query.labelId);
  if (query.priority !== undefined) params.set("priority", String(query.priority));
  if (query.parentId !== undefined) params.set("parentId", query.parentId);
  if (query.projectId !== undefined) params.set("projectId", query.projectId);
  if (query.projectMilestoneId !== undefined) params.set("projectMilestoneId", query.projectMilestoneId);
  if (query.cycleId !== undefined) params.set("cycleId", query.cycleId);
  if (query.triage !== undefined) params.set("triage", String(query.triage));
  if (query.requester !== undefined) params.set("requester", query.requester);
  if (query.q !== undefined) params.set("q", query.q);
  if (query.includeCompleted !== undefined) params.set("includeCompleted", String(query.includeCompleted));
  if (query.archived !== undefined) params.set("archived", query.archived);
  if (query.sla !== undefined) params.set("sla", query.sla);
  if (query.sort !== undefined) params.set("sort", query.sort);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildCursorQuery(query?: { limit?: unknown; cursor?: string }): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildInboxQuery(query?: InboxListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.filter !== undefined) params.set("filter", query.filter);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildProjectListQuery(query?: ProjectListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set("status", query.status);
  if (query.teamId !== undefined) params.set("teamId", query.teamId);
  if (query.includeArchived !== undefined) params.set("includeArchived", String(query.includeArchived));
  if (query.includeMilestones !== undefined) params.set("includeMilestones", String(query.includeMilestones));
  if (query.sharedWithMe !== undefined) params.set("sharedWithMe", String(query.sharedWithMe));
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildSavedViewListQuery(query?: SavedViewListQuery): string {
  if (!query?.teamId) return "";
  return `?${new URLSearchParams({ teamId: query.teamId }).toString()}`;
}

function buildInitiativeListQuery(query?: InitiativeListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set("status", query.status);
  if (query.includeArchived !== undefined) params.set("includeArchived", String(query.includeArchived));
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildPeopleSearchQuery(query?: PeopleSearchQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.q !== undefined) params.set("q", query.q);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildCycleListQuery(query?: CycleListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set("status", query.status);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildInsightsQuery(query?: IssueInsightsQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const key of ["teamId", "assignee", "labelId", "priority", "projectId", "cycleId", "weeks"] as const) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

export function createClient({ baseUrl = "", getToken, mobileVersion, fetch: fetchImpl = fetch }: ClientOptions = {}) {
  async function send(method: string, path: string, body?: unknown, accept = "application/json"): Promise<Response> {
    const headers: Record<string, string> = { Accept: accept };
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    if (body !== undefined && !isFormData) {
      headers["Content-Type"] = "application/json";
    }
    const token = getToken ? await getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (mobileVersion) headers[CLIENT_VERSION_HEADER] = `${MOBILE_CLIENT_ID}/${mobileVersion}`;
    try {
      return await fetchImpl(`${baseUrl}${API_PREFIX}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
        credentials: getToken ? "omit" : "same-origin",
      });
    } catch {
      throw new ApiError(0, { code: "INTERNAL_ERROR", message: "Brak połączenia z serwerem KivoTasks", details: [] });
    }
  }

  async function requestEnvelope<T>(method: string, path: string, body?: unknown): Promise<ApiResponse<T>> {
    const response = await send(method, path, body);
    const payload = (await response.json().catch(() => null)) as ApiResponse<T> | null;
    if (!response.ok || !payload || payload.error) {
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
    return payload;
  }

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const payload = await requestEnvelope<T>(method, path, body);
    return payload.data as T;
  }

  async function requestPaginated<T>(method: string, path: string): Promise<PaginatedResult<T>> {
    const payload = await requestEnvelope<T[]>(method, path);
    return {
      items: payload.data ?? [],
      nextCursor: typeof payload.meta.nextCursor === "string" ? payload.meta.nextCursor : null,
    };
  }

  async function requestVoid(method: string, path: string): Promise<void> {
    const response = await send(method, path);
    if (response.status === 204) return;
    const payload = (await response.json().catch(() => null)) as ApiResponse<unknown> | null;
    if (!response.ok || payload?.error) {
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
  }

  async function requestBinary(method: string, path: string): Promise<ArrayBuffer> {
    const response = await send(method, path, undefined, "*/*");
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as ApiResponse<unknown> | null;
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
    return response.arrayBuffer();
  }

  return {
    health: () => request<Health>("GET", "/health"),
    session: {
      me: () => request<Me>("GET", "/me"),
      /** Możliwości osoby dla aplikacji na telefon; `me` działa tylko w sesji przeglądarki. */
      capabilities: () => request<Capabilities>("GET", "/me/capabilities"),
      /**
       * Wylogowanie w przeglądarce (BFF): serwer kończy sesję i unieważnia token w Core. Odpowiedź to
       * przekierowanie, którego nie śledzimy; potem wystarczy ponownie zapytać o `me`.
       */
      signOut: async () => {
        await fetchImpl(`${baseUrl}/api/auth/sign-out`, {
          method: "POST",
          credentials: "same-origin",
          redirect: "manual",
        });
      },
    },
    teams: {
      list: () => request<TeamsList>("GET", "/teams"),
      candidates: () => request<TeamCandidatesList>("GET", "/teams/candidates"),
      create: (input: CreateTeamInput) => request<Team>("POST", "/teams", input),
      update: (teamId: string, input: UpdateTeamInput) =>
        request<Team>("PATCH", `/teams/${encodeSegment(teamId)}`, input),
      members: (teamId: string) => request<TeamMembersList>("GET", `/teams/${encodeSegment(teamId)}/members`),
      /** Ustawienia triage zespołu z liczbą czekających zgłoszeń (ADR-0108). */
      getTriageSettings: (teamId: string) =>
        request<TeamTriageSettings>("GET", `/teams/${encodeSegment(teamId)}/triage-settings`),
      updateTriageSettings: (teamId: string, input: UpdateTeamTriageSettingsInput) =>
        request<TeamTriageSettings>("PUT", `/teams/${encodeSegment(teamId)}/triage-settings`, input),
      /** Zespoły z włączonym triage, do których mogę zgłaszać spoza zespołu (tylko klucz i nazwa). */
      intake: () => request<IntakeTeamsList>("GET", "/intake-teams"),
      /** Ustawienia archiwum zespołu z liczbą zadań w archiwum (etap 4b-1). */
      getArchiveSettings: (teamId: string) =>
        request<TeamArchiveSettings>("GET", `/teams/${encodeSegment(teamId)}/archive-settings`),
      updateArchiveSettings: (teamId: string, input: UpdateTeamArchiveSettingsInput) =>
        request<TeamArchiveSettings>("PUT", `/teams/${encodeSegment(teamId)}/archive-settings`, input),
      /** Reguły SLA zespołu (etap 4e). */
      getSlaSettings: (teamId: string) =>
        request<TeamSlaSettings>("GET", `/teams/${encodeSegment(teamId)}/sla-settings`),
      updateSlaSettings: (teamId: string, input: UpdateTeamSlaSettingsInput) =>
        request<TeamSlaSettings>("PUT", `/teams/${encodeSegment(teamId)}/sla-settings`, input),
      /** Reguły automatycznych list przyjęć i odejść zespołu (etap 5a-1, K-07, ADR-0123). */
      getPersonListRules: (teamId: string) =>
        request<TeamPersonListRules>("GET", `/teams/${encodeSegment(teamId)}/person-list-rules`),
      updatePersonListRule: (teamId: string, kind: PersonListKind, input: UpdatePersonListRuleInput) =>
        request<PersonListRule>(
          "PUT",
          `/teams/${encodeSegment(teamId)}/person-list-rules/${encodeSegment(kind)}`,
          input,
        ),
    },
    states: {
      list: (teamId: string) => request<WorkflowStatesList>("GET", `/teams/${encodeSegment(teamId)}/states`),
      create: (teamId: string, input: CreateWorkflowStateInput) =>
        request<WorkflowState>("POST", `/teams/${encodeSegment(teamId)}/states`, input),
      update: (teamId: string, stateId: string, input: UpdateWorkflowStateInput) =>
        request<WorkflowState>("PATCH", `/teams/${encodeSegment(teamId)}/states/${encodeSegment(stateId)}`, input),
      delete: (teamId: string, stateId: string) =>
        requestVoid("DELETE", `/teams/${encodeSegment(teamId)}/states/${encodeSegment(stateId)}`),
    },
    labels: {
      list: (teamId: string) => request<LabelsList>("GET", `/teams/${encodeSegment(teamId)}/labels`),
      create: (teamId: string, input: CreateLabelInput) =>
        request<Label>("POST", `/teams/${encodeSegment(teamId)}/labels`, input),
      update: (teamId: string, labelId: string, input: UpdateLabelInput) =>
        request<Label>("PATCH", `/teams/${encodeSegment(teamId)}/labels/${encodeSegment(labelId)}`, input),
      delete: (teamId: string, labelId: string) =>
        requestVoid("DELETE", `/teams/${encodeSegment(teamId)}/labels/${encodeSegment(labelId)}`),
    },
    issueTemplates: {
      list: (teamId: string) => request<IssueTemplatesList>("GET", `/teams/${encodeSegment(teamId)}/templates`),
      create: (teamId: string, input: CreateIssueTemplateInput) =>
        request<IssueTemplate>("POST", `/teams/${encodeSegment(teamId)}/templates`, input),
      get: (teamId: string, templateId: string) =>
        request<IssueTemplate>("GET", `/teams/${encodeSegment(teamId)}/templates/${encodeSegment(templateId)}`),
      update: (teamId: string, templateId: string, input: UpdateIssueTemplateInput) =>
        request<IssueTemplate>(
          "PATCH",
          `/teams/${encodeSegment(teamId)}/templates/${encodeSegment(templateId)}`,
          input,
        ),
      delete: (teamId: string, templateId: string) =>
        requestVoid("DELETE", `/teams/${encodeSegment(teamId)}/templates/${encodeSegment(templateId)}`),
    },
    issues: {
      list: (query?: IssueListQuery) => requestPaginated<IssueListItem>("GET", `/issues${buildIssueListQuery(query)}`),
      create: (input: CreateIssueInput) => request<IssueDetail>("POST", "/issues", input),
      get: (idOrIdentifier: string) => request<IssueDetail>("GET", `/issues/${encodeSegment(idOrIdentifier)}`),
      update: (issueId: string, input: UpdateIssueInput) =>
        request<IssueDetail>("PATCH", `/issues/${encodeSegment(issueId)}`, input),
      delete: (issueId: string) => requestVoid("DELETE", `/issues/${encodeSegment(issueId)}`),
      /** Przenosi zadanie do archiwum (etap 4b-1). */
      archive: (issueId: string) => request<IssueDetail>("POST", `/issues/${encodeSegment(issueId)}/archive`),
      /** Przywraca zadanie z archiwum (etap 4b-1). */
      unarchive: (issueId: string) => request<IssueDetail>("POST", `/issues/${encodeSegment(issueId)}/unarchive`),
      addRelation: (issueId: string, input: CreateIssueRelationInput) =>
        request<IssueRelationView>("POST", `/issues/${encodeSegment(issueId)}/relations`, input),
      deleteRelation: (issueId: string, relationId: string) =>
        requestVoid("DELETE", `/issues/${encodeSegment(issueId)}/relations/${encodeSegment(relationId)}`),
      listComments: (issueId: string, query?: IssueCommentsQuery) =>
        requestPaginated<IssueComment>("GET", `/issues/${encodeSegment(issueId)}/comments${buildCursorQuery(query)}`),
      createComment: (issueId: string, input: CreateIssueCommentInput) =>
        request<IssueComment>("POST", `/issues/${encodeSegment(issueId)}/comments`, input),
      updateComment: (issueId: string, commentId: string, input: UpdateIssueCommentInput) =>
        request<IssueComment>("PATCH", `/issues/${encodeSegment(issueId)}/comments/${encodeSegment(commentId)}`, input),
      deleteComment: (issueId: string, commentId: string) =>
        requestVoid("DELETE", `/issues/${encodeSegment(issueId)}/comments/${encodeSegment(commentId)}`),
      addReaction: (issueId: string, commentId: string, emoji: CommentReactionEmoji) =>
        request<CommentReactionsResult>(
          "PUT",
          `/issues/${encodeSegment(issueId)}/comments/${encodeSegment(commentId)}/reactions/${encodeSegment(emoji)}`,
        ),
      removeReaction: (issueId: string, commentId: string, emoji: CommentReactionEmoji) =>
        requestVoid(
          "DELETE",
          `/issues/${encodeSegment(issueId)}/comments/${encodeSegment(commentId)}/reactions/${encodeSegment(emoji)}`,
        ),
      listActivity: (issueId: string, query?: IssueActivityQuery) =>
        requestPaginated<IssueActivityItem>(
          "GET",
          `/issues/${encodeSegment(issueId)}/activity${buildCursorQuery(query)}`,
        ),
      subscribe: (issueId: string) =>
        request<IssueSubscription>("PUT", `/issues/${encodeSegment(issueId)}/subscription`),
      unsubscribe: (issueId: string) => requestVoid("DELETE", `/issues/${encodeSegment(issueId)}/subscription`),
      /** Przyjmuje zgłoszenie z kolejki triage do wskazanego statusu zespołu. */
      acceptTriage: (issueId: string, input: AcceptTriageInput) =>
        request<IssueDetail>("POST", `/issues/${encodeSegment(issueId)}/triage/accept`, input),
      /** Odrzuca zgłoszenie albo oznacza je jako duplikat (`duplicateOfId`). */
      declineTriage: (issueId: string, input: DeclineTriageInput) =>
        request<IssueDetail>("POST", `/issues/${encodeSegment(issueId)}/triage/decline`, input),
    },
    attachments: {
      list: (issueId: string, query?: IssueAttachmentsQuery) =>
        requestPaginated<IssueAttachment>(
          "GET",
          `/issues/${encodeSegment(issueId)}/attachments${buildCursorQuery(query)}`,
        ),
      upload: (issueId: string, file: Blob, fileName: string) => {
        const formData = new FormData();
        formData.append("file", file, fileName);
        return request<IssueAttachment>("POST", `/issues/${encodeSegment(issueId)}/attachments`, formData);
      },
      get: (attachmentId: string) => request<IssueAttachment>("GET", `/attachments/${encodeSegment(attachmentId)}`),
      delete: (attachmentId: string) => requestVoid("DELETE", `/attachments/${encodeSegment(attachmentId)}`),
      content: (attachmentId: string) => requestBinary("GET", `/attachments/${encodeSegment(attachmentId)}/content`),
      contentUrl: (attachmentId: string) => attachmentContentUrl(attachmentId, baseUrl),
    },
    storage: {
      get: () => request<StorageUsage>("GET", "/storage"),
    },
    inbox: {
      list: (query?: InboxListQuery) => requestPaginated<InboxItem>("GET", `/inbox${buildInboxQuery(query)}`),
      unreadCount: () => request<InboxUnreadCount>("GET", "/inbox/unread-count"),
      update: (itemId: string, input: UpdateInboxItemInput) =>
        request<InboxItem>("PATCH", `/inbox/${encodeSegment(itemId)}`, input),
      markAllRead: () => request<InboxReadAllResult>("POST", "/inbox/read-all"),
    },
    /** Ustawienia powiadomień KivoTasks (e-mail i telefon) zalogowanej osoby w MonoriseCore (K-14, tylko sesja przeglądarki). */
    notificationPreferences: {
      list: () => request<NotificationPreferenceList>("GET", "/me/notification-preferences"),
      update: (category: NotificationCategory, input: UpdateNotificationPreferenceInput) =>
        request<NotificationPreference>("PUT", `/me/notification-preferences/${encodeSegment(category)}`, input),
    },
    search: {
      issues: (q: string) => request<SearchIssuesResult>("GET", `/search?q=${encodeURIComponent(q)}`),
    },
    people: {
      search: (query?: PeopleSearchQuery) =>
        request<PeopleSearchResult>("GET", `/people${buildPeopleSearchQuery(query)}`),
    },
    calendar: {
      daysOff: (year: number) =>
        request<CompanyDaysOff>("GET", `/calendar/days-off?year=${encodeURIComponent(String(year))}`),
    },
    projects: {
      list: (query?: ProjectListQuery) => request<ProjectsList>("GET", `/projects${buildProjectListQuery(query)}`),
      create: (input: CreateProjectInput) => request<ProjectDetail>("POST", "/projects", input),
      get: (projectId: string) => request<ProjectDetail>("GET", `/projects/${encodeSegment(projectId)}`),
      update: (projectId: string, input: UpdateProjectInput) =>
        request<ProjectDetail>("PATCH", `/projects/${encodeSegment(projectId)}`, input),
      addMember: (projectId: string, input: AddProjectMemberInput) =>
        request<ProjectMembersList>("POST", `/projects/${encodeSegment(projectId)}/members`, input),
      removeMember: (projectId: string, accountId: string) =>
        requestVoid("DELETE", `/projects/${encodeSegment(projectId)}/members/${encodeSegment(accountId)}`),
      listGuests: (projectId: string) =>
        request<ProjectGuestsList>("GET", `/projects/${encodeSegment(projectId)}/guests`),
      addGuest: (projectId: string, input: AddProjectGuestInput) =>
        request<ProjectGuest>("POST", `/projects/${encodeSegment(projectId)}/guests`, input),
      removeGuest: (projectId: string, assignmentId: string) =>
        requestVoid("DELETE", `/projects/${encodeSegment(projectId)}/guests/${encodeSegment(assignmentId)}`),
      createMilestone: (projectId: string, input: CreateProjectMilestoneInput) =>
        request<ProjectMilestone>("POST", `/projects/${encodeSegment(projectId)}/milestones`, input),
      updateMilestone: (projectId: string, milestoneId: string, input: UpdateProjectMilestoneInput) =>
        request<ProjectMilestone>(
          "PATCH",
          `/projects/${encodeSegment(projectId)}/milestones/${encodeSegment(milestoneId)}`,
          input,
        ),
      deleteMilestone: (projectId: string, milestoneId: string) =>
        requestVoid("DELETE", `/projects/${encodeSegment(projectId)}/milestones/${encodeSegment(milestoneId)}`),
      listUpdates: (projectId: string, query?: ProjectUpdatesQuery) =>
        requestPaginated<ProjectUpdate>(
          "GET",
          `/projects/${encodeSegment(projectId)}/updates${buildCursorQuery(query)}`,
        ),
      createUpdate: (projectId: string, input: CreateProjectUpdateInput) =>
        request<ProjectUpdate>("POST", `/projects/${encodeSegment(projectId)}/updates`, input),
      updateUpdate: (projectId: string, updateId: string, input: UpdateProjectUpdateInput) =>
        request<ProjectUpdate>(
          "PATCH",
          `/projects/${encodeSegment(projectId)}/updates/${encodeSegment(updateId)}`,
          input,
        ),
      deleteUpdate: (projectId: string, updateId: string) =>
        requestVoid("DELETE", `/projects/${encodeSegment(projectId)}/updates/${encodeSegment(updateId)}`),
    },
    cycles: {
      getSettings: (teamId: string) =>
        request<TeamCycleSettings>("GET", `/teams/${encodeSegment(teamId)}/cycle-settings`),
      updateSettings: (teamId: string, input: UpdateTeamCycleSettingsInput) =>
        request<TeamCycleSettings>("PUT", `/teams/${encodeSegment(teamId)}/cycle-settings`, input),
      list: (teamId: string, query?: CycleListQuery) =>
        requestPaginated<Cycle>("GET", `/teams/${encodeSegment(teamId)}/cycles${buildCycleListQuery(query)}`),
      get: (cycleId: string) => request<Cycle>("GET", `/cycles/${encodeSegment(cycleId)}`),
      update: (cycleId: string, input: UpdateCycleInput) =>
        request<Cycle>("PATCH", `/cycles/${encodeSegment(cycleId)}`, input),
    },
    /** Import zadań do zespołu z CSV i z eksportu Jiry (etap 4f); wymaga `teams.manage` w zespole. */
    imports: {
      list: (teamId: string) => request<ImportBatchList>("GET", `/teams/${encodeSegment(teamId)}/imports`),
      preview: (teamId: string, input: ImportFileInput) =>
        request<ImportPreview>("POST", `/teams/${encodeSegment(teamId)}/imports/preview`, input),
      create: (teamId: string, input: ImportFileInput) =>
        request<ImportBatch>("POST", `/teams/${encodeSegment(teamId)}/imports`, input),
      undo: (importId: string) => request<ImportBatch>("POST", `/imports/${encodeSegment(importId)}/undo`),
    },
    github: {
      /** Połączone instalacje GitHub firmy (`kivotasks.integrations.manage`). */
      integration: () => request<GithubIntegration>("GET", "/integrations/github"),
      /** Adres strony instalacji aplikacji GitHub z podpisanym `state` (ustawia też ciasteczko połączenia). */
      connect: () => request<StartGithubConnectResult>("POST", "/integrations/github/connect"),
      /** Odłącza instalację w KivoTasks i odinstalowuje aplikację w GitHubie. */
      disconnect: (installationId: string) =>
        requestVoid("DELETE", `/integrations/github/installations/${encodeSegment(installationId)}`),
      teamAutomation: (teamId: string) =>
        request<TeamGithubAutomation>("GET", `/teams/${encodeSegment(teamId)}/github-automation`),
      updateTeamAutomation: (teamId: string, input: UpdateTeamGithubAutomationInput) =>
        request<TeamGithubAutomation>("PUT", `/teams/${encodeSegment(teamId)}/github-automation`, input),
      linkPullRequest: (issueId: string, input: LinkIssuePullRequestInput) =>
        request<IssuePullRequest>("POST", `/issues/${encodeSegment(issueId)}/pull-requests`, input),
      unlinkPullRequest: (issueId: string, pullRequestId: string) =>
        requestVoid("DELETE", `/issues/${encodeSegment(issueId)}/pull-requests/${encodeSegment(pullRequestId)}`),
    },
    /** Integracja ze Slackiem (etap 4h, ADR-0114). */
    slack: {
      /** Połączone przestrzenie Slack firmy (`kivotasks.integrations.manage` w całej firmie). */
      integration: () => request<SlackIntegration>("GET", "/integrations/slack"),
      /** Adres autoryzacji OAuth Slacka z podpisanym `state` (ustawia też ciasteczko połączenia). */
      connect: () => request<StartSlackConnectResult>("POST", "/integrations/slack/connect"),
      /** Ustawienia przestrzeni, np. wyłączenie podglądów linków. */
      updateInstallation: (installationId: string, input: UpdateSlackInstallationInput) =>
        request<SlackInstallation>(
          "PATCH",
          `/integrations/slack/installations/${encodeSegment(installationId)}`,
          input,
        ),
      /** Odłącza przestrzeń: odwołuje token w Slacku i usuwa połączenia kont, kanały zespołów i kolejkę. */
      disconnect: (installationId: string) =>
        requestVoid("DELETE", `/integrations/slack/installations/${encodeSegment(installationId)}`),
      /** Kanał Slack zespołu i przestrzenie firmy do wyboru (odczyt zespołu). */
      teamSettings: (teamId: string) => request<TeamSlackSettings>("GET", `/teams/${encodeSegment(teamId)}/slack`),
      /** Kanały przestrzeni do wyboru w ustawieniach zespołu (`kivotasks.teams.manage`). */
      teamChannels: (teamId: string, installationId: string) =>
        request<SlackChannelOptionList>(
          "GET",
          `/teams/${encodeSegment(teamId)}/slack/channels?installationId=${encodeURIComponent(installationId)}`,
        ),
      /** Ustawia kanał i zdarzenia zespołu; zdejmuje wstrzymanie (`kivotasks.teams.manage`). */
      updateTeamChannel: (teamId: string, input: UpdateTeamSlackChannelInput) =>
        request<TeamSlackSettings>("PUT", `/teams/${encodeSegment(teamId)}/slack`, input),
      /** Wyłącza powiadomienia zespołu na Slacku (`kivotasks.teams.manage`). */
      removeTeamChannel: (teamId: string) => requestVoid("DELETE", `/teams/${encodeSegment(teamId)}/slack`),
      /** Własne połączenia kont Slack zalogowanej osoby. */
      accountLinks: () => request<SlackAccountLinkList>("GET", "/me/slack-links"),
      /** Podgląd tokenu „Połącz konto” przed potwierdzeniem (przestrzeń i osoba w Slacku). */
      previewAccountLink: (input: SlackLinkTokenInput) =>
        request<SlackLinkPreview>("POST", "/me/slack-links/preview", input),
      /** Potwierdza połączenie osoby w Slacku z zalogowanym kontem. */
      confirmAccountLink: (input: SlackLinkTokenInput) => request<SlackAccountLink>("POST", "/me/slack-links", input),
      /** Usuwa własne połączenie z przestrzenią Slack. */
      removeAccountLink: (installationId: string) =>
        requestVoid("DELETE", `/me/slack-links/${encodeSegment(installationId)}`),
    },
    /** Czas pracy na zadaniach (K-09, ADR-0115): wpisy, licznik i sumy projektów i cykli. */
    time: {
      forIssue: (issueId: string) => request<IssueTime>("GET", `/issues/${encodeSegment(issueId)}/time`),
      create: (issueId: string, input: CreateTimeEntryInput) =>
        request<IssueTimeEntry>("POST", `/issues/${encodeSegment(issueId)}/time`, input),
      update: (entryId: string, input: UpdateTimeEntryInput) =>
        request<IssueTimeEntry>("PATCH", `/time-entries/${encodeSegment(entryId)}`, input),
      remove: (entryId: string) => requestVoid("DELETE", `/time-entries/${encodeSegment(entryId)}`),
      myTimer: () => request<RunningTimer | null>("GET", "/me/timer"),
      startTimer: (issueId: string) => request<RunningTimer>("POST", `/issues/${encodeSegment(issueId)}/timer`),
      stopTimer: () => request<StoppedTimer>("DELETE", "/me/timer"),
      projectTotal: (projectId: string) =>
        request<TimeTotal>("GET", `/projects/${encodeSegment(projectId)}/time-total`),
      cycleTotal: (cycleId: string) => request<TimeTotal>("GET", `/cycles/${encodeSegment(cycleId)}/time-total`),
    },
    insights: {
      get: (query?: IssueInsightsQuery) => request<IssueInsights>("GET", `/insights${buildInsightsQuery(query)}`),
      cycleProgress: (cycleId: string) => request<ProgressHistory>("GET", `/cycles/${encodeSegment(cycleId)}/progress`),
      projectProgress: (projectId: string) =>
        request<ProgressHistory>("GET", `/projects/${encodeSegment(projectId)}/progress`),
    },
    views: {
      list: (query?: SavedViewListQuery) => request<SavedViewsList>("GET", `/views${buildSavedViewListQuery(query)}`),
      create: (input: CreateSavedViewInput) => request<SavedView>("POST", "/views", input),
      get: (viewId: string) => request<SavedView>("GET", `/views/${encodeSegment(viewId)}`),
      update: (viewId: string, input: UpdateSavedViewInput) =>
        request<SavedView>("PATCH", `/views/${encodeSegment(viewId)}`, input),
      delete: (viewId: string) => requestVoid("DELETE", `/views/${encodeSegment(viewId)}`),
    },
    initiatives: {
      list: (query?: InitiativeListQuery) =>
        request<InitiativesList>("GET", `/initiatives${buildInitiativeListQuery(query)}`),
      create: (input: CreateInitiativeInput) => request<InitiativeDetail>("POST", "/initiatives", input),
      get: (initiativeId: string) => request<InitiativeDetail>("GET", `/initiatives/${encodeSegment(initiativeId)}`),
      update: (initiativeId: string, input: UpdateInitiativeInput) =>
        request<InitiativeDetail>("PATCH", `/initiatives/${encodeSegment(initiativeId)}`, input),
      addProject: (initiativeId: string, input: AddInitiativeProjectInput) =>
        request<InitiativeDetail>("POST", `/initiatives/${encodeSegment(initiativeId)}/projects`, input),
      removeProject: (initiativeId: string, projectId: string) =>
        requestVoid("DELETE", `/initiatives/${encodeSegment(initiativeId)}/projects/${encodeSegment(projectId)}`),
    },
  };
}

export {
  ATTACHMENT_CONTENT_TYPES,
  COLOR_TOKENS,
  COMMENT_REACTION_EMOJIS,
  COMPANY_DAY_OFF_KINDS,
  CYCLE_LIST_STATUSES,
  CYCLE_STATUSES,
  DEFAULT_PEOPLE_SEARCH_LIMIT,
  DEFAULT_WORKFLOW_STATES,
  EDITABLE_WORKFLOW_STATE_CATEGORIES,
  INBOX_FILTERS,
  INBOX_ITEM_KINDS,
  INITIATIVE_STATUSES,
  ISSUE_EVENT_TYPES,
  ISSUE_GROUP_BY_OPTIONS,
  ISSUE_IDENTIFIER_REGEX,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_LABELS,
  ISSUE_RELATION_DIRECTIONS,
  ISSUE_RELATION_TYPES,
  ISSUE_RELATION_VIEW_TYPES,
  ISSUE_SLA_FILTERS,
  ISSUE_SORT_OPTIONS,
  ISSUE_TEMPLATE_SUBTASKS_LIMIT,
  ISSUE_VIEWER_ACCESS,
  MAX_INITIATIVE_PROJECTS,
  MAX_PEOPLE_SEARCH_LIMIT,
  PERSON_LIST_KINDS,
  PROJECT_HEALTHS,
  MAX_SAVED_VIEWS_PER_OWNER,
  MAX_SAVED_VIEWS_PER_TEAM,
  PROJECT_STATUSES,
  PROJECT_VIEWER_ACCESS,
  SAVED_VIEW_LAYOUTS,
  SAVED_VIEW_SCOPES,
  SLA_AMOUNT_LIMITS,
  SLA_DURATION_UNITS,
  SLA_PRIORITIES,
  SLA_STATUSES,
  SLA_WARNING_RATIO,
  STORAGE_USAGE_STATES,
  TEMPLATE_SUBTASK_ASSIGNEE_KINDS,
  TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT,
  TRIAGE_DECLINE_REASONS,
  TRIAGE_REQUEST_FIELDS,
  TRIAGE_REQUESTS_PER_HOUR,
  TRIAGE_WORKFLOW_STATE,
  WORKFLOW_STATE_CATEGORIES,
  issueSlaStatus,
  slaWarningAt,
  type AcceptTriageInput,
  type AddInitiativeProjectInput,
  type AddProjectGuestInput,
  type AddProjectMemberInput,
  type AttachmentContentType,
  type Capabilities,
  type ColorToken,
  type CommentReactionEmoji,
  type CommentReactionSummary,
  type CommentReactionsResult,
  type CompanyDayOff,
  type CompanyDayOffKind,
  type CompanyDaysOff,
  type CompanyDaysOffQuery,
  type CoreUnitType,
  type CreateInitiativeInput,
  type CreateIssueCommentInput,
  type CreateIssueInput,
  type CreateIssueRelationInput,
  type CreateLabelInput,
  type CreateProjectInput,
  type CreateProjectMilestoneInput,
  type CreateProjectUpdateInput,
  type CreateTeamInput,
  type CreateWorkflowStateInput,
  type Cycle,
  type CycleFilter,
  type CycleListQuery,
  type CycleListStatus,
  type CycleStatus,
  type DeclineTriageInput,
  type EditableWorkflowStateCategory,
  type InboxFilter,
  type IntakeTeam,
  type IntakeTeamsList,
  type InboxIssueSummary,
  type InboxItem,
  type InboxItemKind,
  type InboxListQuery,
  type InboxReadAllResult,
  type InboxUnreadCount,
  type NotificationCategory,
  type NotificationPreference,
  type NotificationPreferenceList,
  type UpdateNotificationPreferenceInput,
  type InitiativeDetail,
  type InitiativeListQuery,
  type InitiativeProject,
  type InitiativesList,
  type InitiativeStatus,
  type InitiativeSummary,
  type IssueActivityCommentItem,
  type IssueCycleSummary,
  type IssueActivityEventItem,
  type IssueActivityItem,
  type IssueActivityQuery,
  type IssueAttachment,
  type IssueAttachmentEventPayload,
  type IssueAttachmentUploader,
  type IssueAttachmentsQuery,
  type IssueComment,
  type IssueCommentsQuery,
  type IssueDetail,
  type IssueEvent,
  type IssueEventPayload,
  type IssueEventType,
  type IssueGroupBy,
  type IssueLabelSummary,
  type IssueListItem,
  type IssueListQuery,
  type IssueMilestoneSummary,
  type IssuePriority,
  type IssuePriorityValue,
  type IssueProjectSummary,
  type IssueReference,
  type IssueRelationDirection,
  type IssueRelationType,
  type IssueRelationView,
  type IssueRelationViewType,
  type IssueSort,
  type IssueStateSummary,
  type IssueSubscription,
  type IssueViewerAccess,
  type Label,
  type LabelsList,
  type Me,
  type MemberAbsence,
  type OrganizationPerson,
  type PaginatedResult,
  type PeopleSearchQuery,
  type PeopleSearchResult,
  type ProjectDetail,
  type ProjectFilter,
  type ProjectGuest,
  type ProjectGuestsList,
  type ProjectHealth,
  type ProjectListQuery,
  type ProjectMembersList,
  type ProjectMilestone,
  type ProjectMilestoneFilter,
  type ProjectPerson,
  type ProjectProgress,
  type ProjectsList,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTeamSummary,
  type ProjectTimelineMilestone,
  type ProjectViewerAccess,
  type CreateIssueTemplateInput,
  type IssueTemplate,
  type IssueTemplateSubtask,
  type IssueTemplateSubtaskInput,
  type IssueTemplatesList,
  type PersonListKind,
  type PersonListRule,
  type PersonListRuleTemplate,
  type TeamPersonListRules,
  type TemplateSubtaskAssigneeKind,
  type UpdateIssueTemplateInput,
  type UpdatePersonListRuleInput,
  type CreateSavedViewInput,
  type SavedView,
  type SavedViewFilters,
  type SavedViewFiltersInput,
  type SavedViewLayout,
  type SavedViewListQuery,
  type SavedViewScope,
  type SavedViewsList,
  type UpdateSavedViewInput,
  type ProjectUpdate,
  type ProjectUpdatesQuery,
  type SearchIssuesResult,
  type StorageUsage,
  type StorageUsageState,
  type Team,
  type TeamCandidate,
  type TeamCandidatesList,
  type TeamArchiveSettings,
  type TeamSlaRule,
  type TeamSlaSettings,
  type TeamCycleSettings,
  type TeamTriageSettings,
  type TeamMember,
  type TeamMembersList,
  type TeamsList,
  type TriageDeclineReason,
  type UpdateCycleInput,
  type UpdateInboxItemInput,
  type UpdateInitiativeInput,
  type UpdateIssueCommentInput,
  type UpdateIssueInput,
  type UpdateLabelInput,
  type UpdateProjectInput,
  type UpdateProjectMilestoneInput,
  type UpdateProjectUpdateInput,
  type UpdateTeamArchiveSettingsInput,
  type UpdateTeamSlaSettingsInput,
  type UpdateTeamCycleSettingsInput,
  type UpdateTeamInput,
  type UpdateTeamTriageSettingsInput,
  type UpdateWorkflowStateInput,
  type WorkflowState,
  type WorkflowStateCategory,
  type WorkflowStatesList,
  type IssueSla,
  type IssueSlaFilter,
  type SlaDurationUnit,
  type SlaPriority,
  type SlaStatus,
  TIME_ENTRY_MAX_MINUTES,
  TIME_ENTRY_NOTE_MAX_LENGTH,
  TIME_ENTRY_SOURCES,
  TIMER_AUTO_STOP_HOURS,
  type CreateTimeEntryInput,
  type IssueTime,
  type IssueTimeEntry,
  type RunningTimer,
  type StoppedTimer,
  type TimeEntryPerson,
  type TimeEntrySource,
  type TimeTotal,
  type UpdateTimeEntryInput,
} from "@kivotasks/contracts";
