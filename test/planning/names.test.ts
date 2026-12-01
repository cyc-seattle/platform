import { describe, expect, it } from "vitest";
import { offeringNames, termName, type NamedOffering } from "../../src/planning/index.ts";

// The names of cyc-seattle/platform#457: a full name, and a label where the year is on the page.

const terms = [
  { id: "spring", name: "Spring" },
  { id: "summer", name: "Summer" },
  { id: "fall", name: "Fall" },
  { id: "year", name: null },
];

const o = (id: string, program: string, session: string, term_id: string | null): NamedOffering => ({
  id,
  product_id: program,
  program,
  session,
  term_id,
});

const OFFERINGS = [
  o("j-spring", "J Pod", "Mondays & Wednesdays", "spring"),
  o("j-fall", "J Pod", "Mondays & Wednesdays", "fall"),
  o("k-spring", "K Pod", "Tuesdays, Wednesdays or Thursdays", "spring"),
  o("k-fall-tw", "K Pod", "Tuesdays & Wednesdays", "fall"),
  o("k-fall-th", "K Pod", "Tuesdays & Thursdays", "fall"),
  o("guppies-3", "Guppies Sailing", "Week 3", "summer"),
  o("guppies-4", "Guppies Sailing", "Week 4", "summer"),
  o("adult-may", "Adult Learn to Sail", "Weekdays, May 12th - 28th", "year"),
  o("adult-july", "Adult Learn to Sail", "Weekdays, July", "year"),
  o("merchandise", "Merchandise", "", "year"),
  o("opti-winter", "Opti Race Team", "Winter", "winter"),
  o("opti-fall", "Opti Race Team", "Fall", "fall"),
];

describe("names", () => {
  it("name a term by its year, then its name, or the year alone", () => {
    expect(termName(2026, "Spring")).toBe("2026 Spring");
    expect(termName(2026, null)).toBe("2026");
    expect(termName(2026, "")).toBe("2026");
  });

  it("give each offering a full name and a label", () => {
    const names = offeringNames(2026, OFFERINGS, [...terms, { id: "winter", name: "Winter" }]);
    expect(Object.fromEntries([...names].map(([id, n]) => [id, [n.full, n.label]]))).toEqual({
      "j-spring": ["2026 Spring J Pod", "J Pod · Spring"],
      "j-fall": ["2026 Fall J Pod", "J Pod · Fall"],
      "k-spring": ["2026 Spring K Pod", "K Pod · Spring"],
      "k-fall-tw": ["2026 Fall K Pod · Tuesdays & Wednesdays", "K Pod · Fall · Tuesdays & Wednesdays"],
      "k-fall-th": ["2026 Fall K Pod · Tuesdays & Thursdays", "K Pod · Fall · Tuesdays & Thursdays"],
      // Every one of the program's offerings is in Summer, so its label needn't say so.
      "guppies-3": ["2026 Summer Guppies Sailing · Week 3", "Guppies Sailing · Week 3"],
      "guppies-4": ["2026 Summer Guppies Sailing · Week 4", "Guppies Sailing · Week 4"],
      "adult-may": [
        "2026 Adult Learn to Sail · Weekdays, May 12th - 28th",
        "Adult Learn to Sail · Weekdays, May 12th - 28th",
      ],
      "adult-july": ["2026 Adult Learn to Sail · Weekdays, July", "Adult Learn to Sail · Weekdays, July"],
      merchandise: ["2026 Merchandise", "Merchandise"],
      "opti-winter": ["2026 Winter Opti Race Team", "Opti Race Team · Winter"],
      "opti-fall": ["2026 Fall Opti Race Team", "Opti Race Team · Fall"],
    });
  });

  it("name an offering in no term, or in a term the plan doesn't have, by its year", () => {
    const names = offeringNames(
      2026,
      [o("lost", "Charters", "September", null), o("gone", "Storage", "", "gone")],
      terms,
    );
    expect(names.get("lost")).toEqual({ full: "2026 Charters", label: "Charters" });
    expect(names.get("gone")).toEqual({ full: "2026 Storage", label: "Storage" });
  });
});
