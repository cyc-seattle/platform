import { describe, expect, it } from "vitest";
import type { FeedEvent } from "../../../src/syncs/calendar-import/feed.ts";
import { type EventRow, planCalendar } from "../../../src/syncs/calendar-import/plan.ts";

const TODAY = "2027-03-01";
const NOW = "2027-03-01T10:00:00.000Z";

const feedEvent = (uid: string, fixed: Partial<FeedEvent> = {}): FeedEvent => ({
  uid,
  name: `Regatta ${uid}`,
  startsOn: "2027-06-05",
  endsOn: null,
  startTime: null,
  endTime: null,
  url: null,
  cancelled: false,
  ...fixed,
});

const row = (uid: string | null, fixed: Partial<EventRow> = {}): EventRow => ({
  id: `row-${uid}`,
  calendar_id: "cal",
  feed_uid: uid,
  name: `Regatta ${uid}`,
  starts_on: "2027-06-05",
  ends_on: null,
  start_time: null,
  end_time: null,
  event_url: null,
  archived_at: null,
  ...fixed,
});

describe("planCalendar", () => {
  it("adds an event the calendar doesn't have, on the calendar, with its feed UID and link", () => {
    const plan = planCalendar("cal", [], [feedEvent("a", { url: "https://example.org" })], TODAY, NOW);
    expect(plan.create).toEqual([
      {
        calendar_id: "cal",
        feed_uid: "a",
        name: "Regatta a",
        starts_on: "2027-06-05",
        ends_on: null,
        start_time: null,
        end_time: null,
        event_url: "https://example.org",
        archived_at: null,
      },
    ]);
    expect(plan.update).toEqual([]);
  });

  it("writes nothing for an event that hasn't changed", () => {
    expect(planCalendar("cal", [row("a")], [feedEvent("a")], TODAY, NOW)).toEqual({
      create: [],
      update: [],
      duplicates: [],
    });
  });

  it("updates only the fields the feed changed, and leaves staff's link alone", () => {
    const plan = planCalendar(
      "cal",
      [row("a", { event_url: "https://staff.example.org" })],
      [feedEvent("a", { startsOn: "2027-06-06", url: "https://feed.example.org" })],
      TODAY,
      NOW,
    );
    expect(plan.update).toEqual([{ id: "row-a", starts_on: "2027-06-06" }]);
  });

  it("marks as cancelled a future event the feed dropped, but not a past one or staff's own", () => {
    const plan = planCalendar(
      "cal",
      [row("gone"), row("past", { starts_on: "2027-02-01" }), row(null)],
      [],
      TODAY,
      NOW,
    );
    expect(plan.update).toEqual([{ id: "row-gone", archived_at: NOW }]);
  });

  it("cancels an event the feed cancels, and keeps when it was cancelled", () => {
    const plan = planCalendar(
      "cal",
      [row("a"), row("b", { archived_at: "2027-02-01T00:00:00.000Z" })],
      [feedEvent("a", { cancelled: true }), feedEvent("b", { cancelled: true })],
      TODAY,
      NOW,
    );
    expect(plan.update).toEqual([{ id: "row-a", archived_at: NOW }]);
  });

  it("brings back an event that returns to the feed", () => {
    const plan = planCalendar("cal", [row("a", { archived_at: NOW })], [feedEvent("a")], TODAY, NOW);
    expect(plan.update).toEqual([{ id: "row-a", archived_at: null }]);
  });

  it("reports two rows with one feed UID, and updates only the first", () => {
    const plan = planCalendar(
      "cal",
      [row("a"), { ...row("a"), id: "row-a-2" }],
      [feedEvent("a", { name: "Renamed" })],
      TODAY,
      NOW,
    );
    expect(plan.duplicates).toEqual(["a"]);
    expect(plan.update).toEqual([{ id: "row-a", name: "Renamed" }]);
  });
});
