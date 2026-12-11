"use client";

import {
  COLOR_TOKENS,
  type ColorToken,
  type CompanyDayOff,
  type InitiativeStatus,
  type IssueLabelSummary,
  type IssueListItem,
  type IssueProjectSummary,
  type MemberAbsence,
  type ProjectHealth,
  type ProjectProgress,
  type ProjectStatus,
  type Team,
  type WorkflowStateCategory,
} from "@kivotasks/client";
import { Badge, Button, ProgressBar, cn } from "@monorise-team/ui";
import {
  AlertOctagon,
  Calendar,
  CalendarOff,
  ChartGantt,
  ChartLine,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  Funnel,
  Kanban,
  ListTodo,
  Minus,
  Plus,
  RefreshCcw,
  RefreshCw,
  Settings,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Timer,
  TimerOff,
  Users,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { APP_PATHS } from "../app-views";
import {
  COLOR_TOKEN_LABELS,
  formatCompanyDayOffLabel,
  formatDueDate,
  formatMemberAbsenceLabel,
  formatPriorityLabel,
  getColorTokenStyle,
  isMemberAbsenceCurrent,
} from "../issue-ui";
import { INITIATIVE_STATUS_TONES, formatInitiativeStatusLabel } from "../initiative-ui";
import { describeIssueSla } from "../sla-ui";
import {
  PROJECT_HEALTH_TONES,
  PROJECT_STATUS_TONES,
  formatProjectHealthLabel,
  formatProjectProgressCount,
  formatProjectProgressLabel,
  formatProjectProgressPercent,
  formatProjectStatusLabel,
} from "../project-ui";

export function PriorityIcon({
  priority,
  showLabel = false,
  className,
}: {
  priority: number;
  showLabel?: boolean;
  className?: string;
}) {
  const label = formatPriorityLabel(priority);
  let icon;
  switch (priority) {
    case 1:
      icon = <AlertOctagon className="size-4 shrink-0 text-danger" aria-hidden />;
      break;
    case 2:
      icon = <SignalHigh className="size-4 shrink-0 text-warning" aria-hidden />;
      break;
    case 3:
      icon = <SignalMedium className="size-4 shrink-0 text-text-secondary" aria-hidden />;
      break;
    case 4:
      icon = <SignalLow className="size-4 shrink-0 text-text-tertiary" aria-hidden />;
      break;
    default:
      icon = <Minus className="size-4 shrink-0 text-text-tertiary" aria-hidden />;
      break;
  }

  return (
    <span
      className={cn("inline-flex items-center gap-1.5", className)}
      title={`Priorytet: ${label}`}
      aria-label={showLabel ? undefined : `Priorytet: ${label}`}
    >
      {icon}
      {showLabel ? <span className="text-xs text-text-secondary">{label}</span> : null}
    </span>
  );
}

export function StateIcon({
  category,
  color,
  className,
}: {
  category: WorkflowStateCategory;
  color: ColorToken;
  className?: string;
}) {
  const style = getColorTokenStyle(color);
  const iconClass = cn("size-4 shrink-0", style.text, className);
  switch (category) {
    case "BACKLOG":
      return <CircleDashed className={iconClass} aria-hidden />;
    case "UNSTARTED":
      return <Circle className={iconClass} aria-hidden />;
    case "STARTED":
      return <CircleDot className={iconClass} aria-hidden />;
    case "COMPLETED":
      return <CheckCircle2 className={iconClass} aria-hidden />;
    case "CANCELED":
      return <XCircle className={iconClass} aria-hidden />;
  }
}

export function ColorDot({ color, className }: { color: ColorToken; className?: string }) {
  const style = getColorTokenStyle(color);
  return <span className={cn("inline-block size-2.5 shrink-0 rounded-full", style.dot, className)} aria-hidden />;
}

export function LabelPill({
  label,
  className,
}: {
  label: Pick<IssueLabelSummary, "name" | "color">;
  className?: string;
}) {
  const style = getColorTokenStyle(label.color);
  return (
    <span
      className={cn(
        "mr-no-text-shadow inline-flex max-w-40 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-tight font-medium",
        style.badge,
        className,
      )}
    >
      <ColorDot color={label.color} className="size-1.5" />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

export function ProjectBadge({
  project,
  className,
}: {
  project: Pick<IssueProjectSummary, "name" | "color">;
  className?: string;
}) {
  return (
    <span
      title={`Projekt: ${project.name}`}
      className={cn(
        "mr-no-text-shadow inline-flex max-w-44 items-center gap-1.5 rounded-control border border-border-primary bg-bg-tertiary/80 px-2 py-0.5 text-[11px] leading-tight font-medium text-text-secondary",
        className,
      )}
    >
      <ColorDot color={project.color} className="size-2" />
      <span className="truncate">{project.name}</span>
    </span>
  );
}

export function ProjectStatusBadge({ status, className }: { status: ProjectStatus; className?: string }) {
  return (
    <Badge tone={PROJECT_STATUS_TONES[status]} className={cn("shrink-0", className)}>
      {formatProjectStatusLabel(status)}
    </Badge>
  );
}

export function InitiativeStatusBadge({ status, className }: { status: InitiativeStatus; className?: string }) {
  return (
    <Badge tone={INITIATIVE_STATUS_TONES[status]} className={cn("shrink-0", className)}>
      {formatInitiativeStatusLabel(status)}
    </Badge>
  );
}

export function ProjectHealthBadge({ health, className }: { health: ProjectHealth; className?: string }) {
  return (
    <Badge tone={PROJECT_HEALTH_TONES[health]} className={cn("shrink-0", className)}>
      {formatProjectHealthLabel(health)}
    </Badge>
  );
}

export function IssueArchivedBadge({ className }: { className?: string }) {
  return (
    <Badge tone="neutral" className={cn("shrink-0", className)}>
      W archiwum
    </Badge>
  );
}

export function ProjectProgressDisplay({
  progress,
  showCounts = false,
  className,
}: {
  progress: ProjectProgress;
  showCounts?: boolean;
  className?: string;
}) {
  const ariaLabel = formatProjectProgressLabel(progress);
  const percentText = formatProjectProgressPercent(progress);
  const countText = formatProjectProgressCount(progress);

  return (
    <div className={cn("flex items-center gap-2", className)} title={ariaLabel}>
      <ProgressBar value={progress.percent} label={ariaLabel} className="min-w-16 flex-1" />
      <span className="shrink-0 text-xs font-medium text-text-secondary tabular-nums">{percentText}</span>
      {showCounts ? <span className="shrink-0 text-xs text-text-tertiary tabular-nums">{countText}</span> : null}
    </div>
  );
}

export function ColorPicker({
  value,
  onChange,
  disabled = false,
  ariaLabel = "Wybierz kolor",
}: {
  value: ColorToken;
  onChange: (color: ColorToken) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap items-center gap-1.5">
      {COLOR_TOKENS.map((token) => {
        const selected = token === value;
        const style = getColorTokenStyle(token);
        const label = COLOR_TOKEN_LABELS[token];
        return (
          <button
            key={token}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={() => onChange(token)}
            className={cn(
              "mr-press flex size-7 items-center justify-center rounded-full border transition-colors disabled:opacity-50",
              selected
                ? "border-accent bg-bg-selected ring-2 ring-accent/40"
                : "border-border-primary bg-bg-tertiary hover:bg-bg-hover",
            )}
          >
            <span className={cn("size-3.5 rounded-full", style.dot)} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

export function MemberAbsenceBadge({
  absence,
  todayYmd,
  className,
}: {
  absence: MemberAbsence | null | undefined;
  todayYmd?: string;
  className?: string;
}) {
  const label = formatMemberAbsenceLabel(absence, todayYmd);
  if (!label || !absence) return null;
  const current = isMemberAbsenceCurrent(absence, todayYmd);
  return (
    <Badge tone={current ? "warning" : "neutral"} className={cn("shrink-0", className)}>
      {label}
    </Badge>
  );
}

export function CompanyDayOffBadge({
  dayOff,
  className,
}: {
  dayOff: Pick<CompanyDayOff, "name"> | null | undefined;
  className?: string;
}) {
  if (!dayOff) return null;
  const label = formatCompanyDayOffLabel(dayOff);
  return (
    <Badge
      tone="warning"
      title={label}
      className={cn("h-auto min-h-5 max-w-full shrink-0 py-0.5 text-left leading-snug whitespace-normal", className)}
    >
      {label}
    </Badge>
  );
}

export function DueDateChip({
  dueDate,
  overdue,
  dayOff,
  todayYmd,
  size = "md",
  className,
}: {
  dueDate: string;
  overdue: boolean;
  dayOff?: Pick<CompanyDayOff, "name"> | null;
  todayYmd?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const formatted = formatDueDate(dueDate, todayYmd);
  const dayOffLabel = dayOff ? formatCompanyDayOffLabel(dayOff) : null;
  const baseTitle = overdue ? `Termin minął: ${dueDate}` : `Termin: ${dueDate}`;
  const fullTitle = dayOffLabel ? `${baseTitle}. ${dayOffLabel}` : baseTitle;
  const iconClass = size === "sm" ? "size-3 shrink-0" : "size-3.5 shrink-0";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs tabular-nums",
        overdue ? "font-medium text-danger" : dayOff ? "font-medium text-warning" : "text-text-tertiary",
        className,
      )}
      title={fullTitle}
      aria-label={dayOffLabel ? fullTitle : undefined}
    >
      {dayOff ? <CalendarOff className={iconClass} aria-hidden /> : <Calendar className={iconClass} aria-hidden />}
      <span>{formatted}</span>
      {dayOff ? (
        <span
          className={cn("inline-block size-1.5 shrink-0 rounded-full", overdue ? "bg-danger" : "bg-warning")}
          aria-hidden
        />
      ) : null}
    </span>
  );
}

const SLA_CHIP_CLASSES = {
  ON_TRACK: "text-text-tertiary",
  AT_RISK: "font-medium text-warning",
  BREACHED: "font-medium text-danger",
  MET: "text-success",
} as const;

/** Czas do terminu SLA zadania (etap 4e); kolor według stanu: zagrożone, przekroczone, dotrzymane. */
export function SlaChip({
  issue,
  now,
  size = "md",
  className,
}: {
  issue: Pick<IssueListItem, "sla" | "completedAt" | "canceledAt">;
  now?: Date;
  size?: "sm" | "md";
  className?: string;
}) {
  const view = describeIssueSla(issue, now);
  if (!view) return null;
  const iconClass = size === "sm" ? "size-3 shrink-0" : "size-3.5 shrink-0";
  const Icon = view.status === "BREACHED" ? TimerOff : Timer;
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs tabular-nums", SLA_CHIP_CLASSES[view.status], className)}
      title={view.title}
      aria-label={view.title}
    >
      <Icon className={iconClass} aria-hidden />
      <span>{view.label}</span>
    </span>
  );
}

export function TeamHeader({
  team,
  activeTab,
  canWrite,
  canManage,
  onNewIssue,
}: {
  team: Team;
  activeTab: "list" | "board" | "triage" | "cycles" | "insights" | "members" | "settings";
  canWrite: boolean;
  canManage: boolean;
  onNewIssue: () => void;
}) {
  const tabClass = (active: boolean) =>
    cn(
      "mr-press mr-no-text-shadow inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-sm font-medium transition-colors [&_svg]:size-4",
      active ? "bg-bg-selected text-accent-strong" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    );

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="accent" className="px-2 font-mono text-xs">
            {team.key}
          </Badge>
          <h1 className="truncate text-xl font-semibold text-text-primary">{team.name}</h1>
        </div>

        <nav aria-label={`Widoki zespołu ${team.name}`} className="flex items-center gap-1">
          <Link
            href={APP_PATHS.teamIssues(team.key)}
            aria-current={activeTab === "list" ? "page" : undefined}
            className={tabClass(activeTab === "list")}
          >
            <ListTodo aria-hidden />
            Lista
          </Link>
          <Link
            href={APP_PATHS.teamBoard(team.key)}
            aria-current={activeTab === "board" ? "page" : undefined}
            className={tabClass(activeTab === "board")}
          >
            <Kanban aria-hidden />
            Tablica
          </Link>
          {team.triageEnabled && canWrite ? (
            <Link
              href={APP_PATHS.teamTriage(team.key)}
              aria-current={activeTab === "triage" ? "page" : undefined}
              className={tabClass(activeTab === "triage")}
            >
              <Funnel aria-hidden />
              Triage
            </Link>
          ) : null}
          {team.cyclesEnabled ? (
            <Link
              href={APP_PATHS.teamCycles(team.key)}
              aria-current={activeTab === "cycles" ? "page" : undefined}
              className={tabClass(activeTab === "cycles")}
            >
              <RefreshCcw aria-hidden />
              Cykle
            </Link>
          ) : null}
          <Link
            href={APP_PATHS.teamInsights(team.key)}
            aria-current={activeTab === "insights" ? "page" : undefined}
            className={tabClass(activeTab === "insights")}
          >
            <ChartLine aria-hidden />
            Statystyki
          </Link>
          <Link
            href={APP_PATHS.teamMembers(team.key)}
            aria-current={activeTab === "members" ? "page" : undefined}
            className={tabClass(activeTab === "members")}
          >
            <Users aria-hidden />
            Członkowie
          </Link>
          {canManage ? (
            <Link
              href={APP_PATHS.teamSettings(team.key)}
              aria-current={activeTab === "settings" ? "page" : undefined}
              className={tabClass(activeTab === "settings")}
            >
              <Settings aria-hidden />
              Ustawienia
            </Link>
          ) : null}
        </nav>
      </div>

      {canWrite ? (
        <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onNewIssue}>
          Nowe zadanie
        </Button>
      ) : null}
    </div>
  );
}

export function ProjectsHeader({
  activeTab,
  filtersQuery,
  loading,
  canManageProjects,
  onRefresh,
  onNewProject,
}: {
  activeTab: "list" | "timeline";
  filtersQuery?: string;
  loading: boolean;
  canManageProjects: boolean;
  onRefresh: () => void;
  onNewProject: () => void;
}) {
  const tabClass = (active: boolean) =>
    cn(
      "mr-press mr-no-text-shadow inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-sm font-medium transition-colors [&_svg]:size-4",
      active ? "bg-bg-selected text-accent-strong" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    );

  const querySuffix = filtersQuery ? `?${filtersQuery}` : "";

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold text-text-primary">Projekty</h1>
          <nav aria-label="Widoki projektów" className="flex items-center gap-1">
            <Link
              href={`${APP_PATHS.projects}${querySuffix}`}
              aria-current={activeTab === "list" ? "page" : undefined}
              className={tabClass(activeTab === "list")}
            >
              <ListTodo aria-hidden />
              Lista
            </Link>
            <Link
              href={`${APP_PATHS.projectsTimeline}${querySuffix}`}
              aria-current={activeTab === "timeline" ? "page" : undefined}
              className={tabClass(activeTab === "timeline")}
            >
              <ChartGantt aria-hidden />
              Oś czasu
            </Link>
          </nav>
        </div>
        <p className="text-sm text-text-secondary">
          Planuj prace rozpięte na jednym lub wielu zespołach, śledź kamienie milowe i aktualizacje postępu.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon={<RefreshCw aria-hidden />} disabled={loading} onClick={onRefresh}>
          Odśwież
        </Button>
        {canManageProjects ? (
          <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onNewProject}>
            Nowy projekt
          </Button>
        ) : null}
      </div>
    </div>
  );
}
