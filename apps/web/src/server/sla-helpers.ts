import { issueSlaStatus, type IssueSla, type SlaDurationUnit, type WorkflowStateCategory } from "@kivotasks/contracts";
import { addCalendarDays, isoWeekdayOf } from "./cycle-helpers";

/**
 * Zegar SLA firmy (etap 4e): strefa czasowa firmy i dni wolne (święta ustawowe i dni wolne firmy z Core, ADR-0107).
 * Dni robocze to poniedziałek-piątek poza dniami wolnymi.
 */
export interface SlaClock {
  readonly timeZone: string;
  /** Czy data `YYYY-MM-DD` jest dniem wolnym firmy (sobota i niedziela sprawdzane osobno). */
  isDayOff(dateYmd: string): boolean;
}

export interface SlaRuleDuration {
  readonly unit: SlaDurationUnit;
  readonly amount: number;
}

interface WallClock {
  readonly date: string;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

const wallClockFormatters = new Map<string, Intl.DateTimeFormat>();

function wallClockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = wallClockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    wallClockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Data i godzina chwili `instant` na zegarze strefy `timeZone`. */
export function toWallClock(instant: Date, timeZone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const part of wallClockFormatter(timeZone).formatToParts(instant)) {
    parts[part.type] = part.value;
  }
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    millisecond: instant.getUTCMilliseconds(),
  };
}

function wallClockAsUtcMs(clock: WallClock): number {
  const [year, month, day] = clock.date.split("-").map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day, clock.hour, clock.minute, clock.second, clock.millisecond);
}

/**
 * Chwila, w której zegar strefy `timeZone` pokazuje `clock`. Przy zmianie czasu godzina, której nie ma (wiosną),
 * przesuwa się o przesunięcie strefy do przodu, a godzina podwójna (jesienią) bierze wcześniejszą chwilę.
 */
export function fromWallClock(clock: WallClock, timeZone: string): Date {
  const target = wallClockAsUtcMs(clock);
  // Dwa przybliżenia przesunięcia strefy wystarczą, bo przesunięcie zmienia się najwyżej raz w ciągu doby
  let guess = target;
  for (let step = 0; step < 2; step += 1) {
    const offset = wallClockAsUtcMs(toWallClock(new Date(guess), timeZone)) - guess;
    guess = target - offset;
  }
  return new Date(guess);
}

/** Czy data `YYYY-MM-DD` jest dniem roboczym firmy (poniedziałek-piątek poza dniami wolnymi). */
export function isBusinessDay(dateYmd: string, clock: SlaClock): boolean {
  return isoWeekdayOf(dateYmd) <= 5 && !clock.isDayOff(dateYmd);
}

function nextBusinessDay(dateYmd: string, clock: SlaClock): string {
  let date = addCalendarDays(dateYmd, 1);
  // Najdłuższy ciąg dni wolnych w roku jest krótki; limit chroni tylko przed błędnym kalendarzem
  for (let guard = 0; guard < 366 && !isBusinessDay(date, clock); guard += 1) {
    date = addCalendarDays(date, 1);
  }
  return date;
}

/**
 * Termin SLA od startu `startedAt`:
 * - `HOURS`: godziny zegarowe, cała doba;
 * - `BUSINESS_DAYS`: ta sama godzina N dni roboczych później w strefie firmy; start w dzień wolny liczy się od
 *   początku najbliższego dnia roboczego. Przykład: 1 dzień roboczy od piątku 15:00, gdy poniedziałek jest świętem,
 *   daje wtorek 15:00.
 */
export function computeSlaDueAt(startedAt: Date, rule: SlaRuleDuration, clock: SlaClock): Date {
  if (rule.unit === "HOURS") {
    return new Date(startedAt.getTime() + rule.amount * 3_600_000);
  }

  let start = toWallClock(startedAt, clock.timeZone);
  if (!isBusinessDay(start.date, clock)) {
    start = { date: nextBusinessDay(start.date, clock), hour: 0, minute: 0, second: 0, millisecond: 0 };
  }
  let date = start.date;
  for (let day = 0; day < rule.amount; day += 1) {
    date = nextBusinessDay(date, clock);
  }
  return fromWallClock({ ...start, date }, clock.timeZone);
}

/** SLA zadania w odpowiedzi API; `null`, gdy zadanie nie ma SLA. */
export function serializeIssueSla(
  row: {
    readonly slaStartedAt: Date | null;
    readonly slaDueAt: Date | null;
    readonly slaBreachedAt: Date | null;
    readonly completedAt: Date | null;
    readonly canceledAt: Date | null;
  },
  now: Date = new Date(),
): IssueSla | null {
  if (!row.slaStartedAt || !row.slaDueAt) return null;
  const sla = { startedAt: row.slaStartedAt, dueAt: row.slaDueAt, breachedAt: row.slaBreachedAt };
  return {
    startedAt: row.slaStartedAt.toISOString(),
    dueAt: row.slaDueAt.toISOString(),
    breachedAt: row.slaBreachedAt ? row.slaBreachedAt.toISOString() : null,
    status: issueSlaStatus(sla, row.completedAt ?? row.canceledAt, now),
  };
}

/** Znaczniki SLA zadania (kolumny `sla_*`). */
export interface IssueSlaFields {
  readonly slaStartedAt: Date | null;
  readonly slaDueAt: Date | null;
  readonly slaWarnedAt: Date | null;
  readonly slaBreachedAt: Date | null;
}

export const NO_ISSUE_SLA: IssueSlaFields = {
  slaStartedAt: null,
  slaDueAt: null,
  slaWarnedAt: null,
  slaBreachedAt: null,
};

export interface PlanIssueSlaInput {
  readonly current: IssueSlaFields;
  /** Kategoria statusu po zmianie. */
  readonly category: WorkflowStateCategory;
  /** Zamknięcie albo anulowanie po zmianie (`null`, gdy zadanie jest otwarte). */
  readonly closedAt: Date | null;
  /** Utworzenie zadania albo przyjęcie z triage: SLA startuje teraz. */
  readonly startNow: boolean;
  readonly priorityChanged: boolean;
  /** Reguła zespołu dla priorytetu po zmianie (`null`: brak priorytetu albo reguły). */
  readonly rule: SlaRuleDuration | null;
  readonly now: Date;
  /** Zegar firmy; potrzebny tylko przy regule w dniach roboczych. */
  readonly clock: (startedAt: Date) => Promise<SlaClock>;
}

/**
 * Nowe znaczniki SLA po utworzeniu, przyjęciu z triage, zmianie priorytetu albo statusu; `null` = bez zmian.
 * - W triage SLA nie biegnie, a zamknięte zadanie ma SLA zatrzymane (zmiana priorytetu już go nie zmienia).
 * - Start: utworzenie, przyjęcie z triage albo pierwszy priorytet z regułą. Zmiana priorytetu liczy termin od nowa od
 *   tego samego startu i kasuje ostrzeżenie oraz przekroczenie (zadanie w tle zapisze je ponownie, jeśli trzeba).
 *   Priorytet bez reguły zdejmuje SLA.
 * - Zamknięcie po terminie zapisuje przekroczenie, jeśli zadanie w tle nie zdążyło.
 */
export async function planIssueSla(input: PlanIssueSlaInput): Promise<IssueSlaFields | null> {
  if (input.category === "TRIAGE") return null;
  const open = input.category !== "COMPLETED" && input.category !== "CANCELED";
  const { current } = input;

  if (open && (input.startNow || input.priorityChanged)) {
    if (!input.rule) {
      return current.slaStartedAt ? NO_ISSUE_SLA : null;
    }
    const startedAt = input.startNow ? input.now : (current.slaStartedAt ?? input.now);
    const clock = input.rule.unit === "BUSINESS_DAYS" ? await input.clock(startedAt) : HOURS_ONLY_CLOCK;
    const dueAt = computeSlaDueAt(startedAt, input.rule, clock);
    if (current.slaStartedAt?.getTime() === startedAt.getTime() && current.slaDueAt?.getTime() === dueAt.getTime()) {
      return null;
    }
    return { slaStartedAt: startedAt, slaDueAt: dueAt, slaWarnedAt: null, slaBreachedAt: null };
  }

  if (
    !open &&
    current.slaDueAt &&
    !current.slaBreachedAt &&
    input.closedAt &&
    input.closedAt.getTime() > current.slaDueAt.getTime()
  ) {
    return { ...current, slaBreachedAt: current.slaDueAt };
  }
  return null;
}

/** Reguły w godzinach nie potrzebują strefy ani kalendarza. */
const HOURS_ONLY_CLOCK: SlaClock = { timeZone: "UTC", isDayOff: () => false };
