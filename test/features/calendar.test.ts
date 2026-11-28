import { expect } from "vitest";
import { describeAccessFeature, expectRefusal, onEachScenario, parameter, Step } from "./steps/index.ts";
import { admin, adminCreate, created, itemPath, key, newRow, runRows, type Row } from "./steps/rows.ts";
import { runCalendarImport } from "./syncs.ts";
import { localTarget } from "./target.ts";

// The data model's rules hold for everyone, so an admin checks them.

/** An event's details, in calendar.feature's words. */
const DETAILS: Record<string, string> = { calendar: "calendar_id", name: "name", "first day": "starts_on" };
parameter("eventDetail", Object.keys(DETAILS));

let calendarId: string | undefined;
let target: { collection: string; id: string } | undefined;
let eventId: string | undefined;
let boatClassId: string | undefined;
onEachScenario(() => {
  calendarId = undefined;
  target = undefined;
  eventId = undefined;
  boatClassId = undefined;
});

Step("an admin adds a calendar with no organization", async () => {
  await runRows();
  calendarId = (await adminCreate("calendars", await newRow("calendars", { organization_id: null }))).id;
});
Step("the calendar is kept", async () => {
  const calendar = await (await admin()).ok("GET", itemPath("calendars", calendarId));
  expect(calendar.organization_id).toBeNull();
});

Step("an admin adds an event with no {eventDetail}", async (_, detail: string) => {
  await runRows();
  const data: Row = { ...(await newRow("events")), [DETAILS[detail]!]: null };
  const { status } = await (await admin()).request("POST", "/items/events", data);
  if (status < 300) {
    created.push({ collection: "events", id: data["id"] });
  }
  expectRefusal(() => {
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
  });
});

const event = async (fixed: Row = {}) => (await adminCreate("events", await newRow("events", fixed))).id;
const calendar = async (fixed: Row = {}) => (await adminCreate("calendars", await newRow("calendars", fixed))).id;

/** Each thing in use, made with what uses it, so it's this scenario's own. */
const IN_USE: Record<string, () => Promise<{ collection: string; id: string }>> = {
  "a calendar with an event on it": async () => {
    const id = await calendar();
    await event({ calendar_id: id });
    return { collection: "calendars", id };
  },
  "an organization with a calendar": async () => {
    const id = (
      await adminCreate(
        "organizations",
        await newRow("organizations", { kind: "yacht_club", fiscal_year_start_month: null }),
      )
    ).id;
    await calendar({ organization_id: id });
    return { collection: "organizations", id };
  },
  "a venue an event is sailed at": async () => {
    const id = (await adminCreate("venues", await newRow("venues"))).id;
    await event({ venue_id: id });
    return { collection: "venues", id };
  },
};
parameter("inUse", Object.keys(IN_USE));

Step("{inUse}", async (_, thing: string) => {
  await runRows();
  target = await IN_USE[thing]!();
});
// Directus answers a delete its foreign key refuses with a 500, so the read after it is the check.
Step("an admin deletes it", async () => {
  const { status } = await (await admin()).request("DELETE", itemPath(target!.collection, target!.id));
  expectRefusal(() => expect(status).toBeGreaterThanOrEqual(400));
});
Step("it's still there", async () => {
  await (await admin()).ok("GET", itemPath(target!.collection, target!.id));
});

Step("an event for a boat class", async () => {
  await runRows();
  boatClassId = (await adminCreate("boat_classes", await newRow("boat_classes"))).id;
  eventId = await event();
  await adminCreate(
    "event_boat_classes",
    await newRow("event_boat_classes", { event_id: eventId, boat_class_id: boatClassId }),
  );
});
Step("an admin deletes the event", async () => {
  const { status } = await (await admin()).request("DELETE", itemPath("events", eventId));
  expect(status).toBe(204);
});
// Directus answers a read of a missing row with a 403, as it does a forbidden one.
Step("the event is gone", async () => {
  const { status } = await (await admin()).request("GET", itemPath("events", eventId));
  expect(status).toBe(403);
});
Step("the boat class is still in the catalog", async () => {
  await (await admin()).ok("GET", itemPath("boat_classes", boatClassId));
});

/** The regatta a scenario's feed has, by its feed UID, or none once the feed drops it. */
let feed: { calendarId: string; uid: string; startsOn: string } | undefined;
let regattaInFeed = true;
onEachScenario(() => {
  feed = undefined;
  regattaInFeed = true;
});

const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const icalDate = (date: string) => date.replaceAll("-", "");

function feedText(): string {
  const event = feed!;
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//cyc-seattle//calendar.feature//EN"];
  if (regattaInFeed) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      "SUMMARY:Turkey Bowl",
      `DTSTART;VALUE=DATE:${icalDate(event.startsOn)}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

/** The scenario's regatta, as the calendar has it. */
async function regatta(): Promise<Row & { id: string }> {
  const rows: (Row & { id: string })[] = await (
    await admin()
  ).ok(
    "GET",
    `/items/events?filter[calendar_id][_eq]=${feed!.calendarId}&filter[feed_uid][_eq]=${encodeURIComponent(feed!.uid)}`,
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

Step("a calendar with a feed that has a regatta in it", async () => {
  await runRows();
  const calendarId = await calendar({ feed_url: `https://example.test/${key("feed")}.ics` });
  feed = { calendarId, uid: `${key("regatta")}@example.test`, startsOn: daysFromNow(30) };
});
async function imported(): Promise<void> {
  await runCalendarImport(feed!.calendarId, feedText());
  const { id } = await regatta();
  if (!created.some((row) => row.collection === "events" && row.id === id)) created.push({ collection: "events", id });
}
// A scenario can't repeat a step's text, so the second import has its own.
Step("the calendar's feed is imported", imported);
Step("the calendar's feed is imported again", imported);
Step("the regatta is on the calendar", async () => {
  expect(await regatta()).toMatchObject({ name: "Turkey Bowl", starts_on: feed!.startsOn, archived_at: null });
});
Step("staff add a note to the regatta", async () => {
  await (await admin()).ok("PATCH", itemPath("events", (await regatta()).id), { note: "CSC sends two coaches." });
});
Step("the feed moves the regatta a day later", () => {
  feed!.startsOn = daysFromNow(31);
});
Step("the regatta is on its new day", async () => {
  expect((await regatta())["starts_on"]).toBe(feed!.startsOn);
});
Step("it still has staff's note", async () => {
  expect((await regatta())["note"]).toBe("CSC sends two coaches.");
});
Step("the feed no longer has the regatta", () => {
  regattaInFeed = false;
});
Step("the regatta is still on the calendar, marked as cancelled", async () => {
  expect((await regatta())["archived_at"]).not.toBeNull();
});

let shown: { calendarId: string; eventId: string } | undefined;
onEachScenario(() => {
  shown = undefined;
});

/** A GET with no token, as someone who isn't signed in. */
async function anonymous(path: string): Promise<{ status: number; body: { data?: unknown } }> {
  const res = await fetch(`${localTarget().directus.url}${path}`);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { data?: unknown } };
}

async function aCalendar(fixed: Row): Promise<void> {
  await runRows();
  const calendarId = await calendar(fixed);
  shown = { calendarId, eventId: await event({ calendar_id: calendarId }) };
}
Step("a calendar with a regatta on it", () => aCalendar({}));
Step("an archived calendar with a regatta on it", () => aCalendar({ archived_at: new Date().toISOString() }));
Step("someone who isn't signed in can see the calendar and its regatta", async () => {
  const { status, body } = await anonymous(`${itemPath("events", shown!.eventId)}?fields=id,name,calendar_id.name`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toMatchObject({ id: shown!.eventId, calendar_id: { name: expect.any(String) } });
});
Step("someone who isn't signed in can't see the calendar or its regatta", async () => {
  for (const [collection, id] of [
    ["calendars", shown!.calendarId],
    ["events", shown!.eventId],
  ] as const) {
    const { status, body } = await anonymous(`/items/${collection}?fields=id&filter[id][_eq]=${id}`);
    if (status !== 403) expect(body.data).toEqual([]);
  }
});
Step("a regatta from a calendar's feed", async () => {
  await runRows();
  eventId = await event({ feed_uid: `regatta-${key("uid")}@example.test` });
});
Step("someone who isn't signed in can't see where it came from in the feed", async () => {
  const { status } = await anonymous(`${itemPath("events", eventId)}?fields=feed_uid`);
  expect(status).toBe(403);
});

describeAccessFeature("calendar.feature");
