import type { ExportWriter } from "@monorise-team/sdk/exports";
import { ISSUE_PRIORITY_LABELS, type IssuePriorityValue } from "@kivotasks/contracts";
import type {
  CycleModel,
  ImportBatchModel,
  InitiativeModel,
  InitiativeProjectModel,
  IssueTemplateModel,
  IssueTemplateSubtaskModel,
  PersonListItemModel,
  PersonListModel,
  PersonListRuleModel,
  ProjectMemberModel,
  ProjectMilestoneModel,
  ProjectModel,
  ProjectTeamModel,
  ProjectUpdateModel,
  TeamSlaRuleModel,
} from "@kivotasks/db";
import { IMPORT_SOURCE_LABELS } from "@/app/app/import-ui";
import { INITIATIVE_STATUS_LABELS } from "@/app/app/initiative-ui";
import { COLOR_TOKEN_LABELS } from "@/app/app/issue-ui";
import { PERSON_LIST_RULE_META } from "@/app/app/person-lists-ui";
import { PROJECT_HEALTH_LABELS, PROJECT_STATUS_LABELS } from "@/app/app/project-ui";
import {
  accountColumns,
  employeeColumns,
  formatDateOnly,
  formatIssueKey,
  readPages,
  readPagesByTeam,
  type ExportContext,
} from "./data-exports";

const TEMPLATE_SUBTASK_ASSIGNEE_LABELS: Readonly<Record<IssueTemplateSubtaskModel["assigneeKind"], string>> = {
  NONE: "Brak przypisania",
  ACCOUNT: "Konkretna osoba",
  PERSON: "Osoba z listy",
  PERSON_MANAGER: "Kierownik działu osoby",
};

const SLA_DURATION_UNIT_LABELS: Readonly<Record<TeamSlaRuleModel["unit"], string>> = {
  HOURS: "Godziny",
  BUSINESS_DAYS: "Dni robocze",
};

const PERSON_LIST_SOURCE_LABELS: Readonly<Record<PersonListModel["source"], string>> = {
  CORE: "Core",
  HIRAHR: "HiraHR",
};

const PERSON_LIST_STATUS_LABELS: Readonly<Record<PersonListModel["status"], string>> = {
  PENDING: "Oczekująca",
  CREATED: "Utworzona",
  CANCELLED: "Anulowana",
  FAILED: "Błąd",
};

const IMPORT_BATCH_STATUS_LABELS: Readonly<Record<ImportBatchModel["status"], string>> = {
  COMPLETED: "Zakończony",
  UNDONE: "Cofnięty",
};

type IssueTemplateExportRow = IssueTemplateModel & {
  labels: { labelId: string }[];
};

type PersonListExportRow = PersonListModel & {
  issue: { teamId: string; number: number } | null;
};

type PersonListItemExportRow = PersonListItemModel & {
  issue: { teamId: string; number: number };
};

const colorLabel = (color: string) => (COLOR_TOKEN_LABELS as Readonly<Record<string, string>>)[color] ?? color;
const priorityLabel = (priority: number) => ISSUE_PRIORITY_LABELS[priority as IssuePriorityValue] ?? String(priority);

/** Eksportuje projekty, inicjatywy, cykle, szablony zadań, SLA, listy przyjęć i odejść oraz importy. */
export async function exportPlanningTables(writer: ExportWriter, ctx: ExportContext): Promise<void> {
  const { organizationId, people, refs } = ctx;

  await writer.addTable<ProjectModel>({
    name: "projekty",
    description: "Projekty firmy ponad zespołami",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "color", label: "Kolor", value: (row) => colorLabel(row.color) },
      { key: "status", label: "Status", value: (row) => PROJECT_STATUS_LABELS[row.status] },
      ...accountColumns(people, "lead", "Osoba prowadząca", (row: ProjectModel) => row.leadAccountId),
      ...accountColumns(people, "creator", "Autor", (row: ProjectModel) => row.creatorAccountId),
      { key: "startDate", label: "Data rozpoczęcia", value: (row) => formatDateOnly(row.startDate) },
      { key: "targetDate", label: "Data docelowa", value: (row) => formatDateOnly(row.targetDate) },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      { key: "startedAt", label: "Uruchomiono", value: (row) => row.startedAt },
      { key: "completedAt", label: "Ukończono", value: (row) => row.completedAt },
      { key: "canceledAt", label: "Anulowano", value: (row) => row.canceledAt },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.project.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<ProjectTeamModel>({
    name: "zespoly-projektow",
    description: "Powiązania projektów z zespołami",
    columns: [
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "project", label: "Projekt", value: (row) => refs.projects.get(row.projectId) ?? null },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.projectTeam.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [{ projectId: { gt: after.projectId } }, { projectId: after.projectId, teamId: { gt: after.teamId } }],
          }),
        },
        orderBy: [{ projectId: "asc" }, { teamId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<ProjectMemberModel>({
    name: "osoby-w-projektach",
    description: "Osoby przypisane do projektów firmy",
    columns: [
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "project", label: "Projekt", value: (row) => refs.projects.get(row.projectId) ?? null },
      ...accountColumns(people, "member", "Osoba", (row: ProjectMemberModel) => row.accountId),
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.projectMember.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [
              { projectId: { gt: after.projectId } },
              { projectId: after.projectId, accountId: { gt: after.accountId } },
            ],
          }),
        },
        orderBy: [{ projectId: "asc" }, { accountId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<ProjectMilestoneModel>({
    name: "kamienie-milowe",
    description: "Kamienie milowe projektów",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "project", label: "Projekt", value: (row) => refs.projects.get(row.projectId) ?? null },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "targetDate", label: "Data docelowa", value: (row) => formatDateOnly(row.targetDate) },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.projectMilestone.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<ProjectUpdateModel>({
    name: "aktualizacje-projektow",
    description: "Wpisy z oceną postępu i kondycji projektów",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "project", label: "Projekt", value: (row) => refs.projects.get(row.projectId) ?? null },
      ...accountColumns(people, "author", "Autor", (row: ProjectUpdateModel) => row.authorAccountId),
      { key: "health", label: "Kondycja", value: (row) => PROJECT_HEALTH_LABELS[row.health] },
      { key: "body", label: "Treść", value: (row) => (row.deletedAt ? null : row.body) },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "editedAt", label: "Data edycji", value: (row) => row.editedAt },
      { key: "deletedAt", label: "Data usunięcia", value: (row) => row.deletedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.projectUpdate.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<InitiativeModel>({
    name: "inicjatywy",
    description: "Inicjatywy łączące projekty firmy wokół wspólnego celu",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "status", label: "Status", value: (row) => INITIATIVE_STATUS_LABELS[row.status] },
      ...accountColumns(people, "owner", "Właściciel", (row: InitiativeModel) => row.ownerAccountId),
      ...accountColumns(people, "creator", "Autor", (row: InitiativeModel) => row.creatorAccountId),
      { key: "targetDate", label: "Data docelowa", value: (row) => formatDateOnly(row.targetDate) },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
      { key: "archivedAt", label: "Data archiwizacji", value: (row) => row.archivedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.initiative.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<InitiativeProjectModel>({
    name: "projekty-inicjatyw",
    description: "Powiązania inicjatyw z projektami",
    columns: [
      { key: "initiativeId", label: "Identyfikator inicjatywy", value: (row) => row.initiativeId },
      { key: "initiative", label: "Inicjatywa", value: (row) => refs.initiatives.get(row.initiativeId) ?? null },
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "project", label: "Projekt", value: (row) => refs.projects.get(row.projectId) ?? null },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.initiativeProject.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [
              { initiativeId: { gt: after.initiativeId } },
              { initiativeId: after.initiativeId, projectId: { gt: after.projectId } },
            ],
          }),
        },
        orderBy: [{ initiativeId: "asc" }, { projectId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<CycleModel>({
    name: "cykle",
    description: "Cykle pracy zespołów z wynikami przy zamknięciu",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "number", label: "Numer", value: (row) => row.number },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "startsOn", label: "Początek", value: (row) => formatDateOnly(row.startsOn) },
      { key: "endsOn", label: "Koniec", value: (row) => formatDateOnly(row.endsOn) },
      { key: "completedAt", label: "Data zamknięcia", value: (row) => row.completedAt },
      { key: "issueCountAtClose", label: "Liczba zadań przy zamknięciu", value: (row) => row.issueCountAtClose },
      { key: "completedCountAtClose", label: "Ukończone przy zamknięciu", value: (row) => row.completedCountAtClose },
      { key: "canceledCountAtClose", label: "Anulowane przy zamknięciu", value: (row) => row.canceledCountAtClose },
      { key: "rolledOverCount", label: "Przeniesione dalej", value: (row) => row.rolledOverCount },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.cycle.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueTemplateExportRow>({
    name: "szablony-zadan",
    description: "Szablony zadań skonfigurowane w zespołach",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "description", label: "Opis szablonu", value: (row) => row.description },
      { key: "title", label: "Domyślny tytuł", value: (row) => row.title },
      { key: "issueDescription", label: "Domyślny opis zadania", value: (row) => row.issueDescription },
      { key: "stateId", label: "Identyfikator statusu", value: (row) => row.stateId },
      { key: "state", label: "Status", value: (row) => (row.stateId ? (refs.states.get(row.stateId) ?? null) : null) },
      { key: "priority", label: "Priorytet", value: (row) => priorityLabel(row.priority) },
      { key: "estimate", label: "Szacunek", value: (row) => row.estimate },
      ...accountColumns(people, "assignee", "Osoba przypisana", (row: IssueTemplateExportRow) => row.assigneeAccountId),
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      {
        key: "project",
        label: "Projekt",
        value: (row) => (row.projectId ? (refs.projects.get(row.projectId) ?? null) : null),
      },
      {
        key: "labels",
        label: "Etykiety",
        value: (row) =>
          row.labels
            .map(({ labelId }) => refs.labels.get(labelId))
            .filter((name): name is string => Boolean(name))
            .sort((a, b) => a.localeCompare(b, "pl"))
            .join(", "),
      },
      { key: "sortOrder", label: "Kolejność", value: (row) => row.sortOrder },
      ...accountColumns(people, "createdBy", "Autor", (row: IssueTemplateExportRow) => row.createdByAccountId),
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueTemplate.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { labels: { select: { labelId: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<IssueTemplateSubtaskModel>({
    name: "podzadania-szablonow",
    description: "Podzadania zdefiniowane w szablonach zadań",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "templateId", label: "Identyfikator szablonu", value: (row) => row.templateId },
      { key: "template", label: "Szablon", value: (row) => refs.templates.get(row.templateId) ?? null },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "position", label: "Kolejność", value: (row) => row.position },
      { key: "title", label: "Tytuł", value: (row) => row.title },
      { key: "description", label: "Opis", value: (row) => row.description },
      {
        key: "assigneeKind",
        label: "Rodzaj przypisania",
        value: (row) => TEMPLATE_SUBTASK_ASSIGNEE_LABELS[row.assigneeKind],
      },
      ...accountColumns(
        people,
        "assignee",
        "Osoba przypisana",
        (row: IssueTemplateSubtaskModel) => row.assigneeAccountId,
      ),
      { key: "dueOffsetDays", label: "Przesunięcie terminu (dni robocze)", value: (row) => row.dueOffsetDays },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.issueTemplateSubtask.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<TeamSlaRuleModel>({
    name: "sla-zespolow",
    description: "Reguły terminów reakcji SLA dla priorytetów w zespołach",
    columns: [
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "priority", label: "Priorytet", value: (row) => priorityLabel(row.priority) },
      { key: "unit", label: "Jednostka", value: (row) => SLA_DURATION_UNIT_LABELS[row.unit] },
      { key: "amount", label: "Wartość", value: (row) => row.amount },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.teamSlaRule.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [{ teamId: { gt: after.teamId } }, { teamId: after.teamId, priority: { gt: after.priority } }],
          }),
        },
        orderBy: [{ teamId: "asc" }, { priority: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<PersonListExportRow>({
    name: "listy-przyjec-i-odejsc",
    description: "Automatyczne listy zadań przy przyjęciu lub odejściu osoby",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "kind", label: "Rodzaj", value: (row) => PERSON_LIST_RULE_META[row.kind].label },
      ...employeeColumns(people, "employee", "Osoba", (row: PersonListExportRow) => row.employeeId),
      { key: "templateId", label: "Identyfikator szablonu", value: (row) => row.templateId },
      {
        key: "template",
        label: "Szablon",
        value: (row) => (row.templateId ? (refs.templates.get(row.templateId) ?? null) : null),
      },
      ...accountColumns(people, "creator", "Utworzył", (row: PersonListExportRow) => row.creatorAccountId),
      { key: "source", label: "Źródło", value: (row) => PERSON_LIST_SOURCE_LABELS[row.source] },
      { key: "employmentResourceId", label: "Identyfikator zatrudnienia", value: (row) => row.employmentResourceId },
      { key: "occurredAt", label: "Data zdarzenia", value: (row) => row.occurredAt },
      { key: "referenceDate", label: "Data odniesienia", value: (row) => formatDateOnly(row.referenceDate) },
      { key: "status", label: "Stan", value: (row) => PERSON_LIST_STATUS_LABELS[row.status] },
      { key: "cancelRequestedAt", label: "Żądanie anulowania", value: (row) => row.cancelRequestedAt },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => (row.issue ? formatIssueKey(refs, row.issue.teamId, row.issue.number) : null),
      },
      { key: "plannedTitle", label: "Planowany tytuł", value: (row) => row.plannedTitle },
      {
        key: "appliedReferenceDate",
        label: "Zastosowana data odniesienia",
        value: (row) => formatDateOnly(row.appliedReferenceDate),
      },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.personList.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });

  await writer.addTable<PersonListItemExportRow>({
    name: "pozycje-list-przyjec-i-odejsc",
    description: "Zadania wchodzące w skład list przyjęć i odejść",
    columns: [
      { key: "listId", label: "Identyfikator listy", value: (row) => row.listId },
      { key: "issueId", label: "Identyfikator zadania", value: (row) => row.issueId },
      {
        key: "issueKey",
        label: "Klucz zadania",
        value: (row) => formatIssueKey(refs, row.issue.teamId, row.issue.number),
      },
      { key: "isParent", label: "Zadanie nadrzędne", value: (row) => row.isParent },
      {
        key: "assigneeKind",
        label: "Rodzaj przypisania",
        value: (row) => TEMPLATE_SUBTASK_ASSIGNEE_LABELS[row.assigneeKind],
      },
      { key: "dueOffsetDays", label: "Przesunięcie terminu (dni robocze)", value: (row) => row.dueOffsetDays },
      { key: "plannedDueDate", label: "Planowany termin", value: (row) => formatDateOnly(row.plannedDueDate) },
      ...accountColumns(
        people,
        "plannedAssignee",
        "Planowana osoba przypisana",
        (row: PersonListItemExportRow) => row.plannedAssigneeAccountId,
      ),
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.personListItem.findMany({
        where: {
          organizationId,
          ...(after && {
            OR: [{ listId: { gt: after.listId } }, { listId: after.listId, issueId: { gt: after.issueId } }],
          }),
        },
        include: { issue: { select: { teamId: true, number: true } } },
        orderBy: [{ listId: "asc" }, { issueId: "asc" }],
        take,
      }),
    ),
  });

  await writer.addTable<PersonListRuleModel>({
    name: "reguly-list-przyjec-i-odejsc",
    description: "Reguły zespołów przypisujące szablony do przyjęć i odejść",
    columns: [
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "kind", label: "Rodzaj", value: (row) => PERSON_LIST_RULE_META[row.kind].label },
      { key: "templateId", label: "Identyfikator szablonu", value: (row) => row.templateId },
      { key: "template", label: "Szablon", value: (row) => refs.templates.get(row.templateId) ?? null },
      ...accountColumns(people, "updatedBy", "Zmienił", (row: PersonListRuleModel) => row.updatedByAccountId),
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPagesByTeam(ctx, 3, (tx, teamIds) =>
      tx.personListRule.findMany({
        where: { organizationId, teamId: { in: teamIds } },
        orderBy: [{ teamId: "asc" }, { kind: "asc" }],
      }),
    ),
  });

  await writer.addTable<ImportBatchModel>({
    name: "importy",
    description: "Historia importów zadań z plików CSV i Jiry",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "teamId", label: "Identyfikator zespołu", value: (row) => row.teamId },
      { key: "team", label: "Zespół", value: (row) => refs.teams.get(row.teamId)?.name ?? null },
      { key: "source", label: "Źródło", value: (row) => IMPORT_SOURCE_LABELS[row.source] },
      { key: "status", label: "Stan", value: (row) => IMPORT_BATCH_STATUS_LABELS[row.status] },
      { key: "fileName", label: "Nazwa pliku", value: (row) => row.fileName },
      { key: "fileSize", label: "Rozmiar pliku (bajty)", value: (row) => row.fileSize },
      { key: "rowCount", label: "Liczba wierszy", value: (row) => row.rowCount },
      { key: "importedCount", label: "Zaimportowano", value: (row) => row.importedCount },
      { key: "skippedCount", label: "Pominięto", value: (row) => row.skippedCount },
      { key: "createdLabelCount", label: "Utworzone etykiety", value: (row) => row.createdLabelCount },
      ...accountColumns(people, "createdBy", "Zaimportował", (row: ImportBatchModel) => row.createdByAccountId),
      { key: "createdAt", label: "Data importu", value: (row) => row.createdAt },
      { key: "undoneAt", label: "Data cofnięcia", value: (row) => row.undoneAt },
      ...accountColumns(people, "undoneBy", "Cofnął", (row: ImportBatchModel) => row.undoneByAccountId),
    ],
    rows: readPages(ctx, (tx, after, take) =>
      tx.importBatch.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        orderBy: { id: "asc" },
        take,
      }),
    ),
  });
}
