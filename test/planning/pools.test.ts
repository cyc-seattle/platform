import { describe, expect, it } from "vitest";
import {
  A,
  budgetLine,
  charge,
  emptyPlan,
  offering,
  pnlOf,
  pool,
  product,
  allocateAll,
  indirectCostRate,
  setRate,
  total,
  withRate,
  computePlan,
} from "./fixtures.ts";

/**
 * Two programs' offerings with 30,000 and 10,000 of costs, and fees that differ from them, and a
 * charter that has `charter` revenue and costs.
 */
function plan(charter: { revenue?: number; costs?: number } = {}) {
  const camp = product();
  const racing = product();
  const charters = product({ kind: "charter" });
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
  it("charges each product's offerings its rate × their own MTDC, over the pools' lines, keeping their accounts", () => {
    const { big, small, hire, data } = plan();
    const ga = withPool(data, 12_000);
    const out = computePlan(withRate(data, 0.3));
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id })).toBe(9000);
    expect(total(out, { account_id: A.insurance, cost_center_id: small.id })).toBe(3000);
    expect(total(out, { account_id: A.insurance, cost_center_id: hire.id })).toBe(0);
    expect(total(out, { line: `pool:${ga.id}:budget` })).toBe(12_000);
    expect(total(out, { cost_center_type: "pool" })).toBe(0);
    expect(out.organization.indirect).toEqual({
      indirect_cents: 12_000,
      recovered_cents: 12_000,
      under_recovered_cents: 0,
      full_recovery_rate: 0.3,
    });
    // Named for the pooled line, with its pool in a field of its own.
    const share = out.lines.find((l) => l.cost_center_id === big.id && l.line_key.startsWith("pool:"));
    expect([share?.line_name, share?.pool_id]).toEqual(["A line", ga.id]);
  });

  it("gives each product its own rate", () => {
    const { big, small, data } = plan();
    withPool(data, 12_000);
    setRate(data, big.product_id, 0.2);
    setRate(data, small.product_id, 0.5);
    const out = computePlan(data);
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id })).toBe(6000);
    expect(total(out, { account_id: A.insurance, cost_center_id: small.id })).toBe(5000);
  });

  it("leaves what the rates don't recover on the organization, under-recovered", () => {
    const { big, data } = plan();
    const ga = withPool(data, 12_000);
    const out = computePlan(withRate(data, 0.1));
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id })).toBe(3000);
    const left = out.lines.filter((l) => l.line_key.startsWith(`unrecovered:${ga.id}:budget`));
    expect(left.map((l) => [l.cost_center_type, l.amount_cents, l.line_name, l.pool_id])).toEqual([
      ["org", 8000, "A line", ga.id],
    ]);
    expect(out.organization.indirect.under_recovered_cents).toBe(8000);
  });

  it("credits the organization with what the rates over-recover", () => {
    const { data } = plan();
    const ga = withPool(data, 12_000);
    const out = computePlan(withRate(data, 0.4));
    const left = out.lines.filter((l) => l.line_key.startsWith(`unrecovered:${ga.id}:budget`));
    expect(left.map((l) => [l.amount_cents, l.line_name])).toEqual([[-4000, "A line"]]);
    expect(out.organization.indirect.under_recovered_cents).toBe(-4000);
  });

  it("doesn't change one program's charge when another program's year changes", () => {
    const { big, small, data } = plan();
    withPool(data, 12_000);
    withRate(data, 0.3);
    const before = total(computePlan(data), { cost_center_id: big.id, account_id: A.insurance });
    data.plan_budget_lines.push(
      budgetLine({
        account_id: A.rent,
        amount_cents: 50_000,
        cost_center_type: "offering",
        cost_center_id: small.id,
      }),
    );
    expect(total(computePlan(data), { cost_center_id: big.id, account_id: A.insurance })).toBe(before);
  });

  it("charges a product other than a program its own rate, which may be 0", () => {
    const { big, hire, data } = plan({ revenue: 5000, costs: 1000 });
    withPool(data, 12_000);
    withRate(data, 0.3);
    expect(total(computePlan(data), { account_id: A.insurance, cost_center_id: big.id })).toBe(9000);
    expect(pnlOf(computePlan(data), hire.id).net_cents).toBe(3700);
    setRate(data, hire.product_id, 0);
    expect(pnlOf(computePlan(data), hire.id).net_cents).toBe(4000);
    expect(computePlan(data).organization.indirect.full_recovery_rate).toBeCloseTo(12_000 / 41_000);
  });

  it("leaves the organization's net as it is, whatever the rates", () => {
    const { data } = plan({ revenue: 5000 });
    withPool(data, 12_000);
    const net = (rate: number) => computePlan(withRate(data, rate)).organization.change_in_net_assets_cents;
    expect(net(0.5)).toBe(net(0));
  });

  it("splits a rate over every pool by its size", () => {
    const { big, data } = plan();
    const ga = withPool(data, 9000);
    const admin = withPool(data, 3000, "Program admin");
    const out = computePlan(withRate(data, 0.2));
    expect(total(out, { line: `pool:${ga.id}`, cost_center_id: big.id })).toBe(4500);
    expect(total(out, { line: `pool:${admin.id}`, cost_center_id: big.id })).toBe(1500);
  });

  it("counts no pool's split in another pool's base", () => {
    const { big, data } = plan();
    withPool(data, 1_000_000, "First");
    const second = withPool(data, 1000, "Second");
    expect(total(computePlan(allocateAll(data)), { line: `pool:${second.id}`, cost_center_id: big.id })).toBe(750);
  });

  it("warns about a product with two rates, and counts the first", () => {
    const { big, data } = plan();
    withPool(data, 12_000);
    withRate(data, 0.3);
    data.plan_indirect_cost_rates.push(indirectCostRate(big.product_id, 0.9));
    const out = computePlan(data);
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id })).toBe(9000);
    expect(out.warnings.map((w) => w.code)).toContain("many_indirect_cost_rates");
  });

  it("warns about a product with no rate, and charges it none", () => {
    const { big, data } = plan();
    withPool(data, 12_000);
    const out = computePlan(data);
    expect(total(out, { cost_center_id: big.id, account_id: A.insurance })).toBe(0);
    expect(total(out, { cost_center_type: "org", account_id: A.insurance })).toBe(12_000);
    expect(out.warnings.map((w) => w.code)).toContain("no_indirect_cost_rate");
  });

  it("charges nothing, with a warning, when there are no indirect costs", () => {
    const { big, data } = plan();
    const out = computePlan(withRate(data, 0.3));
    expect(pnlOf(out, big.id).expense_cents).toBe(30_000);
    expect(out.warnings.map((w) => w.code)).toContain("no_indirect_costs");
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
    const out = computePlan(withRate(data, 0.3));
    expect(total(out, { account_id: A.insurance, cost_center_id: big.id, line: "pool:" })).toBe(9000);
    expect(out.organization.indirect.full_recovery_rate).toBe(0.3);
  });

  it("counts the card fees an offering pays in its MTDC", () => {
    const { big, data } = plan();
    withPool(data, 12_000);
    data.plan_revenue_charges.push(charge({ name: "Card fees", rate: 0.05 }));
    const out = computePlan(withRate(data, 0.3));
    // 0.3 × (30,000 of rent + 3000 of card fees on its 60,000 of fees).
    expect(total(out, { line: "pool:", cost_center_id: big.id })).toBe(9900);
  });

  it("gives no rate that recovers every indirect cost when no offering has MTDC", () => {
    const ga = pool();
    const data = emptyPlan({
      plan_pools: [ga],
      plan_budget_lines: [budgetLine({ amount_cents: 500, cost_center_type: "pool", cost_center_id: ga.id })],
    });
    const out = computePlan(data);
    expect(total(out, { cost_center_type: "org" })).toBe(500);
    expect(out.organization.indirect.full_recovery_rate).toBeNull();
  });
});
