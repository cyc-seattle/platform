import { expect } from "vitest";
import { describeAccessFeature, expectRefusal, onEachScenario, parameter, Step } from "./steps/index.ts";
import { admin, adminCreate, created, itemPath, newRow, runRows, type Row } from "./steps/rows.ts";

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

describeAccessFeature("calendar.feature");
