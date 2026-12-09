"use client";

import { ApiError, type OrganizationPerson, type ProjectDetail, type ProjectGuest } from "@kivotasks/client";
import {
  Avatar,
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  SearchField,
  Separator,
  Skeleton,
  TextField,
  useToast,
} from "@monorise-team/ui";
import { Share2, UserMinus, Users, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import { formatGuestValidUntil, guestValidUntilDateToIso } from "../project-ui";

export interface ProjectShareDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly project: Pick<ProjectDetail, "id" | "name">;
  readonly canManageGuests: boolean;
  readonly onManageDenied?: () => void;
}

/**
 * Okno „Udostępnij” w projekcie (ADR-0109): podgląd listy gości projektu oraz (dla osób z `projects.manage`
 * na wszystkich zespołach projektu) wyszukiwanie osób w firmie, nadawanie dostępu z opcjonalnym terminem
 * i odbieranie dostępu z potwierdzeniem.
 */
export function ProjectShareDialog({
  open,
  onOpenChange,
  project,
  canManageGuests,
  onManageDenied,
}: ProjectShareDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Udostępnij projekt „${project.name}”`}
      description="Goście mogą przeglądać ten projekt, jego zadania, załączniki oraz dodawać komentarze, bez możliwości edycji."
      className="max-w-lg"
    >
      {open ? (
        <ProjectShareDialogBody
          key={project.id}
          project={project}
          canManageGuests={canManageGuests}
          onClose={() => onOpenChange(false)}
          onManageDenied={onManageDenied}
        />
      ) : null}
    </Dialog>
  );
}

function ProjectShareDialogBody({
  project,
  canManageGuests,
  onClose,
  onManageDenied,
}: {
  readonly project: Pick<ProjectDetail, "id" | "name">;
  readonly canManageGuests: boolean;
  readonly onClose: () => void;
  readonly onManageDenied?: () => void;
}) {
  const { client, todayYmd } = useKivoTasks();
  const { toast } = useToast();

  const [reloadCount, setReloadCount] = useState(0);
  const [guestsState, setGuestsState] = useState<{
    readonly loadKey: number;
    readonly guests: readonly ProjectGuest[];
    readonly error: string | null;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{
    readonly query: string;
    readonly people: readonly OrganizationPerson[];
    readonly error: string | null;
  } | null>(null);
  const [selectedPerson, setSelectedPerson] = useState<OrganizationPerson | null>(null);
  const [validUntilDate, setValidUntilDate] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [guestToRemove, setGuestToRemove] = useState<ProjectGuest | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.projects
      .listGuests(project.id)
      .then((result) => {
        if (cancelled) return;
        setGuestsState({
          loadKey: reloadCount,
          guests: result.guests,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setGuestsState({
          loadKey: reloadCount,
          guests: [],
          error: formatApiError(error, "Nie udało się pobrać listy gości projektu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client, project.id, reloadCount]);

  const trimmedQuery = searchQuery.trim();

  useEffect(() => {
    if (!canManageGuests || selectedPerson || !trimmedQuery) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      client.people
        .search({ q: trimmedQuery, limit: 20 })
        .then((result) => {
          if (cancelled) return;
          setSearchResult({ query: trimmedQuery, people: result.people, error: null });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
            onManageDenied?.();
          }
          setSearchResult({
            query: trimmedQuery,
            people: [],
            error: formatApiError(error, "Nie udało się wyszukać osób w firmie."),
          });
        });
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canManageGuests, selectedPerson, trimmedQuery, client, onManageDenied]);

  const refreshGuests = useCallback(() => {
    setReloadCount((prev) => prev + 1);
  }, []);

  const settledGuests = guestsState?.loadKey === reloadCount ? guestsState : null;
  const guestsLoading = !settledGuests && !guestsState;
  const guests = useMemo(() => guestsState?.guests ?? [], [guestsState]);
  const guestsError = settledGuests?.error ?? null;

  const existingGuestAccountIds = useMemo(
    () => new Set(guests.map((guest) => guest.accountId.toLowerCase())),
    [guests],
  );

  const settledSearch = trimmedQuery && searchResult?.query === trimmedQuery ? searchResult : null;
  const searchingPeople = Boolean(canManageGuests && !selectedPerson && trimmedQuery && !settledSearch);
  const searchCandidates = settledSearch?.people ?? [];
  const searchError = settledSearch?.error ?? null;

  const handleAddGuest = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManageGuests || !selectedPerson || submitting) return;

    let validUntilIso: string | undefined;
    if (validUntilDate.trim()) {
      const converted = guestValidUntilDateToIso(validUntilDate);
      if (!converted) {
        setActionError("Podaj poprawną datę wygaśnięcia dostępu.");
        return;
      }
      validUntilIso = converted;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      const created = await client.projects.addGuest(project.id, {
        accountId: selectedPerson.accountId,
        ...(validUntilIso ? { validUntil: validUntilIso } : {}),
      });
      setSelectedPerson(null);
      setSearchQuery("");
      setValidUntilDate("");
      refreshGuests();
      toast({
        title: `Udostępniono projekt osobie ${created.name}`,
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied?.();
      }
      setActionError(formatApiError(error, "Nie udało się udostępnić projektu."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRemoveGuest = async () => {
    if (!guestToRemove || removing) return;
    const target = guestToRemove;
    setRemoving(true);
    setActionError(null);
    try {
      await client.projects.removeGuest(project.id, target.assignmentId);
      setGuestToRemove(null);
      refreshGuests();
      toast({
        title: `Odebrano dostęp osobie ${target.name}`,
        tone: "neutral",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied?.();
      }
      setGuestToRemove(null);
      setActionError(formatApiError(error, "Nie udało się odebrać dostępu."));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {canManageGuests ? (
        <form onSubmit={(event) => void handleAddGuest(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="project-guest-search" className="text-sm text-text-secondary">
              Osoba z firmy
            </label>

            {selectedPerson ? (
              <div className="flex items-center justify-between gap-2 rounded-control border border-border-primary bg-bg-secondary px-3 py-2 text-sm">
                <div className="flex min-w-0 items-center gap-2">
                  <Avatar name={selectedPerson.name} seed={selectedPerson.accountId} size="sm" />
                  <span className="truncate font-medium text-text-primary">{selectedPerson.name}</span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  disabled={submitting}
                  aria-label="Zmień wybraną osobę"
                  title="Zmień wybraną osobę"
                  onClick={() => {
                    setSelectedPerson(null);
                    setActionError(null);
                  }}
                >
                  <X aria-hidden />
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <SearchField
                  id="project-guest-search"
                  value={searchQuery}
                  placeholder="Wpisz imię lub nazwisko osoby z firmy…"
                  aria-label="Wyszukaj osobę z firmy"
                  disabled={submitting}
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    if (actionError) setActionError(null);
                  }}
                />

                {trimmedQuery ? (
                  <div
                    role="listbox"
                    aria-label="Wyniki wyszukiwania osób"
                    className="flex max-h-48 flex-col divide-y divide-border-secondary overflow-y-auto rounded-row border border-border-primary bg-bg-primary/90"
                  >
                    {searchingPeople ? (
                      <p className="px-3 py-2.5 text-xs text-text-tertiary">Szukanie osób…</p>
                    ) : searchError ? (
                      <p className="px-3 py-2.5 text-xs text-danger">{searchError}</p>
                    ) : searchCandidates.length === 0 ? (
                      <p className="px-3 py-2.5 text-xs text-text-tertiary">Nie znaleziono pasujących osób.</p>
                    ) : (
                      searchCandidates.map((person) => {
                        const alreadyGuest = existingGuestAccountIds.has(person.accountId.toLowerCase());
                        return (
                          <button
                            key={person.accountId}
                            type="button"
                            role="option"
                            aria-selected={false}
                            disabled={alreadyGuest || submitting}
                            onClick={() => {
                              setSelectedPerson(person);
                              setSearchQuery("");
                              setActionError(null);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-bg-hover disabled:cursor-default disabled:opacity-60"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Avatar name={person.name} seed={person.accountId} size="sm" />
                              <span className="truncate font-medium text-text-primary">{person.name}</span>
                            </div>
                            {alreadyGuest ? (
                              <Badge tone="neutral" className="shrink-0">
                                Już ma dostęp
                              </Badge>
                            ) : (
                              <span className="shrink-0 text-xs font-medium text-accent-strong">Wybierz</span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="project-guest-valid-until" className="text-sm text-text-secondary">
                Dostęp do
              </label>
              {validUntilDate ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={submitting}
                  onClick={() => setValidUntilDate("")}
                >
                  Wyczyść
                </Button>
              ) : null}
            </div>
            <TextField
              id="project-guest-valid-until"
              type="date"
              value={validUntilDate}
              min={todayYmd || undefined}
              disabled={submitting}
              onChange={(event) => {
                setValidUntilDate(event.target.value);
                if (actionError) setActionError(null);
              }}
            />
            <p className="text-xs text-text-tertiary">Opcjonalnie. Bez daty dostęp obowiązuje bez terminu.</p>
          </div>

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Share2 aria-hidden />}
              disabled={!selectedPerson || submitting}
            >
              {submitting ? "Udostępnianie…" : "Udostępnij"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-text-secondary">Udostępniać mogą osoby, które mogą edytować projekt.</p>
      )}

      <Separator />

      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Users className="size-4 text-text-tertiary" aria-hidden />
          <h3 className="text-sm font-semibold text-text-primary">Goście projektu</h3>
          {!guestsLoading && !guestsError ? <Badge tone="neutral">{guests.length}</Badge> : null}
        </div>

        {guestsError ? (
          <Banner tone="danger" message={guestsError} action={{ label: "Spróbuj ponownie", onClick: refreshGuests }} />
        ) : guestsLoading ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie listy gości">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : guests.length === 0 ? (
          <p className="text-sm text-text-tertiary">Projekt nie jest jeszcze nikomu udostępniony.</p>
        ) : (
          <ul
            aria-label="Lista gości projektu"
            className="flex max-h-64 flex-col divide-y divide-border-secondary overflow-y-auto rounded-card border border-border-primary bg-bg-secondary/45"
          >
            {guests.map((guest) => (
              <li key={guest.assignmentId} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Avatar name={guest.name} seed={guest.accountId} size="sm" />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium text-text-primary">{guest.name}</span>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-text-tertiary">
                      <span className="truncate">Udostępnia: {guest.grantedByName}</span>
                      <span aria-hidden>·</span>
                      <span className="tabular-nums">{formatGuestValidUntil(guest.validUntil)}</span>
                    </div>
                  </div>
                </div>

                {canManageGuests ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    icon={<UserMinus aria-hidden />}
                    disabled={removing}
                    className="shrink-0 text-danger hover:text-danger"
                    onClick={() => setGuestToRemove(guest)}
                  >
                    Odbierz dostęp
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex justify-end border-t border-border-secondary pt-3">
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          Zamknij
        </Button>
      </div>

      <ConfirmDialog
        open={guestToRemove !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !removing) setGuestToRemove(null);
        }}
        title={guestToRemove ? `Odebrać dostęp osobie ${guestToRemove.name}?` : "Odebrać dostęp?"}
        description={`Ta osoba straci podgląd projektu „${project.name}” oraz jego zadań.`}
        confirmLabel="Odbierz dostęp"
        danger
        onConfirm={() => void handleConfirmRemoveGuest()}
      />
    </div>
  );
}
