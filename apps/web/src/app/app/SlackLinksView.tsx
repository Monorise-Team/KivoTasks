"use client";

import type { SlackAccountLink, SlackLinkPreview } from "@kivotasks/contracts";
import { Banner, Button, Card, EmptyState, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import { MessageSquare, Unlink } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatApiError } from "./app-views";
import { formatDateTime } from "./issue-ui";
import { useKivoTasks } from "./KivoTasksContext";
import { formatSlackLinkError, stripSearchParams } from "./slack-ui";

/**
 * Osobista strona połączeń ze Slackiem (`/slack`): potwierdzenie linku z `?link=<token>` oraz lista własnych połączeń.
 */
export function SlackLinksView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { client } = useKivoTasks();

  const linkToken = searchParams.get("link")?.trim() ?? "";

  const [previewState, setPreviewState] = useState<{
    readonly token: string;
    readonly preview: SlackLinkPreview | null;
    readonly error: string | null;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [linksState, setLinksState] = useState<{
    readonly links: readonly SlackAccountLink[] | null;
    readonly error: string | null;
  } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.slack
      .accountLinks()
      .then((result) => {
        if (cancelled) return;
        setLinksState({ links: result.links, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLinksState({
          links: null,
          error: formatApiError(error, "Nie udało się pobrać listy połączeń ze Slackiem."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    if (!linkToken) return;
    let cancelled = false;
    client.slack
      .previewAccountLink({ token: linkToken })
      .then((preview) => {
        if (cancelled) return;
        setPreviewState({ token: linkToken, preview, error: null });
        setConfirmError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPreviewState({
          token: linkToken,
          preview: null,
          error: formatSlackLinkError(error, "Nie udało się odczytać linku połączenia ze Slackiem."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, linkToken]);

  const clearLinkTokenFromUrl = () => {
    router.replace(stripSearchParams(pathname, searchParams, ["link"]));
  };

  const handleConfirmLink = async () => {
    if (!linkToken || confirming) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      const created = await client.slack.confirmAccountLink({ token: linkToken });
      setLinksState((prev) => {
        const existing = prev?.links ?? [];
        const withoutSame = existing.filter((item) => item.installationId !== created.installationId);
        return { links: [created, ...withoutSame], error: null };
      });
      toast({
        title: `Połączono konto Slack ${created.slackUserName} w przestrzeni ${created.slackTeamName}`,
        tone: "success",
      });
      clearLinkTokenFromUrl();
    } catch (error) {
      const message = formatSlackLinkError(error, "Nie udało się połączyć konta Slack.");
      setConfirmError(message);
      toast({ title: "Nie udało się połączyć konta Slack", description: message, tone: "danger" });
    } finally {
      setConfirming(false);
    }
  };

  const handleRemoveLink = async (link: SlackAccountLink) => {
    if (removingId) return;
    setRemovingId(link.installationId);
    setRemoveError(null);
    try {
      await client.slack.removeAccountLink(link.installationId);
      setLinksState((prev) =>
        prev?.links
          ? { ...prev, links: prev.links.filter((item) => item.installationId !== link.installationId) }
          : prev,
      );
      toast({ title: `Odłączono przestrzeń ${link.slackTeamName}`, tone: "neutral" });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się odłączyć konta Slack.");
      setRemoveError(message);
      toast({ title: "Nie udało się odłączyć konta Slack", description: message, tone: "danger" });
    } finally {
      setRemovingId(null);
    }
  };

  const currentPreview = linkToken && previewState?.token === linkToken ? previewState : null;
  const linksLoading = linksState === null;
  const links = linksState?.links ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Połączenia ze Slackiem</h1>
        <p className="text-sm text-text-secondary">
          Powiązanie Twojego konta KivoTasks z kontami w przestrzeniach Slack firmy.
        </p>
      </div>

      {linkToken ? (
        <Card surface="middle" className="p-6">
          {!currentPreview ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Sprawdzanie linku połączenia ze Slackiem">
              <Skeleton className="h-6 w-80" />
              <Skeleton className="h-10 w-48" />
            </div>
          ) : currentPreview.error || !currentPreview.preview ? (
            <div className="flex flex-col gap-4">
              <Banner
                tone="danger"
                message={currentPreview.error ?? "Nie udało się odczytać linku połączenia ze Slackiem."}
              />
              <div>
                <Button type="button" variant="secondary" size="sm" onClick={clearLinkTokenFromUrl}>
                  Zamknij
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-base font-semibold text-text-primary">
                  Połącz konto Slack {currentPreview.preview.slackUserName} w przestrzeni{" "}
                  {currentPreview.preview.slackTeamName} ze swoim kontem KivoTasks?
                </h2>
                <p className="text-xs text-text-tertiary">
                  Link wygasa{" "}
                  <time dateTime={currentPreview.preview.expiresAt} className="tabular-nums">
                    {formatDateTime(currentPreview.preview.expiresAt)}
                  </time>
                  .
                </p>
              </div>

              {confirmError ? (
                <Banner tone="danger" message={confirmError} onDismiss={() => setConfirmError(null)} />
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={confirming}
                  aria-busy={confirming}
                  onClick={() => void handleConfirmLink()}
                >
                  {confirming ? "Łączenie…" : "Połącz"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={confirming}
                  onClick={clearLinkTokenFromUrl}
                >
                  Anuluj
                </Button>
              </div>
            </div>
          )}
        </Card>
      ) : null}

      <Card surface="middle" className="p-6">
        <SettingSection
          title="Twoje połączenia ze Slackiem"
          description="Zadania utworzone przez Ciebie ze Slacka będą przypisane do Twojego konta KivoTasks jako autor."
        >
          {removeError ? <Banner tone="danger" message={removeError} onDismiss={() => setRemoveError(null)} /> : null}

          {linksLoading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie połączeń ze Slackiem">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : linksState.error ? (
            <Banner tone="danger" message={linksState.error} />
          ) : links.length === 0 ? (
            <EmptyState
              icon={<MessageSquare aria-hidden />}
              title="Nie masz jeszcze połączonych kont Slack."
              description="Aby połączyć konto, użyj w Slacku skrótu „Utwórz zadanie w KivoTasks” na dowolnej wiadomości albo wpisz /kivotasks i wybierz przycisk połączenia konta."
            />
          ) : (
            <ul
              aria-label="Twoje połączenia ze Slackiem"
              className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
            >
              {links.map((link) => {
                const busy = removingId === link.installationId;
                return (
                  <li
                    key={link.installationId}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-row-hover"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-text-primary">{link.slackTeamName}</span>
                        <span className="text-xs text-text-secondary">@{link.slackUserName}</span>
                      </div>
                      <p className="text-xs text-text-tertiary">
                        Połączono{" "}
                        <time dateTime={link.createdAt} className="tabular-nums">
                          {formatDateTime(link.createdAt)}
                        </time>
                      </p>
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      icon={<Unlink aria-hidden />}
                      disabled={removingId !== null}
                      className="text-danger hover:text-danger"
                      onClick={() => void handleRemoveLink(link)}
                    >
                      {busy ? "Odłączanie…" : "Odłącz"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </SettingSection>
      </Card>
    </div>
  );
}
