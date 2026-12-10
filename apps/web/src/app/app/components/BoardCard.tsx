"use client";

import type { CompanyDayOff, IssueListItem } from "@kivotasks/client";
import { Avatar, cn } from "@monorise-team/ui";
import { GripVertical } from "lucide-react";
import Link from "next/link";
import type { DragEvent, ReactNode } from "react";
import { APP_PATHS } from "../app-views";
import { findCompanyDayOff, isIssueOverdue } from "../issue-ui";
import { DueDateChip, LabelPill, PriorityIcon, ProjectBadge, SlaChip, StateIcon } from "./IssueBadges";

export interface BoardCardProps {
  readonly issue: IssueListItem;
  readonly todayYmd: string;
  readonly companyDaysOffByDate: ReadonlyMap<string, CompanyDayOff>;
  readonly assigneeName: string | null;
  readonly draggable?: boolean;
  readonly isDragging?: boolean;
  readonly isPending?: boolean;
  readonly showTopLine?: boolean;
  readonly showBottomLine?: boolean;
  readonly showStateIcon?: boolean;
  readonly hideProjectBadge?: boolean;
  readonly actionMenu?: ReactNode;
  readonly onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragEnd?: () => void;
  readonly onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

/**
 * Wspólna karta zadania dla tablicy zespołu oraz tablicy projektu (w podziale na kamienie milowe).
 */
export function BoardCard({
  issue,
  todayYmd,
  companyDaysOffByDate,
  assigneeName,
  draggable = false,
  isDragging = false,
  isPending = false,
  showTopLine = false,
  showBottomLine = false,
  showStateIcon = false,
  hideProjectBadge = false,
  actionMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: BoardCardProps) {
  const overdue = isIssueOverdue(issue, todayYmd);
  const dayOff = findCompanyDayOff(issue.dueDate, companyDaysOffByDate);

  return (
    <div className="flex flex-col gap-1.5">
      {showTopLine ? <div className="h-0.5 rounded-full bg-accent" aria-hidden /> : null}
      <div
        draggable={draggable && !isPending}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={cn(
          "flex flex-col gap-2 rounded-row border border-border-primary bg-bg-primary/90 p-3 shadow-xs transition-colors",
          draggable && !isPending && "cursor-grab hover:border-accent/45 active:cursor-grabbing",
          isDragging && "opacity-45",
          isPending && "opacity-65",
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {draggable ? <GripVertical className="size-3.5 text-text-tertiary" aria-hidden /> : null}
            <PriorityIcon priority={issue.priority} />
            {showStateIcon ? (
              <span title={`Status: ${issue.state.name}`}>
                <StateIcon category={issue.state.category} color={issue.state.color} className="size-3.5" />
              </span>
            ) : null}
            <span className="font-mono text-xs font-medium text-text-tertiary tabular-nums">{issue.identifier}</span>
          </div>

          {actionMenu}
        </div>

        <Link
          href={APP_PATHS.issueDetail(issue.identifier)}
          className="line-clamp-2 text-sm leading-snug font-medium text-text-primary hover:text-link hover:underline"
        >
          {issue.title}
        </Link>

        {(!hideProjectBadge && issue.project) || issue.labels.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {!hideProjectBadge && issue.project ? <ProjectBadge project={issue.project} /> : null}
            {issue.labels.map((label) => (
              <LabelPill key={label.id} label={label} />
            ))}
          </div>
        ) : null}

        {issue.dueDate || issue.sla || assigneeName ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            {issue.dueDate || issue.sla ? (
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {issue.dueDate ? (
                  <DueDateChip
                    dueDate={issue.dueDate}
                    overdue={overdue}
                    dayOff={dayOff}
                    todayYmd={todayYmd}
                    size="sm"
                  />
                ) : null}
                <SlaChip issue={issue} size="sm" />
              </span>
            ) : (
              <span />
            )}

            {assigneeName ? (
              <Avatar
                name={assigneeName}
                seed={issue.assigneeAccountId ?? assigneeName}
                size="sm"
                title={assigneeName}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {showBottomLine ? <div className="h-0.5 rounded-full bg-accent" aria-hidden /> : null}
    </div>
  );
}
