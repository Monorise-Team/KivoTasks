"use client";

import { INITIATIVE_STATUSES, type InitiativeStatus, type InitiativeSummary } from "@kivotasks/client";
import { Avatar, Badge, Banner, Button, Card, Checkbox, EmptyState, Select, Skeleton, cn } from "@monorise-team/ui";
import { Calendar, CalendarOff, Plus, RefreshCw, Target, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  DEFAULT_INITIATIVE_LIST_FILTERS,
  INITIATIVE_STATUS_LABELS,
  formatInitiativeProjectCount,
  hasActiveInitiativeFilters,
  parseInitiativeListFilters,
  serializeInitiativeListFilters,
  toApiInitiativeListQuery,
  type InitiativeListFilters,
} from "../initiative-ui";
import { findCompanyDayOff, formatCompanyDayOffLabel } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import { formatProjectDate } from "../project-ui";
import { InitiativeFormDialog } from "./InitiativeFormDialog";
import { InitiativeStatusBadge, ProjectHealthBadge, ProjectProgressDisplay } from "./IssueBadges";

export function InitiativesListView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { client, todayYmd, canRead, canManageInitiatives, initiativesRevision, projectsRevision } = useKivoTasks();

  const canViewInitiatives = canRead || canManageInitiatives;
  const filters = useMemo(() => parseInitiativeListFilters(searchParams), [searchParams]);
  const apiQuery = useMemo(() => toApiInitiativeListQuery(filters), [filters]);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  const fetchKey = useMemo(
    () => `${JSON.stringify(apiQuery)}#${initiativesRevision}#${projectsRevision}#${manualRefreshCount}`,
    [apiQuery, initiativesRevision, projectsRevision, manualRefreshCount],
  );

  const [listState, setListState] = useState<{
    readonly key: string;
    readonly initiatives: readonly InitiativeSummary[];
    readonly error: string | null;
  } | null>(null);

  const updateFilters = useCallback(
    (patch: Partial<InitiativeListFilters>) => {
      const next: InitiativeListFilters = { ...filters, ...patch };
      const serialized = serializeInitiativeListFilters(next);
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [filters, pathname, router],
  );

  useEffect(() => {
    if (!canViewInitiatives) return;
    let cancelled = false;
    client.initiatives
      .list(apiQuery)
      .then((result) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          initiatives: result.initiatives,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          initiatives: [],
          error: formatApiError(error, "Nie udało się pobrać listy inicjatyw."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canViewInitiatives, client, apiQuery, fetchKey]);

  const settled = listState?.key === fetchKey ? listState : null;
  const loading = canViewInitiatives && !settled;
  const initiatives = useMemo(() => settled?.initiatives ?? [], [settled]);
  const error = settled?.error ?? null;

  const targetDates = useMemo(() => initiatives.map((item) => item.targetDate), [initiatives]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(targetDates);
  const filtersActive = hasActiveInitiativeFilters(filters);

  if (!canViewInitiatives) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
          <h1 className="text-xl font-semibold text-text-primary">Inicjatywy</h1>
        </div>
        <Banner
          tone="warning"
          message="Twoja rola nie obejmuje podglądu inicjatyw i projektów. Jeśli zarządzasz zespołami, przejdź do sekcji Zespoły."
        />
        <div>
          <Button asChild variant="secondary">
            <Link href={APP_PATHS.teams}>Przejdź do zespołów</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Nagłówek strony */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-text-primary">Inicjatywy</h1>
          <p className="text-sm text-text-secondary">
            Grupuj projekty firmy wokół jednego celu i śledź ich łączny postęp oraz kondycję.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw aria-hidden />}
            disabled={loading}
            onClick={() => setManualRefreshCount((prev) => prev + 1)}
          >
            Odśwież
          </Button>
          {canManageInitiatives ? (
            <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={() => setCreateOpen(true)}>
              Nowa inicjatywa
            </Button>
          ) : null}
        </div>
      </div>

      {/* Pasek filtrów */}
      <div className="flex flex-wrap items-center gap-2 rounded-card border border-border-primary bg-bg-secondary/50 p-3.5">
        <div className="w-44">
          <Select
            aria-label="Filtr statusu inicjatywy"
            value={filters.status}
            onChange={(event) => updateFilters({ status: event.target.value as InitiativeStatus | "" })}
          >
            <option value="">Wszystkie statusy</option>
            {INITIATIVE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {INITIATIVE_STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center px-1">
          <Checkbox
            label="Pokaż archiwum"
            checked={filters.includeArchived}
            onCheckedChange={(checked) => updateFilters({ includeArchived: checked === true })}
          />
        </div>

        {filtersActive ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<X aria-hidden />}
            onClick={() => updateFilters(DEFAULT_INITIATIVE_LIST_FILTERS)}
          >
            Wyczyść filtry
          </Button>
        ) : null}
      </div>

      {error ? (
        <Banner
          tone="danger"
          message={error}
          onDismiss={() => setListState((prev) => (prev ? { ...prev, error: null } : prev))}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie listy inicjatyw">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : initiatives.length === 0 ? (
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<Target aria-hidden />}
            title={filtersActive ? "Brak inicjatyw pasujących do filtrów" : "Brak inicjatyw"}
            description={
              filtersActive
                ? "Zmień lub wyczyść filtry albo włącz opcję „Pokaż archiwum”, aby zobaczyć więcej wyników."
                : canManageInitiatives
                  ? "Utwórz pierwszą inicjatywę, aby połączyć powiązane projekty wokół wspólnego celu."
                  : "W firmie nie ma jeszcze żadnych aktywnych inicjatyw."
            }
            action={
              filtersActive ? (
                <Button variant="secondary" onClick={() => updateFilters(DEFAULT_INITIATIVE_LIST_FILTERS)}>
                  Wyczyść filtry
                </Button>
              ) : canManageInitiatives ? (
                <Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setCreateOpen(true)}>
                  Nowa inicjatywa
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div
          className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
          role="region"
          aria-label="Lista inicjatyw"
        >
          {/* Nagłówek kolumn na większych ekranach */}
          <div className="hidden grid-cols-[minmax(0,2fr)_7.5rem_minmax(0,1fr)_5.5rem_9.5rem_7.5rem_6rem] items-center gap-3 bg-bg-tertiary/45 px-4 py-2 text-xs font-medium text-text-tertiary xl:grid">
            <span>Inicjatywa</span>
            <span>Status</span>
            <span>Właściciel</span>
            <span>Termin</span>
            <span>Postęp</span>
            <span>Kondycja</span>
            <span>Projekty</span>
          </div>

          {initiatives.map((initiative) => {
            const targetDayOff = findCompanyDayOff(initiative.targetDate, companyDaysOffByDate);
            const targetDayOffLabel = targetDayOff ? formatCompanyDayOffLabel(targetDayOff) : null;
            const targetTitle = initiative.targetDate
              ? targetDayOffLabel
                ? `Data docelowa: ${initiative.targetDate}. ${targetDayOffLabel}`
                : `Data docelowa: ${initiative.targetDate}`
              : undefined;

            return (
              <div
                key={initiative.id}
                className={cn(
                  "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-row-hover xl:grid xl:grid-cols-[minmax(0,2fr)_7.5rem_minmax(0,1fr)_5.5rem_9.5rem_7.5rem_6rem] xl:gap-x-3",
                  initiative.archivedAt !== null && "opacity-75",
                )}
              >
                {/* Nazwa */}
                <div className="flex min-w-0 basis-full items-center gap-2.5 xl:basis-auto">
                  <Target className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                  <Link
                    href={APP_PATHS.initiativeDetail(initiative.id)}
                    className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
                  >
                    {initiative.name}
                  </Link>
                  {initiative.archivedAt !== null ? (
                    <Badge tone="neutral" className="shrink-0">
                      Zarchiwizowana
                    </Badge>
                  ) : null}
                </div>

                {/* Status */}
                <div className="flex items-center">
                  <InitiativeStatusBadge status={initiative.status} />
                </div>

                {/* Właściciel */}
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-text-secondary">
                  {initiative.owner ? (
                    <>
                      <Avatar name={initiative.owner.name} seed={initiative.owner.accountId} size="sm" />
                      <span className="truncate" title={initiative.owner.name}>
                        {initiative.owner.name}
                      </span>
                    </>
                  ) : (
                    <span className="text-text-tertiary">Brak</span>
                  )}
                </div>

                {/* Termin */}
                <div className="flex items-center">
                  {initiative.targetDate ? (
                    <span
                      title={targetTitle}
                      aria-label={targetDayOffLabel ? targetTitle : undefined}
                      className={cn(
                        "inline-flex items-center gap-1 text-xs tabular-nums",
                        targetDayOff ? "font-medium text-warning" : "text-text-secondary",
                      )}
                    >
                      {targetDayOff ? (
                        <CalendarOff className="size-3.5 shrink-0" aria-hidden />
                      ) : (
                        <Calendar className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
                      )}
                      <span>{formatProjectDate(initiative.targetDate, todayYmd)}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-text-tertiary">Brak</span>
                  )}
                </div>

                {/* Postęp */}
                <ProjectProgressDisplay progress={initiative.progress} className="w-40 xl:w-auto" />

                {/* Kondycja */}
                <div className="flex items-center">
                  {initiative.health ? (
                    <ProjectHealthBadge health={initiative.health} />
                  ) : (
                    <span className="text-xs text-text-tertiary">Brak</span>
                  )}
                </div>

                {/* Liczba projektów */}
                <div className="flex items-center">
                  <span className="text-xs text-text-secondary tabular-nums">
                    {formatInitiativeProjectCount(initiative.projectIds.length)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {canManageInitiatives ? <InitiativeFormDialog open={createOpen} onOpenChange={setCreateOpen} /> : null}
    </div>
  );
}
