import type { IssueTemplate, Label, ProjectSummary, TeamMember, WorkflowState } from "@kivotasks/client";
import { resolveDefaultWorkflowStateId } from "./issue-ui";

export type SkippedTemplateField = "assignee" | "project" | "state" | "labels";

export interface ApplyIssueTemplateContext {
  readonly states: readonly (Pick<WorkflowState, "id" | "category" | "position"> & {
    readonly createdAt?: string;
  })[];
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
  const defaultStateId =
    resolveDefaultWorkflowStateId(
      context.states.map((state) => ({
        ...state,
        createdAt: state.createdAt ?? "",
      })) as unknown as readonly WorkflowState[],
    ) ?? "";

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
