import { describe, expect, it } from "vitest";
import { A, budgetLine, emptyPlan, offering, pool, position, product, total, computePlan } from "./fixtures.ts";

function booking(positionId: string, to: { product?: string; area?: string; pool?: string }, hours: number) {
  const key = to.product ?? to.area ?? to.pool;
  return {
    id: `booking-${positionId}-${key}`,
    plan_id: "v1",
    key: `booking-${positionId}-${key}-key`,
    position_id: positionId,
    product_id: to.product ?? null,
    program_area_id: to.area ?? null,
    pool_id: to.pool ?? null,
    hours,
  };
}

describe("salaried positions", () => {
  it("leaves a salary with no hours allocated on the organization, with an error", () => {
    const director = position({ name: "Head coach", annual_salary_cents: 600_000 });
    const out = computePlan(emptyPlan({ plan_salaried_positions: [director] }));
    expect(total(out, { account_id: A.salaries, cost_center_type: "org" })).toBe(600_000);
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "salary_not_allocated",
        severity: "error",
        message:
          "Head coach's salary isn't allocated to anything. Book their hours to a program area or to " +
          "Management and general.",
      }),
    );
  });

  it("splits its salary among its bookings by their share of its hours, however few", () => {
    const [p, q] = [product({ id: "p" }), product({ id: "q" })];
    const [op, oq] = [offering(p.id), offering(q.id)];
    const director = position({ annual_salary_cents: 1_200_000 });
    const data = emptyPlan({
      products: [p, q],
      plan_offerings: [op, oq],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [
        booking(director.id, { product: p.id }, 90),
        booking(director.id, { product: q.id }, 30),
      ],
    });
    const out = computePlan(data);
    expect(total(out, { line: `salary:${director.id}:management`, cost_center_id: op.id })).toBe(900_000);
    expect(total(out, { line: `salary:${director.id}:management`, cost_center_id: oq.id })).toBe(300_000);
    expect(total(out, { account_id: A.salaries, cost_center_type: "org" })).toBe(0);
  });

  it("charges hours booked to a pool, such as Management and general, by their share of the total", () => {
    const p = product();
    const o = offering(p.id);
    const ga = pool({ name: "Management and general", function: "management" });
    const director = position({ annual_salary_cents: 1_200_000 });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_pools: [ga],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [
        booking(director.id, { product: p.id }, 1500),
        booking(director.id, { pool: ga.id }, 500),
      ],
    });
    const out = computePlan(data);
    expect(total(out, { line: `salary:${director.id}:management` })).toBe(900_000);
    expect(out.positions[0]).toMatchObject({ booking_hours: 2000, booking_cents: 1_200_000 });
    // The pool's line, before the pool is shared out, is its hours' share of the salary.
    const toPool = out.shared_costs.find((c) => c.cost_center_type === "pool");
    expect(toPool?.how).toMatchObject({ whole: { position_id: director.id }, share_basis: 500, share_percent: 0.25 });
  });

  it("leaves out a booking that names more than one of a product, an area and a pool", () => {
    const p = product();
    const ga = pool();
    const director = position();
    const data = emptyPlan({
      products: [p],
      plan_offerings: [offering(p.id)],
      plan_pools: [ga],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [{ ...booking(director.id, { product: p.id }, 10), pool_id: ga.id }],
    });
    expect(computePlan(data).warnings.map((w) => w.code)).toContain("booking_cost_center");
  });

  it("sends hours booked to a pool through it, to the offerings", () => {
    const p = product();
    const o = offering(p.id, { target_enrollment: 1, price_cents: 1000 });
    const admin = pool({ name: "Program admin" });
    const director = position({ annual_salary_cents: 120_000 });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_pools: [admin],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [booking(director.id, { pool: admin.id }, 100)],
      plan_budget_lines: [budgetLine({ amount_cents: 1000, cost_center_type: "offering", cost_center_id: o.id })],
    });
    const out = computePlan(data);
    expect(total(out, { account_id: A.salaries, cost_center_id: o.id })).toBe(120_000);
    expect(total(out, { cost_center_type: "pool" })).toBe(0);
  });
});
