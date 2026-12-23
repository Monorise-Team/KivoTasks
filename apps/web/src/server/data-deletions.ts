import "server-only";
import { createDataDeletions, type DataDeletionJob, type DataDeletions } from "@monorise-team/sdk";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { isCompanyRemoved, markCompanyRemoved, withCompanyRemoval, type PrismaClient, type Tx } from "@kivotasks/db";
import { buildOrganizationStoragePrefix } from "./attachment-helpers";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { getDb } from "./db";
import { deleteObjectsByPrefix } from "./file-storage";
import { deleteAppInstallation } from "./github-app";
import { revokeSlackTokenBestEffort } from "./slack-api";
import { decryptSlackToken } from "./slack-tokens";

/**
 * Usunięcie danych firmy po końcu umowy (K-26, ADR-0120). Core zleca je 30 dni po zakończeniu umowy, a bez
 * potwierdzenia KivoTasks nie usunie firmy u siebie. Nową tabelę dopisz tutaj albo do `KEPT_MODELS`; pilnuje tego test.
 */

const MAX_DELETE_PASSES = 5;

type ModelDeleter = (tx: Tx, where: { organizationId: string }) => Promise<{ count: number }>;

/**
 * Tabele z danymi firmy w kolejności usuwania (najpierw wiersze zależne, bez polegania na kaskadach).
 * `team_organizations` i `cycle_organizations` idą pierwsze, bo zadania w tle znajdują przez nie firmy.
 */
const DELETE_BY_MODEL = {
  TeamOrganization: (tx, where) => tx.teamOrganization.deleteMany({ where }),
  CycleOrganization: (tx, where) => tx.cycleOrganization.deleteMany({ where }),
  Session: (tx, where) => tx.session.deleteMany({ where }),
  OutboxEvent: (tx, where) => tx.outboxEvent.deleteMany({ where }),
  EmployeeAbsence: (tx, where) => tx.employeeAbsence.deleteMany({ where }),
  PersonEmployment: (tx, where) => tx.personEmployment.deleteMany({ where }),
  GithubWebhookDelivery: (tx, where) => tx.githubWebhookDelivery.deleteMany({ where }),
  SlackEventDelivery: (tx, where) => tx.slackEventDelivery.deleteMany({ where }),
  SlackOutboxMessage: (tx, where) => tx.slackOutboxMessage.deleteMany({ where }),
  TeamSlackChannel: (tx, where) => tx.teamSlackChannel.deleteMany({ where }),
  SlackUserLink: (tx, where) => tx.slackUserLink.deleteMany({ where }),
  SlackInstallationRoute: (tx, where) => tx.slackInstallationRoute.deleteMany({ where }),
  SlackInstallation: (tx, where) => tx.slackInstallation.deleteMany({ where }),
  IssuePullRequest: (tx, where) => tx.issuePullRequest.deleteMany({ where }),
  GithubPullRequest: (tx, where) => tx.githubPullRequest.deleteMany({ where }),
  GithubRepository: (tx, where) => tx.githubRepository.deleteMany({ where }),
  GithubInstallationRoute: (tx, where) => tx.githubInstallationRoute.deleteMany({ where }),
  GithubInstallation: (tx, where) => tx.githubInstallation.deleteMany({ where }),
  TeamGithubAutomation: (tx, where) => tx.teamGithubAutomation.deleteMany({ where }),
  InboxEmailOutbox: (tx, where) => tx.inboxEmailOutbox.deleteMany({ where }),
  InboxItem: (tx, where) => tx.inboxItem.deleteMany({ where }),
  CommentMention: (tx, where) => tx.commentMention.deleteMany({ where }),
  CommentReaction: (tx, where) => tx.commentReaction.deleteMany({ where }),
  IssueComment: (tx, where) => tx.issueComment.deleteMany({ where }),
  IssueAttachment: (tx, where) => tx.issueAttachment.deleteMany({ where }),
  IssueEvent: (tx, where) => tx.issueEvent.deleteMany({ where }),
  IssueSubscriber: (tx, where) => tx.issueSubscriber.deleteMany({ where }),
  IssueLabel: (tx, where) => tx.issueLabel.deleteMany({ where }),
  IssueRelation: (tx, where) => tx.issueRelation.deleteMany({ where }),
  IssueTimeEntry: (tx, where) => tx.issueTimeEntry.deleteMany({ where }),
  IssueTimer: (tx, where) => tx.issueTimer.deleteMany({ where }),
  PersonListItem: (tx, where) => tx.personListItem.deleteMany({ where }),
  PersonList: (tx, where) => tx.personList.deleteMany({ where }),
  Issue: async (tx, { organizationId }) => {
    // Klucz obcy parent_id ma ON DELETE RESTRICT, a tryb usuwania zabrania UPDATE, więc usuwamy od liści w górę.
    let count = 0;
    while (true) {
      const deleted = await tx.$executeRaw`
        DELETE FROM "public"."issues" i
        WHERE i."organization_id" = ${organizationId}::uuid
          AND NOT EXISTS (
            SELECT 1 FROM "public"."issues" child
            WHERE child."organization_id" = i."organization_id"
              AND child."team_id" = i."team_id"
              AND child."parent_id" = i."id"
          )`;
      count += deleted;
      if (deleted === 0) break;
    }
    const remaining = await tx.issue.count({ where: { organizationId } });
    if (remaining > 0) {
      throw new Error("Nie udało się usunąć zadań z cyklicznym powiązaniem nadrzędnym");
    }
    return { count };
  },
  PersonListRule: (tx, where) => tx.personListRule.deleteMany({ where }),
  IssueTemplateSubtask: (tx, where) => tx.issueTemplateSubtask.deleteMany({ where }),
  IssueTemplateLabel: (tx, where) => tx.issueTemplateLabel.deleteMany({ where }),
  IssueTemplate: (tx, where) => tx.issueTemplate.deleteMany({ where }),
  InitiativeProject: (tx, where) => tx.initiativeProject.deleteMany({ where }),
  Initiative: (tx, where) => tx.initiative.deleteMany({ where }),
  ProjectUpdate: (tx, where) => tx.projectUpdate.deleteMany({ where }),
  ProjectMilestone: (tx, where) => tx.projectMilestone.deleteMany({ where }),
  ProjectMember: (tx, where) => tx.projectMember.deleteMany({ where }),
  ProjectTeam: (tx, where) => tx.projectTeam.deleteMany({ where }),
  Project: (tx, where) => tx.project.deleteMany({ where }),
  Cycle: (tx, where) => tx.cycle.deleteMany({ where }),
  SavedView: (tx, where) => tx.savedView.deleteMany({ where }),
  TeamSlaRule: (tx, where) => tx.teamSlaRule.deleteMany({ where }),
  ImportBatch: (tx, where) => tx.importBatch.deleteMany({ where }),
  Label: (tx, where) => tx.label.deleteMany({ where }),
  WorkflowState: (tx, where) => tx.workflowState.deleteMany({ where }),
  Team: (tx, where) => tx.team.deleteMany({ where }),
  PersonRemoval: (tx, where) => tx.personRemoval.deleteMany({ where }),
} satisfies Record<string, ModelDeleter>;

export const DELETED_MODELS = Object.keys(DELETE_BY_MODEL);

/** Tabele, które zostają, z powodem. */
export const KEPT_MODELS: Readonly<Record<string, string>> = {
  CompanyRemoval: "znacznik usuniętej firmy, który zatrzymuje spóźnione zdarzenia",
  EventFeedCursor: "miejsce w kanale zdarzeń wspólne dla wszystkich firm",
  ProcessedEvent: "losowe identyfikatory zdarzeń bez firmy i osoby",
};

/** Best-effort odłącza integracje Slack i GitHub, zanim znikną wiersze z tokenami i instalacjami. */
async function disconnectIntegrationsBestEffort(
  db: PrismaClient,
  organizationId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<void> {
  const { slackInstallations, githubInstallations } = await withCompanyRemoval(db, organizationId, async (tx) => {
    const slack = await tx.slackInstallation.findMany({
      where: { organizationId },
      select: { id: true, botTokenEncrypted: true },
    });
    const github = await tx.githubInstallation.findMany({
      where: { organizationId },
      select: { githubInstallationId: true },
    });
    return { slackInstallations: slack, githubInstallations: github };
  });

  for (const installation of slackInstallations) {
    signal?.throwIfAborted();
    try {
      const token = decryptSlackToken(installation.botTokenEncrypted, {
        organizationId,
        installationId: installation.id,
        field: "bot_token",
      });
      await revokeSlackTokenBestEffort(token);
    } catch (error) {
      console.warn(
        `[kivotasks.data-deletions] Zlecenie ${requestId}: nie udało się odłączyć Slacka (${error instanceof Error ? error.name : "UnknownError"})`,
      );
    }
  }

  if (!config.githubAppConfigured || githubInstallations.length === 0) return;

  for (const installation of githubInstallations) {
    signal?.throwIfAborted();
    try {
      const sharedRoute = await db.githubInstallationRoute.findFirst({
        where: {
          githubInstallationId: installation.githubInstallationId,
          organizationId: { not: organizationId },
        },
        select: { githubInstallationId: true },
      });
      if (sharedRoute) continue;
      await deleteAppInstallation(installation.githubInstallationId);
    } catch (error) {
      console.warn(
        `[kivotasks.data-deletions] Zlecenie ${requestId}: nie udało się odłączyć GitHuba (${error instanceof Error ? error.name : "UnknownError"})`,
      );
    }
  }
}

/**
 * Usuwa wszystkie dane jednej firmy: najpierw znacznik, potem pliki i odłączenie integracji, na końcu wiersze
 * (każda tabela ma osobną transakcję, więc przerwana próba niczego nie cofa, a następna usuwa resztę).
 * Przebiegi powtarzamy, aż cały przebieg nie usunie żadnego wiersza. Brak danych to sukces.
 */
export async function deleteCompanyData(
  db: PrismaClient,
  { organizationId, requestId }: Pick<DataDeletionJob, "organizationId" | "requestId">,
  signal?: AbortSignal,
): Promise<void> {
  // Od tej chwili odbiorca zdarzeń nic już nie zapisze dla tej firmy
  await markCompanyRemoved(db, { organizationId, requestId });
  signal?.throwIfAborted();
  await deleteObjectsByPrefix(buildOrganizationStoragePrefix(organizationId), signal);
  signal?.throwIfAborted();
  await disconnectIntegrationsBestEffort(db, organizationId, requestId, signal);

  for (let pass = 1; pass <= MAX_DELETE_PASSES; pass += 1) {
    let deletedInPass = 0;
    for (const deleteRows of Object.values(DELETE_BY_MODEL)) {
      signal?.throwIfAborted();
      const { count } = await withCompanyRemoval(db, organizationId, (tx) => deleteRows(tx, { organizationId }));
      deletedInPass += count;
    }
    if (deletedInPass === 0) return;
  }

  throw new Error("Nie udało się dokończyć usuwania wierszy firmy w dozwolonej liczbie przebiegów");
}

/**
 * Pomija zdarzenia firm, których dane usunięto. Blokada w `isCompanyRemoved` sprawia, że zdarzenie zapisuje się
 * w całości przed usunięciem albo wcale.
 */
export async function shouldSkipCompany(
  tx: { readonly $executeRaw?: Tx["$executeRaw"] | undefined; readonly $queryRaw?: Tx["$queryRaw"] | undefined },
  organizationId: string | null,
): Promise<boolean> {
  if (organizationId === null || !tx.$executeRaw || !tx.$queryRaw) return false; // bez firmy albo atrapa bazy w testach
  return isCompanyRemoved({ $executeRaw: tx.$executeRaw.bind(tx), $queryRaw: tx.$queryRaw.bind(tx) }, organizationId);
}

export function createKivoTasksDataDeletions(): DataDeletions {
  return createDataDeletions({
    core: getDataRequestsCoreClient(),
    productKey: KIVOTASKS_PERMISSIONS.product,
    deleteCompany: (job, signal) => deleteCompanyData(getDb(), job, signal),
    intervalMs: config.dataDeletionsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[kivotasks.data-deletions] Zlecenie ${job?.requestId ?? "(odbiór z Core)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __kivotasksDataDeletions?: DataDeletions };

/** Usuwa dane firm na zlecenie Core, gdy `config.dataDeletionsIntervalMs > 0`. */
export function startDataDeletions(): void {
  if (processGlobal.__kivotasksDataDeletions || config.dataDeletionsIntervalMs <= 0) return;
  processGlobal.__kivotasksDataDeletions = createKivoTasksDataDeletions();
  processGlobal.__kivotasksDataDeletions.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_deletion.requested`. */
export function wakeDataDeletions(): void {
  processGlobal.__kivotasksDataDeletions?.wake();
}
