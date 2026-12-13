"use client";

import { ApiError } from "@kivotasks/client";
import type { IssuePullRequest } from "@kivotasks/contracts";
import { Badge, Banner, Button, TextField, useToast } from "@monorise-team/ui";
import { ExternalLink, GitBranch, GitPullRequest, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import { GITHUB_PR_STATE_LABELS, GITHUB_PR_STATE_TONES, isSafeExternalHttpUrl } from "../github-ui";
import { useKivoTasks } from "../KivoTasksContext";

export interface IssuePullRequestsSectionProps {
  readonly issueId: string;
  readonly teamId: string;
  readonly issueIdentifier: string;
  readonly pullRequests: readonly IssuePullRequest[];
  readonly canWrite: boolean;
  readonly onPullRequestsChanged: () => Promise<void>;
}

/**
 * Sekcja „Pull requesty” na karcie zadania: lista powiązanych pull requestów z GitHuba,
 * ręczne łączenie po adresie URL oraz odłączanie ręcznych powiązań.
 */
export function IssuePullRequestsSection({
  issueId,
  teamId,
  issueIdentifier,
  pullRequests,
  canWrite,
  onPullRequestsChanged,
}: IssuePullRequestsSectionProps) {
  const { client, markTeamWriteDenied } = useKivoTasks();
  const { toast } = useToast();

  const [formOpen, setFormOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);

  const handleLinkSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed || submitting || !canWrite) return;
    setSubmitting(true);
    setFormError(null);
    setActionError(null);
    try {
      const linked = await client.github.linkPullRequest(issueId, { url: trimmed });
      setUrlInput("");
      setFormOpen(false);
      await onPullRequestsChanged();
      toast({
        title: `Połączono pull request ${linked.repository}#${linked.number}`,
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(teamId);
      }
      setFormError(formatApiError(error, "Nie udało się połączyć pull requesta."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlink = async (pr: IssuePullRequest) => {
    if (!canWrite || pr.source !== "MANUAL" || unlinkingId) return;
    setUnlinkingId(pr.id);
    setActionError(null);
    try {
      await client.github.unlinkPullRequest(issueId, pr.id);
      await onPullRequestsChanged();
      toast({
        title: `Odłączono pull request ${pr.repository}#${pr.number}`,
        tone: "neutral",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(teamId);
      }
      setActionError(formatApiError(error, "Nie udało się odłączyć pull requesta."));
    } finally {
      setUnlinkingId(null);
    }
  };

  return (
    <section aria-labelledby="pull-requests-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitPullRequest className="size-4 text-text-tertiary" aria-hidden />
          <h2 id="pull-requests-heading" className="text-sm font-semibold text-text-primary">
            Pull requesty
          </h2>
          <Badge tone="neutral">{pullRequests.length}</Badge>
        </div>

        {canWrite ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            icon={<Plus aria-hidden />}
            onClick={() => {
              setFormOpen((prev) => !prev);
              setFormError(null);
            }}
          >
            Połącz pull request
          </Button>
        ) : null}
      </div>

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {formOpen && canWrite ? (
        <form
          onSubmit={(event) => void handleLinkSubmit(event)}
          className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/60 p-3.5"
        >
          <TextField
            label="Adres pull requesta w GitHubie"
            placeholder="https://github.com/acme/skaner/pull/7"
            value={urlInput}
            maxLength={500}
            error={formError ?? undefined}
            disabled={submitting}
            onChange={(event) => {
              setUrlInput(event.target.value);
              setFormError(null);
            }}
            required
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
            >
              Anuluj
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting || !urlInput.trim()}>
              {submitting ? "Łączenie…" : "Połącz pull request"}
            </Button>
          </div>
        </form>
      ) : null}

      {pullRequests.length === 0 ? (
        <p className="text-sm text-text-tertiary">
          Dodaj {issueIdentifier} do nazwy gałęzi albo napisz Fixes {issueIdentifier} w opisie pull requesta.
        </p>
      ) : (
        <ul
          aria-label="Lista pull requestów zadania"
          className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
        >
          {pullRequests.map((pr) => {
            const refLabel = `${pr.repository}#${pr.number}`;
            const safeUrl = isSafeExternalHttpUrl(pr.url) ? pr.url : null;
            return (
              <li
                key={pr.id}
                className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-row-hover"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={GITHUB_PR_STATE_TONES[pr.state]}>{GITHUB_PR_STATE_LABELS[pr.state]}</Badge>
                    {safeUrl ? (
                      <a
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-text-primary hover:text-link hover:underline"
                      >
                        <span className="shrink-0 font-mono text-xs text-text-tertiary">{refLabel}</span>
                        <span className="truncate">{pr.title}</span>
                        <ExternalLink className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
                      </a>
                    ) : (
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-text-primary">
                        <span className="shrink-0 font-mono text-xs text-text-tertiary">{refLabel}</span>
                        <span className="truncate">{pr.title}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-tertiary">
                    {pr.authorLogin ? <span>{pr.authorLogin}</span> : null}
                    {pr.authorLogin ? <span aria-hidden>·</span> : null}
                    <span className="inline-flex items-center gap-1 font-mono text-text-secondary">
                      <GitBranch className="size-3 shrink-0 text-text-tertiary" aria-hidden />
                      {pr.headBranch}
                    </span>
                    {pr.kind === "CLOSES" ? <Badge tone="neutral">zamyka zadanie</Badge> : null}
                  </div>
                </div>

                {canWrite && pr.source === "MANUAL" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    iconOnly
                    disabled={unlinkingId === pr.id}
                    aria-label={`Odłącz pull request ${refLabel}`}
                    title="Odłącz pull request"
                    onClick={() => void handleUnlink(pr)}
                  >
                    <X aria-hidden />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
