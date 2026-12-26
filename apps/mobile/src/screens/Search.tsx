import type { IssueListItem } from "@kivotasks/client";
import { orderPaletteSearchResults, todayDateOnlyString } from "@kivotasks/client/display";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  IconButton,
  Screen,
  ScreenHeader,
  Separator,
  TextField,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import SearchIcon from "lucide-react-native/icons/search";
import SearchX from "lucide-react-native/icons/search-x";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import type { RootStackParams } from "../navigation";
import { IssueItem } from "../parts/issue";
import { ListSkeleton } from "../parts/ListStatus";

const DEBOUNCE_MS = 250;

/** Szukanie zadań w pamięci aplikacji: wyniki i historia nie trafiają do telefonu (ADR-0124). */
export function Search({ navigation }: NativeStackScreenProps<RootStackParams, "Search">) {
  const { describeError } = useAppState();
  const { gap } = useMobileTheme();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly IssueListItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Starsza odpowiedź nigdy nie nadpisze nowszej
  const requestRef = useRef(0);
  const trimmed = query.trim();

  const runSearch = useCallback(
    (term: string) => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setError(null);
      client.search.issues(term).then(
        (response) => {
          if (requestId !== requestRef.current) return;
          setResults(orderPaletteSearchResults(response.issues, term));
          setLoading(false);
        },
        (reason: unknown) => {
          if (requestId !== requestRef.current) return;
          setError(describeError(reason));
          setLoading(false);
        },
      );
    },
    [describeError],
  );

  useEffect(() => {
    if (!trimmed) {
      requestRef.current += 1;
      return undefined;
    }
    const timer = setTimeout(() => {
      runSearch(trimmed);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, runSearch]);

  const handleChangeQuery = (next: string) => {
    setQuery(next);
    if (!next.trim()) {
      requestRef.current += 1;
      setResults(null);
      setError(null);
      setLoading(false);
    } else {
      setError(null);
      setLoading(true);
    }
  };

  const today = todayDateOnlyString();

  return (
    <Screen>
      <View style={[styles.screen, { padding: gap, gap }]}>
        <ScreenHeader title="Szukaj" onBack={() => navigation.goBack()} />
        <Card fill style={styles.card}>
          <View style={styles.searchBar}>
            <TextField
              label="Szukaj zadań"
              placeholder="Numer zadania albo słowo z tytułu"
              value={query}
              onChangeText={handleChangeQuery}
              autoFocus
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => {
                if (trimmed) runSearch(trimmed);
              }}
              style={styles.input}
            />
            {query.length > 0 ? (
              <IconButton icon={X} label="Wyczyść szukanie" onPress={() => handleChangeQuery("")} />
            ) : null}
          </View>
          <Separator />
          {!trimmed ? (
            <EmptyState
              icon={SearchIcon}
              title="Wyszukaj zadanie"
              description="Wpisz numer zadania, np. MAG-12, albo słowo z tytułu."
            />
          ) : error ? (
            <View style={styles.errorBox}>
              <Banner tone="danger" message={error} />
              <View style={styles.retryRow}>
                <Button size="sm" variant="outline" label="Spróbuj ponownie" onPress={() => runSearch(trimmed)} />
              </View>
            </View>
          ) : loading && results === null ? (
            <ListSkeleton label="Szukanie zadań" rows={5} />
          ) : results && results.length === 0 ? (
            <EmptyState
              icon={SearchX}
              title="Brak wyników"
              description="Żadne zadanie nie pasuje do wpisanego hasła."
            />
          ) : (
            <FlatList
              data={results ?? []}
              keyExtractor={(issue) => issue.id}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              renderItem={({ item }) => (
                <IssueItem
                  issue={item}
                  today={today}
                  onPress={() => navigation.navigate("Issue", { identifier: item.identifier })}
                />
              )}
              ItemSeparatorComponent={Separator}
            />
          )}
        </Card>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  card: { padding: 0, gap: 0 },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 4, padding: 12 },
  input: { flex: 1 },
  errorBox: { padding: 16, gap: 12 },
  retryRow: { flexDirection: "row" },
});
