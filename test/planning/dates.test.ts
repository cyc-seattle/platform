import { describe, expect, it } from "vitest";
import { daysOf, isoWeekday, nextDay, timesOf } from "../../src/planning/dates.ts";

describe("dates", () => {
  it("numbers weekdays from Monday", () => {
    expect(isoWeekday("2027-06-07")).toBe(1);
    expect(isoWeekday("2027-06-13")).toBe(7);
  });

  it("names a run of days", () => {
    expect(daysOf("2027-07-05", "2027-07-05")).toBe("Mon July 5");
    expect(daysOf("2027-07-05", "2027-07-09")).toBe("Mon-Fri July 5-9");
    expect(daysOf("2027-06-28", "2027-07-02")).toBe("Mon-Fri June 28-July 2");
    expect(nextDay("2027-06-30")).toBe("2027-07-01");
  });

  it("names a span of a day", () => {
    expect(timesOf(9 * 60, 16 * 60)).toBe("9:00 am-4:00 pm");
    expect(timesOf(0, 12 * 60 + 30)).toBe("12:00 am-12:30 pm");
    expect(timesOf(null, null)).toBe("all day");
  });
});
