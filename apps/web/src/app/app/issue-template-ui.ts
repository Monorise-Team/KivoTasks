import type {
  IssueTemplate,
  IssueTemplateSubtask,
  IssueTemplateSubtaskInput,
  Label,
  ProjectSummary,
  TeamMember,
  TemplateSubtaskAssigneeKind,
  WorkflowState,
} from "@kivotasks/client";
import { TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT, type ApiErrorDetail } from "@kivotasks/contracts";
import { formatMemberName, resolveDefaultWorkflowStateId } from "./issue-ui";

export type SkippedTemplateField = "assignee" | "project" | "state" | "labels";

export interface ApplyIssueTemplateContext {
  readonly states: readonly Pick<WorkflowState, "id" | "category" | "position" | "createdAt">[];
  readonly labels: readonly Pick<Label, "id">[];
  readonly members: readonly Pick<TeamMember, "accountId">[];
  readonly projects: readonly Pick<ProjectSummary, "id">[];
}

export interface AppliedIssueTemplateValues {
  readonly title: string;
  readonly description: string;
  readonly stateId: string;
  readonly priority: number;
  readonly estimate: string;
  readonly assigneeAccountId: string;
  readonly projectId: string;
  readonly labelIds: readonly string[];
}

export interface ApplyIssueTemplateResult {
  readonly values: AppliedIssueTemplateValues;
  readonly skipped: readonly SkippedTemplateField[];
}

const SKIPPED_FIELD_LABELS: Record<SkippedTemplateField, string> = {
  assignee: "osobę spoza zespołu",
  project: "niedostępny projekt",
  state: "niedostępny status",
  labels: "niedostępne etykiety",
};

/**
 * Mapuje szablon zadania na wartości formularza nowego zadania w kontekście bieżącego zespołu.
 * Niedostępne wartości (np. osoba spoza zespołu albo projekt nieprzypisany do zespołu) są pomijane.
 */
export function applyIssueTemplate(
  template: IssueTemplate,
  context: ApplyIssueTemplateContext,
): ApplyIssueTemplateResult {
  const skipped: SkippedTemplateField[] = [];
  const defaultStateId = resolveDefaultWorkflowStateId(context.states) ?? "";

  let stateId = defaultStateId;
  if (template.state) {
    if (context.states.some((state) => state.id === template.state!.id)) {
      stateId = template.state.id;
    } else {
      skipped.push("state");
    }
  }

  let assigneeAccountId = "";
  if (template.assigneeAccountId) {
    if (context.members.some((member) => member.accountId === template.assigneeAccountId)) {
      assigneeAccountId = template.assigneeAccountId;
    } else {
      skipped.push("assignee");
    }
  }

  let projectId = "";
  if (template.project) {
    if (context.projects.some((project) => project.id === template.project!.id)) {
      projectId = template.project.id;
    } else {
      skipped.push("project");
    }
  }

  const availableLabelIds = new Set(context.labels.map((label) => label.id));
  const labelIds = template.labels.filter((label) => availableLabelIds.has(label.id)).map((label) => label.id);
  if (labelIds.length < template.labels.length) {
    skipped.push("labels");
  }

  return {
    values: {
      title: template.title,
      description: template.issueDescription ?? "",
      stateId,
      priority: template.priority,
      estimate: template.estimate !== null ? String(template.estimate) : "",
      assigneeAccountId,
      projectId,
      labelIds,
    },
    skipped,
  };
}

/** Formatuje krótki komunikat o pominiętych polach szablonu. */
export function formatSkippedTemplateFieldsNote(skipped: readonly SkippedTemplateField[]): string | null {
  if (skipped.length === 0) return null;
  if (skipped.length === 1) {
    return `Pominięto ${SKIPPED_FIELD_LABELS[skipped[0]!]}.`;
  }
  return `Pominięto: ${skipped.map((field) => SKIPPED_FIELD_LABELS[field]).join(", ")}.`;
}

/** Waliduje pole szacunku (liczba całkowita od 0 do 100 lub puste). */
export function parseEstimateInput(
  raw: string,
): { readonly valid: true; readonly value: number | null } | { readonly valid: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, value: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error: "Szacunek musi być liczbą całkowitą od 0 do 100." };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    return { valid: false, error: "Szacunek musi być liczbą całkowitą od 0 do 100." };
  }
  return { valid: true, value: parsed };
}

/** Sortuje szablony w kolejności zgodnej z API (`sortOrder`, nazwa po polsku, identyfikator). */
export function sortIssueTemplates(templates: readonly IssueTemplate[]): IssueTemplate[] {
  return [...templates].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "pl") || a.id.localeCompare(b.id),
  );
}

// ── Podzadania szablonów (etap 4b, K-07, ADR-0123) ──────────────────────────

export const PREVIEW_SUBTASKS_LIMIT = 5;

export const TEMPLATE_SUBTASKS_AUTO_ASSIGNEE_HINT =
  "„Osoba z listy” i „Kierownik działu” działają w automatycznych listach przyjęć i odejść. Gdy użyjesz szablonu ręcznie, takie podzadania zostaną nieprzypisane.";

export const CREATE_ISSUE_SUBTASKS_DUE_DATE_HINT = "Ustaw termin zadania, aby podzadania dostały swoje terminy.";

export const CREATE_ISSUE_SUBTASKS_OUTSIDER_HINT = "Podzadania osób spoza zespołu zostaną nieprzypisane.";

type PolishPluralForm = "one" | "few" | "many";

function polishPluralForm(count: number): PolishPluralForm {
  const abs = Math.abs(count);
  if (abs === 1) return "one";
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
  return "many";
}

const SUBTASK_NOUNS: Record<PolishPluralForm, string> = {
  one: "podzadanie",
  few: "podzadania",
  many: "podzadań",
};

const BUSINESS_DAY_NOUNS: Record<PolishPluralForm, string> = {
  one: "dzień roboczy",
  few: "dni robocze",
  many: "dni roboczych",
};

/** Formatuje liczbę podzadań z poprawną odmianą po polsku (np. „1 podzadanie”, „3 podzadania”, „5 podzadań”). */
export function formatSubtaskCount(count: number): string {
  return `${count} ${SUBTASK_NOUNS[polishPluralForm(count)]}`;
}

/** Formatuje liczbę dni roboczych z poprawną odmianą po polsku (np. „1 dzień roboczy”, „3 dni robocze”). */
export function formatBusinessDayCount(count: number): string {
  return `${count} ${BUSINESS_DAY_NOUNS[polishPluralForm(count)]}`;
}

/** Etykieta pozostałych podzadań w podglądzie formularza nowego zadania (np. „i jeszcze 4”). */
export function formatRemainingSubtasksLabel(remainingCount: number): string {
  return `i jeszcze ${remainingCount}`;
}

/** Tytuł powiadomienia po utworzeniu zadania (z liczbą podzadań, gdy powstały). */
export function formatCreatedIssueToastTitle(identifier: string, createdSubtaskCount: number): string {
  if (createdSubtaskCount > 0) {
    return `Utworzono zadanie ${identifier} i ${formatSubtaskCount(createdSubtaskCount)}`;
  }
  return `Utworzono zadanie ${identifier}`;
}

export type TemplateSubtaskDueMode = "none" | "same_day" | "before" | "after";

/** Zamienia `dueOffsetDays` z API na stan pola wyboru i liczby dni w edytorze podzadania. */
export function dueOffsetDaysToForm(dueOffsetDays: number | null): {
  readonly dueMode: TemplateSubtaskDueMode;
  readonly dueDays: string;
} {
  if (dueOffsetDays === null) {
    return { dueMode: "none", dueDays: "" };
  }
  if (dueOffsetDays === 0) {
    return { dueMode: "same_day", dueDays: "" };
  }
  if (dueOffsetDays < 0) {
    return { dueMode: "before", dueDays: String(Math.abs(dueOffsetDays)) };
  }
  return { dueMode: "after", dueDays: String(dueOffsetDays) };
}

/** Waliduje tryb terminu i liczbę dni, zwracając `dueOffsetDays` do API albo błąd po polsku. */
export function parseTemplateSubtaskDueForm(
  dueMode: TemplateSubtaskDueMode,
  rawDays: string,
): { readonly valid: true; readonly value: number | null } | { readonly valid: false; readonly error: string } {
  if (dueMode === "none") {
    return { valid: true, value: null };
  }
  if (dueMode === "same_day") {
    return { valid: true, value: 0 };
  }
  const trimmed = rawDays.trim();
  const error = `Podaj liczbę dni od 1 do ${TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT}.`;
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT) {
    return { valid: false, error };
  }
  return { valid: true, value: dueMode === "before" ? -parsed : parsed };
}

/** Formatuje przesunięcie terminu podzadania w podglądzie (np. „3 dni robocze przed terminem”). */
export function formatSubtaskDueOffsetText(dueOffsetDays: number | null): string | null {
  if (dueOffsetDays === null) return null;
  if (dueOffsetDays === 0) return "w dniu terminu";
  if (dueOffsetDays < 0) {
    return `${formatBusinessDayCount(Math.abs(dueOffsetDays))} przed terminem`;
  }
  return `${formatBusinessDayCount(dueOffsetDays)} po terminie`;
}

/** Zamienia przypisanie podzadania na wartość listy wyboru „Osoba”. */
export function subtaskAssigneeToSelectValue(
  assigneeKind: TemplateSubtaskAssigneeKind,
  assigneeAccountId: string | null,
): string {
  if (assigneeKind === "ACCOUNT" && assigneeAccountId) {
    return `ACCOUNT:${assigneeAccountId}`;
  }
  return assigneeKind;
}

/** Zamienia wartość listy wyboru „Osoba” na parę `assigneeKind` i `assigneeAccountId`. */
export function selectValueToSubtaskAssignee(value: string): {
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly assigneeAccountId: string | null;
} {
  if (value.startsWith("ACCOUNT:")) {
    const accountId = value.slice("ACCOUNT:".length);
    if (accountId) {
      return { assigneeKind: "ACCOUNT", assigneeAccountId: accountId };
    }
    return { assigneeKind: "NONE", assigneeAccountId: null };
  }
  if (value === "PERSON" || value === "PERSON_MANAGER") {
    return { assigneeKind: value, assigneeAccountId: null };
  }
  return { assigneeKind: "NONE", assigneeAccountId: null };
}

/**
 * Formatuje podpis osoby przypisanej do podzadania w podglądzie formularza nowego zadania.
 * Osoba z listy i kierownik działu są znane tylko w automatycznych listach, więc tutaj podzadanie zostaje bez osoby.
 */
export function formatTemplateSubtaskAssigneePreview(
  subtask: Pick<IssueTemplateSubtask, "assigneeKind" | "assigneeAccountId">,
  members: readonly Pick<TeamMember, "accountId" | "firstName" | "lastName">[],
): string | null {
  if (subtask.assigneeKind === "NONE") return null;
  if (subtask.assigneeKind === "PERSON" || subtask.assigneeKind === "PERSON_MANAGER") return "Nieprzypisane";
  if (subtask.assigneeAccountId) {
    const member = members.find((item) => item.accountId === subtask.assigneeAccountId);
    return member ? formatMemberName(member) : "Osoba spoza zespołu";
  }
  return null;
}

export interface TemplateSubtaskFormRow {
  readonly clientKey: string;
  readonly title: string;
  readonly description: string;
  readonly showDescription: boolean;
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly assigneeAccountId: string | null;
  readonly dueMode: TemplateSubtaskDueMode;
  readonly dueDays: string;
}

export interface TemplateSubtaskRowErrors {
  readonly title?: string;
  readonly description?: string;
  readonly assigneeAccountId?: string;
  readonly dueDays?: string;
}

export type TemplateSubtaskFieldName = keyof TemplateSubtaskRowErrors;

export interface TemplateSubtaskFocusTarget {
  readonly clientKey: string;
  readonly field: TemplateSubtaskFieldName;
}

export function createEmptyTemplateSubtaskRow(clientKey: string): TemplateSubtaskFormRow {
  return {
    clientKey,
    title: "",
    description: "",
    showDescription: false,
    assigneeKind: "NONE",
    assigneeAccountId: null,
    dueMode: "none",
    dueDays: "",
  };
}

/** Zamienia listę podzadań z API na wiersze formularza ze stabilnymi kluczami (`subtask.id`). */
export function templateSubtasksToFormRows(subtasks: readonly IssueTemplateSubtask[]): TemplateSubtaskFormRow[] {
  return subtasks.map((subtask) => {
    const due = dueOffsetDaysToForm(subtask.dueOffsetDays);
    const description = subtask.description ?? "";
    return {
      clientKey: subtask.id,
      title: subtask.title,
      description,
      showDescription: description.length > 0,
      assigneeKind: subtask.assigneeKind,
      assigneeAccountId: subtask.assigneeKind === "ACCOUNT" ? subtask.assigneeAccountId : null,
      dueMode: due.dueMode,
      dueDays: due.dueDays,
    };
  });
}

const SUBTASK_VALIDATION_FIELD_ORDER: readonly TemplateSubtaskFieldName[] = [
  "title",
  "assigneeAccountId",
  "dueDays",
  "description",
];

/** Waliduje wszystkie wiersze podzadań i buduje tablicę gotową do wysłania w API. */
export function validateAndBuildTemplateSubtasks(rows: readonly TemplateSubtaskFormRow[]):
  | { readonly valid: true; readonly subtasks: IssueTemplateSubtaskInput[] }
  | {
      readonly valid: false;
      readonly errorsByKey: Record<string, TemplateSubtaskRowErrors>;
      readonly firstError: TemplateSubtaskFocusTarget;
    } {
  const errorsByKey: Record<string, TemplateSubtaskRowErrors> = {};
  let firstError: TemplateSubtaskFocusTarget | null = null;
  const subtasks: IssueTemplateSubtaskInput[] = [];

  for (const row of rows) {
    const rowErrors: {
      title?: string;
      description?: string;
      assigneeAccountId?: string;
      dueDays?: string;
    } = {};

    const trimmedTitle = row.title.trim();
    if (!trimmedTitle) {
      rowErrors.title = "Podaj tytuł podzadania.";
    } else if (trimmedTitle.length > 255) {
      rowErrors.title = "Tytuł podzadania może mieć najwyżej 255 znaków.";
    }

    if (row.assigneeKind === "ACCOUNT" && !row.assigneeAccountId) {
      rowErrors.assigneeAccountId = "Wybierz osobę przypisaną.";
    }

    const parsedDue = parseTemplateSubtaskDueForm(row.dueMode, row.dueDays);
    if (!parsedDue.valid) {
      rowErrors.dueDays = parsedDue.error;
    }

    if (row.description.length > 10_000) {
      rowErrors.description = "Opis podzadania może mieć najwyżej 10 000 znaków.";
    }

    const hasRowError = Object.keys(rowErrors).length > 0;
    if (hasRowError) {
      errorsByKey[row.clientKey] = rowErrors;
      if (!firstError) {
        const firstField = SUBTASK_VALIDATION_FIELD_ORDER.find((field) => Boolean(rowErrors[field]));
        if (firstField) {
          firstError = { clientKey: row.clientKey, field: firstField };
        }
      }
    } else if (parsedDue.valid) {
      subtasks.push({
        title: trimmedTitle,
        description: row.description.trim().length > 0 ? row.description : null,
        assigneeKind: row.assigneeKind,
        assigneeAccountId: row.assigneeKind === "ACCOUNT" ? row.assigneeAccountId : null,
        dueOffsetDays: parsedDue.value,
      });
    }
  }

  if (firstError) {
    return { valid: false, errorsByKey, firstError };
  }

  return { valid: true, subtasks };
}

const API_SUBTASK_FIELD_PATTERN = /^subtasks\.(\d+)\.([a-zA-Z0-9_]+)$/;

const API_SUBTASK_FIELD_MAP: Record<string, TemplateSubtaskFieldName> = {
  title: "title",
  description: "description",
  assigneeAccountId: "assigneeAccountId",
  assigneeKind: "assigneeAccountId",
  dueOffsetDays: "dueDays",
};

/**
 * Przypisuje szczegóły błędów API `subtasks.<n>.<field>` do odpowiednich wierszy edytora.
 * Pozostałe błędy zwraca w `unmatchedMessages`.
 */
export function mapApiSubtaskErrors(
  details: readonly ApiErrorDetail[],
  rows: readonly Pick<TemplateSubtaskFormRow, "clientKey">[],
): {
  readonly errorsByKey: Record<string, TemplateSubtaskRowErrors>;
  readonly firstError: TemplateSubtaskFocusTarget | null;
  readonly unmatchedMessages: string[];
} {
  const errorsByKey: Record<string, { [K in TemplateSubtaskFieldName]?: string }> = {};
  let firstError: TemplateSubtaskFocusTarget | null = null;
  const unmatchedMessages: string[] = [];

  for (const detail of details) {
    const match = detail.field ? API_SUBTASK_FIELD_PATTERN.exec(detail.field) : null;
    if (match) {
      const index = Number(match[1]);
      const apiField = match[2]!;
      const targetField = API_SUBTASK_FIELD_MAP[apiField];
      const row = Number.isInteger(index) && index >= 0 ? rows[index] : undefined;
      if (row && targetField) {
        const existing = errorsByKey[row.clientKey] ?? {};
        if (!existing[targetField]) {
          existing[targetField] = detail.message;
        }
        errorsByKey[row.clientKey] = existing;
        if (!firstError) {
          firstError = { clientKey: row.clientKey, field: targetField };
        }
        continue;
      }
    }
    if (detail.message) {
      unmatchedMessages.push(detail.message);
    }
  }

  return { errorsByKey, firstError, unmatchedMessages };
}

/** Sprawdza, czy dowolny wiersz używa przypisania z automatycznych list przyjęć i odejść. */
export function hasAutomaticListAssignee(rows: readonly Pick<TemplateSubtaskFormRow, "assigneeKind">[]): boolean {
  return rows.some((row) => row.assigneeKind === "PERSON" || row.assigneeKind === "PERSON_MANAGER");
}

/** Zwraca podpowiedzi dotyczące podzadań w formularzu nowego zadania. */
export function getCreateIssueSubtasksHints(
  subtasks: readonly IssueTemplateSubtask[],
  options: {
    readonly dueDate: string;
    readonly memberAccountIds: ReadonlySet<string>;
  },
): {
  readonly needsDueDate: boolean;
  readonly hasOutOfTeamAssignee: boolean;
} {
  const needsDueDate =
    options.dueDate.trim().length === 0 && subtasks.some((subtask) => subtask.dueOffsetDays !== null);
  const hasOutOfTeamAssignee = subtasks.some(
    (subtask) =>
      subtask.assigneeKind === "ACCOUNT" &&
      (!subtask.assigneeAccountId || !options.memberAccountIds.has(subtask.assigneeAccountId)),
  );
  return { needsDueDate, hasOutOfTeamAssignee };
}
