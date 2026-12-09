import type { ColorToken, ProjectSummary } from "@kivotasks/client";
import { formatProjectDate } from "./project-ui";

// ── Skale i stałe osi czasu projektów (etap 3d-3) ────────────────────────────

export const TIMELINE_SCALES = ["weeks", "months", "quarters"] as const;
export type TimelineScale = (typeof TIMELINE_SCALES)[number];

export const DEFAULT_TIMELINE_SCALE: TimelineScale = "months";

export const TIMELINE_SCALE_LABELS: Record<TimelineScale, string> = {
  weeks: "Tygodnie",
  months: "Miesiące",
  quarters: "Kwartały",
};

export const TIMELINE_PIXELS_PER_DAY: Record<TimelineScale, number> = {
  weeks: 24,
  months: 6,
  quarters: 2,
};

/** Domyślna długość paska dla projektu mającego wyłącznie przyszłą datę rozpoczęcia (w dniach). */
export const OPEN_ENDED_FUTURE_DAYS = 14;

const MS_PER_DAY = 86_400_000;

const WINDOW_PADDING_DAYS: Record<TimelineScale, { readonly before: number; readonly after: number }> = {
  weeks: { before: 35, after: 56 },
  months: { before: 60, after: 120 },
  quarters: { before: 120, after: 240 },
};

const POLISH_MONTH_NAMES = [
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

const POLISH_SHORT_MONTH_NAMES = [
  "sty",
  "lut",
  "mar",
  "kwi",
  "maj",
  "cze",
  "lip",
  "sie",
  "wrz",
  "paź",
  "lis",
  "gru",
] as const;

// ── Arytmetyka dat kalendarzowych (wyłącznie UTC, bez efektów DST) ───────────

/** Zamienia datę `YYYY-MM-DD` na całkowitą liczbę dni od 1970-01-01 (UTC). */
export function parseYmdToUtcDay(ymd: string): number {
  const parts = ymd.split("-");
  if (parts.length !== 3) return Number.NaN;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return Number.NaN;
  }
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return Number.NaN;
  }
  return Math.floor(utcMs / MS_PER_DAY);
}

/** Zamienia całkowitą liczbę dni od 1970-01-01 (UTC) na łańcuch `YYYY-MM-DD`. */
export function utcDayToYmd(day: number): string {
  const date = new Date(Math.trunc(day) * MS_PER_DAY);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dom = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${dom}`;
}

/** Przesuwa datę `YYYY-MM-DD` o zadaną (dodatnią lub ujemną) liczbę dni. */
export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const base = parseYmdToUtcDay(ymd);
  if (!Number.isFinite(base)) return ymd;
  return utcDayToYmd(base + Math.trunc(deltaDays));
}

/** Zwraca liczbę dni pomiędzy dwiema datami (`toYmd - fromYmd`). */
export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  return parseYmdToUtcDay(toYmd) - parseYmdToUtcDay(fromYmd);
}

function getIsoWeekNumber(day: number): number {
  const date = new Date(day * MS_PER_DAY);
  const dayOfWeek = (date.getUTCDay() + 6) % 7; // 0 = poniedziałek, 6 = niedziela
  date.setUTCDate(date.getUTCDate() - dayOfWeek + 3); // czwartek tego tygodnia
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const firstThursdayDow = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstThursdayDow + 3);
  return 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * MS_PER_DAY));
}

function startOfWeekMonday(day: number): number {
  const date = new Date(day * MS_PER_DAY);
  const dow = (date.getUTCDay() + 6) % 7; // 0 = poniedziałek
  return day - dow;
}

function endOfWeekSunday(day: number): number {
  return startOfWeekMonday(day) + 6;
}

function startOfMonthDay(year: number, monthIndex: number): number {
  return Math.floor(Date.UTC(year, monthIndex, 1) / MS_PER_DAY);
}

function endOfMonthDay(year: number, monthIndex: number): number {
  return Math.floor(Date.UTC(year, monthIndex + 1, 0) / MS_PER_DAY);
}

function startOfQuarterDay(year: number, quarterIndex: number): number {
  return startOfMonthDay(year, quarterIndex * 3);
}

function endOfQuarterDay(year: number, quarterIndex: number): number {
  return endOfMonthDay(year, quarterIndex * 3 + 2);
}

// ── Zakres widocznego okna i przeliczanie współrzędnych ──────────────────────

export interface TimelineWindow {
  readonly startDay: number;
  readonly endDay: number;
  readonly startYmd: string;
  readonly endYmd: string;
  readonly totalDays: number;
  readonly totalWidth: number;
}

export function computeTimelineWindow(
  projects: readonly Pick<ProjectSummary, "startDate" | "targetDate" | "milestones">[],
  todayYmd: string,
  scale: TimelineScale,
  extraDates: readonly (string | null | undefined)[] = [],
): TimelineWindow {
  const todayDay = parseYmdToUtcDay(todayYmd);
  let minDay = todayDay;
  let maxDay = todayDay;

  const includeYmd = (ymd: string | null | undefined) => {
    if (!ymd) return;
    const day = parseYmdToUtcDay(ymd);
    if (!Number.isFinite(day)) return;
    if (day < minDay) minDay = day;
    if (day > maxDay) maxDay = day;
  };

  for (const project of projects) {
    includeYmd(project.startDate);
    includeYmd(project.targetDate);
    if (project.milestones) {
      for (const milestone of project.milestones) {
        includeYmd(milestone.targetDate);
      }
    }
  }
  for (const ymd of extraDates) {
    includeYmd(ymd);
  }

  const padding = WINDOW_PADDING_DAYS[scale];
  const paddedStart = minDay - padding.before;
  const paddedEnd = maxDay + padding.after;

  let startDay: number;
  let endDay: number;

  if (scale === "weeks") {
    startDay = startOfWeekMonday(paddedStart);
    endDay = endOfWeekSunday(paddedEnd);
  } else if (scale === "months") {
    const startDate = new Date(paddedStart * MS_PER_DAY);
    const endDate = new Date(paddedEnd * MS_PER_DAY);
    startDay = startOfMonthDay(startDate.getUTCFullYear(), startDate.getUTCMonth());
    endDay = endOfMonthDay(endDate.getUTCFullYear(), endDate.getUTCMonth());
  } else {
    const startDate = new Date(paddedStart * MS_PER_DAY);
    const endDate = new Date(paddedEnd * MS_PER_DAY);
    startDay = startOfQuarterDay(startDate.getUTCFullYear(), Math.floor(startDate.getUTCMonth() / 3));
    endDay = endOfQuarterDay(endDate.getUTCFullYear(), Math.floor(endDate.getUTCMonth() / 3));
  }

  const totalDays = endDay - startDay + 1;
  const totalWidth = totalDays * TIMELINE_PIXELS_PER_DAY[scale];

  return {
    startDay,
    endDay,
    startYmd: utcDayToYmd(startDay),
    endYmd: utcDayToYmd(endDay),
    totalDays,
    totalWidth,
  };
}

/** Zwraca współrzędną X początku dnia `ymd` na osi czasu. */
export function dateToX(ymd: string, windowStartDay: number, scale: TimelineScale): number {
  return (parseYmdToUtcDay(ymd) - windowStartDay) * TIMELINE_PIXELS_PER_DAY[scale];
}

/** Zwraca datę `YYYY-MM-DD` odpowiadającą pozycji `x` (zaokrągloną do najbliższego dnia). */
export function xToDateYmd(x: number, windowStartDay: number, scale: TimelineScale): string {
  const dayOffset = Math.round(x / TIMELINE_PIXELS_PER_DAY[scale]);
  return utcDayToYmd(windowStartDay + dayOffset);
}

/** Zamienia przesunięcie w pikselach na pełną liczbę dni przy aktualnej skali. */
export function deltaXToDays(deltaX: number, scale: TimelineScale): number {
  const days = Math.round(deltaX / TIMELINE_PIXELS_PER_DAY[scale]);
  return days === 0 ? 0 : days;
}

/** Wylicza początkowe przewinięcie poziome tak, aby dzień dzisiejszy znalazł się blisko lewej jednej trzeciej ekranu. */
export function computeTodayScrollLeft(
  todayYmd: string,
  windowStartDay: number,
  scale: TimelineScale,
  viewportWidth: number,
): number {
  const todayX = dateToX(todayYmd, windowStartDay, scale);
  return Math.max(0, Math.round(todayX - viewportWidth / 3));
}

// ── Etykiety nagłówka osi czasu ──────────────────────────────────────────────

export interface TimelineTick {
  readonly key: string;
  readonly label: string;
  readonly left: number;
  readonly width: number;
  readonly isYearBoundary: boolean;
}

export interface TimelineHeaderTicks {
  readonly primary: readonly TimelineTick[];
  readonly secondary: readonly TimelineTick[];
}

export function computeTimelineTicks(window: TimelineWindow, scale: TimelineScale): TimelineHeaderTicks {
  const pxPerDay = TIMELINE_PIXELS_PER_DAY[scale];
  const primary: TimelineTick[] = [];
  const secondary: TimelineTick[] = [];

  const startDate = new Date(window.startDay * MS_PER_DAY);
  const endDate = new Date(window.endDay * MS_PER_DAY);

  if (scale === "weeks") {
    // Górny rząd: miesiące z rokiem (przycięte do okna)
    let year = startDate.getUTCFullYear();
    let month = startDate.getUTCMonth();
    const endYear = endDate.getUTCFullYear();
    const endMonth = endDate.getUTCMonth();

    while (year < endYear || (year === endYear && month <= endMonth)) {
      const mStart = startOfMonthDay(year, month);
      const mEnd = endOfMonthDay(year, month);
      const clippedStart = Math.max(mStart, window.startDay);
      const clippedEnd = Math.min(mEnd, window.endDay);
      if (clippedStart <= clippedEnd) {
        primary.push({
          key: `month-${year}-${month + 1}`,
          label: `${POLISH_MONTH_NAMES[month]} ${year}`,
          left: (clippedStart - window.startDay) * pxPerDay,
          width: (clippedEnd - clippedStart + 1) * pxPerDay,
          isYearBoundary: month === 0 && clippedStart === mStart,
        });
      }
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
    }

    // Dolny rząd: tygodnie od poniedziałku
    let cursor = startOfWeekMonday(window.startDay);
    while (cursor <= window.endDay) {
      const weekEnd = Math.min(cursor + 6, window.endDay);
      const clippedStart = Math.max(cursor, window.startDay);
      const d = new Date(cursor * MS_PER_DAY);
      const weekNum = getIsoWeekNumber(cursor);
      const label = `T${weekNum} · ${d.getUTCDate()} ${POLISH_SHORT_MONTH_NAMES[d.getUTCMonth()]}`;
      const crossesYear =
        new Date(cursor * MS_PER_DAY).getUTCFullYear() !== new Date((cursor + 6) * MS_PER_DAY).getUTCFullYear();
      secondary.push({
        key: `week-${utcDayToYmd(cursor)}`,
        label,
        left: (clippedStart - window.startDay) * pxPerDay,
        width: (weekEnd - clippedStart + 1) * pxPerDay,
        isYearBoundary: crossesYear || (d.getUTCMonth() === 0 && d.getUTCDate() === 1),
      });
      cursor += 7;
    }

    return { primary, secondary };
  }

  // Górny rząd dla skali „Miesiące” i „Kwartały”: lata
  const startYear = startDate.getUTCFullYear();
  const endYear = endDate.getUTCFullYear();
  for (let year = startYear; year <= endYear; year += 1) {
    const yStart = startOfMonthDay(year, 0);
    const yEnd = endOfMonthDay(year, 11);
    const clippedStart = Math.max(yStart, window.startDay);
    const clippedEnd = Math.min(yEnd, window.endDay);
    if (clippedStart <= clippedEnd) {
      primary.push({
        key: `year-${year}`,
        label: String(year),
        left: (clippedStart - window.startDay) * pxPerDay,
        width: (clippedEnd - clippedStart + 1) * pxPerDay,
        isYearBoundary: clippedStart === yStart && year > startYear,
      });
    }
  }

  if (scale === "months") {
    let year = startYear;
    let month = startDate.getUTCMonth();
    const endMonth = endDate.getUTCMonth();

    while (year < endYear || (year === endYear && month <= endMonth)) {
      const mStart = startOfMonthDay(year, month);
      const mEnd = endOfMonthDay(year, month);
      const clippedStart = Math.max(mStart, window.startDay);
      const clippedEnd = Math.min(mEnd, window.endDay);
      if (clippedStart <= clippedEnd) {
        secondary.push({
          key: `month-${year}-${month + 1}`,
          label: POLISH_MONTH_NAMES[month]!,
          left: (clippedStart - window.startDay) * pxPerDay,
          width: (clippedEnd - clippedStart + 1) * pxPerDay,
          isYearBoundary: month === 0 && clippedStart === mStart && year > startYear,
        });
      }
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
    }
    return { primary, secondary };
  }

  // Skala „Kwartały”
  let year = startYear;
  let quarter = Math.floor(startDate.getUTCMonth() / 3);
  const endQuarter = Math.floor(endDate.getUTCMonth() / 3);

  while (year < endYear || (year === endYear && quarter <= endQuarter)) {
    const qStart = startOfQuarterDay(year, quarter);
    const qEnd = endOfQuarterDay(year, quarter);
    const clippedStart = Math.max(qStart, window.startDay);
    const clippedEnd = Math.min(qEnd, window.endDay);
    if (clippedStart <= clippedEnd) {
      secondary.push({
        key: `quarter-${year}-Q${quarter + 1}`,
        label: `Q${quarter + 1}`,
        left: (clippedStart - window.startDay) * pxPerDay,
        width: (clippedEnd - clippedStart + 1) * pxPerDay,
        isYearBoundary: quarter === 0 && clippedStart === qStart && year > startYear,
      });
    }
    quarter += 1;
    if (quarter > 3) {
      quarter = 0;
      year += 1;
    }
  }

  return { primary, secondary };
}

// ── Geometria pasków projektów i grupowanie ──────────────────────────────────

export type TimelineBarKind = "range" | "start-only" | "target-only";

export interface TimelineBarLayout {
  readonly kind: TimelineBarKind;
  readonly left: number;
  readonly width: number;
  readonly startYmd: string | null;
  readonly targetYmd: string | null;
}

/**
 * Wylicza położenie i szerokość paska projektu na osi czasu:
 * - obie daty: pasek od `startDate` do `targetDate` (włącznie),
 * - tylko `targetDate`: krótki znacznik w dniu docelowym,
 * - tylko `startDate`: pasek od `startDate` do dziś (lub 14 dni dla przyszłej daty startu),
 * - brak obu dat: `null` (projekt trafia do sekcji „Bez dat”).
 */
export function computeProjectBarLayout(
  project: Pick<ProjectSummary, "startDate" | "targetDate">,
  todayYmd: string,
  windowStartDay: number,
  scale: TimelineScale,
): TimelineBarLayout | null {
  const { startDate, targetDate } = project;
  const pxPerDay = TIMELINE_PIXELS_PER_DAY[scale];

  if (startDate && targetDate) {
    const startDay = parseYmdToUtcDay(startDate);
    const targetDay = Math.max(startDay, parseYmdToUtcDay(targetDate));
    return {
      kind: "range",
      left: (startDay - windowStartDay) * pxPerDay,
      width: (targetDay - startDay + 1) * pxPerDay,
      startYmd: startDate,
      targetYmd: targetDate,
    };
  }

  if (targetDate) {
    const targetDay = parseYmdToUtcDay(targetDate);
    return {
      kind: "target-only",
      left: (targetDay - windowStartDay) * pxPerDay,
      width: pxPerDay,
      startYmd: null,
      targetYmd: targetDate,
    };
  }

  if (startDate) {
    const startDay = parseYmdToUtcDay(startDate);
    const todayDay = parseYmdToUtcDay(todayYmd);
    const days = startDay <= todayDay ? todayDay - startDay + 1 : OPEN_ENDED_FUTURE_DAYS;
    return {
      kind: "start-only",
      left: (startDay - windowStartDay) * pxPerDay,
      width: days * pxPerDay,
      startYmd: startDate,
      targetYmd: null,
    };
  }

  return null;
}

export function partitionTimelineProjects<T extends Pick<ProjectSummary, "startDate" | "targetDate">>(
  projects: readonly T[],
): { readonly dated: T[]; readonly undated: T[] } {
  const dated: T[] = [];
  const undated: T[] = [];
  for (const project of projects) {
    if (project.startDate || project.targetDate) {
      dated.push(project);
    } else {
      undated.push(project);
    }
  }
  return { dated, undated };
}

// ── Przeciąganie projektów i kamieni milowych ────────────────────────────────

export type TimelineDragMode = "move" | "resize-start" | "resize-end";

export interface TimelineProjectDates {
  readonly startDate: string | null;
  readonly targetDate: string | null;
}

/**
 * Wylicza nowe daty projektu po przesunięciu o `deltaDays`:
 * - `move`: przesuwa wszystkie ustawione daty o tę samą liczbę dni,
 * - `resize-start`: zmienia tylko `startDate`, nie pozwalając przekroczyć `targetDate`,
 * - `resize-end`: zmienia tylko `targetDate`, nie pozwalając cofnąć jej przed `startDate`.
 */
export function applyProjectDrag(
  initial: TimelineProjectDates,
  mode: TimelineDragMode,
  deltaDays: number,
): TimelineProjectDates {
  const wholeDays = Math.trunc(deltaDays);
  if (wholeDays === 0) {
    return { startDate: initial.startDate, targetDate: initial.targetDate };
  }

  if (mode === "move") {
    return {
      startDate: initial.startDate ? addDaysToYmd(initial.startDate, wholeDays) : null,
      targetDate: initial.targetDate ? addDaysToYmd(initial.targetDate, wholeDays) : null,
    };
  }

  if (mode === "resize-start") {
    if (!initial.startDate) {
      return { startDate: null, targetDate: initial.targetDate };
    }
    let nextStart = addDaysToYmd(initial.startDate, wholeDays);
    if (initial.targetDate && nextStart > initial.targetDate) {
      nextStart = initial.targetDate;
    }
    return { startDate: nextStart, targetDate: initial.targetDate };
  }

  // resize-end
  if (!initial.targetDate) {
    return { startDate: initial.startDate, targetDate: null };
  }
  let nextTarget = addDaysToYmd(initial.targetDate, wholeDays);
  if (initial.startDate && nextTarget < initial.startDate) {
    nextTarget = initial.startDate;
  }
  return { startDate: initial.startDate, targetDate: nextTarget };
}

/** Wylicza nową datę kamienia milowego po przesunięciu o `deltaDays`. */
export function applyMilestoneDrag(initialTargetDate: string, deltaDays: number): string {
  return addDaysToYmd(initialTargetDate, Math.trunc(deltaDays));
}

/** Formatuje zwięzły opis zakresu dat projektu do etykiety podczas przeciągania i podpowiedzi. */
export function formatTimelineDateRange(startDate: string | null, targetDate: string | null, todayYmd: string): string {
  if (startDate && targetDate) {
    const startLabel = formatProjectDate(startDate, todayYmd);
    const targetLabel = formatProjectDate(targetDate, todayYmd);
    return startDate === targetDate ? startLabel : `${startLabel} – ${targetLabel}`;
  }
  if (startDate) {
    return `od ${formatProjectDate(startDate, todayYmd)}`;
  }
  if (targetDate) {
    return `do ${formatProjectDate(targetDate, todayYmd)}`;
  }
  return "Bez dat";
}

// ── Style pasków projektów na podstawie tokenów kolorów ──────────────────────

export interface TimelineBarColorStyle {
  readonly track: string;
  readonly progress: string;
  readonly marker: string;
  readonly diamond: string;
}

/**
 * Mapowanie tokenów kolorów na klasy pasków osi czasu bez kolorów szesnastkowych na sztywno
 * (zgodnie z ADR-0091 i paletą z `issue-ui.ts`).
 */
export const TIMELINE_BAR_COLOR_STYLES: Record<ColorToken, TimelineBarColorStyle> = {
  gray: {
    track: "border-border-primary bg-bg-tertiary/90 text-text-primary",
    progress: "bg-text-tertiary/35",
    marker: "border-border-primary bg-text-tertiary",
    diamond: "border-text-secondary bg-bg-secondary",
  },
  blue: {
    track: "border-blue-500/45 bg-blue-500/20 text-text-primary",
    progress: "bg-blue-600/45 dark:bg-blue-400/45",
    marker: "border-blue-600 bg-blue-600 dark:border-blue-400 dark:bg-blue-400",
    diamond: "border-blue-600 bg-bg-secondary dark:border-blue-400",
  },
  cyan: {
    track: "border-cyan-500/45 bg-cyan-500/20 text-text-primary",
    progress: "bg-cyan-600/45 dark:bg-cyan-400/45",
    marker: "border-cyan-600 bg-cyan-600 dark:border-cyan-400 dark:bg-cyan-400",
    diamond: "border-cyan-600 bg-bg-secondary dark:border-cyan-400",
  },
  teal: {
    track: "border-teal-500/45 bg-teal-500/20 text-text-primary",
    progress: "bg-teal-600/45 dark:bg-teal-400/45",
    marker: "border-teal-600 bg-teal-600 dark:border-teal-400 dark:bg-teal-400",
    diamond: "border-teal-600 bg-bg-secondary dark:border-teal-400",
  },
  green: {
    track: "border-success/45 bg-success/20 text-text-primary",
    progress: "bg-success/45",
    marker: "border-success bg-success",
    diamond: "border-success bg-bg-secondary",
  },
  yellow: {
    track: "border-warning/45 bg-warning/20 text-text-primary",
    progress: "bg-warning/45",
    marker: "border-warning bg-warning",
    diamond: "border-warning bg-bg-secondary",
  },
  orange: {
    track: "border-orange-500/45 bg-orange-500/20 text-text-primary",
    progress: "bg-orange-600/45 dark:bg-orange-400/45",
    marker: "border-orange-600 bg-orange-600 dark:border-orange-400 dark:bg-orange-400",
    diamond: "border-orange-600 bg-bg-secondary dark:border-orange-400",
  },
  red: {
    track: "border-danger/45 bg-danger/20 text-text-primary",
    progress: "bg-danger/45",
    marker: "border-danger bg-danger",
    diamond: "border-danger bg-bg-secondary",
  },
  pink: {
    track: "border-pink-500/45 bg-pink-500/20 text-text-primary",
    progress: "bg-pink-600/45 dark:bg-pink-400/45",
    marker: "border-pink-600 bg-pink-600 dark:border-pink-400 dark:bg-pink-400",
    diamond: "border-pink-600 bg-bg-secondary dark:border-pink-400",
  },
  purple: {
    track: "border-purple-500/45 bg-purple-500/20 text-text-primary",
    progress: "bg-purple-600/45 dark:bg-purple-400/45",
    marker: "border-purple-600 bg-purple-600 dark:border-purple-400 dark:bg-purple-400",
    diamond: "border-purple-600 bg-bg-secondary dark:border-purple-400",
  },
};

export function getTimelineBarColorStyle(color: ColorToken): TimelineBarColorStyle {
  return TIMELINE_BAR_COLOR_STYLES[color] ?? TIMELINE_BAR_COLOR_STYLES.gray;
}
