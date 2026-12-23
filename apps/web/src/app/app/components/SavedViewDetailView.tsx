"use client";

import { ApiError, type SavedView, type SavedViewLayout } from "@kivotasks/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Skeleton,
  useToast,
} from "@monorise-team/ui";
import {
  ArrowLeft,
  Bookmark,
  ChevronRight,
  Kanban,
  ListTodo,
  Lock,
  MoreHorizontal,
  Pencil,
  Save,
  Share2,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  parseIssueListFilters,
  serializeIssueListFilters,
  type IssueListFilters,
} from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import {
  formatSavedViewLayoutLabel,
  hasSavedViewChanges,
  hasUrlFilterParams,
  isSavedViewOwner,
  issueFiltersToSavedViewFilters,
  prepareFiltersForTeamChange,
  savedViewToIssueFilters,
} from "../saved-views-ui";
import { SavedViewIssuesList } from "./IssueListView";
import { RenameSavedViewDialog, SaveViewDialog, ShareSavedViewDialog } from "./SavedViewDialogs";
import { SavedViewBoard } from "./TeamBoardView";

export function SavedViewDetailView({ viewId }: { viewId: string }) {
  const { client } = useKivoTasks();
  const [manualReload, setManualReload] = useState(0);
  const fetchKey = `${viewId}#${manualReload}`;

  const [loadState, setLoadState] = useState<{
    readonly key: string;
    readonly view: SavedView | null;
    readonly error: { readonly status: number; readonly message: string } | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.views
      .get(viewId)
      .then((view) => {
        if (cancelled) return;
        setLoadState({ key: fetchKey, view, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadState({
          key: fetchKey,
          view: null,
          error: {
            status: error instanceof ApiError ? error.status : 500,
            message: formatApiError(error, "Nie udało się wczytać widoku."),
          },
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client, viewId, fetchKey]);

  const settled = loadState?.key === fetchKey ? loadState : null;
  const loadedView = loadState?.view?.id === viewId ? loadState.view : (settled?.view ?? null);
  const loading = !settled && !loadedView;

  if (loading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie zapisanego widoku">
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!loadedView) {
    const status = settled?.error?.status;
    const isNotFound = status === undefined || status === 404;
    return (
      <div className="flex flex-col gap-3">
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<Bookmark aria-hidden />}
            title={isNotFound ? "Nie znaleziono widoku" : "Nie udało się otworzyć widoku"}
            description={
              isNotFound
                ? "Ten widok nie istnieje, został usunięty albo nie masz do niego dostępu."
                : (settled?.error?.message ?? "Wystąpił błąd podczas wczytywania widoku.")
            }
            action={
              <Button asChild variant="primary">
                <Link href={APP_PATHS.views}>Wróć do widoków</Link>
              </Button>
            }
          />
        </Card>
        {!isNotFound ? (
          <div className="flex justify-center">
            <Button variant="secondary" size="sm" onClick={() => setManualReload((prev) => prev + 1)}>
              Spróbuj ponownie
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return <SavedViewDetailSurface key={loadedView.id} initialView={loadedView} />;
}

function SavedViewDetailSurface({ initialView }: { initialView: SavedView }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { client, me, teams, teamsLoading, canWriteTeam, upsertSavedView, removeSavedView, reloadSavedViews } =
    useKivoTasks();

  const [view, setView] = useState<SavedView>(initialView);
  const [savingChanges, setSavingChanges] = useState(false);
  const [mutating, setMutating] = useState(false);

  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [saveAsNewDialogOpen, setSaveAsNewDialogOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const savedFilters = useMemo(() => savedViewToIssueFilters(view), [view]);
  const urlHasFilters = hasUrlFilterParams(searchParams);
  const lockedTeamId = view.team?.id ?? (view.layout === "BOARD" ? (view.filters.teamId ?? "") : "");

  const activeFilters = useMemo<IssueListFilters>(() => {
    if (urlHasFilters) {
      const parsed = parseIssueListFilters(searchParams);
      return {
        ...parsed,
        teamId: lockedTeamId ? lockedTeamId : parsed.teamId,
        sort: view.layout === "BOARD" && !searchParams.has("sort") ? view.sort : parsed.sort,
        groupBy: view.layout === "BOARD" && !searchParams.has("group") ? savedFilters.groupBy : parsed.groupBy,
      };
    }
    return savedFilters;
  }, [urlHasFilters, searchParams, lockedTeamId, view.layout, view.sort, savedFilters]);

  const handleUpdateFilters = useCallback(
    (patch: Partial<IssueListFilters>) => {
      let next: IssueListFilters;
      if (patch.teamId !== undefined && view.scope === "PERSONAL" && view.layout === "LIST") {
        const { teamId: nextTeamId, ...restPatch } = patch;
        next = { ...prepareFiltersForTeamChange(activeFilters, nextTeamId), ...restPatch };
      } else {
        next = { ...activeFilters, ...patch };
      }
      if (patch.stateId) {
        next = { ...next, stateCategory: "" };
      }
      if (lockedTeamId) {
        next = { ...next, teamId: lockedTeamId };
      }

      const basePath = APP_PATHS.viewDetail(view.id);
      if (!hasSavedViewChanges(view, next, view.team ? { teamId: view.team.id } : undefined)) {
        router.replace(basePath, { scroll: false });
        return;
      }
      const serialized = serializeIssueListFilters(next);
      router.replace(`${basePath}?${serialized || "cleared=1"}`, { scroll: false });
    },
    [view, activeFilters, lockedTeamId, router],
  );

  const handleClearFilters = useCallback(() => {
    const next: IssueListFilters = {
      ...DEFAULT_ISSUE_LIST_FILTERS,
      teamId: lockedTeamId,
      sort: activeFilters.sort,
      groupBy: activeFilters.groupBy,
    };
    const basePath = APP_PATHS.viewDetail(view.id);
    if (!hasSavedViewChanges(view, next, view.team ? { teamId: view.team.id } : undefined)) {
      router.replace(basePath, { scroll: false });
      return;
    }
    const serialized = serializeIssueListFilters(next);
    router.replace(`${basePath}?${serialized || "cleared=1"}`, { scroll: false });
  }, [lockedTeamId, activeFilters.sort, activeFilters.groupBy, view, router]);

  const currentSavedFilters = useMemo(
    () => issueFiltersToSavedViewFilters(activeFilters, view.team ? { teamId: view.team.id } : undefined),
    [activeFilters, view.team],
  );
  const isDirty = useMemo(
    () => hasSavedViewChanges(view, activeFilters, view.team ? { teamId: view.team.id } : undefined),
    [view, activeFilters],
  );

  const effectiveTeamId = view.team?.id ?? activeFilters.teamId;
  const activeTeam = useMemo(() => {
    if (!effectiveTeamId) return null;
    return teams.find((team) => team.id.toLowerCase() === effectiveTeamId.toLowerCase()) ?? null;
  }, [teams, effectiveTeamId]);

  const isOwner = isSavedViewOwner(view, me.account.id);
  const writableTeams = useMemo(() => teams.filter((team) => canWriteTeam(team.id)), [teams, canWriteTeam]);
  const canSwitchToBoard = view.layout === "LIST" && Boolean(activeTeam);
  const canShare = view.scope === "PERSONAL" && isOwner && view.viewerCanEdit && writableTeams.length > 0;
  const canUnshare = view.scope === "TEAM" && isOwner && view.viewerCanEdit;

  const handleSaveChanges = async () => {
    if (savingChanges || !view.viewerCanEdit || !isDirty) return;
    setSavingChanges(true);
    try {
      const updated = await client.views.update(view.id, {
        filters: currentSavedFilters,
        sort: activeFilters.sort,
      });
      setView(updated);
      upsertSavedView(updated);
      router.replace(APP_PATHS.viewDetail(view.id), { scroll: false });
      toast({ title: "Zapisano zmiany w widoku", tone: "success" });
    } catch (error) {
      toast({
        title: "Nie udało się zapisać zmian",
        description: formatApiError(error, "Nie udało się zapisać zmian w widoku."),
        tone: "danger",
      });
    } finally {
      setSavingChanges(false);
    }
  };

  const handleUnshare = async () => {
    if (mutating || !canUnshare) return;
    setMutating(true);
    try {
      const updated = await client.views.update(view.id, { teamId: null });
      setView(updated);
      await reloadSavedViews();
      toast({
        title: "Cofnięto udostępnienie widoku",
        description: "Widok jest teraz widoczny tylko dla Ciebie.",
        tone: "success",
      });
    } catch (error) {
      toast({
        title: "Nie udało się cofnąć udostępnienia",
        description: formatApiError(error, "Nie udało się zmienić udostępnienia widoku."),
        tone: "danger",
      });
    } finally {
      setMutating(false);
    }
  };

  const handleToggleLayout = async (nextLayout: SavedViewLayout) => {
    if (mutating || !view.viewerCanEdit) return;
    if (nextLayout === "BOARD" && !activeTeam) return;
    setMutating(true);
    try {
      const needsFilterTeam = nextLayout === "BOARD" && !view.filters.teamId && activeTeam;
      const updated = await client.views.update(view.id, {
        layout: nextLayout,
        ...(needsFilterTeam ? { filters: currentSavedFilters, sort: activeFilters.sort } : {}),
      });
      setView(updated);
      upsertSavedView(updated);
      if (needsFilterTeam) {
        router.replace(APP_PATHS.viewDetail(updated.id), { scroll: false });
      }
      toast({
        title: nextLayout === "BOARD" ? "Przełączono widok na tablicę" : "Przełączono widok na listę",
        tone: "success",
      });
    } catch (error) {
      toast({
        title: "Nie udało się zmienić układu widoku",
        description: formatApiError(error, "Nie udało się przełączyć układu widoku."),
        tone: "danger",
      });
    } finally {
      setMutating(false);
    }
  };

  const handleDelete = async () => {
    if (mutating || !view.viewerCanEdit) return;
    setMutating(true);
    try {
      await client.views.delete(view.id);
      removeSavedView(view.id);
      void reloadSavedViews();
      toast({ title: `Usunięto widok „${view.name}”`, tone: "neutral" });
      router.push(APP_PATHS.views);
    } catch (error) {
      toast({
        title: "Nie udało się usunąć widoku",
        description: formatApiError(error, "Nie udało się usunąć widoku."),
        tone: "danger",
      });
    } finally {
      setMutating(false);
    }
  };

  const header = (
    <div className="flex flex-col gap-2 border-b border-border-primary pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Ścieżka widoku" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
          <Button asChild variant="ghost" size="xs" icon={<ArrowLeft aria-hidden />}>
            <Link href={APP_PATHS.views}>Widoki</Link>
          </Button>
          <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
          <h1 className="truncate text-xl font-semibold text-text-primary">{view.name}</h1>
          {view.team ? (
            <Badge tone="accent" className="px-2 font-mono text-xs">
              {view.team.key}
            </Badge>
          ) : (
            <>
              <Badge tone="neutral">Osobisty</Badge>
              {activeTeam ? (
                <Badge tone="accent" className="px-2 font-mono text-xs">
                  {activeTeam.key}
                </Badge>
              ) : null}
            </>
          )}
          <Badge tone="neutral">{formatSavedViewLayoutLabel(view.layout)}</Badge>
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          {isDirty ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={savingChanges || mutating}
              onClick={() => router.replace(APP_PATHS.viewDetail(view.id), { scroll: false })}
            >
              Przywróć
            </Button>
          ) : null}

          {isDirty && view.viewerCanEdit ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Save aria-hidden />}
              disabled={savingChanges || mutating}
              onClick={() => void handleSaveChanges()}
            >
              {savingChanges ? "Zapisywanie…" : "Zapisz zmiany"}
            </Button>
          ) : null}

          {isDirty && !me.support ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={savingChanges || mutating}
              onClick={() => setSaveAsNewDialogOpen(true)}
            >
              Zapisz jako nowy widok
            </Button>
          ) : null}

          {view.viewerCanEdit ? (
            <Menu>
              <MenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="sm"
                  iconOnly
                  disabled={mutating}
                  aria-label="Opcje widoku"
                  title="Opcje widoku"
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem icon={<Pencil aria-hidden />} onSelect={() => setRenameDialogOpen(true)}>
                  Zmień nazwę
                </MenuItem>
                {canShare ? (
                  <MenuItem icon={<Share2 aria-hidden />} onSelect={() => setShareDialogOpen(true)}>
                    Udostępnij zespołowi
                  </MenuItem>
                ) : null}
                {canUnshare ? (
                  <MenuItem icon={<Lock aria-hidden />} onSelect={() => void handleUnshare()}>
                    Cofnij udostępnienie
                  </MenuItem>
                ) : null}
                {view.layout === "BOARD" ? (
                  <MenuItem icon={<ListTodo aria-hidden />} onSelect={() => void handleToggleLayout("LIST")}>
                    Przełącz na listę
                  </MenuItem>
                ) : (
                  <MenuItem
                    disabled={!canSwitchToBoard}
                    icon={<Kanban aria-hidden />}
                    onSelect={() => void handleToggleLayout("BOARD")}
                  >
                    Przełącz na tablicę
                  </MenuItem>
                )}
                <MenuSeparator />
                <MenuItem danger icon={<Trash2 aria-hidden />} onSelect={() => setDeleteConfirmOpen(true)}>
                  Usuń
                </MenuItem>
              </MenuContent>
            </Menu>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
        {view.description ? <p className="text-sm text-text-secondary">{view.description}</p> : null}
        <span className="text-text-tertiary">Autor: {view.owner.name}</span>
      </div>
    </div>
  );

  return (
    <>
      {view.layout === "BOARD" ? (
        activeTeam ? (
          <SavedViewBoard
            team={activeTeam}
            filters={activeFilters}
            onUpdateFilters={handleUpdateFilters}
            onClearFilters={handleClearFilters}
            header={header}
          />
        ) : teamsLoading ? (
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie tablicy widoku">
            {header}
            <Skeleton className="h-96 w-full" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {header}
            <Banner
              tone="warning"
              message="Układ tablicy wymaga dostępnego zespołu. Wybierz listę albo sprawdź dostęp do zespołu."
            />
          </div>
        )
      ) : (
        <SavedViewIssuesList
          team={activeTeam}
          allowTeamChange={view.scope === "PERSONAL"}
          filters={activeFilters}
          onUpdateFilters={handleUpdateFilters}
          onClearFilters={handleClearFilters}
          header={header}
        />
      )}

      <RenameSavedViewDialog
        open={renameDialogOpen}
        onOpenChange={setRenameDialogOpen}
        view={view}
        onSaved={(updated) => setView(updated)}
      />

      <ShareSavedViewDialog
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        view={view}
        currentFilters={currentSavedFilters}
        writableTeams={writableTeams}
        onShared={(updated) => {
          setView(updated);
          router.replace(APP_PATHS.viewDetail(updated.id), { scroll: false });
        }}
      />

      <SaveViewDialog
        open={saveAsNewDialogOpen}
        onOpenChange={setSaveAsNewDialogOpen}
        title="Zapisz jako nowy widok"
        filters={currentSavedFilters}
        layout={view.layout}
        sort={activeFilters.sort}
        team={activeTeam}
        canShareWithTeam={Boolean(activeTeam && canWriteTeam(activeTeam.id))}
        onCreated={(created) => router.push(APP_PATHS.viewDetail(created.id))}
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title={`Usunąć widok „${view.name}”?`}
        description="Widok zostanie trwale usunięty. Zadania widoczne w tym widoku nie zostaną zmienione ani usunięte."
        confirmLabel="Usuń widok"
        danger
        onConfirm={() => void handleDelete()}
      />
    </>
  );
}
