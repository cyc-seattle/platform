import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  describeAccessFeature,
  onEachScenario,
  parameter,
  pattern,
  Step,
  theirSession,
  them,
  type Shard,
} from "./steps/index.ts";
import { planInForce, type CostLine } from "../../src/planning/index.ts";
import { cents, financialPlanResults, PnlPlan, share } from "./pnl.ts";
import type { DirectusSession } from "./directus.ts";
import { userFor } from "./steps/logins.ts";
import {
  admin,
  adminCreate,
  copied,
  created,
  change,
  itemPath,
  type Item,
  key,
  OPERATIONS_PLAN_ROWS,
  PLAN_ROWS,
  PLAN_YEAR,
  planRows,
  row,
  runId,
  type Row,
} from "./steps/rows.ts";

// The P&L examples' plans, made fresh for each one.
let p = new PnlPlan();
/** Each block made in the scenario, by name, the latest when two share one. */
let blocksNamed = new Map<string, string>();
onEachScenario(() => {
  p = new PnlPlan();
  blocksNamed = new Map();
});
const first = () => p.offerings[0]!["id"];
const second = () => p.offerings[1]!["id"];
const onOffering = (key: unknown, account: string) => (l: CostLine) =>
  l.cost_center_type === "offering" && l.cost_center_id === key && l.account_id === account;

Step("a Program Plan", () => p.area());
Step("an offering in it of a program from another program area", async () => {
  const [mine] = p.areas;
  const other = await p.area();
  await p.offering(p.areaPlan(mine!), await p.product("program", other), 10_000, 1);
});
Step("a planner calculates the P&L", () => p.calculate());
Step("the planner is warned that the offering is in the wrong plan", () => {
  expect(p.warned("offering_in_wrong_plan")).toBe(true);
});

Step("the Operations Plan sells {money} of merchandise", async (_, money: string) => {
  await p.offering(await p.operationsPlan(), await p.product("merchandise", null), cents(money), 1);
});
Step("the organization's totals include {money} of merchandise sales", async (_, money: string) => {
  const merchandise = await p.account("merchandise");
  expect(p.total((l) => l.account_id === merchandise)).toBe(cents(money));
  expect(p.out.organization.revenue_cents).toBeGreaterThanOrEqual(cents(money));
});
Step(
  "the Operations Plan sells {money} of merchandise that cost the club {money}",
  async (_, money: string, cost: string) => {
    const product = await p.product("merchandise", null);
    await p.offering(await p.operationsPlan(), product, cents(money), 1, 0, { cogs_rate: cents(cost) / cents(money) });
  },
);
Step("the Operations Plan sells merchandise that costs {money} to run", async (_, money: string) => {
  await p.offering(await p.operationsPlan(), await p.product("merchandise", null), 0, 1, cents(money));
});
Step("the merchandise pays {money} of the office costs", async (_, money: string) => {
  expect(p.total(onOffering(p.offerings.at(-1)!["id"] as string, await p.account("office")))).toBe(cents(money));
});

Step("a program with no program area", () => p.product("program", null));
Step("a plan with an offering of that program", async () => {
  const area = await p.area();
  await p.offering(p.areaPlan(area), p.products.at(-1)!, 10_000, 1);
});
Step("the planner is warned that the program has no program area", () => {
  expect(p.warned("program_without_area")).toBe(true);
});

/** A program area with two programs, each with one offering. */
async function twoOfferings(price: number, costs: [number, number]): Promise<string> {
  const area = await p.area();
  for (const cost of costs) {
    await p.offering(p.areaPlan(area), await p.product("program", area), price, 1, cost);
  }
  return area;
}

Step("a program area with two offerings that each take in {money}", (_, money: string) =>
  twoOfferings(cents(money), [0, 0]),
);
Step("a program area with two offerings that each cost {money}", (_, money: string) =>
  twoOfferings(10_000, [cents(money), cents(money)]),
);
Step("{money} of storage charged to the program area", async (_, money: string) => {
  const area = p.areas[0]!;
  await p.line(p.areaPlan(area), "storage", { cost_center_type: "program_area", cost_center_id: area }, cents(money));
});
Step("the program area takes in {money}", (_, money: string) => {
  const pnl = p.out.pnl.find((x) => x.level === "program_area" && x.subject_id === p.areas[0]);
  expect(pnl?.revenue_cents).toBe(cents(money));
});
Step("its costs include the {money} of storage", async (_, money: string) => {
  const storage = await p.account("storage");
  const pnl = p.out.pnl.find((x) => x.level === "program_area" && x.subject_id === p.areas[0]);
  expect(pnl?.by_account.find((a) => a.account_id === storage)?.amount_cents).toBe(cents(money));
});
// A program area's P&L for each term, one of the Operations Plan's, made the first time a step names it. The
// features say "the whole year" for the term with no name.
let terms = new Map<string, string>();
onEachScenario(() => {
  terms = new Map();
});
/** Summer comes before fall, so the terms are in the order the features list them. */
const TERM_DATES: Record<string, [string, string]> = { Summer: ["06-01", "08-31"], Fall: ["09-01", "11-30"] };
const WHOLE_YEAR = "the whole year";
async function termKey(name: string): Promise<string> {
  if (!terms.has(name)) {
    const [starts, ends] = TERM_DATES[name.split(" ")[0]!] ?? ["01-01", "12-31"];
    const key = await p.operationsRow("plan_terms", {
      name: name === WHOLE_YEAR ? null : name,
      starts_on: `${PLAN_YEAR}-${starts}`,
      ends_on: `${PLAN_YEAR}-${ends}`,
    });
    terms.set(name, key);
  }
  return terms.get(name)!;
}
const termNamed = (key: string | null | undefined) => [...terms].find(([, k]) => k === key)?.[0] ?? key;
const areaTerm = async (name: string) => {
  const key = await termKey(name);
  return p.out.pnl.find((x) => x.level === "program_area_term" && x.subject_id === p.areas[0] && x.term_id === key);
};
async function termOffering(term: string, price: number, costs = 0): Promise<Item> {
  const area = p.areas[0] ?? (await p.area());
  const extra = { term_id: await termKey(term) };
  return p.offering(p.areaPlan(area), await p.product("program", area), price, 1, costs, extra);
}
Step("a program area with an offering in {string} that takes in {money}", (_, term: string, money: string) =>
  termOffering(term, cents(money)),
);
Step("an offering in {string} that takes in {money}", (_, term: string, money: string) =>
  termOffering(term, cents(money)),
);
Step("an offering in the whole year's term that takes in {money}", (_, money: string) =>
  termOffering(WHOLE_YEAR, cents(money)),
);
Step("the program area's P&L for each term is:", (_, table: { term: string; "takes in": string }[]) => {
  const rows = p.out.pnl.filter((x) => x.level === "program_area_term" && x.subject_id === p.areas[0]);
  expect(rows.map((r) => ({ term: termNamed(r.term_id), "takes in": r.revenue_cents }))).toEqual(
    table.map((r) => ({ term: r.term, "takes in": cents(r["takes in"]) })),
  );
});
Step(
  "a program area with an offering in {string} and one in {string}, each costing {money}",
  async (_, first: string, second: string, money: string) => {
    await termOffering(first, cents(money), cents(money));
    await termOffering(second, cents(money), cents(money));
  },
);
Step(
  "the program area's P&L for {string} includes {money} of the office costs",
  async (_, term: string, money: string) => {
    const office = await p.account("office");
    expect((await areaTerm(term))?.by_account.find((a) => a.account_id === office)?.amount_cents).toBe(cents(money));
  },
);

Step("a program area with two offerings, the first with twice the direct costs of the second", () =>
  twoOfferings(10_000, [200_000, 100_000]),
);
Step("the first offering pays {money} of the storage", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("storage")))).toBe(cents(money));
});
Step("the second offering pays {money} of the storage", async (_, money: string) => {
  expect(p.total(onOffering(second(), await p.account("storage")))).toBe(cents(money));
});
Step("each offering pays {money} of the storage", async (_, money: string) => {
  const storage = await p.account("storage");
  for (const key of [first(), second()]) expect(p.total(onOffering(key, storage))).toBe(cents(money));
});
Step("a program area with two offerings with the same direct costs", () => twoOfferings(10_000, [100_000, 100_000]));
Step(
  "a salaried director on a {money} salary, with {count} hours charged to the program area",
  async (_, money: string, hours: string) => {
    const plan = await p.operationsPlan();
    const position = await adminCreate("plan_salaried_positions", {
      id: randomUUID(),
      plan_id: plan,
      name: "Director",
      annual_salary_cents: cents(money),
    });
    await adminCreate("plan_salaried_bookings", {
      id: randomUUID(),
      plan_id: plan,
      position_id: position.id,
      program_area_id: p.areas[0],
      hours: Number(hours),
    });
  },
);
Step("each offering pays {money} of the director's salary", async (_, money: string) => {
  const salaries = await p.account("salaries");
  for (const key of [first(), second()]) {
    expect(p.total((l) => onOffering(key, salaries)(l) && l.line_key.endsWith(":management"))).toBe(cents(money));
  }
});

Step("the Operations Plan sets scholarships at {percent} of programs' revenue", (_, percent: string) =>
  p.charge("Scholarships", share(percent), "scholarships", ["program"]),
);
Step(
  "an offering of a program at {money} a sailor, with {count} sailors",
  async (_, money: string, sailors: string) => {
    const area = await p.area();
    await p.offering(p.areaPlan(area), await p.product("program", area), cents(money), Number(sailors));
  },
);
Step("the offering's scholarships are {money}", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("scholarships")))).toBe(cents(money));
});
Step("the merchandise has no scholarships", async () => {
  expect(p.total(onOffering(first(), await p.account("scholarships")))).toBe(0);
});

const EVERY_KIND = ["program", "charter", "storage_lease", "merchandise", "event_hosting", "other"];
Step("the Operations Plan collects card fees from families at {percent} of revenue", (_, percent: string) =>
  p.charge("Card fees collected", share(percent), "cardFeesCollected", EVERY_KIND),
);
Step("the Operations Plan pays card fees at {percent} of revenue", (_, percent: string) =>
  p.charge("Card fees", share(percent), "cardFees", EVERY_KIND),
);
Step("an offering of a program that takes in {money}", async (_, money: string) => {
  const area = await p.area();
  await p.offering(p.areaPlan(area), await p.product("program", area), cents(money), 1);
});
Step("the offering takes in {money} of card fees from families", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("cardFeesCollected")))).toBe(cents(money));
});
Step("the offering pays {money} of card fees", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("cardFees")))).toBe(cents(money));
});

// The second offering is free, so only the first has scholarships.
Step("two offerings with the same direct costs", async () => {
  const area = await p.area();
  await p.offering(p.areaPlan(area), await p.product("program", area), 1_000_000, 1, 100_000);
  await p.offering(p.areaPlan(area), await p.product("program", area), 0, 1, 100_000);
});
Step("scholarships on the first offering only, on an account left out of MTDC", () =>
  p.charge("Scholarships", 0.02, "scholarships", ["program"]),
);
Step("{money} of office costs in an indirect cost pool", async (_, money: string) => {
  await p.line(
    await p.operationsPlan(),
    "office",
    { cost_center_type: "pool", cost_center_id: await p.pool() },
    cents(money),
  );
});
Step("{money} of storage on the first offering", async (_, money: string) => {
  await p.line(
    p.areaPlan(p.areas[0]!),
    "storage",
    { cost_center_type: "offering", cost_center_id: first() },
    cents(money),
  );
});
Step("the second offering costs three times as much", async () => {
  const [line] = await read("plan_budget_lines", { cost_center_id: { _eq: second() } });
  await (
    await admin()
  ).ok("PATCH", itemPath("plan_budget_lines", line!["id"]), { amount_cents: Number(line!["amount_cents"]) * 3 });
  await p.calculate();
});
Step("the first offering pays {money} of the office costs", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("office")))).toBe(cents(money));
});
Step("the offering pays {money} of the office costs", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("office")))).toBe(cents(money));
});
Step("each offering pays {money} of the office costs", async (_, money: string) => {
  const office = await p.account("office");
  for (const key of [first(), second()]) expect(p.total(onOffering(key, office))).toBe(cents(money));
});
Step("the year's indirect cost rate is {percent}", (_, percent: string) => {
  expect(p.out.organization.indirect.indirect_cost_rate).toBe(share(percent));
});
Step("the organization's totals show {money} of unallocated indirect costs", (_, money: string) => {
  expect(p.out.organization.indirect.unallocated_cents).toBe(cents(money));
});

Step("the Operations Plan buys a {money} powerboat", async (_, money: string) => {
  await p.capitalItem("Powerboat", cents(money));
});
Step("no offering or program area pays for the powerboat", async () => {
  const boats = await p.account("powerboats");
  expect(p.total((l) => l.account_id === boats && l.cost_center_type !== "org")).toBe(0);
});
Step("the organization's totals show {money} of capital purchases", (_, money: string) => {
  expect(p.out.organization.capital_purchases_cents).toBe(cents(money));
});

// The capital list's items, by name, for the step that checks one's rank.
let capitalItems: Record<string, Item> = {};
onEachScenario(() => {
  capitalItems = {};
});
Step("the Operations Plan's capital list has a powerboat first and new sails second", async () => {
  capitalItems["powerboat"] = await p.capitalItem("Powerboat", 2_000_000, 1);
  capitalItems["sails"] = await p.capitalItem("New sails", 300_000, 2);
});
Step("a trailer is added to the list without a rank", async () => {
  capitalItems["trailer"] = await p.capitalItem("Trailer", 1_000_000);
});
Step("the trailer is third on the list", async () => {
  expect((await one("plan_capital_items", capitalItems["trailer"]!["id"], "sort"))["sort"]).toBe(3);
});
Step("they add a powerboat to the Operations Plan as a budget line", async () => {
  await theyWrite("POST", "/items/plan_budget_lines", {
    id: randomUUID(),
    plan_id: await p.operationsPlan(),
    name: "Powerboat",
    account_id: await p.account("powerboats"),
    cost_center_type: "org",
    amount_cents: 2_000_000,
    fiscal_year: PLAN_YEAR,
  });
});
Step("they're told that it goes in the capital list", () => expectTold(CAPITAL_IN_LIST));
Step("they add storage to the Operations Plan, charged to the whole club", async () => {
  await theyWrite("POST", "/items/plan_budget_lines", {
    id: randomUUID(),
    plan_id: await p.operationsPlan(),
    name: "Storage",
    account_id: await p.account("storage"),
    cost_center_type: "org",
    amount_cents: 100_000,
    fiscal_year: PLAN_YEAR,
  });
});
Step("they're told that a cost goes on a program, a program area, a pool or Fundraising", () =>
  expectTold(COST_ON_CLUB),
);

Step("programs that take in {money} and cost {money}", async (_, revenue: string, costs: string) => {
  const area = await p.area();
  await p.offering(p.areaPlan(area), await p.product("program", area), cents(revenue), 1, cents(costs));
});
Step("donations of {money}, which cost {money} to raise", async (_, raised: string, cost: string) => {
  const plan = await p.operationsPlan();
  await p.line(plan, "donations", { cost_center_type: "org" }, cents(raised));
  await p.line(plan, "costs", { cost_center_type: "fundraising" }, cents(cost));
});
Step("the organization's totals are:", (_, table: { line: string; amount: string }[]) => {
  const totals = p.out.organization;
  const shown: Record<string, number> = {
    revenue: totals.revenue_cents,
    expenses: totals.expenses_cents,
    "change in net assets": totals.change_in_net_assets_cents,
    "capital purchases": totals.capital_purchases_cents,
    "net change in cash": totals.net_change_in_cash_cents,
  };
  for (const { line, amount } of table) expect(shown[line], line).toBe(cents(amount));
});

// Pay, bonuses, closed days, and frozen P&Ls, which step 12c builds.
parameter("counted", ["after indirect costs", "before indirect costs"]);
pattern("times", /\d+(?:am|pm) to (?:noon|\d+(?:am|pm))/);
/** The first `weekday` (0 = Sunday) on or after `from`. */
function next(weekday: number, from: string): string {
  const d = new Date(`${from}T00:00:00Z`);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// The director's bonus: who owns it, in which plan, and the rates each new program of theirs takes.
let earner: { owner: string; plan: string; area: string; rate: number; shared: number } | undefined;
let position: string | undefined;
/** The rates of a director's two programs. */
let rates: number[] = [];
onEachScenario(() => {
  earner = undefined;
  position = undefined;
  rates = [];
});
const bonusTotal = (prefix = "bonus:") => p.total((l) => l.line_key.startsWith(prefix));

/**
 * A new program area's director, earning `rate` of the bonus base of each program the Operations Plan gives them,
 * with `shared` as its shared cost rate.
 */
async function directorWithBonus(rate: number, shared = 0, extra: Row = {}): Promise<void> {
  const area = await p.area();
  const plan = await p.operationsPlan();
  earner = { owner: await p.bonus(plan, rate, [], extra), plan, area, rate, shared };
}
/** A program of the director's area, which the bonus counts, with an offering in the area's plan. */
async function bonusProgram(price: number, costs: number, extra: Row = {}, rate = earner!.rate): Promise<Item> {
  const product = await p.product("program", earner!.area);
  await p.owns(earner!.owner, earner!.plan, product, rate, earner!.shared);
  return p.offering(p.areaPlan(earner!.area), product, price, 1, costs, extra);
}

Step("the Operations Plan pays a program area's director {percent} of its programs' bonus base", (_, percent: string) =>
  directorWithBonus(share(percent)),
);
Step("its programs make {money} after their direct costs", (_, money: string) => bonusProgram(cents(money), 0));
Step("the director's bonus is {money}", (_, money: string) => {
  expect(bonusTotal()).toBe(cents(money));
});

// Bonuses by term.
const byNet = async (term: string, net: number) => {
  const extra = { term_id: await termKey(term) };
  return net < 0 ? bonusProgram(0, -net, extra) : bonusProgram(net, 0, extra);
};
Step(
  "its programs make {money} in {string} and lose {money} in {string}",
  async (_, made: string, first: string, lost: string, second: string) => {
    await byNet(first, cents(made));
    await byNet(second, -cents(lost));
  },
);
Step(
  "its programs make {money} in {string} and {money} in the whole year's term",
  async (_, made: string, term: string, year: string) => {
    await byNet(term, cents(made));
    await byNet(WHOLE_YEAR, cents(year));
  },
);
Step(
  "its programs make {money} in {string} and {money} in {string}",
  async (_, made: string, first: string, more: string, second: string) => {
    await byNet(first, cents(made));
    await byNet(second, cents(more));
  },
);
/** The programs a scenario gives the director, in order. */
let bonusPrograms: Item[] = [];
onEachScenario(() => {
  bonusPrograms = [];
});
Step(
  "its programs make {money} and {money}, and a third loses {money}",
  async (_, first: string, second: string, lost: string) => {
    bonusPrograms = [
      await bonusProgram(cents(first), 0),
      await bonusProgram(cents(second), 0),
      await bonusProgram(0, cents(lost)),
    ];
  },
);
Step("each program carries this much of the bonus:", (_, table: { program: string; bonus: string }[]) => {
  const order = ["first", "second", "third"];
  expect(
    table.map((r) => {
      const offering = bonusPrograms[order.indexOf(r.program)]!.id;
      const bonus = p.total((l) => l.line_key.startsWith("bonus:") && l.cost_center_id === offering);
      return { program: r.program, bonus };
    }),
  ).toEqual(table.map((r) => ({ program: r.program, bonus: cents(r.bonus) })));
});
Step("the director's bonus for each term is:", (_, table: { term: string; net: string; bonus: string }[]) => {
  const mine = p.out.bonuses.filter((b) => b.program_area_id === earner!.area);
  expect(mine.map((b) => ({ term: termNamed(b.term_id), net: b.net_cents, bonus: b.bonus_cents }))).toEqual(
    table.map((r) => ({ term: r.term, net: cents(r.net), bonus: cents(r.bonus) })),
  );
});
Step("the program area's P&L for {string} includes {money} of bonus", async (_, term: string, money: string) => {
  const bonus = await p.account("bonus");
  expect((await areaTerm(term))?.by_account.find((a) => a.account_id === bonus)?.amount_cents).toBe(cents(money));
});

Step(
  "a director who earns {percent} of their programs' bonus base, with a shared cost rate of {percent}",
  (_, percent: string, shared: string) => directorWithBonus(share(percent), share(shared)),
);
Step("their programs take in {money} and cost {money}", async (_, revenue: string, costs: string) => {
  await bonusProgram(cents(revenue), cents(costs));
});
Step("another program area's program that costs {money}", async (_, money: string) => {
  const area = await p.area();
  await p.offering(p.areaPlan(area), await p.product("program", area), 0, 1, cents(money));
});
Step(
  "a director who earns {percent} of one program's bonus base and {percent} of another's",
  (_, one: string, other: string) => {
    rates = [share(one), share(other)];
    return directorWithBonus(0);
  },
);
Step("the first program makes {money} and the second {money}", async (_, one: string, other: string) => {
  await bonusProgram(cents(one), 0, {}, rates[0]);
  await bonusProgram(cents(other), 0, {}, rates[1]);
});
parameter("tax", ["Social Security", "Medicare", "WA unemployment", "L&I"]);
Step("a payroll tax of {percent} of wages", (_, percent: string) =>
  p.operationsRow("plan_payroll_taxes", { name: "Payroll tax", wage_share: share(percent) }),
);
Step("{tax} of {percent} of wages", (_, tax: string, percent: string) =>
  p.operationsRow("plan_payroll_taxes", { name: tax, wage_share: share(percent) }),
);
Step("{tax} of {money} for each hour worked", (_, tax: string, money: string) =>
  p.operationsRow("plan_payroll_taxes", { name: tax, hourly_cents: cents(money) }),
);
const taxOf = async (tax: string) => {
  const account = await p.account("payrollTax");
  return p.total((l) => onOffering(first(), account)(l) && l.line_name === tax);
};
Step("the offering pays {money} of {tax}", async (_, money: string, tax: string) => {
  expect(await taxOf(tax)).toBe(cents(money));
});
Step("the offering pays no {tax}", async (_, tax: string) => {
  expect(await taxOf(tax)).toBe(0);
});
Step("a director whose bonus is {money}", async (_, money: string) => {
  await directorWithBonus(0.5);
  await bonusProgram(cents(money) * 2, 0);
});
Step("the organization pays {money} of payroll tax on the bonus", (_, money: string) => {
  expect(bonusTotal("bonus_payroll_tax:")).toBe(cents(money));
});
Step("a director's bonus, with its payroll tax, on the first offering only", async () => {
  await p.operationsRow("plan_payroll_taxes", { name: "Payroll tax", wage_share: 0.1 });
  await p.bonus(await p.operationsPlan(), 0.5, [p.offerings[0]!["product_id"] as string]);
});

/** A salaried director in the Operations Plan. */
async function salaried(name: string, salary: number): Promise<void> {
  position = await p.operationsRow("plan_salaried_positions", { name, annual_salary_cents: salary });
}
Step("a salaried director on a {money} salary", (_, money: string) => salaried("Director", cents(money)));
/** The Management and general pool the director's hours are booked to. */
let managementPool: string | undefined;
Step("{count} of the director's hours booked to management and general", async (_, hours: string) => {
  managementPool = await p.operationsRow("plan_pools", { name: "Management and general", function: "management" });
  await p.operationsRow("plan_salaried_bookings", {
    position_id: position,
    pool_id: managementPool,
    hours: Number(hours),
  });
});
const coachingOf = async (offering: unknown) => {
  const salaries = await p.account("salaries");
  return p.total((l) => onOffering(offering, salaries)(l) && l.line_key.endsWith(":coaching"));
};
Step("the offering pays {money} of the director's salary", async (_, money: string) => {
  expect(await coachingOf(first())).toBe(cents(money));
});
Step("the second offering pays {money} of the director's salary", async (_, money: string) => {
  expect(await coachingOf(second())).toBe(cents(money));
});
Step("{money} of the director's salary stays with the organization", async (_, money: string) => {
  const salaries = await p.account("salaries");
  expect(p.total((l) => l.cost_center_type === "org" && l.account_id === salaries)).toBe(cents(money));
});
Step("{money} of the director's salary goes to management and general", async (_, money: string) => {
  const salaries = await p.account("salaries");
  expect(p.total((l) => l.pool_id === managementPool && l.account_id === salaries)).toBe(cents(money));
});
Step("the planner is warned that the director's salary isn't allocated to anything", () => {
  expect(p.warned("salary_not_allocated")).toBe(true);
});
Step("the offering pays {money} of coaches' wages", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("coachWages")))).toBe(cents(money));
});
Step("the offering pays none of the director's salary", async () => {
  expect(p.total(onOffering(first(), await p.account("salaries")))).toBe(0);
});
Step("a bonus for the director that comes to {money}", async (_, money: string) => {
  const area = p.areas[0]!;
  const product = await p.product("program", area);
  await p.offering(p.areaPlan(area), product, cents(money) * 2, 1);
  await p.bonus(await p.operationsPlan(), 0.5, [product], { position_id: position });
});
Step("the director's pay for the year is:", (_, table: { pay: string; amount: string }[]) => {
  const pay = p.out.positions.find((x) => x.position_id === position)!;
  const shown: Record<string, number> = {
    salary: pay.salary_cents,
    "hourly coaching": pay.hourly_coaching_cents,
    bonus: pay.bonus_cents,
    total: pay.total_pay_cents,
  };
  for (const { pay: line, amount } of table) expect(shown[line], line).toBe(cents(amount));
});
Step("the planner isn't warned about the director", () => {
  expect(p.warned("position_double_booked")).toBe(false);
});

const laborDay = () => next(1, `${PLAN_YEAR}-09-01`);
Step("the Operations Plan lists Labor Day as a closed day", () =>
  p.operationsRow("plan_closed_dates", { date: laborDay(), name: "Labor Day" }),
);
Step("an offering with a practice on Labor Day", async () => {
  const area = await p.area();
  const offering = await p.offering(p.areaPlan(area), await p.product("program", area), 0, 1);
  await p.activities(offering, [laborDay()], "09:00", "12:00");
});
Step("the planner is warned that the practice is on a closed day", () => {
  expect(p.warned("closed_date")).toBe(true);
});

// A salaried coach's own hourly rate.
Step("a director on a {money} salary, who's paid {money} an hour to coach", async (_, salary: string, rate: string) => {
  position = await p.operationsRow("plan_salaried_positions", {
    name: "Director",
    annual_salary_cents: cents(salary),
    hourly_coaching_rate_cents: cents(rate),
  });
});

// Program settings, blocks, and what each block is given.
parameter("program", ["Guppies", "Minnows"]);
parameter("boats", [
  "Sailqubes",
  "Optis",
  "RIBs",
  "RIB",
  "FJs",
  "Harpoons",
  "RS Ventures",
  "support boats",
  "support boat",
]);
parameter("staff", ["one coach", "two coaches"]);
parameter("day", ["July 1", "August 1"]);
/** "4pm" or "noon" as `HH:MM`. */
function clock(time: string): string {
  if (time === "noon") return "12:00";
  const [, hour, half] = /^(\d+)(am|pm)$/.exec(time)!;
  const h = (Number(hour) % 12) + (half === "pm" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:00`;
}
const span = (times: string) => times.split(" to ").map(clock) as [string, string];
const JUNE = `${PLAN_YEAR}-06-01`;
const JULY_13 = `${PLAN_YEAR}-07-13`;
const AUGUST_2 = `${PLAN_YEAR}-08-02`;
const MORNING = "9am to noon";
const DAYS: Record<string, string> = { "July 1": `${PLAN_YEAR}-07-01`, "August 1": `${PLAN_YEAR}-08-01` };
const juneDays = (n: number) =>
  Array.from({ length: n }, (_, i) => `${PLAN_YEAR}-06-${String(i + 1).padStart(2, "0")}`);

/** The scenario's programs, staff levels and boat classes, by the names the steps use. */
let programs: Record<string, string> = {};
let levels: Record<string, Item> = {};
let staffRole: string | undefined;
let classes: Record<string, string> = {};
/** Offerings that share a block whose activities a later step adds, and the block. */
let pending: { offerings: Item[]; block: string } | undefined;
onEachScenario(() => {
  programs = {};
  levels = {};
  staffRole = undefined;
  classes = {};
  pending = undefined;
});

/** The scenario's program area: every program and block in a scenario is in one Program Plan. */
const theArea = async () => p.areas[0] ?? (await p.area());
async function programNamed(name: string): Promise<string> {
  programs[name] ??= await p.product("program", await theArea());
  return programs[name];
}
/** A staff level, with its rate in the Operations Plan of `rate` cents an hour. */
async function level(name: string, rate = 2000): Promise<Item> {
  staffRole ??= (await adminCreate("staff_roles", { id: randomUUID(), name: `Role ${key("role")}`, sort: 1 }))["id"];
  const role = staffRole;
  levels[name] ??= await (async () => {
    const staffLevel = await adminCreate("staff_levels", {
      id: randomUUID(),
      name: `${name} ${key("level")}`,
      role_id: role,
      grade: "standard",
    });
    return adminCreate("plan_staff_levels", {
      id: randomUUID(),
      plan_id: await p.operationsPlan(),
      staff_level_id: staffLevel.id,
      hourly_rate_cents: rate,
    });
  })();
  return levels[name];
}
/** A boat class by its plural name. RIBs are powerboats: they take no sailors, and book to powerboats. */
const POWERBOATS = new Set(["RIBs", "RIB", "support boat", "support boats"]);
const SINGULAR: Record<string, string> = { RIB: "RIBs", "support boat": "support boats" };
async function boatClass(name: string, sailors = name === "Optis" ? 1 : 2): Promise<string> {
  // A support boat is a powerboat of its own class, as RIBs are.
  const key = SINGULAR[name] ?? name;
  classes[key] ??= POWERBOATS.has(name)
    ? await p.boatClass(key, 0, { account_id: await p.account("powerboatUpkeep") })
    : await p.boatClass(key, sailors);
  return classes[key];
}
const kindOf = (boats: string) => (POWERBOATS.has(boats) ? "powerboat" : "sailboat");
const [CHARTER, PARTICIPANTS, HOST] = ["A charter company", "Participants", "A regatta host"];
/** A boat row of `count` boats of a class from another provider. */
const from = async (provider: string, count: string, boats: string) => ({
  boat_class_id: await boatClass(boats),
  provider_id: await p.provider(provider),
  count: Number(count),
});
/** A class's boat rate in the Operations Plan, with `fields` such as its fuel. */
const boatRate = async (boats: string, fields: Row) =>
  p.operationsRow("plan_boat_rates", {
    boat_class_id: await boatClass(boats),
    maintenance_per_boat_hour_cents: 0,
    ...fields,
  });
const staffAt = async (name: string, count: number, rate?: number) => ({
  staff_level_id: (await level(name, rate))["staff_level_id"],
  count,
});

/** What a block is given. */
interface Given {
  staff?: Row[];
  boats?: Row[];
}
/** An offering of `program`, or of a new program, with `sailors` sailors expected. */
async function offeringOf(program: string | undefined, sailors: number, extra: Row = {}, price = 0): Promise<Item> {
  const area = await theArea();
  const product = program === undefined ? await p.product("program", area) : await programNamed(program);
  return p.offering(p.areaPlan(area), product, price, sailors, 0, extra);
}
/** An offering of `program` for up to `max` sailors, expecting `expected`. */
const upTo = (program: string | undefined, max: string, expected = max, price = 0) =>
  offeringOf(program, Number(expected), { capacity: Number(max) }, price);
/**
 * A block on `date` holding a practice of each offering at `times`, given `given`: on its one practice, or on
 * a practice the offerings share. Returns the block.
 */
async function blockOf(
  offerings: Item[],
  times: string,
  given: Given,
  date = JUNE,
  name = "A block",
  fields: Row = {},
): Promise<string> {
  const plan = offerings[0]!["plan_id"] as string;
  const block = await p.block(plan, date, name, fields);
  blocksNamed.set(name, block);
  // A practice with boats is on the water for its whole time.
  const sails = (given.boats ?? []).length > 0;
  const [start, end] = span(times);
  const water = sails ? { on_water_start_time: start, on_water_end_time: end } : {};
  const made: string[] = [];
  for (const o of offerings) {
    made.push(
      ...(await p.activities(o, [date], start, end, { block_id: block, uses_boats: sails, ...water })).map((a) => a.id),
    );
  }
  const holder =
    offerings.length === 1 ? made[0]! : await p.shared(plan, block, date, start, end, { uses_boats: sails, ...water });
  for (const s of given.staff ?? []) await p.given("plan_activity_staff", plan, holder, s);
  for (const b of given.boats ?? []) await p.given("plan_activity_boats", plan, holder, b);
  return block;
}
const coachesPaid = async (count: string, money: string) => ({
  staff: [await staffAt("Coach", Number(count), cents(money))],
});
/** Enough boats for `sailors`, two to a Sailqube. */
const enoughBoats = async (sailors: number) => [
  { boat_class_id: await boatClass("Sailqubes"), count: Math.ceil(sailors / 2) },
];

const wagesOf = async (offering: Item) => p.total(onOffering(offering["id"], await p.account("coachWages")));
const warning = (code: string) => p.out.warnings.find((w) => w.code === code);

Step("{program} have a coach for every {count} sailors", async (_, program: string, sailors: string) => {
  await p.programSettings(await theArea(), await programNamed(program), {
    staff_level_id: (await level("Coach"))["staff_level_id"],
    sailors_per_coach: Number(sailors),
  });
});
for (const text of ["{boats} take {count} sailor each", "{boats} take {count} sailors each"]) {
  Step(text, (_, boats: string, sailors: string) => boatClass(boats, Number(sailors)));
}
Step("{boats} that cost {money} an hour on the water in upkeep", (_, boats: string, money: string) =>
  boatRate(boats, { maintenance_per_boat_hour_cents: cents(money) }),
);
Step(
  "{boats} that cost {money} an hour in fuel and {money} an hour in upkeep",
  (_, boats: string, fuel: string, upkeep: string) =>
    boatRate(boats, { fuel_per_hour_cents: cents(fuel), maintenance_per_boat_hour_cents: cents(upkeep) }),
);
Step("a charter company that charges {money} a day for each of its {boats}", async (_, money: string, boats: string) =>
  p.operationsRow("plan_boat_provider_rates", {
    provider_id: await p.provider(CHARTER),
    boat_class_id: await boatClass(boats),
    per_day_cents: cents(money),
  }),
);
Step("the organization has {count} {boats}", async (_, count: string, boats: string) => {
  await p.boats(await boatClass(boats), Number(count), kindOf(boats));
});
Step(
  "the organization has {count} {boats}, and gets {count} more on {day}",
  async (_, count: string, boats: string, more: string, day: string) => {
    await p.boats(await boatClass(boats), Number(count), kindOf(boats));
    await p.boats(await boatClass(boats), Number(more), kindOf(boats), { acquired_on: DAYS[day] });
  },
);
Step(
  "the organization has {count} {boats}, and disposes of {count} on {day}",
  async (_, count: string, boats: string, gone: string, day: string) => {
    await p.boats(await boatClass(boats), Number(count) - Number(gone), kindOf(boats));
    await p.boats(await boatClass(boats), Number(gone), kindOf(boats), { disposed_on: DAYS[day] });
  },
);

// Defined below `times`, which a step needs before it can use it. The plan is for PLAN_YEAR, 2027, and
// the winter starts the December before it.
let winter: Item | undefined;
Step(
  "a winter offering in the 2027 plan, from December 2026 to March 2027, that takes in {money}",
  async (_, money: string) => {
    const area = await p.area();
    winter = await p.offering(p.areaPlan(area), await p.product("program", area), cents(money), 1, 0, {
      starts_on: `${PLAN_YEAR - 1}-12-07`,
      ends_on: `${PLAN_YEAR}-03-28`,
    });
  },
);
Step(
  "a practice on December 7, 2026 from {times}, in a block with {count} coaches paid {money} an hour",
  async (_, times: string, count: string, money: string) => {
    await blockOf([winter!], times, await coachesPaid(count, money), `${PLAN_YEAR - 1}-12-07`);
  },
);
Step("the offering takes in {money}", (_, money: string) => {
  const pnl = p.out.pnl.find((x) => x.level === "offering" && x.subject_id === first());
  expect(pnl?.revenue_cents).toBe(cents(money));
});

// What the P&L costs.
Step(
  "an offering with a practice from {times}, in a block with {count} coaches paid {money} an hour",
  async (_, times: string, count: string, money: string) => {
    await blockOf([await offeringOf(undefined, 1)], times, await coachesPaid(count, money));
  },
);
Step(
  "an offering with a practice from {times}, in a block with {count} of the organization's {boats}",
  async (_, times: string, count: string, boats: string) => {
    await blockOf([await offeringOf(undefined, 1)], times, {
      boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }],
    });
  },
);
Step(
  "an offering with a practice from {times}, in a block with {count} of the organization's {boats} and {count} {boats} that sailors bring",
  async (_, times: string, count: string, boats: string, owned: string) => {
    await blockOf([await offeringOf(undefined, 1)], times, {
      boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }, await from(PARTICIPANTS, owned, boats)],
    });
  },
);
Step(
  "an offering with a practice from {times}, on the water from {times}, in a block with {count} of the organization's {boats}",
  async (_, times: string, water: string, count: string, boats: string) => {
    const offering = await offeringOf(undefined, 1);
    const plan = offering["plan_id"] as string;
    const block = await p.block(plan, JUNE);
    const [on, off] = span(water);
    const [practice] = await p.activities(offering, [JUNE], ...span(times), {
      block_id: block,
      uses_boats: true,
      on_water_start_time: on,
      on_water_end_time: off,
    });
    await p.given("plan_activity_boats", plan, practice!.id, {
      boat_class_id: await boatClass(boats),
      count: Number(count),
    });
  },
);
Step(
  "an offering with an overnight from {times}, not on the water, in a block with {count} of the organization's {boats}",
  async (_, times: string, count: string, boats: string) => {
    const offering = await offeringOf(undefined, 1);
    const plan = offering["plan_id"] as string;
    const block = await p.block(plan, JUNE);
    const [overnight] = await p.activities(offering, [JUNE], ...span(times), { block_id: block, uses_boats: true });
    await p.given("plan_activity_boats", plan, overnight!.id, {
      boat_class_id: await boatClass(boats),
      count: Number(count),
    });
  },
);
Step(
  "an offering with a practice from {times}, in a block with {count} of the organization's {boats} and {count} {boats} from the regatta host",
  async (_, times: string, count: string, boats: string, lent: string, theirs: string) => {
    await blockOf([await offeringOf(undefined, 1)], times, {
      boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }, await from(HOST, lent, theirs)],
    });
  },
);
Step(
  "a {program} offering of {count} sailors, with a practice from {times}, in a block with {count} coach paid {money} an hour",
  async (_, program: string, sailors: string, times: string, count: string, money: string) => {
    await blockOf([await offeringOf(program, Number(sailors))], times, await coachesPaid(count, money));
  },
);
Step(
  "two offerings, of {count} sailors and {count} sailors, in one block from {times} with {count} coach paid {money} an hour",
  async (_, first: string, second: string, times: string, count: string, money: string) => {
    const offerings = [await offeringOf(undefined, Number(first)), await offeringOf(undefined, Number(second))];
    await blockOf(offerings, times, await coachesPaid(count, money));
  },
);
Step(
  "two offerings, of {count} participants and {count} participants, each practicing from {times} with {count} coach paid {money} an hour, in one block",
  async (_, first: string, second: string, times: string, count: string, money: string) => {
    const offerings = [await offeringOf(undefined, Number(first)), await offeringOf(undefined, Number(second))];
    const plan = offerings[0]!["plan_id"] as string;
    const block = await p.block(plan, JUNE);
    for (const o of offerings) {
      const [practice] = await p.activities(o, [JUNE], ...span(times), { block_id: block });
      await p.given("plan_activity_staff", plan, practice!.id, (await coachesPaid(count, money)).staff[0]!);
    }
    pending = { offerings, block };
  },
);
Step(
  "the block has a setup from {times} and a clean up from {times}, each with {count} coaches paid {money} an hour",
  async (_, setup: string, cleanUp: string, count: string, money: string) => {
    const { offerings, block } = pending!;
    const plan = offerings[0]!["plan_id"] as string;
    for (const [kind, times] of [
      ["setup", setup],
      ["clean_up", cleanUp],
    ] as const) {
      const shared = await p.shared(plan, block, JUNE, ...span(times), { kind });
      await p.given("plan_activity_staff", plan, shared, (await coachesPaid(count, money)).staff[0]!);
    }
  },
);
/** Camp setup on a June day: a block with no offerings, naming `area` or none, with one setup given its coaches. */
async function campSetup(area: string | null, times: string, count: string, money: string): Promise<void> {
  const plan = p.areaPlan(p.areas[0]!);
  const block = await p.block(plan, JUNE, "Camp Setup", { program_area_id: area });
  const setup = await p.shared(plan, block, JUNE, ...span(times), { kind: "setup" });
  await p.given("plan_activity_staff", plan, setup, (await coachesPaid(count, money)).staff[0]!);
}
Step(
  "a block with no offerings that names the program area, with a setup from {times} with {count} coaches paid {money} an hour",
  (_, times: string, count: string, money: string) => campSetup(p.areas[0]!, times, count, money),
);
Step(
  "a block with no offerings that names no program area, with a setup from {times} with {count} coaches paid {money} an hour",
  (_, times: string, count: string, money: string) => campSetup(null, times, count, money),
);
Step("the planner is warned that the block has no offerings or program area to pay for it", () => {
  expect(warning("block_without_payer")).toBeDefined();
});
Step(
  "an offering with an overnight from {times}, with food that costs {money}",
  async (_, times: string, money: string) => {
    const offering = await offeringOf(undefined, 9);
    const plan = offering["plan_id"] as string;
    const [overnight] = await p.activities(offering, [JUNE], ...span(times));
    await p.given("plan_activity_costs", plan, overnight!.id as string, {
      name: "Food",
      account_id: await p.account("costs"),
      amount_cents: cents(money),
    });
  },
);
const costOf = (o: Item, name: string) =>
  p.total((l) => l.cost_center_type === "offering" && l.cost_center_id === o["id"] && l.line_name === name);
let rateId: string | undefined;
Step('the Operations Plan\'s rate "Lodging, a night" of {money}', async (_, money: string) => {
  rateId = (
    await adminCreate("plan_rates", {
      id: randomUUID(),
      plan_id: await p.operationsPlan(),
      name: "Lodging, a night",
      unit: "nights",
      amount_cents: cents(money),
      account_id: await p.account("costs"),
    })
  ).id;
});
Step(
  'an offering with a travel day that has {count} of "Lodging, a night", named Hotel',
  async (_, quantity: string) => {
    const offering = await offeringOf(undefined, 9);
    const plan = offering["plan_id"] as string;
    const [travel] = await p.activities(offering, [JUNE], "08:00", "12:00", { kind: "travel", uses_boats: false });
    await p.given("plan_activity_costs", plan, travel!.id as string, {
      name: "Hotel",
      rate_id: rateId,
      quantity: Number(quantity),
    });
  },
);
Step("the offering pays {money} for Hotel", async (_, money: string) => {
  expect(costOf(p.offerings[0]!, "Hotel")).toBe(cents(money));
});
Step(
  "two offerings, of {count} participants and {count} participants, each practicing from {times}, in one block",
  async (_, first: string, second: string, times: string) => {
    const offerings = [await offeringOf(undefined, Number(first)), await offeringOf(undefined, Number(second))];
    const plan = offerings[0]!["plan_id"] as string;
    const block = await p.block(plan, JUNE);
    for (const o of offerings) await p.activities(o, [JUNE], ...span(times), { block_id: block });
    pending = { offerings, block };
  },
);
Step("the block has a van rental that costs {money}", async (_, money: string) => {
  const { offerings, block } = pending!;
  const plan = offerings[0]!["plan_id"] as string;
  const shared = await p.shared(plan, block, JUNE, "08:00", "09:00", { kind: "travel" });
  await p.given("plan_activity_costs", plan, shared, {
    name: "Van rental",
    account_id: await p.account("costs"),
    amount_cents: cents(money),
  });
});
Step("the offering pays {money} for food", async (_, money: string) => {
  expect(costOf(p.offerings[0]!, "Food")).toBe(cents(money));
});
Step("the first offering pays {money} for the van", async (_, money: string) => {
  expect(costOf(p.offerings[0]!, "Van rental")).toBe(cents(money));
});
Step("the second offering pays {money} for the van", async (_, money: string) => {
  expect(costOf(p.offerings[1]!, "Van rental")).toBe(cents(money));
});
Step(
  "two offerings practicing from {times} in one block, with a setup from {times}",
  async (_, times: string, setup: string) => {
    const offerings = [await offeringOf(undefined, 1), await offeringOf(undefined, 1)];
    const plan = offerings[0]!["plan_id"] as string;
    const block = await p.block(plan, JUNE);
    for (const o of offerings) await p.activities(o, [JUNE], ...span(times), { block_id: block, uses_boats: true });
    await p.shared(plan, block, JUNE, ...span(setup), { kind: "setup" });
    pending = { offerings, block };
  },
);
Step(
  "the block shares {count} of the organization's {boats} from {times}",
  async (_, count: string, boats: string, times: string) => {
    const { offerings, block } = pending!;
    const plan = offerings[0]!["plan_id"] as string;
    const [start, end] = span(times);
    const shared = await p.shared(plan, block, JUNE, start, end, {
      uses_boats: true,
      on_water_start_time: start,
      on_water_end_time: end,
    });
    await p.given("plan_activity_boats", plan, shared, { boat_class_id: await boatClass(boats), count: Number(count) });
  },
);
Step("the two offerings pay {money} for powerboats between them", async (_, money: string) => {
  const ribs = await p.account("powerboatUpkeep");
  const paid = (o: Item) => p.total(onOffering(o["id"] as string, ribs));
  expect(paid(p.offerings[0]!) + paid(p.offerings[1]!)).toBe(cents(money));
});
Step(
  "a {program} offering for up to {count} sailors that expects {count}, with a practice from {times}, in a block with {count} coaches paid {money} an hour",
  async (_, program: string, max: string, expected: string, times: string, count: string, money: string) => {
    await blockOf([await upTo(program, max, expected)], times, await coachesPaid(count, money));
  },
);
Step(
  "a {program} offering for up to {count} sailors that expects {count}, with a practice from {times}, in a block the director coaches with a coach paid {money} an hour",
  async (_, program: string, max: string, expected: string, times: string, money: string) => {
    await blockOf([await upTo(program, max, expected)], times, {
      staff: [{ position_id: position, count: 1 }, await staffAt("Coach", 1, cents(money))],
    });
  },
);
Step(
  "an offering for up to {count} sailors that expects {count}, with a practice from {times}, in a block with {count} of the organization's {boats}",
  async (_, max: string, expected: string, times: string, count: string, boats: string) => {
    await blockOf([await upTo(undefined, max, expected)], times, {
      boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }],
    });
  },
);
Step(
  "an offering for up to {count} sailors that expects {count}, with a practice from {times}, in a block with {count} {boats} from the charter company",
  async (_, max: string, expected: string, times: string, count: string, boats: string) => {
    await blockOf([await upTo(undefined, max, expected)], times, { boats: [await from(CHARTER, count, boats)] });
  },
);
Step("the first offering pays {money} of coaches' wages", async (_, money: string) => {
  expect(await wagesOf(p.offerings[0]!)).toBe(cents(money));
});
Step("the second offering pays {money} of coaches' wages", async (_, money: string) => {
  expect(await wagesOf(p.offerings[1]!)).toBe(cents(money));
});
Step("the two offerings pay {money} of coaches' wages between them", async (_, money: string) => {
  expect((await wagesOf(p.offerings[0]!)) + (await wagesOf(p.offerings[1]!))).toBe(cents(money));
});
Step("the offering pays {money} for powerboats", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("powerboatUpkeep")))).toBe(cents(money));
});
Step("the offering pays {money} of boat upkeep", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("boatUpkeep")))).toBe(cents(money));
});
Step("the offering pays no coaches' wages", async () => {
  expect(await wagesOf(p.offerings[0]!)).toBe(0);
});

// Salaried coaches on blocks.
/** An offering with `practices` practices of `hours` hours in June, each in a block the director coaches. */
async function coachedBlocks(
  practices: number,
  hours: number,
  pay: "salary" | "hourly",
  extra: Row[] = [],
  start = 16,
) {
  const offering = await offeringOf(undefined, 1);
  const plan = offering["plan_id"] as string;
  for (const date of juneDays(practices)) {
    const block = await p.block(plan, date);
    const [practice] = await p.activities(offering, [date], `${start}:00`, `${start + hours}:00`, { block_id: block });
    await p.given("plan_activity_staff", plan, practice!.id, { position_id: position, count: 1, pay });
    for (const s of extra) await p.given("plan_activity_staff", plan, practice!.id, s);
  }
}
Step(
  "an offering with {count} practices of {count} hours, each in a block the director coaches",
  (_, practices: string, hours: string) => coachedBlocks(Number(practices), Number(hours), "salary"),
);
// In the morning, so the director isn't on two blocks at once.
Step(
  "a second offering with {count} practices of {count} hours, each in a block the director coaches",
  (_, practices: string, hours: string) => coachedBlocks(Number(practices), Number(hours), "salary", [], 10),
);
Step(
  "an offering with {count} practices of {count} hours, each in a block the director coaches by the hour",
  (_, practices: string, hours: string) => coachedBlocks(Number(practices), Number(hours), "hourly"),
);
Step(
  "an offering with {count} practices of {count} hours, each in a block the director coaches by the hour with a coach paid {money} an hour",
  async (_, practices: string, hours: string, money: string) =>
    coachedBlocks(Number(practices), Number(hours), "hourly", [await staffAt("Coach", 1, cents(money))]),
);
Step("a director on a {money} salary, with no hourly rate to coach", async (_, salary: string) => {
  position = await p.operationsRow("plan_salaried_positions", {
    name: "Director",
    annual_salary_cents: cents(salary),
  });
});
Step("the planner is warned that the director has no hourly rate to coach", () => {
  expect(p.warned("no_hourly_rate")).toBe(true);
});

/** Offerings the salaried director coaches, each in blocks of its own. */
let groups: Item[] = [];
async function directorsBlocks(count: number): Promise<void> {
  await salaried("Director", 6_000_000);
  groups = [];
  for (let i = 0; i < count; i++) groups.push(await offeringOf(undefined, 1));
}
const coachedBy = () => ({ staff: [{ position_id: position, count: 1 }] });
Step("a salaried director who coaches two blocks", () => directorsBlocks(2));
Step("a salaried director who coaches three blocks", () => directorsBlocks(3));
for (const text of [
  "both blocks run from {times} on the same day",
  "all three blocks run from {times} on the same day",
]) {
  Step(text, async (_, times: string) => {
    for (const group of groups) await blockOf([group], times, coachedBy());
  });
}
Step(
  "one block runs from {times} and the other from {times} on the same day",
  async (_, one: string, other: string) => {
    await blockOf([groups[0]!], one, coachedBy());
    await blockOf([groups[1]!], other, coachedBy());
  },
);
Step("the planner is warned that the director is coaching two blocks at once", () => {
  expect(p.warned("position_double_booked")).toBe(true);
});
Step("the director's blocks need {count} hours of another coach", (_, hours: string) => {
  expect(p.out.positions.find((x) => x.position_id === position)?.double_booked_hours).toBe(Number(hours));
});

// The organization's boats and RIBs.
Step(
  "a {program} block with {count} {boats} and a {program} block with {count}, both on the morning of July 13",
  async (_, one: string, n: string, boats: string, other: string, m: string) => {
    const id = await boatClass(boats);
    await blockOf(
      [await offeringOf(one, 1)],
      MORNING,
      { boats: [{ boat_class_id: id, count: Number(n) }] },
      JULY_13,
      one,
    );
    await blockOf(
      [await offeringOf(other, 1)],
      "9am to 11am",
      { boats: [{ boat_class_id: id, count: Number(m) }] },
      JULY_13,
      other,
    );
  },
);
Step(
  "a {program} block with {count} {boats} on the morning of July 13, and a {program} block with {count} that afternoon",
  async (_, one: string, n: string, boats: string, other: string, m: string) => {
    const id = await boatClass(boats);
    await blockOf(
      [await offeringOf(one, 1)],
      MORNING,
      { boats: [{ boat_class_id: id, count: Number(n) }] },
      JULY_13,
      one,
    );
    await blockOf(
      [await offeringOf(other, 1)],
      "1pm to 4pm",
      { boats: [{ boat_class_id: id, count: Number(m) }] },
      JULY_13,
      other,
    );
  },
);
Step(
  "a block with {count} of the organization's {boats} and {count} {boats} that sailors bring",
  async (_, count: string, boats: string, owned: string) => {
    await blockOf(
      [await offeringOf(undefined, 1)],
      MORNING,
      {
        boats: [
          { boat_class_id: await boatClass(boats), count: Number(count) },
          await from(PARTICIPANTS, owned, boats),
        ],
      },
      JULY_13,
    );
  },
);
Step(
  "the planner is warned that July 13 has {count} {boats} out, but the organization has {count}",
  (_, out: string, _boats: string, have: string) => {
    // One a day for each class, so another class out that day has its own.
    const said = new RegExp(`^Tue July 13, .+: ${out} .+ out at once\\. .+ has ${have}\\.$`);
    const found = p.out.warnings.filter((w) => w.code === "over_inventory_boats" && said.test(w.message));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ category: "allocation", date: JULY_13 });
  },
);
Step("the warning names no block", () => {
  const found = p.out.warnings.filter((w) => w.code === "over_inventory_boats");
  expect(found).toHaveLength(1);
  expect([...blocksNamed.values()]).not.toContain(found[0]!.subject_id);
  for (const name of blocksNamed.keys()) expect(found[0]!.message).not.toContain(name);
});
Step("the planner isn't warned about {boats}", () => {
  expect(p.warned("over_inventory_boats")).toBe(false);
});
Step(
  "two blocks on the morning of July 13, with {count} {boats} and {count} {boats}",
  async (_, n: string, boats: string, m: string) => {
    for (const [i, count] of [n, m].entries()) {
      await blockOf(
        [await offeringOf(undefined, 1)],
        MORNING,
        { boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }] },
        JULY_13,
        `Block ${i + 1}`,
      );
    }
  },
);
Step(
  "a block on the morning of July 13 with {count} of the organization's {boats} and {count} {boats} from a charter company",
  async (_, own: string, boats: string, chartered: string, theirs: string) => {
    await blockOf(
      [await offeringOf(undefined, 1)],
      MORNING,
      {
        boats: [{ boat_class_id: await boatClass(boats), count: Number(own) }, await from(CHARTER, chartered, theirs)],
      },
      JULY_13,
    );
  },
);
Step(
  "a block with {count} RIB from the charter company on the morning of July 13, and another with {count} that afternoon",
  async (_, morning: string, afternoon: string) => {
    for (const [times, n] of [
      [MORNING, morning],
      ["1pm to 4pm", afternoon],
    ] as const) {
      await blockOf([await offeringOf(undefined, 1)], times, { boats: [await from(CHARTER, n, "RIBs")] }, JULY_13);
    }
  },
);
Step("the offering pays {money} for boat charters", async (_, money: string) => {
  expect(p.total(onOffering(first(), await p.account("boatCharters")))).toBe(cents(money));
});
Step("the two offerings pay {money} for boat charters between them", async (_, money: string) => {
  const charters = await p.account("boatCharters");
  const paid = (o: Item) => p.total(onOffering(o["id"] as string, charters));
  expect(paid(p.offerings[0]!) + paid(p.offerings[1]!)).toBe(cents(money));
});

Step("{program} can sail {boats} and {boats}", async (_, program: string, one: string, other: string) => {
  const [settings] = await read("programs", { product_id: { _eq: await programNamed(program) } }, "id");
  for (const boats of [one, other]) {
    await adminCreate("program_boat_classes", {
      id: randomUUID(),
      program_id: settings!["id"],
      boat_class_id: await boatClass(boats),
    });
  }
});

// Boats for a full program.
Step(
  "the organization has {count} {boats} and {count} {boats}",
  async (_, n: string, one: string, m: string, other: string) => {
    await p.boats(await boatClass(one), Number(n), kindOf(one));
    await p.boats(await boatClass(other), Number(m), kindOf(other));
  },
);
Step(
  "a {program} offering for up to {count} sailors that expects {count}, in a block with {count} {boats} on the morning of July 13",
  async (_, program: string, max: string, expected: string, count: string, boats: string) => {
    await blockOf(
      [await upTo(program, max, expected)],
      MORNING,
      { boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }] },
      JULY_13,
    );
  },
);
Step(
  "a {program} offering for up to {count} sailors that expects {count}, in a block with {count} {boats} and {count} {boats} on the morning of July 13",
  async (_, program: string, max: string, expected: string, n: string, one: string, m: string, other: string) => {
    await blockOf(
      [await upTo(program, max, expected)],
      MORNING,
      {
        boats: [
          { boat_class_id: await boatClass(one), count: Number(n) },
          { boat_class_id: await boatClass(other), count: Number(m) },
        ],
      },
      JULY_13,
    );
  },
);
Step(
  "a {program} offering for up to {count} sailors that expects {count}, in a block on the morning of July 13 with {count} of the organization's {boats} and {count} that sailors bring",
  async (_, program: string, max: string, expected: string, count: string, boats: string, theirs: string) => {
    await blockOf(
      [await upTo(program, max, expected)],
      MORNING,
      {
        boats: [
          { boat_class_id: await boatClass(boats), count: Number(count) },
          await from(PARTICIPANTS, theirs, boats),
        ],
      },
      JULY_13,
    );
  },
);
Step(
  "the planner is warned that on July 13 the organization needs {count} {boats} if every program fills, but has {count}",
  (_, needs: string, _boats: string, have: string) => {
    const found = warning("short_of_boats");
    expect(found).toMatchObject({ category: "allocation", date: JULY_13 });
    expect(found?.severity).toBe("warning");
    expect(found?.message).toMatch(
      new RegExp(
        // Each test's boat class has a name of its own, such as "Sailqubes boat-1".
        `^Tue July 13, .+: ${needs} .+ needed if every program fills\\. .+ has ${have}\\.$`,
      ),
    );
  },
);
Step(
  "the planner is shown an error that on July 13 the organization needs {count} {boats} for the sailors expected, but has {count}",
  (_, needs: string, _boats: string, have: string) => {
    const found = warning("short_of_boats");
    expect(found).toMatchObject({ category: "allocation", date: JULY_13, severity: "error" });
    expect(found?.message).toMatch(
      new RegExp(`^Tue July 13, .+: ${needs} .+ needed for the sailors expected\\. .+ has ${have}\\.$`),
    );
  },
);
Step("the planner isn't warned that the organization hasn't enough {boats}", () => {
  expect(p.warned("short_of_boats")).toBe(false);
});
Step(
  "a {program} offering for up to {count} sailors that expects {count}, in a block with one coach and enough boats for {count}",
  async (_, program: string, max: string, expected: string, boats: string) => {
    await blockOf([await upTo(program, max, expected)], MORNING, {
      staff: [await staffAt("Coach", 1)],
      boats: await enoughBoats(Number(boats)),
    });
  },
);
Step(
  "the planner is shown an error that on {string} {program} needs {count} staff, but has {count}",
  (_, when: string, _program: string, needs: string, has: string) => {
    expect(warning("short_of_staff")).toMatchObject({ category: "allocation", severity: "error", date: JUNE });
    expect(warning("short_of_staff")?.message).toMatch(
      new RegExp(`^${when}: .+ needs ${needs} staff\\. It has ${has}\\.$`),
    );
  },
);
Step("the planner isn't warned about staff", () => {
  expect(p.warned("short_of_staff")).toBe(false);
});

// Powerboats for the sailboats on the water.
Step("{program} have a powerboat for every {count} sailboats", async (_, program: string, sailboats: string) => {
  await p.programSettings(await theArea(), await programNamed(program), {
    sailboats_per_powerboat: Number(sailboats),
  });
});
Step(
  "a {program} block with {count} {boats}, and a {program} block with {count} {boats} and {count} {boats}, both on the morning of July 13",
  async (
    _,
    one: string,
    n: string,
    boats: string,
    other: string,
    m: string,
    more: string,
    k: string,
    coach: string,
  ) => {
    await blockOf(
      [await upTo(one, n)],
      MORNING,
      { boats: [{ boat_class_id: await boatClass(boats), count: Number(n) }] },
      JULY_13,
      one,
    );
    await blockOf(
      [await upTo(other, m)],
      MORNING,
      {
        boats: [
          { boat_class_id: await boatClass(more), count: Number(m) },
          { boat_class_id: await boatClass(coach), count: Number(k) },
        ],
      },
      JULY_13,
      other,
    );
  },
);
Step(
  "a {program} block with {count} {boats}, and a {program} block with {count} {boats}, {count} {boats} and {count} {boats} from the regatta host, both on the morning of July 13",
  async (
    _,
    one: string,
    n: string,
    boats: string,
    other: string,
    m: string,
    more: string,
    k: string,
    coach: string,
    lent: string,
    theirs: string,
  ) => {
    await blockOf(
      [await upTo(one, n)],
      MORNING,
      { boats: [{ boat_class_id: await boatClass(boats), count: Number(n) }] },
      JULY_13,
    );
    await blockOf(
      [await upTo(other, m)],
      MORNING,
      {
        boats: [
          { boat_class_id: await boatClass(more), count: Number(m) },
          { boat_class_id: await boatClass(coach), count: Number(k) },
          await from(HOST, lent, theirs),
        ],
      },
      JULY_13,
    );
  },
);
Step(
  "the planner is warned that on {string} the organization needs {count} powerboats if every program fills, but has {count}",
  (_, when: string, needed: string, have: string) => {
    expect(warning("short_of_powerboats")).toMatchObject({
      category: "allocation",
      severity: "warning",
      date: JULY_13,
      subject_id: "powerboats",
    });
    expect(warning("short_of_powerboats")?.message).toMatch(
      new RegExp(`^${when}: ${needed} powerboats needed if every program fills\\. .+ has ${have}\\.$`),
    );
  },
);
Step("the planner isn't warned about powerboats", () => {
  expect(p.warned("short_of_powerboats")).toBe(false);
});
for (const [text, name] of [
  [
    "the planner is shown an error on the block that on {string} it needs {count} powerboats, but has {count}",
    "A block",
  ],
  [
    "the planner is shown an error on the {program} block that on {string} it needs {count} powerboats, but has {count}",
    null,
  ],
] as const) {
  Step(text, (_, ...args: string[]) => {
    const [block, when, needed, given] = name === null ? args : [name, ...args];
    const found = p.out.warnings.filter((w) => w.code === "short_of_powerboats");
    expect(found).toEqual([
      expect.objectContaining({
        category: "allocation",
        severity: "error",
        date: JULY_13,
        subject_id: blocksNamed.get(block!),
      }),
    ]);
    // It says what each class of sailboats needs, such as "6 Optis at 3 per powerboat (2)".
    expect(found[0]!.message).toMatch(
      new RegExp(
        `^${when}: ${block} needs ${needed} powerboats and has ${given}: \\d+ .+ at \\d+ per powerboat \\(.+\\)\\.$`,
      ),
    );
  });
}
Step(
  "a {program} offering for up to {count} sailors, in a block with {count} coaches and {count} {boats}",
  async (_, program: string, max: string, coaches: string, count: string, boats: string) => {
    await blockOf([await upTo(program, max)], MORNING, {
      staff: [await staffAt("Coach", Number(coaches))],
      boats: [{ boat_class_id: await boatClass(boats), count: Number(count) }],
    });
  },
);
Step(
  "a block for up to {count} Guppies and up to {count} Minnows, with boats for {count} sailors",
  async (_, guppies: string, minnows: string, sailors: string) => {
    const offerings = [await upTo("Guppies", guppies), await upTo("Minnows", minnows)];
    await blockOf(offerings, MORNING, { boats: await enoughBoats(Number(sailors)) });
  },
);
// Sailors on the water at once.
const onWaterPractice = async (program: string, expected: string, fields: Row = {}) =>
  blockOf(
    [await upTo(program, expected)],
    MORNING,
    {
      staff: [await staffAt("Coach", 2)],
      boats: [{ boat_class_id: await boatClass("Sailqubes"), count: 12 }],
    },
    JUNE,
    "A block",
    fields,
  );
Step(
  "a {program} offering that expects {count} sailors, in a block with 2 coaches and 12 Sailqubes",
  async (_, program: string, expected: string) => {
    await onWaterPractice(program, expected);
  },
);
Step(
  "a {program} offering that expects {count} sailors, in a block with 2 coaches and 12 Sailqubes, where at most {count} sailors are on the water at once",
  async (_, program: string, expected: string, cap: string) => {
    await onWaterPractice(program, expected, { on_water_cap: Number(cap) });
  },
);
Step(
  "a {program} offering that expects {count} sailors, in a block with 2 coaches and 12 Sailqubes, where {percent} of the sailors are on the water at once",
  async (_, program: string, expected: string, percent: string) => {
    await onWaterPractice(program, expected, { on_water_share: share(percent) });
  },
);
Step(
  "a {program} offering that expects {count} sailors, in a block with 2 coaches and 12 Sailqubes, where at most {count} sailors, and {percent} of them, are on the water at once",
  async (_, program: string, expected: string, cap: string, percent: string) => {
    await onWaterPractice(program, expected, { on_water_cap: Number(cap), on_water_share: share(percent) });
  },
);
Step("the planner is shown an error that the block's boats seat too few sailors", () => {
  expect(warning("boats_seat_too_few")).toMatchObject({ category: "allocation", severity: "error" });
});
Step("the planner isn't warned that the block's boats seat too few sailors", () => {
  expect(p.warned("boats_seat_too_few")).toBe(false);
});
Step("the offering still expects {count} sailors", (_, expected: string) => {
  expect(p.out.pnl.find((x) => x.level === "offering")?.enrollment).toBe(Number(expected));
});

Step(
  "a block for up to {count} Guppies and up to {count} Minnows, with boats for {count} sailors, where {percent} of the sailors are on the water at once",
  async (_, guppies: string, minnows: string, sailors: string, percent: string) => {
    const offerings = [await upTo("Guppies", guppies), await upTo("Minnows", minnows)];
    await blockOf(offerings, MORNING, { boats: await enoughBoats(Number(sailors)) }, JUNE, "A block", {
      on_water_share: share(percent),
    });
  },
);
const pnlOf = (offering: Item) => p.out.pnl.find((x) => x.level === "offering" && x.subject_id === offering["id"]);
const offeringOfProgram = (program: string) => p.offerings.find((o) => o["product_id"] === programs[program])!;
Step("the offering's block can take {count} sailors", (_, sailors: string) => {
  expect(pnlOf(p.offerings[0]!)?.allocated_capacity).toBe(Number(sailors));
});
Step("the {program} offering's block can take {count} sailors", (_, program: string, sailors: string) => {
  expect(pnlOf(offeringOfProgram(program))?.allocated_capacity).toBe(Number(sailors));
});

// The fewest sailors at which an offering pays for itself.
Step(
  "an offering for up to {count} sailors at {money} a sailor, with {money} of its own costs",
  async (_, max: string, price: string, costs: string) => {
    const offering = await upTo(undefined, max, max, cents(price));
    await p.line(
      offering["plan_id"] as string,
      "costs",
      { cost_center_type: "offering", cost_center_id: offering["id"] },
      cents(costs),
    );
  },
);
Step(
  "a {program} offering for up to {count} sailors at {money} a sailor, with {money} of its own costs and a practice from {times} in a block with {count} coaches paid {money} an hour",
  async (
    _,
    program: string,
    max: string,
    price: string,
    costs: string,
    times: string,
    count: string,
    money: string,
  ) => {
    const offering = await upTo(program, max, max, cents(price));
    await p.line(
      offering["plan_id"] as string,
      "costs",
      { cost_center_type: "offering", cost_center_id: offering["id"] },
      cents(costs),
    );
    await blockOf([offering], times, await coachesPaid(count, money));
  },
);
Step("the offering pays for itself at {count} sailors", (_, sailors: string) => {
  expect(pnlOf(p.offerings[0]!)?.breakeven_enrollment).toBe(Number(sailors));
});
Step("the offering doesn't pay for itself, even when it's full", () => {
  expect(pnlOf(p.offerings[0]!)?.breakeven_enrollment).toBeNull();
});

// Readable result lines.
Step("{money} of office costs in a pool named {string}", async (_, money: string, name: string) => {
  const pool = await p.operationsRow("plan_pools", { name });
  await p.line(await p.operationsPlan(), "office", { cost_center_type: "pool", cost_center_id: pool }, cents(money), {
    name: "Office",
  });
});
// Financial Plans: each holds an Operations Plan and Program Plans, frozen together.
const NEEDS_OPERATIONS = "A Financial Plan needs an Operations Plan before it's frozen.";
const ONE_PER_AREA = "A Financial Plan holds one Operations Plan, and at most one Program Plan for each program area.";

/** The Financial Plans a scenario made, by name, and the one it's about. */
let named: Record<string, string> = {};
let financialPlan: string | undefined;
let started: string | undefined;
let attempt: { status: number; body: { errors?: { message: string }[] } } | undefined;
onEachScenario(() => {
  named = {};
  financialPlan = undefined;
  started = undefined;
  attempt = undefined;
});

/** Writes as "they", noting a row they made for cleanup, and keeps the answer in `attempt`. */
async function theyWrite(method: "POST" | "PATCH", path: string, data: Row): Promise<typeof attempt> {
  const { status, body } = await (await theirSession()).request(method, path, data);
  if (method === "POST" && status < 300) {
    created.push({ collection: path.split("/")[2]!, id: data["id"] });
  }
  attempt = { status, body };
  return attempt;
}
const expectOk = (answer: typeof attempt) => expect(answer?.status, JSON.stringify(answer?.body)).toBe(200);
const expectRefused = (answer: typeof attempt) => expect(answer?.status, JSON.stringify(answer?.body)).toBe(403);
const expectTold = (message: string) => {
  expect(attempt?.status, JSON.stringify(attempt?.body)).toBe(400);
  expect(attempt?.body.errors?.[0]?.message).toContain(message);
};

async function read(collection: string, filter: object, fields = "*"): Promise<Row[]> {
  const query = `filter=${encodeURIComponent(JSON.stringify(filter))}&fields=${fields}&limit=-1`;
  return (await admin()).ok("GET", `/items/${collection}?${query}`);
}
const one = async (collection: string, id: unknown, fields = "*"): Promise<Row> =>
  (await admin()).ok("GET", `${itemPath(collection, id)}?fields=${fields}`);

/** A new Financial Plan for `year`, as "they": for `parent`'s organization, or else the scenario's. */
async function theyStart(name: string, parent?: string, year = PLAN_YEAR): Promise<string> {
  const id = randomUUID();
  const organization = parent ? (await one("financial_plans", parent, "organization_id"))["organization_id"] : null;
  expectOk(
    await theyWrite("POST", "/items/financial_plans", {
      id,
      organization_id: organization ?? (await p.organization()),
      fiscal_year: year,
      name,
      ...(parent && { parent_id: parent }),
    }),
  );
  return id;
}

/** A new Financial Plan started from `parent`, as the admin, once its plans are copied in. */
async function adminStart(name: string, parent: string): Promise<string> {
  const set = await adminCreate("financial_plans", {
    id: randomUUID(),
    organization_id: await p.organization(),
    fiscal_year: PLAN_YEAR,
    name,
    status: "draft",
    parent_id: parent,
  });
  await copied(set.id);
  return set.id;
}

/** A Program Plan with one offering of `price` a sailor, and the offering. */
async function programWithOffering(
  price = 100_000,
  extra: Row = {},
  costs = 100_000,
): Promise<{ area: string; offering: Item }> {
  const area = await p.area();
  const offering = await p.offering(p.areaPlan(area), await p.product("program", area), price, 10, costs, extra);
  return { area, offering };
}

/** The plans of a Financial Plan started from another, once they're copied in. */
const plansOf = async (set: string) => (await copied(set)).map((plan) => plan["id"]);

/** The copy of `offering` in a Financial Plan started from the one that holds it. */
async function copyOf(offering: Item, set: string): Promise<Row> {
  const [copy] = await read("plan_offerings", {
    plan_id: { _in: await plansOf(set) },
    copied_from_id: { _eq: offering["id"] },
  });
  expect(copy, "the offering's copy").toBeDefined();
  return copy!;
}

/** The office costs an offering pays in a frozen Financial Plan's results. */
async function officeIn(set: string, offering: unknown): Promise<number> {
  const office = await p.account("office");
  return (await financialPlanResults(set)).lines
    .filter((l) => l["account_id"] === office && l["cost_center_id"] === offering)
    .reduce((t, l) => t + Number(l["amount_cents"]), 0);
}

// What a Financial Plan holds.
Step("they start a Financial Plan for next year with only an Operations Plan", async () => {
  financialPlan = await theyStart(`Financial Plan ${runId}`);
  expectOk(
    await theyWrite("POST", "/items/plans", { id: randomUUID(), financial_plan_id: financialPlan, kind: "operations" }),
  );
});
Step("the Financial Plan is a draft, with the Operations Plan in it", async () => {
  expect(await one("financial_plans", financialPlan, "status")).toMatchObject({ status: "draft" });
  expect(await read("plans", { financial_plan_id: { _eq: financialPlan } }, "kind")).toEqual([{ kind: "operations" }]);
});
Step("a draft Financial Plan with a Program Plan but no Operations Plan", async () => {
  await p.area();
  financialPlan = await p.draftSet(undefined, { operations: false });
});
Step("they try to freeze the Financial Plan", async () => {
  await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "frozen" });
});
Step("they're told that the Financial Plan needs an Operations Plan", () => expectTold(NEEDS_OPERATIONS));
Step("the Financial Plan is still a draft", async () => {
  expect(await one("financial_plans", financialPlan, "status")).toMatchObject({ status: "draft" });
});

Step("a draft Financial Plan with a Program Plan for Youth Racing", async () => {
  const area = await p.area();
  await (await admin()).ok("PATCH", itemPath("program_areas", area), { name: `Youth Racing ${runId}` });
  financialPlan = await p.draftSet();
});
Step("they try to add another Program Plan for Youth Racing to it", async () => {
  await theyWrite("POST", "/items/plans", {
    id: randomUUID(),
    financial_plan_id: financialPlan,
    kind: "program_area",
    program_area_id: p.areas[0],
  });
});
Step("they're told that the Financial Plan already has a Program Plan for Youth Racing", () => {
  expectTold(ONE_PER_AREA);
  expect(attempt?.body.errors?.[0]?.message).toContain("Youth Racing");
});

// Freezing a Financial Plan.
Step("a draft Financial Plan with an Operations Plan and two Program Plans", async () => {
  await p.area();
  await p.area();
  financialPlan = await p.draftSet();
});
Step("they freeze the Financial Plan", async () => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "frozen" }));
});
Step("the Financial Plan is frozen, and none of its three plans can change", async () => {
  expect(await one("financial_plans", financialPlan, "status")).toEqual({ status: "frozen" });
  const plans = await read("plans", { financial_plan_id: { _eq: financialPlan } }, "id");
  expect(plans).toHaveLength(3);
  for (const plan of plans) {
    expectRefused(await theyWrite("PATCH", itemPath("plans", plan["id"]), { notes: ["Changed."] }));
  }
});

// Several drafts a year, and starting one from another.
Step("a draft Financial Plan for next year named {string}", async (_, name: string) => {
  named[name] = await p.draftSet(name);
});
Step("they start another draft Financial Plan for next year named {string}", async (_, name: string) => {
  named[name] = await theyStart(name);
});
Step("next year has both drafts", async () => {
  const drafts = await read(
    "financial_plans",
    { organization_id: { _eq: await p.organization() }, fiscal_year: { _eq: PLAN_YEAR }, status: { _eq: "draft" } },
    "id",
  );
  expect(drafts.map((d) => d["id"]).sort()).toEqual(Object.values(named).sort());
});

let offering: Item | undefined;
onEachScenario(() => {
  offering = undefined;
});
Step(
  "a frozen Financial Plan named {string} with an offering at {money} a sailor",
  async (_, name: string, money: string) => {
    offering = (await programWithOffering(cents(money))).offering;
    // A staff level in its Operations Plan, for a draft an AI starts from it.
    await level("Coach");
    named[name] = await p.frozenSet(name);
  },
);
for (const text of [
  "they start a new Financial Plan from {string}",
  "they started a new Financial Plan from {string}",
]) {
  Step(text, async (_, name: string) => {
    started = await theyStart(`From ${name} ${runId}`, named[name]);
    await copied(started);
  });
}
Step("they start a Financial Plan for the year after from {string}", async (_, name: string) => {
  started = await theyStart(`After ${name} ${runId}`, named[name], PLAN_YEAR + 1);
  await copied(started);
});
Step("the new Financial Plan has the same offering at {money} a sailor", async (_, money: string) => {
  const copy = await copyOf(offering!, started!);
  expect(copy).toMatchObject({ offering_id: offering!["offering_id"], price_cents: cents(money) });
  expect(copy["id"]).not.toBe(offering!["id"]);
});
Step(
  "the new Financial Plan plans the offering at {money} a sailor, with no catalog offering yet",
  async (_, money: string) => {
    const [copy] = await read("plan_offerings", { plan_id: { _in: await plansOf(started!) } });
    // Next year's actual is made from the frozen plan by Sync from plan, not by the copy (cyc-seattle/platform#430).
    expect(copy).toMatchObject({ price_cents: cents(money), offering_id: null, copied_from_id: offering!["id"] });
  },
);
Step("its parent is {string}", async (_, name: string) => {
  expect(await one("financial_plans", started, "parent_id")).toEqual({ parent_id: named[name] });
});
Step("they change the offering's price to {money} a sailor in the new Financial Plan", async (_, money: string) => {
  const copy = await copyOf(offering!, started!);
  expectOk(await theyWrite("PATCH", itemPath("plan_offerings", copy["id"]), { price_cents: cents(money) }));
});
Step("{string} still has the offering at {money} a sailor", async (_, _name: string, money: string) => {
  expect(await one("plan_offerings", offering!["id"], "price_cents")).toEqual({ price_cents: cents(money) });
});

// An offering's term, one of the Operations Plan's.
let term: string | undefined;
onEachScenario(() => {
  term = undefined;
});
async function draftWithTerm(name: string, inTerm: boolean): Promise<void> {
  term = await p.operationsRow("plan_terms", { name, starts_on: `${PLAN_YEAR}-06-01`, ends_on: `${PLAN_YEAR}-08-31` });
  offering = (await programWithOffering(100_000, inTerm ? { term_id: term } : {})).offering;
  financialPlan = await p.draftSet();
}
Step("a draft Financial Plan whose Operations Plan has a term named {string}, with an offering", (_, name: string) =>
  draftWithTerm(name, false),
);
Step("a draft Financial Plan whose offering is in a term", () => draftWithTerm("Summer", true));
Step("they put the offering in {string}", async () => {
  expectOk(await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { term_id: term }));
});
Step("they take the offering out of its term", async () => {
  await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { term_id: null });
});
Step("the offering is in {string}", async () => {
  expect(await one("plan_offerings", offering!["id"], "term_id")).toEqual({ term_id: term });
});
Step("the offering is still in its term", async () => {
  expect(attempt?.status, JSON.stringify(attempt?.body)).toBe(400);
  expect(await one("plan_offerings", offering!["id"], "term_id")).toEqual({ term_id: term });
});

// Each term name once in an Operations Plan (cyc-seattle/platform#457).
const ONE_TERM_NAME =
  "An Operations Plan has each term name once, and one term with no name, which covers the whole year.";
const yearTerm = (name: string | null) => ({ name, starts_on: `${PLAN_YEAR}-01-01`, ends_on: `${PLAN_YEAR}-12-31` });
for (const [text, name] of [
  ["a draft Financial Plan whose Operations Plan has a term named {string}", undefined],
  ["a draft Financial Plan whose Operations Plan has a term with no name", null],
] as const) {
  Step(text, async (_, given?: string) => {
    term = await p.operationsRow("plan_terms", yearTerm(name === null ? null : given!));
    financialPlan = await p.draftSet();
  });
}
for (const [text, name] of [
  ["they add another term named {string} to the Operations Plan", undefined],
  ["they add another term with no name to the Operations Plan", null],
] as const) {
  Step(text, async (_, given?: string) => {
    await theyWrite("POST", "/items/plan_terms", {
      id: randomUUID(),
      plan_id: await p.operationsPlan(),
      ...yearTerm(name === null ? null : given!),
    });
  });
}
Step("they're told that an Operations Plan has each term name once", () => expectTold(ONE_TERM_NAME));

// An offering whose session starts outside its term.
Step("the Operations Plan has a term named {string}, from September 1 to November 30", async (_, name: string) => {
  term = await p.operationsRow("plan_terms", {
    name,
    starts_on: `${PLAN_YEAR}-09-01`,
    ends_on: `${PLAN_YEAR}-11-30`,
  });
});
Step("the Operations Plan has a term with no name, from January 1 to December 31", async () => {
  term = await p.operationsRow("plan_terms", yearTerm(null));
});
for (const text of [
  "an offering in {string} whose session starts on August 25",
  "an offering in that term whose session starts on August 25",
]) {
  Step(text, async () => {
    const area = await p.area();
    await p.offering(p.areaPlan(area), await p.product("program", area), 0, 1, 0, {
      term_id: term,
      starts_on: `${PLAN_YEAR}-08-25`,
      ends_on: `${PLAN_YEAR}-10-31`,
    });
  });
}
Step("the planner is warned that the offering starts outside its term", () => {
  expect(p.warned("outside_term")).toBe(true);
});
Step("the planner isn't warned that the offering starts outside its term", () => {
  expect(p.warned("outside_term")).toBe(false);
});

// An offering's activities, in a Financial Plan started from it.
let practice: Item | undefined;
onEachScenario(() => {
  practice = undefined;
});
Step("a frozen Financial Plan named {string} with a practice on June 6", async (_, name: string) => {
  ({ offering } = await programWithOffering());
  practice = await adminCreate("plan_activities", {
    id: randomUUID(),
    plan_id: offering["plan_id"],
    offering_id: offering["id"],
    date: `${PLAN_YEAR}-06-06`,
    start_time: "09:00",
    end_time: "12:00",
    kind: "practice",
    uses_boats: true,
  });
  named[name] = await p.frozenSet(name);
});
Step("its practice on June 6 is the same practice as the one in {string}", async () => {
  const copy = await copyOf(offering!, started!);
  const [activity] = await read("plan_activities", { offering_id: { _eq: copy["id"] } });
  expect(activity).toMatchObject({ date: `${PLAN_YEAR}-06-06`, start_time: "09:00:00", plan_id: copy["plan_id"] });
  expect(activity!["id"]).not.toBe(practice!["id"]);
});

Step(
  "a frozen Financial Plan named {string} with an offering in the week of Monday, June {int}, and a practice on Tuesday, June {int}",
  async (_, name: string, monday: number, tuesday: number) => {
    ({ offering } = await programWithOffering());
    const june = (date: number) => `${PLAN_YEAR}-06-${String(date).padStart(2, "0")}`;
    const week = await adminCreate("plan_sessions", {
      id: randomUUID(),
      plan_id: offering["plan_id"],
      name: "Week 1",
      starts_on: june(monday),
      ends_on: june(monday + 4),
    });
    await (await admin()).ok("PATCH", itemPath("plan_offerings", offering["id"]), { plan_session_id: week.id });
    practice = await adminCreate("plan_activities", {
      id: randomUUID(),
      plan_id: offering["plan_id"],
      offering_id: offering["id"],
      date: june(tuesday),
      start_time: "09:00",
      end_time: "12:00",
      kind: "practice",
      uses_boats: true,
    });
    named[name] = await p.frozenSet(name);
  },
);
Step(
  "the new Financial Plan's week runs from Monday, June {int} to Friday, June {int}",
  async (_, monday: number, friday: number) => {
    const copy = await copyOf(offering!, started!);
    const [week] = await read("plan_sessions", { id: { _eq: copy["plan_session_id"] } });
    const june = (date: number) => `${PLAN_YEAR + 1}-06-${String(date).padStart(2, "0")}`;
    expect(week).toMatchObject({ name: "Week 1", starts_on: june(monday), ends_on: june(friday) });
  },
);
Step("its practice is on Tuesday, June {int}", async (_, tuesday: number) => {
  const copy = await copyOf(offering!, started!);
  const [activity] = await read("plan_activities", { offering_id: { _eq: copy["id"] } });
  expect(activity).toMatchObject({ date: `${PLAN_YEAR + 1}-06-${String(tuesday).padStart(2, "0")}` });
});

Step("a draft Financial Plan", async () => {
  await p.area();
  financialPlan = await p.draftSet();
});
// A frozen Financial Plan never changes, apart from its name and note, until a Plan Admin turns it back into a draft.
Step("a frozen Financial Plan", async () => {
  ({ offering } = await programWithOffering());
  financialPlan = await p.frozenSet();
});
Step("they can't change the Financial Plan or any of its plans", async () => {
  expectRefused(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { fiscal_year: 2000 }));
  expectRefused(await theyWrite("PATCH", itemPath("plans", offering!["plan_id"]), { notes: ["Changed."] }));
  expectRefused(await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { price_cents: 1 }));
});
Step("they can't turn the Financial Plan back into a draft", async () => {
  expectRefused(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "draft" }));
  expect(await one("financial_plans", financialPlan, "status")).toEqual({ status: "frozen" });
});
Step("they turn the Financial Plan back into a draft", async () => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "draft" }));
  expect(await one("financial_plans", financialPlan, "status,frozen_by,frozen_at")).toEqual({
    status: "draft",
    frozen_by: null,
    frozen_at: null,
  });
});
Step("its plans can change again", async () => {
  await (await admin()).ok("PATCH", itemPath("plan_offerings", offering!["id"]), { price_cents: 1 });
});
// Its frozen results went with the unfreeze, so any there now are a draft's.
Step("its P&L is worked out again", () => financialPlanResults(financialPlan!));
Step("they can freeze it again", async () => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "frozen" }));
  expect(await one("financial_plans", financialPlan, "status")).toEqual({ status: "frozen" });
});
Step("they can't turn it back into a draft and rename it at once", async () => {
  expectRefused(
    await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "draft", name: "Fixed" }),
  );
  expect(await one("financial_plans", financialPlan, "status")).toEqual({ status: "frozen" });
});
Step("they can't delete the Financial Plan", async () => {
  const { status } = await (await theirSession()).request("DELETE", itemPath("financial_plans", financialPlan));
  expect(status).not.toBe(204);
  expect(await one("financial_plans", financialPlan, "id")).toEqual({ id: financialPlan });
});
Step("they can change its note to {string}", async (_, note: string) => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { note }));
  expect(await one("financial_plans", financialPlan, "note")).toEqual({ note });
});
let savedTotals: Row | undefined;
Step("they can change its name to {string}", async (_, name: string) => {
  savedTotals = (await financialPlanResults(financialPlan!)).totals;
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { name }));
  expect(await one("financial_plans", financialPlan, "name")).toEqual({ name });
});
Step("its P&L stays the same", async () => {
  expect((await financialPlanResults(financialPlan!)).totals).toEqual(savedTotals);
});

// A checkpoint of a draft, to start again from (cyc-seattle/platform#547).
let checkpoint: string | undefined;
onEachScenario(() => {
  checkpoint = undefined;
});
/** Saves a checkpoint of `set` as `session`, noting it for cleanup before its draft. */
async function saveCheckpoint(set: string, note: string, session?: DirectusSession) {
  const { status, body } = await (session ?? (await theirSession())).request(
    "POST",
    `/frozen-plans/drafts/${set}/checkpoints`,
    { note },
  );
  expect(status, JSON.stringify(body)).toBe(200);
  const id = (body as { id: string }).id;
  created.push({ collection: "financial_plans", id });
  return id;
}
Step("a draft Financial Plan with an offering at {money} a sailor", async (_, money: string) => {
  offering = (await programWithOffering(cents(money))).offering;
  financialPlan = await p.draftSet();
});
Step("they saved a checkpoint of it with the note {string}", async (_, note: string) => {
  checkpoint = await saveCheckpoint(financialPlan!, note);
});
Step("they change the offering's price to {money} a sailor in the draft", async (_, money: string) => {
  expectOk(await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { price_cents: cents(money) }));
});
Step("they start a new Financial Plan from the checkpoint", async () => {
  started = await theyStart(`From a checkpoint ${runId}`, checkpoint);
  await copied(started);
});
Step("the new Financial Plan has the offering at {money} a sailor", async (_, money: string) => {
  const copy = await copyOf((await copyOf(offering!, checkpoint!)) as Item, started!);
  expect(copy).toMatchObject({ offering_id: offering!["offering_id"], price_cents: cents(money) });
});
Step("the checkpoint shows that they saved it, with its note and its P&L", async () => {
  expect(await one("financial_plans", checkpoint, "status,parent_id,note,user_created,date_created")).toEqual({
    status: "checkpoint",
    parent_id: financialPlan,
    note: "Before Summer staffing changes",
    user_created: await them().userId(),
    date_created: expect.any(String),
  });
  const { totals } = await financialPlanResults(checkpoint!);
  expect(totals).toBeDefined();
});
Step("a checkpoint of a draft Financial Plan", async () => {
  ({ offering } = await programWithOffering());
  financialPlan = await p.draftSet();
  checkpoint = await saveCheckpoint(financialPlan, "Before a test's changes", await admin());
});
Step("they can't change the checkpoint or any of its plans", async () => {
  const copy = await copyOf(offering!, checkpoint!);
  expectRefused(await theyWrite("PATCH", itemPath("financial_plans", checkpoint), { status: "draft" }));
  expectRefused(await theyWrite("PATCH", itemPath("financial_plans", checkpoint), { fiscal_year: 2000 }));
  expectRefused(await theyWrite("PATCH", itemPath("plans", copy["plan_id"]), { notes: ["Changed."] }));
  expectRefused(await theyWrite("PATCH", itemPath("plan_offerings", copy["id"]), { price_cents: 1 }));
  expect(await one("financial_plans", checkpoint, "status")).toEqual({ status: "checkpoint" });
});
Step("they can't delete the checkpoint", async () => {
  const { status } = await (await theirSession()).request("DELETE", itemPath("financial_plans", checkpoint));
  expect(status).not.toBe(204);
  expect(await one("financial_plans", checkpoint, "id")).toEqual({ id: checkpoint });
});
Step("they can change the checkpoint's note to {string}", async (_, note: string) => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", checkpoint), { note }));
  expect(await one("financial_plans", checkpoint, "note")).toEqual({ note });
});
Step("they can't delete the draft", async () => {
  const { status, body } = await (await theirSession()).request("DELETE", itemPath("financial_plans", financialPlan));
  expect(status, JSON.stringify(body)).toBe(403);
  expect(JSON.stringify(body)).toContain("A draft with checkpoints can't be deleted.");
  expect(await one("financial_plans", financialPlan, "id")).toEqual({ id: financialPlan });
});

// A Financial Plan's P&L.
Step("a draft Financial Plan with two Program Plans whose offerings each cost {money}", async (_, money: string) => {
  await programWithOffering(10_000, {}, cents(money));
  await programWithOffering(10_000, {}, cents(money));
  financialPlan = await p.draftSet();
});
Step("each Program Plan's offering pays {money} of the office costs", async (_, money: string) => {
  const office = await p.account("office");
  for (const each of p.offerings) {
    expect(p.total(onOffering(each["id"], office))).toBe(cents(money));
  }
});
Step("a draft Financial Plan whose offering takes in {money}", async (_, money: string) => {
  const area = await p.area();
  offering = await p.offering(p.areaPlan(area), await p.product("program", area), cents(money), 1);
  financialPlan = await p.draftSet();
});
Step("a draft Financial Plan whose offering costs {money}", async (_, money: string) => {
  const area = await p.area();
  offering = await p.offering(p.areaPlan(area), await p.product("program", area), 0, 1, cents(money));
  financialPlan = await p.draftSet();
});
Step("they change the offering to take in {money}", async (_, money: string) => {
  // The offering has one sailor, so its price is what it takes in.
  expectOk(await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { price_cents: cents(money) }));
});
// A change to the catalog queues every draft to be worked out again, one at a time, so under a
// whole run's writes a draft's new P&L can take well over a minute.
const DRAFT_RESULTS = { timeout: 180_000, interval: 1000 };
Step("they see that the Financial Plan's P&L shows the offering takes in {money}", async (_, money: string) => {
  // Through the items API, as an AI does over Directus's MCP server, which can't run the engine. A
  // draft's P&L is worked out again a moment after each change, so this waits for the new one.
  const they = await theirSession();
  const filter = encodeURIComponent(
    JSON.stringify({ financial_plan_id: { _eq: financialPlan }, level: { _eq: "offering" } }),
  );
  const revenue = async () => {
    const { status, body } = await they.request("GET", `/items/plan_result_pnl?limit=-1&filter=${filter}`);
    expect(status).toBe(200);
    const rows = (body as { data: Row[] }).data;
    return Number(rows.find((r) => r["subject_id"] === offering!["id"])?.["revenue_cents"]);
  };
  await expect.poll(revenue, DRAFT_RESULTS).toBe(cents(money));
});
Step("the Financial Plan's P&L shows that the offering takes in {money}", async (_, money: string) => {
  // A draft's P&L is worked out again a moment after each change, so this waits for the new one.
  const revenue = async () => {
    const { pnl } = await financialPlanResults(financialPlan!);
    const mine = pnl.find((r) => r["level"] === "offering" && r["subject_id"] === offering!["id"]);
    return Number(mine?.["revenue_cents"]);
  };
  await expect.poll(revenue, DRAFT_RESULTS).toBe(cents(money));
});
Step(
  "a draft Financial Plan that pays a director {percent} of an offering in {string} that takes in {money}",
  async (_, percent: string, term: string, money: string) => {
    await directorWithBonus(share(percent));
    offering = await bonusProgram(cents(money), 0, { term_id: await termKey(term) });
    financialPlan = await p.draftSet();
  },
);
Step(
  "the Financial Plan's P&L shows that the program area takes in {money} in {string}",
  async (_, money: string, term: string) => {
    const { pnl } = await financialPlanResults(financialPlan!);
    const row = pnl.find(
      (r) => r["level"] === "program_area_term" && r["subject_id"] === earner!.area && r["term_name"] === term,
    );
    expect(Number(row?.["revenue_cents"])).toBe(cents(money));
  },
);
Step(
  "the Financial Plan's P&L shows that the director's bonus for {string} is {money}",
  async (_, term: string, money: string) => {
    const { bonuses } = await financialPlanResults(financialPlan!);
    expect(Number(bonuses.find((r) => r["term_name"] === term)?.["bonus_cents"])).toBe(cents(money));
  },
);
Step(
  "a frozen Financial Plan named {string} whose offering pays {money} of office costs",
  async (_, name: string, money: string) => {
    ({ offering } = await programWithOffering(10_000));
    await p.line(
      await p.operationsPlan(),
      "office",
      { cost_center_type: "pool", cost_center_id: await p.pool() },
      cents(money),
    );
    // Its offering is the plan's only program, so it takes all of the office costs.
    named[name] = await p.frozenSet(name);
  },
);
Step(
  "a planner freezes a Financial Plan started from {string} with twice the office costs",
  async (_, name: string) => {
    const child = await adminStart(`From ${name} ${runId}`, named[name]!);
    const [line] = await read("plan_budget_lines", {
      plan_id: { _in: await plansOf(child) },
      cost_center_type: { _eq: "pool" },
    });
    await (
      await admin()
    ).ok("PATCH", itemPath("plan_budget_lines", line!["id"]), { amount_cents: Number(line!["amount_cents"]) * 2 });
    await p.freeze(child);
    await financialPlanResults(child);
  },
);
Step(
  "the P&L of {string} still shows that the offering pays {money} of office costs",
  async (_, name: string, money: string) => {
    expect(await officeIn(named[name]!, offering!["id"])).toBe(cents(money));
  },
);
Step(
  "the Financial Plan's P&L names the offering's share of the office {string}, in the pool {string}",
  async (_, lineName: string, poolName: string) => {
    const { lines } = await financialPlanResults(financialPlan!);
    const share = lines.find(
      (l) => l["cost_center_id"] === offering!["id"] && l["account_id"] === p.lines["office"]!["account_id"],
    );
    expect(share?.["line_name"]).toBe(lineName);
    const [pool] = await read("plan_pools", { id: { _eq: share?.["pool_id"] } }, "name");
    expect(pool?.["name"]).toBe(poolName);
  },
);
// Explanations: the steps each figure is calculated in (cyc-seattle/platform#475).
const stepsOf = (table: { step: string }[]) => table.map((r) => r.step).join("\n");
const offeringPnl = async () =>
  (await financialPlanResults(financialPlan!)).pnl.find(
    (r) => r["level"] === "offering" && r["subject_id"] === offering!["id"],
  );
Step("the Financial Plan's P&L explains the offering's revenue:", async (_, table: { step: string }[]) => {
  expect((await offeringPnl())?.["revenue_explanation"]).toBe(stepsOf(table));
});
Step("the Financial Plan's P&L explains the offering's expenses:", async (_, table: { step: string }[]) => {
  expect((await offeringPnl())?.["expense_explanation"]).toBe(stepsOf(table));
});
Step("the Financial Plan's P&L explains the offering's share of the office:", async (_, table: { step: string }[]) => {
  const { lines } = await financialPlanResults(financialPlan!);
  const share = lines.find(
    (l) => l["cost_center_id"] === offering!["id"] && l["account_id"] === p.lines["office"]!["account_id"],
  );
  expect(share?.["explanation"]).toBe(stepsOf(table));
});
Step(
  "the Financial Plan's P&L explains the director's bonus for {string}:",
  async (_, term: string, table: { step: string }[]) => {
    const { bonuses } = await financialPlanResults(financialPlan!);
    const [program] = await read("products", { id: { _eq: offering!["product_id"] } }, "name");
    expect(bonuses.find((r) => r["term_name"] === term)?.["bonus_explanation"]).toBe(
      stepsOf(table).replaceAll("<program>", String(program?.["name"])),
    );
  },
);
Step("they can't change a frozen Financial Plan's P&L", async () => {
  await planRows();
  const [results] = await read("plan_results", { financial_plan_id: { _eq: row["financial_plans@frozen"] } }, "id");
  expectRefused(await theyWrite("PATCH", itemPath("plan_results", results!["id"]), { net_change_in_cash_cents: 1 }));
});
Step("they can't add a P&L to a draft Financial Plan", async () => {
  await planRows();
  expectRefused(
    await theyWrite("POST", "/items/plan_results", {
      id: randomUUID(),
      financial_plan_id: row["financial_plans@draft"],
      net_change_in_cash_cents: 0,
    }),
  );
});

// A plan's notes: the planner's own short notes, which a frozen Financial Plan keeps.
const SHORT_NOTES = "Each note is one line of at most 280 characters.";
Step("they can write a Program Plan's notes", async () => {
  expectOk(
    await theyWrite("PATCH", itemPath("plans", p.areaPlan(p.areas[0]!)), {
      notes: ["Practice on Mondays and Fridays.", "No practice on school holidays."],
    }),
  );
});
Step("a frozen Financial Plan whose Program Plan has notes", async () => {
  const area = await p.area();
  await (await admin()).ok("PATCH", itemPath("plans", p.areaPlan(area)), { notes: ["Practice on Wednesdays."] });
  financialPlan = await p.frozenSet();
});
Step("they can't change the Program Plan's notes", async () => {
  expectRefused(
    await theyWrite("PATCH", itemPath("plans", p.areaPlan(p.areas[0]!)), { notes: ["Practice every day."] }),
  );
});
Step("they try to give a Program Plan a note longer than 280 characters", async () => {
  await theyWrite("PATCH", itemPath("plans", p.areaPlan(p.areas[0]!)), { notes: ["Practice. ".repeat(29)] });
});
Step("they're told that each note is one line of at most 280 characters", () => expectTold(SHORT_NOTES));

// Who can do what with a Financial Plan.
Step("a draft Financial Plan someone else started", () => planRows());
Step("they can see the Financial Plan and its P&L", async () => {
  await planRows();
  const they = await theirSession();
  expect((await they.request("GET", itemPath("financial_plans", row["financial_plans@frozen"]))).status).toBe(200);
  const filter = encodeURIComponent(JSON.stringify({ financial_plan_id: { _eq: row["financial_plans@frozen"] } }));
  const { status, body } = await they.request("GET", `/items/plan_results?filter=${filter}`);
  expect(status).toBe(200);
  expect(body.data).toHaveLength(1);
});
Step("they can't start, freeze, or make a Financial Plan active", async () => {
  await planRows();
  expectRefused(
    await theyWrite("POST", "/items/financial_plans", {
      id: randomUUID(),
      organization_id: row["organizations"],
      fiscal_year: PLAN_YEAR,
      name: "Refused",
    }),
  );
  expectRefused(
    await theyWrite("PATCH", itemPath("financial_plans", row["financial_plans@draft"]), { status: "frozen" }),
  );
  expectRefused(
    await theyWrite("PATCH", itemPath("financial_plans", row["financial_plans@frozen"]), {
      effective_from: `${PLAN_YEAR}-05-01`,
    }),
  );
});

// A program's settings and notes in a Financial Plan started from another.
let settings: string | undefined;
onEachScenario(() => {
  settings = undefined;
});
Step(
  "a frozen Financial Plan named {string} where {program} have a coach for every {count} sailors",
  async (_, name: string, program: string, sailors: string) => {
    settings = await p.programSettings(await theArea(), await programNamed(program), {
      staff_level_id: (await level("Coach"))["staff_level_id"],
      sailors_per_coach: Number(sailors),
    });
    named[name] = await p.frozenSet(name);
  },
);
Step(
  "they change {program} to a coach for every {count} sailors in the new Financial Plan",
  async (_, _program: string, sailors: string) => {
    const original = await one("plan_programs", settings, "product_id");
    const inCopies = { plan_id: { _in: await plansOf(started!) }, product_id: { _eq: original["product_id"] } };
    const [copy] = await read("plan_programs", inCopies, "id");
    expectOk(await theyWrite("PATCH", itemPath("plan_programs", copy!["id"]), { sailors_per_coach: Number(sailors) }));
  },
);
Step(
  "{string} still has {program} with a coach for every {count} sailors",
  async (_, _name: string, _program: string, sailors: string) => {
    expect(Number((await one("plan_programs", settings, "sailors_per_coach"))["sailors_per_coach"])).toBe(
      Number(sailors),
    );
  },
);
Step("they can write the notes for one of a Program Plan's programs", async () => {
  const area = p.areas[0]!;
  const id = await p.programSettings(area, await p.product("program", area), {});
  expectOk(
    await theyWrite("PATCH", itemPath("plan_programs", id), {
      notes: ["If there are more than 12 Guppies, add a Junior Instructor."],
    }),
  );
});

/** A director's program in the Operations Plan. Returns the row that gives its rates. */
async function directorsProgram(): Promise<string> {
  const plan = await p.operationsPlan();
  const owner = await p.bonus(plan, 0.1, []);
  return p.owns(owner, plan, await p.product("program", p.areas[0]!), 0.1);
}
Step("they can't set the shared cost rate of a director's program", async () => {
  const id = await directorsProgram();
  expectRefused(await theyWrite("PATCH", itemPath("plan_bonus_owner_products", id), { shared_cost_rate: 0.35 }));
});
Step("they can set the shared cost rate of a director's program", async () => {
  const id = await directorsProgram();
  expectOk(await theyWrite("PATCH", itemPath("plan_bonus_owner_products", id), { shared_cost_rate: 0.35 }));
});

// A draft the planner's AI filled in, which the planner keeps or deletes.
const AI_NOTE = "Gave the June 6 practice a block with two coaches. Nothing is left to warn about.";
let aiBlock: string | undefined;
onEachScenario(() => {
  aiBlock = undefined;
});
Step("a frozen Financial Plan named {string}", async (_, name: string) => {
  ({ offering } = await programWithOffering());
  // The staff level the AI gives its blocks, copied into the draft with the rest.
  await level("Coach");
  named[name] = await p.frozenSet(name);
});
Step(
  "a draft their AI started from {string}, with its blocks filled in and a note of what it changed",
  async (_, name: string) => {
    // As the planner's AI does it over Directus's MCP server, with the planner's own policy.
    started = await theyStart(`AI allocations ${runId}`, named[name]);
    const { id: offeringCopy, plan_id: copy } = await copyOf(offering!, started);
    aiBlock = randomUUID();
    const practice = randomUUID();
    const coach = await level("Coach");
    for (const [collection, data] of [
      ["plan_activity_blocks", { id: aiBlock, date: `${PLAN_YEAR}-06-06`, name: "Morning" }],
      [
        "plan_activities",
        {
          id: practice,
          offering_id: offeringCopy,
          block_id: aiBlock,
          date: `${PLAN_YEAR}-06-06`,
          start_time: "09:00",
          end_time: "12:00",
          kind: "practice",
          uses_boats: false,
        },
      ],
      [
        "plan_activity_staff",
        { id: randomUUID(), activity_id: practice, staff_level_id: coach["staff_level_id"], count: 2 },
      ],
    ] as const) {
      expectOk(await theyWrite("POST", `/items/${collection}`, { plan_id: copy, key: randomUUID(), ...data }));
    }
    expectOk(await theyWrite("PATCH", itemPath("financial_plans", started), { note: AI_NOTE }));
  },
);
Step("they freeze the draft", async () => {
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", started), { status: "frozen" }));
});
Step("the draft is frozen with its blocks, its note, and its P&L", async () => {
  expect(await one("financial_plans", started, "status,note")).toEqual({ status: "frozen", note: AI_NOTE });
  expect(await one("plan_activity_blocks", aiBlock, "id")).toEqual({ id: aiBlock });
  expect((await financialPlanResults(started!)).totals).toBeDefined();
});
Step("they delete the draft", async () => {
  const { status } = await (await theirSession()).request("DELETE", itemPath("financial_plans", started));
  expect(status).toBe(204);
});
Step("the draft is gone", async () => {
  expect(await read("financial_plans", { id: { _eq: started } }, "id")).toEqual([]);
});

// A frozen Financial Plan's warnings.
Step("a draft Financial Plan whose Program Plan has a practice on August 2, a closed day", async () => {
  ({ offering } = await programWithOffering());
  await p.activities(offering, [AUGUST_2], "09:00", "12:00");
  await p.operationsRow("plan_closed_dates", { date: AUGUST_2, name: "A closed day" });
  financialPlan = await p.draftSet();
});
Step(
  "the Financial Plan's warnings say that the practice on August 2, in its Program Plan, is on a closed day",
  async () => {
    const planner = (await userFor({ policies: ["Plan Reader"] })).session;
    const filter = encodeURIComponent(
      JSON.stringify({ financial_plan_id: { _eq: financialPlan }, code: { _eq: "closed_date" } }),
    );
    // The hook writes a frozen Financial Plan's results just after the freeze answers.
    const warnings = async () =>
      planner.ok("GET", `/items/plan_result_warnings?filter=${filter}&fields=plan_id,date,category,severity`);
    await expect
      .poll(warnings, { timeout: 60_000, interval: 1000 })
      .toEqual([{ plan_id: offering!["plan_id"], date: AUGUST_2, category: "allocation", severity: "warning" }]);
  },
);

// What a Plan Writer and a Plan Admin can do, and the date a Financial Plan is active from.
const ONE_PER_DATE = "Another Financial Plan for the year is already active from that date.";
const IN_FORCE_NOT_ARCHIVED = "The plan in force can't be archived";
const BONUS_IN_OPERATIONS = "A bonus goes in the Operations Plan.";
const CAPITAL_IN_LIST = "A purchase on an asset account goes in the capital list";
const COST_ON_CLUB = "A cost goes on a program, a program area, a pool, or Fundraising, not the whole club.";
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
pattern("when", new RegExp(`(?:${MONTHS.join("|")}) \\d{1,2}|today|next month|last month`));
/** A day the features name, as `YYYY-MM-DD`: a date in the plan year, or one from the database's today, in UTC. */
function dayOf(when: string): string {
  const fromToday = { today: 0, "next month": 30, "last month": -30 }[when];
  if (fromToday !== undefined) return new Date(Date.now() + fromToday * 86_400_000).toISOString().slice(0, 10);
  const [month, day] = when.split(" ");
  return `${PLAN_YEAR}-${String(MONTHS.indexOf(month!) + 1).padStart(2, "0")}-${day!.padStart(2, "0")}`;
}
/** The Financial Plan the scenario named first, which later ones start from, since a plan is in only one. */
let firstSet: string | undefined;
onEachScenario(() => {
  firstSet = undefined;
});
/** A Financial Plan named `name`, the first frozen, and each one after started from it, as the admin. */
async function aFinancialPlan(name: string, { frozen = true } = {}): Promise<string> {
  if (firstSet === undefined) {
    await p.area();
    named[name] = frozen ? await p.frozenSet(name) : await p.draftSet(name);
    firstSet = named[name];
  } else {
    named[name] = await adminStart(name, firstSet);
  }
  return named[name]!;
}
const activeFrom = async (set: string, when: string) =>
  (await admin()).ok("PATCH", itemPath("financial_plans", set), { effective_from: dayOf(when) });
/** The scenario's organization's Financial Plan in force on `when`. */
async function inForce(when: string): Promise<unknown> {
  const sets = await read(
    "financial_plans",
    { organization_id: { _eq: await p.organization() }, fiscal_year: { _eq: PLAN_YEAR } },
    "id,effective_from",
  );
  return planInForce(sets as { id: unknown; effective_from: string | null }[], dayOf(when))?.id;
}

for (const text of ["a Financial Plan named {string}, active from {when}", "one named {string}, active from {when}"]) {
  Step(text, async (_, name: string, when: string) => activeFrom(await aFinancialPlan(name), when));
}
for (const text of ["a Financial Plan named {string}, in force today", "one named {string}, in force today"]) {
  Step(text, async (_, name: string) => activeFrom(await aFinancialPlan(name), "today"));
}
Step("a draft Financial Plan named {string}", async (_, name: string) => {
  await aFinancialPlan(name, { frozen: false });
});
Step("{string} is in force on {when}", async (_, name: string, when: string) => {
  expect(await inForce(when)).toBe(named[name]);
});
Step("{string} is still in force today", async (_, name: string) => {
  expect(await inForce("today")).toBe(named[name]);
});
Step("{string} is in force from {when}", async (_, name: string, when: string) => {
  expect(await one("financial_plans", named[name], "effective_from")).toEqual({ effective_from: dayOf(when) });
  expect(await inForce(when)).toBe(named[name]);
});
Step("they make {string} active from {when}", async (_, name: string, when: string) => {
  await theyWrite("PATCH", itemPath("financial_plans", named[name]), { effective_from: dayOf(when) });
});
Step("they're told that another Financial Plan for the year is active from that date", () => expectTold(ONE_PER_DATE));

Step("a draft Financial Plan in force today, with an offering at {money} a sailor", async (_, money: string) => {
  ({ offering } = await programWithOffering(cents(money)));
  financialPlan = await p.draftSet();
  await activeFrom(financialPlan, "today");
});
Step("a draft Financial Plan in force today", async () => {
  await p.area();
  financialPlan = await p.draftSet();
  await activeFrom(financialPlan, "today");
});
Step("they change the offering's price to {money} a sailor", async (_, money: string) => {
  expectOk(await theyWrite("PATCH", itemPath("plan_offerings", offering!["id"]), { price_cents: cents(money) }));
});
Step("the draft is still in force, and its P&L has the offering at {money} a sailor", async (_, money: string) => {
  expect(await inForce("today")).toBe(financialPlan);
  // A draft's P&L is worked out again a moment after each change. The offering has 10 sailors.
  const revenue = async () => {
    const { pnl } = await financialPlanResults(financialPlan!);
    const mine = pnl.find((r) => r["level"] === "offering" && r["subject_id"] === offering!["id"]);
    return Number(mine?.["revenue_cents"]);
  };
  await expect.poll(revenue, DRAFT_RESULTS).toBe(cents(money) * 10);
});
Step("they freeze it", async () => {
  await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "frozen" });
});
Step("it's frozen, and still in force", async () => {
  expectOk(attempt);
  expect(await one("financial_plans", financialPlan, "status")).toEqual({ status: "frozen" });
  expect(await inForce("today")).toBe(financialPlan);
});

Step("a frozen Financial Plan active from {when}", async (_, when: string) => {
  await p.area();
  financialPlan = await p.frozenSet();
  await activeFrom(financialPlan, when);
});
Step("they change its date to {when}", async (_, when: string) => {
  await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { effective_from: dayOf(when) });
});
Step("it's in force from {when}", async (_, when: string) => {
  expectOk(attempt);
  expect(await one("financial_plans", financialPlan, "effective_from")).toEqual({ effective_from: dayOf(when) });
});

for (const text of ["they try to archive {string}", "they archive {string}"]) {
  Step(text, async (_, name: string) => {
    await theyWrite("PATCH", itemPath("financial_plans", named[name]), { archived_at: new Date().toISOString() });
  });
}
Step("they're told that the plan in force can't be archived", () => expectTold(IN_FORCE_NOT_ARCHIVED));
Step("{string} is archived", async (_, name: string) => {
  expectOk(attempt);
  expect((await one("financial_plans", named[name], "archived_at"))["archived_at"]).not.toBeNull();
});

// What each kind of planner can change. The run's draft holds a Program Plan and an Operations Plan.
const OPERATIONS_ROWS = new Set(OPERATIONS_PLAN_ROWS);
Step("they can start a Financial Plan from another", async () => {
  await planRows();
  started = await theyStart(`Started ${runId}`, row["financial_plans@frozen"]);
  expect(await copied(started)).toHaveLength(2);
});
Step("they can change its Program Plans", async () => {
  for (const collection of PLAN_ROWS.filter((c) => !OPERATIONS_ROWS.has(c))) {
    expectOk(await theyWrite("PATCH", itemPath(collection, row[`${collection}@draft`]), change(collection)));
  }
  expectOk(await theyWrite("PATCH", itemPath("plans", row["plans@draft"]), { notes: ["Changed."] }));
});
Step("they can't change its Operations Plan", async () => {
  for (const collection of OPERATIONS_PLAN_ROWS) {
    expectRefused(await theyWrite("PATCH", itemPath(collection, row[`${collection}@draft`]), change(collection)));
  }
  expectRefused(await theyWrite("PATCH", itemPath("plans", row["plans@draft-operations"]), { notes: ["No."] }));
});
Step("they can change its Operations Plan", async () => {
  for (const collection of OPERATIONS_PLAN_ROWS) {
    expectOk(await theyWrite("PATCH", itemPath(collection, row[`${collection}@draft`]), change(collection)));
  }
  expectOk(await theyWrite("PATCH", itemPath("plans", row["plans@draft-operations"]), { notes: ["Yes."] }));
});
Step("they can't freeze it, make it active, or archive it", async () => {
  for (const write of [
    { status: "frozen" },
    { effective_from: `${PLAN_YEAR}-05-01` },
    { archived_at: new Date().toISOString() },
  ]) {
    expectRefused(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), write));
  }
  expect(await one("financial_plans", financialPlan, "status,effective_from,archived_at")).toEqual({
    status: "draft",
    effective_from: null,
    archived_at: null,
  });
});
Step("they can make it active from a date, and freeze it", async () => {
  expectOk(
    await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { effective_from: `${PLAN_YEAR}-05-01` }),
  );
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", financialPlan), { status: "frozen" }));
});
Step("they can archive a Financial Plan that isn't active", async () => {
  const other = await adminStart(`Not active ${runId}`, financialPlan!);
  expectOk(await theyWrite("PATCH", itemPath("financial_plans", other), { archived_at: new Date().toISOString() }));
});

Step("they add a bonus to one of its Program Plans", async () => {
  await theyWrite("POST", "/items/plan_bonus_owners", {
    id: randomUUID(),
    plan_id: p.areaPlan(p.areas[0]!),
    role_name: "Director",
    account_id: await p.account("bonus"),
  });
});
Step("they're told that bonuses go in the Operations Plan", () => expectTold(BONUS_IN_OPERATIONS));

// A Program Plan line that moves a cost off the area's programs, for a Plan Admin to look over.
const SHIFTS: Record<string, (area: string) => Promise<Row>> = {
  "charged to an indirect cost pool": async () => ({ cost_center_type: "pool", cost_center_id: await p.pool() }),
  "charged to Fundraising": async () => ({ cost_center_type: "fundraising", cost_center_id: null }),
};
parameter("shift", Object.keys(SHIFTS));
Step("a draft Financial Plan whose Program Plan has a line {shift}", async (_, shift: string) => {
  const area = await p.area();
  await p.line(p.areaPlan(area), "storage", await SHIFTS[shift]!(area), 100_000);
});
Step("the planner is warned that the line moves a cost off the area's programs", () => {
  expect(p.warned("cost_off_programs")).toBe(true);
});
Step("a draft Financial Plan whose Operations Plan has a line charged to an indirect cost pool", async () => {
  await p.area();
  await p.line(
    await p.operationsPlan(),
    "storage",
    { cost_center_type: "pool", cost_center_id: await p.pool() },
    100_000,
  );
});
Step("the planner isn't warned about the line", () => {
  expect(p.warned("cost_off_programs")).toBe(false);
});

/** planning.feature, which planning-1 to planning-4 split between them, since it took 45 minutes in one file. */
export function describePlanning(shard: Shard): void {
  describeAccessFeature("planning.feature", {}, shard);
}
