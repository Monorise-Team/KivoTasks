"use client";

import {
  ApiError,
  type IssueDetail,
  type IssueListItem,
  type Team,
  type TeamMember,
  type WorkflowState,
} from "@kivotasks/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  EmptyState,
  Kbd,
  Select,
  Skeleton,
  TextArea,
  TextField,
  cn,
  useHotkeys,
  useToast,
} from "@monorise-team/ui";
import { CheckCircle2, Copy, ExternalLink, Funnel, Settings, Users, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import { LINEAR_PRIORITY_OPTIONS, formatDateTime, formatMemberOptionLabel, formatPriorityLabel } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { resolveListCursorIndex } from "../shortcuts";
import {
  TRIAGE_ACTION_LABELS,
  TRIAGE_ACTION_SHORTCUTS,
  formatTriagePendingCount,
  pickDefaultAcceptStateId,
  resolveTriageShortcut,
  selectableAcceptStates,
  type TriageAction,
} from "../triage-ui";
import { PriorityIcon, TeamHeader } from "./IssueBadges";
import { MarkdownContent } from "./MarkdownContent";

const QUEUE_PAGE_SIZE = 50;

/** Kolejka triage zespołu (ADR-0108): zgłoszenia od osób spoza zespołu, od najstarszego. */
export function TeamTriageView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie kolejki triage">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!team) {
    return (
      <Card surface="middle" className="p-8">
        <EmptyState
          icon={<Users aria-hidden />}
          title="Nie znaleziono zespołu"
          description="Zespół o podanym kluczu nie istnieje albo nie masz do niego dostępu."
          action={
            <Button asChild variant="primary">
              <Link href={APP_PATHS.teams}>Wróć do listy zespołów</Link>
            </Button>
          }
        />
      </Card>
    );
  }

  return <TeamTriageSurface key={team.id} team={team} />;
}

interface QueueState {
  readonly key: string;
  readonly items: readonly IssueListItem[];
  readonly nextCursor: string | null;
  readonly error: string | null;
}

interface TeamMeta {
  readonly states: readonly WorkflowState[];
  readonly members: readonly TeamMember[];
}

function TeamTriageSurface({ team }: { team: Team }) {
  const router = useRouter();
  const { client, canWriteTeam, canManageTeamById, openCreateIssue, issuesRevision, bumpIssuesRevision } =
    useKivoTasks();

  const canWrite = canWriteTeam(team.id);
  const canManage = canManageTeamById(team.id);
  const fetchKey = `${team.id}#${team.triageEnabled}#${issuesRevision}`;

  const [queue, setQueue] = useState<QueueState | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [meta, setMeta] = useState<TeamMeta | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dialog, setDialog] = useState<{ readonly action: TriageAction; readonly issue: IssueListItem } | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (!canWrite || !team.triageEnabled) return;
    let cancelled = false;
    client.issues
      .list({ teamId: team.id, triage: true, limit: QUEUE_PAGE_SIZE })
      .then((page) => {
        if (!cancelled) setQueue({ key: fetchKey, items: page.items, nextCursor: page.nextCursor, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setQueue({
          key: fetchKey,
          items: [],
          nextCursor: null,
          error: formatApiError(error, "Nie udało się pobrać kolejki triage."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [canWrite, client, team.id, team.triageEnabled, fetchKey]);

  useEffect(() => {
    if (!canWrite || !team.triageEnabled) return;
    let cancelled = false;
    Promise.all([client.states.list(team.id), client.teams.members(team.id)])
      .then(([statesList, membersList]) => {
        if (!cancelled) setMeta({ states: statesList.states, members: membersList.members });
      })
      .catch(() => {
        // Bez statusów okno przyjęcia pokaże błąd przy próbie zapisu
        if (!cancelled) setMeta({ states: [], members: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [canWrite, client, team.id, team.triageEnabled]);

  const current = queue?.key === fetchKey ? queue : null;
  const items = useMemo(() => current?.items ?? [], [current]);
  const safeIndex = items.length === 0 ? -1 : Math.min(Math.max(selectedIndex, 0), items.length - 1);
  const selected = safeIndex >= 0 ? items[safeIndex] : null;

  useEffect(() => {
    if (!selected) return;
    rowRefs.current.get(selected.id)?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const handleLoadMore = useCallback(async () => {
    if (!current?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await client.issues.list({
        teamId: team.id,
        triage: true,
        limit: QUEUE_PAGE_SIZE,
        cursor: current.nextCursor,
      });
      setQueue((prev) =>
        prev && prev.key === current.key
          ? { ...prev, items: [...prev.items, ...page.items], nextCursor: page.nextCursor }
          : prev,
      );
    } catch (error) {
      setQueue((prev) =>
        prev ? { ...prev, error: formatApiError(error, "Nie udało się wczytać kolejnych zgłoszeń.") } : prev,
      );
    } finally {
      setLoadingMore(false);
    }
  }, [client, current, loadingMore, team.id]);

  const handleResolved = useCallback(
    (issueId: string) => {
      // Zgłoszenie znika z kolejki od razu; odświeżenie listy i licznika w pasku bocznym przychodzi z rewizji zadań
      setQueue((prev) => (prev ? { ...prev, items: prev.items.filter((item) => item.id !== issueId) } : prev));
      setDialog(null);
      bumpIssuesRevision();
    },
    [bumpIssuesRevision],
  );

  const hotkeys = useMemo(
    () => [
      {
        shortcut: "j",
        enabled: items.length > 0,
        handler: () => setSelectedIndex((prev) => resolveListCursorIndex(prev, "next", items.length)),
      },
      {
        shortcut: "k",
        enabled: items.length > 0,
        handler: () => setSelectedIndex((prev) => resolveListCursorIndex(prev, "prev", items.length)),
      },
      {
        shortcut: "enter",
        enabled: Boolean(selected),
        preventDefault: false,
        handler: (event: KeyboardEvent) => {
          if (!selected) return;
          if (
            event.target instanceof Element &&
            event.target.closest('a, button, input, select, textarea, [role="button"], [role="menuitem"]')
          ) {
            return;
          }
          event.preventDefault();
          router.push(APP_PATHS.issueDetail(selected.identifier));
        },
      },
      ...(["1", "2", "3"] as const).map((key) => ({
        shortcut: key,
        enabled: Boolean(selected),
        handler: () => {
          const action = resolveTriageShortcut(key);
          if (selected && action) setDialog({ action, issue: selected });
        },
      })),
    ],
    [items.length, selected, router],
  );
  useHotkeys(hotkeys, { ignoreWhenModalOpen: true });

  const header = (
    <TeamHeader
      team={team}
      activeTab="triage"
      canWrite={canWrite}
      canManage={canManage}
      onNewIssue={() => openCreateIssue({ teamId: team.id })}
    />
  );

  if (!team.triageEnabled) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<Funnel aria-hidden />}
            title="Triage jest wyłączony"
            description={
              canManage
                ? "Triage pozwala osobom spoza zespołu zgłaszać sprawy, które zespół najpierw przegląda. Włącz go w ustawieniach zespołu."
                : "Triage pozwala osobom spoza zespołu zgłaszać sprawy do zespołu. Włączyć go może administrator zespołu."
            }
            action={
              canManage ? (
                <Button asChild variant="primary" icon={<Settings aria-hidden />}>
                  <Link href={`${APP_PATHS.teamSettings(team.key)}?tab=triage`}>Ustawienia triage</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      </div>
    );
  }

  if (!canWrite) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Banner tone="warning" message="Kolejkę triage przeglądają osoby z prawem edycji zadań w tym zespole." />
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5">
      {header}

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm text-text-secondary">
          Zgłoszenia od osób spoza zespołu, od najstarszego
          {current ? ` · ${formatTriagePendingCount(items.length)}${current.nextCursor ? "+" : ""}` : ""}.
        </p>
        <p className="hidden items-center gap-1.5 text-xs text-text-tertiary md:flex">
          <Kbd>j</Kbd>
          <Kbd>k</Kbd> wybór ·<Kbd>1</Kbd> przyjmij ·<Kbd>2</Kbd> duplikat ·<Kbd>3</Kbd> odrzuć
        </p>
      </div>

      {current?.error ? <Banner tone="danger" message={current.error} /> : null}

      {!current ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" aria-busy="true">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : items.length === 0 ? (
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<CheckCircle2 aria-hidden />}
            title="Kolejka jest pusta"
            description="Nowe zgłoszenia od osób spoza zespołu pojawią się tutaj."
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Card surface="middle" className="flex flex-col p-1.5">
            <ul aria-label="Zgłoszenia w kolejce triage" className="flex flex-col gap-0.5">
              {items.map((issue, index) => (
                <li key={issue.id}>
                  <button
                    type="button"
                    ref={(node) => {
                      if (node) rowRefs.current.set(issue.id, node);
                      else rowRefs.current.delete(issue.id);
                    }}
                    aria-current={index === safeIndex ? "true" : undefined}
                    onClick={() => setSelectedIndex(index)}
                    onDoubleClick={() => router.push(APP_PATHS.issueDetail(issue.identifier))}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-row px-2.5 py-2 text-left text-sm transition-colors",
                      index === safeIndex ? "bg-bg-selected" : "hover:bg-bg-hover",
                    )}
                  >
                    <PriorityIcon priority={issue.priority} />
                    <span className="shrink-0 font-mono text-xs text-text-tertiary">{issue.identifier}</span>
                    <span className="min-w-0 flex-1 truncate text-text-primary">{issue.title}</span>
                    <span className="shrink-0 text-xs text-text-tertiary">{formatDateTime(issue.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {current.nextCursor ? (
              <div className="p-2">
                <Button variant="ghost" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                  {loadingMore ? "Wczytywanie…" : "Pokaż kolejne zgłoszenia"}
                </Button>
              </div>
            ) : null}
          </Card>

          {selected ? (
            <TriagePreview
              key={selected.id}
              issue={selected}
              onAction={(action) => setDialog({ action, issue: selected })}
            />
          ) : null}
        </div>
      )}

      {dialog?.action === "accept" ? (
        <AcceptTriageDialog
          issue={dialog.issue}
          states={meta?.states ?? []}
          members={meta?.members ?? []}
          onClose={() => setDialog(null)}
          onResolved={handleResolved}
        />
      ) : null}
      {dialog?.action === "duplicate" || dialog?.action === "decline" ? (
        <DeclineTriageDialog
          issue={dialog.issue}
          asDuplicate={dialog.action === "duplicate"}
          onClose={() => setDialog(null)}
          onResolved={handleResolved}
        />
      ) : null}
    </div>
  );
}

/** Podgląd zaznaczonego zgłoszenia: opis, osoba zgłaszająca i przyciski akcji. */
function TriagePreview({ issue, onAction }: { issue: IssueListItem; onAction: (action: TriageAction) => void }) {
  const { client } = useKivoTasks();
  const [detail, setDetail] = useState<{ readonly issue: IssueDetail; readonly requesterName: string | null } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([client.issues.get(issue.id), client.issues.listActivity(issue.id, { limit: 5 })])
      .then(([loaded, activity]) => {
        if (cancelled) return;
        const created = activity.items.find((item) => item.kind === "event" && item.event.type === "CREATED");
        setDetail({
          issue: loaded,
          requesterName: created && created.kind === "event" ? created.event.actorName : null,
        });
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(formatApiError(loadError, "Nie udało się wczytać zgłoszenia."));
      });
    return () => {
      cancelled = true;
    };
  }, [client, issue.id]);

  return (
    <Card surface="middle" className="flex flex-col gap-4 p-5" aria-label={`Zgłoszenie ${issue.identifier}`}>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
          <span className="font-mono">{issue.identifier}</span>
          <span aria-hidden>·</span>
          <span>{formatDateTime(issue.createdAt)}</span>
          {issue.priority > 0 ? (
            <Badge tone="neutral" className="gap-1">
              <PriorityIcon priority={issue.priority} className="size-3" />
              {formatPriorityLabel(issue.priority)}
            </Badge>
          ) : null}
        </div>
        <h2 className="text-lg font-semibold text-text-primary">{issue.title}</h2>
        <p className="text-sm text-text-secondary">
          {detail
            ? `Zgłasza: ${detail.requesterName ?? "osoba spoza zespołu"}`
            : error
              ? null
              : "Wczytywanie szczegółów…"}
        </p>
      </div>

      {error ? <Banner tone="danger" message={error} /> : null}

      {detail ? (
        detail.issue.description ? (
          <MarkdownContent body={detail.issue.description} className="text-sm" />
        ) : (
          <p className="text-sm text-text-tertiary">Zgłoszenie nie ma opisu.</p>
        )
      ) : !error ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border-primary pt-4">
        <Button variant="primary" size="sm" icon={<CheckCircle2 aria-hidden />} onClick={() => onAction("accept")}>
          {TRIAGE_ACTION_LABELS.accept} <Kbd className="ml-1">{TRIAGE_ACTION_SHORTCUTS.accept}</Kbd>
        </Button>
        <Button variant="secondary" size="sm" icon={<Copy aria-hidden />} onClick={() => onAction("duplicate")}>
          {TRIAGE_ACTION_LABELS.duplicate} <Kbd className="ml-1">{TRIAGE_ACTION_SHORTCUTS.duplicate}</Kbd>
        </Button>
        <Button variant="secondary" size="sm" icon={<XCircle aria-hidden />} onClick={() => onAction("decline")}>
          {TRIAGE_ACTION_LABELS.decline} <Kbd className="ml-1">{TRIAGE_ACTION_SHORTCUTS.decline}</Kbd>
        </Button>
        <Button asChild variant="ghost" size="sm" icon={<ExternalLink aria-hidden />} className="ml-auto">
          <Link href={APP_PATHS.issueDetail(issue.identifier)}>Otwórz zadanie</Link>
        </Button>
      </div>
    </Card>
  );
}

/** Wspólna obsługa błędów akcji triage: 403 blokuje zapis w zespole, 409 znaczy, że ktoś już rozpatrzył zgłoszenie. */
function useTriageErrorHandler(teamId: string, issueId: string, onResolved: (issueId: string) => void) {
  const { markTeamWriteDenied } = useKivoTasks();
  const { toast } = useToast();
  return useCallback(
    (error: unknown, fallback: string): string => {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(teamId);
      }
      const message = formatApiError(error, fallback);
      if (error instanceof ApiError && error.status === 409) {
        toast({ title: "Zgłoszenie jest już rozpatrzone", description: message, tone: "neutral" });
        onResolved(issueId);
      }
      return message;
    },
    [issueId, markTeamWriteDenied, onResolved, teamId, toast],
  );
}

function AcceptTriageDialog({
  issue,
  states,
  members,
  onClose,
  onResolved,
}: {
  issue: IssueListItem;
  states: readonly WorkflowState[];
  members: readonly TeamMember[];
  onClose: () => void;
  onResolved: (issueId: string) => void;
}) {
  const { client, todayYmd } = useKivoTasks();
  const { toast } = useToast();
  const options = useMemo(() => selectableAcceptStates(states), [states]);
  const [stateId, setStateId] = useState(() => pickDefaultAcceptStateId(states));
  const [assigneeAccountId, setAssigneeAccountId] = useState("");
  const [priority, setPriority] = useState(issue.priority);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleError = useTriageErrorHandler(issue.teamId, issue.id, onResolved);
  const effectiveStateId = stateId || pickDefaultAcceptStateId(states);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!effectiveStateId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const accepted = await client.issues.acceptTriage(issue.id, {
        stateId: effectiveStateId,
        assigneeAccountId: assigneeAccountId || null,
        priority,
      });
      toast({
        title: `Przyjęto ${accepted.identifier}`,
        description: `Zgłoszenie trafia do statusu „${accepted.state.name}”.`,
        tone: "success",
      });
      onResolved(issue.id);
    } catch (submitError) {
      setError(handleError(submitError, "Nie udało się przyjąć zgłoszenia."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      title={`Przyjmij ${issue.identifier}`}
      description="Zgłoszenie trafi do pracy zespołu. Osoba zgłaszająca dostanie powiadomienie i dalej będzie widzieć to zadanie."
      className="max-w-lg"
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} onDismiss={() => setError(null)} /> : null}
        <Select
          label="Status"
          value={effectiveStateId}
          disabled={submitting}
          onChange={(event) => setStateId(event.target.value)}
        >
          {options.map((state) => (
            <option key={state.id} value={state.id}>
              {state.name}
            </option>
          ))}
        </Select>
        <Select
          label="Osoba"
          value={assigneeAccountId}
          disabled={submitting}
          onChange={(event) => setAssigneeAccountId(event.target.value)}
        >
          <option value="">Bez osoby</option>
          {members.map((member) => (
            <option key={member.accountId} value={member.accountId}>
              {formatMemberOptionLabel(member, todayYmd)}
            </option>
          ))}
        </Select>
        <Select
          label="Priorytet"
          value={String(priority)}
          disabled={submitting}
          onChange={(event) => setPriority(Number(event.target.value))}
        >
          {LINEAR_PRIORITY_OPTIONS.map((value) => (
            <option key={value} value={value}>
              {formatPriorityLabel(value)}
            </option>
          ))}
        </Select>
        <p className="text-xs text-text-tertiary">Etykiety, cykl i projekt ustawisz potem w karcie zadania.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={onClose}>
            Anuluj
          </Button>
          <Button type="submit" variant="primary" disabled={submitting || !effectiveStateId}>
            {submitting ? "Przyjmowanie…" : "Przyjmij zgłoszenie"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeclineTriageDialog({
  issue,
  asDuplicate,
  onClose,
  onResolved,
}: {
  issue: IssueListItem;
  asDuplicate: boolean;
  onClose: () => void;
  onResolved: (issueId: string) => void;
}) {
  const { client } = useKivoTasks();
  const { toast } = useToast();
  const [comment, setComment] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ readonly query: string; readonly items: readonly IssueListItem[] } | null>(
    null,
  );
  const [duplicateOf, setDuplicateOf] = useState<IssueListItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleError = useTriageErrorHandler(issue.teamId, issue.id, onResolved);

  const trimmedQuery = query.trim();
  useEffect(() => {
    if (!asDuplicate || trimmedQuery.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      client.search
        .issues(trimmedQuery)
        .then((found) => {
          if (!cancelled) {
            setResults({ query: trimmedQuery, items: found.issues.filter((item) => item.id !== issue.id) });
          }
        })
        .catch(() => {
          if (!cancelled) setResults({ query: trimmedQuery, items: [] });
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [asDuplicate, client, issue.id, trimmedQuery]);

  const visibleResults = results && results.query === trimmedQuery ? results.items : [];

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || (asDuplicate && !duplicateOf)) return;
    setSubmitting(true);
    setError(null);
    try {
      const trimmedComment = comment.trim();
      await client.issues.declineTriage(issue.id, {
        ...(trimmedComment ? { comment: trimmedComment } : {}),
        ...(asDuplicate && duplicateOf ? { duplicateOfId: duplicateOf.id } : {}),
      });
      toast({
        title:
          asDuplicate && duplicateOf
            ? `${issue.identifier} to duplikat ${duplicateOf.identifier}`
            : `Odrzucono ${issue.identifier}`,
        description: "Osoba zgłaszająca dostanie powiadomienie.",
        tone: "neutral",
      });
      onResolved(issue.id);
    } catch (submitError) {
      setError(
        handleError(
          submitError,
          asDuplicate ? "Nie udało się oznaczyć duplikatu." : "Nie udało się odrzucić zgłoszenia.",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      title={asDuplicate ? `Duplikat: ${issue.identifier}` : `Odrzuć ${issue.identifier}`}
      description={
        asDuplicate
          ? "Wskaż zadanie, które opisuje tę samą sprawę. Zgłoszenie zostanie anulowane i połączone z nim relacją duplikatu."
          : "Zgłoszenie zostanie anulowane. Wyjaśnienie trafi do zgłaszającego jako komentarz."
      }
      className="max-w-lg"
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} onDismiss={() => setError(null)} /> : null}

        {asDuplicate ? (
          <div className="flex flex-col gap-2">
            <TextField
              label="Zadanie oryginalne"
              placeholder="Szukaj po tytule albo identyfikatorze, np. PRD-12"
              value={query}
              disabled={submitting}
              autoFocus
              onChange={(event) => {
                setQuery(event.target.value);
                setDuplicateOf(null);
              }}
            />
            {duplicateOf ? (
              <p className="text-sm text-text-secondary">
                Wybrane: <span className="font-mono">{duplicateOf.identifier}</span> {duplicateOf.title}
              </p>
            ) : trimmedQuery.length > 0 ? (
              <ul aria-label="Wyniki wyszukiwania" className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
                {visibleResults.length === 0 ? (
                  <li className="px-2 py-1.5 text-sm text-text-tertiary">
                    {results?.query === trimmedQuery ? "Brak pasujących zadań." : "Szukanie…"}
                  </li>
                ) : (
                  visibleResults.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => setDuplicateOf(item)}
                        className="flex w-full items-center gap-2 rounded-row px-2 py-1.5 text-left text-sm hover:bg-bg-hover"
                      >
                        <span className="shrink-0 font-mono text-xs text-text-tertiary">{item.identifier}</span>
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            ) : null}
          </div>
        ) : null}

        <TextArea
          label={asDuplicate ? "Komentarz (opcjonalnie)" : "Wyjaśnienie dla zgłaszającego (opcjonalnie)"}
          rows={4}
          maxLength={10_000}
          value={comment}
          disabled={submitting}
          autoFocus={!asDuplicate}
          onChange={(event) => setComment(event.target.value)}
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={onClose}>
            Anuluj
          </Button>
          <Button
            type="submit"
            variant={asDuplicate ? "primary" : "danger"}
            disabled={submitting || (asDuplicate && !duplicateOf)}
          >
            {submitting ? "Zapisywanie…" : asDuplicate ? "Oznacz jako duplikat" : "Odrzuć zgłoszenie"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
