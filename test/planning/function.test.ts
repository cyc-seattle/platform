import { describe, expect, it } from "vitest";
import type { PlanData } from "../../src/planning/index.ts";
import {
  A,
  budgetLine,
  emptyPlan,
  laborLine,
  offering,
  pool,
  position,
  product,
  payrollTax,
  staffLevel,
  computePlan,
} from "./fixtures.ts";

function defaultTo(data: PlanData, accountId: string, fn: "program" | "management" | "fundraising"): void {
  const account = data.accounts.find((a) => a.id === accountId);
  if (account === undefined) throw new Error(`No account ${accountId}`);
  account.default_function = fn;
}

function oneOffering() {
  const p = product();
  const o = offering(p.id, { target_enrollment: 10, price_cents: 10_000 });
  return { o, data: emptyPlan({ products: [p], plan_offerings: [o] }) };
}

describe("function", () => {
  it("counts a coach wage charged to an offering as program, though its account defaults to management", () => {
    const { o, data } = oneOffering();
    defaultTo(data, A.coachWages, "management");
    defaultTo(data, A.payrollTax, "management");
    const level = staffLevel();
    data.plan_staff_levels = [level];
    data.plan_payroll_taxes = [payrollTax()];
    data.plan_labor_lines = [
      laborLine(level.staff_level_id, { cost_center_type: "offering", cost_center_id: o.id, hours: 100 }),
    ];
    const out = computePlan(data);
    const wage = out.lines.find((l) => l.line_key.startsWith("labor:"));
    const tax = out.lines.find((l) => l.line_key.startsWith("payroll_tax:"));
    expect(wage?.function).toBe("program");
    expect(tax?.function).toBe("program");
  });

  it("keeps a pool's management account as management in each offering's share", () => {
    const { o, data } = oneOffering();
    const ga = pool();
    data.plan_pools = [ga];
    data.plan_budget_lines = [
      budgetLine({ account_id: A.travel, cost_center_type: "offering", cost_center_id: o.id, amount_cents: 1000 }),
      budgetLine({ cost_center_type: "pool", cost_center_id: ga.id, amount_cents: 50_000 }),
    ];
    const shares = computePlan(data).lines.filter((l) => l.line_key.startsWith("pool:"));
    expect(shares.length).toBeGreaterThan(0);
    for (const s of shares) {
      expect(s.cost_center_type).toBe("offering");
      expect(s.function).toBe("management");
    }
  });

  it("gives every line in a pool its pool's function, which its shares keep", () => {
    const { o, data } = oneOffering();
    const admin = pool({ name: "Program admin", function: "program" });
    const director = position({ name: "Director", annual_salary_cents: 60_000 });
    data.plan_pools = [admin];
    data.plan_salaried_positions = [director];
    data.plan_salaried_bookings = [
      {
        id: "b",
        plan_id: "v1",
        position_id: director.id,
        product_id: null,
        program_area_id: null,
        pool_id: admin.id,
        hours: 100,
      },
    ];
    data.plan_budget_lines = [
      budgetLine({ account_id: A.travel, cost_center_type: "offering", cost_center_id: o.id, amount_cents: 1000 }),
      // Its account and its own function say management, but it's in program admin.
      budgetLine({ cost_center_type: "pool", cost_center_id: admin.id, function: "management", amount_cents: 50_000 }),
    ];
    const lines = computePlan(data).lines.filter((l) => l.pool_id === admin.id);
    expect(new Set(lines.map((l) => l.cost_center_type))).toEqual(new Set(["offering"]));
    expect(new Set(lines.map((l) => l.line_name))).toEqual(new Set(["A line", "Director: Program admin"]));
    expect(lines.every((l) => l.function === "program")).toBe(true);
  });

  it("gives a line on the organization its account's default, or management", () => {
    const data = emptyPlan({
      plan_budget_lines: [
        budgetLine({ account_id: A.coachWages, amount_cents: 1000 }),
        budgetLine({ account_id: A.rent, amount_cents: 1000 }),
      ],
    });
    const out = computePlan(data);
    expect(out.lines.find((l) => l.account_id === A.coachWages)?.function).toBe("program");
    expect(out.lines.find((l) => l.account_id === A.rent)?.function).toBe("management");
  });

  it("gives revenue no function, whatever its account's default, since only expenses have one", () => {
    const { data } = oneOffering();
    defaultTo(data, A.programRevenue, "fundraising");
    const revenue = computePlan(data).lines.find((l) => l.account_id === A.programRevenue);
    expect(revenue?.function).toBeNull();
  });

  it("lets a line's own function win over its cost center", () => {
    const { o, data } = oneOffering();
    data.plan_budget_lines = [
      budgetLine({ cost_center_type: "offering", cost_center_id: o.id, function: "fundraising", amount_cents: 1000 }),
    ];
    const line = computePlan(data).lines.find((l) => l.line_key.startsWith("budget:"));
    expect(line?.function).toBe("fundraising");
  });
});
