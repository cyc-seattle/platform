import ICAL from "ical.js";

/** CSC's time zone. A feed's times are turned into dates and times here, as staff read them. */
export const CLUB_TIME_ZONE = "America/Los_Angeles";

/** One event, or one occurrence of a recurring event, as a feed gives it. */
export interface FeedEvent {
  /** The event's UID, and the occurrence's start for a recurring one, so each occurrence is its own row. */
  uid: string;
  name: string;
  /** `YYYY-MM-DD`. */
  startsOn: string;
  /** Null for a one-day event. */
  endsOn: string | null;
  /** `HH:MM:SS`, or null for an all-day event. */
  startTime: string | null;
  endTime: string | null;
  url: string | null;
  cancelled: boolean;
}

export interface FeedWindow {
  /** The first day to import, `YYYY-MM-DD`. Events that end before it are left out. */
  from: string;
  /** The last day to import, `YYYY-MM-DD`. Occurrences of a recurring event stop here. */
  until: string;
}

const UNTITLED = "Untitled event";

/** The most events one feed may give in the window, so a runaway recurrence fails its calendar, not the run. */
export const MAX_EVENTS = 2_000;

/** A time's date and wall-clock time in the club's zone. A floating time is already wall-clock. */
function local(time: ICAL.Time): { date: string; time: string } {
  if (time.zone === ICAL.Timezone.localTimezone) {
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      date: `${time.year}-${pad(time.month)}-${pad(time.day)}`,
      time: `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`,
    };
  }
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: CLUB_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(time.toJSDate())
      .map(({ type, value }) => [type, value]),
  );
  const { year, month, day, hour, minute, second } = parts;
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}:${second}` };
}

/** An all-day date, `YYYY-MM-DD`. */
const day = (time: ICAL.Time) => time.toString().slice(0, 10);

/** The day before `date`. An all-day event's DTEND is the day after its last. */
function dayBefore(time: ICAL.Time): string {
  const previous = time.clone();
  previous.adjust(-1, 0, 0, 0);
  return day(previous);
}

function toFeedEvent(
  uid: string,
  event: ICAL.Event,
  start: ICAL.Time,
  end: ICAL.Time | null,
  cancelled: boolean,
): FeedEvent {
  const url = event.component.getFirstPropertyValue("url");
  const common = {
    uid,
    name: event.summary?.trim() || UNTITLED,
    url: typeof url === "string" && url.startsWith("https://") ? url : null,
    cancelled,
  };
  if (start.isDate) {
    const last = end && end.compare(start) > 0 ? dayBefore(end) : day(start);
    const startsOn = day(start);
    return { ...common, startsOn, endsOn: last === startsOn ? null : last, startTime: null, endTime: null };
  }
  const from = local(start);
  const to = local(end ?? start);
  return {
    ...common,
    startsOn: from.date,
    endsOn: to.date === from.date ? null : to.date,
    startTime: from.time,
    endTime: to.time,
  };
}

const isCancelled = (event: ICAL.Event) =>
  String(event.component.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED";

/**
 * The events in an iCal feed that fall in `window`. A recurring event becomes one event per
 * occurrence, with the feed's changes to single occurrences applied.
 */
export function parseFeed(text: string, window: FeedWindow): FeedEvent[] {
  // ical.js keeps time zones in one global registry, so each feed's are cleared after it, and no feed
  // reads another's.
  ICAL.TimezoneService.reset();
  try {
    return parseEvents(text, window);
  } finally {
    ICAL.TimezoneService.reset();
  }
}

function parseEvents(text: string, window: FeedWindow): FeedEvent[] {
  const calendar = new ICAL.Component(ICAL.parse(text));
  // So a TZID names the zone the feed defines, not a floating time.
  for (const zone of calendar.getAllSubcomponents("vtimezone")) {
    ICAL.TimezoneService.register(zone);
  }

  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const component of calendar.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
    if (!event.uid || !event.startDate) continue;
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const exception of exceptions) {
    const master = masters.get(exception.uid);
    if (master) master.relateException(exception);
  }

  const until = ICAL.Time.fromDateString(window.until);
  const inWindow = (event: FeedEvent) =>
    (event.endsOn ?? event.startsOn) >= window.from && event.startsOn <= window.until;
  const events: FeedEvent[] = [];
  const add = (event: FeedEvent) => {
    if (!inWindow(event)) return;
    if (events.length >= MAX_EVENTS) throw new Error(`The feed has more than ${MAX_EVENTS} events in the window.`);
    events.push(event);
  };
  for (const [uid, event] of masters) {
    if (!event.isRecurring()) {
      add(toFeedEvent(uid, event, event.startDate, event.endDate, isCancelled(event)));
      continue;
    }
    const iterator = event.iterator();
    for (let next = iterator.next(); next && next.compare(until) <= 0; next = iterator.next()) {
      const details = event.getOccurrenceDetails(next);
      const occurrence = toFeedEvent(
        `${uid}/${details.recurrenceId.toString()}`,
        details.item,
        details.startDate,
        details.endDate,
        isCancelled(event) || isCancelled(details.item),
      );
      if (occurrence.startsOn > window.until) break;
      add(occurrence);
    }
  }
  return events;
}
