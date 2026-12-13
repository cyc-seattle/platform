import { describe, expect, it } from "vitest";
import { type PlanBonusOwner, type PlanData } from "../../src/planning/index.ts";
import {
  A,
  F990,
  activity,
  given,
  area,
  block,
  blocks,
  budgetLine,
  charge,
  emptyPlan,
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

function owner(overrides: Partial<PlanBonusOwner> = {}): PlanBonusOwner {
  return {
    id: "owner",
    plan_id: "v1",
    role_name: "Director",
    account_id: A.bonus,
    position_id: null,
    ...overrides,
  };
}

function owns(productId: string, ownerId = "owner", bonus_rate = 0.5, shared_cost_rate = 0) {
  return {
    id: `bp-${productId}`,
    plan_id: "v1",
    key: `bp-${productId}`,
    bonus_owner_id: ownerId,
    product_id: productId,
    bonus_rate,
    shared_cost_rate,
  };
}

/** One program with offerings that each take in `revenue` and cost `cost`. */
function programs(rows: { revenue: number; cost: number }[], extra: Partial<PlanData> = {}) {
  const p = product();
  const offerings = rows.map((r) => offering(p.id, { target_enrollment: 1, price_cents: r.revenue }));
  return emptyPlan({
    products: [p],
    plan_offerings: offerings,
    plan_budget_lines: rows.map((r, i) =>
      budgetLine({
        account_id: A.rent,
        amount_cents: r.cost,
        cost_center_type: "offering",
        cost_center_id: offerings[i]!.id,
      }),
    ),
    plan_bonus_owner_products: [owns(p.id)],
    ...extra,
  });
}

describe("bonus bases", () => {
  // Takes in 3000000, costs 2000000, all of it MTDC, with a 600000 pool, and the owner's shared cost rate is 0.3.
  function withPool(extra: Partial<PlanData> = {}, shared = 0.3) {
    const ga = pool();
    const data = programs([{ revenue: 3_000_000, cost: 2_000_000 }], {
      plan_bonus_owners: [owner()],
      plan_pools: [ga],
      ...extra,
    });
    data.plan_bonus_owner_products = [owns(data.products[0]!.id, "owner", 0.5, shared)];
    data.plan_budget_lines.push(budgetLine({ amount_cents: 600_000, cost_center_type: "pool", cost_center_id: ga.id }));
    return data;
  }

  it("takes the shared cost rate × MTDC, whatever the indirect costs", () => {
    // 0.5 × (3000000 − 2000000 − 0.3 × 2000000).
    const data = withPool();
    const out = computePlan(data);
    expect(total(out, { line: "bonus:" })).toBe(200_000);
    expect(out.bonuses.map((b) => [b.net_cents, b.bonus_rate])).toEqual([[400_000, 0.5]]);
    data.plan_budget_lines.at(-1)!.amount_cents = 1_200_000;
    expect(total(computePlan(data), { line: "bonus:" })).toBe(200_000);
  });

  it("never moves with another program's year", () => {
    const data = withPool();
    const before = total(computePlan(data), { line: "bonus:" });
    const other = product();
    const theirs = offering(other.id, { target_enrollment: 1, price_cents: 10_000 });
    data.products.push(other);
    data.plan_offerings.push(theirs);
    data.plan_budget_lines.push(
      budgetLine({
        account_id: A.rent,
        amount_cents: 5_000_000,
        cost_center_type: "offering",
        cost_center_id: theirs.id,
      }),
    );
    expect(total(computePlan(data), { line: "bonus:" })).toBe(before);
  });

  it("earns each program's own rates, and lets one program's loss offset another's gain", () => {
    const gain = product({ name: "Race team" });
    const loss = product({ name: "Clinic" });
    const g = offering(gain.id, { target_enrollment: 1, price_cents: 1_000_000 });
    const l = offering(loss.id, { target_enrollment: 1, price_cents: 100_000 });
    const data = emptyPlan({
      products: [gain, loss],
      plan_offerings: [g, l],
      plan_budget_lines: [
        budgetLine({ account_id: A.rent, amount_cents: 500_000, cost_center_type: "offering", cost_center_id: l.id }),
      ],
      plan_bonus_owners: [owner()],
      plan_bonus_owner_products: [owns(gain.id, "owner", 0.1), owns(loss.id, "owner", 0.2, 0.5)],
    });
    const out = computePlan(data);
    // 0.1 × 1000000 + 0.2 × (100000 − 500000 − 0.5 × 500000) is below zero.
    expect(total(out, { line: "bonus:" })).toBe(0);
    expect(out.bonuses[0]!.bonus_explanation.split("\n")).toEqual([
      "$0.00: its programs' parts come to −$300.00",
      "−$300.00 = $1,000.00 Race team − $1,300.00 Clinic",
      "$1,000.00 = 10% × $10,000.00 Race team bonus base",
      "$10,000.00 Race team bonus base = $10,000.00 revenue − $0.00 direct costs",
      "−$1,300.00 = 20% × −$6,500.00 Clinic bonus base",
      "−$6,500.00 Clinic bonus base = $1,000.00 revenue − $5,000.00 direct costs − $2,500.00 shared costs",
      "$2,500.00 Clinic shared costs = 50% shared cost rate × $5,000.00 bonus direct costs",
    ]);
    expect(out.bonuses.map((b) => [b.net_cents, b.bonus_rate])).toEqual([[350_000, null]]);
  });

  it("never lets a scholarship lower it", () => {
    const scholarships = (line: string) =>
      computePlan(
        withPool(
          {
            plan_revenue_charges: [charge({ name: "Scholarships", rate: 0.1, account_id: A.scholarships })],
            accounts: emptyPlan().accounts.map((a) => (a.id === A.scholarships ? { ...a, form_990_line_id: line } : a)),
          },
          0,
        ),
      );
    // Found by the Form 990 line its account is on, Part IX line 2.
    expect(total(scholarships(F990.grantsToIndividuals), { line: "bonus:" })).toBe(500_000);
    expect(total(scholarships(F990.otherExpenses), { line: "bonus:" })).toBe(350_000);
  });

  it("never counts one bonus in another's base", () => {
    const data = programs([{ revenue: 1_000_000, cost: 0 }], {
      plan_bonus_owners: [owner(), owner({ id: "second" })],
    });
    data.plan_bonus_owner_products.push(owns(data.products[0]!.id, "second"));
    data.plan_bonus_owner_products[1]!.id = "bp-second";
    const out = computePlan(data);
    expect(total(out, { line: "bonus:owner" })).toBe(500_000);
    expect(total(out, { line: "bonus:second" })).toBe(500_000);
  });
});

describe("payroll tax on a bonus", () => {
  it("is the year's rate on the bonus, on the same offerings", () => {
    const data = programs([{ revenue: 1_000_000, cost: 0 }], {
      plan_bonus_owners: [owner()],
      plan_payroll_taxes: [payrollTax()],
    });
    const out = computePlan(data);
    expect(total(out, { line: "bonus_payroll_tax:owner", account_id: A.payrollTax })).toBe(50_000);
  });

  it("charges each tax on wages as its own line, and no tax by the hour, since a bonus pays for no hours", () => {
    const data = programs([{ revenue: 1_000_000, cost: 0 }], {
      plan_bonus_owners: [owner({ role_name: "Director" })],
      plan_payroll_taxes: [
        payrollTax({ name: "Social Security", wage_share: 0.062 }),
        payrollTax({ name: "L&I", hourly_cents: 50 }),
      ],
    });
    const lines = computePlan(data).lines.filter((l) => l.line_key.startsWith("bonus_payroll_tax:"));
    expect(lines.map((l) => [l.line_name, l.amount_cents])).toEqual([["Social Security on bonus: Director", 31_000]]);
  });

  it("counts in MTDC, so it takes indirect costs, but in no bonus base", () => {
    const p = product();
    const ga = pool();
    const first = offering(p.id, { target_enrollment: 1, price_cents: 1_000_000 });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [first],
      plan_pools: [ga],
      plan_payroll_taxes: [payrollTax()],
      plan_bonus_owners: [owner()],
      plan_bonus_owner_products: [owns(p.id, "owner", 0.5, 0.2)],
      plan_budget_lines: [
        budgetLine({
          account_id: A.rent,
          amount_cents: 100_000,
          cost_center_type: "offering",
          cost_center_id: first.id,
        }),
        budgetLine({ amount_cents: 100_000, cost_center_type: "pool", cost_center_id: ga.id }),
      ],
    });
    const out = computePlan(data);
    // 0.5 × (1000000 − 100000 − 0.2 × 100000), its MTDC before the bonus.
    expect(total(out, { line: "bonus:" })).toBe(440_000);
    expect(total(out, { line: "bonus_payroll_tax:" })).toBe(44_000);
    expect(pnlOf(out, first.id).mtdc_cents).toBe(584_000);
    expect(total(out, { line: "pool:", cost_center_id: first.id })).toBe(100_000);
    expect(out.bonuses.map((b) => b.net_cents)).toEqual([880_000]);
  });
});

describe("a bonus on an area's plan", () => {
  it("counts only that area's products, and warns about another's", () => {
    const mine = area();
    const theirs = area();
    const own = product({ program_area_id: mine.id });
    const other = product({ program_area_id: theirs.id });
    const data = emptyPlan({
      program_areas: [mine, theirs],
      products: [own, other],
      plans: [{ id: "v1", kind: "program_area", program_area_id: mine.id }],
      plan_offerings: [
        offering(own.id, { target_enrollment: 1, price_cents: 100_000 }),
        offering(other.id, { target_enrollment: 1, price_cents: 900_000, plan_id: "v2" }),
      ],
      plan_bonus_owners: [owner()],
      plan_bonus_owner_products: [owns(own.id), owns(other.id)],
    });
    const out = computePlan(data);
    expect(total(out, { line: "bonus:" })).toBe(50_000);
    expect(out.warnings.map((w) => w.code)).toContain("bonus_outside_area");
  });
});

describe("a salaried coach on a block", () => {
  // 10 practices of 3 hours, each in a block the head coach coaches, with `others` more staff at a 3000¢ level.
  function coached(
    pay: "salary" | "hourly" | null,
    { rate = 3000, others = 0, extra = {} }: { rate?: number | null; others?: number; extra?: Partial<PlanData> } = {},
  ) {
    const p = product();
    const level = staffLevel({ hourly_rate_cents: 3000 });
    const coach = position({
      name: "Head coach",
      annual_salary_cents: 2_000_000,
      hourly_coaching_rate_cents: rate,
    });
    const o = offering(p.id, { target_enrollment: 1, price_cents: 2_000_000 });
    const days = Array.from({ length: 10 }, (_, i) =>
      activity(o.id, { date: `2027-06-${String(i + 1).padStart(2, "0")}`, start_time: "16:00", end_time: "19:00" }),
    );
    const staff = [
      { position_id: coach.id, pay },
      ...(others > 0 ? [{ staff_level_id: level.staff_level_id, count: others }] : []),
    ];
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_activities: days,
      plan_staff_levels: [level],
      plan_salaried_positions: [coach],
      ...blocks(...days.map((d) => block([d], { staff }))),
      ...extra,
    });
    return { o, coach, data };
  }

  it("coaches out of their salary by default", () => {
    const { o, coach, data } = coached(null);
    const out = computePlan(data);
    // Its only hours on programs, so the offering takes its whole salary.
    expect(total(out, { line: `salary:${coach.id}:coaching`, cost_center_id: o.id })).toBe(2_000_000);
    expect(total(out, { account_id: A.coachWages })).toBe(0);
  });

  it("can be paid by the hour at their own rate, on top of the salary", () => {
    const { o, coach, data } = coached("hourly");
    const out = computePlan(data);
    expect(total(out, { account_id: A.coachWages, cost_center_id: o.id })).toBe(90_000);
    expect(total(out, { line: `salary:${coach.id}:coaching` })).toBe(0);
    expect(out.positions.find((p) => p.position_id === coach.id)?.hourly_coaching_cents).toBe(90_000);
  });

  it("pays the block's other staff their level's rate", () => {
    const { o, data } = coached("hourly", { rate: 4000, others: 1 });
    expect(total(computePlan(data), { account_id: A.coachWages, cost_center_id: o.id })).toBe(210_000);
  });

  it("pays nothing for the hours of a coach paid by the hour with no rate of their own, and warns", () => {
    const { data } = coached("hourly", { rate: null });
    const out = computePlan(data);
    expect(total(out, { account_id: A.coachWages })).toBe(0);
    expect(out.warnings.map((w) => w.code)).toContain("no_hourly_rate");
  });

  it("adds up a position's salary, hourly coaching and bonus", () => {
    const { coach, data } = coached("hourly", { extra: { plan_payroll_taxes: [payrollTax()] } });
    data.plan_bonus_owners = [owner({ position_id: coach.id })];
    data.plan_bonus_owner_products = [owns(data.products[0]!.id, "owner", 0.1)];
    const out = computePlan(data);
    const summary = out.positions.find((p) => p.position_id === coach.id);
    // Net: 2000000 − 90000 wages − 9000 tax on them = 1901000; 10% of it.
    expect(summary).toMatchObject({
      salary_cents: 2_000_000,
      hourly_coaching_hours: 30,
      hourly_coaching_cents: 90_000,
      bonus_cents: 190_100,
      total_pay_cents: 2_280_100,
      payroll_tax_cents: 228_010,
    });
  });
});

describe("one salaried coach in two places", () => {
  /** Offerings with one activity each at `times`, each in its own block the director coaches. */
  function apart(times: ([string, string] | null)[]) {
    const director = position();
    const products = times.map(() => product());
    const groups = products.map((p, i) => offering(p.id, { name: `Group ${i + 1}`, target_enrollment: 1 }));
    const acts = groups.map((o, i) =>
      activity(o.id, { start_time: times[i]?.[0] ?? null, end_time: times[i]?.[1] ?? null }),
    );
    const data = emptyPlan({
      products,
      plan_offerings: groups,
      plan_salaried_positions: [director],
      plan_activities: acts,
      ...blocks(
        ...acts.map((a, i) => block([a], { staff: [{ position_id: director.id }] }, { name: `Group ${i + 1}` })),
      ),
    });
    return { data, acts, director };
  }
  const codes = (data: PlanData) => computePlan(data).warnings.map((w) => w.code);

  it("warns when their blocks' times overlap", () => {
    expect(
      codes(
        apart([
          ["16:00", "19:00"],
          ["16:00", "19:00"],
        ]).data,
      ),
    ).toContain("position_double_booked");
  });

  it("doesn't count a setup or clean up as double-booking", () => {
    const { data } = apart([
      ["09:00", "12:00"],
      ["12:00", "15:00"],
    ]);
    const [first] = data.plan_activities;
    const cleanUp = activity(first!.offering_id!, {
      start_time: "12:00",
      end_time: "12:30",
      kind: "clean_up",
      uses_boats: false,
      block_id: first!.block_id,
    });
    data.plan_activities.push(cleanUp);
    data.plan_activity_staff.push(
      ...given(cleanUp, { staff: [{ position_id: data.plan_salaried_positions[0]!.id }] }).plan_activity_staff,
    );
    expect(codes(data)).not.toContain("position_double_booked");
  });

  it("doesn't warn about a morning and an afternoon", () => {
    expect(
      codes(
        apart([
          ["09:00", "12:00"],
          ["13:00", "16:00"],
        ]).data,
      ),
    ).not.toContain("position_double_booked");
  });

  it("counts the hours another coach would need, and the dates", () => {
    const out = computePlan(
      apart([
        ["09:00", "12:00"],
        ["10:00", "14:00"],
      ]).data,
    );
    expect(out.positions[0]).toMatchObject({ double_booked_hours: 2, double_booked_dates: 1 });
    expect(out.warnings.find((w) => w.code === "position_double_booked")?.message).toContain("for 2 hours");
  });

  it("counts no hours for a morning and an afternoon", () => {
    expect(
      computePlan(
        apart([
          ["09:00", "12:00"],
          ["12:00", "15:00"],
        ]).data,
      ).positions[0],
    ).toMatchObject({
      double_booked_hours: 0,
      double_booked_dates: 0,
    });
  });

  it("counts an hour on three blocks as two hours of another coach", () => {
    const { data } = apart([
      ["16:00", "19:00"],
      ["16:00", "19:00"],
      ["16:00", "19:00"],
    ]);
    expect(computePlan(data).positions[0]).toMatchObject({ double_booked_hours: 6, double_booked_dates: 1 });
  });

  it("counts one block of two activities as one place", () => {
    const { data, acts, director } = apart([
      ["16:00", "19:00"],
      ["16:00", "19:00"],
      ["16:00", "19:00"],
    ]);
    Object.assign(
      data,
      blocks(
        block([acts[0]!, acts[1]!], { staff: [{ position_id: director.id }] }),
        block([acts[2]!], { staff: [{ position_id: director.id }] }),
      ),
    );
    expect(computePlan(data).positions[0]).toMatchObject({ double_booked_hours: 3, double_booked_dates: 1 });
  });

  it("counts the date, but no hours, for a block with no times", () => {
    const { data } = apart([["16:00", "18:00"], null]);
    expect(computePlan(data).positions[0]).toMatchObject({ double_booked_hours: 0, double_booked_dates: 1 });
  });

  it("runs an activity that ends before it starts past midnight, and compares its times", () => {
    const { data, acts } = apart([
      ["22:00", "01:00"],
      ["23:00", "23:30"],
    ]);
    const out = computePlan(data);
    expect(out.activities.find((a) => a.activity_id === acts[0]!.id)?.paid_minutes).toBe(180);
    expect(out.warnings.map((w) => w.code)).toContain("position_double_booked");
  });
});

describe("closed dates", () => {
  it("warns about an activity on a day the club is closed, naming its program and offering, but not a travel day", () => {
    const p = product({ name: "J-Pod" });
    const o = offering(p.id, { name: "Fall", starts_on: "2027-09-01", ends_on: "2027-09-30" });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_closed_dates: [{ id: "c", plan_id: "v1", date: "2027-09-06", name: "Labor Day" }],
      plan_activities: [activity(o.id, { date: "2027-09-06" })],
    });
    expect(computePlan(data).warnings).toContainEqual(
      expect.objectContaining({
        code: "closed_date",
        date: "2027-09-06",
        message: "2027 J-Pod's practice is on Labor Day.",
      }),
    );
    data.plan_activities = [activity(o.id, { date: "2027-09-06", kind: "travel" })];
    expect(computePlan(data).warnings.map((w) => w.code)).not.toContain("closed_date");
  });
});

describe("the review's edge cases", () => {
  it("warns, and books nothing, about a bonus with no offerings to charge it to", () => {
    const director = position();
    const p = product();
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_salaried_positions: [director],
        plan_budget_lines: [
          budgetLine({
            account_id: A.programRevenue,
            amount_cents: 100_000,
            cost_center_type: "product",
            cost_center_id: p.id,
          }),
        ],
        plan_bonus_owners: [owner({ position_id: director.id })],
        plan_bonus_owner_products: [owns(p.id)],
      }),
    );
    expect(out.warnings.map((w) => w.code)).toContain("bonus_without_offerings");
    expect(total(out, { line: "bonus:" })).toBe(0);
    expect(out.positions[0]?.bonus_cents).toBe(0);
  });

  it("reads closed days only from the Operations Plan", () => {
    const area = { id: "area", name: "Summer", revenue_account_id: A.programRevenue };
    const p = product({ program_area_id: area.id });
    const o = offering(p.id);
    const out = computePlan(
      emptyPlan({
        program_areas: [area],
        products: [p],
        plans: [{ id: "v1", kind: "program_area", program_area_id: area.id }],
        plan_offerings: [o],
        plan_closed_dates: [{ id: "c", plan_id: "v1", date: "2027-06-01", name: "A day off" }],
        plan_activities: [activity(o.id)],
      }),
    );
    expect(out.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["closed_date_in_area_plan"]));
    expect(out.warnings.map((w) => w.code)).not.toContain("closed_date");
  });

  it("warns once about a missing position, however many rows name it", () => {
    const p = product();
    const o = offering(p.id);
    const acts = [activity(o.id), activity(o.id, { date: "2027-06-02" })];
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [o],
        plan_salaried_positions: [position()],
        plan_activities: acts,
        ...blocks(...acts.map((a) => block([a], { staff: [{ position_id: "missing" }] }))),
        plan_bonus_owners: [owner({ position_id: "missing" })],
      }),
    );
    expect(out.warnings.filter((w) => w.code === "unknown_position")).toHaveLength(1);
  });
});

describe("what a bonus base counts, with no indirect cost lines (cyc-seattle/platform#552)", () => {
  it("counts the shared costs in a row of their own, so what it counts adds up to the base", () => {
    const data = programs([{ revenue: 1_000_000, cost: 100_000 }], { plan_bonus_owners: [owner()] });
    data.plan_bonus_owner_products = [owns(data.products[0]!.id, "owner", 0.5, 0.5)];
    const out = computePlan(data);
    const types = new Map(data.accounts.map((a) => [a.id, a.type]));
    out.bonuses.forEach((bonus, i) => {
      const rows = out.bonus_lines.filter((b) => b.bonus_index === i);
      const counted = rows.reduce((t, b) => {
        if (b.line_index === null) return t - b.counted_cents;
        return types.get(out.lines[b.line_index]!.account_id) === "revenue" ? t + b.counted_cents : t - b.counted_cents;
      }, 0);
      const program = out.bonus_programs.find((p) => p.bonus_index === i)!;
      expect(program.shared_cents).toBe(50_000);
      expect(counted).toBe(program.revenue_cents - program.direct_cents - program.shared_cents);
      expect(counted).toBe(bonus.net_cents);
      expect(rows.find((b) => b.line_index === null)?.counted_cents).toBe(50_000);
    });
  });
});
