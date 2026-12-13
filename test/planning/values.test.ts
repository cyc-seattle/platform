// The values each figure is calculated from, which results store in place of text (cyc-seattle/platform#554), on the
// realistic plan.
import { describe, expect, it } from "vitest";
import { formulaCents, money, percent } from "../../src/planning/explain.ts";
import type { EngineOutput } from "../../src/planning/index.ts";
import { computePlan, pnlOf } from "./fixtures.ts";
import { realisticExcluded } from "./realistic.ts";

const lineOf = (out: EngineOutput, offering: string, name: string) =>
  out.lines.find((l) => l.cost_center_id === offering && l.line_name === name && l.pool_id === null);
const wholeOf = (out: EngineOutput, how: EngineOutput["lines"][number]["how"]) =>
  how.whole !== null && "shared_cost_index" in how.whole ? out.shared_costs[how.whole.shared_cost_index] : undefined;

describe("the values a figure is calculated from", () => {
  const out = computePlan(realisticExcluded());
  const camp = pnlOf(out, "camp-week-1");

  it("stores revenue as its target enrollment at the fee", () => {
    expect(lineOf(out, "camp-week-1", "Revenue")?.how).toMatchObject({
      calculated_as: "quantity_at_rate",
      quantity: 27,
      quantity_unit: "enrollments",
      unit_rate_cents: 42_000,
    });
  });

  it("stores an offering's MTDC share, and each indirect cost line as that share of its pool line", () => {
    const share = Math.round((648_050 / 10_113_162) * 1e10) / 1e10;
    expect(camp.indirect_share_percent).toBe(share);
    const insurance = out.lines.find(
      (l) => l.cost_center_id === "camp-week-1" && l.line_key === "pool:pool-ga:budget:insurance",
    )!;
    expect(insurance.how).toMatchObject({ calculated_as: "share", share_percent: share, share_basis: 648_050 });
    expect(wholeOf(out, insurance.how)).toMatchObject({
      name: "Insurance",
      amount_cents: 2_400_000,
      split_by: "mtdc",
      split_total: 10_113_162,
    });
  });

  it("stores the revenue and costs at capacity when an offering never breaks even", () => {
    expect(camp).toMatchObject({
      breakeven_enrollment: null,
      breakeven_revenue_cents: 1_260_000,
      breakeven_costs_cents: 1_967_075,
      short_revenue_cents: null,
    });
  });

  it("stores a salary booking as its hours' share of the salary, with no rounding on an exact share", () => {
    const admin = out.shared_costs.find((c) => c.name === "Program Director: Program admin");
    expect(admin).toMatchObject({ amount_cents: 1_400_000 });
    expect(admin?.how).toMatchObject({
      calculated_as: "share",
      whole: { position_id: "director" },
      share_percent: 0.2,
      share_basis: 416,
      split_total: 2_080,
      rounding_cents: 0,
    });
  });

  it("stores the other lines in their own terms", () => {
    expect(lineOf(out, "camp-week-1", "Coach wages")?.how).toMatchObject({
      calculated_as: "quantity_at_rate",
      quantity: 140,
      quantity_unit: "hours",
      unit_rate_cents: 2_000,
    });
    expect(lineOf(out, "camp-week-1", "Boats: RIB")?.how).toMatchObject({
      quantity: 72,
      quantity_unit: "boat hours",
      unit_rate_cents: 750,
    });
    expect(lineOf(out, "camp-week-1", "Social Security")?.how).toMatchObject({
      calculated_as: "percent_of_amount",
      percent_rate: 0.062,
      percent_of_cents: 492_616,
      percent_of: "wages",
    });
    expect(lineOf(out, "camp-week-1", "L&I")?.how).toMatchObject({
      quantity: 210,
      quantity_unit: "paid hours",
      unit_rate_cents: 45.235,
    });
    expect(lineOf(out, "camp-week-1", "Card fees")?.how).toMatchObject({
      percent_rate: 0.03,
      percent_of_cents: 1_134_000,
      percent_of: "revenue",
    });
    expect(lineOf(out, "camp-week-1", "Camp scholarships")?.how.calculated_as).toBe("entered");
  });

  it("stores a program cost's shares by own MTDC, of the whole cost, which they add up to", () => {
    const shares = out.lines.filter((l) => l.line_key === "labor:camp-prep");
    expect(shares.map((l) => [l.amount_cents, l.how.share_percent, l.how.quantity])).toEqual([
      [78_000, 0.5, 30],
      [78_000, 0.5, 30],
    ]);
    expect(wholeOf(out, shares[0]!.how)).toMatchObject({
      amount_cents: 156_000,
      split_by: "own_mtdc",
      how: { calculated_as: "quantity_at_rate", quantity: 60, unit_rate_cents: 2_600 },
    });
  });

  it("stores a shared activity's share by target enrollment, with its part of the hours", () => {
    const wages = lineOf(out, "racing-spring", "Coach wages")!;
    expect(wages.amount_cents).toBe(499_200);
    expect(wages.how).toMatchObject({ share_basis: 16, quantity: 192, quantity_unit: "hours" });
    expect(wholeOf(out, wages.how)).toMatchObject({
      amount_cents: 655_200,
      split_by: "target_enrollment",
      split_total: 21,
    });
  });
});

describe("the values a bonus is calculated from", () => {
  // Youth Racing at a $1,500 fee earns its director a bonus.
  const data = realisticExcluded();
  for (const o of data.plan_offerings) if (o.product_id === "youth-racing") o.price_cents = 150_000;
  const out = computePlan(data);

  it("stores the bonus rate and base, and the program's shared costs as a rate of its direct costs", () => {
    expect(out.bonuses[0]).toMatchObject({ bonus_rate: 0.05, net_cents: 1_830_210, bonus_cents: 91_511 });
    expect(out.bonus_programs[0]).toMatchObject({
      shared_cost_rate: 0.25,
      direct_cents: 3_215_832,
      shared_cents: 803_958,
    });
  });

  it("stores each offering's share of the bonus by revenue, of its program's part", () => {
    const share = lineOf(out, "racing-fall", "Bonus: Youth racing director")!;
    expect(share.amount_cents).toBe(42_236);
    expect(share.how).toMatchObject({ whole: { bonus_program_index: 0 }, share_basis: 2_700_000 });
  });

  it("pays no bonus when the base is below zero", () => {
    const loss = computePlan(realisticExcluded()).bonuses[0]!;
    expect(loss.bonus_cents).toBe(0);
    expect(loss.net_cents).toBeLessThan(0);
  });
});

describe("amount arithmetic", () => {
  it("calculates an amount from its formula, rounding half away from zero", () => {
    expect(formulaCents({ times: [percent(0.25), money(648_050)] })).toBe(162_013);
    expect(formulaCents({ times: [money(1_000)], minus: [money(1)] })).toBe(999);
  });
});
