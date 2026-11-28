import type { FeedEvent } from "./feed.ts";

/** The fields of an `events` row the import reads and writes. */
export interface EventRow {
  id: string;
  calendar_id: string;
  feed_uid: string | null;
  name: string;
  starts_on: string;
  ends_on: string | null;
  start_time: string | null;
  end_time: string | null;
  event_url: string | null;
  archived_at: string | null;
}

/** The fields a feed sets on an event it already has. Its links, venue, boat classes and note are staff's. */
type FeedFields = Pick<EventRow, "name" | "starts_on" | "ends_on" | "start_time" | "end_time" | "archived_at">;

export interface CalendarPlan {
  create: Omit<EventRow, "id">[];
  update: (Partial<EventRow> & { id: string })[];
  /** Feed UIDs that more than one of the calendar's rows hold. The import updates only the first. */
  duplicates: string[];
}

/** Directus returns a time as `HH:MM:SS`, so a feed's is compared as one. */
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/**
 * What to write so `existing`, one calendar's events, matches its feed: new events added, changed
 * ones updated, and its future events the feed no longer has marked as cancelled. An event that
 * comes back in the feed is no longer cancelled. Events that start before `today` aren't touched.
 */
export function planCalendar(
  calendarId: string,
  existing: EventRow[],
  feed: FeedEvent[],
  today: string,
  now: string,
): CalendarPlan {
  const byUid = new Map<string, EventRow>();
  const duplicates: string[] = [];
  for (const row of existing) {
    if (row.feed_uid === null) continue;
    if (byUid.has(row.feed_uid)) duplicates.push(row.feed_uid);
    else byUid.set(row.feed_uid, row);
  }

  const plan: CalendarPlan = { create: [], update: [], duplicates };
  const seen = new Set<string>();
  for (const event of feed) {
    // A feed that repeats a UID keeps its first.
    if (seen.has(event.uid)) continue;
    seen.add(event.uid);
    const row = byUid.get(event.uid);
    const fields: FeedFields = {
      name: event.name,
      starts_on: event.startsOn,
      ends_on: event.endsOn,
      start_time: event.startTime,
      end_time: event.endTime,
      archived_at: event.cancelled ? (row?.archived_at ?? now) : null,
    };
    if (row === undefined) {
      plan.create.push({ calendar_id: calendarId, feed_uid: event.uid, event_url: event.url, ...fields });
      continue;
    }
    const changed = Object.fromEntries(
      Object.entries(fields).filter(([field, value]) => !same(row[field as keyof FeedFields], value)),
    );
    if (Object.keys(changed).length > 0) plan.update.push({ id: row.id, ...changed });
  }

  for (const [uid, row] of byUid) {
    if (!seen.has(uid) && row.starts_on >= today && row.archived_at === null) {
      plan.update.push({ id: row.id, archived_at: now });
    }
  }
  return plan;
}
