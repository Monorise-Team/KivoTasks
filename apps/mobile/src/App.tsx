import { createAppearanceStore } from "@monorise-team/mobile";
import {
  LoadingCard,
  MobileThemeProvider,
  NoticeCard,
  Screen,
  SignInCard,
  type MobileAppearance,
} from "@monorise-team/mobile/ui";
import { productThemes } from "@monorise-team/tokens";
import { useCallback, useEffect, useState } from "react";
import { client, isUpdateRequired } from "./api";
import { clearPhotosCache } from "./photos";
import { push, scanQrCode, session } from "./session";
import { SignedIn } from "./SignedIn";

const appearanceStore = createAppearanceStore("kivotasks.appearance", {
  theme: productThemes.kivotasks,
  mode: "system",
});

const signOut = () => {
  clearPhotosCache();
  return push.signOut();
};

/** KivoTasks na telefonie (ADR-0124): logowanie kontem Monorise i cztery ekrany w wyglądzie wersji webowej. */
export function App() {
  const [appearance, setAppearance] = useState(() => appearanceStore.read());
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);
  const [updateRequired, setUpdateRequired] = useState(false);
  const requireUpdate = useCallback(() => setUpdateRequired(true), []);
  const changeAppearance = useCallback((next: MobileAppearance) => {
    setAppearance(next);
    appearanceStore.write(next);
  }, []);

  useEffect(() => {
    void session.isSignedIn().then(setSignedIn);
    // Wersję z luką zatrzymujemy jeszcze przed logowaniem; brak sieci niczego tu nie zmienia
    client.health().catch((error: unknown) => {
      if (isUpdateRequired(error)) requireUpdate();
    });
    return session.subscribe(setSignedIn);
  }, [requireUpdate]);

  return (
    <MobileThemeProvider theme={appearance.theme} mode={appearance.mode}>
      {signedIn && !updateRequired ? (
        <SignedIn
          appearance={appearance}
          onAppearanceChange={changeAppearance}
          onSignOut={signOut}
          onUpdateRequired={requireUpdate}
        />
      ) : (
        <Screen>
          {updateRequired ? (
            <NoticeCard
              product="kivotasks"
              heading="Zaktualizuj, aby dalej korzystać"
              tone="warning"
              message="Ta wersja aplikacji nie jest już bezpieczna. Pobierz nową z App Store albo Google Play."
            />
          ) : signedIn === undefined ? (
            <LoadingCard product="kivotasks" />
          ) : (
            <SignInCard
              product="kivotasks"
              description="Zadania i projekty Twojej firmy, tym samym kontem Monorise co w przeglądarce."
              onSignIn={(options) => session.signIn(options)}
              onScanQrCode={scanQrCode}
            />
          )}
        </Screen>
      )}
    </MobileThemeProvider>
  );
}
