// The explanations the maintainer approved (cyc-seattle/platform#475), on the realistic plan.
import { describe, expect, it } from "vitest";
import { formatCount, formatMoney, formatPercent, formulaCents, money, percent } from "../../src/planning/explain.ts";
import type { EngineOutput } from "../../src/planning/index.ts";
import { evaluateCents, stepProblems } from "./explained.ts";
import { computePlan, pnlOf } from "./fixtures.ts";
import { realisticRated } from "./realistic.ts";

const lineOf = (out: EngineOutput, offering: string, name: string) =>
  out.lines.find((l) => l.cost_center_id === offering && l.line_name === name && l.pool_id === null);

describe("how a figure is explained", () => {
  const out = computePlan(realisticRated());
  const camp = pnlOf(out, "camp-week-1");

  it("explains revenue as the fee × target enrollment", () => {
    expect(camp.revenue_explanation).toBe("$11,340.00 = $420.00 fee × 27 target enrollment");
  });

  it("explains expenses as direct and indirect costs, with the rate × MTDC, and MTDC", () => {
    expect(camp.expense_explanation.split("\n")).toEqual([
      "$12,100.63 = $10,480.50 direct costs + $1,620.13 indirect costs",
      "$1,620.13 = 25% indirect cost rate × $6,480.50 MTDC",
      "$6,480.50 MTDC = $10,480.50 direct costs − $4,000.00 excluded direct costs",
    ]);
  });

  it("explains an indirect cost line as its pooled line's part of the offering's indirect costs", () => {
    const insurance = out.lines.find(
      (l) => l.cost_center_id === "camp-week-1" && l.line_key === "pool:pool-ga:budget:insurance",
    );
    expect(insurance?.explanation).toBe(
      "$225.86 = $1,620.13 indirect costs × $24,000.00 Insurance ÷ $172,158.00 indirect costs",
    );
  });

  it("puts a split's rounding difference on its last share", () => {
    const shares = out.lines.filter((l) => l.cost_center_id === "camp-week-1" && l.line_key.startsWith("pool:"));
    expect(shares.reduce((t, l) => t + l.amount_cents, 0)).toBe(162_013);
    expect(shares.filter((l) => l.explanation.endsWith(" rounding"))).toHaveLength(1);
  });

  it("explains break even as the fees at it and one fewer, against the costs", () => {
    expect(camp.breakeven_explanation?.split("\n")).toEqual([
      "29 enrollment: $12,180.00 in fees covers $12,132.13 in costs",
      "28 enrollment: $11,760.00 in fees is $356.38 short of $12,116.38",
    ]);
  });

  it("explains a salaried position's total pay, and where its salary goes", () => {
    expect(out.positions.find((p) => p.position_id === "director")?.total_pay_explanation.split("\n")).toEqual([
      "$70,000.00 = $2,826.92 coaching + $2,692.31 Summer Camp + $64,480.77 rest of salary in Program admin",
      "$2,826.92 = $70,000.00 salary × 84 hours ÷ 2,080 paid hours",
      "$2,692.31 = $70,000.00 salary × 80 hours ÷ 2,080 paid hours",
    ]);
  });

  it("explains the other lines in their own terms", () => {
    expect(lineOf(out, "camp-week-1", "Coach wages")?.explanation).toBe("$2,800.00 = 140 Instructor hours × $20.00");
    expect(lineOf(out, "camp-week-1", "Boats: RIB")?.explanation).toBe(
      "$540.00 = 72 RIB hours × $7.50 fuel and upkeep",
    );
    expect(lineOf(out, "camp-week-1", "Social Security")?.explanation).toBe("$305.42 = 6.2% × $4,926.16 wages");
    expect(lineOf(out, "camp-week-1", "L&I")?.explanation).toBe("$94.99 = 210 paid hours × $0.45235");
    expect(lineOf(out, "camp-week-1", "Card fees")?.explanation).toBe("$340.20 = 3% × $11,340.00 revenue");
    expect(lineOf(out, "camp-week-1", "Camp scholarships")?.explanation).toBe("$4,000.00, entered as a fixed cost");
    const unrecovered = out.lines.find((l) => l.line_key === "unrecovered:pool-ga:budget:insurance");
    expect(unrecovered?.explanation).toBe("$22,397.72 = $24,000.00 Insurance − $1,602.28 recovered");
  });

  it("gives a program cost's shares the whole cost's explanation, which they add up to", () => {
    const shares = out.lines.filter((l) => l.line_key === "labor:camp-prep");
    expect(shares.map((l) => l.explanation)).toEqual([
      "$1,560.00 = 60 hours × $26.00 Senior Instructor",
      "$1,560.00 = 60 hours × $26.00 Senior Instructor",
    ]);
    expect(shares.reduce((t, l) => t + l.amount_cents, 0)).toBe(156_000);
  });

  it("splits a shared activity's costs by target enrollment", () => {
    expect(lineOf(out, "racing-spring", "Coach wages")?.explanation.split("\n")).toEqual([
      "$4,992.00 = $6,552.00 shared activities × 16 target enrollment ÷ 21 target enrollment",
      "$6,552.00 = 252 Senior Instructor hours × $26.00",
    ]);
  });
});

describe("how a bonus is explained", () => {
  // Youth Racing at a $1,500 fee earns its director a bonus.
  const data = realisticRated();
  for (const o of data.plan_offerings) if (o.product_id === "youth-racing") o.price_cents = 150_000;
  const out = computePlan(data);

  it("gives the bonus as its rate × the bonus base, and the base's whole calculation", () => {
    expect(out.bonuses[0]?.bonus_explanation.split("\n")).toEqual([
      "$910.33 = 5% × $18,206.50 bonus base",
      "$18,206.50 bonus base = $58,500.00 revenue − $32,158.31 direct costs − $8,135.19 indirect costs",
      "$8,135.19 indirect costs = 25% indirect cost rate × ($31,558.31 MTDC + $982.44 bonus and its payroll tax)",
    ]);
  });

  it("divides the bonus among its offerings by revenue", () => {
    expect(lineOf(out, "racing-fall", "Bonus: Youth racing director")?.explanation).toBe(
      "$420.15 = $910.33 bonus × $27,000.00 revenue ÷ $58,500.00 revenue",
    );
  });

  it("says when there's no bonus because the base is below zero", () => {
    const loss = computePlan(realisticRated()).bonuses[0]?.bonus_explanation.split("\n")[0];
    expect(loss).toMatch(/^\$0\.00: the bonus base is −\$[\d,]+\.\d\d$/);
  });
});

describe("explanation arithmetic", () => {
  it("writes money to the cent, and rates as they are", () => {
    expect(formatMoney(1_134_000)).toBe("$11,340.00");
    expect(formatMoney(-36_113)).toBe("−$361.13");
    expect(formatMoney(45.235)).toBe("$0.45235");
    expect(formatPercent(0.0145)).toBe("1.45%");
    expect(formatCount(2080)).toBe("2,080");
  });

  it("calculates an amount from its formula, rounding half away from zero", () => {
    expect(formulaCents({ times: [percent(0.25), money(648_050)] })).toBe(162_013);
    expect(formulaCents({ times: [money(1_000)], minus: [money(1)] })).toBe(999);
  });

  it("checks a written step exactly as written", () => {
    expect(evaluateCents("25% indirect cost rate × $6,480.50 MTDC")).toBe(162_013);
    expect(evaluateCents("$70,000.00 salary × 84 hours ÷ 2,080 paid hours")).toBe(282_692);
    expect(evaluateCents("$1,500.00 shared with Summer Camp week 1 × 2 ÷ 3 target enrollment")).toBe(100_000);
    expect(evaluateCents("25% × ($100.00 MTDC + $1.00 bonus)")).toBe(2525);
  });

  it("finds a step that doesn't add up", () => {
    expect(stepProblems("$1.00 = $0.50 × 3")).toHaveLength(1);
    expect(stepProblems("3 enrollment: $10.00 in fees is $1.00 short of $12.00")).toHaveLength(1);
  });
});
