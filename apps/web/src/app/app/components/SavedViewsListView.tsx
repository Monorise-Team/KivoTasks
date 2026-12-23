"use client";

import type { SavedView, Team } from "@kivotasks/client";
import { Badge, Banner, Button, Card, EmptyState, Skeleton } from "@monorise-team/ui";
import { Bookmark, Kanban, ListTodo, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { APP_PATHS } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import { formatSavedViewLayoutLabel, partitionSavedViews } from "../saved-views-ui";

export function SavedViewsListView() {
  const { me, savedViews, savedViewsLoading, savedViewsError, reloadSavedViews, teams } = useKivoTasks();

  const teamById = useMemo(() => {
    const map = new Map<string, Team>();
    for (const team of teams) {
      map.set(team.id.toLowerCase(), team);
    }
    return map;
  }, [teams]);

  const { personal, teamGroups } = useMemo(() => partitionSavedViews(savedViews), [savedViews]);
  const teamViewsCount = useMemo(() => teamGroups.reduce((sum, group) => sum + group.views.length, 0), [teamGroups]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-text-primary">Widoki</h1>
          <p className="text-sm text-text-secondary">
            Zapisane zestawy filtrów i sortowania listy lub tablicy zadań, osobiste oraz udostępnione zespołom.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw aria-hidden />}
          disabled={savedViewsLoading}
          onClick={() => void reloadSavedViews()}
        >
          Odśwież
        </Button>
      </div>

      {savedViewsError ? <Banner tone="danger" message={savedViewsError} /> : null}

      {savedViewsLoading && savedViews.length === 0 ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie zapisanych widoków">
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          {me.support ? null : (
            <section aria-labelledby="personal-views-heading" className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2 px-1">
                <h2 id="personal-views-heading" className="text-sm font-semibold text-text-primary">
                  Moje widoki
                </h2>
                <Badge tone="neutral">{personal.length}</Badge>
              </div>

              {personal.length === 0 ? (
                <Card surface="middle" className="p-6">
                  <EmptyState
                    icon={<Bookmark aria-hidden />}
                    title="Brak widoków osobistych"
                    description="Ustaw filtry na liście zadań zespołu, tablicy albo w „Moich zadaniach” i kliknij „Zapisz jako widok”."
                    action={
                      <Button asChild variant="secondary">
                        <Link href={APP_PATHS.myIssues}>Przejdź do moich zadań</Link>
                      </Button>
                    }
                  />
                </Card>
              ) : (
                <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                  {personal.map((view) => (
                    <SavedViewRow key={view.id} view={view} teamById={teamById} />
                  ))}
                </div>
              )}
            </section>
          )}

          <section aria-labelledby="team-views-heading" className="flex flex-col gap-3">
            <div className="flex items-center gap-2 px-1">
              <h2 id="team-views-heading" className="text-sm font-semibold text-text-primary">
                Widoki zespołów
              </h2>
              <Badge tone="neutral">{teamViewsCount}</Badge>
            </div>

            {teamGroups.length === 0 ? (
              <Card surface="middle" className="p-6">
                <EmptyState
                  icon={<Bookmark aria-hidden />}
                  title="Brak widoków zespołów"
                  description="Widoki udostępnione zespołowi pojawią się tutaj dla wszystkich członków mających dostęp do jego zadań."
                />
              </Card>
            ) : (
              <div className="flex flex-col gap-4">
                {teamGroups.map((group) => (
                  <div key={group.team.id} className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 px-1">
                      <Badge tone="accent" className="px-1.5 font-mono text-[11px]">
                        {group.team.key}
                      </Badge>
                      <h3 className="text-sm font-medium text-text-primary">{group.team.name}</h3>
                      <Badge tone="neutral">{group.views.length}</Badge>
                    </div>
                    <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                      {group.views.map((view) => (
                        <SavedViewRow key={view.id} view={view} teamById={teamById} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function SavedViewRow({ view, teamById }: { view: SavedView; teamById: ReadonlyMap<string, Team> }) {
  const filterTeam = view.filters.teamId ? teamById.get(view.filters.teamId.toLowerCase()) : undefined;
  const teamLabel = view.team ? view.team.key : filterTeam ? filterTeam.key : "Wszystkie zespoły";

  return (
    <Link
      href={APP_PATHS.viewDetail(view.id)}
      className="mr-row mr-press flex items-start justify-between gap-4 px-4 py-3 transition-colors hover:bg-bg-hover"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-control border border-border-primary bg-bg-tertiary text-text-secondary">
          {view.layout === "BOARD" ? (
            <Kanban className="size-4" aria-hidden />
          ) : (
            <ListTodo className="size-4" aria-hidden />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-text-primary">{view.name}</span>
          </div>
          {view.description ? <p className="line-clamp-2 text-xs text-text-secondary">{view.description}</p> : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs text-text-secondary">
        <Badge tone={view.team || filterTeam ? "accent" : "neutral"} className="font-mono text-[11px]">
          {teamLabel}
        </Badge>
        <Badge tone="neutral">{formatSavedViewLayoutLabel(view.layout)}</Badge>
        <span className="text-text-tertiary">{view.owner.name}</span>
      </div>
    </Link>
  );
}
