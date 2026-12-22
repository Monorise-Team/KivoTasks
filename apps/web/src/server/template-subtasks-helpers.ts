import type { TemplateSubtaskAssigneeKind } from "@kivotasks/contracts";
import { addBusinessDays, previousBusinessDay } from "./due-reminders-helpers";
import type { SlaClock } from "./sla-helpers";

/** Definicja podzadania z szablonu przed wyliczeniem osoby i terminu. */
export interface TemplateSubtaskSource {
  readonly title: string;
  readonly description: string | null;
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly assigneeAccountId: string | null;
  readonly dueOffsetDays: number | null;
}

/** Zaplanowane podzadanie gotowe do zapisu w tabeli `issues`. */
export interface PlannedSubtask {
  readonly title: string;
  readonly description: string | null;
  readonly assigneeAccountId: string | null;
  /** Data terminu `YYYY-MM-DD` albo `null` (bez terminu). */
  readonly dueDate: string | null;
}

export interface PlanTemplateSubtasksParams {
  /** Data odniesienia `YYYY-MM-DD`; gdy `null`, wszystkie podzadania dostają `dueDate: null`. */
  readonly referenceDate: string | null;
  /** Zegar firmy wymagany wyłącznie, gdy `referenceDate !== null` i któreś podzadanie ma `dueOffsetDays !== 0`. */
  readonly clock: SlaClock | null;
  /** Konta członków zespołu, które można przypisać; każda inna osoba zostaje pominięta (`null`). */
  readonly assignableAccountIds: ReadonlySet<string>;
  /** Konto osoby, której dotyczy lista automatyczna (`PERSON`); `null` przy ręcznym użyciu szablonu. */
  readonly personAccountId: string | null;
  /** Konto kierownika działu, do którego trafia osoba (`PERSON_MANAGER`); `null` przy ręcznym użyciu szablonu. */
  readonly personManagerAccountId: string | null;
}

/**
 * Przesuwa datę `YYYY-MM-DD` o `offset` dni roboczych firmy:
 * - `0` zwraca dokładnie tę samą datę (nawet jeśli wypada w dzień wolny),
 * - wartość dodatnia idzie do przodu przez `addBusinessDays`,
 * - wartość ujemna cofa się przez `previousBusinessDay`.
 */
export function shiftBusinessDays(dateYmd: string, offset: number, clock: SlaClock): string {
  if (offset === 0) return dateYmd;
  if (offset > 0) return addBusinessDays(dateYmd, offset, clock);
  let date = dateYmd;
  for (let i = 0; i < -offset; i += 1) {
    date = previousBusinessDay(date, clock);
  }
  return date;
}

function resolveCandidateAssignee(
  subtask: TemplateSubtaskSource,
  params: Pick<PlanTemplateSubtasksParams, "personAccountId" | "personManagerAccountId">,
): string | null {
  switch (subtask.assigneeKind) {
    case "NONE":
      return null;
    case "ACCOUNT":
      return subtask.assigneeAccountId;
    case "PERSON":
      return params.personAccountId;
    case "PERSON_MANAGER":
      return params.personManagerAccountId;
  }
}

/**
 * Zamienia podzadania szablonu na listę podzadań do utworzenia (czysta funkcja bez I/O).
 * Osoby spoza `assignableAccountIds` (w tym nieobecne w zespole albo `PERSON`/`PERSON_MANAGER` bez konta)
 * dostają `assigneeAccountId: null`. Zachowuje kolejność wejściową.
 */
export function planTemplateSubtasks(
  subtasks: readonly TemplateSubtaskSource[],
  params: PlanTemplateSubtasksParams,
): PlannedSubtask[] {
  const allowedAccounts = new Set<string>();
  for (const id of params.assignableAccountIds) {
    allowedAccounts.add(id.toLowerCase());
  }

  return subtasks.map((subtask) => {
    const candidate = resolveCandidateAssignee(subtask, params);
    const assigneeAccountId = candidate !== null && allowedAccounts.has(candidate.toLowerCase()) ? candidate : null;

    let dueDate: string | null = null;
    if (params.referenceDate !== null && subtask.dueOffsetDays !== null) {
      if (subtask.dueOffsetDays === 0) {
        dueDate = params.referenceDate;
      } else {
        if (!params.clock) {
          throw new Error("Brak zegara firmy do wyliczenia przesunięcia terminu podzadania");
        }
        dueDate = shiftBusinessDays(params.referenceDate, subtask.dueOffsetDays, params.clock);
      }
    }

    return {
      title: subtask.title,
      description: subtask.description,
      assigneeAccountId,
      dueDate,
    };
  });
}
