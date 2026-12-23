import { productNames } from "@monorise-team/tokens";
import {
  AppearanceControls,
  AppText,
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  ListItem,
  ScreenHeader,
  Separator,
  Skeleton,
  SwitchColumnsHeader,
  SwitchColumnsItem,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import LogOut from "lucide-react-native/icons/log-out";
import { useCallback, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { coreClient, fullName } from "../api";
import { useAppState } from "../app-state";
import { PushStatus } from "../parts/PushConsent";
import { APP_VERSION } from "../session";
import { useRefreshOnReturn } from "../use-paged-list";

type Preference = Awaited<ReturnType<typeof coreClient.listMyNotificationPreferences>>[number];

const DELIVERIES = [
  { key: "enabled", label: "E-mail" },
  { key: "pushEnabled", label: "Telefon" },
] as const;
type Delivery = (typeof DELIVERIES)[number]["key"];

const replace = (list: readonly Preference[] | null, next: Preference): readonly Preference[] | null =>
  list?.map((preference) => (preference.category === next.category ? next : preference)) ?? null;

/** Kategorie powiadomień KivoTasks z Core; te same ustawienia co w przeglądarce i w Portalu. */
function Notifications({ active }: { active: boolean }) {
  const { describeError } = useAppState();
  const [preferences, setPreferences] = useState<readonly Preference[] | null>(null);
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await coreClient.listMyNotificationPreferences();
      setPreferences(list.filter((preference) => preference.product === "kivotasks"));
      setError(null);
    } catch (reason) {
      setError(describeError(reason));
    }
  }, [describeError]);
  useRefreshOnReturn(active, load);

  const toggle = (preference: Preference, delivery: Delivery, value: boolean) => {
    const { category } = preference;
    setError(null);
    setSaving((current) => new Set(current).add(category));
    setPreferences((list) => replace(list, { ...preference, [delivery]: value }));
    coreClient
      .updateMyNotificationPreference({ path: { category }, body: { [delivery]: value } })
      .then(
        (updated) => setPreferences((list) => replace(list, updated)),
        (reason: unknown) => {
          setPreferences((list) => replace(list, preference));
          setError(describeError(reason));
        },
      )
      .finally(() =>
        setSaving((current) => {
          const next = new Set(current);
          next.delete(category);
          return next;
        }),
      );
  };

  return (
    <Card style={styles.list}>
      <View style={styles.cardHeader}>
        <AppText variant="heading">Powiadomienia</AppText>
        <AppText variant="muted">
          O czym {productNames.kivotasks} informuje Cię e-mailem, a o czym na telefonie.
        </AppText>
        <PushStatus />
        {error ? <Banner tone="danger" message={error} /> : null}
      </View>
      {preferences === null ? (
        error ? (
          <View style={styles.retry}>
            <Button size="sm" variant="outline" label="Spróbuj ponownie" onPress={() => void load()} />
          </View>
        ) : (
          <View accessible aria-busy aria-label="Wczytywanie ustawień powiadomień" style={styles.skeletons}>
            <Skeleton style={styles.skeleton} />
            <Skeleton style={styles.skeleton} />
            <Skeleton style={styles.skeleton} />
          </View>
        )
      ) : preferences.length === 0 ? (
        <EmptyState title="Brak kategorii powiadomień" />
      ) : (
        <>
          <Separator />
          <SwitchColumnsHeader columns={DELIVERIES} note="Takie same w przeglądarce i w Portalu." />
          {preferences.map((preference) => (
            <View key={preference.category}>
              <Separator />
              <SwitchColumnsItem
                title={preference.name}
                description={preference.description}
                badge={preference.optional ? undefined : "Obowiązkowe"}
                columns={DELIVERIES}
                values={preference}
                disabled={!preference.optional || saving.has(preference.category)}
                onChange={(delivery, value) => toggle(preference, delivery, value)}
              />
            </View>
          ))}
        </>
      )}
    </Card>
  );
}

/** Ustawienia: wygląd, powiadomienia i konto, w tej samej kolejności co w przeglądarce. */
export function Settings({ active }: { active: boolean }) {
  const { me, appearance, changeAppearance, signOut } = useAppState();
  const { gap, radius } = useMobileTheme();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <>
      <ScreenHeader title="Ustawienia" />
      <ScrollView
        style={[styles.scroll, { borderRadius: radius.card }]}
        contentContainerStyle={{ gap }}
        showsVerticalScrollIndicator={false}
      >
        <Card>
          <AppText variant="heading">Wygląd</AppText>
          <AppearanceControls appearance={appearance} onChange={changeAppearance} />
        </Card>
        <Notifications active={active} />
        <Card style={styles.list}>
          <View style={styles.cardHeader}>
            <AppText variant="heading">Konto</AppText>
          </View>
          {me ? (
            <ListItem
              title={fullName(me)}
              subtitle={`${me.account.email}\n${me.organization.name}`}
              leading={<Avatar name={fullName(me)} seed={me.account.id} size={40} />}
            />
          ) : null}
          <View style={styles.signOut}>
            <Button
              variant="outline"
              icon={LogOut}
              label="Wyloguj się"
              busy={signingOut}
              onPress={() => {
                setSigningOut(true);
                void signOut().finally(() => setSigningOut(false));
              }}
            />
            <AppText variant="muted" style={styles.version}>
              Wersja aplikacji: {APP_VERSION}
            </AppText>
          </View>
        </Card>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  // Przewinięte karty kończą się zaokrągleniem, jak karty na pozostałych ekranach
  scroll: { flex: 1, overflow: "hidden" },
  list: { padding: 0, gap: 0 },
  cardHeader: { padding: 16, paddingBottom: 12, gap: 6 },
  retry: { flexDirection: "row", paddingHorizontal: 16, paddingBottom: 16 },
  skeletons: { padding: 16, paddingTop: 0, gap: 12 },
  skeleton: { height: 40 },
  signOut: { padding: 16, paddingTop: 4, gap: 12 },
  version: { textAlign: "center" },
});
