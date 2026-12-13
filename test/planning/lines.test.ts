import { describe, expect, it } from "vitest";
import {
  A,
  activity,
  block,
  budgetLine,
  emptyPlan,
  excludeFromMtdc,
  laborLine,
  offering,
  pnlOf,
  pool,
  position,
  product,
  payrollTax,
  staffLevel,
  total,
  computePlan,
} from "./fixtures.ts";

function twoOfferings() {
  const p = product();
  const spring = offering(p.id, {
    starts_on: "2027-04-01",
    ends_on: "2027-05-31",
    target_enrollment: 10,
    price_cents: 30_000,
  });
  const summer = offering(p.id, {
    starts_on: "2027-06-01",
    ends_on: "2027-08-31",
    target_enrollment: 10,
    price_cents: 10_000,
  });
  return { p, spring, summer, data: emptyPlan({ products: [p], plan_offerings: [spring, summer] }) };
}

describe("budget lines", () => {
  it("books a line's amount for the plan year", () => {
    const data = emptyPlan({ plan_budget_lines: [budgetLine({ amount_cents: 120_000 })] });
    const out = computePlan(data);
    expect(out.lines).toHaveLength(1);
    expect(total(out, { cost_center_type: "org", account_id: A.insurance })).toBe(120_000);
  });

  it("skips another fiscal year's lines", () => {
    const data = emptyPlan({ plan_budget_lines: [budgetLine({ amount_cents: 1000, fiscal_year: 2028 })] });
    expect(computePlan(data).lines).toEqual([]);
  });

  it("books a capital purchase as a cost in the year it's bought, outside MTDC when its account is excluded", () => {
    const { spring, data } = twoOfferings();
    data.plan_budget_lines = [
      budgetLine({
        account_id: A.equipment,
        amount_cents: 2_400_000,
        cost_center_type: "offering",
        cost_center_id: spring.id,
      }),
    ];
    const out = computePlan(excludeFromMtdc(data, A.equipment));
    expect(total(out, { account_id: A.equipment })).toBe(2_400_000);
    expect(pnlOf(out, spring.id).mtdc_cents).toBe(0);
  });

  it("spreads a product's line to its offerings by MTDC, which leaves out costs on accounts excluded from it", () => {
    const { p, spring, summer, data } = twoOfferings();
    data.plan_budget_lines = [
      budgetLine({
        account_id: A.rent,
        amount_cents: 30_000,
        cost_center_type: "offering",
        cost_center_id: spring.id,
      }),
      budgetLine({
        account_id: A.rent,
        amount_cents: 10_000,
        cost_center_type: "offering",
        cost_center_id: summer.id,
      }),
      budgetLine({
        account_id: A.scholarships,
        amount_cents: 90_000,
        cost_center_type: "offering",
        cost_center_id: summer.id,
      }),
      budgetLine({ amount_cents: 8000, cost_center_type: "product", cost_center_id: p.id }),
    ];
    const out = computePlan(excludeFromMtdc(data, A.scholarships));
    expect(total(out, { account_id: A.insurance, cost_center_id: spring.id })).toBe(6000);
    expect(total(out, { account_id: A.insurance, cost_center_id: summer.id })).toBe(2000);
    expect(pnlOf(out, summer.id).mtdc_cents).toBe(10_000 + 2000);
  });

  it("keeps a product's line at the product when it has no offering in the year", () => {
    const p = product();
    const data = emptyPlan({
      products: [p],
      plan_budget_lines: [budgetLine({ amount_cents: 1200, cost_center_type: "product", cost_center_id: p.id })],
    });
    const out = computePlan(data);
    expect(total(out, { cost_center_type: "product", cost_center_id: p.id })).toBe(1200);
    expect(pnlOf(out, p.id, "product").expense_cents).toBe(1200);
    expect(out.warnings.map((w) => w.code)).toContain("product_without_offerings");
  });

  it("warns about, and skips, a line to a missing cost center", () => {
    const data = emptyPlan({
      plan_budget_lines: [budgetLine({ amount_cents: 100, cost_center_type: "offering", cost_center_id: "nope" })],
    });
    const out = computePlan(data);
    expect(out.lines).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toContain("unknown_cost_center");
  });
});

describe("labor lines", () => {
  it("prices hours at the staff level's rate", () => {
    const { spring, data } = twoOfferings();
    const level = staffLevel({ hourly_rate_cents: 2500 });
    data.plan_staff_levels = [level];
    data.plan_labor_lines = [
      laborLine(level.staff_level_id, { hours: 40, cost_center_type: "offering", cost_center_id: spring.id }),
    ];
    expect(total(computePlan(data), { line: "labor", cost_center_id: spring.id })).toBe(100_000);
  });

  it("stores its hours at the staff level's rate", () => {
    const { data } = twoOfferings();
    const level = staffLevel({ staff_level_id: "head", hourly_rate_cents: 2500 });
    data.staff_levels = [{ id: "head", name: "Head Instructor", role_id: "instructor", grade: "head" }];
    data.plan_staff_levels = [level];
    data.plan_labor_lines = [laborLine("head", { name: "Training", hours: 4 })];
    const [line] = computePlan(data).lines.filter((l) => l.line_key.startsWith("labor:"));
    expect(line?.how).toMatchObject({ calculated_as: "quantity_at_rate", quantity: 4, unit_rate_cents: 2500 });
  });

  it("leaves out a line whose staff level has no rate in the Operations Plan, and says so", () => {
    const { data } = twoOfferings();
    data.plan_labor_lines = [laborLine("unpriced", { hours: 4 })];
    const out = computePlan(data);
    expect(out.lines.filter((l) => l.line_key.startsWith("labor:"))).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toContain("unknown_staff_level");
  });
});

describe("payroll tax", () => {
  it("charges the year's rate on every wage, where the wage is booked", () => {
    const { spring, data } = twoOfferings();
    const level = staffLevel({ hourly_rate_cents: 2500 });
    data.plan_staff_levels = [level];
    data.plan_labor_lines = [
      laborLine(level.staff_level_id, { hours: 40, cost_center_type: "offering", cost_center_id: spring.id }),
      laborLine(level.staff_level_id, { hours: 10 }),
    ];
    data.plan_budget_lines = [
      budgetLine({ amount_cents: 50_000, cost_center_type: "offering", cost_center_id: spring.id }),
    ];
    data.plan_payroll_taxes = [payrollTax()];
    const out = computePlan(data);
    expect(total(out, { line: "payroll_tax", account_id: A.payrollTax, cost_center_id: spring.id })).toBe(10_000);
    expect(total(out, { line: "payroll_tax", cost_center_type: "org" })).toBe(2500);
    expect(pnlOf(out, spring.id).mtdc_cents).toBe(100_000 + 10_000 + 50_000);
  });
});

describe("Form 990 lines", () => {
  it("warns about a revenue or expense account a line is booked to with no Form 990 line", () => {
    const data = emptyPlan({ plan_budget_lines: [budgetLine({ account_id: A.rent, amount_cents: 1000 })] });
    expect(computePlan(data).warnings.map((w) => w.code)).not.toContain("no_form_990_line");
    data.accounts = data.accounts.map((a) => (a.id === A.rent ? { ...a, form_990_line_id: null } : a));
    expect(computePlan(data).warnings).toContainEqual(
      expect.objectContaining({
        code: "no_form_990_line",
        message: "6150 acct-rent has no Form 990 line.",
        subject_id: A.rent,
      }),
    );
  });
});

describe("line names", () => {
  it("say in plain words what each line is", () => {
    const p = product();
    const ga = pool({ name: "Management and general" });
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const director = position({ name: "Director" });
    const o = offering(p.id, { target_enrollment: 1, price_cents: 100_000 });
    const practice = activity(o.id);
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_activities: [practice],
      ...block([practice], { staff: [{ position_id: director.id }] }),
      plan_staff_levels: [level],
      plan_salaried_positions: [director],
      plan_salaried_bookings: [
        {
          id: "b",
          plan_id: "v1",
          position_id: director.id,
          product_id: null,
          program_area_id: null,
          pool_id: ga.id,
          hours: 1,
        },
      ],
      plan_pools: [ga],
      plan_payroll_taxes: [payrollTax()],
      plan_budget_lines: [
        budgetLine({ name: "Office", amount_cents: 1000, cost_center_type: "pool", cost_center_id: ga.id }),
      ],
    });
    const lines = computePlan(data).lines;
    const names = new Set(lines.map((l) => l.line_name));
    for (const name of ["Revenue", "Director: coaching", "Payroll tax", "Office", "Director: Management and general"]) {
      expect(names, name).toContain(name);
    }
    // An offering's indirect costs are named for the pooled line, with the pool in its own field.
    const shares = lines.filter((l) => l.cost_center_id === o.id && l.pool_id !== null);
    expect(shares.map((l) => l.line_name).sort()).toEqual([
      "Director: Management and general",
      "Office",
      "Payroll tax",
    ]);
    expect(shares.every((l) => l.pool_id === ga.id)).toBe(true);
  });
});

describe("lines that move a cost off a program area's programs", () => {
  /** `line` in a program area's plan (v1), or the Operations Plan (v2). */
  function planWith(line: Parameters<typeof budgetLine>[0], version = "v1") {
    const data = emptyPlan({
      plans: [
        { id: "v1", kind: "program_area", program_area_id: "area" },
        { id: "v2", kind: "operations", program_area_id: null },
      ],
      plan_pools: [pool({ id: "ga", plan_id: "v2" })],
      plan_budget_lines: [budgetLine({ name: "Storage", plan_id: version, ...line })],
    });
    return data;
  }
  const shifts = (data: ReturnType<typeof planWith>) =>
    computePlan(data)
      .warnings.filter((w) => w.code === "cost_off_programs")
      .map((w) => ({ message: w.message, plan_id: w.plan_id }));

  it("warns about a Program Plan line charged to an indirect cost pool, Fundraising or the organization", () => {
    expect(shifts(planWith({ cost_center_type: "org", account_id: A.programRevenue }))).toEqual([
      { message: "Storage is charged to A club.", plan_id: "v1" },
    ]);
    expect(shifts(planWith({ cost_center_type: "pool", cost_center_id: "ga" }))).toEqual([
      { message: "Storage is charged to an indirect cost pool.", plan_id: "v1" },
    ]);
    expect(shifts(planWith({ cost_center_type: "fundraising" }))).toEqual([
      { message: "Storage is charged to Fundraising.", plan_id: "v1" },
    ]);
  });

  it("never warns about the Operations Plan's lines", () => {
    expect(shifts(planWith({ cost_center_type: "pool", cost_center_id: "ga" }, "v2"))).toEqual([]);
  });
});

describe("a cost on the organization", () => {
  it("warns in any plan, since no program bears it", () => {
    const out = computePlan(emptyPlan({ plan_budget_lines: [budgetLine({ name: "Storage", amount_cents: 1000 })] }));
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "expense_on_organization",
        message:
          "Storage is charged to A club, so no program pays it. Charge it to a program, a program area, a pool, " +
          "or Fundraising.",
      }),
    );
  });

  it("never warns about revenue on the organization", () => {
    const out = computePlan(
      emptyPlan({ plan_budget_lines: [budgetLine({ account_id: A.programRevenue, amount_cents: 1000 })] }),
    );
    expect(out.warnings.map((w) => w.code)).not.toContain("expense_on_organization");
  });
});

describe("Fundraising", () => {
  it("bears its costs itself, as fundraising, never spread to programs", () => {
    const p = product();
    const o = offering(p.id, { target_enrollment: 1, price_cents: 100_000 });
    const ga = pool();
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [o],
        plan_pools: [ga],
        plan_budget_lines: [
          budgetLine({ name: "Gala", amount_cents: 5000, cost_center_type: "fundraising", function: "management" }),
          budgetLine({ amount_cents: 1000, cost_center_type: "offering", cost_center_id: o.id }),
        ],
      }),
    );
    const gala = out.lines.filter((l) => l.line_name === "Gala");
    expect(gala).toEqual([
      expect.objectContaining({ cost_center_type: "fundraising", cost_center_id: null, function: "fundraising" }),
    ]);
    expect(gala[0]!.amount_cents).toBe(5000);
    expect(out.warnings.map((w) => w.code)).not.toContain("expense_on_organization");
  });
});
