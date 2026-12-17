"use client";

import type {
  CompanyDayOff,
  KivoTasksClient,
  Me,
  RunningTimer,
  SavedView,
  StoppedTimer,
  Team,
} from "@kivotasks/client";
import { createContext, useContext, useEffect } from "react";
import type { TeamCapabilityOverrides } from "./app-views";
import { collectDueDateYears } from "./issue-ui";

export interface CreateIssueDefaults {
  readonly teamId?: string;
  readonly stateId?: string;
  readonly parentId?: string;
  readonly projectId?: string;
  readonly projectMilestoneId?: string;
  readonly cycleId?: string;
  readonly defaultAssignToMe?: boolean;
  readonly templateId?: string;
}

export interface ActiveProjectCreateDefaults {
  readonly teamId: string;
  readonly projectId: string;
}

/** Domyślne wartości nowego zadania na stronie cyklu (skrót `c` podstawia zespół i cykl). */
export interface ActiveCycleCreateDefaults {
  readonly teamId: string;
  readonly cycleId: string;
}

/** Zadanie otwarte na karcie, przy którym osoba może uruchomić licznik (akcja w ⌘K, K-09). */
export interface TimerIssueTarget {
  readonly issueId: string;
  readonly identifier: string;
}

/** Wynik uruchomienia licznika: nowy licznik i identyfikator zadania, którego licznik zatrzymał się i zapisał. */
export interface StartTimerResult {
  readonly timer: RunningTimer;
  readonly stoppedIdentifier: string | null;
}

export interface KivoTasksContextValue {
  readonly client: KivoTasksClient;
  readonly me: Me;
  readonly teams: readonly Team[];
  readonly teamsLoading: boolean;
  readonly teamsLoaded: boolean;
  readonly teamsError: string | null;
  readonly savedViews: readonly SavedView[];
  readonly savedViewsLoading: boolean;
  readonly savedViewsError: string | null;
  readonly currentTeamKey: string | null;
  readonly activeProjectCreateDefaults: ActiveProjectCreateDefaults | null;
  readonly activeCycleCreateDefaults: ActiveCycleCreateDefaults | null;
  readonly capabilityOverrides: TeamCapabilityOverrides;
  readonly issuesRevision: number;
  readonly projectsRevision: number;
  readonly initiativesRevision: number;
  readonly inboxUnreadCount: number;
  /** Uruchomiony licznik czasu pracy osoby (jeden na osobę) albo `null` (K-09, ADR-0115). */
  readonly runningTimer: RunningTimer | null;
  /** Rośnie po każdej zmianie licznika, żeby sekcje czasu pracy pobrały wpisy ponownie. */
  readonly timeRevision: number;
  readonly timerIssue: TimerIssueTarget | null;
  readonly todayYmd: string;
  readonly companyDaysOffByDate: ReadonlyMap<string, CompanyDayOff>;
  readonly ensureCompanyDaysOff: (years: readonly number[]) => void;
  readonly busy: boolean;
  readonly canRead: boolean;
  readonly canWriteTeam: (teamId?: string | null) => boolean;
  readonly canManageTeamById: (teamId?: string | null) => boolean;
  readonly canCreateTeam: boolean;
  readonly canManageProjects: boolean;
  readonly canManageInitiatives: boolean;
  readonly canManageIntegrations: boolean;
  readonly markTeamWriteDenied: (teamId: string) => void;
  readonly markTeamManageDenied: (teamId: string) => void;
  readonly reloadTeams: () => Promise<void>;
  readonly upsertTeam: (team: Team) => void;
  readonly reloadSavedViews: () => Promise<void>;
  readonly upsertSavedView: (view: SavedView) => void;
  readonly removeSavedView: (viewId: string) => void;
  readonly openCreateIssue: (defaults?: CreateIssueDefaults) => void;
  readonly openCreateProject: () => void;
  readonly setActiveIssueTeamKey: (teamKey: string | null) => void;
  readonly setActiveProjectCreateDefaults: (defaults: ActiveProjectCreateDefaults | null) => void;
  readonly setActiveCycleCreateDefaults: (defaults: ActiveCycleCreateDefaults | null) => void;
  readonly registerSearchFocus: (focusFn: (() => void) | null) => void;
  readonly bumpIssuesRevision: () => void;
  readonly bumpProjectsRevision: () => void;
  readonly bumpInitiativesRevision: () => void;
  readonly refreshInboxUnreadCount: () => Promise<void>;
  readonly setInboxUnreadCount: (next: number | ((prev: number) => number)) => void;
  readonly setTimerIssue: (
    next: TimerIssueTarget | null | ((prev: TimerIssueTarget | null) => TimerIssueTarget | null),
  ) => void;
  readonly refreshTimer: () => Promise<void>;
  readonly startTimer: (issueId: string) => Promise<StartTimerResult>;
  /** Zatrzymuje licznik i zwraca zapisane wpisy; `null`, gdy licznik już nie działał. */
  readonly stopTimer: () => Promise<StoppedTimer | null>;
  readonly bumpTimeRevision: () => void;
  readonly refreshSession: () => Promise<void>;
  readonly signOut: () => Promise<void>;
}

export const KivoTasksContext = createContext<KivoTasksContextValue | null>(null);

export function useKivoTasks(): KivoTasksContextValue {
  const value = useContext(KivoTasksContext);
  if (!value) {
    throw new Error("useKivoTasks wymaga kontekstu KivoTasksApp.");
  }
  return value;
}

/**
 * Pobiera (i buforuje na czas sesji przeglądarki) dni wolne firmy dla wszystkich lat występujących
 * w podanych terminach zadań. Błędy są pomijane po cichu (ADR-0107).
 */
export function useCompanyDaysOffForDates(
  dates: readonly (string | null | undefined)[],
): ReadonlyMap<string, CompanyDayOff> {
  const { companyDaysOffByDate, ensureCompanyDaysOff } = useKivoTasks();
  const yearsKey = collectDueDateYears(dates).join(",");

  useEffect(() => {
    if (!yearsKey) return;
    ensureCompanyDaysOff(yearsKey.split(",").map(Number));
  }, [yearsKey, ensureCompanyDaysOff]);

  return companyDaysOffByDate;
}
