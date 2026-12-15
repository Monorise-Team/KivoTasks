"use client";

import { MAX_PEOPLE_SEARCH_LIMIT } from "@kivotasks/client";
import type { GithubInstallation, GithubIntegration, SlackInstallation, SlackIntegration } from "@kivotasks/contracts";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  SettingSection,
  Skeleton,
  Switch,
  useToast,
} from "@monorise-team/ui";
import { ExternalLink, GitPullRequest, MessageSquare, Unlink } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { APP_PATHS, formatApiError } from "./app-views";
import { GITHUB_ACCOUNT_TYPE_LABELS, githubInstallationManageUrl, resolveGithubConnectReturnToast } from "./github-ui";
import { formatDateTime } from "./issue-ui";
import { useKivoTasks } from "./KivoTasksContext";
import { resolveSlackConnectReturnToast, stripSearchParams } from "./slack-ui";

const GITHUB_SECTION_DESCRIPTION =
  "Pull requesty pojawiają się na kartach zadań, a powiązania zamykające przesuwają statusy według ustawień zespołu. KivoTasks odczytuje tylko metadane pull requestów i nigdy nie czyta kodu źródłowego.";

const SLACK_SECTION_DESCRIPTION =
  "Powiadomienia o zadaniach na kanałach zespołów, tworzenie zadań z wiadomości Slacka oraz podgląd linków do zadań.";

/**
 * Strona „Integracje” dla całej firmy (`/integrations`): łączenie z GitHubem i Slackiem, lista połączeń i odłączanie.
 * Dostępna wyłącznie przy uprawnieniu `kivotasks.integrations.manage`.
 */
export function IntegrationsView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { client, me, canManageIntegrations } = useKivoTasks();

  const [githubState, setGithubState] = useState<{
    readonly integration: GithubIntegration | null;
    readonly error: string | null;
  } | null>(null);
  const [githubActionError, setGithubActionError] = useState<string | null>(null);
  const [githubConnecting, setGithubConnecting] = useState(false);
  const [githubDisconnectTarget, setGithubDisconnectTarget] = useState<GithubInstallation | null>(null);
  const [githubDisconnecting, setGithubDisconnecting] = useState(false);

  const [slackState, setSlackState] = useState<{
    readonly integration: SlackIntegration | null;
    readonly error: string | null;
  } | null>(null);
  const [slackActionError, setSlackActionError] = useState<string | null>(null);
  const [slackConnecting, setSlackConnecting] = useState(false);
  const [slackUpdatingId, setSlackUpdatingId] = useState<string | null>(null);
  const [slackDisconnectTarget, setSlackDisconnectTarget] = useState<SlackInstallation | null>(null);
  const [slackDisconnecting, setSlackDisconnecting] = useState(false);

  const [personNames, setPersonNames] = useState<ReadonlyMap<string, string>>(
    () => new Map([[me.account.id.toLowerCase(), me.employee.fullName]]),
  );

  const handledReturnKeyRef = useRef<string | null>(null);

  const githubParam = searchParams.get("github");
  const slackParam = searchParams.get("slack");
  const reasonParam = searchParams.get("reason");

  useEffect(() => {
    if (!githubParam && !slackParam && !reasonParam) return;
    const returnKey = `${githubParam ?? ""}:${slackParam ?? ""}:${reasonParam ?? ""}`;
    if (handledReturnKeyRef.current === returnKey) return;
    handledReturnKeyRef.current = returnKey;

    const githubFeedback = resolveGithubConnectReturnToast(githubParam, reasonParam);
    if (githubFeedback) {
      toast({ title: githubFeedback.title, tone: githubFeedback.tone });
    }

    const slackFeedback = resolveSlackConnectReturnToast(slackParam, reasonParam);
    if (slackFeedback) {
      toast({ title: slackFeedback.title, tone: slackFeedback.tone });
    }

    router.replace(stripSearchParams(pathname, searchParams, ["github", "slack", "reason"]));
  }, [githubParam, slackParam, reasonParam, searchParams, pathname, router, toast]);

  useEffect(() => {
    if (!canManageIntegrations) return;
    let cancelled = false;
    client.github
      .integration()
      .then((integration) => {
        if (cancelled) return;
        setGithubState({ integration, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setGithubState({
          integration: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień integracji z GitHubem."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, canManageIntegrations]);

  useEffect(() => {
    if (!canManageIntegrations) return;
    let cancelled = false;
    client.slack
      .integration()
      .then((integration) => {
        if (cancelled) return;
        setSlackState({ integration, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSlackState({
          integration: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień integracji ze Slackiem."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, canManageIntegrations]);

  useEffect(() => {
    if (!canManageIntegrations) return;
    let cancelled = false;
    client.people
      .search({ limit: MAX_PEOPLE_SEARCH_LIMIT })
      .then((result) => {
        if (cancelled) return;
        const map = new Map<string, string>([[me.account.id.toLowerCase(), me.employee.fullName]]);
        for (const person of result.people) {
          map.set(person.accountId.toLowerCase(), person.name);
        }
        setPersonNames(map);
      })
      .catch(() => {
        // Lista osób jest pomocnicza przy wyświetlaniu autora połączenia
      });
    return () => {
      cancelled = true;
    };
  }, [client, canManageIntegrations, me.account.id, me.employee.fullName]);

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

  const handleGithubConnect = async () => {
    if (githubConnecting) return;
    setGithubConnecting(true);
    setGithubActionError(null);
    try {
      const { url } = await client.github.connect();
      window.location.assign(url);
    } catch (error) {
      const message = formatApiError(error, "Nie udało się rozpocząć łączenia z GitHubem.");
      setGithubActionError(message);
      toast({ title: "Nie udało się połączyć z GitHubem", description: message, tone: "danger" });
      setGithubConnecting(false);
    }
  };

  const handleConfirmGithubDisconnect = async () => {
    if (!githubDisconnectTarget || githubDisconnecting) return;
    const target = githubDisconnectTarget;
    setGithubDisconnecting(true);
    setGithubActionError(null);
    try {
      await client.github.disconnect(target.id);
      setGithubState((prev) =>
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
      setGithubDisconnectTarget(null);
      toast({ title: `Odłączono ${target.accountLogin}`, tone: "neutral" });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się odłączyć instalacji GitHub.");
      setGithubActionError(message);
      toast({ title: "Nie udało się odłączyć instalacji GitHub", description: message, tone: "danger" });
    } finally {
      setGithubDisconnecting(false);
    }
  };

  const handleSlackConnect = async () => {
    if (slackConnecting) return;
    setSlackConnecting(true);
    setSlackActionError(null);
    try {
      const { url } = await client.slack.connect();
      window.location.assign(url);
    } catch (error) {
      const message = formatApiError(error, "Nie udało się rozpocząć łączenia ze Slackiem.");
      setSlackActionError(message);
      toast({ title: "Nie udało się połączyć ze Slackiem", description: message, tone: "danger" });
      setSlackConnecting(false);
    }
  };

  const handleToggleSlackLinkPreviews = async (installation: SlackInstallation, linkPreviewsEnabled: boolean) => {
    if (slackUpdatingId === installation.id || slackDisconnecting) return;
    setSlackUpdatingId(installation.id);
    setSlackActionError(null);
    try {
      const updated = await client.slack.updateInstallation(installation.id, { linkPreviewsEnabled });
      setSlackState((prev) =>
        prev?.integration
          ? {
              ...prev,
              integration: {
                ...prev.integration,
                installations: prev.integration.installations.map((item) =>
                  item.id === installation.id ? updated : item,
                ),
              },
            }
          : prev,
      );
      toast({
        title: linkPreviewsEnabled
          ? `Włączono podgląd linków dla ${installation.teamName}`
          : `Wyłączono podgląd linków dla ${installation.teamName}`,
        tone: "success",
      });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się zapisać ustawień przestrzeni Slack.");
      setSlackActionError(message);
      toast({ title: "Nie udało się zapisać ustawień Slacka", description: message, tone: "danger" });
    } finally {
      setSlackUpdatingId(null);
    }
  };

  const handleConfirmSlackDisconnect = async () => {
    if (!slackDisconnectTarget || slackDisconnecting) return;
    const target = slackDisconnectTarget;
    setSlackDisconnecting(true);
    setSlackActionError(null);
    try {
      await client.slack.disconnect(target.id);
      setSlackState((prev) =>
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
      setSlackDisconnectTarget(null);
      toast({ title: `Odłączono przestrzeń ${target.teamName}`, tone: "neutral" });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się odłączyć przestrzeni Slack.");
      setSlackActionError(message);
      toast({ title: "Nie udało się odłączyć przestrzeni Slack", description: message, tone: "danger" });
    } finally {
      setSlackDisconnecting(false);
    }
  };

  const githubIntegration = githubState?.integration ?? null;
  const githubLoading = githubState === null;
  const slackIntegration = slackState?.integration ?? null;
  const slackLoading = slackState === null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Integracje</h1>
        <p className="text-sm text-text-secondary">Połączenia KivoTasks z zewnętrznymi narzędziami dla całej firmy.</p>
      </div>

      <Card surface="middle" className="p-6">
        <SettingSection title="GitHub" description={GITHUB_SECTION_DESCRIPTION}>
          {githubActionError ? (
            <Banner tone="danger" message={githubActionError} onDismiss={() => setGithubActionError(null)} />
          ) : null}

          {githubLoading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie integracji z GitHubem">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : githubState.error || !githubIntegration ? (
            <Banner
              tone="danger"
              message={githubState.error ?? "Nie udało się pobrać ustawień integracji z GitHubem."}
            />
          ) : (
            <div className="flex flex-col gap-4">
              {githubIntegration.configured ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<GitPullRequest aria-hidden />}
                    disabled={githubConnecting}
                    aria-busy={githubConnecting}
                    onClick={() => void handleGithubConnect()}
                  >
                    {githubConnecting ? "Przekierowywanie…" : "Połącz z GitHubem"}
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

              {githubIntegration.installations.length === 0 ? (
                <EmptyState
                  icon={<GitPullRequest aria-hidden />}
                  title="Nie ma jeszcze połączonych organizacji GitHub."
                  description={
                    githubIntegration.configured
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
                    {githubIntegration.installations.map((installation) => (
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
                              disabled={githubDisconnecting}
                              className="text-danger hover:text-danger"
                              onClick={() => setGithubDisconnectTarget(installation)}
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

      <Card surface="middle" className="p-6">
        <SettingSection title="Slack" description={SLACK_SECTION_DESCRIPTION}>
          {slackActionError ? (
            <Banner tone="danger" message={slackActionError} onDismiss={() => setSlackActionError(null)} />
          ) : null}

          {slackLoading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie integracji ze Slackiem">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : slackState.error || !slackIntegration ? (
            <Banner
              tone="danger"
              message={slackState.error ?? "Nie udało się pobrać ustawień integracji ze Slackiem."}
            />
          ) : (
            <div className="flex flex-col gap-4">
              {!slackIntegration.configured ? (
                <Banner tone="neutral" message="Integracja ze Slackiem nie jest skonfigurowana na tym serwerze." />
              ) : null}

              {slackIntegration.connectAvailable ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<MessageSquare aria-hidden />}
                    disabled={slackConnecting}
                    aria-busy={slackConnecting}
                    onClick={() => void handleSlackConnect()}
                  >
                    {slackConnecting ? "Przekierowywanie…" : "Połącz ze Slackiem"}
                  </Button>
                </div>
              ) : null}

              {slackIntegration.installations.length === 0 ? (
                <EmptyState
                  icon={<MessageSquare aria-hidden />}
                  title="Nie ma jeszcze połączonych przestrzeni Slack."
                  description={
                    slackIntegration.connectAvailable
                      ? "Kliknij „Połącz ze Slackiem”, aby połączyć przestrzeń firmy."
                      : "Po skonfigurowaniu aplikacji Slack połączone przestrzenie firmy pojawią się tutaj."
                  }
                />
              ) : (
                <ul
                  aria-label="Połączone przestrzenie Slack"
                  className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
                >
                  {slackIntegration.installations.map((installation) => {
                    const connectedByName = personNames.get(installation.connectedByAccountId.toLowerCase());
                    const updating = slackUpdatingId === installation.id;

                    return (
                      <li
                        key={installation.id}
                        className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-row-hover"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="text-sm font-semibold text-text-primary">{installation.teamName}</span>
                            <p className="text-xs text-text-tertiary">
                              {connectedByName ? `Połączono przez ${connectedByName}, ` : "Połączono "}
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
                            disabled={slackDisconnecting}
                            className="text-danger hover:text-danger"
                            onClick={() => setSlackDisconnectTarget(installation)}
                          >
                            Odłącz
                          </Button>
                        </div>

                        <Switch
                          label="Podgląd linków do zadań"
                          description="Pokazuje kartę zadania po wklejeniu linku z KivoTasks na kanale w Slacku."
                          checked={installation.linkPreviewsEnabled}
                          disabled={updating || slackDisconnecting}
                          onCheckedChange={(checked) => void handleToggleSlackLinkPreviews(installation, checked)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </SettingSection>
      </Card>

      <ConfirmDialog
        open={githubDisconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !githubDisconnecting) setGithubDisconnectTarget(null);
        }}
        title={
          githubDisconnectTarget ? `Odłączyć ${githubDisconnectTarget.accountLogin}?` : "Odłączyć instalację GitHub?"
        }
        description="KivoTasks odinstaluje aplikację z tej organizacji GitHub oraz usunie jej repozytoria i pull requesty z zadań. Wpisy historii zadań zostają."
        confirmLabel="Odłącz"
        danger
        onConfirm={() => void handleConfirmGithubDisconnect()}
      />

      <ConfirmDialog
        open={slackDisconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !slackDisconnecting) setSlackDisconnectTarget(null);
        }}
        title={
          slackDisconnectTarget
            ? `Odłączyć przestrzeń ${slackDisconnectTarget.teamName}?`
            : "Odłączyć przestrzeń Slack?"
        }
        description="Odłączenie usunie powiązania kont osób, konfigurację kanałów zespołów i niewysłane wiadomości w kolejce. Zadania utworzone wcześniej ze Slacka zostaną w KivoTasks."
        confirmLabel="Odłącz"
        danger
        onConfirm={() => void handleConfirmSlackDisconnect()}
      />
    </div>
  );
}
