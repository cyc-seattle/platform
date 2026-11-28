import { describe, expect, it } from "vitest";
import { parseFeed } from "../../../src/syncs/calendar-import/feed.ts";

const window = { from: "2027-01-01", until: "2027-12-31" };

const PACIFIC = `BEGIN:VTIMEZONE
TZID:America/Los_Angeles
BEGIN:DAYLIGHT
TZOFFSETFROM:-0800
TZOFFSETTO:-0700
TZNAME:PDT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0700
TZOFFSETTO:-0800
TZNAME:PST
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
END:STANDARD
END:VTIMEZONE`;

const feed = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", PACIFIC, ...events, "END:VCALENDAR"].join("\r\n");

describe("parseFeed", () => {
  it("reads an all-day event's last day as the day before its DTEND", () => {
    const [event] = parseFeed(
      feed(
        "BEGIN:VEVENT\nUID:regatta\nSUMMARY:Turkey Bowl\nDTSTART;VALUE=DATE:20270605\nDTEND;VALUE=DATE:20270607\nURL:https://example.org/turkey\nEND:VEVENT",
      ),
      window,
    );
    expect(event).toEqual({
      uid: "regatta",
      name: "Turkey Bowl",
      startsOn: "2027-06-05",
      endsOn: "2027-06-06",
      startTime: null,
      endTime: null,
      url: "https://example.org/turkey",
      cancelled: false,
    });
  });

  it("leaves a one-day all-day event's last day empty", () => {
    const [event] = parseFeed(
      feed(
        "BEGIN:VEVENT\nUID:holiday\nSUMMARY:Juneteenth\nDTSTART;VALUE=DATE:20270618\nDTEND;VALUE=DATE:20270619\nEND:VEVENT",
      ),
      window,
    );
    expect(event).toMatchObject({ startsOn: "2027-06-18", endsOn: null, startTime: null, endTime: null });
  });

  it("turns a timed event into Seattle's date and time", () => {
    const [utc, zoned] = parseFeed(
      feed(
        "BEGIN:VEVENT\nUID:utc\nSUMMARY:Clinic\nDTSTART:20270701T160000Z\nDTEND:20270701T190000Z\nEND:VEVENT",
        "BEGIN:VEVENT\nUID:zoned\nSUMMARY:Night race\nDTSTART;TZID=America/Los_Angeles:20270701T230000\nDTEND;TZID=America/Los_Angeles:20270702T010000\nEND:VEVENT",
      ),
      window,
    );
    expect(utc).toMatchObject({ startsOn: "2027-07-01", endsOn: null, startTime: "09:00:00", endTime: "12:00:00" });
    expect(zoned).toMatchObject({
      startsOn: "2027-07-01",
      endsOn: "2027-07-02",
      startTime: "23:00:00",
      endTime: "01:00:00",
    });
  });

  it("makes each occurrence of a recurring event its own event, with the feed's change to one", () => {
    const events = parseFeed(
      feed(
        "BEGIN:VEVENT\nUID:series\nSUMMARY:Frostbite\nDTSTART;VALUE=DATE:20270102\nRRULE:FREQ=WEEKLY;COUNT=3\nEND:VEVENT",
        "BEGIN:VEVENT\nUID:series\nRECURRENCE-ID;VALUE=DATE:20270109\nSUMMARY:Frostbite (moved)\nDTSTART;VALUE=DATE:20270110\nEND:VEVENT",
      ),
      window,
    );
    expect(events.map(({ uid, name, startsOn }) => [uid, name, startsOn])).toEqual([
      ["series/2027-01-02", "Frostbite", "2027-01-02"],
      ["series/2027-01-09", "Frostbite (moved)", "2027-01-10"],
      ["series/2027-01-16", "Frostbite", "2027-01-16"],
    ]);
  });

  it("stops a recurring event at the end of the window", () => {
    const events = parseFeed(
      feed("BEGIN:VEVENT\nUID:forever\nSUMMARY:Monthly\nDTSTART;VALUE=DATE:20261215\nRRULE:FREQ=MONTHLY\nEND:VEVENT"),
      window,
    );
    expect(events.map(({ startsOn }) => startsOn)).toEqual([
      "2027-01-15",
      "2027-02-15",
      "2027-03-15",
      "2027-04-15",
      "2027-05-15",
      "2027-06-15",
      "2027-07-15",
      "2027-08-15",
      "2027-09-15",
      "2027-10-15",
      "2027-11-15",
      "2027-12-15",
    ]);
  });

  it("marks a cancelled event, and leaves out one that's over, and a link that isn't https", () => {
    const events = parseFeed(
      feed(
        "BEGIN:VEVENT\nUID:past\nSUMMARY:Last year\nDTSTART;VALUE=DATE:20261201\nEND:VEVENT",
        "BEGIN:VEVENT\nUID:off\nSUMMARY:Called off\nSTATUS:CANCELLED\nURL:http://example.org\nDTSTART;VALUE=DATE:20270301\nEND:VEVENT",
      ),
      window,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ uid: "off", cancelled: true, url: null });
  });

  it("names an event with no summary", () => {
    const [event] = parseFeed(feed("BEGIN:VEVENT\nUID:blank\nDTSTART;VALUE=DATE:20270301\nEND:VEVENT"), window);
    expect(event?.name).toBe("Untitled event");
  });
});
