/** Asia/Seoul date helpers. Calendar dates are always YYYY-MM-DD in Seoul. */

const SEOUL = "Asia/Seoul";

function partsInSeoul(date: Date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: SEOUL,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

export function todaySeoul(): string {
  const { year, month, day } = partsInSeoul();
  return formatYmd(year, month, day);
}

/** Asia/Seoul civil YYYY-MM-DD for an absolute instant (ISO string or Date). */
export function seoulYmdFromInstant(instant: string | Date): string {
  const d = typeof instant === "string" ? new Date(instant) : instant;
  const { year, month, day } = partsInSeoul(
    Number.isNaN(d.getTime()) ? new Date() : d,
  );
  return formatYmd(year, month, day);
}

/**
 * Light earned when the row was first created on the QT calendar day (KST).
 * `null` when `createdAt` is missing (local draft / pre-hydrate).
 */
export function earnsLightFromCreatedAt(
  createdAt: string | null | undefined,
  entryDate: string,
): boolean | null {
  if (!createdAt) return null;
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return null;
  return seoulYmdFromInstant(d) === entryDate;
}

/**
 * Resolve earn flag on save: cloud `created_at` wins; else sticky local;
 * else first completion = same Seoul day.
 */
export function resolveEarnsLightOnSave(opts: {
  entryDate: string;
  wasComplete: boolean;
  previouslyNoLight: boolean;
  cloudCreatedAt?: string | null;
  today?: string;
}): boolean {
  const fromCloud = earnsLightFromCreatedAt(
    opts.cloudCreatedAt,
    opts.entryDate,
  );
  if (fromCloud !== null) return fromCloud;
  if (opts.wasComplete) return !opts.previouslyNoLight;
  return opts.entryDate === (opts.today ?? todaySeoul());
}

export function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseYmd(ymd: string): {
  year: number;
  month: number;
  day: number;
} {
  const [y, m, d] = ymd.split("-").map(Number);
  return { year: y, month: m, day: d };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Monday=0 … Sunday=6 for calendar grids starting on Monday. */
export function weekdayIndexMonFirst(ymd: string): number {
  const probe = new Date(`${ymd}T12:00:00+09:00`);
  const seoulDow = probe.getUTCDay(); // 0=Sun … 6=Sat
  return seoulDow === 0 ? 6 : seoulDow - 1;
}

/** Mon→Sun dates for the Seoul week containing `ymd` (7 days). */
export function weekDatesMonFirst(ymd: string = todaySeoul()): string[] {
  const offset = weekdayIndexMonFirst(ymd);
  const { year, month, day } = parseYmd(ymd);
  const monday = new Date(Date.UTC(year, month - 1, day - offset));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setUTCDate(monday.getUTCDate() + i);
    return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  });
}

/** Sun→Sat dates for the Seoul week containing `ymd` (7 days). */
export function weekDatesSunFirst(ymd: string = todaySeoul()): string[] {
  const offset = weekdaySunFirst(ymd);
  const { year, month, day } = parseYmd(ymd);
  const sunday = new Date(Date.UTC(year, month - 1, day - offset));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(sunday);
    d.setUTCDate(sunday.getUTCDate() + i);
    return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  });
}

export function addMonths(yearMonth: string, delta: number): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Shift a Seoul civil YYYY-MM-DD by `delta` days (can cross months). */
export function addDays(ymd: string, delta: number): string {
  const { year, month, day } = parseYmd(ymd);
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function yearMonthOf(ymd: string): string {
  return ymd.slice(0, 7);
}

export function currentYearMonth(): string {
  return yearMonthOf(todaySeoul());
}

/** 14기 term start (Asia/Seoul civil date). Cumulative 「14기 누적」 from this day. */
export const TERM_14_START = "2026-11-15";
/** First calendar month of 14기 (YYYY-MM). Ranking / term month nav min. */
export const TERM_14_START_YM = yearMonthOf(TERM_14_START);
export const TERM_14_LABEL = "14기";

/** Inclusive civil dates from `start` through `today` (empty if today is before start). */
export function termScopeDays(
  start: string = TERM_14_START,
  today: string = todaySeoul(),
): string[] {
  if (today < start) return [];
  const days: string[] = [];
  let d = start;
  while (d <= today) {
    days.push(d);
    d = addDays(d, 1);
  }
  return days;
}

export function listDatesInMonth(year: number, month: number): string[] {
  const n = daysInMonth(year, month);
  return Array.from({ length: n }, (_, i) => formatYmd(year, month, i + 1));
}

/** Days used for ranking: full past months; current month through today. */
export function rankingScopeDays(
  yearMonth: string,
  today = todaySeoul(),
): string[] {
  const [y, m] = yearMonth.split("-").map(Number);
  const all = listDatesInMonth(y, m);
  const current = currentYearMonth();
  if (yearMonth < current) return all;
  if (yearMonth > current) return [];
  return all.filter((d) => d <= today);
}

export function formatDisplayDate(ymd: string): string {
  const { year, month, day } = parseYmd(ymd);
  const probe = new Date(`${ymd}T12:00:00+09:00`);
  const weekday = new Intl.DateTimeFormat("ko-KR", {
    timeZone: SEOUL,
    weekday: "long",
  }).format(probe);
  return `${year}년 ${month}월 ${day}일 ${weekday}`;
}

export function formatMonthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  return `${y}년 ${m}월`;
}

/** Month-only label, e.g. "11월". */
export function formatMonthOnly(yearMonth: string): string {
  const [, m] = yearMonth.split("-").map(Number);
  return `${m}월`;
}

/** Sunday=0 … Saturday=6 for Seoul civil date. */
export function weekdaySunFirst(ymd: string): number {
  return new Date(`${ymd}T12:00:00+09:00`).getUTCDay();
}

export function isFutureDate(ymd: string, today = todaySeoul()): boolean {
  return ymd > today;
}

/** Mon-first week ordinal in a calendar year (week containing Jan 1 = 1). */
export function yearWeekProgress(ymd: string = todaySeoul()): {
  year: number;
  weeksStarted: number;
  currentWeek: number;
} {
  const { year } = parseYmd(ymd);
  const jan1 = formatYmd(year, 1, 1);
  const offsetFromMon = weekdayIndexMonFirst(jan1); // days since Monday
  const weekStart = new Date(`${jan1}T12:00:00+09:00`);
  weekStart.setUTCDate(weekStart.getUTCDate() - offsetFromMon);
  const cursor = new Date(`${ymd}T12:00:00+09:00`);
  const days = Math.round(
    (cursor.getTime() - weekStart.getTime()) / 86_400_000,
  );
  const week = Math.floor(days / 7) + 1;
  return { year, weeksStarted: week, currentWeek: week };
}
