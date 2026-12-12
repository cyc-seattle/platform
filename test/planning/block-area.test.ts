import { describe, expect, it } from "vitest";
import { type PlanData } from "../../src/planning/index.ts";
import {
  A,
  activity,
  area,
  block,
  blocks,
  budgetLine,
  cost,
  emptyPlan,
  type Given,
  offering,
  position,
  product,
  staffLevel,
  total,
  computePlan,
} from "./fixtures.ts";

/**
 * Summer, with two offerings whose MTDC is $2,000 and $1,000, and a Camp Setup block of one 9-5 setup with no
 * offering, given `given`, that names `areaId` (cyc-seattle/platform#542).
 */
function campSetup(given: Given, areaId: string | null = "summer") {
  const summer = area({ id: "summer", name: "Summer" });
  const products = [0, 1].map((i) => product({ id: `p${i}`, program_area_id: summer.id }));
  const offerings = products.map((p, i) => offering(p.id, { id: `o${i}`, target_enrollment: 10 }));
  const setup = activity("", {
    offering_id: null,
    date: "2027-06-14",
    start_time: "09:00",
    end_time: "17:00",
    kind: "setup",
    uses_boats: false,
  });
  const rows = block([setup], given, { name: "Camp Setup", program_area_id: areaId });
  const data = emptyPlan({
    program_areas: [summer],
    products,
    plan_offerings: offerings,
    plan_activities: [setup],
    plan_budget_lines: offerings.map((o, i) =>
      budgetLine({ cost_center_type: "offering", cost_center_id: o.id, amount_cents: [200_000, 100_000][i]! }),
    ),
    ...rows,
  });
  return { setup, data, block: rows.plan_activity_blocks[0]! };
}

const codes = (data: PlanData) => computePlan(data).warnings.map((w) => w.code);

describe("a block with no offerings that names a program area", () => {
  it("divides its staff's wages among the area's offerings by MTDC", () => {
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const { data, block } = campSetup({ staff: [{ staff_level_id: level.staff_level_id, count: 3 }] });
    data.plan_staff_levels = [level];
    const out = computePlan(data);
    // 3 staff × 8 h × 2000¢ = 48,000¢, 2:1 by MTDC.
    const line = `block:${block.id}:coach_wages`;
    expect(total(out, { line, cost_center_id: "o0" })).toBe(32_000);
    expect(total(out, { line, cost_center_id: "o1" })).toBe(16_000);
    expect(out.lines.find((l) => l.line_key === line)?.line_name).toBe("Camp Setup: Coach wages");
    expect(out.warnings.map((w) => w.code)).not.toContain("block_without_payer");
  });

  it("charges a salaried position's hours there at its salary's hourly rate, to the area", () => {
    const director = position({ name: "Sailing Director", annual_salary_cents: 1_200_000 });
    const { data } = campSetup({ staff: [{ position_id: director.id }] });
    data.plan_salaried_positions = [director];
    data.plan_salaried_bookings = [
      {
        id: "booking",
        plan_id: "v1",
        position_id: director.id,
        product_id: "p0",
        program_area_id: null,
        pool_id: null,
        hours: 24,
      },
    ];
    const out = computePlan(data);
    // $12,000 × 8 h ÷ 32 h = $3,000 for setup, 2:1 by MTDC; the rest is the booking's.
    expect(total(out, { line: `salary:${director.id}:coaching`, cost_center_id: "o0" })).toBe(200_000);
    expect(total(out, { line: `salary:${director.id}:coaching`, cost_center_id: "o1" })).toBe(100_000);
    expect(total(out, { line: `salary:${director.id}:management`, cost_center_id: "o0" })).toBe(900_000);
    const summary = out.positions.find((p) => p.position_id === director.id)!;
    expect(summary.salaried_coaching_hours).toBe(8);
    expect(summary.salaried_coaching_cents).toBe(300_000);
  });

  it("charges its activities' costs to the area", () => {
    const { data, setup } = campSetup({});
    data.plan_activity_costs = [cost(setup.id, { name: "Pizza", account_id: A.travel, amount_cents: 30_000 })];
    const out = computePlan(data);
    expect(total(out, { line: `block:${setup.block_id}:costs:Pizza`, cost_center_id: "o0" })).toBe(20_000);
    expect(total(out, { line: `block:${setup.block_id}:costs:Pizza`, cost_center_id: "o1" })).toBe(10_000);
    expect(out.warnings.map((w) => w.code)).not.toContain("cost_without_offerings");
  });

  it("costs nothing, with a warning, when it names no area", () => {
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const { data } = campSetup({ staff: [{ staff_level_id: level.staff_level_id }] }, null);
    data.plan_staff_levels = [level];
    const out = computePlan(data);
    expect(total(out, { line: "block:" })).toBe(0);
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "block_without_payer",
        message: "Camp Setup on June 14 has no offerings or program area, so its activities cost nothing.",
      }),
    );
  });

  it("is ignored, with a warning, when the block has offerings", () => {
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const summer = area({ id: "summer", name: "Summer" });
    const p = product({ program_area_id: summer.id });
    const [x, y] = [offering(p.id, { target_enrollment: 5 }), offering(p.id, { target_enrollment: 5 })];
    const [ax, ay] = [activity(x.id), activity(y.id)];
    const rows = block(
      [ax, ay],
      { staff: [{ staff_level_id: level.staff_level_id }] },
      {
        name: "Camp",
        program_area_id: summer.id,
      },
    );
    const data = emptyPlan({
      program_areas: [summer],
      products: [p],
      plan_offerings: [x, y],
      plan_staff_levels: [level],
      ...blocks(rows),
    });
    const out = computePlan(data);
    // 1 coach × 2 h × 2000¢, half to each.
    expect(total(out, { line: "coach_wages", cost_center_id: x.id })).toBe(2000);
    expect(total(out, { line: "block:" })).toBe(0);
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "block_area_ignored",
        message: "Camp names Summer, but its own offerings share its costs, so Summer doesn't.",
      }),
    );
    expect(codes(data)).not.toContain("block_without_payer");
  });
});
