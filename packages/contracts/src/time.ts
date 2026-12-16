/**
 * Czas pracy na zadaniach (K-09, ADR-0115). Anna uruchamia licznik przy MAG-21 albo dopisuje ręcznie „1 h 30 min”
 * z datą i notatką; suma zadania jest widoczna dla zespołu, wpisy innych osób tylko z `kivotasks.time.read`.
 * Do TimoTime trafia wyłącznie dzienna suma osoby (zdarzenie `kivotasks.time_log.daily_total_changed`).
 */
import { z } from "zod";

/** Najwięcej minut jednego wpisu i dziennej sumy osoby (cała doba, jak CHECK w bazie). */
export const TIME_ENTRY_MAX_MINUTES = 1440;

/** Najdłuższa notatka wpisu (jak CHECK w bazie). */
export const TIME_ENTRY_NOTE_MAX_LENGTH = 500;

/** Po tylu godzinach licznik zatrzymuje się sam i osoba dostaje wpis w skrzynce. */
export const TIMER_AUTO_STOP_HOURS = 12;

/** Wpis ręczny albo zapisany przez licznik. */
export const TIME_ENTRY_SOURCES = ["MANUAL", "TIMER"] as const;
export const TimeEntrySource = z.enum(TIME_ENTRY_SOURCES);
export type TimeEntrySource = z.infer<typeof TimeEntrySource>;

const WORK_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isRealCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Dzień pracy `RRRR-MM-DD` w strefie czasowej firmy. */
export const TimeWorkDate = z
  .string()
  .regex(WORK_DATE_REGEX, "Podaj datę w formacie RRRR-MM-DD")
  .refine(isRealCalendarDate, "Podaj poprawną datę kalendarzową");

const TimeMinutes = z
  .number({ error: "Podaj czas w minutach" })
  .int("Podaj pełne minuty")
  .min(1, "Podaj co najmniej 1 minutę")
  .max(TIME_ENTRY_MAX_MINUTES, "Jeden wpis może mieć najwyżej 24 godziny");

const TimeNote = z
  .string()
  .trim()
  .max(TIME_ENTRY_NOTE_MAX_LENGTH, `Notatka może mieć najwyżej ${TIME_ENTRY_NOTE_MAX_LENGTH} znaków`);

/** Ręczny wpis czasu przy zadaniu (osoba zawsze z sesji, nigdy z treści żądania). */
export const CreateTimeEntryInput = z.strictObject({
  workDate: TimeWorkDate,
  minutes: TimeMinutes,
  note: TimeNote.nullish(),
});
export type CreateTimeEntryInput = z.input<typeof CreateTimeEntryInput>;

/** Zmiana własnego wpisu. Zmiana minut albo dnia wpisu z licznika czyni go wpisem ręcznym. */
export const UpdateTimeEntryInput = z
  .strictObject({
    workDate: TimeWorkDate.optional(),
    minutes: TimeMinutes.optional(),
    note: TimeNote.nullish(),
  })
  .refine(
    (value) => value.workDate !== undefined || value.minutes !== undefined || value.note !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateTimeEntryInput = z.input<typeof UpdateTimeEntryInput>;

export const TimeEntryPerson = z.object({
  accountId: z.string(),
  name: z.string(),
});
export type TimeEntryPerson = z.infer<typeof TimeEntryPerson>;

export const IssueTimeEntry = z.object({
  id: z.string(),
  issueId: z.string(),
  person: TimeEntryPerson,
  workDate: z.string(),
  minutes: z.number().int(),
  note: z.string().nullable(),
  source: TimeEntrySource,
  /** Początek i koniec odcinka licznika (tylko `TIMER`). */
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Własny wpis, który osoba może zmienić albo usunąć. */
  canEdit: z.boolean(),
});
export type IssueTimeEntry = z.infer<typeof IssueTimeEntry>;

/** Czas pracy przy zadaniu: suma dla zespołu, własne wpisy, a z `kivotasks.time.read` także wpisy innych osób. */
export const IssueTime = z.object({
  issueId: z.string(),
  totalMinutes: z.number().int(),
  myMinutes: z.number().int(),
  /** Osoba może zapisywać czas przy tym zadaniu (`time.log` i `issues.write` w zespole, zadanie poza archiwum). */
  canLog: z.boolean(),
  /** Osoba widzi wpisy innych osób (`time.read` w zespole zadania). */
  canViewOthers: z.boolean(),
  /** Własne wpisy, a z `canViewOthers` wszystkie; od najnowszego dnia. */
  entries: z.array(IssueTimeEntry),
});
export type IssueTime = z.infer<typeof IssueTime>;

/** Uruchomiony licznik osoby (jeden na osobę). */
export const RunningTimer = z.object({
  issueId: z.string(),
  teamId: z.string(),
  /** Identyfikator zadania, np. `MAG-21`. */
  identifier: z.string(),
  title: z.string(),
  startedAt: z.string(),
  /** Chwila, w której licznik zatrzyma się sam (`startedAt` + 12 h). */
  autoStopAt: z.string(),
});
export type RunningTimer = z.infer<typeof RunningTimer>;

/** Wynik zatrzymania licznika: zapisane wpisy (po jednym na dzień firmy, bez odcinków krótszych niż minuta). */
export const StoppedTimer = z.object({
  issueId: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  entries: z.array(IssueTimeEntry),
});
export type StoppedTimer = z.infer<typeof StoppedTimer>;

/** Suma czasu na zadaniach projektu albo cyklu widocznych dla osoby. */
export const TimeTotal = z.object({
  totalMinutes: z.number().int(),
});
export type TimeTotal = z.infer<typeof TimeTotal>;
