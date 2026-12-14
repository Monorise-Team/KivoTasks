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
import { ExternalLink, GitPullRequest, Unlink } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { APP_PATHS, formatApiError } from "./app-views";
import { GITHUB_ACCOUNT_TYPE_LABELS, githubInstallationManageUrl, resolveGithubConnectReturnToast } from "./github-ui";
import { formatDateTime } from "./issue-ui";
import { useKivoTasks } from "./KivoTasksContext";

const GITHUB_SECTION_DESCRIPTION =
  "Pull requesty pojawiają się na kartach zadań, a powiązania zamykające przesuwają statusy według ustawień zespołu. KivoTasks odczytuje tylko metadane pull requestów i nigdy nie czyta kodu źródłowego.";

/**
 * Strona „Integracje” dla całej firmy (`/integrations`): łączenie z GitHubem, lista instalacji i odłączanie.
 * Dostępna wyłącznie przy uprawnieniu `kivotasks.integrations.manage`.
 */
export function IntegrationsView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { client, canManageIntegrations } = useKivoTasks();

  const [state, setState] = useState<{
    readonly integration: GithubIntegration | null;
    readonly error: string | null;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<GithubInstallation | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const handledReturnKeyRef = useRef<string | null>(null);

  const githubParam = searchParams.get("github");
  const reasonParam = searchParams.get("reason");

  useEffect(() => {
    if (!githubParam && !reasonParam) return;
    const returnKey = `${githubParam ?? ""}:${reasonParam ?? ""}`;
    if (handledReturnKeyRef.current === returnKey) return;
    handledReturnKeyRef.current = returnKey;

    const feedback = resolveGithubConnectReturnToast(githubParam, reasonParam);
    if (feedback) {
      toast({ title: feedback.title, tone: feedback.tone });
    }

    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("github");
    nextParams.delete("reason");
    const nextQuery = nextParams.toString();
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname);
  }, [githubParam, reasonParam, searchParams, pathname, router, toast]);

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

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    setActionError(null);
    try {
      const { url } = await client.github.connect();
      window.location.assign(url);
    } catch (error) {
      const message = formatApiError(error, "Nie udało się rozpocząć łączenia z GitHubem.");
      setActionError(message);
      toast({ title: "Nie udało się połączyć z GitHubem", description: message, tone: "danger" });
      setConnecting(false);
    }
  };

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
              {integration.configured ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<GitPullRequest aria-hidden />}
                    disabled={connecting}
                    aria-busy={connecting}
                    onClick={() => void handleConnect()}
                  >
                    {connecting ? "Przekierowywanie…" : "Połącz z GitHubem"}
                  </Button>
                </div>
              ) : (
                <Banner
                  tone="neutral"
                  message={
                    <>
                      Serwer nie ma jeszcze ustawień aplikacji GitHub. Lokalnie uruchom{" "}
                      <code className="rounded bg-bg-tertiary px-1 py-0.5 font-mono text-[0.85em]">
                        pnpm github:app
                      </code>
                      .
                    </>
                  }
                />
              )}

              {integration.installations.length === 0 ? (
                <EmptyState
                  icon={<GitPullRequest aria-hidden />}
                  title="Nie ma jeszcze połączonych organizacji GitHub."
                  description={
                    integration.configured
                      ? "Kliknij „Połącz z GitHubem” i wybierz repozytoria."
                      : "Po skonfigurowaniu aplikacji GitHub jej repozytoria i pull requesty pojawią się tutaj."
                  }
                />
              ) : (
                <div className="flex flex-col gap-2">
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
                              <span className="text-sm font-semibold text-text-primary">
                                {installation.accountLogin}
                              </span>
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

                          <div className="flex flex-wrap items-center gap-1">
                            <Button asChild variant="ghost" size="xs" icon={<ExternalLink aria-hidden />}>
                              <a
                                href={githubInstallationManageUrl(installation)}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Zarządzaj w GitHubie
                              </a>
                            </Button>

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
                  <p className="text-xs text-text-tertiary">Repozytoria zmienisz w GitHubie; zmiany trafią tu same.</p>
                </div>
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
        description="KivoTasks odinstaluje aplikację z tej organizacji GitHub oraz usunie jej repozytoria i pull requesty z zadań. Wpisy historii zadań zostają."
        confirmLabel="Odłącz"
        danger
        onConfirm={() => void handleConfirmDisconnect()}
      />
    </div>
  );
}
