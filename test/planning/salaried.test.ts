import { describe, expect, it } from "vitest";
import { A, budgetLine, emptyPlan, offering, pool, position, product, total, computePlan } from "./fixtures.ts";

function booking(positionId: string, productId: string, hours: number) {
  return {
    id: `booking-${positionId}-${productId}`,
    plan_id: "v1",
    key: `booking-${positionId}-${productId}-key`,
    position_id: positionId,
    product_id: productId,
    program_area_id: null,
    kind: "management" as const,
    hours,
  };
}

describe("salaried positions", () => {
  it("books the salary to the organization when no hours are charged", () => {
    const data = emptyPlan({ plan_salaried_positions: [position({ annual_salary_cents: 600_000 })] });
    expect(total(computePlan(data), { account_id: A.salaries, cost_center_type: "org" })).toBe(600_000);
  });

  it("splits its salary among its bookings by their share of its hours, however few", () => {
    const [p, q] = [product({ id: "p" }), product({ id: "q" })];
    const [op, oq] = [offering(p.id), offering(q.id)];
    const director = position({ annual_salary_cents: 1_200_000, paid_hours_per_year: 2000 });
    const data = emptyPlan({
      products: [p, q],
      plan_offerings: [op, oq],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [booking(director.id, p.id, 90), booking(director.id, q.id, 30)],
    });
    const out = computePlan(data);
    expect(total(out, { line: `salary:${director.id}:management`, cost_center_id: op.id })).toBe(900_000);
    expect(total(out, { line: `salary:${director.id}:management`, cost_center_id: oq.id })).toBe(300_000);
    expect(total(out, { line: `salary:${director.id}:remainder` })).toBe(0);
    expect(out.warnings.map((w) => w.code)).not.toContain("position_over_hours_a_year");
  });

  it("keeps ga_share off the top, and splits the rest however many hours are booked", () => {
    const p = product();
    const o = offering(p.id);
    const director = position({
      name: "Sailing Director",
      annual_salary_cents: 1_200_000,
      paid_hours_per_year: 2080,
      ga_share: 0.25,
    });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [booking(director.id, p.id, 1644)],
    });
    const out = computePlan(data);
    expect(total(out, { line: `salary:${director.id}:management` })).toBe(900_000);
    expect(total(out, { line: `salary:${director.id}:remainder` })).toBe(300_000);
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "position_over_hours_a_year",
        message:
          "Sailing Director is booked for 2,164 hours, more than their 2,080 hours a year. " +
          "1,644 on programs, 520 on management and general.",
      }),
    );
  });

  it("sends the rest to its pool, which splits it over the offerings", () => {
    const p = product();
    const o = offering(p.id, { target_enrollment: 1, price_cents: 1000 });
    const admin = pool({ name: "Program admin" });
    const director = position({ annual_salary_cents: 120_000, remainder_pool_id: admin.id });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_pools: [admin],
      plan_salaried_positions: [director],
      plan_budget_lines: [budgetLine({ amount_cents: 1000, cost_center_type: "offering", cost_center_id: o.id })],
    });
    const out = computePlan(data);
    expect(total(out, { account_id: A.salaries, cost_center_id: o.id })).toBe(120_000);
    expect(total(out, { cost_center_type: "pool" })).toBe(0);
  });
});
