/** Dzień w siatce kalendarza miesiąca. */
export interface CalendarDay {
  readonly ymd: string;
  readonly day: number;
  readonly inMonth: boolean;
}

/** Rok i miesiąc (`1..12`). */
export interface CalendarMonth {
  readonly year: number;
  readonly month: number;
}

export const WEEKDAY_SHORT_LABELS = ["Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd"] as const;

const MONTH_TITLES = [
  "Styczeń",
  "Luty",
  "Marzec",
  "Kwiecień",
  "Maj",
  "Czerwiec",
  "Lipiec",
  "Sierpień",
  "Wrzesień",
  "Październik",
  "Listopad",
  "Grudzień",
] as const;

const MONTH_GENITIVE = [
  "stycznia",
  "lutego",
  "marca",
  "kwietnia",
  "maja",
  "czerwca",
  "lipca",
  "sierpnia",
  "września",
  "października",
  "listopada",
  "grudnia",
] as const;

const WEEKDAY_NAMES = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function parseYmd(ymd: string): { year: number; month: number; day: number } {
  const [year = 1970, month = 1, day = 1] = ymd.split("-").map(Number);
  return { year, month, day };
}

export function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

export function monthFromYmd(ymd: string): CalendarMonth {
  const { year, month } = parseYmd(ymd);
  return { year, month };
}

/** Dodaje liczbę dni do daty `RRRR-MM-DD` bez zależności od strefy czasowej. */
export function addDays(ymd: string, days: number): string {
  const { year, month, day } = parseYmd(ymd);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return formatYmd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Przesuwa miesiąc o `delta`, pilnując przełomu roku. */
export function shiftMonth(current: CalendarMonth, delta: number): CalendarMonth {
  const date = new Date(Date.UTC(current.year, current.month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/** Buduje wiersze tygodni (poniedziałek pierwszy) dla wskazanego miesiąca. */
export function buildMonthGrid(year: number, month: number): readonly (readonly CalendarDay[])[] {
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const mondayOffset = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prevMonthDays = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  const prev = shiftMonth({ year, month }, -1);
  const next = shiftMonth({ year, month }, 1);

  const cells: CalendarDay[] = [];
  for (let i = mondayOffset - 1; i >= 0; i -= 1) {
    const day = prevMonthDays - i;
    cells.push({ ymd: formatYmd(prev.year, prev.month, day), day, inMonth: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ ymd: formatYmd(year, month, day), day, inMonth: true });
  }
  let trailingDay = 1;
  while (cells.length % 7 !== 0) {
    cells.push({ ymd: formatYmd(next.year, next.month, trailingDay), day: trailingDay, inMonth: false });
    trailingDay += 1;
  }

  const weeks: CalendarDay[][] = [];
  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }
  return weeks;
}

/** Tytuł miesiąca, np. „Grudzień 2026”. */
export function formatMonthTitle(year: number, month: number): string {
  const title = MONTH_TITLES[month - 1] ?? String(month);
  return `${title} ${year}`;
}

/** Pełna etykieta dnia dla czytnika ekranu, np. „wtorek, 29 grudnia 2026”. */
export function formatDayAccessibilityLabel(ymd: string): string {
  const { year, month, day } = parseYmd(ymd);
  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekday = WEEKDAY_NAMES[weekdayIndex] ?? "";
  const monthName = MONTH_GENITIVE[month - 1] ?? String(month);
  return `${weekday}, ${day} ${monthName} ${year}`;
}
