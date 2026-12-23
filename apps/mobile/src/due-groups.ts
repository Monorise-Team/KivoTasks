import type { IssueListItem } from "@kivotasks/client";

export type DueGroupKey = "overdue" | "today" | "week" | "later" | "none";

const TITLES: Record<DueGroupKey, string> = {
  overdue: "Po terminie",
  today: "Dziś",
  week: "Ten tydzień",
  later: "Później",
  none: "Bez terminu",
};

const ORDER = Object.keys(TITLES) as DueGroupKey[];

/** Niedziela tygodnia, w którym jest `today` (`RRRR-MM-DD`). */
export function endOfWeek(today: string): string {
  const date = new Date(`${today}T00:00:00.000Z`);
  const daysLeft = (7 - date.getUTCDay()) % 7;
  date.setUTCDate(date.getUTCDate() + daysLeft);
  return date.toISOString().slice(0, 10);
}

export function dueGroup(dueDate: string | null, today: string): DueGroupKey {
  if (!dueDate) return "none";
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "today";
  return dueDate <= endOfWeek(today) ? "week" : "later";
}

export interface DueSection {
  readonly key: DueGroupKey;
  readonly title: string;
  readonly data: readonly IssueListItem[];
}

/** Zadania w grupach „Moich zadań”; puste grupy pomijamy, a kolejność w grupie zostaje z serwera. */
export function groupByDueDate(issues: readonly IssueListItem[], today: string): DueSection[] {
  return ORDER.map((key) => ({
    key,
    title: TITLES[key],
    data: issues.filter((issue) => dueGroup(issue.dueDate, today) === key),
  })).filter((section) => section.data.length > 0);
}
