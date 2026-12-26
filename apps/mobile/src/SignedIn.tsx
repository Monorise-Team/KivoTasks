import type { Capabilities } from "@kivotasks/client";
import type { Me as CoreMe } from "@monorise-team/sdk";
import { LoadingCard, NoticeCard, Screen, useMobileTheme, type MobileAppearance } from "@monorise-team/mobile/ui";
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  StackActions,
  useNavigationContainerRef,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useCallback, useEffect, useMemo, useState } from "react";
import { client, coreClient, errorMessage, isAccessDenied, isUpdateRequired, personLine } from "./api";
import { AppStateContext, type AppState } from "./app-state";
import type { RootStackParams } from "./navigation";
import { issueFromPath } from "./notification-path";
import { clearPhotosCache } from "./photos";
import { Issue } from "./screens/Issue";
import { NewIssue } from "./screens/NewIssue";
import { Search } from "./screens/Search";
import { Tabs } from "./screens/Tabs";
import { push } from "./session";
import { usePhoneNotifications } from "./use-push";

const Stack = createNativeStackNavigator<RootStackParams>();

type Access = { granted: Capabilities } | { denied: boolean; message: string };

export interface SignedInProps {
  appearance: MobileAppearance;
  onAppearanceChange: (appearance: MobileAppearance) => void;
  onSignOut: () => Promise<void>;
  onUpdateRequired: () => void;
}

/** Aplikacja po zalogowaniu: sprawdza dostęp do KivoTasks, a potem pokazuje ekrany. */
export function SignedIn({ appearance, onAppearanceChange, onSignOut, onUpdateRequired }: SignedInProps) {
  const { colors, mode } = useMobileTheme();
  const [me, setMe] = useState<CoreMe | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [unread, setUnread] = useState(0);
  const phone = usePhoneNotifications();
  const navigation = useNavigationContainerRef<RootStackParams>();
  const [navigationReady, setNavigationReady] = useState(false);

  const describeError = useCallback(
    (error: unknown) => {
      if (isUpdateRequired(error)) onUpdateRequired();
      return errorMessage(error);
    },
    [onUpdateRequired],
  );
  const check = useCallback(
    () =>
      client.session.capabilities().then(
        (granted) => setAccess({ granted }),
        (error: unknown) => setAccess({ denied: isAccessDenied(error), message: describeError(error) }),
      ),
    [describeError],
  );
  // Licznik jest dodatkiem do ekranu, więc jego błąd nie zasłania zadań
  const refreshUnread = useCallback(
    () =>
      client.inbox.unreadCount().then(
        ({ unreadCount }) => setUnread(unreadCount),
        () => undefined,
      ),
    [],
  );

  useEffect(() => {
    clearPhotosCache();
    void check();
    void coreClient.getMe().then(setMe, () => null);
  }, [check]);

  // Dopiero gotowe ekrany mogą otworzyć zadanie; powiadomienie, które uruchomiło aplikację, czeka do tej chwili
  useEffect(() => {
    if (!navigationReady) return undefined;
    return push.onOpen((path) => {
      const identifier = issueFromPath(path);
      if (!identifier) return;
      const current = navigation.getCurrentRoute();
      if (current?.name === "Issue" && current.params?.identifier === identifier) return;
      navigation.dispatch(StackActions.push("Issue", { identifier }));
    });
  }, [navigation, navigationReady]);

  const capabilities = access && "granted" in access ? access.granted : null;
  const state = useMemo<AppState | null>(
    () =>
      capabilities && {
        me,
        capabilities,
        unread,
        refreshUnread,
        phone,
        appearance,
        changeAppearance: onAppearanceChange,
        signOut: onSignOut,
        describeError,
      },
    [me, capabilities, unread, refreshUnread, phone, appearance, onAppearanceChange, onSignOut, describeError],
  );
  // Tło pod ekranami w kolorze motywu, żeby przejście między nimi nie błysnęło bielą
  const navigationTheme = useMemo(() => {
    const base = mode === "dark" ? DarkTheme : DefaultTheme;
    return { ...base, colors: { ...base.colors, background: colors.screen } };
  }, [colors, mode]);

  if (state) {
    return (
      <AppStateContext value={state}>
        <NavigationContainer ref={navigation} theme={navigationTheme} onReady={() => setNavigationReady(true)}>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Tabs" component={Tabs} />
            <Stack.Screen name="NewIssue" component={NewIssue} />
            <Stack.Screen name="Search" component={Search} />
            <Stack.Screen name="Issue" component={Issue} />
          </Stack.Navigator>
        </NavigationContainer>
      </AppStateContext>
    );
  }
  return (
    <Screen>
      {access === null || !("denied" in access) ? (
        <LoadingCard product="kivotasks" />
      ) : (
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
                setAccess(null);
                void check();
              },
            },
            { label: "Wyloguj", onPress: () => void onSignOut() },
          ]}
        />
      )}
    </Screen>
  );
}
