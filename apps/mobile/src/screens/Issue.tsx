import {
  ApiError,
  type IssueAttachment,
  type IssueComment,
  type IssueDetail,
  type IssuePriorityValue,
  type StorageUsage,
  type TeamMember,
  type UpdateIssueInput,
  type WorkflowState,
} from "@kivotasks/client";
import {
  formatDueDate,
  formatFileSize,
  formatMemberName,
  formatPriorityLabel,
  formatStorageBanner,
  isIssueOverdue,
  todayDateOnlyString,
} from "@kivotasks/client/display";
import {
  AppText,
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  IconButton,
  ListItem,
  Screen,
  ScreenHeader,
  SectionHeader,
  Separator,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import Calendar from "lucide-react-native/icons/calendar";
import Camera from "lucide-react-native/icons/camera";
import ExternalLink from "lucide-react-native/icons/external-link";
import FileText from "lucide-react-native/icons/file-text";
import ImageIcon from "lucide-react-native/icons/image";
import SearchX from "lucide-react-native/icons/search-x";
import Trash2 from "lucide-react-native/icons/trash-2";
import UserX from "lucide-react-native/icons/user-x";
import { useCallback, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import type { RootNavigation, RootStackParams } from "../navigation";
import { CommentComposer } from "../parts/CommentComposer";
import { CommentItem } from "../parts/CommentItem";
import { DueDateSheet } from "../parts/DueDateSheet";
import { ImagePreviewModal } from "../parts/ImagePreviewModal";
import { DotLabel, PriorityIcon, SlaLabel, StateIcon } from "../parts/issue";
import { ListBanner, ListSkeleton } from "../parts/ListStatus";
import { Markdown } from "../parts/Markdown";
import { PhotoSourceSheet } from "../parts/PhotoSourceSheet";
import { AssigneeSheet, PrioritySheet, StateSheet } from "../parts/Pickers";
import { MAX_INLINE_PREVIEW_BYTES, MAX_PHOTOS_PER_PICK } from "../photo-helpers";
import { cleanupPhoto, type PreparedPhoto } from "../photos";
import { webUrl } from "../session";
import { useRefreshOnReturn } from "../use-paged-list";

type ActiveSheet = "state" | "assignee" | "priority" | "dueDate" | "photo" | null;

/** Wszystko, co pokazuje ekran; żyje tylko w pamięci aplikacji. */
interface IssueData {
  readonly issue: IssueDetail;
  readonly comments: readonly IssueComment[];
  readonly attachments: readonly IssueAttachment[];
  readonly attachmentsError: string | null;
  readonly storageUsage: StorageUsage | null;
  /** Statusy i osoby zespołu; puste dla gościa projektu i osoby zgłaszającej. */
  readonly states: readonly WorkflowState[];
  readonly members: readonly TeamMember[];
}

async function loadComments(issueId: string): Promise<IssueComment[]> {
  const comments: IssueComment[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.issues.listComments(issueId, { limit: 100, cursor });
    comments.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return comments;
}

async function loadAttachments(issueId: string): Promise<IssueAttachment[]> {
  const attachments: IssueAttachment[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.attachments.list(issueId, { limit: 50, cursor });
    attachments.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return attachments;
}

async function loadIssue(identifier: string, describeError: (error: unknown) => string): Promise<IssueData> {
  const issue = await client.issues.get(identifier);
  const team = issue.viewerAccess === "TEAM";
  const [comments, attachmentsResult, storageUsage, states, members] = await Promise.all([
    loadComments(issue.id),
    loadAttachments(issue.id).then(
      (items) => ({ items, error: null as string | null }),
      (reason: unknown) => ({ items: [] as IssueAttachment[], error: describeError(reason) }),
    ),
    team && !issue.archivedAt ? client.storage.get().catch(() => null) : null,
    team ? client.states.list(issue.teamId).then((result) => result.states) : [],
    team ? client.teams.members(issue.teamId).then((result) => result.members) : [],
  ]);
  return {
    issue,
    comments,
    attachments: attachmentsResult.items,
    attachmentsError: attachmentsResult.error,
    storageUsage,
    states,
    members,
  };
}

/** Dlaczego nie wszystko da się tu zrobić; zwykłe zadanie zespołu nie potrzebuje wyjaśnienia. */
function accessNotice(issue: IssueDetail): string | null {
  if (issue.archivedAt) return "Zadanie jest w archiwum i można je tylko czytać. Przywrócisz je w przeglądarce.";
  if (issue.viewerAccess === "REQUESTER") {
    return "To Twoje zgłoszenie. O statusie i osobie przypisanej decyduje zespół, a Ty dostajesz powiadomienia o zmianach.";
  }
  if (issue.viewerAccess === "GUEST") {
    return issue.viewerCanComment
      ? "Masz dostęp gościa: możesz czytać i komentować."
      : "Masz dostęp gościa: możesz tylko czytać to zadanie.";
  }
  return issue.viewerCanComment ? null : "Możesz tylko czytać to zadanie.";
}

interface IssueViewProps extends IssueData {
  canEdit: boolean;
  uploadingPhotos: boolean;
  attachmentError: string | null;
  deletingId: string | null;
  onOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  onOpenAttachment: (attachment: IssueAttachment) => void;
  onDeleteAttachment: (attachment: IssueAttachment) => void;
}

function IssueView({
  issue,
  comments,
  attachments,
  attachmentsError,
  storageUsage,
  members,
  canEdit,
  uploadingPhotos,
  attachmentError,
  deletingId,
  onOpenSheet,
  onOpenAttachment,
  onDeleteAttachment,
}: IssueViewProps) {
  const { colors } = useMobileTheme();
  const navigation = useNavigation<RootNavigation>();
  const today = todayDateOnlyString();
  const assignee = members.find((member) => member.accountId === issue.assigneeAccountId);
  const assigneeName = issue.assigneeAccountId
    ? assignee
      ? formatMemberName(assignee)
      : "Przypisana osoba"
    : "Nieprzypisane";
  const notice = accessNotice(issue);
  const openIssue = (identifier: string) => navigation.push("Issue", { identifier });
  const hasBadges = Boolean(issue.sla || issue.project || issue.labels.length > 0);
  const storageBanner = canEdit && storageUsage ? formatStorageBanner(storageUsage) : null;
  const storageFull = storageUsage?.state === "FULL";
  const overdue = isIssueOverdue(issue, today);

  return (
    <>
      <View style={styles.top}>
        <AppText variant="title">{issue.title}</AppText>
        {hasBadges ? (
          <View style={styles.details}>
            <SlaLabel issue={issue} />
            {issue.project ? <DotLabel item={issue.project} description="Projekt" /> : null}
            {issue.labels.map((label) => (
              <DotLabel key={label.id} item={label} description="Etykieta" />
            ))}
          </View>
        ) : null}
        {notice ? <Banner message={notice} /> : null}
      </View>
      <Separator />
      <ListItem
        title={issue.state.name}
        subtitle="Status"
        leading={<StateIcon state={issue.state} decorative />}
        onPress={canEdit ? () => onOpenSheet("state") : undefined}
      />
      <Separator />
      <ListItem
        title={assigneeName}
        subtitle="Osoba przypisana"
        leading={
          issue.assigneeAccountId ? (
            <Avatar name={assigneeName} seed={issue.assigneeAccountId} size={24} />
          ) : (
            <UserX size={20} color={colors.textMuted} />
          )
        }
        onPress={canEdit ? () => onOpenSheet("assignee") : undefined}
      />
      <Separator />
      <ListItem
        title={formatPriorityLabel(issue.priority)}
        subtitle="Priorytet"
        leading={<PriorityIcon priority={issue.priority} decorative />}
        onPress={canEdit ? () => onOpenSheet("priority") : undefined}
      />
      <Separator />
      <ListItem
        title={issue.dueDate ? formatDueDate(issue.dueDate, today) : "Bez terminu"}
        subtitle={overdue ? "Termin minął" : "Termin"}
        leading={<Calendar size={20} color={overdue ? colors.dangerText : colors.textSecondary} />}
        onPress={canEdit ? () => onOpenSheet("dueDate") : undefined}
      />
      {issue.parent ? (
        <>
          <Separator />
          <ListItem
            title={issue.parent.title}
            subtitle="Zadanie nadrzędne"
            meta={issue.parent.identifier}
            leading={<StateIcon state={issue.parent.state} />}
            onPress={() => openIssue(issue.parent!.identifier)}
          />
        </>
      ) : null}
      <Separator />
      <SectionHeader title="Opis" />
      <View style={styles.description}>
        {issue.description?.trim() ? (
          <Markdown body={issue.description} />
        ) : (
          <AppText variant="muted">To zadanie nie ma opisu.</AppText>
        )}
      </View>
      {issue.children.length > 0 ? (
        <>
          <Separator />
          <SectionHeader title="Podzadania" count={issue.children.length} />
          {issue.children.map((child) => (
            <ListItem
              key={child.id}
              title={child.title}
              meta={child.identifier}
              leading={<StateIcon state={child.state} />}
              onPress={() => openIssue(child.identifier)}
            />
          ))}
        </>
      ) : null}
      <Separator />
      <SectionHeader title="Załączniki" count={attachments.length} />
      {storageBanner ? <ListBanner tone={storageBanner.tone} message={storageBanner.message} /> : null}
      {attachmentsError ? <ListBanner tone="warning" message={attachmentsError} /> : null}
      {attachmentError ? <ListBanner tone="danger" message={attachmentError} /> : null}
      {attachments.length === 0 ? (
        <AppText variant="muted" style={styles.description}>
          Brak załączników.
        </AppText>
      ) : (
        attachments.map((attachment) => (
          <View key={attachment.id} style={styles.attachmentRow}>
            <View style={styles.attachmentMain}>
              <ListItem
                title={attachment.fileName}
                subtitle={`${formatFileSize(attachment.sizeBytes)} · ${attachment.uploader.name}`}
                leading={
                  attachment.inline ? (
                    <ImageIcon size={20} color={colors.textSecondary} />
                  ) : (
                    <FileText size={20} color={colors.textSecondary} />
                  )
                }
                onPress={() => onOpenAttachment(attachment)}
              />
            </View>
            {!issue.archivedAt && attachment.canDelete ? (
              <View style={styles.attachmentDelete}>
                <IconButton
                  icon={Trash2}
                  label={`Usuń załącznik ${attachment.fileName}`}
                  disabled={deletingId === attachment.id}
                  onPress={() => onDeleteAttachment(attachment)}
                />
              </View>
            ) : null}
          </View>
        ))
      )}
      {canEdit ? (
        <View style={styles.addPhoto}>
          <Button
            size="sm"
            variant="outline"
            icon={Camera}
            label={uploadingPhotos ? "Wysyłanie zdjęć…" : "Dodaj zdjęcie"}
            busy={uploadingPhotos}
            disabled={storageFull || uploadingPhotos}
            onPress={() => onOpenSheet("photo")}
          />
        </View>
      ) : null}
      <Separator />
      <SectionHeader title="Komentarze" count={comments.length} />
      {comments.length === 0 ? (
        <AppText variant="muted" style={styles.description}>
          Nikt jeszcze nie dodał komentarza.
        </AppText>
      ) : (
        comments.map((comment) => <CommentItem key={comment.id} comment={comment} />)
      )}
    </>
  );
}

/** Jedno zadanie: czytanie, edycja statusu, osoby, priorytetu i terminu, zdjęcia, załączniki i komentarze. */
export function Issue({ route, navigation }: NativeStackScreenProps<RootStackParams, "Issue">) {
  const { identifier, uploadWarning } = route.params;
  const { me, capabilities, describeError } = useAppState();
  const { colors, gap } = useMobileTheme();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [data, setData] = useState<IssueData | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [savingField, setSavingField] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<IssueAttachment | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await loadIssue(identifier, describeError));
      setMissing(false);
      setError(null);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) {
        setData(null);
        setMissing(true);
      } else {
        setError(describeError(reason));
      }
    }
  }, [identifier, describeError]);
  useRefreshOnReturn(true, load);

  const issue = data?.issue;
  const canEdit = Boolean(
    issue && issue.viewerAccess === "TEAM" && capabilities.writeIssues && !issue.archivedAt && !savingField,
  );
  const existingPhotoNames = useMemo(() => new Set<string>(), []);

  const refreshStorage = useCallback(() => {
    client.storage
      .get()
      .then((storageUsage) => setData((current) => (current ? { ...current, storageUsage } : current)))
      .catch(() => undefined);
  }, []);

  const updateIssue = (patch: UpdateIssueInput) => {
    if (!issue) return;
    setSavingField(true);
    setError(null);
    client.issues
      .update(issue.id, patch)
      .then(
        (updated) => setData((current) => (current ? { ...current, issue: updated } : current)),
        (reason: unknown) => setError(describeError(reason)),
      )
      .finally(() => setSavingField(false));
  };

  const handleOpenAttachment = (attachment: IssueAttachment) => {
    if (attachment.inline && attachment.sizeBytes <= MAX_INLINE_PREVIEW_BYTES) {
      setPreviewAttachment(attachment);
    } else {
      void Linking.openURL(webUrl(`/issue/${encodeURIComponent(identifier)}`)).catch(() => null);
    }
  };

  const handleDeleteAttachment = (attachment: IssueAttachment) => {
    Alert.alert("Usunąć załącznik?", `Plik „${attachment.fileName}” zostanie usunięty z zadania.`, [
      { text: "Anuluj", style: "cancel" },
      {
        text: "Usuń",
        style: "destructive",
        onPress: () => {
          setDeletingId(attachment.id);
          setAttachmentError(null);
          client.attachments
            .delete(attachment.id)
            .then(
              () => {
                setData((current) =>
                  current
                    ? { ...current, attachments: current.attachments.filter((item) => item.id !== attachment.id) }
                    : current,
                );
                if (previewAttachment?.id === attachment.id) setPreviewAttachment(null);
                refreshStorage();
              },
              (reason: unknown) => setAttachmentError(describeError(reason)),
            )
            .finally(() => setDeletingId(null));
        },
      },
    ]);
  };

  const handlePickedPhotos = async (picked: readonly PreparedPhoto[]) => {
    if (!issue || picked.length === 0) return;
    setUploadingPhotos(true);
    setAttachmentError(null);
    const failedNames: string[] = [];
    let uploadedAny = false;
    try {
      for (const photo of picked) {
        try {
          const created = await client.attachments.upload(issue.id, photo.file, photo.fileName);
          uploadedAny = true;
          setData((current) =>
            current
              ? {
                  ...current,
                  attachments: [created, ...current.attachments.filter((item) => item.id !== created.id)],
                  attachmentsError: null,
                }
              : current,
          );
        } catch {
          failedNames.push(photo.fileName);
        } finally {
          cleanupPhoto(photo);
        }
      }
      if (failedNames.length > 0) {
        setAttachmentError(
          failedNames.length === 1
            ? `Nie udało się wysłać zdjęcia: ${failedNames[0]}.`
            : `Nie udało się wysłać zdjęć: ${failedNames.join(", ")}.`,
        );
      }
      if (uploadedAny) refreshStorage();
    } finally {
      setUploadingPhotos(false);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={styles.screen}>
        {/* Osobny odstęp, bo klawiatura zastępuje dolny margines elementu powyżej */}
        <View style={[styles.screen, { padding: gap, gap }]}>
          <ScreenHeader title={identifier} subtitle={issue?.project?.name} onBack={() => navigation.goBack()}>
            <IconButton
              icon={ExternalLink}
              label="Otwórz w przeglądarce"
              onPress={() => void Linking.openURL(webUrl(`/issue/${encodeURIComponent(identifier)}`)).catch(() => null)}
            />
          </ScreenHeader>
          <Card fill>
            {uploadWarning ? <ListBanner tone="warning" message={uploadWarning} /> : null}
            {error ? <ListBanner tone="danger" message={error} /> : null}
            {missing ? (
              <EmptyState
                icon={SearchX}
                title="Nie znaleziono zadania"
                description="Zadanie zostało usunięte albo nie masz już do niego dostępu."
              />
            ) : data === null ? (
              error ? null : (
                <ListSkeleton label="Wczytywanie zadania" />
              )
            ) : (
              <ScrollView
                ref={scroll}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.content}
                refreshControl={
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => {
                      setRefreshing(true);
                      void load().finally(() => setRefreshing(false));
                    }}
                    tintColor={colors.textMuted}
                    colors={[colors.accentText]}
                    progressBackgroundColor={colors.sheet}
                  />
                }
              >
                <IssueView
                  {...data}
                  canEdit={canEdit}
                  uploadingPhotos={uploadingPhotos}
                  attachmentError={attachmentError}
                  deletingId={deletingId}
                  onOpenSheet={(sheet) => {
                    // Inaczej klawiatura z komentarza wróciłaby po zamknięciu arkusza
                    Keyboard.dismiss();
                    setActiveSheet(sheet);
                  }}
                  onOpenAttachment={handleOpenAttachment}
                  onDeleteAttachment={handleDeleteAttachment}
                />
              </ScrollView>
            )}
          </Card>
          {data && issue?.viewerCanComment && !issue.archivedAt ? (
            <CommentComposer
              issueId={issue.id}
              members={data.members}
              onCreated={(comment) => {
                setData((current) => (current ? { ...current, comments: [...current.comments, comment] } : current));
                requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }));
              }}
            />
          ) : null}
        </View>
      </KeyboardAvoidingView>
      <StateSheet
        open={activeSheet === "state"}
        states={data?.states ?? []}
        value={issue?.stateId ?? ""}
        onSelect={(stateId) => {
          if (stateId !== issue?.stateId) updateIssue({ stateId });
        }}
        onClose={() => setActiveSheet(null)}
      />
      <AssigneeSheet
        open={activeSheet === "assignee"}
        members={data?.members ?? []}
        value={issue?.assigneeAccountId ?? null}
        currentAccountId={me?.account.id}
        onSelect={(assigneeAccountId) => {
          if (assigneeAccountId !== issue?.assigneeAccountId) updateIssue({ assigneeAccountId });
        }}
        onClose={() => setActiveSheet(null)}
      />
      <PrioritySheet
        open={activeSheet === "priority"}
        value={(issue?.priority ?? 0) as IssuePriorityValue}
        onSelect={(priority) => {
          if (priority !== issue?.priority) updateIssue({ priority });
        }}
        onClose={() => setActiveSheet(null)}
      />
      <DueDateSheet
        open={activeSheet === "dueDate"}
        value={issue?.dueDate ?? null}
        onSelect={(dueDate) => {
          if (dueDate !== issue?.dueDate) updateIssue({ dueDate });
        }}
        onClose={() => setActiveSheet(null)}
      />
      <PhotoSourceSheet
        open={activeSheet === "photo"}
        remainingSlots={MAX_PHOTOS_PER_PICK}
        existingNames={existingPhotoNames}
        onPicked={(picked) => void handlePickedPhotos(picked)}
        onClose={() => setActiveSheet(null)}
      />
      <ImagePreviewModal attachment={previewAttachment} onClose={() => setPreviewAttachment(null)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: 12 },
  top: { padding: 16, gap: 12 },
  details: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 8 },
  description: { paddingHorizontal: 16, paddingBottom: 14 },
  attachmentRow: { flexDirection: "row", alignItems: "center" },
  attachmentMain: { flex: 1 },
  attachmentDelete: { paddingRight: 6 },
  addPhoto: { flexDirection: "row", paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14 },
});
