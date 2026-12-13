"use client";

import type { GithubInstallation, GithubIntegration } from "@kivotasks/contracts";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  SettingSection,
  Skeleton,
  useToast,
} from "@monorise-team/ui";
import { GitPullRequest, Unlink } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { APP_PATHS, formatApiError } from "./app-views";
import { GITHUB_ACCOUNT_TYPE_LABELS } from "./github-ui";
import { formatDateTime } from "./issue-ui";
import { useKivoTasks } from "./KivoTasksContext";

const GITHUB_SECTION_DESCRIPTION =
  "Pull requesty pojawiają się na kartach zadań, a powiązania zamykające przesuwają statusy według ustawień zespołu. KivoTasks odczytuje tylko metadane pull requestów i nigdy nie czyta kodu źródłowego.";

/**
 * Strona „Integracje” dla całej firmy (`/integrations`): lista instalacji GitHuba i odłączanie.
 * Dostępna wyłącznie przy uprawnieniu `kivotasks.integrations.manage`.
 */
export function IntegrationsView() {
  const { toast } = useToast();
  const { client, canManageIntegrations } = useKivoTasks();

  const [state, setState] = useState<{
    readonly integration: GithubIntegration | null;
    readonly error: string | null;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<GithubInstallation | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  useEffect(() => {
    if (!canManageIntegrations) return;
    let cancelled = false;
    client.github
      .integration()
      .then((integration) => {
        if (cancelled) return;
        setState({ integration, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          integration: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień integracji z GitHubem."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, canManageIntegrations]);

  if (!canManageIntegrations) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-text-primary">Integracje</h1>
          <p className="text-sm text-text-secondary">
            Połączenia KivoTasks z zewnętrznymi narzędziami dla całej firmy.
          </p>
        </div>

        <Banner
          tone="warning"
          message="Nie masz uprawnień do zarządzania integracjami firmy. Wymagane jest uprawnienie zarządzania integracjami w zakresie całej firmy."
        />

        <div>
          <Button asChild variant="secondary">
            <Link href={APP_PATHS.myIssues}>Wróć do moich zadań</Link>
          </Button>
        </div>
      </div>
    );
  }

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget || disconnecting) return;
    const target = disconnectTarget;
    setDisconnecting(true);
    setActionError(null);
    try {
      await client.github.disconnect(target.id);
      setState((prev) =>
        prev?.integration
          ? {
              ...prev,
              integration: {
                ...prev.integration,
                installations: prev.integration.installations.filter((item) => item.id !== target.id),
              },
            }
          : prev,
      );
      setDisconnectTarget(null);
      toast({ title: `Odłączono ${target.accountLogin}`, tone: "neutral" });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się odłączyć instalacji GitHub.");
      setActionError(message);
      toast({ title: "Nie udało się odłączyć instalacji GitHub", description: message, tone: "danger" });
    } finally {
      setDisconnecting(false);
    }
  };

  const integration = state?.integration ?? null;
  const loading = state === null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Integracje</h1>
        <p className="text-sm text-text-secondary">Połączenia KivoTasks z zewnętrznymi narzędziami dla całej firmy.</p>
      </div>

      <Card surface="middle" className="p-6">
        <SettingSection title="GitHub" description={GITHUB_SECTION_DESCRIPTION}>
          {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

          {loading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie integracji z GitHubem">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : state.error || !integration ? (
            <Banner tone="danger" message={state.error ?? "Nie udało się pobrać ustawień integracji z GitHubem."} />
          ) : (
            <div className="flex flex-col gap-4">
              {!integration.configured ? (
                <Banner
                  tone="neutral"
                  message="Integracja z GitHubem nie jest jeszcze skonfigurowana na tym serwerze."
                />
              ) : null}

              {integration.installations.length === 0 ? (
                <EmptyState
                  icon={<GitPullRequest aria-hidden />}
                  title="Nie masz jeszcze połączonych organizacji GitHub."
                  description="Po połączeniu instalacji GitHuba jej repozytoria i pull requesty pojawią się tutaj."
                />
              ) : (
                <ul
                  aria-label="Połączone instalacje GitHub"
                  className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
                >
                  {integration.installations.map((installation) => (
                    <li
                      key={installation.id}
                      className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-row-hover"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-text-primary">{installation.accountLogin}</span>
                            <Badge tone="neutral">{GITHUB_ACCOUNT_TYPE_LABELS[installation.accountType]}</Badge>
                            {installation.suspendedAt ? <Badge tone="warning">Wstrzymane w GitHubie</Badge> : null}
                          </div>
                          <p className="text-xs text-text-tertiary">
                            Połączono{" "}
                            <time dateTime={installation.createdAt} className="tabular-nums">
                              {formatDateTime(installation.createdAt)}
                            </time>
                          </p>
                        </div>

                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          icon={<Unlink aria-hidden />}
                          disabled={disconnecting}
                          className="text-danger hover:text-danger"
                          onClick={() => setDisconnectTarget(installation)}
                        >
                          Odłącz
                        </Button>
                      </div>

                      {installation.repositorySelection === "ALL" ? (
                        <p className="text-xs text-text-secondary">Wszystkie repozytoria</p>
                      ) : installation.repositories.length === 0 ? (
                        <p className="text-xs text-text-tertiary">Brak wybranych repozytoriów.</p>
                      ) : (
                        <ul
                          aria-label={`Repozytoria dla ${installation.accountLogin}`}
                          className="flex flex-wrap gap-1.5"
                        >
                          {installation.repositories.map((repo) => (
                            <li
                              key={repo.id}
                              className="rounded-control border border-border-secondary bg-bg-tertiary/70 px-2 py-0.5 font-mono text-xs text-text-secondary"
                            >
                              {repo.fullName}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </SettingSection>
      </Card>

      <ConfirmDialog
        open={disconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !disconnecting) setDisconnectTarget(null);
        }}
        title={disconnectTarget ? `Odłączyć ${disconnectTarget.accountLogin}?` : "Odłączyć instalację GitHub?"}
        description="Odłączenie usuwa listę repozytoriów i pull requesty z tej instalacji. Historia zadań zostaje. Aplikację w GitHubie odinstalujesz w ustawieniach organizacji GitHub."
        confirmLabel="Odłącz"
        danger
        onConfirm={() => void handleConfirmDisconnect()}
      />
    </div>
  );
}
