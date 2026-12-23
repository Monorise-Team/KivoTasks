import { ApiError, type IssueComment, type IssueDetail, type TeamMember, type WorkflowState } from "@kivotasks/client";
import { formatMemberName, todayDateOnlyString } from "@kivotasks/client/display";
import {
  AppText,
  Avatar,
  Banner,
  Card,
  EmptyState,
  IconButton,
  ListItem,
  OptionItem,
  Screen,
  ScreenHeader,
  SectionHeader,
  Separator,
  Sheet,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ExternalLink from "lucide-react-native/icons/external-link";
import SearchX from "lucide-react-native/icons/search-x";
import { useCallback, useRef, useState, type ComponentRef } from "react";
import { KeyboardAvoidingView, Linking, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import type { RootNavigation, RootStackParams } from "../navigation";
import { CommentComposer } from "../parts/CommentComposer";
import { CommentItem } from "../parts/CommentItem";
import { DotLabel, DueLabel, PriorityLabel, SlaLabel, StateIcon } from "../parts/issue";
import { ListBanner, ListSkeleton } from "../parts/ListStatus";
import { Markdown } from "../parts/Markdown";
import { webUrl } from "../session";
import { useRefreshOnReturn } from "../use-paged-list";

/** Wszystko, co pokazuje ekran; żyje tylko w pamięci aplikacji. */
interface IssueData {
  readonly issue: IssueDetail;
  readonly comments: readonly IssueComment[];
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

async function loadIssue(identifier: string): Promise<IssueData> {
  const issue = await client.issues.get(identifier);
  const team = issue.viewerAccess === "TEAM";
  const [comments, states, members] = await Promise.all([
    loadComments(issue.id),
    team ? client.states.list(issue.teamId).then((result) => result.states) : [],
    team ? client.teams.members(issue.teamId).then((result) => result.members) : [],
  ]);
  return { issue, comments, states, members };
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
  canChangeState: boolean;
  onChangeState: () => void;
}

function IssueView({ issue, comments, members, canChangeState, onChangeState }: IssueViewProps) {
  const navigation = useNavigation<RootNavigation>();
  const today = todayDateOnlyString();
  const assignee = members.find((member) => member.accountId === issue.assigneeAccountId);
  const assigneeName = assignee ? formatMemberName(assignee) : "Przypisana osoba";
  const notice = accessNotice(issue);
  const openIssue = (identifier: string) => navigation.push("Issue", { identifier });
  return (
    <>
      <View style={styles.top}>
        <AppText variant="title">{issue.title}</AppText>
        <View style={styles.details}>
          {issue.assigneeAccountId ? (
            <View accessible aria-label={`Osoba przypisana: ${assigneeName}`} style={styles.person}>
              <Avatar name={assigneeName} seed={issue.assigneeAccountId} size={20} />
              <AppText variant="muted">{assigneeName}</AppText>
            </View>
          ) : (
            <AppText variant="muted">Nieprzypisane</AppText>
          )}
          {issue.priority > 0 ? <PriorityLabel priority={issue.priority} /> : null}
          <DueLabel issue={issue} today={today} />
          <SlaLabel issue={issue} />
          {issue.project ? <DotLabel item={issue.project} description="Projekt" /> : null}
          {issue.labels.map((label) => (
            <DotLabel key={label.id} item={label} description="Etykieta" />
          ))}
        </View>
        {notice ? <Banner message={notice} /> : null}
      </View>
      <Separator />
      <ListItem
        title={issue.state.name}
        subtitle="Status"
        leading={<StateIcon state={issue.state} decorative />}
        onPress={canChangeState ? onChangeState : undefined}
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

/** Jedno zadanie: czytanie, zmiana statusu i komentarz. Reszta otwiera się w przeglądarce. */
export function Issue({ route, navigation }: NativeStackScreenProps<RootStackParams, "Issue">) {
  const { identifier } = route.params;
  const { capabilities, describeError } = useAppState();
  const { colors, gap } = useMobileTheme();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [data, setData] = useState<IssueData | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [choosingState, setChoosingState] = useState(false);
  const [savingState, setSavingState] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await loadIssue(identifier));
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
  const canChangeState = Boolean(
    issue && data.states.length > 0 && capabilities.writeIssues && !issue.archivedAt && !savingState,
  );

  const changeState = (stateId: string) => {
    setChoosingState(false);
    if (!issue || stateId === issue.stateId) return;
    setSavingState(true);
    setError(null);
    client.issues
      .update(issue.id, { stateId })
      .then(
        (updated) => setData((current) => (current ? { ...current, issue: updated } : current)),
        (reason: unknown) => setError(describeError(reason)),
      )
      .finally(() => setSavingState(false));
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
                <IssueView {...data} canChangeState={canChangeState} onChangeState={() => setChoosingState(true)} />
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
      <Sheet open={choosingState} title="Zmień status" onClose={() => setChoosingState(false)}>
        {data?.states.map((state) => (
          <OptionItem
            key={state.id}
            label={state.name}
            leading={<StateIcon state={state} decorative />}
            selected={state.id === issue?.stateId}
            onPress={() => changeState(state.id)}
          />
        ))}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: 12 },
  top: { padding: 16, gap: 12 },
  details: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 8 },
  person: { flexDirection: "row", alignItems: "center", gap: 6 },
  description: { paddingHorizontal: 16, paddingBottom: 14 },
});
