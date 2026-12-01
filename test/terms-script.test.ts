import { describe, expect, it } from "vitest";
import { propose, review, seasonIn, type Snapshot } from "../scripts/terms.ts";

// The one-off script that puts every offering in a term (cyc-seattle/platform#457).

const ids = () => {
  let n = 0;
  return () => `new-${++n}`;
};

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    financialPlans: [
      // 2026's plan in force, frozen, and an older draft for the year.
      {
        id: "fy26",
        name: "2026 re-planned",
        status: "frozen",
        organization_id: "csc",
        fiscal_year: 2026,
        effective_from: "2026-09-01",
      },
      {
        id: "fy26-old",
        name: "2026 draft",
        status: "draft",
        organization_id: "csc",
        fiscal_year: 2026,
        effective_from: null,
      },
      // 2027's, a draft with no plan in force yet.
      {
        id: "fy27",
        name: "2027 draft",
        status: "draft",
        organization_id: "csc",
        fiscal_year: 2027,
        effective_from: null,
      },
    ],
    plans: [
      { id: "ops26", financial_plan_id: "fy26", kind: "operations" },
      { id: "area26", financial_plan_id: "fy26", kind: "program_area" },
      { id: "ops26-old", financial_plan_id: "fy26-old", kind: "operations" },
      { id: "ops27", financial_plan_id: "fy27", kind: "operations" },
    ],
    planTerms: [
      {
        id: "spring26",
        plan_id: "ops26",
        name: "Spring",
        starts_on: "2026-03-01",
        ends_on: "2026-06-30",
        term_id: null,
      },
      { id: "fall26", plan_id: "ops26", name: "Fall", starts_on: "2026-09-01", ends_on: "2026-11-30", term_id: null },
      {
        id: "winter26",
        plan_id: "ops26",
        name: "Winter",
        starts_on: "2026-12-01",
        ends_on: "2027-02-28",
        term_id: null,
      },
      {
        id: "fall26-old",
        plan_id: "ops26-old",
        name: "Fall",
        starts_on: "2026-09-01",
        ends_on: "2026-11-22",
        term_id: null,
      },
      { id: "fall27", plan_id: "ops27", name: "Fall", starts_on: "2027-09-01", ends_on: "2027-11-30", term_id: null },
    ],
    planOfferings: [
      {
        id: "jpod-spring",
        plan_id: "area26",
        term_id: "spring26",
        product_id: "jpod",
        offering_id: "c-jpod-spring",
        plan_session_id: "ps-mw",
      },
      {
        id: "jpod-fall",
        plan_id: "area26",
        term_id: "fall26",
        product_id: "jpod",
        offering_id: "c-jpod-fall",
        plan_session_id: "ps-mw",
      },
      { id: "merch", plan_id: "ops26", term_id: null, product_id: "merch", offering_id: null, plan_session_id: null },
      {
        id: "adult-may",
        plan_id: "area26",
        term_id: "spring26",
        product_id: null,
        offering_id: "c-adult-may",
        plan_session_id: null,
      },
      {
        id: "jpod-fall-old",
        plan_id: "ops26-old",
        term_id: "fall26-old",
        product_id: "jpod",
        offering_id: "c-jpod-fall",
        plan_session_id: null,
      },
      {
        id: "adult-27",
        plan_id: "ops27",
        term_id: "fall27",
        product_id: "adult",
        offering_id: null,
        plan_session_id: null,
      },
      {
        id: "merch-27",
        plan_id: "ops27",
        term_id: null,
        product_id: "merch",
        offering_id: null,
        plan_session_id: null,
      },
    ],
    planSessions: [{ id: "ps-mw", name: "Mondays & Wednesdays", starts_on: "2026-03-09" }],
    products: [
      { id: "jpod", name: "J Pod" },
      { id: "merch", name: "Merchandise" },
      { id: "adult", name: "Adult Learn to Sail" },
    ],
    offerings: [
      { id: "c-jpod-spring", product_id: "jpod", session_id: "s-spring", term_id: null },
      { id: "c-jpod-fall", product_id: "jpod", session_id: "s-fall", term_id: null },
      { id: "c-adult-may", product_id: "adult", session_id: "s-may", term_id: null },
      { id: "c-2025", product_id: "jpod", session_id: "s-2025", term_id: null },
      // No plan links to these: their camps' names set their terms.
      { id: "c-winter", product_id: "opti", session_id: "s-winter", term_id: null },
      { id: "c-boating", product_id: "boating", session_id: "s-boating", term_id: null },
    ],
    sessions: [
      {
        id: "s-spring",
        name: "Spring Doublehanded",
        starts_on: "2026-03-09",
        ends_on: "2026-05-21",
        clubspot_camp_id: null,
      },
      {
        id: "s-fall",
        name: "Fall Doublehanded",
        starts_on: "2026-09-08",
        ends_on: "2026-11-01",
        clubspot_camp_id: null,
      },
      {
        id: "s-may",
        name: "Weekdays, May 12th - 28th",
        starts_on: "2026-05-12",
        ends_on: "2026-05-28",
        clubspot_camp_id: null,
      },
      {
        id: "s-2025",
        name: "Fall Doublehanded",
        starts_on: "2025-09-08",
        ends_on: "2025-11-02",
        clubspot_camp_id: "fall-2025",
      },
      { id: "s-winter", name: "January", starts_on: "2027-01-09", ends_on: "2027-01-31", clubspot_camp_id: "winter" },
      { id: "s-boating", name: "Summer", starts_on: "2026-05-12", ends_on: "2026-10-04", clubspot_camp_id: "boating" },
    ],
    camps: [
      { id: "fall-2025", name: "2025 Fall Doublehanded Race Team", start_date: "2025-09-07", end_date: "2025-11-09" },
      { id: "winter", name: "2027 Winter Singlehanded Race Teams", start_date: "2026-12-01", end_date: "2027-02-28" },
      { id: "boating", name: "2026 Open Boating", start_date: "2026-05-12", end_date: "2026-10-04" },
    ],
    terms: [],
    ...overrides,
  };
}

const TODAY = "2026-11-30";

describe("the terms script", () => {
  it("gives each Operations Plan a term with no name for its year, with its catalog term where the year has one", () => {
    const p = propose(snapshot(), TODAY, ids());
    expect(
      p.yearTerms.map(({ plan_id, name, starts_on, ends_on, term_id }) => [plan_id, name, starts_on, ends_on, term_id]),
    ).toEqual([
      ["ops26", null, "2026-01-01", "2026-12-31", "new-4"],
      ["ops26-old", null, "2026-01-01", "2026-12-31", "new-4"],
      ["ops27", null, "2027-01-01", "2027-12-31", null],
    ]);
  });

  it("moves each offering in no term, and 2026's Adult Learn to Sail, into the year term", () => {
    const p = propose(snapshot(), TODAY, ids());
    expect(p.moves.map((m) => [m.planOffering.id, m.from, m.to, m.why])).toEqual([
      ["merch", null, "new-1", "no term"],
      ["adult-may", "spring26", "new-1", "year term program"],
      ["merch-27", null, "new-3", "no term"],
    ]);
  });

  it("makes catalog terms from the plan in force, and links every plan term for the year to the one with its name", () => {
    const p = propose(snapshot(), TODAY, ids());
    expect(p.made.map((t) => [t.year, t.name, t.starts_on, t.ends_on])).toEqual([
      [2026, null, "2026-01-01", "2026-12-31"],
      [2026, "Spring", "2026-03-01", "2026-06-30"],
      [2026, "Fall", "2026-09-01", "2026-11-30"],
      [2026, "Winter", "2026-12-01", "2027-02-28"],
      // For the 2025 offering no plan links to, over its camp's dates.
      [2025, "Fall", "2025-09-07", "2025-11-09"],
    ]);
    // The old draft's Fall keeps its own dates, but is the same catalog term.
    expect(p.writtenBack.map((w) => [w.planTerm.id, w.term_id])).toEqual([
      ["spring26", "new-5"],
      ["fall26", "new-6"],
      ["winter26", "new-7"],
      ["fall26-old", "new-6"],
    ]);
  });

  it("changes a catalog term's dates to the plan in force's", () => {
    const fall = { id: "fall", year: 2026, name: "Fall", starts_on: "2026-09-01", ends_on: "2026-11-22" };
    const p = propose(snapshot({ terms: [fall] }), TODAY, ids());
    expect(p.redated).toEqual([{ term: fall, starts_on: "2026-09-01", ends_on: "2026-11-30" }]);
    expect(p.made.filter((t) => t.year === 2026).map((t) => t.name)).not.toContain("Fall");
  });

  it("puts each catalog offering in its plan in force's term, else the season its camp names, else the whole year", () => {
    const p = propose(snapshot(), TODAY, ids());
    expect(
      Object.fromEntries(p.placed.map((x) => [x.offering.id, [x.term.year, x.term.name, x.from?.id ?? null]])),
    ).toEqual({
      "c-jpod-spring": [2026, "Spring", "fy26"],
      "c-jpod-fall": [2026, "Fall", "fy26"],
      "c-adult-may": [2026, null, "fy26"],
      "c-2025": [2025, "Fall", null],
      // "2027 Winter" starts in December 2026, so it's 2026's Winter.
      "c-winter": [2026, "Winter", null],
      "c-boating": [2026, null, null],
    });
    expect(Object.fromEntries(p.placed.map((x) => [x.offering.id, x.rule]))).toMatchObject({
      "c-jpod-spring": "plan",
      "c-2025": "camp season",
      "c-winter": "camp season",
      "c-boating": "whole year",
    });
  });

  it("unfreezes only a frozen Financial Plan whose rows change, after making catalog terms, and freezes it last", () => {
    const p = propose(snapshot(), TODAY, ids());
    expect(p.refrozen.map((f) => f.id)).toEqual(["fy26"]);
    const ops = p.operations.map((o) => `${o.op} ${"collection" in o ? o.collection : o.id}`);
    expect(ops[0]).toBe("create terms");
    expect(ops.indexOf("unfreeze fy26")).toBeGreaterThan(ops.lastIndexOf("create terms"));
    expect(ops.at(-1)).toBe("refreeze fy26");
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "plan_terms",
      id: "fall26-old",
      patch: { term_id: "new-6" },
    });
    expect(p.operations).toContainEqual({
      op: "updateMany",
      collection: "offerings",
      ids: ["c-adult-may", "c-boating"],
      patch: { term_id: "new-4" },
    });
  });

  it("changes nothing a second time", () => {
    const first = propose(snapshot(), TODAY, ids());
    const again = propose(
      snapshot({
        planTerms: first.after.planTerms,
        planOfferings: first.after.planOfferings,
        offerings: first.placed.map((x) => ({ ...x.offering, term_id: x.term.id })),
        terms: first.made,
      }),
      TODAY,
      ids(),
    );
    expect(again.operations).toEqual([]);
  });

  it("finds a season in a camp's name", () => {
    expect(seasonIn("2027 Winter Singlehanded Race Teams")).toBe("Winter");
    expect(seasonIn("2026 Summer Sailing Camps")).toBe("Summer");
    expect(seasonIn("2026 Adult Learn to Sail")).toBeNull();
    expect(seasonIn("Summerville Regatta")).toBeNull();
  });

  it("stops on two terms with one name in an Operations Plan", () => {
    const s = snapshot();
    s.planTerms.push({ ...s.planTerms[0]!, id: "spring26-again" });
    expect(() => propose(s, TODAY, ids())).toThrow("Two terms named Spring");
  });

  it("writes a review with each move, the catalog terms, and the totals", () => {
    const s = snapshot();
    const p = propose(s, TODAY, ids());
    const total = { operating_net_cents: 100, fundraising_net_cents: 0, capital_cents: 0, total_cents: 100 };
    const text = review(p, s, [{ plan: s.financialPlans[0]!, stored: total, now: total, after: total }]);
    expect(text).toContain("| 2026 re-planned | frozen | $1 → $1 → $1 | $1 → $1 → $1 | no |");
    expect(text).toContain("| 2026 re-planned | Adult Learn to Sail | – | 2026 Spring | 2026 | year term program |");
    expect(text).toContain("| 2026 Fall | 2026-09-01 | 2026-11-30 | made |");
    expect(text).toContain("- 2026 re-planned");
  });
});
