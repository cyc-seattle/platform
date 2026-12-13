// The explanations the maintainer approved (cyc-seattle/platform#475), on the realistic plan.
import { describe, expect, it } from "vitest";
import { formatCount, formatMoney, formatPercent, formulaCents, money, percent } from "../../src/planning/explain.ts";
import type { EngineOutput } from "../../src/planning/index.ts";
import { evaluateCents, stepProblems } from "./explained.ts";
import { computePlan, pnlOf } from "./fixtures.ts";
import { realisticExcluded } from "./realistic.ts";

const lineOf = (out: EngineOutput, offering: string, name: string) =>
  out.lines.find((l) => l.cost_center_id === offering && l.line_name === name && l.pool_id === null);

describe("how a figure is explained", () => {
  const out = computePlan(realisticExcluded());
  const camp = pnlOf(out, "camp-week-1");

  it("explains revenue as the fee × target enrollment", () => {
    expect(camp.revenue_explanation).toBe("$11,340.00 = $420.00 fee × 27 target enrollment");
  });

  it("explains expenses as direct and indirect costs, with the offering's share of MTDC, and MTDC", () => {
    expect(camp.expense_explanation.split("\n")).toEqual([
      "$19,579.88 = $10,480.50 direct costs + $9,099.38 indirect costs",
      "$9,099.38 = $142,000.62 indirect costs × $6,480.50 MTDC ÷ $101,131.63 programs' MTDC",
      "$6,480.50 MTDC = $10,480.50 direct costs − $4,000.00 excluded direct costs",
    ]);
  });

  it("explains an indirect cost line as the pooled line × the MTDC share its offering's expenses state once", () => {
    const insurance = out.lines.find(
      (l) => l.cost_center_id === "camp-week-1" && l.line_key === "pool:pool-ga:budget:insurance",
    );
    expect(insurance?.explanation).toBe("$1,537.92 = $24,000.00 Insurance × MTDC share");
  });

  it("explains a product's and an area's indirect costs as their programs' share, with the rounding", () => {
    const camp = out.pnl.find((p) => p.level === "product" && p.subject_id === "summer-camp");
    expect(camp?.expense_explanation.split("\n")[1]).toMatch(
      /^\$[\d,.]+ = \$142,000\.62 indirect costs × \$[\d,.]+ MTDC ÷ \$101,131\.63 programs' MTDC/,
    );
  });

  it("adds an offering's indirect cost lines up to its indirect costs, and each pooled line's shares up to it", () => {
    const shares = out.lines.filter((l) => l.cost_center_id === "camp-week-1" && l.line_key.startsWith("pool:"));
    expect(shares.reduce((t, l) => t + l.amount_cents, 0)).toBe(909_938);
    const insurance = out.lines.filter((l) => l.line_key === "pool:pool-ga:budget:insurance");
    expect(insurance.reduce((t, l) => t + l.amount_cents, 0)).toBe(2_400_000);
    expect(out.lines.filter((l) => l.line_key.startsWith("pool:")).reduce((t, l) => t + l.amount_cents, 0)).toBe(
      out.organization.indirect.indirect_cents,
    );
  });

  it("explains no break even as the fees at its capacity, against the costs", () => {
    expect(camp.breakeven_explanation?.split("\n")).toEqual([
      "30 enrollment, its capacity: $12,600.00 in fees is $7,070.75 short of $19,670.75",
    ]);
  });

  it("explains a salaried position's total pay, and where its salary goes", () => {
    expect(out.positions.find((p) => p.position_id === "director")?.total_pay_explanation.split("\n")).toEqual([
      "$70,000.00 = $2,826.93 coaching + $2,692.31 Summer Camp + $50,480.77 Adults + $13,999.99 Program admin",
      "$673.08 = $70,000.00 salary × 20 hours ÷ 2,080 hours allocated",
      "$2,153.85 = $70,000.00 salary × 64 hours ÷ 2,080 hours allocated",
      "$2,692.31 = $70,000.00 salary × 80 hours ÷ 2,080 hours allocated",
      "$50,480.77 = $70,000.00 salary × 1,500 hours ÷ 2,080 hours allocated",
      "$13,999.99 = $70,000.00 salary × 416 hours ÷ 2,080 hours allocated − $0.01 rounding",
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
  });

  it("explains a program cost's share by its own step, then the whole cost's, which the shares add up to", () => {
    const shares = out.lines.filter((l) => l.line_key === "labor:camp-prep");
    expect(shares.map((l) => l.explanation.split("\n"))).toEqual([
      [
        "$780.00 = $1,560.00 Camp head instructor prep × $3,869.20 own MTDC ÷ $7,738.40 Summer Camp own MTDC",
        "$1,560.00 = 60 hours × $26.00 Senior Instructor",
      ],
      [
        "$780.00 = $1,560.00 Camp head instructor prep × $3,869.20 own MTDC ÷ $7,738.40 Summer Camp own MTDC",
        "$1,560.00 = 60 hours × $26.00 Senior Instructor",
      ],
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
  const data = realisticExcluded();
  for (const o of data.plan_offerings) if (o.product_id === "youth-racing") o.price_cents = 150_000;
  const out = computePlan(data);

  it("gives the bonus as its rate × the bonus base, and the base's whole calculation", () => {
    expect(out.bonuses[0]?.bonus_explanation.split("\n")).toEqual([
      "$915.11 = 5% × $18,302.10 Youth Racing bonus base",
      "$18,302.10 Youth Racing bonus base = $58,500.00 revenue − $32,158.32 direct costs − $8,039.58 shared costs",
      "$8,039.58 Youth Racing shared costs = 25% shared cost rate × $32,158.32 bonus direct costs",
    ]);
  });

  it("divides the bonus among its offerings by revenue, then gives the bonus", () => {
    expect(lineOf(out, "racing-fall", "Bonus: Youth racing director")?.explanation.split("\n")).toEqual([
      "$422.36 = $915.11 bonus × $27,000.00 revenue ÷ $58,500.00 revenue",
      "$915.11 = 5% × $18,302.10 Youth Racing bonus base",
    ]);
  });

  it("says when there's no bonus because the base is below zero", () => {
    const loss = computePlan(realisticExcluded()).bonuses[0]?.bonus_explanation.split("\n")[0];
    expect(loss).toMatch(/^\$0\.00: the Youth Racing bonus base is −\$[\d,]+\.\d\d$/);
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
