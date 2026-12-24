import { describe, expect, it } from "vitest";
import { CATALOG as HOOK_CATALOG } from "../../stacks/backend/frozen-plans.cjs";
import { loadPlan, type ReadRows, type Where } from "../../src/planning/index.ts";
import { CATALOG, engineRows } from "../../src/planning/load.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const PLAN = "00000000-0000-4000-8000-000000000002";
const OTHER_PLAN = "00000000-0000-4000-8000-000000000003";
const SESSION = "00000000-0000-4000-8000-000000000004";

/** A source holding `tables`, which records what it was asked for. */
function source(tables: Record<string, Record<string, unknown>[]>) {
  const asked: [string, Where | undefined][] = [];
  const read: ReadRows = async (table, where) => {
    asked.push([table, where]);
    const rows = tables[table] ?? [];
    if (where === undefined) return rows;
    return rows.filter((row) =>
      "in" in where ? where.in.includes(row[where.field] as string) : row[where.field] === where.eq,
    );
  };
  return { read, asked };
}

describe("loadPlan", () => {
  const tables = {
    sessions: [{ id: SESSION, name: "Week 1" }],
    offerings: [
      { id: "o1", session_id: SESSION },
      { id: "o2", session_id: null },
    ],
    organizations: [
      { id: ORG, name: "Sailing Center" },
      { id: "other", name: "Other" },
    ],
    organization_cost_accounts: [
      { id: "c1", organization_id: ORG },
      { id: "c2", organization_id: "other" },
    ],
    plan_offerings: [
      { id: "p1", plan_id: PLAN, price_cents: 100 },
      { id: "p2", plan_id: OTHER_PLAN, price_cents: 200 },
    ],
    plan_rates: [{ id: "r1", plan_id: PLAN, rate: "12.50", starts_on: new Date(Date.UTC(2027, 2, 1)) }],
  };
  const tableSettings = { rows: ["plan_offerings", "plan_rates"], decimals: { plan_rates: ["rate"] } };
  const plans = [{ id: PLAN, kind: "operations" as const, program_area_id: null }];

  it("reads the catalog whole, and only the given plans' rows", async () => {
    const { read, asked } = source(tables);
    const data = await loadPlan(read, { organization_id: ORG, fiscal_year: 2027 }, plans, tableSettings);
    expect(data.plan_offerings.map((o) => o.id)).toEqual(["p1"]);
    expect(
      asked
        .filter(([table]) => (CATALOG as readonly string[]).includes(table))
        .every(([, where]) => where === undefined),
    ).toBe(true);
    expect(data.fiscal_year).toBe(2027);
    expect(data.plans).toBe(plans);
    expect(data.organization).toEqual({ id: ORG, name: "Sailing Center" });
    expect(data.organization_cost_accounts.map((c) => c.id)).toEqual(["c1"]);
  });

  it("names each catalog offering for its session", async () => {
    const data = await loadPlan(source(tables).read, { organization_id: ORG, fiscal_year: 2027 }, plans, tableSettings);
    expect(data.offerings.map((o) => [o.id, o.name])).toEqual([
      ["o1", "Week 1"],
      ["o2", null],
    ]);
  });

  it("gives decimals as numbers and dates as strings", async () => {
    const data = (await loadPlan(
      source(tables).read,
      { organization_id: ORG, fiscal_year: 2027 },
      plans,
      tableSettings,
    )) as unknown as {
      plan_rates: Record<string, unknown>[];
    };
    expect(data.plan_rates[0]).toEqual({ id: "r1", plan_id: PLAN, rate: 12.5, starts_on: "2027-03-01" });
  });

  it("reads the catalog the frozen-plans hook watches", () => {
    expect([...CATALOG]).toEqual([...HOOK_CATALOG]);
  });
});

describe("engineRows", () => {
  it("keeps nulls, and a date at local midnight is that day", () => {
    expect(engineRows({ t: ["n"] }, "t", [{ n: null, d: new Date(2027, 0, 5) }])).toEqual([
      { n: null, d: "2027-01-05" },
    ]);
  });
});
