import type { CreateIssueInput, IssuePriorityValue } from "@kivotasks/client";

export interface NewIssueFormValues {
  readonly teamId: string;
  readonly title: string;
  readonly description: string;
  readonly stateId: string;
  readonly priority: IssuePriorityValue;
  readonly assigneeAccountId: string | null;
  readonly dueDate: string | null;
  readonly projectId: string | null;
  readonly labelIds: readonly string[];
}

/**
 * Buduje treść `POST /issues`. Zespół z kolejki triage przyjmuje wyłącznie tytuł, opis i priorytet;
 * wysłanie pozostałych pól odrzuciłby serwer.
 */
export function buildCreateIssueInput(
  values: NewIssueFormValues,
  options: { readonly isIntake: boolean },
): CreateIssueInput {
  const description = values.description.trim().length > 0 ? values.description : null;
  if (options.isIntake) {
    return {
      teamId: values.teamId,
      title: values.title.trim(),
      description,
      priority: values.priority,
    };
  }
  return {
    teamId: values.teamId,
    title: values.title.trim(),
    description,
    stateId: values.stateId || undefined,
    priority: values.priority,
    assigneeAccountId: values.assigneeAccountId || null,
    labelIds: [...values.labelIds],
    dueDate: values.dueDate || null,
    projectId: values.projectId || null,
  };
}

/** Czy osoba zmieniła coś w formularzu poza domyślnym zespołem i statusem. */
export function isNewIssueDirty(values: Omit<NewIssueFormValues, "teamId" | "stateId">, photoCount: number): boolean {
  return Boolean(
    values.title.trim() ||
    values.description.trim() ||
    values.priority !== 0 ||
    values.assigneeAccountId ||
    values.dueDate ||
    values.projectId ||
    values.labelIds.length > 0 ||
    photoCount > 0,
  );
}

/** Komunikat po utworzeniu zadania, gdy część zdjęć nie została wysłana. */
export function formatUploadFailuresMessage(failedNames: readonly string[]): string {
  if (failedNames.length === 1) {
    return `Zadanie zostało utworzone, ale nie udało się wysłać zdjęcia: ${failedNames[0]}.`;
  }
  return `Zadanie zostało utworzone, ale nie udało się wysłać zdjęć: ${failedNames.join(", ")}.`;
}
