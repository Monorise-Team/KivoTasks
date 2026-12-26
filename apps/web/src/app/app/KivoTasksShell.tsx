"use client";

import type { IssueTemplate, RunningTimer, SavedView, Team } from "@kivotasks/client";
import {
  AppShell,
  AppSwitcher,
  Banner,
  Button,
  Card,
  CommandPalette,
  Kbd,
  ThemedProductIcon,
  ShortcutsHelp,
  SidebarAccordion,
  SidebarCollapseButton,
  SidebarItem,
  SidebarLink,
  SidebarNav,
  SidebarShell,
  SupportBanner,
  cn,
  useCommandPalette,
  useHotkeys,
  useSidebar,
  useTheme,
  useToast,
  type AppSwitcherApps,
  type CommandPaletteGroup,
  type CommandPaletteItem,
} from "@monorise-team/ui";
import {
  Archive,
  ArrowLeftRight,
  Bell,
  Bookmark,
  ChartGantt,
  ChartLine,
  FileText,
  FolderKanban,
  FolderPlus,
  Funnel,
  Inbox,
  Kanban,
  Keyboard,
  ListTodo,
  LogOut,
  MessageSquare,
  Moon,
  Palette,
  Play,
  Plug,
  Plus,
  RefreshCcw,
  RefreshCw,
  Search,
  Settings,
  Share2,
  Square,
  Sun,
  Target,
  Users,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { appSwitchHref } from "./app-links";
import {
  APP_PATHS,
  canManageTeam,
  canReadIssues,
  canWriteIssues,
  formatApiError,
  parseAppRoute,
  switchAccountHref,
  teamKeyFromRoute,
  isPersonalRoute,
  visibleSettingsSections,
  type AppRouteMatch,
  type SettingsSectionId,
} from "./app-views";
import { ElapsedTime } from "./components/ElapsedTime";
import { StateIcon } from "./components/IssueBadges";
import { pickCurrentCycle } from "./cycle-ui";
import { sortIssueTemplates } from "./issue-template-ui";
import { formatPriorityLabel, orderPaletteSearchResults } from "./issue-ui";
import { useKivoTasks } from "./KivoTasksContext";
import { SIDEBAR_PERSONAL_VIEWS_LIMIT } from "./saved-views-ui";
import { buildShortcutHelpCategories } from "./shortcuts";
import { formatMinutes } from "./time-ui";

export interface KivoTasksShellProps {
  actionError: string | null;
  onDismissActionError: () => void;
  onFocusSearch: () => boolean;
  children: ReactNode;
}

/** Polecenia dla osoby z firmy, ukryte w trybie wsparcia (ADR-0119). */
const PERSONAL_PALETTE_ITEMS: ReadonlySet<string> = new Set([
  "action-switch-account",
  "go-inbox",
  "go-my-issues",
  "go-my-requests",
  "go-shared-projects",
]);

/**
 * Szkielet zalogowanej aplikacji KivoTasks: pasek boczny z zespołami, paleta poleceń `⌘K` z wyszukiwaniem
 * zadań `/api/v1/search`, globalne skróty (`c`, `/`, `g i`, `g t`, `g b`, `g c`, `g o`, `g w`, `?`) i karta treści.
 */
export function KivoTasksShell({ actionError, onDismissActionError, onFocusSearch, children }: KivoTasksShellProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { resolvedMode, setAppearance } = useTheme();
  const {
    client,
    me,
    teams,
    savedViews,
    currentTeamKey,
    todayYmd,
    activeProjectCreateDefaults,
    activeCycleCreateDefaults,
    capabilityOverrides,
    inboxUnreadCount,
    issuesRevision,
    busy,
    canManageProjects,
    canManageIntegrations,
    openCreateIssue,
    openCreateProject,
    refreshSession,
    signOut,
    runningTimer,
    timerIssue,
    startTimer,
    stopTimer,
  } = useKivoTasks();
  const { toast } = useToast();

  const route = useMemo(() => parseAppRoute(pathname), [pathname]);
  const palette = useCommandPalette();
  const [helpOpen, setHelpOpen] = useState(false);
  const [templatePaletteOpen, setTemplatePaletteOpen] = useState(false);
  const [templatePaletteState, setTemplatePaletteState] = useState<{
    readonly status: "idle" | "loading" | "ready" | "error";
    readonly groups: readonly { readonly team: Team; readonly templates: readonly IssueTemplate[] }[];
    readonly error: string | null;
  }>({ status: "idle", groups: [], error: null });

  // Tryb wsparcia (ADR-0119): operator ogląda dane firmy, ale nie ma skrzynki, swoich zadań ani innych kont
  const support = me.support;
  const isSupport = support !== null;
  const closedForSupport = isSupport && isPersonalRoute(route);
  useEffect(() => {
    if (closedForSupport) router.replace(APP_PATHS.teams);
  }, [closedForSupport, router]);

  const canRead = canReadIssues(me.capabilities);
  const canWrite = canWriteIssues(me.capabilities);
  const boardTeamKey = currentTeamKey ?? teams[0]?.key ?? null;
  const personalViews = useMemo(() => savedViews.filter((view) => view.scope === "PERSONAL"), [savedViews]);

  // `g c` prowadzi do bieżącego cyklu bieżącego zespołu, a gdy ten nie ma cykli, do pierwszego zespołu z cyklami
  const cyclesTeam = useMemo(() => {
    const active = currentTeamKey
      ? teams.find((team) => team.key.toUpperCase() === currentTeamKey.toUpperCase())
      : undefined;
    if (active?.cyclesEnabled) return active;
    return teams.find((team) => team.cyclesEnabled) ?? null;
  }, [teams, currentTeamKey]);

  // Licznik zgłoszeń w kolejce triage bieżącego zespołu (ADR-0108), odświeżany po każdej zmianie zadań
  const triageTeam = useMemo(() => {
    const active = currentTeamKey
      ? teams.find((team) => team.key.toUpperCase() === currentTeamKey.toUpperCase())
      : undefined;
    return active?.triageEnabled && canWriteIssues(me.capabilities, active.id, capabilityOverrides) ? active : null;
  }, [teams, currentTeamKey, me.capabilities, capabilityOverrides]);
  const [triagePending, setTriagePending] = useState<{ readonly teamId: string; readonly count: number } | null>(null);

  useEffect(() => {
    if (!triageTeam) return;
    let cancelled = false;
    client.teams
      .getTriageSettings(triageTeam.id)
      .then((settings) => {
        if (!cancelled) setTriagePending({ teamId: triageTeam.id, count: settings.pendingCount });
      })
      .catch(() => {
        // Licznik jest pomocniczy: błąd nie blokuje paska bocznego
      });
    return () => {
      cancelled = true;
    };
  }, [client, triageTeam, issuesRevision]);

  const navigate = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );

  const handleLinkClick = useCallback(
    (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      navigate(href);
    },
    [navigate],
  );

  // Licznik czasu pracy (K-09): zatrzymanie z paska bocznego i ⌘K, uruchomienie z ⌘K przy otwartym zadaniu
  const handleStopTimer = useCallback(async () => {
    const identifier = runningTimer?.identifier ?? null;
    try {
      const stopped = await stopTimer();
      const minutes = stopped ? stopped.entries.reduce((sum, entry) => sum + entry.minutes, 0) : 0;
      toast({
        title:
          stopped === null
            ? "Licznik już nie działał"
            : minutes > 0
              ? `Zapisano ${formatMinutes(minutes)}${identifier ? ` przy ${identifier}` : ""}`
              : "Licznik zatrzymany. Mniej niż minuta nie jest zapisywana",
        tone: stopped && minutes > 0 ? "success" : "neutral",
      });
    } catch (error) {
      toast({ title: formatApiError(error, "Nie udało się zatrzymać licznika."), tone: "danger" });
    }
  }, [runningTimer, stopTimer, toast]);

  const handleStartTimer = useCallback(async () => {
    if (!timerIssue) return;
    try {
      const { stoppedIdentifier } = await startTimer(timerIssue.issueId);
      toast({
        title: stoppedIdentifier
          ? `Licznik przy ${timerIssue.identifier} uruchomiony. Czas przy ${stoppedIdentifier} zapisany`
          : `Licznik przy ${timerIssue.identifier} uruchomiony`,
        tone: "success",
      });
    } catch (error) {
      toast({ title: formatApiError(error, "Nie udało się uruchomić licznika."), tone: "danger" });
    }
  }, [timerIssue, startTimer, toast]);

  const handleNewIssue = useCallback(() => {
    if (!canWrite || teams.length === 0) return;
    if (
      (route.kind === "cycle-detail" || route.kind === "cycle-board") &&
      activeCycleCreateDefaults &&
      activeCycleCreateDefaults.cycleId === route.cycleId
    ) {
      openCreateIssue({ teamId: activeCycleCreateDefaults.teamId, cycleId: activeCycleCreateDefaults.cycleId });
      return;
    }
    if (
      (route.kind === "project-detail" || route.kind === "project-issues") &&
      activeProjectCreateDefaults &&
      activeProjectCreateDefaults.projectId === route.projectId
    ) {
      openCreateIssue({
        teamId: activeProjectCreateDefaults.teamId,
        projectId: activeProjectCreateDefaults.projectId,
      });
      return;
    }
    const activeTeam = currentTeamKey
      ? teams.find((team) => team.key.toUpperCase() === currentTeamKey.toUpperCase())
      : undefined;
    openCreateIssue({
      teamId: activeTeam?.id,
      defaultAssignToMe: route.kind === "my-issues",
    });
  }, [canWrite, teams, currentTeamKey, activeProjectCreateDefaults, activeCycleCreateDefaults, openCreateIssue, route]);

  const goToCurrentCycle = useCallback(async () => {
    if (!cyclesTeam) return;
    try {
      const result = await client.cycles.list(cyclesTeam.id, { status: "active" });
      const cycle = pickCurrentCycle(result.items, todayYmd);
      navigate(cycle ? APP_PATHS.cycleDetail(cyclesTeam.key, cycle.id) : APP_PATHS.teamCycles(cyclesTeam.key));
    } catch {
      // Gdy nie da się pobrać cykli, pokazujemy zakładkę cykli z komunikatem błędu
      navigate(APP_PATHS.teamCycles(cyclesTeam.key));
    }
  }, [client, cyclesTeam, todayYmd, navigate]);

  const handleToggleThemeMode = useCallback(() => {
    setAppearance({ mode: resolvedMode === "dark" ? "light" : "dark" });
  }, [resolvedMode, setAppearance]);

  const handleSwitchAccount = useCallback(() => {
    window.location.assign(switchAccountHref(window.location.pathname, window.location.search));
  }, []);

  const handleSlashShortcut = useCallback(() => {
    const focused = onFocusSearch();
    if (!focused) {
      palette.setOpen(true);
    }
  }, [onFocusSearch, palette]);

  const hotkeys = useMemo(
    () => [
      {
        shortcut: "c",
        enabled: canWrite && teams.length > 0,
        handler: handleNewIssue,
      },
      {
        shortcut: "/",
        handler: handleSlashShortcut,
      },
      {
        shortcut: "g n",
        enabled: !isSupport,
        handler: () => navigate(APP_PATHS.inbox),
      },
      {
        shortcut: "g i",
        enabled: !isSupport,
        handler: () => navigate(APP_PATHS.myIssues),
      },
      {
        shortcut: "g p",
        handler: () => navigate(APP_PATHS.projects),
      },
      {
        shortcut: "g r",
        handler: () => navigate(APP_PATHS.initiatives),
      },
      {
        shortcut: "g v",
        handler: () => navigate(APP_PATHS.views),
      },
      {
        shortcut: "g t",
        handler: () => navigate(APP_PATHS.teams),
      },
      {
        shortcut: "g b",
        enabled: Boolean(boardTeamKey),
        handler: () => {
          if (boardTeamKey) {
            navigate(APP_PATHS.teamBoard(boardTeamKey));
          }
        },
      },
      {
        shortcut: "g c",
        enabled: Boolean(cyclesTeam),
        handler: () => void goToCurrentCycle(),
      },
      {
        shortcut: "g o",
        handler: () => navigate(APP_PATHS.settings),
      },
      {
        shortcut: "g w",
        handler: () => navigate(APP_PATHS.settingsAppearance),
      },
    ],
    [
      canWrite,
      isSupport,
      teams.length,
      handleNewIssue,
      handleSlashShortcut,
      navigate,
      boardTeamKey,
      cyclesTeam,
      goToCurrentCycle,
    ],
  );

  useHotkeys(hotkeys, { ignoreWhenModalOpen: true });

  const writableTeams = useMemo(
    () => teams.filter((team) => canWriteIssues(me.capabilities, team.id, capabilityOverrides)),
    [teams, me.capabilities, capabilityOverrides],
  );

  const openTemplatePalette = useCallback(() => {
    setTemplatePaletteState({ status: "loading", groups: [], error: null });
    setTemplatePaletteOpen(true);
  }, []);

  const handleTemplatePaletteOpenChange = useCallback((open: boolean) => {
    setTemplatePaletteOpen(open);
    if (!open) {
      setTemplatePaletteState({ status: "idle", groups: [], error: null });
    }
  }, []);

  useEffect(() => {
    if (!templatePaletteOpen) return;
    const activeTeam = currentTeamKey
      ? writableTeams.find((team) => team.key.toUpperCase() === currentTeamKey.toUpperCase())
      : undefined;
    const targetTeams = activeTeam ? [activeTeam] : writableTeams;
    if (targetTeams.length === 0) return;

    let cancelled = false;
    Promise.allSettled(
      targetTeams.map(async (team) => {
        const res = await client.issueTemplates.list(team.id);
        return { team, templates: sortIssueTemplates(res.templates) };
      }),
    ).then((results) => {
      if (cancelled) return;
      const groups: { readonly team: Team; readonly templates: readonly IssueTemplate[] }[] = [];
      let firstError: string | null = null;
      let anySucceeded = false;

      for (const result of results) {
        if (result.status === "fulfilled") {
          anySucceeded = true;
          if (result.value.templates.length > 0) {
            groups.push(result.value);
          }
        } else if (!firstError) {
          firstError = formatApiError(result.reason, "Nie udało się pobrać szablonów zadań.");
        }
      }

      if (!anySucceeded && firstError) {
        setTemplatePaletteState({ status: "error", groups: [], error: firstError });
        return;
      }
      setTemplatePaletteState({ status: "ready", groups, error: null });
    });

    return () => {
      cancelled = true;
    };
  }, [templatePaletteOpen, currentTeamKey, writableTeams, client]);

  const templatePaletteGroups = useMemo<CommandPaletteGroup[]>(() => {
    const multipleTeams = templatePaletteState.groups.length > 1;
    return templatePaletteState.groups.map(({ team, templates }) => ({
      id: `templates-${team.id}`,
      label: multipleTeams ? `${team.key} · ${team.name}` : `Szablony zespołu ${team.key}`,
      items: templates.map((template) => ({
        id: `template-${template.id}`,
        label: template.name,
        description: template.description ?? (template.title || undefined),
        icon: <FileText size={16} aria-hidden />,
        keywords: [
          team.key,
          team.name,
          template.name,
          template.title,
          ...(template.description ? [template.description] : []),
        ],
        onSelect: () => openCreateIssue({ teamId: team.id, templateId: template.id }),
      })),
    }));
  }, [templatePaletteState.groups, openCreateIssue]);

  const handlePaletteSearch = useCallback(
    async (query: string, signal: AbortSignal): Promise<CommandPaletteGroup[]> => {
      if (!canRead) return [];
      const result = await client.search.issues(query);
      if (signal.aborted) return [];
      const ordered = orderPaletteSearchResults(result.issues, query);
      if (ordered.length === 0) return [];
      const items: CommandPaletteItem[] = ordered.map((issue) => ({
        id: `issue-${issue.id}`,
        label: `${issue.identifier} · ${issue.title}`,
        description: issue.archivedAt
          ? `${issue.state.name} · ${formatPriorityLabel(issue.priority)} · W archiwum`
          : `${issue.state.name} · ${formatPriorityLabel(issue.priority)}`,
        icon: <StateIcon category={issue.state.category} color={issue.state.color} />,
        onSelect: () => navigate(APP_PATHS.issueDetail(issue.identifier)),
      }));
      return [{ id: "issues", label: "Zadania", items }];
    },
    [canRead, client, navigate],
  );

  const paletteGroups = useMemo<CommandPaletteGroup[]>(() => {
    const actionItems: CommandPaletteItem[] = [
      ...(canWrite
        ? [
            {
              id: "action-new-issue",
              label: "Nowe zadanie",
              icon: <Plus size={16} aria-hidden />,
              shortcut: "c",
              keywords: ["nowe", "utworz", "dodaj", "zadanie", "issue"],
              disabled: teams.length === 0,
              onSelect: handleNewIssue,
            },
            {
              id: "action-new-issue-from-template",
              label: "Nowe zadanie z szablonu",
              icon: <FileText size={16} aria-hidden />,
              keywords: ["szablon", "szablony", "template", "nowe", "zadanie"],
              disabled: writableTeams.length === 0,
              onSelect: openTemplatePalette,
            },
          ]
        : []),
      ...(canManageProjects
        ? [
            {
              id: "action-new-project",
              label: "Nowy projekt",
              icon: <FolderPlus size={16} aria-hidden />,
              keywords: ["nowy", "utworz", "dodaj", "projekt", "project"],
              disabled: teams.length === 0,
              onSelect: openCreateProject,
            },
          ]
        : []),
      ...(runningTimer
        ? [
            {
              id: "action-stop-timer",
              label: `Zatrzymaj licznik (${runningTimer.identifier})`,
              icon: <Square size={16} aria-hidden />,
              keywords: ["licznik", "zatrzymaj", "stop", "czas", "pracy", "timer"],
              onSelect: () => void handleStopTimer(),
            },
          ]
        : []),
      ...(timerIssue && runningTimer?.issueId.toLowerCase() !== timerIssue.issueId.toLowerCase()
        ? [
            {
              id: "action-start-timer",
              label: `Uruchom licznik przy ${timerIssue.identifier}`,
              icon: <Play size={16} aria-hidden />,
              keywords: ["licznik", "uruchom", "start", "czas", "pracy", "timer"],
              onSelect: () => void handleStartTimer(),
            },
          ]
        : []),
      {
        id: "action-toggle-theme",
        label: resolvedMode === "dark" ? "Przełącz na tryb jasny" : "Przełącz na tryb ciemny",
        icon: resolvedMode === "dark" ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />,
        keywords: ["motyw", "tryb", "jasny", "ciemny", "theme", "wyglad"],
        onSelect: handleToggleThemeMode,
      },
      {
        id: "action-shortcuts",
        label: "Skróty klawiszowe",
        icon: <Keyboard size={16} aria-hidden />,
        shortcut: "shift+?",
        keywords: ["skroty", "klawiatura", "pomoc", "klawisze"],
        onSelect: () => setHelpOpen(true),
      },
      {
        id: "action-refresh",
        label: "Odśwież",
        icon: <RefreshCw size={16} aria-hidden />,
        keywords: ["odswiez", "pobierz", "aktualizuj", "reload"],
        disabled: busy,
        onSelect: () => void refreshSession(),
      },
      {
        id: "action-switch-account",
        label: "Przełącz konto",
        icon: <ArrowLeftRight size={16} aria-hidden />,
        keywords: ["przelacz", "zmien", "konto", "inne konto", "switch", "account"],
        disabled: busy,
        onSelect: handleSwitchAccount,
      },
      {
        id: "action-sign-out",
        label: "Wyloguj",
        icon: <LogOut size={16} aria-hidden />,
        keywords: ["wyloguj", "wyjdz", "sesja", "konto"],
        disabled: busy,
        onSelect: () => void signOut(),
      },
    ];

    const goItems: CommandPaletteItem[] = [
      {
        id: "go-inbox",
        label: "Skrzynka",
        icon: <Inbox size={16} aria-hidden />,
        shortcut: "g n",
        keywords: ["skrzynka", "powiadomienia", "inbox", "wzmianki", "nieprzeczytane"],
        onSelect: () => navigate(APP_PATHS.inbox),
      },
      {
        id: "go-my-issues",
        label: "Moje zadania",
        icon: <ListTodo size={16} aria-hidden />,
        shortcut: "g i",
        keywords: ["zadania", "moje", "lista", "issues"],
        onSelect: () => navigate(APP_PATHS.myIssues),
      },
      {
        id: "go-my-requests",
        label: "Moje zgłoszenia",
        icon: <Funnel size={16} aria-hidden />,
        keywords: ["zgloszenia", "triage", "zgłoś", "inny zespół", "requests"],
        onSelect: () => navigate(APP_PATHS.myRequests),
      },
      {
        id: "go-projects",
        label: "Przejdź do projektów",
        icon: <FolderKanban size={16} aria-hidden />,
        shortcut: "g p",
        keywords: ["projekty", "projects", "kamienie", "milestones"],
        onSelect: () => navigate(APP_PATHS.projects),
      },
      {
        id: "go-projects-timeline",
        label: "Oś czasu projektów",
        icon: <ChartGantt size={16} aria-hidden />,
        keywords: ["os czasu", "oś czasu", "timeline", "harmonogram", "roadmap", "projekty", "mapa drogowa"],
        onSelect: () => navigate(APP_PATHS.projectsTimeline),
      },
      {
        id: "go-initiatives",
        label: "Przejdź do inicjatyw",
        icon: <Target size={16} aria-hidden />,
        shortcut: "g r",
        keywords: ["inicjatywy", "initiatives", "roadmap", "cele"],
        onSelect: () => navigate(APP_PATHS.initiatives),
      },
      {
        id: "go-shared-projects",
        label: "Udostępnione mi",
        icon: <Share2 size={16} aria-hidden />,
        keywords: ["udostepnione", "udostępnione", "gosc", "gość", "projekty", "shared", "guest"],
        onSelect: () => navigate(APP_PATHS.sharedProjects),
      },
      {
        id: "go-views",
        label: "Przejdź do widoków",
        icon: <Bookmark size={16} aria-hidden />,
        shortcut: "g v",
        keywords: ["widoki", "zapisane", "filtry", "views", "saved"],
        onSelect: () => navigate(APP_PATHS.views),
      },
      {
        id: "go-teams",
        label: "Zespoły",
        icon: <Users size={16} aria-hidden />,
        shortcut: "g t",
        keywords: ["zespoly", "jednostki", "klucze", "teams"],
        onSelect: () => navigate(APP_PATHS.teams),
      },
      ...(boardTeamKey
        ? [
            {
              id: "go-current-board",
              label: `Tablica zespołu ${boardTeamKey}`,
              icon: <Kanban size={16} aria-hidden />,
              shortcut: "g b",
              keywords: ["tablica", "board", "kanban", boardTeamKey.toLowerCase()],
              onSelect: () => navigate(APP_PATHS.teamBoard(boardTeamKey)),
            },
          ]
        : []),
      ...(cyclesTeam
        ? [
            {
              id: "go-current-cycle",
              label: `Bieżący cykl zespołu ${cyclesTeam.key}`,
              icon: <RefreshCcw size={16} aria-hidden />,
              shortcut: "g c",
              keywords: ["cykl", "cykle", "cycle", "sprint", "iteracja", cyclesTeam.key.toLowerCase()],
              onSelect: () => void goToCurrentCycle(),
            },
          ]
        : []),
      {
        id: "go-settings",
        label: "Ustawienia",
        icon: <Settings size={16} aria-hidden />,
        shortcut: "g o",
        keywords: ["ustawienia", "opcje", "settings"],
        onSelect: () => navigate(APP_PATHS.settings),
      },
      ...visibleSettingsSections(canManageIntegrations, undefined, isSupport).map((section): CommandPaletteItem => {
        const meta: Record<
          SettingsSectionId,
          { readonly icon: ReactNode; readonly shortcut?: string; readonly keywords: string[] }
        > = {
          appearance: {
            icon: <Palette size={16} aria-hidden />,
            shortcut: "g w",
            keywords: ["wyglad", "motyw", "tapeta", "ustawienia"],
          },
          notifications: {
            icon: <Bell size={16} aria-hidden />,
            keywords: ["powiadomienia", "email", "e-mail", "mail", "telefon", "ustawienia", "notifications", "terminy"],
          },
          slack: {
            icon: <MessageSquare size={16} aria-hidden />,
            keywords: ["slack", "polaczenia", "połączenia", "konto", "integracje", "ustawienia"],
          },
          integrations: {
            icon: <Plug size={16} aria-hidden />,
            keywords: ["integracje", "github", "slack", "pull request", "repozytoria", "ustawienia"],
          },
        };
        const sectionMeta = meta[section.id];
        return {
          id: `go-${section.id}`,
          label: section.label,
          icon: sectionMeta.icon,
          ...(sectionMeta.shortcut ? { shortcut: sectionMeta.shortcut } : {}),
          keywords: sectionMeta.keywords,
          onSelect: () => navigate(section.path),
        };
      }),
    ];

    const teamItems: CommandPaletteItem[] = teams.flatMap((team) => {
      const items: CommandPaletteItem[] = [
        {
          id: `team-${team.id}`,
          label: `${team.key} · ${team.name}`,
          description: "Lista zadań zespołu",
          icon: <ListTodo size={16} aria-hidden />,
          keywords: [team.key, team.name, "zespol", "lista"],
          onSelect: () => navigate(APP_PATHS.teamIssues(team.key)),
        },
        {
          id: `team-board-${team.id}`,
          label: `Tablica: ${team.key} · ${team.name}`,
          description: "Widok kolumn statusów",
          icon: <Kanban size={16} aria-hidden />,
          keywords: [team.key, team.name, "tablica", "board"],
          onSelect: () => navigate(APP_PATHS.teamBoard(team.key)),
        },
        ...(team.triageEnabled && canWriteIssues(me.capabilities, team.id, capabilityOverrides)
          ? [
              {
                id: `team-triage-${team.id}`,
                label: `Triage: ${team.key} · ${team.name}`,
                description: "Zgłoszenia od osób spoza zespołu do przejrzenia",
                icon: <Funnel size={16} aria-hidden />,
                keywords: [team.key, team.name, "triage", "zgloszenia", "kolejka"],
                onSelect: () => navigate(APP_PATHS.teamTriage(team.key)),
              },
            ]
          : []),
        ...(team.cyclesEnabled
          ? [
              {
                id: `team-cycles-${team.id}`,
                label: `Cykle: ${team.key} · ${team.name}`,
                description: "Bieżący, przyszłe i zamknięte cykle zespołu",
                icon: <RefreshCcw size={16} aria-hidden />,
                keywords: [team.key, team.name, "cykle", "cycles", "sprint"],
                onSelect: () => navigate(APP_PATHS.teamCycles(team.key)),
              },
            ]
          : []),
        {
          id: `team-members-${team.id}`,
          label: `Członkowie: ${team.key} · ${team.name}`,
          description: "Lista członków zespołu i nieobecności",
          icon: <Users size={16} aria-hidden />,
          keywords: [team.key, team.name, "czlonkowie", "members", "nieobecnosci"],
          onSelect: () => navigate(APP_PATHS.teamMembers(team.key)),
        },
        {
          id: `team-insights-${team.id}`,
          label: `Statystyki: ${team.key} · ${team.name}`,
          description: "Otwarte zadania, tempo tygodniowe i czas realizacji",
          icon: <ChartLine size={16} aria-hidden />,
          keywords: [team.key, team.name, "statystyki", "insights", "wykresy", "czas realizacji"],
          onSelect: () => navigate(APP_PATHS.teamInsights(team.key)),
        },
        {
          id: `team-archive-${team.id}`,
          label: `Archiwum zespołu: ${team.key} · ${team.name}`,
          description: "Zarchiwizowane zadania zespołu",
          icon: <Archive size={16} aria-hidden />,
          keywords: [team.key, team.name, "archiwum", "archive", "zarchiwizowane", "przywroc"],
          onSelect: () => navigate(APP_PATHS.teamArchive(team.key)),
        },
      ];
      if (canManageTeam(me.capabilities, team.id, capabilityOverrides)) {
        items.push({
          id: `team-settings-${team.id}`,
          label: `Ustawienia: ${team.key} · ${team.name}`,
          description: "Klucz zespołu, statusy obiegu, etykiety, cykle i archiwum",
          icon: <Settings size={16} aria-hidden />,
          keywords: [team.key, team.name, "ustawienia", "statusy", "etykiety", "cykle", "archiwum"],
          onSelect: () => navigate(APP_PATHS.teamSettings(team.key)),
        });
      }
      return items;
    });

    const isAvailable = (item: CommandPaletteItem) => !isSupport || !PERSONAL_PALETTE_ITEMS.has(item.id);
    const groups: CommandPaletteGroup[] = [
      { id: "actions", label: "Działania", items: actionItems.filter(isAvailable) },
      { id: "go", label: "Przejdź do", items: goItems.filter(isAvailable) },
    ];
    if (teamItems.length > 0) {
      groups.push({ id: "teams", label: "Zespoły", items: teamItems });
    }
    return groups;
  }, [
    canWrite,
    canManageProjects,
    canManageIntegrations,
    isSupport,
    teams,
    writableTeams.length,
    handleNewIssue,
    openTemplatePalette,
    openCreateProject,
    resolvedMode,
    handleToggleThemeMode,
    busy,
    refreshSession,
    handleSwitchAccount,
    signOut,
    runningTimer,
    timerIssue,
    handleStopTimer,
    handleStartTimer,
    navigate,
    boardTeamKey,
    cyclesTeam,
    goToCurrentCycle,
    me.capabilities,
    capabilityOverrides,
  ]);

  const shortcutCategories = useMemo(
    () =>
      buildShortcutHelpCategories({
        canWriteIssues: canWrite && teams.length > 0,
        hasBoardTarget: Boolean(boardTeamKey),
        hasCycleTarget: Boolean(cyclesTeam),
        hasPersonalViews: !isSupport,
      }),
    [canWrite, teams.length, boardTeamKey, cyclesTeam, isSupport],
  );

  const currentSavedView =
    route.kind === "view-detail" ? savedViews.find((view) => view.id === route.viewId) : undefined;
  const isBoardRoute =
    route.kind === "team-board" ||
    route.kind === "cycle-board" ||
    route.kind === "project-issues" ||
    route.kind === "projects-timeline" ||
    currentSavedView?.layout === "BOARD";

  return (
    <AppShell titleBar={support ? <SupportBanner expiresAt={support.expiresAt} /> : undefined}>
      <SidebarShell
        aria-label="Nawigacja KivoTasks"
        footer={
          <SidebarFooter
            runningTimer={runningTimer}
            onStopTimer={() => void handleStopTimer()}
            activeSettings={route.kind === "settings"}
            busy={busy}
            onLinkClick={handleLinkClick}
            onSwitchAccount={isSupport ? undefined : handleSwitchAccount}
            onSignOut={() => void signOut()}
          />
        }
      >
        <SidebarHeader
          organizationName={me.organization.name}
          personName={me.employee.fullName}
          email={me.account.email}
          apps={me.apps}
        />
        <SidebarQuickActions
          canWrite={canWrite && teams.length > 0}
          onNewIssue={handleNewIssue}
          onOpenPalette={() => palette.setOpen(true)}
        />
        <SidebarNav>
          {isSupport ? null : (
            <>
              <SidebarLink
                href={APP_PATHS.inbox}
                icon={<Inbox aria-hidden />}
                label="Skrzynka"
                count={inboxUnreadCount > 0 ? inboxUnreadCount : undefined}
                active={route.kind === "inbox"}
                onClick={handleLinkClick(APP_PATHS.inbox)}
              />
              <SidebarLink
                href={APP_PATHS.myIssues}
                icon={<ListTodo aria-hidden />}
                label="Moje zadania"
                active={route.kind === "my-issues" || route.kind === "my-requests"}
                onClick={handleLinkClick(APP_PATHS.myIssues)}
              />
            </>
          )}
          <SidebarLink
            href={APP_PATHS.projects}
            icon={<FolderKanban aria-hidden />}
            label="Projekty"
            active={
              route.kind === "projects" ||
              route.kind === "projects-timeline" ||
              route.kind === "project-detail" ||
              route.kind === "project-issues"
            }
            onClick={handleLinkClick(APP_PATHS.projects)}
          />
          <SidebarLink
            href={APP_PATHS.initiatives}
            icon={<Target aria-hidden />}
            label="Inicjatywy"
            active={route.kind === "initiatives" || route.kind === "initiative-detail"}
            onClick={handleLinkClick(APP_PATHS.initiatives)}
          />
          <SidebarViewsSection personalViews={personalViews} route={route} onLinkClick={handleLinkClick} />
          <SidebarLink
            href={APP_PATHS.teams}
            icon={<Users aria-hidden />}
            label="Zespoły"
            active={route.kind === "teams"}
            onClick={handleLinkClick(APP_PATHS.teams)}
          />

          {teams.length > 0 ? (
            <SidebarTeamsList
              title={isSupport ? "Zespoły firmy" : "Twoje zespoły"}
              teams={teams}
              route={route}
              canManageTeamFor={(teamId) => canManageTeam(me.capabilities, teamId, capabilityOverrides)}
              canTriageFor={(teamId) => canWriteIssues(me.capabilities, teamId, capabilityOverrides)}
              triagePendingCount={(teamId) => (triagePending?.teamId === teamId ? triagePending.count : 0)}
              onLinkClick={handleLinkClick}
            />
          ) : null}
        </SidebarNav>
      </SidebarShell>

      <Card surface="reading" className="relative min-w-0 flex-1 overflow-y-auto">
        <main
          className={cn("mx-auto flex min-h-full w-full flex-col gap-5 p-6", isBoardRoute ? "max-w-none" : "max-w-6xl")}
        >
          {actionError ? <Banner tone="danger" message={actionError} onDismiss={onDismissActionError} /> : null}
          {closedForSupport ? null : children}
        </main>
      </Card>

      <CommandPalette
        open={palette.open}
        onOpenChange={palette.onOpenChange}
        groups={paletteGroups}
        onSearch={handlePaletteSearch}
        searchDebounceMs={200}
        searchResultsLabel="Zadania"
        loadingText="Szukanie zadań…"
        placeholder="Szukaj zadań po identyfikatorze lub tytule albo wybierz polecenie…"
        emptyText="Nic nie pasuje."
      />
      <CommandPalette
        open={templatePaletteOpen}
        onOpenChange={handleTemplatePaletteOpenChange}
        groups={templatePaletteGroups}
        title="Nowe zadanie z szablonu"
        placeholder="Wybierz szablon zadania…"
        emptyText={
          templatePaletteState.status === "loading"
            ? "Wczytywanie szablonów…"
            : (templatePaletteState.error ?? "Brak szablonów zadań.")
        }
      />
      <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} bindShortcut categories={shortcutCategories} />
    </AppShell>
  );
}

function SidebarHeader({
  organizationName,
  personName,
  email,
  apps,
}: {
  organizationName: string;
  personName: string;
  /** `null` w trybie wsparcia: operator nie przechodzi do innych aplikacji firmy. */
  email: string | null;
  apps: AppSwitcherApps;
}) {
  const { collapsed } = useSidebar();
  const switcher =
    email === null ? null : (
      <AppSwitcher
        apps={apps}
        current="kivotasks"
        hrefFor={(app) => appSwitchHref(app, email, window.location.origin)}
        className={collapsed ? undefined : "-my-1.5"}
      />
    );
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2 pt-3 pb-2">
        <div title={`KivoTasks · ${organizationName} · ${personName}`}>
          <ThemedProductIcon product="kivotasks" size={32} alt="" />
        </div>
        {switcher}
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5 px-3 pt-3 pb-2">
      <ThemedProductIcon product="kivotasks" size={32} alt="" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-text-tertiary uppercase">KivoTasks</p>
          {switcher}
        </div>
        <p className="truncate text-sm font-semibold text-text-primary">{organizationName}</p>
        <p className="truncate text-xs text-text-secondary">{personName}</p>
      </div>
    </div>
  );
}

function SidebarQuickActions({
  canWrite,
  onNewIssue,
  onOpenPalette,
}: {
  canWrite: boolean;
  onNewIssue: () => void;
  onOpenPalette: () => void;
}) {
  const { collapsed } = useSidebar();
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 px-2 pb-1">
        {canWrite ? (
          <Button variant="primary" size="xs" iconOnly aria-label="Nowe zadanie" onClick={onNewIssue}>
            <Plus aria-hidden />
          </Button>
        ) : null}
        <Button variant="ghost" size="xs" iconOnly aria-label="Szukaj w KivoTasks" onClick={onOpenPalette}>
          <Search aria-hidden />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 px-2.5 pb-1">
      {canWrite ? (
        <Button
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden />}
          className="w-full justify-between"
          onClick={onNewIssue}
        >
          <span className="flex-1 text-left">Nowe zadanie</span>
          <Kbd className="border-accent-fg/25 bg-accent-fg/15 text-accent-fg">C</Kbd>
        </Button>
      ) : null}
      <button
        type="button"
        onClick={onOpenPalette}
        className="mr-row mr-press flex h-8 w-full items-center gap-2 border border-border-primary bg-bg-tertiary/70 px-2.5 text-left text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
      >
        <Search className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
        <span className="flex-1 truncate">Szukaj lub polecenie…</span>
        <Kbd className="px-1">⌘K</Kbd>
      </button>
    </div>
  );
}

function SidebarViewsSection({
  personalViews,
  route,
  onLinkClick,
}: {
  personalViews: readonly SavedView[];
  route: AppRouteMatch;
  onLinkClick: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { collapsed } = useSidebar();
  const visiblePersonalViews = personalViews.slice(0, SIDEBAR_PERSONAL_VIEWS_LIMIT);
  const hasMorePersonalViews = personalViews.length > SIDEBAR_PERSONAL_VIEWS_LIMIT;

  return (
    <div className="flex flex-col gap-0.5">
      <SidebarLink
        href={APP_PATHS.views}
        icon={<Bookmark aria-hidden />}
        label="Widoki"
        active={route.kind === "views" || (collapsed && route.kind === "view-detail")}
        onClick={onLinkClick(APP_PATHS.views)}
      />
      {!collapsed && visiblePersonalViews.length > 0 ? (
        <div className="ml-4 flex flex-col gap-0.5 border-l border-border-secondary pl-2">
          {visiblePersonalViews.map((view) => {
            const viewHref = APP_PATHS.viewDetail(view.id);
            return (
              <SidebarLink
                key={view.id}
                href={viewHref}
                icon={view.layout === "BOARD" ? <Kanban aria-hidden /> : <ListTodo aria-hidden />}
                label={view.name}
                active={route.kind === "view-detail" && route.viewId === view.id}
                onClick={onLinkClick(viewHref)}
              />
            );
          })}
          {hasMorePersonalViews ? (
            <SidebarLink
              href={APP_PATHS.views}
              label="Wszystkie widoki"
              active={false}
              onClick={onLinkClick(APP_PATHS.views)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SidebarTeamsList({
  title,
  teams,
  route,
  canManageTeamFor,
  canTriageFor,
  triagePendingCount,
  onLinkClick,
}: {
  title: string;
  teams: readonly Team[];
  route: AppRouteMatch;
  canManageTeamFor: (teamId: string) => boolean;
  canTriageFor: (teamId: string) => boolean;
  triagePendingCount: (teamId: string) => number;
  onLinkClick: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { collapsed } = useSidebar();
  const activeTeamKey = teamKeyFromRoute(route)?.toUpperCase() ?? null;

  return (
    <SidebarAccordion title={title} visibleCount={6}>
      {teams.map((team) => {
        const isCurrentTeam = activeTeamKey === team.key.toUpperCase();
        const issuesHref = APP_PATHS.teamIssues(team.key);
        const boardHref = APP_PATHS.teamBoard(team.key);
        const cyclesHref = APP_PATHS.teamCycles(team.key);
        const triageHref = APP_PATHS.teamTriage(team.key);
        const triageCount = triagePendingCount(team.id);
        const membersHref = APP_PATHS.teamMembers(team.key);
        const insightsHref = APP_PATHS.teamInsights(team.key);
        const settingsHref = APP_PATHS.teamSettings(team.key);

        return (
          <div key={team.id} className="flex flex-col gap-0.5">
            <SidebarLink
              href={issuesHref}
              icon={
                <span className="inline-flex min-w-6 items-center justify-center rounded bg-bg-tertiary px-1 font-mono text-[10px] font-semibold text-text-secondary">
                  {team.key}
                </span>
              }
              label={team.name}
              active={isCurrentTeam && route.kind === "team-issues"}
              onClick={onLinkClick(issuesHref)}
            />
            {!collapsed && isCurrentTeam ? (
              <div className="ml-4 flex flex-col gap-0.5 border-l border-border-secondary pl-2">
                {team.triageEnabled && canTriageFor(team.id) ? (
                  <SidebarLink
                    href={triageHref}
                    icon={<Funnel aria-hidden />}
                    label="Triage"
                    count={triageCount > 0 ? triageCount : undefined}
                    active={route.kind === "team-triage"}
                    onClick={onLinkClick(triageHref)}
                  />
                ) : null}
                <SidebarLink
                  href={boardHref}
                  icon={<Kanban aria-hidden />}
                  label="Tablica"
                  active={route.kind === "team-board"}
                  onClick={onLinkClick(boardHref)}
                />
                {team.cyclesEnabled ? (
                  <SidebarLink
                    href={cyclesHref}
                    icon={<RefreshCcw aria-hidden />}
                    label="Cykle"
                    active={
                      route.kind === "team-cycles" || route.kind === "cycle-detail" || route.kind === "cycle-board"
                    }
                    onClick={onLinkClick(cyclesHref)}
                  />
                ) : null}
                <SidebarLink
                  href={insightsHref}
                  icon={<ChartLine aria-hidden />}
                  label="Statystyki"
                  active={route.kind === "team-insights"}
                  onClick={onLinkClick(insightsHref)}
                />
                <SidebarLink
                  href={membersHref}
                  icon={<Users aria-hidden />}
                  label="Członkowie"
                  active={route.kind === "team-members"}
                  onClick={onLinkClick(membersHref)}
                />
                {canManageTeamFor(team.id) ? (
                  <SidebarLink
                    href={settingsHref}
                    icon={<Settings aria-hidden />}
                    label="Ustawienia"
                    active={route.kind === "team-settings"}
                    onClick={onLinkClick(settingsHref)}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </SidebarAccordion>
  );
}

function SidebarFooter({
  runningTimer,
  onStopTimer,
  activeSettings,
  busy,
  onLinkClick,
  onSwitchAccount,
  onSignOut,
}: {
  runningTimer: RunningTimer | null;
  onStopTimer: () => void;
  activeSettings: boolean;
  busy: boolean;
  onLinkClick: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
  onSwitchAccount?: () => void;
  onSignOut: () => void;
}) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex w-full flex-col gap-1", collapsed && "items-center")}>
      {runningTimer ? (
        <RunningTimerIndicator
          timer={runningTimer}
          collapsed={collapsed}
          onStop={onStopTimer}
          onLinkClick={onLinkClick}
        />
      ) : null}
      <SidebarLink
        href={APP_PATHS.settings}
        icon={<Settings aria-hidden />}
        label="Ustawienia"
        active={activeSettings}
        onClick={onLinkClick(APP_PATHS.settings)}
      />
      {onSwitchAccount ? (
        <SidebarItem
          icon={<ArrowLeftRight aria-hidden />}
          label="Przełącz konto"
          onClick={onSwitchAccount}
          disabled={busy}
        />
      ) : null}
      <SidebarItem icon={<LogOut aria-hidden />} label="Wyloguj" onClick={onSignOut} disabled={busy} />
      <SidebarCollapseButton />
    </div>
  );
}

/** Uruchomiony licznik czasu pracy w stopce paska bocznego: zadanie, czas od startu i „Zatrzymaj” (K-09). */
function RunningTimerIndicator({
  timer,
  collapsed,
  onStop,
  onLinkClick,
}: {
  timer: RunningTimer;
  collapsed: boolean;
  onStop: () => void;
  onLinkClick: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const href = APP_PATHS.issueDetail(timer.identifier);
  if (collapsed) {
    return (
      <SidebarItem icon={<Square aria-hidden />} label={`Zatrzymaj licznik (${timer.identifier})`} onClick={onStop} />
    );
  }
  return (
    <div
      role="group"
      aria-label={`Licznik czasu pracy przy ${timer.identifier}`}
      className="mb-1 flex items-center gap-2 rounded-card border border-border-primary bg-bg-secondary/60 px-2.5 py-1.5"
    >
      <a
        href={href}
        onClick={onLinkClick(href)}
        title={timer.title}
        className="flex min-w-0 flex-1 flex-col rounded-sm hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span className="truncate text-xs text-text-tertiary">
          <span className="font-mono">{timer.identifier}</span> {timer.title}
        </span>
        <ElapsedTime startedAt={timer.startedAt} className="text-sm font-medium text-text-primary tabular-nums" />
      </a>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        iconOnly
        aria-label={`Zatrzymaj licznik przy ${timer.identifier}`}
        title="Zatrzymaj licznik"
        onClick={onStop}
      >
        <Square aria-hidden />
      </Button>
    </div>
  );
}
