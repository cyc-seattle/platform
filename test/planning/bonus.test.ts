import { describe, expect, it } from "vitest";
import { type PlanBonusOwner } from "../../src/planning/index.ts";
import {
  A,
  area,
  budgetLine,
  emptyPlan,
  offering,
  payrollTax,
  pnlOf,
  pool,
  position,
  product,
  total,
  computePlan,
} from "./fixtures.ts";

function owner(overrides: Partial<PlanBonusOwner> = {}): PlanBonusOwner {
  return {
    id: "owner",
    plan_id: "v1",
    role_name: "Director",
    account_id: A.bonus,
    ...overrides,
  };
}

const rates = { bonus_rate: 0.1, shared_cost_rate: 0 };

function twoProducts(lossCents: number) {
  const gain = product();
  const loss = product();
  const g = offering(gain.id, { target_enrollment: 10, price_cents: 10_000 });
  const l = offering(loss.id, { target_enrollment: 1, price_cents: 1000 });
  const data = emptyPlan({
    products: [gain, loss],
    plan_offerings: [g, l],
    plan_budget_lines: [
      budgetLine({ account_id: A.rent, amount_cents: lossCents, cost_center_type: "offering", cost_center_id: l.id }),
    ],
    plan_bonus_owners: [owner()],
    plan_bonus_owner_products: [
      { id: "bp1", plan_id: "v1", bonus_owner_id: "owner", product_id: gain.id, ...rates },
      { id: "bp2", plan_id: "v1", bonus_owner_id: "owner", product_id: loss.id, ...rates },
    ],
  });
  return { g, l, data };
}

describe("bonus owners", () => {
  it("earns its rate on the combined net in a season, so one product's loss offsets another's gain", () => {
    // Net: 100000 + 1000 − 21000 = 80000.
    const { data } = twoProducts(21_000);
    expect(total(computePlan(data), { line: "bonus", account_id: A.bonus })).toBe(8000);
  });

  it("earns nothing on a combined loss", () => {
    const { data } = twoProducts(200_000);
    expect(total(computePlan(data), { line: "bonus" })).toBe(0);
  });

  it("charges only the programs with a bonus base above zero", () => {
    // Bases: 100000 and 1000 − 21000 = −20000. The bonus is 10% of 80000, all on g.
    const { g, l, data } = twoProducts(21_000);
    const out = computePlan(data);
    expect(total(out, { line: "bonus", cost_center_id: g.id })).toBe(8000);
    expect(total(out, { line: "bonus", cost_center_id: l.id })).toBe(0);
  });

  it("charges the programs above zero by their bases, and says so in two steps", () => {
    // Bases: 100000 and 1000 − 400 = 600, so 10% of 100600 is 10060, 600/100600 of it on l.
    const { g, l, data } = twoProducts(400);
    data.products[0]!.name = "Gain";
    data.products[1]!.name = "Loss";
    const out = computePlan(data);
    expect(total(out, { line: "bonus", cost_center_id: g.id })).toBe(10_000);
    expect(total(out, { line: "bonus", cost_center_id: l.id })).toBe(60);
    expect(out.lines.find((x) => x.line_key === "bonus:owner" && x.cost_center_id === g.id)?.explanation).toBe(
      [
        "$100.00 = $100.60 bonus × $1,000.00 Gain bonus base ÷ $1,006.00 bonus bases above zero",
        "$100.60 = 10% × $1,006.00 bonus base",
      ].join("\n"),
    );
    expect(out.lines.find((x) => x.line_key === "bonus:owner" && x.cost_center_id === l.id)?.explanation).toContain(
      "× $6.00 Loss bonus base ÷ $1,006.00 bonus bases above zero",
    );
  });

  it("charges a program's share to its offerings by revenue", () => {
    const { g, data } = twoProducts(400);
    const g2 = offering(g.product_id, { target_enrollment: 10, price_cents: 30_000 });
    data.plan_offerings.push(g2);
    const out = computePlan(data);
    // Bases: 400000 and 600; 10% is 40060, 400000/400600 of it, 40000, on g and g2 by revenue, 1 to 3.
    expect(total(out, { line: "bonus", cost_center_id: g.id })).toBe(10_000);
    expect(total(out, { line: "bonus", cost_center_id: g2.id })).toBe(30_000);
    expect(total(out, { line: "bonus" })).toBe(40_060);
  });

  it("never takes the indirect costs, which go to the programs by MTDC share", () => {
    const { data } = twoProducts(1200);
    const ga = pool();
    data.plan_pools = [ga];
    data.plan_budget_lines.push(
      budgetLine({
        amount_cents: 51_000,
        cost_center_type: "pool",
        cost_center_id: ga.id,
      }),
    );
    // 0.1 × (100000 + 1000 − 1200).
    expect(total(computePlan(data), { line: "bonus" })).toBe(9980);
  });

  it("leaves the salary of the position it pays, and its taxes, out of its base", () => {
    const { g, data } = twoProducts(21_000);
    data.plan_bonus_owner_products = data.plan_bonus_owner_products.map((r) => ({ ...r, shared_cost_rate: 0.2 }));
    data.plan_payroll_taxes = [payrollTax({ wage_share: 0.1 }), payrollTax({ name: "L&I", hourly_cents: 50 })];
    const without = total(computePlan(data), { line: "bonus", account_id: A.bonus });
    const director = position({ annual_salary_cents: 30_000 });
    data.plan_salaried_positions = [director];
    data.plan_salaried_bookings = [
      { id: "b", plan_id: "v1", position_id: director.id, product_id: g.product_id, program_area_id: null, hours: 100 },
    ];
    expect(total(computePlan(data), { line: "bonus", account_id: A.bonus })).toBeLessThan(without);
    data.plan_bonus_owners = [owner({ position_id: director.id })];
    expect(total(computePlan(data), { line: "bonus", account_id: A.bonus })).toBe(without);
  });

  it("keeps its base in whole cents when its own salary's taxes come to a fraction of one", () => {
    const { g, data } = twoProducts(21_000);
    data.plan_payroll_taxes = [payrollTax({ wage_share: 0.0765 })];
    const director = position({ annual_salary_cents: 30_001 });
    data.plan_salaried_positions = [director];
    data.plan_salaried_bookings = [
      { id: "b", plan_id: "v1", position_id: director.id, product_id: g.product_id, program_area_id: null, hours: 100 },
    ];
    data.plan_bonus_owners = [owner({ position_id: director.id })];
    const bonuses = computePlan(data).bonuses;
    expect(bonuses.length).toBeGreaterThan(0);
    for (const b of bonuses) expect(Number.isInteger(b.net_cents), String(b.net_cents)).toBe(true);
  });
});

describe("bonuses by term", () => {
  // Fall is listed first, but summer starts first. Summer takes in 200000, fall 10000 and loses 50000 on rent, and the
  // offering in no term takes in 30000.
  const fallTerm = {
    id: "fall",
    plan_id: "ops",
    name: "Fall 2027",
    starts_on: "2027-09-01",
    ends_on: "2027-11-30",
  };
  const summerTerm = {
    ...fallTerm,
    id: "summer",
    name: "Summer 2027",
    starts_on: "2027-06-01",
    ends_on: "2027-08-31",
  };
  function terms() {
    const a = area();
    const p = product({ program_area_id: a.id });
    const summer = offering(p.id, { term_id: "summer", target_enrollment: 20, price_cents: 10_000 });
    const fall = offering(p.id, { term_id: "fall", target_enrollment: 1, price_cents: 10_000 });
    const none = offering(p.id, { target_enrollment: 3, price_cents: 10_000 });
    const data = emptyPlan({
      program_areas: [a],
      products: [p],
      plan_terms: [fallTerm, summerTerm],
      plan_offerings: [summer, fall, none],
      plan_budget_lines: [
        budgetLine({
          account_id: A.rent,
          amount_cents: 60_000,
          cost_center_type: "offering",
          cost_center_id: fall.id,
        }),
      ],
      plan_bonus_owners: [owner()],
      plan_bonus_owner_products: [{ id: "bp1", plan_id: "v1", bonus_owner_id: "owner", product_id: p.id, ...rates }],
    });
    return { a, summer, fall, none, data };
  }

  it("pays each term on its own net, so a term's loss doesn't lower another's bonus", () => {
    const { a, data } = terms();
    const out = computePlan(data);
    expect(out.bonuses.map((b) => [b.term_id, b.net_cents, b.bonus_cents])).toEqual([
      ["summer", 200_000, 20_000],
      ["fall", -50_000, 0],
      [null, 30_000, 3000],
    ]);
    expect(out.bonuses[0]).toMatchObject({ bonus_owner_id: "owner", program_area_id: a.id, bonus_rate: 0.1 });
    expect(total(out, { line: "bonus:" })).toBe(23_000);
  });

  it("charges each term's bonus to that term's offerings", () => {
    const { summer, fall, none, data } = terms();
    const out = computePlan(data);
    expect(total(out, { line: "bonus:", cost_center_id: summer.id })).toBe(20_000);
    expect(total(out, { line: "bonus:", cost_center_id: fall.id })).toBe(0);
    expect(total(out, { line: "bonus:", cost_center_id: none.id })).toBe(3000);
  });

  it("pays a bonus with a term only in that term", () => {
    const { summer, data } = terms();
    data.plan_bonus_owners = [owner({ term_id: "summer" })];
    const out = computePlan(data);
    expect(out.bonuses.map((b) => [b.term_id, b.net_cents, b.bonus_cents])).toEqual([["summer", 200_000, 20_000]]);
    expect(total(out, { line: "bonus:" })).toBe(20_000);
    expect(total(out, { line: "bonus:", cost_center_id: summer.id })).toBe(20_000);
  });

  it("pays nothing in a term with a loss, even when the year makes money", () => {
    const { data } = terms();
    data.plan_bonus_owners = [owner({ term_id: "fall" })];
    const out = computePlan(data);
    expect(out.bonuses.map((b) => [b.term_id, b.net_cents, b.bonus_cents])).toEqual([["fall", -50_000, 0]]);
    expect(total(out, { line: "bonus:" })).toBe(0);
  });

  it("pays nothing, with a warning, when its term isn't in the plan", () => {
    const { data } = terms();
    data.plan_bonus_owners = [owner({ term_id: "winter" })];
    const out = computePlan(data);
    expect(out.bonuses).toEqual([]);
    expect(total(out, { line: "bonus:" })).toBe(0);
    expect(out.warnings.find((w) => w.code === "unknown_bonus_term")).toMatchObject({
      message: "Director's bonus term isn't in the plan, so it isn't paid.",
    });
  });

  it("gives a program area a P&L for each term, in date order, and one for its offerings in no term", () => {
    const { a, data } = terms();
    const out = computePlan(data);
    const rows = out.pnl.filter((p) => p.level === "program_area_term" && p.subject_id === a.id);
    expect(rows.map((r) => [r.term_id, r.revenue_cents, r.net_cents])).toEqual([
      ["summer", 200_000, 180_000],
      ["fall", 10_000, -50_000],
      [null, 30_000, 27_000],
    ]);
    const year = pnlOf(out, a.id, "program_area");
    expect(rows.reduce((t, r) => t + r.net_cents, 0)).toBe(year.net_cents);
  });

  it("counts an offering whose term isn't in the plan as in no term, with a warning", () => {
    const { a, data } = terms();
    data.plan_terms = [summerTerm];
    const out = computePlan(data);
    expect(out.warnings.map((w) => w.code)).toContain("unknown_term");
    const rows = out.pnl.filter((p) => p.level === "program_area_term" && p.subject_id === a.id);
    expect(rows.map((r) => [r.term_id, r.revenue_cents])).toEqual([
      ["summer", 200_000],
      [null, 40_000],
    ]);
  });

  it("puts a cost left on the program area, with no offerings to divide it among, in no term", () => {
    const a = area();
    const out = computePlan(
      emptyPlan({
        program_areas: [a],
        plan_budget_lines: [
          budgetLine({
            account_id: A.rent,
            amount_cents: 5000,
            cost_center_type: "program_area",
            cost_center_id: a.id,
          }),
        ],
      }),
    );
    const rows = out.pnl.filter((p) => p.level === "program_area_term");
    expect(rows.map((r) => [r.term_id, r.expense_cents])).toEqual([[null, 5000]]);
  });
});
