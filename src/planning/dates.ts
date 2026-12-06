import type { DateString, TimeString } from "./types.ts";

function toUtc(date: DateString): Date {
  return new Date(`${date}T00:00:00Z`);
}

/** ISO weekday, 1 = Monday. */
export function isoWeekday(date: DateString): number {
  const day = toUtc(date).getUTCDay();
  return day === 0 ? 7 : day;
}

const day = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** A date as a person says it: "July 13". */
export function dayOf(date: DateString): string {
  return day.format(toUtc(date));
}

export function minutesOf(time: TimeString): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });

/** The date after `date`. */
export function nextDay(date: DateString): DateString {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10) as DateString;
}

/** A run of days as a person says it: "Mon July 5", "Mon-Fri July 5-9", or "Mon-Fri June 28-July 2". */
export function daysOf(first: DateString, last: DateString): string {
  const [a, b] = [toUtc(first), toUtc(last)];
  if (first === last) return `${weekday.format(a)} ${dayOf(first)}`;
  const end = month.format(a) === month.format(b) ? String(b.getUTCDate()) : dayOf(last);
  return `${weekday.format(a)}-${weekday.format(b)} ${dayOf(first)}-${end}`;
}

/** Minutes after midnight as a person says them: "9:00 am", "4:30 pm". */
export function timeOf(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = String(minutes % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "am" : "pm"}`;
}

/** A span of a day: "9:00 am-4:00 pm", or "all day" when it has no times. */
export function timesOf(start: number | null, end: number | null): string {
  return start === null || end === null ? "all day" : `${timeOf(start)}-${timeOf(end)}`;
}
