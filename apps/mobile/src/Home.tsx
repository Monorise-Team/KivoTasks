import {
  AppText,
  Card,
  EmptyState,
  IconButton,
  LoadingCard,
  NoticeCard,
  ProductTitle,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import type { Me as CoreMe } from "@monorise-team/sdk";
import ListTodo from "lucide-react-native/icons/list-todo";
import LogOut from "lucide-react-native/icons/log-out";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { client, coreClient, errorMessage, isAccessDenied, isUpdateRequired, personLine } from "./api";

type Access = "loading" | "granted" | { denied: boolean; message: string };

export interface HomeProps {
  onSignOut: () => void;
  onUpdateRequired: () => void;
}

/** Ekran po zalogowaniu: kto korzysta z aplikacji i czy ma dostęp do KivoTasks. Zadania dojdą w etapie 3. */
export function Home({ onSignOut, onUpdateRequired }: HomeProps) {
  const { gap } = useMobileTheme();
  const [me, setMe] = useState<CoreMe | null>(null);
  const [access, setAccess] = useState<Access>("loading");

  const check = useCallback(
    () =>
      client.session.capabilities().then(
        () => setAccess("granted"),
        (error: unknown) => {
          if (isUpdateRequired(error)) onUpdateRequired();
          else setAccess({ denied: isAccessDenied(error), message: errorMessage(error) });
        },
      ),
    [onUpdateRequired],
  );

  useEffect(() => {
    void check();
    void coreClient
      .getMe()
      .then(setMe)
      .catch(() => null);
  }, [check]);

  if (access === "loading") return <LoadingCard product="kivotasks" />;
  if (access !== "granted") {
    return (
      <NoticeCard
        product="kivotasks"
        heading={access.denied ? "Brak dostępu do KivoTasks" : "Nie udało się wczytać KivoTasks"}
        person={me ? personLine(me) : undefined}
        tone="warning"
        message={access.message}
        actions={[
          {
            label: "Spróbuj ponownie",
            onPress: () => {
              setAccess("loading");
              void check();
            },
          },
          { label: "Wyloguj", onPress: onSignOut },
        ]}
      />
    );
  }
  return (
    <View style={[styles.screen, { padding: gap, gap }]}>
      <Card style={styles.header}>
        <View style={styles.grow}>
          <ProductTitle product="kivotasks" />
          {me ? <AppText variant="muted">{personLine(me)}</AppText> : null}
        </View>
        <IconButton icon={LogOut} label="Wyloguj" onPress={onSignOut} />
      </Card>
      <Card fill>
        <View style={styles.center}>
          <EmptyState
            icon={ListTodo}
            title="Zadania na telefonie są w budowie"
            description="Twoje zadania i skrzynka pojawią się tutaj w następnej wersji. Na razie znajdziesz je w przeglądarce."
          />
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flexGrow: 1, flexShrink: 1, gap: 2 },
  header: { flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingRight: 8 },
  center: { flex: 1, justifyContent: "center" },
});
