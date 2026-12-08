import type { IssueDetail, IssueListQuery, WorkflowState } from "@kivotasks/client";
import { isPolishFew } from "./cycle-ui";
import type { IssueListFilters } from "./issue-ui";

/** Akcje kolejki triage dostępne pod skrótami `1`, `2` i `3` (ADR-0108). */
export type TriageAction = "accept" | "duplicate" | "decline";

export const TRIAGE_ACTION_SHORTCUTS: Readonly<Record<TriageAction, string>> = {
  accept: "1",
  duplicate: "2",
  decline: "3",
};

export const TRIAGE_ACTION_LABELS: Readonly<Record<TriageAction, string>> = {
  accept: "Przyjmij",
  duplicate: "Duplikat",
  decline: "Odrzuć",
};

/** „1 zgłoszenie”, „3 zgłoszenia”, „5 zgłoszeń” (także 0). */
export function formatTriagePendingCount(count: number): string {
  if (count === 1) return "1 zgłoszenie";
  return isPolishFew(count) ? `${count} zgłoszenia` : `${count} zgłoszeń`;
}

/** Zamienia klawisz na akcję kolejki triage (`1` przyjmij, `2` duplikat, `3` odrzuć). */
export function resolveTriageShortcut(key: string): TriageAction | null {
  switch (key) {
    case "1":
      return "accept";
    case "2":
      return "duplicate";
    case "3":
      return "decline";
    default:
      return null;
  }
}

function sortStates(states: readonly WorkflowState[]): WorkflowState[] {
  return [...states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
}

/** Statusy, do których można przyjąć zgłoszenie: wszystkie statusy zespołu poza kategorią `TRIAGE`. */
export function selectableAcceptStates(states: readonly WorkflowState[]): WorkflowState[] {
  return sortStates(states).filter((state) => state.category !== "TRIAGE");
}

/** Domyślny status przyjęcia jak w Linear: pierwszy „Do zrobienia”, potem backlog, potem pierwszy dostępny. */
export function pickDefaultAcceptStateId(states: readonly WorkflowState[]): string {
  const selectable = selectableAcceptStates(states);
  return (
    selectable.find((state) => state.category === "UNSTARTED")?.id ??
    selectable.find((state) => state.category === "BACKLOG")?.id ??
    selectable[0]?.id ??
    ""
  );
}

/** Czy osoba ogląda zadanie tylko jako zgłaszający (bez dostępu do zespołu). */
export function isRequesterView(issue: Pick<IssueDetail, "viewerAccess">): boolean {
  return issue.viewerAccess === "REQUESTER";
}

/**
 * Zapytanie listy „Moje zgłoszenia” (`requester=me`). Serwer łączy je tylko z zespołem, kategorią statusu,
 * wyszukiwaniem, zakończonymi i sortowaniem, więc pozostałe filtry listy pomijamy.
 */
export function toRequesterIssueListQuery(
  filters: Pick<IssueListFilters, "sort" | "stateCategory" | "q" | "includeCompleted"> & {
    readonly includeArchived?: boolean;
  },
  cursor?: string,
): IssueListQuery {
  const query: IssueListQuery = { requester: "me", sort: filters.sort, limit: 50 };
  if (filters.stateCategory) query.stateCategory = filters.stateCategory;
  if (filters.q.trim()) query.q = filters.q.trim();
  if (filters.includeCompleted) query.includeCompleted = true;
  if (filters.includeArchived) query.archived = "include";
  if (cursor) query.cursor = cursor;
  return query;
}
