import { AppText, Button, Card } from "@monorise-team/mobile/ui";
import Bell from "lucide-react-native/icons/bell";
import Settings from "lucide-react-native/icons/settings";
import { Linking, StyleSheet, View } from "react-native";
import { useAppState } from "../app-state";

/** Po co są powiadomienia i co widać na zablokowanym ekranie; osoba czyta to przed pytaniem systemu. */
const WHY =
  "Dowiesz się od razu o nowym zadaniu, wzmiance i terminie, także przy zamkniętej aplikacji. Na zablokowanym ekranie widać tylko rodzaj sprawy i numer zadania, np. „Nowe zadanie dla Ciebie: MAG-12”.";

/** Zaproszenie nad listą zadań, pokazywane do pierwszej odpowiedzi. */
export function PushInvite() {
  const { phone } = useAppState();
  if (!phone.invite) return null;
  return (
    <Card>
      <AppText variant="heading">Włączyć powiadomienia na telefonie?</AppText>
      <AppText variant="muted">{WHY}</AppText>
      <View style={styles.actions}>
        <Button size="sm" icon={Bell} label="Włącz" onPress={phone.enable} />
        <Button size="sm" variant="secondary" label="Nie teraz" onPress={phone.dismissInvite} />
      </View>
    </Card>
  );
}

/** Stan powiadomień na telefon w ustawieniach. Gdy działają, nie ma tu nic do zrobienia. */
export function PushStatus() {
  const { phone } = useAppState();
  if (phone.state === null || phone.state === "on") return null;
  return (
    <View style={styles.status}>
      <AppText variant="muted">
        {phone.state === "ask"
          ? WHY
          : phone.state === "blocked"
            ? "Powiadomienia KivoTasks są wyłączone w ustawieniach telefonu."
            : "Ta wersja aplikacji nie odbiera jeszcze powiadomień na telefonie."}
      </AppText>
      {phone.state === "ask" ? (
        <View style={styles.actions}>
          <Button size="sm" icon={Bell} label="Włącz powiadomienia" onPress={phone.enable} />
        </View>
      ) : phone.state === "blocked" ? (
        <View style={styles.actions}>
          <Button
            size="sm"
            variant="outline"
            icon={Settings}
            label="Otwórz ustawienia telefonu"
            onPress={() => void Linking.openSettings()}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  status: { gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
