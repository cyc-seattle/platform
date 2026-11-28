import winston from "winston";
import { type DirectusClient, httpFetch } from "../runtime/index.ts";
import { CLUB_TIME_ZONE, parseFeed } from "./feed.ts";
import { type EventRow, planCalendar } from "./plan.ts";

/** How far ahead a recurring event's occurrences are imported. */
export const MONTHS_AHEAD = 18;

const EVENT_FIELDS = [
  "id",
  "calendar_id",
  "feed_uid",
  "name",
  "starts_on",
  "ends_on",
  "start_time",
  "end_time",
  "event_url",
  "archived_at",
];

interface CalendarRow {
  id: string;
  name: string;
  feed_url: string;
}

/** Fetches a feed's text. A test passes its own. */
export type FetchFeed = (url: string) => Promise<string>;

export const fetchFeed: FetchFeed = async (url) => {
  const res = await httpFetch(url, { headers: { Accept: "text/calendar" } });
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
};

export interface ImportOptions {
  directus: DirectusClient;
  now: Date;
  fetch?: FetchFeed;
  /** Import only this calendar. */
  calendarId?: string;
}

export interface ImportResult {
  calendars: number;
  failed: string[];
  created: number;
  updated: number;
}

/** `date` as `YYYY-MM-DD` in the club's zone. */
function clubDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CLUB_TIME_ZONE }).format(date);
}

function monthsLater(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1 + months, day)).toISOString().slice(0, 10);
}

/** Imports each calendar's iCal feed into its events. One calendar's failure doesn't stop the rest. */
export async function importCalendars({
  directus,
  now,
  fetch = fetchFeed,
  calendarId,
}: ImportOptions): Promise<ImportResult> {
  const calendars = await directus.readItems<CalendarRow>("calendars", {
    filter: {
      feed_url: { _nnull: true },
      archived_at: { _null: true },
      ...(calendarId !== undefined && { id: { _eq: calendarId } }),
    },
    fields: ["id", "name", "feed_url"],
    limit: -1,
  });
  const today = clubDate(now);
  const window = { from: today, until: monthsLater(today, MONTHS_AHEAD) };
  const result: ImportResult = { calendars: calendars.length, failed: [], created: 0, updated: 0 };

  for (const calendar of calendars) {
    try {
      const feed = parseFeed(await fetch(calendar.feed_url), window);
      const existing = await directus.readItems<EventRow>("events", {
        filter: { calendar_id: { _eq: calendar.id }, feed_uid: { _nnull: true } },
        fields: EVENT_FIELDS,
        sort: ["starts_on"],
        limit: -1,
      });
      const plan = planCalendar(calendar.id, existing, feed, today, now.toISOString());
      if (plan.duplicates.length > 0) {
        winston.warn("Events share a feed UID; only the first is updated", {
          calendar: calendar.name,
          uids: plan.duplicates,
        });
      }
      if (plan.create.length > 0) await directus.createItems("events", plan.create);
      if (plan.update.length > 0) await directus.updateItems<EventRow>("events", plan.update);
      result.created += plan.create.length;
      result.updated += plan.update.length;
      winston.info("Imported a calendar", {
        calendar: calendar.name,
        events: feed.length,
        created: plan.create.length,
        updated: plan.update.length,
      });
    } catch (error) {
      result.failed.push(calendar.id);
      winston.error("Couldn't import a calendar", {
        calendar: calendar.name,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
      });
    }
  }
  return result;
}
