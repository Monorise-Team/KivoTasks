import type { IssueListItem } from "@kivotasks/client";
import { todayDateOnlyString } from "@kivotasks/client/display";
import {
  Card,
  EmptyState,
  IconButton,
  ProductIcon,
  ScreenHeader,
  SectionHeader,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import { useNavigation } from "@react-navigation/native";
import ListTodo from "lucide-react-native/icons/list-todo";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import { useCallback, useMemo } from "react";
import { RefreshControl, SectionList } from "react-native";
import { client, personLine } from "../api";
import { useAppState } from "../app-state";
import { groupByDueDate, type DueSection } from "../due-groups";
import type { RootNavigation } from "../navigation";
import { IssueItem } from "../parts/issue";
import { ListBanner, ListSkeleton, LoadingMore } from "../parts/ListStatus";
import { PushInvite } from "../parts/PushConsent";
import { usePagedList, useRefreshOnReturn } from "../use-paged-list";

/** Największa strona, jaką oddaje serwer: grupy terminów mają być pełne od razu. */
const PAGE_SIZE = 100;

const fetchPage = (cursor?: string) =>
  client.issues.list({ assignee: "me", sort: "dueDate", limit: PAGE_SIZE, cursor });

/** Zadania przypisane do osoby, w grupach według terminu. */
export function MyIssues({ active }: { active: boolean }) {
  const { me, capabilities, describeError } = useAppState();
  const { colors } = useMobileTheme();
  const navigation = useNavigation<RootNavigation>();
  const { items, error, refreshing, loadingMore, reload, refresh, loadMore } = usePagedList<IssueListItem>(
    fetchPage,
    describeError,
  );
  useRefreshOnReturn(active, reload);

  const today = todayDateOnlyString();
  const sections = useMemo(() => (items ? groupByDueDate(items, today) : []), [items, today]);
  const open = useCallback(
    (issue: IssueListItem) => navigation.navigate("Issue", { identifier: issue.identifier }),
    [navigation],
  );

  return (
    <>
      <ScreenHeader
        title="Moje zadania"
        subtitle={me ? personLine(me) : undefined}
        leading={<ProductIcon product="kivotasks" size={28} alt="" />}
      >
        {capabilities.readIssues ? (
          <IconButton icon={Search} label="Szukaj zadań" onPress={() => navigation.navigate("Search")} />
        ) : null}
        {capabilities.writeIssues ? (
          <IconButton icon={Plus} label="Nowe zadanie" onPress={() => navigation.navigate("NewIssue")} />
        ) : null}
      </ScreenHeader>
      <PushInvite />
      <Card fill>
        {error ? <ListBanner tone="danger" message={error} /> : null}
        {items === null && !error ? (
          <ListSkeleton label="Wczytywanie zadań" />
        ) : (
          <SectionList<IssueListItem, DueSection>
            sections={sections}
            keyExtractor={(issue) => issue.id}
            stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (
              <SectionHeader
                title={section.title}
                count={section.data.length}
                tone={section.key === "overdue" ? "danger" : "neutral"}
              />
            )}
            renderItem={({ item }) => <IssueItem issue={item} today={today} onPress={() => open(item)} />}
            ListEmptyComponent={
              items ? (
                <EmptyState
                  icon={ListTodo}
                  title="Brak aktywnych zadań"
                  description="Nie masz obecnie otwartych zadań przypisanych do siebie."
                />
              ) : undefined
            }
            ListFooterComponent={<LoadingMore visible={loadingMore} />}
            onEndReached={loadMore}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={refresh}
                tintColor={colors.textMuted}
                colors={[colors.accentText]}
                progressBackgroundColor={colors.sheet}
              />
            }
          />
        )}
      </Card>
    </>
  );
}
