import type { InboxFilter, InboxItem } from "@kivotasks/client";
import {
  describeInboxKind,
  formatDateTime,
  formatInboxItemSummary,
  SYSTEM_ACTOR_LABEL,
  UNKNOWN_PERSON_LABEL,
  type InboxKindIcon,
} from "@kivotasks/client/display";
import {
  AppText,
  Avatar,
  Button,
  Card,
  EmptyState,
  IconButton,
  IconLabel,
  ListItem,
  ScreenHeader,
  SegmentedControl,
  Separator,
  useMobileTheme,
  type IconComponent,
} from "@monorise-team/mobile/ui";
import { useNavigation } from "@react-navigation/native";
import Archive from "lucide-react-native/icons/archive";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import CalendarX from "lucide-react-native/icons/calendar-x";
import Check from "lucide-react-native/icons/check";
import CheckCheck from "lucide-react-native/icons/check-check";
import InboxIcon from "lucide-react-native/icons/inbox";
import MailOpen from "lucide-react-native/icons/mail-open";
import Timer from "lucide-react-native/icons/timer";
import TimerOff from "lucide-react-native/icons/timer-off";
import { useCallback, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import type { RootNavigation } from "../navigation";
import { ListBanner, ListSkeleton, LoadingMore } from "../parts/ListStatus";
import { usePagedList, useRefreshOnReturn } from "../use-paged-list";

const PAGE_SIZE = 50;

const FILTERS: readonly { key: InboxFilter; label: string }[] = [
  { key: "unread", label: "Nieprzeczytane" },
  { key: "all", label: "Wszystkie" },
];

const KIND_ICONS: Record<InboxKindIcon, IconComponent> = {
  timer: Timer,
  "timer-off": TimerOff,
  "calendar-clock": CalendarClock,
  "calendar-x": CalendarX,
};

interface InboxRowProps {
  item: InboxItem;
  busy: boolean;
  onOpen: (item: InboxItem) => void;
  onToggleRead: (item: InboxItem) => void;
  onArchive: (item: InboxItem) => void;
}

function InboxRow({ item, busy, onOpen, onToggleRead, onArchive }: InboxRowProps) {
  const { colors } = useMobileTheme();
  const unread = item.readAt === null;
  const actor = item.actorAccountId === null ? SYSTEM_ACTOR_LABEL : (item.actorName ?? UNKNOWN_PERSON_LABEL);
  const { icon, tone } = describeInboxKind(item.kind);
  const summary = formatInboxItemSummary(item);
  return (
    <View>
      <ListItem
        title={item.issue.title}
        meta={item.issue.identifier}
        unread={unread}
        leading={
          <View>
            <Avatar name={actor} seed={item.actorAccountId ?? SYSTEM_ACTOR_LABEL} />
            {unread ? (
              <View
                accessible
                aria-label="Nieprzeczytane"
                style={[styles.dot, { backgroundColor: colors.accent, borderColor: colors.sheet }]}
              />
            ) : null}
          </View>
        }
        onPress={() => onOpen(item)}
      >
        {icon ? (
          <IconLabel icon={KIND_ICONS[icon]} tone={tone} label={summary} />
        ) : (
          <AppText variant="muted">{summary}</AppText>
        )}
        {item.commentExcerpt ? (
          <AppText variant="secondary" numberOfLines={2}>
            „{item.commentExcerpt}”
          </AppText>
        ) : null}
        <AppText variant="muted">{formatDateTime(item.createdAt)}</AppText>
      </ListItem>
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="secondary"
          icon={unread ? Check : MailOpen}
          label={unread ? "Przeczytane" : "Nieprzeczytane"}
          disabled={busy}
          onPress={() => onToggleRead(item)}
        />
        <Button
          size="sm"
          variant="secondary"
          icon={Archive}
          label="Archiwizuj"
          disabled={busy}
          onPress={() => onArchive(item)}
        />
      </View>
    </View>
  );
}

interface InboxListProps {
  filter: InboxFilter;
  active: boolean;
  onShowAll: () => void;
}

function InboxList({ filter, active, onShowAll }: InboxListProps) {
  const { describeError, refreshUnread } = useAppState();
  const { colors } = useMobileTheme();
  const navigation = useNavigation<RootNavigation>();
  const fetchPage = useCallback((cursor?: string) => client.inbox.list({ filter, limit: PAGE_SIZE, cursor }), [filter]);
  const { items, error, refreshing, loadingMore, reload, refresh, loadMore, update } = usePagedList<InboxItem>(
    fetchPage,
    describeError,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const load = useCallback(async () => {
    await Promise.all([reload(), refreshUnread()]);
  }, [reload, refreshUnread]);
  useRefreshOnReturn(active, load);

  const change = (item: InboxItem, input: { read?: boolean; archived?: boolean }) => {
    setBusyId(item.id);
    setActionError(null);
    client.inbox
      .update(item.id, input)
      .then(
        (updated) => {
          const gone = updated.archivedAt !== null || (filter === "unread" && updated.readAt !== null);
          update((entries) =>
            gone
              ? entries.filter((entry) => entry.id !== item.id)
              : entries.map((entry) => (entry.id === item.id ? updated : entry)),
          );
          return refreshUnread();
        },
        (reason: unknown) => setActionError(describeError(reason)),
      )
      .finally(() => setBusyId(null));
  };

  const open = (item: InboxItem) => {
    // Zadanie otwieramy od razu; lista i licznik odświeżą się po powrocie
    if (item.readAt === null) void client.inbox.update(item.id, { read: true }).then(refreshUnread, () => undefined);
    navigation.navigate("Issue", { identifier: item.issue.identifier });
  };

  const message = actionError ?? error;
  return (
    <>
      {message ? <ListBanner tone="danger" message={message} /> : null}
      {items === null && !error ? (
        <ListSkeleton label="Wczytywanie powiadomień" rows={4} />
      ) : (
        <FlatList
          data={items ?? []}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <InboxRow
              item={item}
              busy={busyId === item.id}
              onOpen={open}
              onToggleRead={(entry) => change(entry, { read: entry.readAt === null })}
              onArchive={(entry) => change(entry, { archived: true })}
            />
          )}
          ItemSeparatorComponent={Separator}
          ListEmptyComponent={
            items === null ? undefined : filter === "unread" ? (
              <EmptyState
                icon={InboxIcon}
                title="Wszystko przeczytane"
                description="Gdy ktoś przypisze Ci zadanie, wspomni o Tobie albo skomentuje obserwowane zadanie, zobaczysz to tutaj."
                action={{ label: "Pokaż wszystkie powiadomienia", variant: "outline", onPress: onShowAll }}
              />
            ) : (
              <EmptyState
                icon={InboxIcon}
                title="Skrzynka jest pusta"
                description="Powiadomienia o przypisaniach, wzmiankach i nowych komentarzach w obserwowanych zadaniach będą widoczne tutaj."
              />
            )
          }
          ListFooterComponent={<LoadingMore visible={loadingMore} />}
          onEndReached={loadMore}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                refresh();
                void refreshUnread();
              }}
              tintColor={colors.textMuted}
              colors={[colors.accentText]}
              progressBackgroundColor={colors.sheet}
            />
          }
        />
      )}
    </>
  );
}

/** Skrzynka powiadomień: te same wpisy co w przeglądarce. */
export function Inbox({ active }: { active: boolean }) {
  const { unread, refreshUnread, describeError } = useAppState();
  const [filter, setFilter] = useState<InboxFilter>("unread");
  // Zmiana klucza wczytuje listę od nowa, także po oznaczeniu wszystkich wpisów
  const [revision, setRevision] = useState(0);
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const markAllRead = () => {
    setMarking(true);
    setError(null);
    client.inbox
      .markAllRead()
      .then(
        () => {
          setRevision((current) => current + 1);
          return refreshUnread();
        },
        (reason: unknown) => setError(describeError(reason)),
      )
      .finally(() => setMarking(false));
  };

  return (
    <>
      <ScreenHeader title="Skrzynka">
        <IconButton
          icon={CheckCheck}
          label="Oznacz wszystkie jako przeczytane"
          disabled={marking || unread === 0}
          onPress={markAllRead}
        />
      </ScreenHeader>
      <Card fill>
        <View style={styles.filter}>
          <SegmentedControl label="Filtr skrzynki" options={FILTERS} value={filter} onChange={setFilter} />
        </View>
        {error ? <ListBanner tone="danger" message={error} /> : null}
        <InboxList key={`${filter}:${revision}`} filter={filter} active={active} onShowAll={() => setFilter("all")} />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  filter: { padding: 12 },
  // Przyciski zaczynają się pod tekstem wiersza, a nie pod awatarem
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 4, paddingLeft: 50, paddingRight: 16, paddingBottom: 10 },
  dot: { position: "absolute", top: -2, right: -2, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
});
