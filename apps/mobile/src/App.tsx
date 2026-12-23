import { LoadingCard, MobileThemeProvider, NoticeCard, Screen, SignInCard } from "@monorise-team/mobile/ui";
import { productThemes } from "@monorise-team/tokens";
import { useCallback, useEffect, useState } from "react";
import { client, isUpdateRequired } from "./api";
import { Home } from "./Home";
import { session } from "./session";

/** KivoTasks na telefonie (ADR-0124): logowanie kontem Monorise w wyglądzie wersji webowej. */
export function App() {
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);
  const [updateRequired, setUpdateRequired] = useState(false);
  const requireUpdate = useCallback(() => setUpdateRequired(true), []);

  useEffect(() => {
    void session.isSignedIn().then(setSignedIn);
    // Wersję z luką zatrzymujemy jeszcze przed logowaniem; brak sieci niczego tu nie zmienia
    client.health().catch((error: unknown) => {
      if (isUpdateRequired(error)) requireUpdate();
    });
    return session.subscribe(setSignedIn);
  }, [requireUpdate]);

  return (
    <MobileThemeProvider theme={productThemes.kivotasks}>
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
        ) : signedIn ? (
          <Home onSignOut={() => void session.signOut()} onUpdateRequired={requireUpdate} />
        ) : (
          <SignInCard
            product="kivotasks"
            description="Zadania i projekty Twojej firmy, tym samym kontem Monorise co w przeglądarce."
            onSignIn={() => session.signIn()}
          />
        )}
      </Screen>
    </MobileThemeProvider>
  );
}
