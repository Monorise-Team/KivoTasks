"use client";

import {
  ApiError,
  createClient,
  type CompanyDayOff,
  type KivoTasksClient,
  type Me,
  type RunningTimer,
  type SavedView,
  type StoppedTimer,
  type Team,
} from "@kivotasks/client";
import { productThemes, ThemeProvider, ToastProvider, TooltipProvider } from "@monorise-team/ui";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AUTH_ERROR_MESSAGES,
  canCreateTeams,
  canManageInitiatives,
  canManageIntegrations,
  canManageProjects,
  canManageTeam,
  canReadIssues,
  canWriteIssues,
  formatApiError,
  parseAppRoute,
  resolveAccessDenialMessage,
  teamKeyFromRoute,
} from "./app-views";
import { CreateIssueDialog } from "./components/CreateIssueDialog";
import { ProjectFormDialog } from "./components/ProjectFormDialog";
import { todayDateOnlyString } from "./issue-ui";
import {
  KivoTasksContext,
  type ActiveCycleCreateDefaults,
  type ActiveProjectCreateDefaults,
  type CreateIssueDefaults,
  type KivoTasksContextValue,
  type StartTimerResult,
  type TimerIssueTarget,
} from "./KivoTasksContext";
import { KivoTasksShell } from "./KivoTasksShell";
import { LoadErrorView, LoadingView, NoAccessView, SignedOutView, SupportEndedView } from "./SignedOutView";

/** Pamięć sesyjna załadowanych lat kalendarza dni wolnych firmy w przeglądarce (bez błędów i ponowień przy 503). */
function createSessionCalendarStore(client: KivoTasksClient) {
  const loadedYears = new Set<number>();
  const inFlightYears = new Set<number>();
  const failedYears = new Set<number>();
  let generation = 0;

  return {
    reset() {
      generation += 1;
      loadedYears.clear();
      inFlightYears.clear();
      failedYears.clear();
    },
    ensure(years: readonly number[], onDaysLoaded: (days: readonly CompanyDayOff[]) => void) {
      const currentGen = generation;
      for (const year of years) {
        if (!Number.isInteger(year) || year < 2000 || year > 2100) continue;
        if (loadedYears.has(year) || inFlightYears.has(year) || failedYears.has(year)) {
          continue;
        }
        inFlightYears.add(year);
        client.calendar
          .daysOff(year)
          .then((result) => {
            if (generation !== currentGen) return;
            inFlightYears.delete(year);
            loadedYears.add(year);
            onDaysLoaded(result.days);
          })
          .catch(() => {
            if (generation !== currentGen) return;
            inFlightYears.delete(year);
            failedYears.add(year);
            // ADR-0107: bez Core KivoTasks nie pokazuje informacji o dniach wolnych (bez błędu i bez toasta).
          });
      }
    },
  };
}

/** Aplikacja KivoTasks w przeglądarce: sesja BFF w ciasteczku HttpOnly i wspólne API `/api/v1`. */
export function KivoTasksApp({ children }: { children?: ReactNode }) {
  return (
    <ThemeProvider defaultTheme={productThemes.kivotasks}>
      <ToastProvider>
        <TooltipProvider>
          <KivoTasksContent>{children}</KivoTasksContent>
        </TooltipProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

function KivoTasksContent({ children }: { children?: ReactNode }) {
  const client = useMemo(() => createClient(), []);
  const pathname = usePathname();
  const route = useMemo(() => parseAppRoute(pathname), [pathname]);

  const [me, setMe] = useState<Me | null>(null);
  const [authState, setAuthState] = useState<"loading" | "signed-out" | "signed-in" | "error">("loading");
  // Po końcu sesji operator widzi ekran bez logowania: wraca przez MonoriseAdmin, a nie przez zwykłe logowanie (ADR-0119)
  const [supportSession, setSupportSession] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [teams, setTeams] = useState<Team[]>([]);
  const [teamsLoading, setTeamsLoading] = useState(false);
  const [teamsLoaded, setTeamsLoaded] = useState(false);
  const [teamsError, setTeamsError] = useState<string | null>(null);

  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [savedViewsLoading, setSavedViewsLoading] = useState(false);
  const [savedViewsError, setSavedViewsError] = useState<string | null>(null);

  const [deniedWriteTeamIds, setDeniedWriteTeamIds] = useState<Set<string>>(() => new Set());
  const [deniedManageTeamIds, setDeniedManageTeamIds] = useState<Set<string>>(() => new Set());

  const [createOpen, setCreateOpen] = useState(false);
  const [createDefaults, setCreateDefaults] = useState<CreateIssueDefaults>({});
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [activeIssueTeamKey, setActiveIssueTeamKey] = useState<string | null>(null);
  const [activeProjectCreateDefaults, setActiveProjectCreateDefaults] = useState<ActiveProjectCreateDefaults | null>(
    null,
  );
  const [activeCycleCreateDefaults, setActiveCycleCreateDefaults] = useState<ActiveCycleCreateDefaults | null>(null);
  const [issuesRevision, setIssuesRevision] = useState(0);
  const [projectsRevision, setProjectsRevision] = useState(0);
  const [initiativesRevision, setInitiativesRevision] = useState(0);
  const [inboxUnreadCount, setInboxUnreadCount] = useState(0);
  const [timerState, setTimerState] = useState<{ readonly timer: RunningTimer | null; readonly revision: number }>({
    timer: null,
    revision: 0,
  });
  const runningTimer = timerState.timer;
  const timeRevision = timerState.revision;
  const [timerIssue, setTimerIssue] = useState<TimerIssueTarget | null>(null);
  const [todayYmd, setTodayYmd] = useState("");
  const [companyDaysOffByDate, setCompanyDaysOffByDate] = useState<Map<string, CompanyDayOff>>(() => new Map());
  // Po wyczyszczeniu pamięci kalendarza nowa tożsamość `ensureCompanyDaysOff` każe otwartym widokom pobrać lata ponownie
  const [companyDaysOffEpoch, setCompanyDaysOffEpoch] = useState(0);
  const calendarStore = useMemo(() => createSessionCalendarStore(client), [client]);
  const [searchFocusHolder, setSearchFocusHolder] = useState<{ fn: (() => void) | null }>({ fn: null });

  const routeTeamKey = teamKeyFromRoute(route);

  const applyProfile = useCallback((profile: Me) => {
    setSupportSession(profile.support !== null);
    setTodayYmd(todayDateOnlyString());
    setMe(profile);
  }, []);

  const endSession = useCallback(() => {
    setMe(null);
    setAuthState("signed-out");
  }, []);

  const resetCompanyDaysOffCache = useCallback(() => {
    calendarStore.reset();
    setCompanyDaysOffByDate(new Map());
    setCompanyDaysOffEpoch((epoch) => epoch + 1);
  }, [calendarStore]);

  const ensureCompanyDaysOff = useCallback(
    (years: readonly number[]) => {
      calendarStore.ensure(years, (days) => {
        setCompanyDaysOffByDate((prev) => {
          const next = new Map(prev);
          for (const day of days) {
            next.set(day.date, day);
          }
          return next;
        });
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- epoka zmienia tożsamość funkcji po wyczyszczeniu pamięci
    [calendarStore, companyDaysOffEpoch],
  );

  const refreshInboxUnreadCount = useCallback(async () => {
    try {
      const result = await client.inbox.unreadCount();
      setInboxUnreadCount(result.unreadCount);
    } catch {
      // Odświeżanie licznika nieprzeczytanych w tle działa best-effort
    }
  }, [client]);

  // Licznik czasu pracy (K-09): zmiana licznika (start, stop, samo zatrzymanie po 12 h) odświeża sekcje czasu pracy
  const applyTimer = useCallback((next: RunningTimer | null) => {
    setTimerState((prev) => {
      const changed =
        (prev.timer?.issueId ?? null) !== (next?.issueId ?? null) ||
        (prev.timer?.startedAt ?? null) !== (next?.startedAt ?? null);
      return { timer: next, revision: changed ? prev.revision + 1 : prev.revision };
    });
  }, []);

  const bumpTimeRevision = useCallback(() => {
    setTimerState((prev) => ({ ...prev, revision: prev.revision + 1 }));
  }, []);

  const refreshTimer = useCallback(async () => {
    try {
      applyTimer(await client.time.myTimer());
    } catch {
      // Licznik w pasku bocznym odświeża się w tle best-effort
    }
  }, [client, applyTimer]);

  const startTimer = useCallback(
    async (issueId: string): Promise<StartTimerResult> => {
      const previous = runningTimer;
      const timer = await client.time.startTimer(issueId);
      applyTimer(timer);
      const stoppedIdentifier =
        previous && previous.issueId.toLowerCase() !== timer.issueId.toLowerCase() ? previous.identifier : null;
      return { timer, stoppedIdentifier };
    },
    [client, applyTimer, runningTimer],
  );

  const stopTimer = useCallback(async (): Promise<StoppedTimer | null> => {
    try {
      const stopped = await client.time.stopTimer();
      applyTimer(null);
      bumpTimeRevision();
      return stopped;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        applyTimer(null);
        return null;
      }
      throw error;
    }
  }, [client, applyTimer, bumpTimeRevision]);

  const loadTeams = useCallback(async () => {
    setTeamsLoading(true);
    setTeamsError(null);
    try {
      const result = await client.teams.list();
      setTeams(result.teams);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      if (error instanceof ApiError && error.status === 403) {
        setTeams([]);
        return;
      }
      setTeamsError(formatApiError(error, "Nie udało się pobrać listy zespołów."));
    } finally {
      setTeamsLoading(false);
      setTeamsLoaded(true);
    }
  }, [client, endSession]);

  const loadSavedViews = useCallback(async () => {
    setSavedViewsLoading(true);
    setSavedViewsError(null);
    try {
      const result = await client.views.list();
      setSavedViews(result.views);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      if (error instanceof ApiError && error.status === 403) {
        setSavedViews([]);
        return;
      }
      setSavedViewsError(formatApiError(error, "Nie udało się pobrać zapisanych widoków."));
    } finally {
      setSavedViewsLoading(false);
    }
  }, [client, endSession]);

  const reload = useCallback(async () => {
    setAuthState("loading");
    setAuthError(null);
    setTeamsLoaded(false);
    resetCompanyDaysOffCache();
    try {
      const profile = await client.session.me();
      applyProfile(profile);
      setDeniedWriteTeamIds(new Set());
      setDeniedManageTeamIds(new Set());
      setAuthState("signed-in");
      if (!resolveAccessDenialMessage(profile.capabilities)) {
        void loadTeams();
        void loadSavedViews();
        if (!profile.support) {
          void refreshInboxUnreadCount();
          void refreshTimer();
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      setAuthError(formatApiError(error, "Nie udało się połączyć z serwerem KivoTasks."));
      setAuthState("error");
    }
  }, [
    client,
    applyProfile,
    endSession,
    loadTeams,
    loadSavedViews,
    refreshInboxUnreadCount,
    refreshTimer,
    resetCompanyDaysOffCache,
  ]);

  const refreshSession = useCallback(async () => {
    setActionError(null);
    resetCompanyDaysOffCache();
    try {
      const profile = await client.session.me();
      applyProfile(profile);
      setDeniedWriteTeamIds(new Set());
      setDeniedManageTeamIds(new Set());
      if (!resolveAccessDenialMessage(profile.capabilities)) {
        await Promise.all([
          loadTeams(),
          loadSavedViews(),
          ...(profile.support ? [] : [refreshInboxUnreadCount(), refreshTimer()]),
        ]);
      }
      setIssuesRevision((prev) => prev + 1);
      setProjectsRevision((prev) => prev + 1);
      setInitiativesRevision((prev) => prev + 1);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      setActionError(formatApiError(error, "Nie udało się odświeżyć danych."));
    }
  }, [
    client,
    applyProfile,
    endSession,
    loadTeams,
    loadSavedViews,
    refreshInboxUnreadCount,
    refreshTimer,
    resetCompanyDaysOffCache,
  ]);

  useEffect(() => {
    let cancelled = false;
    const reason = new URLSearchParams(window.location.search).get("auth_error");
    client.session.me().then(
      (profile) => {
        if (cancelled) return;
        applyProfile(profile);
        setAuthState("signed-in");
        if (!resolveAccessDenialMessage(profile.capabilities)) {
          void loadTeams();
          void loadSavedViews();
          if (!profile.support) {
            void refreshInboxUnreadCount();
            void refreshTimer();
          }
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          if (reason) {
            setAuthError(AUTH_ERROR_MESSAGES[reason] ?? AUTH_ERROR_MESSAGES.failed ?? "Nie udało się zalogować.");
          }
          setAuthState("signed-out");
          return;
        }
        setAuthError(formatApiError(error, "Nie udało się połączyć z serwerem KivoTasks."));
        setAuthState("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, applyProfile, loadTeams, loadSavedViews, refreshInboxUnreadCount, refreshTimer]);

  const hasAppAccess = Boolean(me && !resolveAccessDenialMessage(me.capabilities));
  const isSupport = Boolean(me?.support);

  // Operator nie ma skrzynki ani licznika. Zamiast nich sprawdzamy, czy zgoda nadal trwa, żeby po jej odwołaniu
  // dane firmy zniknęły z ekranu także bez kliknięcia.
  const checkSupportSession = useCallback(async () => {
    try {
      await client.session.me();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) endSession();
    }
  }, [client, endSession]);

  // Odświeżanie w tle co 60 s oraz przy powrocie do okna: skrzynka i licznik czasu albo sesja operatora
  useEffect(() => {
    if (authState !== "signed-in" || !hasAppAccess) return;
    const refreshInBackground = () => {
      if (isSupport) {
        void checkSupportSession();
        return;
      }
      void refreshInboxUnreadCount();
      void refreshTimer();
    };
    const timer = window.setInterval(refreshInBackground, 60_000);
    const handleFocus = refreshInBackground;
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshInBackground();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [authState, hasAppAccess, isSupport, checkSupportSession, refreshInboxUnreadCount, refreshTimer]);

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await client.session.signOut();
      resetCompanyDaysOffCache();
      setTeams([]);
      setTeamsLoaded(false);
      setSavedViews([]);
      setInboxUnreadCount(0);
      applyTimer(null);
      setTimerIssue(null);
      setActionError(null);
      endSession();
    } finally {
      setBusy(false);
    }
  }, [client, applyTimer, endSession, resetCompanyDaysOffCache]);

  const upsertTeam = useCallback((updated: Team) => {
    setTeams((prev) => {
      const exists = prev.some((item) => item.id === updated.id);
      const next = exists ? prev.map((item) => (item.id === updated.id ? updated : item)) : [...prev, updated];
      return next.sort((a, b) => a.name.localeCompare(b.name, "pl") || a.key.localeCompare(b.key));
    });
  }, []);

  const upsertSavedView = useCallback((updated: SavedView) => {
    setSavedViews((prev) => {
      const exists = prev.some((item) => item.id === updated.id);
      return exists ? prev.map((item) => (item.id === updated.id ? updated : item)) : [updated, ...prev];
    });
  }, []);

  const removeSavedView = useCallback((viewId: string) => {
    setSavedViews((prev) => prev.filter((item) => item.id !== viewId));
  }, []);

  const markTeamWriteDenied = useCallback((teamId: string) => {
    setDeniedWriteTeamIds((prev) => {
      if (prev.has(teamId)) return prev;
      const next = new Set(prev);
      next.add(teamId);
      return next;
    });
  }, []);

  const markTeamManageDenied = useCallback((teamId: string) => {
    setDeniedManageTeamIds((prev) => {
      if (prev.has(teamId)) return prev;
      const next = new Set(prev);
      next.add(teamId);
      return next;
    });
  }, []);

  const openCreateIssue = useCallback((defaults: CreateIssueDefaults = {}) => {
    setCreateDefaults(defaults);
    setCreateOpen(true);
  }, []);

  const openCreateProject = useCallback(() => {
    setCreateProjectOpen(true);
  }, []);

  const registerSearchFocus = useCallback((focusFn: (() => void) | null) => {
    setSearchFocusHolder({ fn: focusFn });
  }, []);

  const focusRegisteredSearch = useCallback(() => {
    if (searchFocusHolder.fn) {
      searchFocusHolder.fn();
      return true;
    }
    return false;
  }, [searchFocusHolder]);

  const bumpIssuesRevision = useCallback(() => {
    setIssuesRevision((prev) => prev + 1);
  }, []);

  const bumpProjectsRevision = useCallback(() => {
    setProjectsRevision((prev) => prev + 1);
  }, []);

  const bumpInitiativesRevision = useCallback(() => {
    setInitiativesRevision((prev) => prev + 1);
  }, []);

  const dismissActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const capabilityOverrides = useMemo(
    () => ({ deniedWriteTeamIds, deniedManageTeamIds }),
    [deniedWriteTeamIds, deniedManageTeamIds],
  );

  const currentTeamKey = routeTeamKey ?? (route.kind === "issue-detail" ? activeIssueTeamKey : null);

  const contextValue = useMemo<KivoTasksContextValue | null>(() => {
    if (!me) return null;
    return {
      client,
      me,
      teams,
      teamsLoading,
      teamsLoaded,
      teamsError,
      savedViews,
      savedViewsLoading,
      savedViewsError,
      currentTeamKey,
      activeProjectCreateDefaults,
      activeCycleCreateDefaults,
      capabilityOverrides,
      issuesRevision,
      projectsRevision,
      initiativesRevision,
      inboxUnreadCount,
      runningTimer,
      timeRevision,
      timerIssue,
      todayYmd,
      companyDaysOffByDate,
      ensureCompanyDaysOff,
      busy,
      canRead: canReadIssues(me.capabilities),
      canWriteTeam: (teamId) => canWriteIssues(me.capabilities, teamId, capabilityOverrides),
      canManageTeamById: (teamId) => canManageTeam(me.capabilities, teamId, capabilityOverrides),
      canCreateTeam: canCreateTeams(me.capabilities),
      canManageProjects: canManageProjects(me.capabilities),
      canManageInitiatives: canManageInitiatives(me.capabilities),
      canManageIntegrations: canManageIntegrations(me.capabilities),
      markTeamWriteDenied,
      markTeamManageDenied,
      reloadTeams: loadTeams,
      upsertTeam,
      reloadSavedViews: loadSavedViews,
      upsertSavedView,
      removeSavedView,
      openCreateIssue,
      openCreateProject,
      setActiveIssueTeamKey,
      setActiveProjectCreateDefaults,
      setActiveCycleCreateDefaults,
      registerSearchFocus,
      bumpIssuesRevision,
      bumpProjectsRevision,
      bumpInitiativesRevision,
      refreshInboxUnreadCount,
      setInboxUnreadCount,
      setTimerIssue,
      refreshTimer,
      startTimer,
      stopTimer,
      bumpTimeRevision,
      refreshSession,
      signOut,
    };
  }, [
    client,
    me,
    teams,
    teamsLoading,
    teamsLoaded,
    teamsError,
    savedViews,
    savedViewsLoading,
    savedViewsError,
    currentTeamKey,
    activeProjectCreateDefaults,
    activeCycleCreateDefaults,
    capabilityOverrides,
    issuesRevision,
    projectsRevision,
    initiativesRevision,
    inboxUnreadCount,
    runningTimer,
    timeRevision,
    timerIssue,
    todayYmd,
    companyDaysOffByDate,
    ensureCompanyDaysOff,
    busy,
    markTeamWriteDenied,
    markTeamManageDenied,
    loadTeams,
    upsertTeam,
    loadSavedViews,
    upsertSavedView,
    removeSavedView,
    openCreateIssue,
    openCreateProject,
    registerSearchFocus,
    bumpIssuesRevision,
    bumpProjectsRevision,
    bumpInitiativesRevision,
    refreshInboxUnreadCount,
    refreshTimer,
    startTimer,
    stopTimer,
    bumpTimeRevision,
    refreshSession,
    signOut,
  ]);

  if (authState === "loading") {
    return <LoadingView />;
  }

  if (authState === "signed-out") {
    return supportSession ? <SupportEndedView /> : <SignedOutView authError={authError} />;
  }

  if (authState === "error" || !me || !contextValue) {
    return <LoadErrorView error={authError} onRetry={() => void reload()} />;
  }

  const accessDenialMessage = resolveAccessDenialMessage(me.capabilities);
  if (accessDenialMessage) {
    return (
      <NoAccessView
        me={me}
        message={accessDenialMessage}
        busy={busy}
        onRetry={() => void reload()}
        onSignOut={() => void signOut()}
      />
    );
  }

  return (
    <KivoTasksContext.Provider value={contextValue}>
      <KivoTasksShell
        actionError={actionError}
        onDismissActionError={dismissActionError}
        onFocusSearch={focusRegisteredSearch}
      >
        {children}
      </KivoTasksShell>
      <CreateIssueDialog open={createOpen} onOpenChange={setCreateOpen} defaults={createDefaults} />
      <ProjectFormDialog open={createProjectOpen} onOpenChange={setCreateProjectOpen} mode="create" />
    </KivoTasksContext.Provider>
  );
}
