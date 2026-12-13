// What a bonus base counts of each line, and each program's part, on the realistic plan (cyc-seattle/platform#552).
import { describe, expect, it } from "vitest";
import type { EngineOutput, PlanData } from "../../src/planning/index.ts";
import { A, budgetLine, computePlan } from "./fixtures.ts";
import { realisticExcluded } from "./realistic.ts";

/**
 * The realistic plan where Youth Racing earns its director a bonus, the director's position is the bonus owner's, and
 * some of its hours and a budget line are on the Youth area, which spreads them over the area's offerings.
 */
function plan(): PlanData {
  const data = realisticExcluded();
  for (const o of data.plan_offerings) if (o.product_id === "youth-racing") o.price_cents = 150_000;
  data.plan_bonus_owners = data.plan_bonus_owners.map((o) => ({ ...o, position_id: "director" }));
  data.plan_salaried_bookings.push({
    ...data.plan_salaried_bookings[0]!,
    id: "director-youth",
    product_id: null,
    program_area_id: "youth",
    hours: 200,
  });
  data.plan_budget_lines.push(
    budgetLine({
      id: "youth-storage",
      name: "Storage",
      account_id: A.insurance,
      cost_center_type: "program_area",
      cost_center_id: "youth",
      amount_cents: 300_000,
    }),
  );
  return data;
}

const out = computePlan(plan());
const types = new Map(plan().accounts.map((a) => [a.id, a.type]));

const linesOf = (o: EngineOutput, bonus: number) =>
  o.bonus_lines.filter((b) => b.bonus_index === bonus && b.line_index !== null);
const programsOf = (o: EngineOutput, bonus: number) => o.bonus_programs.filter((p) => p.bonus_index === bonus);

describe("what a bonus base counts", () => {
  it("has a bonus to explain", () => {
    expect(out.bonuses.some((b) => b.bonus_cents > 0)).toBe(true);
    expect(out.bonus_programs.length).toBeGreaterThan(0);
  });

  it("counts revenue and direct costs line by line to its programs' revenue and direct costs", () => {
    out.bonuses.forEach((_, i) => {
      const counted = (type: string) =>
        linesOf(out, i)
          .filter((b) => !out.lines[b.line_index!]!.line_key.startsWith("pool:"))
          .filter((b) => types.get(out.lines[b.line_index!]!.account_id) === type)
          .reduce((t, b) => t + b.counted_cents, 0);
      const programs = programsOf(out, i);
      expect(counted("revenue")).toBe(programs.reduce((t, p) => t + p.revenue_cents, 0));
      expect(counted("expense")).toBe(programs.reduce((t, p) => t + p.direct_cents, 0));
    });
  });

  it("splits its shared costs over the indirect cost lines, which add up to them", () => {
    out.bonuses.forEach((_, i) => {
      const parts = linesOf(out, i).filter((b) => out.lines[b.line_index!]!.line_key.startsWith("pool:"));
      expect(parts.length).toBeGreaterThan(0);
      expect(parts.reduce((t, b) => t + b.counted_cents, 0)).toBe(
        programsOf(out, i).reduce((t, p) => t + p.shared_cents, 0),
      );
    });
  });

  it("leaves out the owner's own salary and its taxes, the bonus and its taxes, and scholarships", () => {
    const leftOut = (key: string) => out.bonus_lines.filter((b) => out.lines[b.line_index!]!.line_key.startsWith(key));
    const salary = leftOut("salary:director:");
    expect(salary.length).toBeGreaterThan(0);
    expect(salary.every((b) => b.counted_cents === 0)).toBe(true);
    expect(leftOut("bonus:").every((b) => b.counted_cents === 0)).toBe(true);
    expect(salary.every((b) => b.left_out_reason === "owner_pay")).toBe(true);
    const taxes = leftOut("payroll_tax:").filter((b) => b.left_out_reason !== null);
    expect(taxes.length).toBeGreaterThan(0);
    expect(taxes.every((b) => b.left_out_reason === "owner_pay_taxes")).toBe(true);
    expect(taxes[0]!.counted_cents).toBeLessThan(out.lines[taxes[0]!.line_index!]!.amount_cents);
  });

  it("gives each program its part of the bonus, which add up to the bonus", () => {
    out.bonuses.forEach((b, i) => {
      expect(programsOf(out, i).reduce((t, p) => t + p.bonus_cents, 0)).toBe(b.bonus_cents);
    });
  });

  it("stores a share of an area's cost as its share, by own MTDC, of the whole cost", () => {
    const share = out.lines.find((l) => l.line_key === "budget:youth-storage")!;
    expect(share.how.calculated_as).toBe("share");
    const whole = "shared_cost_index" in share.how.whole! ? out.shared_costs[share.how.whole.shared_cost_index] : null;
    expect(whole).toMatchObject({ amount_cents: 300_000, split_by: "own_mtdc", how: { calculated_as: "entered" } });
  });
});
