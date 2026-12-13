import { describe, expect, it } from "vitest";
import { A, budgetLine, charge, emptyPlan, offering, pnlOf, pool, product, total, computePlan } from "./fixtures.ts";

/**
 * Two programs' offerings with 30,000 and 10,000 of costs, and fees that differ from them, and a
 * charter that has `charter` revenue and costs.
 */
function plan(charter: { revenue?: number; costs?: number } = {}) {
  const camp = product();
  const racing = product();
  const charters = product({ kind: "charter", name: "Charters" });
  const big = offering(camp.id, { target_enrollment: 1, price_cents: 60_000 });
  const small = offering(racing.id, { target_enrollment: 1, price_cents: 5000 });
  const hire = offering(charters.id);
  const on = (key: string) => ({ cost_center_type: "offering" as const, cost_center_id: key });
  const data = emptyPlan({
    products: [camp, racing, charters],
    plan_offerings: [big, small, hire],
    plan_budget_lines: [
      budgetLine({ account_id: A.rent, amount_cents: 30_000, ...on(big.id) }),
      budgetLine({ account_id: A.rent, amount_cents: 10_000, ...on(small.id) }),
      budgetLine({ account_id: A.charterRevenue, amount_cents: charter.revenue ?? 0, ...on(hire.id) }),
      budgetLine({ account_id: A.rent, amount_cents: charter.costs ?? 0, ...on(hire.id) }),
    ],
  });
  return { big, small, hire, data };
}

function withPool(data: ReturnType<typeof plan>["data"], amount: number, name = "G&A") {
  const p = pool({ name });
  data.plan_pools.push(p);
  data.plan_budget_lines.push(budgetLine({ amount_cents: amount, cost_center_type: "pool", cost_center_id: p.id }));
  return p;
}

describe("indirect costs", () => {
  it("allocates them to the program offerings by MTDC share, over the pools' lines, keeping their accounts", () => {
    const { big, small, hire, data } = plan();
    const ga = withPool(data, 12_000);
    const out = computePlan(data);
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id })).toBe(9000);
    expect(total(out, { account_id: A.insurance, cost_center_id: small.id })).toBe(3000);
    expect(total(out, { line: `pool:${ga.id}:budget` })).toBe(12_000);
    expect(total(out, { cost_center_type: "pool" })).toBe(0);
    expect(total(out, { cost_center_type: "org" })).toBe(0);
    expect(out.organization.indirect).toEqual({
      indirect_cents: 12_000,
      allocated_cents: 12_000,
      unallocated_cents: 0,
      program_mtdc_cents: 40_000,
      indirect_cost_rate: 0.3,
    });
    // Named for the pooled line, with its pool in a field of its own.
    const share = out.lines.find((l) => l.cost_center_id === big.id && l.line_key.startsWith("pool:"));
    expect([share?.line_name, share?.pool_id]).toEqual(["A line", ga.id]);
    // The offering's MTDC share, which its P&L states once (cyc-seattle/platform#552).
    expect(share?.explanation).toBe("$90.00 = $120.00 A line × MTDC share");
    expect(out.pnl.find((p) => p.subject_id === big.id)?.expense_explanation).toContain(
      "× $300.00 MTDC ÷ $400.00 programs' MTDC",
    );
    expect(total(out, { account_id: A.insurance, cost_center_id: hire.id })).toBe(0);
  });

  it("gives a product that isn't a program none, so its net is its own", () => {
    const { hire, data } = plan({ revenue: 5000, costs: 1000 });
    withPool(data, 12_000);
    const out = computePlan(data);
    expect(pnlOf(out, hire.id).net_cents).toBe(4000);
    expect(pnlOf(out, hire.id).expense_explanation.split("\n")).toContain(
      "$0.00 indirect costs: Charters isn't a program",
    );
    expect(out.organization.indirect.indirect_cost_rate).toBe(0.3);
  });

  it("moves one program's share when another program's MTDC changes", () => {
    const { big, small, data } = plan();
    withPool(data, 12_000);
    data.plan_budget_lines.push(
      budgetLine({ account_id: A.rent, amount_cents: 20_000, cost_center_type: "offering", cost_center_id: small.id }),
    );
    // 30,000 of 60,000 MTDC.
    expect(total(computePlan(data), { cost_center_id: big.id, account_id: A.insurance })).toBe(6000);
  });

  it("leaves the organization's net as it is", () => {
    const { data } = plan({ revenue: 5000 });
    const before = computePlan(data).organization.change_in_net_assets_cents;
    withPool(data, 12_000);
    expect(computePlan(data).organization.change_in_net_assets_cents).toBe(before - 12_000);
  });

  it("splits each offering's share over every pool by its size", () => {
    const { big, data } = plan();
    const ga = withPool(data, 9000);
    const admin = withPool(data, 3000, "Program admin");
    const out = computePlan(data);
    expect(total(out, { line: `pool:${ga.id}`, cost_center_id: big.id })).toBe(6750);
    expect(total(out, { line: `pool:${admin.id}`, cost_center_id: big.id })).toBe(2250);
  });

  it("adds up each offering's share and each pooled line to the cent", () => {
    const { big, small, data } = plan();
    data.plan_budget_lines.push(
      budgetLine({ account_id: A.rent, amount_cents: 1, cost_center_type: "offering", cost_center_id: small.id }),
    );
    const lines = [withPool(data, 1001), withPool(data, 1003, "Second"), withPool(data, 997, "Third")];
    const out = computePlan(data);
    for (const p of lines) {
      const amount = Number(data.plan_budget_lines.find((l) => l.cost_center_id === p.id)!.amount_cents);
      expect(total(out, { line: `pool:${p.id}` })).toBe(amount);
    }
    const share = (o: string) => total(out, { line: "pool:", cost_center_id: o });
    expect(share(big.id) + share(small.id)).toBe(3001);
    // 3001 × 30,000 ÷ 40,001, rounded.
    expect(share(big.id)).toBe(2251);
  });

  it("counts no pool's split in another pool's base", () => {
    const { big, data } = plan();
    withPool(data, 1_000_000, "First");
    const second = withPool(data, 1000, "Second");
    expect(total(computePlan(data), { line: `pool:${second.id}`, cost_center_id: big.id })).toBe(750);
  });

  it("allocates nothing when there are no indirect costs", () => {
    const { big, data } = plan();
    const out = computePlan(data);
    expect(pnlOf(out, big.id).expense_cents).toBe(30_000);
    expect(out.organization.indirect.allocated_cents).toBe(0);
  });

  it("charges nothing on a cost on an account excluded from MTDC", () => {
    const { big, data } = plan();
    withPool(data, 12_000);
    data.accounts = data.accounts.map((a) => (a.id === A.equipment ? { ...a, included_in_mtdc: false } : a));
    data.plan_budget_lines.push(
      budgetLine({
        account_id: A.equipment,
        amount_cents: 50_000,
        cost_center_type: "offering",
        cost_center_id: big.id,
      }),
    );
    const out = computePlan(data);
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id, line: "pool:" })).toBe(9000);
    expect(out.organization.indirect.indirect_cost_rate).toBe(0.3);
  });

  it("counts the card fees an offering pays in its MTDC", () => {
    const { big, data } = plan();
    withPool(data, 12_000);
    data.plan_revenue_charges.push(charge({ name: "Card fees", rate: 0.05 }));
    const out = computePlan(data);
    // 12,000 × (30,000 of rent + 3000 of card fees) ÷ (33,000 + 10,250).
    expect(total(out, { line: "pool:", cost_center_id: big.id })).toBe(9156);
  });

  it("leaves them on the organization, with a warning, when no program has MTDC", () => {
    const ga = pool();
    const data = emptyPlan({
      plan_pools: [ga],
      plan_budget_lines: [budgetLine({ amount_cents: 500, cost_center_type: "pool", cost_center_id: ga.id })],
    });
    const out = computePlan(data);
    expect(out.lines.filter((l) => l.cost_center_type === "org").map((l) => [l.line_key, l.amount_cents])).toEqual([
      [`unallocated:${ga.id}:budget:${data.plan_budget_lines[0]!.id}`, 500],
    ]);
    expect(out.organization.indirect).toEqual({
      indirect_cents: 500,
      allocated_cents: 0,
      unallocated_cents: 500,
      program_mtdc_cents: 0,
      indirect_cost_rate: null,
    });
    expect(out.warnings.map((w) => w.code)).toContain("no_program_mtdc");
  });
});
