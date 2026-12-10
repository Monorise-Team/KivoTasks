"use client";

import type { CompanyDayOff, IssueListItem } from "@kivotasks/client";
import { Avatar, Badge, cn } from "@monorise-team/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { APP_PATHS } from "../app-views";
import { findCompanyDayOff, isIssueOverdue } from "../issue-ui";
import {
  DueDateChip,
  IssueArchivedBadge,
  LabelPill,
  PriorityIcon,
  ProjectBadge,
  SlaChip,
  StateIcon,
} from "./IssueBadges";

export interface IssueRowProps {
  readonly issue: IssueListItem;
  readonly todayYmd: string;
  readonly companyDaysOffByDate: ReadonlyMap<string, CompanyDayOff>;
  readonly assigneeName: string | null;
  readonly isSelected?: boolean;
  readonly showStateIcon?: boolean;
  readonly showStateBadge?: boolean;
  readonly hideProjectBadge?: boolean;
  readonly hideLabels?: boolean;
  readonly hideDueDate?: boolean;
  readonly hideAssignee?: boolean;
  /** Strona archiwum pokazuje same zadania z archiwum, więc znaczek „W archiwum” byłby tam zbędny. */
  readonly hideArchivedBadge?: boolean;
  readonly metaText?: string | null;
  readonly action?: ReactNode;
  readonly onMouseEnter?: () => void;
  readonly rowRef?: (node: HTMLDivElement | null) => void;
}

/**
 * Wspólny wiersz zadania używany na liście zadań zespołu, w „Moich zadaniach”, na stronie archiwum oraz w zakładce „Zadania” projektu.
 */
export function IssueRow({
  issue,
  todayYmd,
  companyDaysOffByDate,
  assigneeName,
  isSelected = false,
  showStateIcon = false,
  showStateBadge = false,
  hideProjectBadge = false,
  hideLabels = false,
  hideDueDate = false,
  hideAssignee = false,
  hideArchivedBadge = false,
  metaText = null,
  action = null,
  onMouseEnter,
  rowRef,
}: IssueRowProps) {
  const overdue = isIssueOverdue(issue, todayYmd);
  const dayOff = findCompanyDayOff(issue.dueDate, companyDaysOffByDate);

  return (
    <div
      ref={rowRef}
      data-selected={isSelected ? "true" : undefined}
      onMouseEnter={onMouseEnter}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 transition-colors sm:flex-nowrap",
        isSelected ? "bg-bg-selected" : "hover:bg-row-hover",
      )}
    >
      <div className="flex shrink-0 items-center gap-2">
        <PriorityIcon priority={issue.priority} />
        {showStateIcon ? (
          <span title={`Status: ${issue.state.name}`}>
            <StateIcon category={issue.state.category} color={issue.state.color} />
          </span>
        ) : null}
        <span className="w-18 shrink-0 font-mono text-xs font-medium text-text-tertiary tabular-nums">
          {issue.identifier}
        </span>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Link
          href={APP_PATHS.issueDetail(issue.identifier)}
          className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
        >
          {issue.title}
        </Link>
        {!hideArchivedBadge && issue.archivedAt ? <IssueArchivedBadge /> : null}
      </div>

      {showStateBadge ? (
        <Badge tone="neutral" className="shrink-0">
          {issue.state.name}
        </Badge>
      ) : null}

      {!hideProjectBadge && issue.project ? <ProjectBadge project={issue.project} className="shrink-0" /> : null}

      {!hideLabels && issue.labels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {issue.labels.slice(0, 3).map((label) => (
            <LabelPill key={label.id} label={label} />
          ))}
          {issue.labels.length > 3 ? <Badge tone="neutral">+{issue.labels.length - 3}</Badge> : null}
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-3">
        <SlaChip issue={issue} />
        {!hideDueDate && issue.dueDate ? (
          <DueDateChip dueDate={issue.dueDate} overdue={overdue} dayOff={dayOff} todayYmd={todayYmd} size="md" />
        ) : null}

        {!hideAssignee ? (
          assigneeName ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
              title={`Osoba przypisana: ${assigneeName}`}
            >
              <Avatar name={assigneeName} seed={issue.assigneeAccountId ?? assigneeName} size="sm" />
              <span className="hidden max-w-28 truncate md:inline">{assigneeName}</span>
            </span>
          ) : (
            <span className="hidden w-24 text-right text-xs text-text-tertiary md:inline" aria-label="Nieprzypisane">
              Nieprzypisane
            </span>
          )
        ) : null}

        {metaText ? <span className="text-xs text-text-tertiary tabular-nums">{metaText}</span> : null}

        {action}
      </div>
    </div>
  );
}
