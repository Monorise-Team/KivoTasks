import type { ExportWriter } from "@monorise-team/sdk/exports";
import { ISSUE_PRIORITY_LABELS, type IssuePriorityValue } from "@kivotasks/contracts";
import type {
  CommentReactionModel,
  IssueAttachmentModel,
  IssueCommentModel,
  IssueEventModel,
  IssueModel,
  IssueRelationModel,
  IssueSubscriberModel,
  IssueTimeEntryModel,
  LabelModel,
  SavedViewModel,
  TeamModel,
  WorkflowStateModel,
} from "@kivotasks/db";
import { CYCLE_WEEKDAY_LABELS } from "@/app/app/cycle-ui";
import {
  COLOR_TOKEN_LABELS,
  ISSUE_RELATION_LABELS,
  ISSUE_SORT_LABELS,
  WORKFLOW_CATEGORY_LABELS,
} from "@/app/app/issue-ui";
import { SAVED_VIEW_LAYOUT_LABELS } from "@/app/app/saved-views-ui";
import {
  accountColumns,
  buildAttachmentArchivePath,
  employeeColumns,
  formatCycleLabel,
  formatDateOnly,
  formatIssueKey,
  formatJson,
  readPages,
  type ExportContext,
} from "./data-exports";

const ISSUE_EVENT_TYPE_LABELS: Readonly<Record<IssueEventModel["type"], string>> = {
  CREATED: "Utworzono zadanie",
  TITLE_CHANGED: "Zmieniono tytuł",
  DESCRIPTION_CHANGED: "Zmieniono opis",
  STATE_CHANGED: "Zmieniono status",
  PRIORITY_CHANGED: "Zmieniono priorytet",
  ASSIGNEE_CHANGED: "Zmieniono osobę przypisaną",
  LABELS_CHANGED: "Zmieniono etykiety",
  DUE_DATE_CHANGED: "Zmieniono termin",
  ESTIMATE_CHANGED: "Zmieniono szacunek",
  PARENT_CHANGED: "Zmieniono zadanie nadrzędne",
  RELATION_ADDED: "Dodano powiązanie",
  RELATION_REMOVED: "Usunięto powiązanie",
  DELETED: "Usunięto zadanie",
  ATTACHMENT_ADDED: "Dodano załącznik",
  ATTACHMENT_REMOVED: "Usunięto załącznik",
  PROJECT_CHANGED: "Zmieniono projekt",
  MILESTONE_CHANGED: "Zmieniono kamień milowy",
  CYCLE_CHANGED: "Zmieniono cykl",
  TRIAGE_ACCEPTED: "Przyjęto z triage",
  TRIAGE_DECLINED: "Odrzucono z triage",
  ARCHIVED: "Zarchiwizowano",
  UNARCHIVED: "Przywrócono z archiwum",
  PULL_REQUEST_LINKED: "Powiązano pull request",
  PULL_REQUEST_UNLINKED: "Odpięto pull request",
};

const TIME_ENTRY_SOURCE_LABELS: Readonly<Record<IssueTimeEntryModel["source"], string>> = {
  MANUAL: "Ręczny",
  TIMER: "Licznik",
};

type IssueExportRow = IssueModel & {
  issueLabels: { labelId: string }[];
  parent: { teamId: string; number: number } | null;
};

type IssueRelationExportRow = IssueRelationModel & {
  issue: { teamId: string; number: number };
  relatedIssue: { teamId: string; number: number };
};

type IssueCommentExportRow = IssueCommentModel & {
  issue: { teamId: string; number: number };
};

type CommentReactionExportRow = CommentReactionModel & {
  comment: { issueId: string; issue: { teamId: string; number: number } };
};

type IssueEventExportRow = IssueEventModel & {
  issue: { teamId: string; number: number };
};

type IssueAttachmentExportRow = IssueAttachmentModel & {
  issue: { teamId: string; number: number };
};

type IssueSubscriberExportRow = IssueSubscriberModel & {
  issue: { teamId: string; number: number };
};

type IssueTimeEntryExportRow = IssueTimeEntryModel & {
  issue: { teamId: string; number: number };
};

const colorLabel = (color: string) => (COLOR_TOKEN_LABELS as Readonly<Record<string, string>>)[color] ?? color;
const priorityLabel = (priority: number) => ISSUE_PRIORITY_LABELS[priority as IssuePriorityValue] ?? String(priority);
const sortLabel = (sort: string) => (ISSUE_SORT_LABELS as Readonly<Record<string, string>>)[sort] ?? sort;

/** Eksportuje zespoły, zadania, współpracę, załączniki, czas pracy i udostępnione widoki. */
export async function exportIssueTables(writer: ExportWriter, ctx: ExportContext): Promise<void> {
  const { organizationId, people, refs } = ctx;

  await writer.addTable<TeamModel>({
    name: "zespoly",
    description: "Zespoły firmy z kluczami i ustawieniami obiegu",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "key", label: "Klucz", value: (row) => row.key },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "nextIssueNumber", label: "Kolejny numer zadania", value: (row) => row.nextIssueNumber },
      { key: "cyclesEnabled", label: "Cykle włączone", value: (row) => row.cyclesEnabled },
      { key: "cycleDurationWeeks", label: "Długość cyklu (tygodnie)", value: (row) => row.cycleDurationWeeks },
      {
        key: "cycleStartWeekday",
        label: "Dzień startu cyklu",
        value: (row) => CYCLE_WEEKDAY_LABELS[row.cycleStartWeekday] ?? String(row.cycleStartWeekday),
      },
      { key: "cycleUpcomingCount", label: "Liczba przyszłych cykli", value: (row) => row.cycleUpcomingCount },
      { key: "nextCycleNumber", label: "Kolejny numer cyklu", value: (row) => row.nextCycleNumber },
      { key: "triageEnabled", label: "Triage włączony", value: (row) => row.triageEnabled },
      { key: "autoArchiveMonths", label: "Autoarchiwizacja (miesiące)", value: (row) => row.autoArchiveMonths },
      { key: "autoCloseMonths", label: "Autoanulowanie (miesiące)", value: (row) => row.autoCloseMonths },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.team.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<WorkflowStateModel>({
    name: "statusy",
    description: "Statusy obiegu zadań w zespołach",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "category", label: "Kategoria", value: (row) => WORKFLOW_CATEGORY_LABELS[row.category] },
      { key: "color", label: "Kolor", value: (row) => colorLabel(row.color) },
      { key: "position", label: "Kolejność", value: (row) => row.position },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.workflowState.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<LabelModel>({
    name: "etykiety",
    description: "Etykiety używane do oznaczania zadań",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "color", label: "Kolor", value: (row) => colorLabel(row.color) },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.label.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueExportRow>({
    name: "zadania",
    description: "Wszystkie zadania firmy ze statusami, opisami, etykietami i terminami",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "key", label: "Klucz", value: (row) => formatIssueKey(refs, row.teamId, row.number) },
      { key: "number", label: "Numer", value: (row) => row.number },
      { key: "title", label: "Tytuł", value: (row) => row.title },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "stateId", label: "Identyfikator statusu", value: (row) => row.stateId },
      { key: "state", label: "Status", value: (row) => refs.states.get(row.stateId) ?? null },
      { key: "priority", label: "Priorytet", value: (row) => priorityLabel(row.priority) },
      ...accountColumns(people, "assignee", "Osoba przypisana", (row: IssueExportRow) => row.assigneeAccountId),
      ...accountColumns(people, "creator", "Autor", (row: IssueExportRow) => row.creatorAccountId),
      ...accountColumns(people, "requester", "Zgłaszający", (row: IssueExportRow) => row.requesterAccountId),
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      {
        key: "project",
        label: "Projekt",
        value: (row) => (row.projectId ? (refs.projects.get(row.projectId) ?? null) : null),
      },
      { key: "milestoneId", label: "Identyfikator kamienia milowego", value: (row) => row.projectMilestoneId },
      {
        key: "milestone",
        label: "Kamień milowy",
        value: (row) => (row.projectMilestoneId ? (refs.milestones.get(row.projectMilestoneId) ?? null) : null),
      },
      { key: "cycleId", label: "Identyfikator cyklu", value: (row) => row.cycleId },
      { key: "cycle", label: "Cykl", value: (row) => formatCycleLabel(refs, row.cycleId) },
      { key: "parentId", label: "Identyfikator zadania nadrzędnego", value: (row) => row.parentId },
      {
        key: "parentKey",
        label: "Klucz zadania nadrzędnego",
        value: (row) => (row.parent ? formatIssueKey(refs, row.parent.teamId, row.parent.number) : null),
      },
      { key: "estimate", label: "Szacunek", value: (row) => row.estimate },
      { key: "dueDate", label: "Termin", value: (row) => formatDateOnly(row.dueDate) },
      {
        key: "labels",
        label: "Etykiety",
        value: (row) =>
          row.issueLabels
            .map(({ labelId }) => refs.labels.get(labelId))
            .filter((name): name is string => Boolean(name))
            .sort((a, b) => a.localeCompare(b, "pl"))
            .join(", "),
      },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      { key: "startedAt", label: "Data rozpoczęcia", value: (row) => row.startedAt },
      { key: "completedAt", label: "Data ukończenia", value: (row) => row.completedAt },
      { key: "canceledAt", label: "Data anulowania", value: (row) => row.canceledAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
      { key: "deletedAt", label: "Data usunięcia", value: (row) => row.deletedAt },
      { key: "slaStartedAt", label: "Start SLA", value: (row) => row.slaStartedAt },
      { key: "slaDueAt", label: "Termin SLA", value: (row) => row.slaDueAt },
      { key: "slaWarnedAt", label: "Ostrzeżenie SLA", value: (row) => row.slaWarnedAt },
      { key: "slaBreachedAt", label: "Przekroczenie SLA", value: (row) => row.slaBreachedAt },
      { key: "importBatchId", label: "Identyfikator importu", value: (row) => row.importBatchId },
      { key: "importKey", label: "Klucz z importu", value: (row) => row.importKey },
      { key: "slackMessageUrl", label: "Link do wiadomości Slack", value: (row) => row.slackMessageUrl },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issue.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: {
          issueLabels: { select: { labelId: true } },
          parent: { select: { teamId: true, number: true } },
        },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueRelationExportRow>({
    name: "powiazania-zadan",
    description: "Powiązania między zadaniami firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      { key: "type", label: "Rodzaj powiązania", value: (row) => ISSUE_RELATION_LABELS[row.type] },
      { key: "relatedIssueId", label: "Identyfikator powiązanego zadania", value: (row) => row.relatedIssueId },
      {
        key: "relatedIssueKey",
        label: "Klucz powiązanego zadania",
        value: (row) => formatIssueKey(refs, row.relatedIssue.teamId, row.relatedIssue.number),
      },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueRelation.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: {
          issue: { select: { teamId: true, number: true } },
          relatedIssue: { select: { teamId: true, number: true } },
        },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueCommentExportRow>({
    name: "komentarze",
    description: "Komentarze w zadaniach firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      ...accountColumns(people, "author", "Autor", (row: IssueCommentExportRow) => row.authorAccountId),
      // Aplikacja nie pokazuje treści usuniętego komentarza, więc eksport też jej nie oddaje.
      { key: "body", label: "Treść", value: (row) => (row.deletedAt ? null : row.body) },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "editedAt", label: "Data edycji", value: (row) => row.editedAt },
      { key: "deletedAt", label: "Data usunięcia", value: (row) => row.deletedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueComment.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<CommentReactionExportRow>({
    name: "reakcje",
    description: "Reakcje emoji na komentarzach",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "commentId", label: "Identyfikator komentarza", value: (row) => row.commentId },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.comment.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.comment.issue.teamId, row.comment.issue.number),
      },
      ...accountColumns(people, "author", "Autor", (row: CommentReactionExportRow) => row.accountId),
      { key: "emoji", label: "Emoji", value: (row) => row.emoji },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.commentReaction.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { comment: { select: { issueId: true, issue: { select: { teamId: true, number: true } } } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueEventExportRow>({
    name: "historia-zadan",
    description: "Historia zmian wszystkich zadań firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      ...accountColumns(people, "actor", "Osoba wykonująca", (row: IssueEventExportRow) => row.actorAccountId),
      { key: "type", label: "Zdarzenie", value: (row) => ISSUE_EVENT_TYPE_LABELS[row.type] },
      { key: "before", label: "Przed zmianą", value: (row) => formatJson(row.before) },
      { key: "after", label: "Po zmianie", value: (row) => formatJson(row.after) },
      { key: "createdAt", label: "Data zdarzenia", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueEvent.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  // Pliki dodajemy przed tabelą `zalaczniki`, pojedynczo, bez przeplatania z wpisami CSV/JSON w archiwum ZIP.
  writer.describeFolder("zalaczniki", "Pliki załączone do zadań, pogrupowane według klucza zadania");
  const includedPaths = new Map<string, string>();
  const usedPaths = new Set<string>();
  const activeAttachments = readPages<IssueAttachmentExportRow>(ctx, (tx, after, take) =>
    tx.issueAttachment.findMany({
      where: { organizationId, deletedAt: null, ...(after && { id: { gt: after.id } }) },
      include: { issue: { select: { teamId: true, number: true } } },
      orderBy: { id: "asc" },
      take,
    }),
  );
  for await (const row of activeAttachments) {
    ctx.signal.throwIfAborted();
    const data = await ctx.readAttachment(row.storageKey, ctx.signal);
    if (data === null) continue;
    const issueKey = formatIssueKey(refs, row.issue.teamId, row.issue.number);
    const path = buildAttachmentArchivePath(issueKey, row.fileName, row.id, usedPaths);
    await writer.addFile({ path, data });
    includedPaths.set(row.id, path);
  }

  await writer.addTable<IssueAttachmentExportRow>({
    name: "zalaczniki",
    description: "Opis plików dołączonych do zadań firmy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      { key: "fileName", label: "Nazwa pliku", value: (row) => row.fileName },
      { key: "contentType", label: "Typ pliku", value: (row) => row.contentType },
      { key: "sizeBytes", label: "Rozmiar (bajty)", value: (row) => row.sizeBytes },
      { key: "sha256", label: "Suma SHA-256", value: (row) => row.sha256 },
      ...accountColumns(
        people,
        "uploader",
        "Osoba przesyłająca",
        (row: IssueAttachmentExportRow) => row.uploaderAccountId,
      ),
      { key: "fileIncluded", label: "Plik w archiwum", value: (row) => includedPaths.has(row.id) },
      { key: "archivePath", label: "Ścieżka w archiwum", value: (row) => includedPaths.get(row.id) ?? null },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
      { key: "deletedAt", label: "Data usunięcia", value: (row) => row.deletedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueAttachment.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueSubscriberExportRow>({
    name: "obserwujacy",
    description: "Osoby obserwujące zadania firmy",
    columns: [
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      ...accountColumns(people, "subscriber", "Osoba obserwująca", (row: IssueSubscriberExportRow) => row.accountId),
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueSubscriber.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [{ issueId: { gt: after.issueId } }, { issueId: after.issueId, accountId: { gt: after.accountId } }],
          }),
        },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: [{ issueId: "asc" }, { accountId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<IssueTimeEntryExportRow>({
    name: "czas-na-zadaniach",
    description: "Wpisy czasu pracy zarejestrowane na zadaniach",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      ...employeeColumns(people, "employee", "Osoba", (row: IssueTimeEntryExportRow) => row.employeeId),
      { key: "accountId", label: "Identyfikator konta", value: (row) => row.accountId },
      { key: "workDate", label: "Dzień pracy", value: (row) => formatDateOnly(row.workDate) },
      { key: "minutes", label: "Minuty", value: (row) => row.minutes },
      { key: "note", label: "Notatka", value: (row) => row.note },
      { key: "source", label: "Źródło", value: (row) => TIME_ENTRY_SOURCE_LABELS[row.source] },
      { key: "startedAt", label: "Początek", value: (row) => row.startedAt },
      { key: "endedAt", label: "Koniec", value: (row) => row.endedAt },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueTimeEntry.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  // Eksportujemy wyłącznie widoki udostępnione zespołowi; widoki prywatne jednej osoby pomijamy.
  await writer.addTable<SavedViewModel>({
    name: "widoki",
    description: "Zapisane widoki zadań udostępnione zespołom",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      {
        key: "team",
        label: "Zespół",
        value: (row) => (row.teamId ? (refs.teams.get(row.teamId)?.name ?? null) : null),
      },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "layout", label: "Układ", value: (row) => SAVED_VIEW_LAYOUT_LABELS[row.layout] },
      { key: "sort", label: "Sortowanie", value: (row) => sortLabel(row.sort) },
      { key: "filters", label: "Filtry", value: (row) => formatJson(row.filters) },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      ...accountColumns(people, "owner", "Autor", (row: SavedViewModel) => row.ownerAccountId),
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.savedView.findMany({
        where: { organizationId, teamId: { not: null }, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });
}
