import { describe, expect, it } from "vitest";
import { compareTerms } from "../../src/planning/terms.ts";
import { area, computePlan, emptyPlan, offering, product } from "./fixtures.ts";

// Terms (cyc-seattle/platform#457): a part of the plan's year, or the whole year, which has no name.

const term = (id: string, name: string | null, starts_on: string, ends_on: string) => ({
  id,
  plan_id: "ops",
  name,
  starts_on,
  ends_on,
});
const FALL = term("fall", "Fall", "2027-09-01", "2027-11-30");
const YEAR = term("year", null, "2027-01-01", "2027-12-31");
const WINTER = term("winter", "Winter", "2027-12-01", "2028-02-29");

function plan(sessions: { term_id: string; starts_on: string }[]) {
  const p = product({ name: "J Pod", program_area_id: area().id });
  const planned = sessions.map(({ term_id }, i) => ({
    ...offering(p.id, { term_id, offering_id: null }),
    plan_session_id: `session-${i}`,
  }));
  return emptyPlan({
    products: [p],
    plan_terms: [FALL, YEAR, WINTER],
    plan_sessions: sessions.map(({ starts_on }, i) => ({
      id: `session-${i}`,
      plan_id: "v1",
      name: `Session ${i}`,
      starts_on,
      ends_on: starts_on,
    })),
    plan_offerings: planned,
  });
}

const outside = (data: ReturnType<typeof plan>) =>
  computePlan(data)
    .warnings.filter((w) => w.code === "outside_term")
    .map((w) => w.message);

describe("terms", () => {
  it("warn about a planned session that starts outside its offering's term", () => {
    expect(outside(plan([{ term_id: "fall", starts_on: "2027-08-31" }]))).toEqual([
      "2027 Fall J Pod starts on August 31, outside 2027 Fall, September 1 to November 30.",
    ]);
    expect(outside(plan([{ term_id: "fall", starts_on: "2027-12-01" }]))).toHaveLength(1);
  });

  it("take a session that starts on its term's first or last day, and a winter that runs into the next year", () => {
    expect(
      outside(
        plan([
          { term_id: "fall", starts_on: "2027-09-01" },
          { term_id: "fall", starts_on: "2027-11-30" },
          { term_id: "winter", starts_on: "2028-01-10" },
        ]),
      ),
    ).toEqual([]);
  });

  it("never warn about the year term's offerings, whose dates don't limit them", () => {
    expect(outside(plan([{ term_id: "year", starts_on: "2028-03-01" }]))).toEqual([]);
  });

  it("go in the order they start, the year term first of those that start the same day", () => {
    const spring = term("spring", "Spring", "2027-01-01", "2027-05-31");
    expect([FALL, spring, null, YEAR].sort(compareTerms).map((t) => t?.id ?? null)).toEqual([
      "year",
      "spring",
      "fall",
      null,
    ]);
  });
});
