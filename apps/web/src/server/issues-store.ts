import "server-only";
import type {
  AttachmentContentType,
  ColorToken,
  CommentReactionEmoji,
  CommentReactionsResult,
  InboxFilter,
  InboxItem,
  IntakeTeam,
  IssueActivityItem,
  IssueArchivedFilter,
  IssueSlaFilter,
  IssueComment,
  IssueDetail,
  IssueListItem,
  IssueRelationType,
  IssueRelationView,
  IssueSubscription,
  IssueViewerAccess,
  Label,
  PaginatedResult,
  Team,
  TeamArchiveSettings,
  TeamTriageSettings,
  UpdateLabelInput,
  UpdateTeamArchiveSettingsInput,
  UpdateWorkflowStateInput,
  WorkflowState,
  WorkflowStateCategory,
} from "@kivotasks/contracts";
import type { Actor } from "@kivotasks/db";
import type { StorageAllowance } from "@monorise-team/sdk";
import type { ActivityCursorPayload, TimeIdCursorPayload } from "./collaboration-helpers";
import type { IssueCursorPayload, IssueListOrder } from "./issue-helpers";
import { prismaIssuesStore } from "./issues-store-prisma";
import type { IssueReadScope, TeamFilterScope } from "./permissions";
import type { PlannedSubtask } from "./template-subtasks-helpers";

export interface CreateIssueStoreInput {
  teamId: string;
  title: string;
  description: string | null;
  stateId?: string;
  priority: number;
  assigneeAccountId: string | null;
  creatorAccountId: string;
  labelIds: string[];
  dueDate: string | null;
  estimate: number | null;
  parentId: string | null;
  projectId?: string | null;
  projectMilestoneId?: string | null;
  cycleId?: string | null;
  slackMessageUrl?: string | null;
  /** Podzadania z szablonu tworzone w tej samej transakcji co zadanie nadrzędne (etap 4a, ADR-0123). */
  subtasks?: readonly PlannedSubtask[];
  readScope?: IssueReadScope;
}

export interface UpdateIssueStoreInput {
  title?: string;
  description?: string | null;
  stateId?: string;
  priority?: number;
  assigneeAccountId?: string | null;
  labelIds?: string[];
  dueDate?: string | null;
  estimate?: number | null;
  parentId?: string | null;
  projectId?: string | null;
  projectMilestoneId?: string | null;
  cycleId?: string | null;
  sortOrder?: number;
}

export type AssigneeStoreFilter = { type: "none" } | { type: "account"; accountId: string };
export type ParentStoreFilter = { type: "none" } | { type: "issue"; issueId: string };
export type ProjectStoreFilter = { type: "none" } | { type: "project"; projectId: string };
export type ProjectMilestoneStoreFilter = { type: "none" } | { type: "milestone"; milestoneId: string };
export type CycleStoreFilter = { type: "none" } | { type: "cycle"; cycleId: string };

export interface CreateTriageIssueStoreInput {
  teamId: string;
  title: string;
  description: string | null;
  priority: number;
  readScope: IssueReadScope;
  canReadTargetTeam: boolean;
}

export interface AcceptTriageStoreInput {
  stateId: string;
  assigneeAccountId?: string | null;
  priority?: number;
  labelIds?: string[];
  cycleId?: string | null;
  projectId?: string | null;
}

export interface DeclineTriageStoreInput {
  comment?: string;
  mentionedAccountIds: string[];
  duplicateOfId?: string;
}

export interface ListIssuesStoreParams {
  readScope: IssueReadScope;
  teamId?: string;
  stateId?: string;
  stateCategory?: WorkflowStateCategory;
  assignee?: AssigneeStoreFilter;
  labelId?: string;
  priority?: number;
  parentId?: ParentStoreFilter;
  projectId?: ProjectStoreFilter;
  projectMilestoneId?: ProjectMilestoneStoreFilter;
  cycleId?: CycleStoreFilter;
  triage?: boolean;
  requesterAccountId?: string;
  q?: string;
  identifier?: { key: string; number: number } | null;
  tsQuery?: string | null;
  includeCompleted: boolean;
  archived?: IssueArchivedFilter;
  /** Filtr SLA (etap 4e) liczony względem `now`. */
  sla?: IssueSlaFilter;
  now?: Date;
  sort: IssueListOrder;
  limit: number;
  cursor?: IssueCursorPayload;
}

export interface SearchIssuesStoreParams {
  readScope: IssueReadScope;
  identifier: { key: string; number: number } | null;
  tsQuery: string | null;
  limit: number;
}

export interface IssueLocation {
  id: string;
  teamId: string;
  teamName: string;
  projectId: string | null;
  assigneeAccountId: string | null;
  requesterAccountId: string | null;
  archivedAt: string | null;
}

export interface IssueRelationRecordInfo {
  id: string;
  issueId: string;
  relatedIssueId: string;
  issueTeamId: string;
  relatedIssueTeamId: string;
}

export interface CommentLocation {
  id: string;
  issueId: string;
  teamId: string;
  authorAccountId: string;
  deletedAt: string | null;
}

export interface ListIssueCommentsStoreParams {
  issueId: string;
  limit: number;
  cursor?: TimeIdCursorPayload;
}

export interface ListIssueActivityStoreParams {
  issueId: string;
  readScope: IssueReadScope;
  viewerAccess: IssueViewerAccess;
  limit: number;
  cursor?: ActivityCursorPayload;
}

export interface UpdateIssueStoreResult {
  issue: IssueDetail;
  previousAssigneeAccountId: string | null;
}

export interface ListInboxStoreParams {
  readScope: IssueReadScope;
  filter: InboxFilter;
  limit: number;
  cursor?: TimeIdCursorPayload;
}

export interface UpdateInboxItemStoreParams {
  itemId: string;
  readScope: IssueReadScope;
  read?: boolean;
  archived?: boolean;
}

export interface AttachmentRecord {
  id: string;
  organizationId: string;
  teamId: string;
  issueId: string;
  issueProjectId: string | null;
  uploaderAccountId: string;
  fileName: string;
  contentType: AttachmentContentType;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  createdAt: string;
}

export interface ListIssueAttachmentsStoreParams {
  issueId: string;
  limit: number;
  cursor?: TimeIdCursorPayload;
}

export interface CreateIssueAttachmentStoreInput {
  id: string;
  issueId: string;
  teamId: string;
  fileName: string;
  contentType: AttachmentContentType;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  /** Przydział miejsca z Core (ADR-0121); `null`, gdy Core nie odpowiada i plik jest przyjmowany bez limitu. */
  allowance: Pick<StorageAllowance, "quotaBytes" | "limitBytes"> | null;
}

export type IssueLookup = { type: "id"; id: string } | { type: "identifier"; key: string; number: number };

export interface SoftDeleteIssueResult {
  readonly deletedAttachmentKeys: string[];
  /** Usunięcie zadania zmieniło dzienne sumy czasu pracy osób (K-09): po zatwierdzeniu wysyłamy outbox. */
  readonly timeTotalsChanged: boolean;
}

export interface IssuesStore {
  // Teams
  listTeams(actor: Actor, scope: TeamFilterScope): Promise<Team[]>;
  findTeamById(actor: Actor, teamId: string): Promise<Team | null>;
  listExistingTeamIds(actor: Actor): Promise<string[]>;
  createTeamWithDefaultStates(actor: Actor, input: { id: string; key: string; name: string }): Promise<Team>;
  updateTeamKey(actor: Actor, teamId: string, key: string): Promise<Team | null>;
  updateTeamNames(actor: Actor, updates: readonly { id: string; name: string }[]): Promise<void>;
  getTeamArchiveSettings(actor: Actor, teamId: string): Promise<TeamArchiveSettings | null>;
  updateTeamArchiveSettings(
    actor: Actor,
    teamId: string,
    input: UpdateTeamArchiveSettingsInput,
  ): Promise<TeamArchiveSettings | null>;

  // Triage
  getTeamTriageSettings(actor: Actor, teamId: string): Promise<TeamTriageSettings | null>;
  updateTeamTriageSettings(actor: Actor, teamId: string, enabled: boolean): Promise<TeamTriageSettings | null>;
  listIntakeTeams(actor: Actor, excludedTeamIds: readonly string[]): Promise<IntakeTeam[]>;
  createTriageIssue(actor: Actor, input: CreateTriageIssueStoreInput): Promise<IssueDetail>;
  acceptTriageIssue(
    actor: Actor,
    issueId: string,
    input: AcceptTriageStoreInput,
    readScope: IssueReadScope,
  ): Promise<UpdateIssueStoreResult | null>;
  declineTriageIssue(
    actor: Actor,
    issueId: string,
    input: DeclineTriageStoreInput,
    readScope: IssueReadScope,
  ): Promise<IssueDetail | null>;

  // Workflow states
  listWorkflowStates(actor: Actor, teamId: string): Promise<WorkflowState[]>;
  createWorkflowState(
    actor: Actor,
    input: { teamId: string; name: string; category: WorkflowStateCategory; color: ColorToken; position?: number },
  ): Promise<WorkflowState>;
  updateWorkflowState(
    actor: Actor,
    teamId: string,
    stateId: string,
    input: UpdateWorkflowStateInput,
  ): Promise<WorkflowState | null>;
  deleteWorkflowState(actor: Actor, teamId: string, stateId: string): Promise<boolean>;

  // Labels
  listLabels(actor: Actor, teamId: string): Promise<Label[]>;
  createLabel(actor: Actor, input: { teamId: string; name: string; color: ColorToken }): Promise<Label>;
  updateLabel(actor: Actor, teamId: string, labelId: string, input: UpdateLabelInput): Promise<Label | null>;
  deleteLabel(actor: Actor, teamId: string, labelId: string): Promise<boolean>;

  // Issues
  listIssues(actor: Actor, params: ListIssuesStoreParams): Promise<PaginatedResult<IssueListItem>>;
  createIssue(actor: Actor, input: CreateIssueStoreInput): Promise<IssueDetail>;
  findIssueLocationById(actor: Actor, issueId: string): Promise<IssueLocation | null>;
  findIssueDetail(actor: Actor, lookup: IssueLookup, readScope: IssueReadScope): Promise<IssueDetail | null>;
  updateIssue(
    actor: Actor,
    issueId: string,
    input: UpdateIssueStoreInput,
    readScope: IssueReadScope,
  ): Promise<UpdateIssueStoreResult | null>;
  archiveIssue(actor: Actor, issueId: string, readScope: IssueReadScope): Promise<IssueDetail | null>;
  unarchiveIssue(actor: Actor, issueId: string, readScope: IssueReadScope): Promise<IssueDetail | null>;
  softDeleteIssue(actor: Actor, issueId: string): Promise<SoftDeleteIssueResult | null>;

  // Relations
  createIssueRelation(
    actor: Actor,
    input: {
      viewerIssueId: string;
      storedIssueId: string;
      storedRelatedIssueId: string;
      storedType: IssueRelationType;
    },
  ): Promise<IssueRelationView>;
  findIssueRelation(actor: Actor, issueId: string, relationId: string): Promise<IssueRelationRecordInfo | null>;
  deleteIssueRelation(actor: Actor, relationId: string): Promise<boolean>;

  // Search
  searchIssues(actor: Actor, params: SearchIssuesStoreParams): Promise<IssueListItem[]>;

  // Comments & reactions
  listIssueComments(actor: Actor, params: ListIssueCommentsStoreParams): Promise<PaginatedResult<IssueComment>>;
  findCommentLocation(actor: Actor, issueId: string, commentId: string): Promise<CommentLocation | null>;
  createIssueComment(
    actor: Actor,
    input: { issueId: string; teamId: string; body: string; mentionedAccountIds: string[] },
  ): Promise<IssueComment>;
  updateIssueComment(
    actor: Actor,
    input: { issueId: string; commentId: string; body: string; mentionedAccountIds: string[] },
  ): Promise<IssueComment | null>;
  softDeleteIssueComment(actor: Actor, issueId: string, commentId: string): Promise<boolean>;
  addCommentReaction(
    actor: Actor,
    input: { issueId: string; commentId: string; emoji: CommentReactionEmoji },
  ): Promise<CommentReactionsResult | null>;
  removeCommentReaction(
    actor: Actor,
    input: { issueId: string; commentId: string; emoji: CommentReactionEmoji },
  ): Promise<boolean>;

  // Activity
  listIssueActivity(actor: Actor, params: ListIssueActivityStoreParams): Promise<PaginatedResult<IssueActivityItem>>;

  // Subscriptions
  subscribeIssue(actor: Actor, issueId: string): Promise<IssueSubscription | null>;
  unsubscribeIssue(actor: Actor, issueId: string): Promise<boolean>;

  // Inbox
  listInboxItems(actor: Actor, params: ListInboxStoreParams): Promise<PaginatedResult<InboxItem>>;
  getInboxUnreadCount(actor: Actor, readScope: IssueReadScope): Promise<number>;
  updateInboxItem(actor: Actor, params: UpdateInboxItemStoreParams): Promise<InboxItem | null>;
  markAllInboxRead(actor: Actor, readScope: IssueReadScope): Promise<number>;

  // Attachments & storage
  listIssueAttachments(
    actor: Actor,
    params: ListIssueAttachmentsStoreParams,
  ): Promise<PaginatedResult<AttachmentRecord>>;
  createIssueAttachment(actor: Actor, input: CreateIssueAttachmentStoreInput): Promise<AttachmentRecord>;
  findAttachmentById(actor: Actor, attachmentId: string): Promise<AttachmentRecord | null>;
  softDeleteIssueAttachment(actor: Actor, attachmentId: string): Promise<{ storageKey: string } | null>;
  getOrganizationStorageUsedBytes(actor: Actor): Promise<number>;
}

export function getIssuesStore(): IssuesStore {
  return prismaIssuesStore;
}
