"use client";

import { type OrganizationPerson, type ProjectPerson } from "@kivotasks/client";
import { Avatar, Badge, Button, SearchField } from "@monorise-team/ui";
import { User, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";

export interface InitiativeOwnerPickerProps {
  readonly value: ProjectPerson | null;
  readonly onChange: (owner: ProjectPerson | null) => void;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly label?: string;
}

function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/**
 * Wybór właściciela inicjatywy z wyszukiwaniem osób w firmie (`/api/v1/people`) oraz szybkim przypisaniem siebie
 * (API `/people` pomija wywołującą osobę, więc zalogowany użytkownik jest dostępny bezpośrednio).
 */
export function InitiativeOwnerPicker({
  value,
  onChange,
  disabled = false,
  id,
  label = "Właściciel",
}: InitiativeOwnerPickerProps) {
  const { client, me } = useKivoTasks();
  const generatedId = useId();
  const inputId = id ?? generatedId;

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{
    readonly query: string;
    readonly people: readonly OrganizationPerson[];
    readonly error: string | null;
  } | null>(null);

  const trimmedQuery = searchQuery.trim();

  useEffect(() => {
    if (value || !trimmedQuery || disabled) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      client.people
        .search({ q: trimmedQuery, limit: 20 })
        .then((result) => {
          if (cancelled) return;
          setSearchResult({ query: trimmedQuery, people: result.people, error: null });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setSearchResult({
            query: trimmedQuery,
            people: [],
            error: formatApiError(error, "Nie udało się wyszukać osób w firmie."),
          });
        });
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value, trimmedQuery, disabled, client]);

  const settledSearch = trimmedQuery && searchResult?.query === trimmedQuery ? searchResult : null;
  const searching = Boolean(!value && !disabled && trimmedQuery && !settledSearch);
  const searchError = settledSearch?.error ?? null;

  const selfPerson: ProjectPerson = useMemo(
    () => ({
      accountId: me.account.id,
      name: me.employee.fullName,
    }),
    [me.account.id, me.employee.fullName],
  );

  const searchCandidates = useMemo(() => {
    const remote = settledSearch?.people ?? [];
    if (!trimmedQuery) return [];
    const tokens = normalizeSearchText(trimmedQuery).split(/\s+/).filter(Boolean);
    const normalizedSelf = normalizeSearchText(selfPerson.name);
    const matchesSelf = tokens.every((token) => normalizedSelf.includes(token));
    if (!matchesSelf) return remote;
    if (remote.some((person) => person.accountId.toLowerCase() === selfPerson.accountId.toLowerCase())) {
      return remote;
    }
    return [selfPerson, ...remote].sort((a, b) => a.name.localeCompare(b.name, "pl"));
  }, [settledSearch, trimmedQuery, selfPerson]);

  const handleSelectPerson = (person: ProjectPerson) => {
    setSearchQuery("");
    onChange(person);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-sm text-text-secondary">
          {label}
        </label>
        {!value ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            icon={<User aria-hidden />}
            disabled={disabled}
            onClick={() => handleSelectPerson(selfPerson)}
          >
            Przypisz mnie
          </Button>
        ) : null}
      </div>

      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-control border border-border-primary bg-bg-secondary px-3 py-2 text-sm">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar name={value.name} seed={value.accountId} size="sm" />
            <span className="truncate font-medium text-text-primary">{value.name}</span>
            {value.accountId.toLowerCase() === me.account.id.toLowerCase() ? (
              <Badge tone="neutral" className="shrink-0">
                Ty
              </Badge>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            iconOnly
            disabled={disabled}
            aria-label="Usuń właściciela"
            title="Usuń właściciela"
            onClick={() => {
              setSearchQuery("");
              onChange(null);
            }}
          >
            <X aria-hidden />
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <SearchField
            id={inputId}
            value={searchQuery}
            placeholder="Wyszukaj osobę z firmy…"
            aria-label="Wyszukaj właściciela inicjatywy"
            disabled={disabled}
            onChange={(event) => setSearchQuery(event.target.value)}
          />

          {trimmedQuery ? (
            <div
              role="listbox"
              aria-label="Wyniki wyszukiwania osób"
              className="flex max-h-44 flex-col divide-y divide-border-secondary overflow-y-auto rounded-row border border-border-primary bg-bg-primary/90"
            >
              {searching ? (
                <p className="px-3 py-2 text-xs text-text-tertiary">Szukanie osób…</p>
              ) : searchError ? (
                <p className="px-3 py-2 text-xs text-danger">{searchError}</p>
              ) : searchCandidates.length === 0 ? (
                <p className="px-3 py-2 text-xs text-text-tertiary">Nie znaleziono pasujących osób.</p>
              ) : (
                searchCandidates.map((person) => (
                  <button
                    key={person.accountId}
                    type="button"
                    role="option"
                    aria-selected={false}
                    disabled={disabled}
                    onClick={() => handleSelectPerson(person)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-bg-hover disabled:opacity-60"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar name={person.name} seed={person.accountId} size="sm" />
                      <span className="truncate font-medium text-text-primary">{person.name}</span>
                    </div>
                    <span className="shrink-0 text-xs font-medium text-accent-strong">Wybierz</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
