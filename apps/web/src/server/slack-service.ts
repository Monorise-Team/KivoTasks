import "server-only";
import {
  SlackLinkTokenInput,
  UpdateSlackInstallationInput,
  UpdateTeamSlackChannelInput,
  type SlackAccountLink,
  type SlackAccountLinkList,
  type SlackChannelOptionList,
  type SlackInstallation,
  type SlackIntegration,
  type SlackLinkPreview,
  type TeamSlackSettings,
} from "@kivotasks/contracts";
import { ApiFailure, parseUuidParam } from "./api";
import type { Caller } from "./auth";
import { config } from "./config";
import { assertIntegrationsManagePermission, requireProductAccess } from "./permissions";
import {
  extractSlackErrorCode,
  fetchSlackChannelInfo,
  getSlackWebClientForInstallation,
  listSlackSelectableChannels,
  revokeSlackTokenBestEffort,
} from "./slack-api";
import { verifySlackLinkToken } from "./slack-link-token";
import {
  deleteAccountSlackLink,
  deleteSlackInstallationForActor,
  deleteTeamSlackChannel,
  findInstallationNameForSlackTeam,
  findSlackInstallationForActor,
  getTeamSlackSettings,
  listAccountSlackLinks,
  listSlackInstallations,
  updateSlackInstallationSettings,
  upsertAccountSlackLink,
  upsertTeamSlackChannel,
} from "./slack-store-prisma";
import { decryptSlackToken } from "./slack-tokens";
import { requireTeamAccess } from "./teams-service";

const INVALID_LINK_TOKEN_MESSAGE = "Link wygasł albo jest nieprawidłowy. Użyj skrótu w Slacku jeszcze raz.";
const SLACK_UNAVAILABLE_MESSAGE = "Slack jest chwilowo niedostępny";

// ── Instalacje przestrzeni firmy (`/api/v1/integrations/slack*`) ──────────────

export async function getSlackIntegration(caller: Caller): Promise<SlackIntegration> {
  await assertIntegrationsManagePermission(caller);
  const installations = await listSlackInstallations(caller);
  return {
    configured: config.slackConfigured,
    connectAvailable: config.slackConnectAvailable,
    installations,
  };
}

export async function updateSlackInstallation(
  caller: Caller,
  installationId: string,
  rawInput: unknown,
): Promise<SlackInstallation> {
  await assertIntegrationsManagePermission(caller);
  const input = UpdateSlackInstallationInput.parse(rawInput);
  const updated = await updateSlackInstallationSettings(caller, installationId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }
  return updated;
}

export async function disconnectSlackInstallation(caller: Caller, installationId: string): Promise<void> {
  await assertIntegrationsManagePermission(caller);
  const removed = await deleteSlackInstallationForActor(caller, installationId);
  if (!removed) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }
  try {
    const token = decryptSlackToken(removed.botTokenEncrypted, {
      organizationId: caller.organizationId,
      installationId: removed.id,
      field: "bot_token",
    });
    await revokeSlackTokenBestEffort(token);
  } catch (error) {
    console.warn(
      `[kivotasks.slack] Nie udało się odczytać tokenu do odwołania (${error instanceof Error ? error.name : "UnknownError"})`,
    );
  }
}

// ── Ustawienia kanału zespołu (`/api/v1/teams/{teamId}/slack*`) ───────────────

export async function getTeamSlack(caller: Caller, teamId: string): Promise<TeamSlackSettings> {
  await requireTeamAccess(caller, teamId, "read");
  const settings = await getTeamSlackSettings(caller, teamId);
  if (!settings) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return settings;
}

export async function listTeamSlackChannels(
  caller: Caller,
  teamId: string,
  rawInstallationId: string,
): Promise<SlackChannelOptionList> {
  await requireTeamAccess(caller, teamId, "manage");
  const installationId = parseUuidParam(rawInstallationId, "installationId", "Wybierz przestrzeń Slack");
  const installation = await findSlackInstallationForActor(caller, installationId);
  if (!installation) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }

  let clientInfo: Awaited<ReturnType<typeof getSlackWebClientForInstallation>>;
  try {
    clientInfo = await getSlackWebClientForInstallation(caller.organizationId, installation.id);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    console.warn(`[kivotasks.slack] Błąd klienta Slack dla listy kanałów (${extractSlackErrorCode(error)})`);
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_UNAVAILABLE_MESSAGE);
  }
  if (!clientInfo) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }

  try {
    const channels = await listSlackSelectableChannels(clientInfo.client);
    return { channels };
  } catch (error) {
    console.warn(`[kivotasks.slack] Błąd pobierania listy kanałów (${extractSlackErrorCode(error)})`);
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_UNAVAILABLE_MESSAGE);
  }
}

export async function updateTeamSlackChannel(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
): Promise<TeamSlackSettings> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamSlackChannelInput.parse(rawInput);

  const installation = await findSlackInstallationForActor(caller, input.installationId);
  if (!installation) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }

  let clientInfo: Awaited<ReturnType<typeof getSlackWebClientForInstallation>>;
  try {
    clientInfo = await getSlackWebClientForInstallation(caller.organizationId, installation.id);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    console.warn(`[kivotasks.slack] Błąd klienta Slack przy sprawdzaniu kanału (${extractSlackErrorCode(error)})`);
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_UNAVAILABLE_MESSAGE);
  }
  if (!clientInfo) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }

  let channelInfo: Awaited<ReturnType<typeof fetchSlackChannelInfo>>;
  try {
    channelInfo = await fetchSlackChannelInfo(clientInfo.client, input.channelId);
  } catch (error) {
    const code = extractSlackErrorCode(error);
    if (code === "channel_not_found" || code === "not_in_channel") {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "channelId", message: "Nie znaleziono tego kanału w Slacku albo bot nie ma do niego dostępu" },
      ]);
    }
    console.warn(`[kivotasks.slack] Błąd sprawdzania kanału w Slacku (${code})`);
    throw new ApiFailure(503, "INTERNAL_ERROR", SLACK_UNAVAILABLE_MESSAGE);
  }

  if (!channelInfo) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "channelId", message: "Nie znaleziono tego kanału w Slacku" },
    ]);
  }
  if (channelInfo.isArchived) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "channelId", message: "Wybrany kanał jest zarchiwizowany w Slacku" },
    ]);
  }
  if (channelInfo.isExtShared) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "channelId", message: "Nie można wysyłać powiadomień na kanał współdzielony z inną firmą" },
    ]);
  }

  const saved = await upsertTeamSlackChannel(caller, teamId, {
    installationId: installation.id,
    channelId: channelInfo.id,
    channelName: channelInfo.name,
    isPrivate: channelInfo.isPrivate,
    events: input.events,
  });
  if (saved.status === "TEAM_NOT_FOUND") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  if (saved.status === "INSTALLATION_NOT_FOUND") {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przestrzeni Slack");
  }
  return saved.settings;
}

export async function removeTeamSlackChannel(caller: Caller, teamId: string): Promise<void> {
  await requireTeamAccess(caller, teamId, "manage");
  const removed = await deleteTeamSlackChannel(caller, teamId);
  if (!removed) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
}

// ── Własne połączenia kont Slack (`/api/v1/me/slack-links*`) ──────────────────

export async function listMySlackLinks(caller: Caller): Promise<SlackAccountLinkList> {
  await requireProductAccess(caller);
  const links = await listAccountSlackLinks(caller);
  return { links };
}

export async function previewMySlackLink(caller: Caller, rawInput: unknown): Promise<SlackLinkPreview> {
  await requireProductAccess(caller);
  const input = SlackLinkTokenInput.parse(rawInput);
  const verified = verifySlackLinkToken(input.token);
  if (!verified) {
    throw new ApiFailure(400, "VALIDATION_FAILED", INVALID_LINK_TOKEN_MESSAGE, [
      { field: "token", message: INVALID_LINK_TOKEN_MESSAGE },
    ]);
  }

  const installation = await findInstallationNameForSlackTeam(caller, verified.slackTeamId);
  if (!installation) {
    throw new ApiFailure(404, "NOT_FOUND", "Ta przestrzeń Slack nie jest połączona z Twoją firmą");
  }

  return {
    slackTeamName: installation.teamName,
    slackUserName: verified.slackUserName,
    expiresAt: verified.expiresAt.toISOString(),
  };
}

export async function confirmMySlackLink(caller: Caller, rawInput: unknown): Promise<SlackAccountLink> {
  await requireProductAccess(caller);
  const input = SlackLinkTokenInput.parse(rawInput);
  const verified = verifySlackLinkToken(input.token);
  if (!verified) {
    throw new ApiFailure(400, "VALIDATION_FAILED", INVALID_LINK_TOKEN_MESSAGE, [
      { field: "token", message: INVALID_LINK_TOKEN_MESSAGE },
    ]);
  }

  const link = await upsertAccountSlackLink(caller, {
    slackTeamId: verified.slackTeamId,
    slackUserId: verified.slackUserId,
    slackUserName: verified.slackUserName,
  });
  if (!link) {
    throw new ApiFailure(404, "NOT_FOUND", "Ta przestrzeń Slack nie jest połączona z Twoją firmą");
  }
  return link;
}

export async function removeMySlackLink(caller: Caller, installationId: string): Promise<void> {
  await requireProductAccess(caller);
  const deleted = await deleteAccountSlackLink(caller, installationId);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono połączenia z tą przestrzenią Slack");
  }
}
