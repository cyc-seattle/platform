import { describe, expect, it } from "vitest";
import { type Account, type PlanCapitalItem } from "../../src/planning/index.ts";
import { A, budgetLine, emptyPlan, nextId, total, computePlan } from "./fixtures.ts";

const equipment: Account = {
  id: "acct-equipment-owned",
  number: "1500",
  name: "Equipment",
  type: "asset",
  form_990_line_id: null,
  default_function: null,
  parent_id: null,
  contra_account_id: null,
  retired: false,
  included_in_mtdc: true,
};
const donations: Account = {
  ...equipment,
  id: "acct-donations",
  number: "4500",
  type: "revenue",
  default_function: "fundraising",
};

function item(overrides: Partial<PlanCapitalItem> = {}): PlanCapitalItem {
  return {
    id: nextId("capital"),
    plan_id: "v-ops",
    name: "Powerboat",
    amount_cents: 0,
    account_id: equipment.id,
    sort: 1,
    ...overrides,
  };
}

/** A plan whose only money is `raised` cents of donations, and the capital items given. */
function plan(raised: number, items: PlanCapitalItem[]) {
  const data = emptyPlan({ plan_capital_items: items });
  data.accounts = [...data.accounts, equipment, donations];
  data.plan_budget_lines = [budgetLine({ name: "Donations", account_id: donations.id, amount_cents: raised })];
  return data;
}

describe("capital items", () => {
  it("books each item as capital on the organization", () => {
    const out = computePlan(
      plan(0, [item({ amount_cents: 2_000_000 }), item({ name: "Sails", amount_cents: 300_000 })]),
    );
    expect(total(out, { cost_center_type: "org", account_id: equipment.id })).toBe(2_300_000);
    expect(out.organization.capital_purchases_cents).toBe(2_300_000);
  });

  it("ranks the items by their rank, then name, with a running total", () => {
    const out = computePlan(
      plan(0, [
        item({ name: "Sails", sort: 2, amount_cents: 300_000 }),
        item({ name: "Trailer", sort: 2, amount_cents: 100_000 }),
        item({ name: "Powerboat", sort: 1, amount_cents: 2_000_000 }),
      ]),
    );
    expect(out.capital.map((c) => [c.rank, c.name, c.running_cents])).toEqual([
      [1, "Powerboat", 2_000_000],
      [2, "Sails", 2_300_000],
      [3, "Trailer", 2_400_000],
    ]);
  });

  it("covers items in rank order while the operating and fundraising nets last", () => {
    const out = computePlan(
      plan(2_100_000, [
        item({ name: "Powerboat", sort: 1, amount_cents: 2_000_000 }),
        item({ name: "Sails", sort: 2, amount_cents: 300_000 }),
        item({ name: "Paint", sort: 3, amount_cents: 50_000 }),
      ]),
    );
    expect(out.capital.map((c) => [c.name, c.funded])).toEqual([
      ["Powerboat", true],
      ["Sails", false],
      ["Paint", false],
    ]);
  });

  it("leaves out an item that isn't on an asset account, with a warning", () => {
    const out = computePlan(plan(0, [item({ account_id: A.insurance, amount_cents: 5_000 })]));
    expect(out.lines.filter((l) => l.account_id === A.insurance)).toEqual([]);
    expect(out.capital).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toEqual(["capital_not_asset"]);
  });

  it("leaves out a budget line on an asset account, with a warning", () => {
    const data = plan(0, []);
    data.plan_budget_lines.push(
      budgetLine({ id: "lump", name: "Capital spend", account_id: equipment.id, amount_cents: 1_000_000 }),
    );
    const out = computePlan(data);
    expect(out.lines.filter((l) => l.account_id === equipment.id)).toEqual([]);
    expect(out.capital).toEqual([]);
    expect(out.warnings.map((w) => [w.code, w.message, w.subject_id])).toEqual([
      [
        "capital_budget_line",
        "Capital spend is on an asset account, so it's left out. Add it to the capital list instead.",
        "lump",
      ],
    ]);
  });
});
