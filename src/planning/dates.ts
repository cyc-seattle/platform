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
