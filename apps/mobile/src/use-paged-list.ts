import { useIsFocused } from "@react-navigation/native";
import type { PaginatedResult } from "@kivotasks/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

/**
 * Odświeża dane, gdy ekran znów jest widoczny: po przełączeniu zakładki, powrocie z zadania i powrocie do aplikacji.
 *
 * @param active czy zakładka jest wybrana
 * @param load stała funkcja (`useCallback`), która sama obsługuje błędy
 */
export function useRefreshOnReturn(active: boolean, load: () => Promise<void>): void {
  const focused = useIsFocused();
  const visible = active && focused;
  useEffect(() => {
    if (!visible) return undefined;
    void load();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void load();
    });
    return () => subscription.remove();
  }, [visible, load]);
}

export interface PagedList<T> {
  /** `null`, dopóki pierwsza strona się wczytuje. */
  readonly items: readonly T[] | null;
  readonly error: string | null;
  /** Trwa odświeżanie po pociągnięciu listy. */
  readonly refreshing: boolean;
  readonly loadingMore: boolean;
  /** Wczytuje od nowa tyle stron, ile osoba już widzi, bez chowania listy. */
  readonly reload: () => Promise<void>;
  readonly refresh: () => void;
  readonly loadMore: () => void;
  readonly update: (change: (items: readonly T[]) => readonly T[]) => void;
}

/**
 * Lista stronicowana kursorem, trzymana tylko w pamięci aplikacji (ADR-0124).
 *
 * @param fetchPage stała funkcja (`useCallback`) pobierająca stronę
 * @param describeError stała funkcja zamieniająca błąd na komunikat
 */
export function usePagedList<T>(
  fetchPage: (cursor?: string) => Promise<PaginatedResult<T>>,
  describeError: (error: unknown) => string,
): PagedList<T> {
  const [items, setItems] = useState<readonly T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const cursor = useRef<string | null>(null);
  const pages = useRef(1);
  // Odpowiedź starszego żądania nie może nadpisać nowszej
  const request = useRef(0);

  const reload = useCallback(async () => {
    const current = ++request.current;
    try {
      const loaded: T[] = [];
      let next: string | null = null;
      let count = 0;
      do {
        const page: PaginatedResult<T> = await fetchPage(next ?? undefined);
        loaded.push(...page.items);
        next = page.nextCursor;
        count += 1;
      } while (next && count < pages.current);
      if (current !== request.current) return;
      cursor.current = next;
      pages.current = count;
      setItems(loaded);
      setError(null);
    } catch (reason) {
      if (current === request.current) setError(describeError(reason));
    }
  }, [fetchPage, describeError]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void reload().finally(() => setRefreshing(false));
  }, [reload]);

  const loadMore = useCallback(() => {
    const from = cursor.current;
    if (!from || loadingMore) return;
    const current = request.current;
    setLoadingMore(true);
    fetchPage(from)
      .then(
        (page) => {
          if (current !== request.current) return;
          cursor.current = page.nextCursor;
          pages.current += 1;
          setItems((previous) => [...(previous ?? []), ...page.items]);
          setError(null);
        },
        (reason: unknown) => {
          if (current === request.current) setError(describeError(reason));
        },
      )
      .finally(() => setLoadingMore(false));
  }, [fetchPage, describeError, loadingMore]);

  const update = useCallback(
    (change: (items: readonly T[]) => readonly T[]) => setItems((previous) => (previous ? change(previous) : previous)),
    [],
  );

  return { items, error, refreshing, loadingMore, reload, refresh, loadMore, update };
}
