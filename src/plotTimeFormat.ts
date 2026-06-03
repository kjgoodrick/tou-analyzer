const DURATION_SECOND = 1000;
const DURATION_MINUTE = DURATION_SECOND * 60;
const DURATION_HOUR = DURATION_MINUTE * 60;
const DURATION_DAY = DURATION_HOUR * 24;
const DURATION_MONTH = DURATION_DAY * 30;

type TimeIntervalName = "millisecond" | "second" | "minute" | "hour" | "day" | "month" | "year";

interface UtilityDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

interface FormatInterval {
  name: TimeIntervalName;
  maxStep?: number;
}

const FORMAT_INTERVALS: FormatInterval[] = [
  { name: "year" },
  { name: "month" },
  { name: "day", maxStep: 6 * DURATION_MONTH },
  { name: "hour", maxStep: 3 * DURATION_DAY },
  { name: "minute", maxStep: 6 * DURATION_HOUR },
  { name: "second", maxStep: 30 * DURATION_MINUTE }
];

// Adapted from Observable Plot's time tick formatter logic (ISC license).
// The interval-selection and contextual label behavior mirrors Plot, while
// date fields are read in the configured utility time zone.
export function createUtilityTimeTickFormat(timeZone: string): (value: unknown, index: number, values?: ArrayLike<unknown>) => string {
  const partsFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23"
  });
  const monthFormatter = new Intl.DateTimeFormat("en-US", { timeZone, month: "short" });
  const partsCache = new Map<number, UtilityDateParts>();
  const monthCache = new Map<number, string>();

  const parts = (date: Date): UtilityDateParts => {
    const time = date.getTime();
    const cached = partsCache.get(time);
    if (cached) return cached;
    const next: Partial<UtilityDateParts> = { millisecond: date.getUTCMilliseconds() };
    for (const part of partsFormatter.formatToParts(date)) {
      if (part.type === "year") next.year = Number(part.value);
      if (part.type === "month") next.month = Number(part.value);
      if (part.type === "day") next.day = Number(part.value);
      if (part.type === "hour") next.hour = Number(part.value);
      if (part.type === "minute") next.minute = Number(part.value);
      if (part.type === "second") next.second = Number(part.value);
    }
    const result = next as UtilityDateParts;
    partsCache.set(time, result);
    return result;
  };

  const month = (date: Date): string => {
    const p = parts(date);
    const key = p.year * 100 + p.month;
    const cached = monthCache.get(key);
    if (cached) return cached;
    const value = monthFormatter.format(date);
    monthCache.set(key, value);
    return value;
  };

  const formatters = {
    millisecond: (date: Date) => `.${pad(parts(date).millisecond, 3)}`,
    second: (date: Date) => `:${pad(parts(date).second, 2)}`,
    minute: (date: Date) => `${hour12(parts(date).hour)}:${pad(parts(date).minute, 2)}`,
    minuteSecond: (date: Date) => `:${pad(parts(date).minute, 2)}:${pad(parts(date).second, 2)}`,
    meridiem: (date: Date) => (parts(date).hour < 12 ? "AM" : "PM"),
    hour: (date: Date) => `${hour12(parts(date).hour)} ${parts(date).hour < 12 ? "AM" : "PM"}`,
    monthDay: (date: Date) => `${month(date)} ${parts(date).day}`,
    day: (date: Date) => String(parts(date).day),
    month,
    year: (date: Date) => String(parts(date).year)
  };

  return (value: unknown, index: number, values?: ArrayLike<unknown>) => {
    const date = toDate(value);
    if (!date) return String(value);
    const dates = values ? datesFromValues(values) : [date];
    const interval = inferTimeInterval(dates, parts);
    return formatTimeInterval(interval, date, index, dates, formatters);
  };
}

function inferTimeInterval(dates: Date[], parts: (date: Date) => UtilityDateParts): TimeIntervalName {
  const step = maxStep(dates);
  if (step < DURATION_SECOND) return "millisecond";
  for (const interval of FORMAT_INTERVALS) {
    if (interval.maxStep !== undefined && step > interval.maxStep) break;
    if (interval.name === "hour" && !step) break;
    if (dates.every(date => isIntervalBoundary(date, interval.name, parts))) return interval.name;
  }
  return intervalFromStep(step);
}

function formatTimeInterval(
  interval: TimeIntervalName,
  date: Date,
  index: number,
  values: Date[],
  format: {
    millisecond(date: Date): string;
    second(date: Date): string;
    minute(date: Date): string;
    minuteSecond(date: Date): string;
    meridiem(date: Date): string;
    hour(date: Date): string;
    monthDay(date: Date): string;
    day(date: Date): string;
    month(date: Date): string;
    year(date: Date): string;
  }
): string {
  switch (interval) {
    case "millisecond":
      return conditional(format.millisecond, format.minuteSecond, date, index, values);
    case "second":
      return conditional(format.second, format.minute, date, index, values);
    case "minute":
      return conditional(format.minute, format.meridiem, date, index, values);
    case "hour":
      return conditional(format.hour, format.monthDay, date, index, values);
    case "day":
      return conditional(format.day, format.month, date, index, values);
    case "month":
      return conditional(format.month, format.year, date, index, values);
    case "year":
      return format.year(date);
  }
}

function conditional(
  format1: (date: Date) => string,
  format2: (date: Date) => string,
  date: Date,
  index: number,
  values: Date[]
): string {
  const f1 = format1(date);
  const f2 = format2(date);
  const order = orderOf(values);
  const comparisonIndex = order == null ? NaN : index - order;
  const comparison = values[comparisonIndex];
  return index !== comparisonIndex && comparison !== undefined && f2 === format2(comparison)
    ? f1
    : `${f1}\n${f2}`;
}

function isIntervalBoundary(date: Date, interval: TimeIntervalName, parts: (date: Date) => UtilityDateParts): boolean {
  const p = parts(date);
  if (interval === "year" && p.month !== 1) return false;
  if ((interval === "year" || interval === "month") && p.day !== 1) return false;
  if ((interval === "year" || interval === "month" || interval === "day") && p.hour !== 0) return false;
  if (interval !== "second" && interval !== "minute" && p.minute !== 0) return false;
  if (interval !== "second" && p.second !== 0) return false;
  return p.millisecond === 0;
}

function datesFromValues(values: ArrayLike<unknown>): Date[] {
  const dates: Date[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const date = toDate(values[index]);
    if (date) dates.push(date);
  }
  return dates.length ? dates : [new Date(NaN)];
}

function toDate(value: unknown): Date | null {
  const date = value instanceof Date
    ? value
    : typeof value === "number"
      ? new Date(value)
      : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function maxStep(values: Date[]): number {
  let max = 0;
  for (let index = 1; index < values.length; index += 1) {
    max = Math.max(max, Math.abs(values[index].getTime() - values[index - 1].getTime()));
  }
  return max;
}

function intervalFromStep(step: number): TimeIntervalName {
  if (step >= DURATION_MONTH) return "month";
  if (step >= DURATION_DAY) return "day";
  if (step >= DURATION_HOUR) return "hour";
  if (step >= DURATION_MINUTE) return "minute";
  if (step >= DURATION_SECOND) return "second";
  return "millisecond";
}

function orderOf(values: Date[]): number | undefined {
  if (!values.length) return undefined;
  const first = values[0].getTime();
  const last = values[values.length - 1].getTime();
  return first > last ? -1 : first < last ? 1 : 0;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function hour12(hour: number): number {
  if (hour === 0) return 12;
  return hour > 12 ? hour - 12 : hour;
}
