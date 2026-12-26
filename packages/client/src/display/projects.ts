import type { ProjectSummary } from "@kivotasks/contracts";

/**
 * Filtruje projekty dostępne do przypisania dla zadania danego zespołu:
 * wyłącznie niezarchiwizowane projekty obejmujące wskazany zespół.
 */
export function filterAssignableProjectsForTeam(projects: readonly ProjectSummary[], teamId: string): ProjectSummary[] {
  const targetTeamId = teamId.trim().toLowerCase();
  if (!targetTeamId) return [];

  return projects
    .filter(
      (project) => project.archivedAt === null && project.teams.some((team) => team.id.toLowerCase() === targetTeamId),
    )
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name, "pl") || a.id.localeCompare(b.id);
    });
}
