import type { ProjectProgress, ProjectStatus } from "@kivotasks/contracts";

export interface ProjectLifecycleTimestamps {
  startedAt: Date | null;
  completedAt: Date | null;
  canceledAt: Date | null;
}

export interface ProjectIssueCounts {
  total: number;
  completed: number;
  canceled: number;
}

/**
 * Wylicza postęp projektu albo kamienia milowego na podstawie liczby nieusuniętych zadań.
 * Mianownik to `total - canceled`; gdy wynosi 0, procent postępu to 0.
 */
export function computeProjectProgress(counts: ProjectIssueCounts): ProjectProgress {
  const total = Math.max(0, Math.trunc(counts.total));
  const completed = Math.max(0, Math.min(total, Math.trunc(counts.completed)));
  const canceled = Math.max(0, Math.min(total - completed, Math.trunc(counts.canceled)));
  const active = Math.max(0, total - canceled);
  const percent = active === 0 ? 0 : Math.min(100, Math.max(0, Math.round((completed / active) * 100)));
  return { total, completed, canceled, percent };
}

/**
 * Wylicza automatyczne znaczniki czasu projektu (`startedAt`, `completedAt`, `canceledAt`)
 * dla docelowego statusu projektu:
 * - `STARTED`: ustawia `startedAt` jeśli dotąd puste, czyści `completedAt` i `canceledAt`,
 * - `COMPLETED`: ustawia `completedAt` jeśli dotąd puste, czyści `canceledAt`, zachowuje `startedAt`,
 * - `CANCELED`: ustawia `canceledAt` jeśli dotąd puste, czyści `completedAt`, zachowuje `startedAt`,
 * - `BACKLOG` / `PLANNED` / `PAUSED`: czyści `completedAt` i `canceledAt`, zachowuje `startedAt`.
 */
export function computeProjectStatusTimestamps(
  status: ProjectStatus,
  current: ProjectLifecycleTimestamps,
  now = new Date(),
): ProjectLifecycleTimestamps {
  switch (status) {
    case "STARTED":
      return {
        startedAt: current.startedAt ?? now,
        completedAt: null,
        canceledAt: null,
      };
    case "COMPLETED":
      return {
        startedAt: current.startedAt,
        completedAt: current.completedAt ?? now,
        canceledAt: null,
      };
    case "CANCELED":
      return {
        startedAt: current.startedAt,
        completedAt: null,
        canceledAt: current.canceledAt ?? now,
      };
    case "BACKLOG":
    case "PLANNED":
    case "PAUSED":
      return {
        startedAt: current.startedAt,
        completedAt: null,
        canceledAt: null,
      };
  }
}
