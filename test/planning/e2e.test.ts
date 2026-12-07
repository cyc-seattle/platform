// One plan shaped like a club's year: invented programs, rates and costs, every figure made up.
import { describe, expect, it } from "vitest";
import { perDay, perSailorDay, type CostLine, type OfferingInPlan } from "../../src/planning/index.ts";
import { A, pnlOf, setRate, computePlan, excludeFromMtdc, withRate } from "./fixtures.ts";
import { realisticPlan } from "./realistic.ts";

function sum(lines: CostLine[], test: (l: CostLine) => boolean): number {
  return lines.filter(test).reduce((t, l) => t + l.amount_cents, 0);
}

describe("a realistic plan, end to end", () => {
  // The programs pay 0.25 of their MTDC, and the board sets 0 for the rest.
  const data = withRate(excludeFromMtdc(realisticPlan(), A.equipment, A.scholarships), 0.25);
  for (const p of data.products) if (p.kind !== "program") setRate(data, p.id, 0);
  const out = computePlan(data);
  const { lines } = out;
  const offeringsOf = (productId: string) =>
    new Set((data.plan_offerings as OfferingInPlan[]).filter((o) => o.product_id === productId).map((o) => o.id));

  it("splits every pool over the offerings", () => {
    expect(lines.filter((l) => l.cost_center_type === "pool")).toEqual([]);
  });

  it("keeps every line's total through the pools", () => {
    expect(sum(lines, (l) => l.line_key.endsWith("budget:insurance"))).toBe(2_400_000);
    expect(sum(lines, (l) => l.line_key.endsWith("budget:clubhouse"))).toBe(1_800_000);
    expect(sum(lines, (l) => l.account_id === A.salaries)).toBe(7_000_000 + 5_200_000);
    expect(sum(lines, (l) => l.line_key.endsWith("labor:fleet-maintenance"))).toBe(120 * 2000);
  });

  it("counts the RIB purchase as a cost in the year it's bought", () => {
    expect(sum(lines, (l) => l.account_id === A.equipment)).toBe(2_500_000);
  });

  it("prices revenue as price × enrollment", () => {
    const revenueOf = (key: string) => sum(lines, (l) => l.line_key === `revenue:${key}`);
    expect(revenueOf("racing-fall")).toBe(18 * 85_000);
    expect(revenueOf("racing-spring")).toBe(16 * 85_000);
    expect(revenueOf("charters-year")).toBe(40 * 15_000);
    expect(revenueOf("storage-year")).toBe(50 * 48_000);
    expect(revenueOf("merch-year")).toBe(200 * 2500);
    expect(sum(lines, (l) => l.line_key === "cogs:merch-year")).toBe(250_000);
  });

  it("charges card fees on revenue, and payroll taxes on wages and paid hours", () => {
    const revenue = sum(lines, (l) => l.line_key.startsWith("revenue:"));
    expect(Math.abs(sum(lines, (l) => l.line_key.startsWith("charge:")) - 0.03 * revenue)).toBeLessThanOrEqual(10);
    expect(sum(lines, (l) => l.account_id === A.payrollTax)).toBeGreaterThan(0.0765 * 12_200_000);
  });

  it("costs the trip on its travel day", () => {
    expect(sum(lines, (l) => l.line_key.startsWith("costs:"))).toBe(3 * 2 * 15_000 + 300 * 67);
  });

  it("pays the director's coaching in the shared block", () => {
    expect(sum(lines, (l) => l.line_key === "salary:director:coaching")).toBeGreaterThan(0);
    expect(out.activities.every((a) => a.block_id !== null)).toBe(true);
  });

  it("earns the bonus on the owned product's net after every pool", () => {
    const owned = offeringsOf("youth-racing");
    const net = lines
      .filter((l) => l.cost_center_id !== null && owned.has(l.cost_center_id) && !l.line_key.startsWith("bonus:"))
      .reduce((t, l) => {
        const type = data.accounts.find((a) => a.id === l.account_id)?.type;
        return type === "revenue" ? t + l.amount_cents : type === "expense" ? t - l.amount_cents : t;
      }, 0);
    expect(Math.abs(sum(lines, (l) => l.line_key.startsWith("bonus:")) - 0.05 * Math.max(0, net))).toBeLessThanOrEqual(
      2,
    );
  });

  it("writes whole cents, the same every run", () => {
    expect(lines.every((l) => Number.isInteger(l.amount_cents))).toBe(true);
    expect(computePlan(data)).toEqual(out);
  });

  it("gives an offering's P&L for one day it runs and for one sailor on one day", () => {
    const camp = pnlOf(out, "camp-week-1");
    expect(camp.enrollment).toBe(27);
    expect(camp.days).toBe(5);
    expect(camp.sailor_days).toBe(135);
    expect(perDay(camp)?.revenue_cents).toBe((27 * 42_000) / 5);
    expect(perSailorDay(camp)?.revenue_cents).toBe(42_000 / 5);
    expect(perDay(camp)?.net_cents).toBe(Math.round(camp.net_cents / 5));
    expect(camp.revenue_cents - camp.expense_cents).toBe(camp.net_cents);
    expect(camp.by_account.reduce((t, a) => t + a.amount_cents, 0)).toBe(camp.revenue_cents + camp.expense_cents);
    expect(perDay(pnlOf(out, "merch-year"))).toBeNull();
  });

  it("gives the most sailors each offering's blocks take, and whether it pays for itself", () => {
    expect(pnlOf(out, "racing-fall")).toMatchObject({ capacity: 24, allocated_capacity: 24 });
    expect(pnlOf(out, "camp-week-1")).toMatchObject({ capacity: 30, allocated_capacity: 30 });
    // Every program loses money before fundraising, even when full.
    expect(pnlOf(out, "racing-fall").breakeven_enrollment).toBeNull();
    expect(pnlOf(out, "summer-camp", "product")).toMatchObject({
      allocated_capacity: null,
      breakeven_enrollment: null,
    });
  });

  it("adds a product's offerings up into its P&L", () => {
    const camp = pnlOf(out, "summer-camp", "product");
    const weeks = ["camp-week-1", "camp-week-2"].map((k) => pnlOf(out, k));
    expect(camp.net_cents).toBe(weeks[0]!.net_cents + weeks[1]!.net_cents);
    expect(camp.days).toBe(10);
  });

  it("warns only about the programs that don't pay for themselves at their targets", () => {
    expect(out.warnings.map((w) => [w.code, w.subject_id, w.message])).toEqual([
      ["breakeven_above_target", "camp-week-1", "2027 Summer Camp · week 1 breaks even at 29. Target is 27."],
      ["never_breaks_even", "racing-fall", "2027 Youth Racing · Fall loses money even when full."],
    ]);
  });

  it("gives each product's P&L", () => {
    const pnl: Record<string, { revenue: number; expenses: number; net: number }> = {};
    for (const p of data.products) {
      const s = pnlOf(out, p.id, "product");
      pnl[p.name] = { revenue: s.revenue_cents, expenses: s.expense_cents, net: s.net_cents };
    }
    pnl["Organization"] = {
      revenue: 0,
      expenses: sum(
        lines,
        (l) => l.cost_center_type === "org" && data.accounts.find((a) => a.id === l.account_id)?.type === "expense",
      ),
      net: 0,
    };
    expect(pnl).toMatchInlineSnapshot(`
      {
        "Adult Learn to Sail": {
          "expenses": 281618,
          "net": 78382,
          "revenue": 360000,
        },
        "Charters": {
          "expenses": 18000,
          "net": 582000,
          "revenue": 600000,
        },
        "Merchandise": {
          "expenses": 265000,
          "net": 235000,
          "revenue": 500000,
        },
        "Organization": {
          "expenses": 18866443,
          "net": 0,
          "revenue": 0,
        },
        "Storage": {
          "expenses": 72000,
          "net": 2328000,
          "revenue": 2400000,
        },
        "Summer Camp": {
          "expenses": 2020124,
          "net": 247876,
          "revenue": 2268000,
        },
        "Youth Racing": {
          "expenses": 3905039,
          "net": -715039,
          "revenue": 3190000,
        },
      }
    `);
  });
});
