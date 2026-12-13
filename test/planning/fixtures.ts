// Small invented fixtures. Every figure here is made up.
import { computePlan as engine } from "../../src/planning/index.ts";
import { explanationProblems } from "./explained.ts";
import { valuesProblems } from "./values.ts";
import type {
  Account,
  CostLine,
  DateString,
  EngineOutput,
  Id,
  PlanActivity,
  PlanActivityBlock,
  PlanActivityBoats,
  PlanActivityCost,
  PlanRate,
  PlanActivityStaff,
  PlanBudgetLine,
  PlanData,
  PlanLaborLine,
  OfferingInPlan,
  PlanOffering,
  PlanPayrollTax,
  PlanPool,
  PlanProgram,
  PlanRevenueCharge,
  PlanSalariedPosition,
  PlanStaffLevel,
  Pnl,
  Product,
  ProgramArea,
} from "../../src/planning/index.ts";

let counter = 0;
export function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

function versioned(prefix: string): { id: string; plan_id: string } {
  return { id: nextId(prefix), plan_id: "v1" };
}

function account(
  id: string,
  number: string,
  type: Account["type"],
  default_function: Account["default_function"] = null,
): Account {
  return {
    id,
    number,
    name: id,
    type,
    // Every revenue and expense account has a Form 990 line, or the engine warns.
    form_990_line_id: type === "revenue" ? F990.programService : type === "expense" ? F990.otherExpenses : null,
    default_function,
    parent_id: null,
    contra_account_id: null,
    retired: false,
    included_in_mtdc: true,
  };
}

/** The Form 990 lines the fixtures' accounts are on. */
export const F990 = {
  programService: "990-VIII-2a",
  otherExpenses: "990-IX-24a",
  grantsToIndividuals: "990-IX-2",
} as const;

/** The boat providers every plan starts with: the organization's own boats, participants', and a charter's. */
export const PROVIDER = { ours: "provider-ours", participants: "provider-participants", charter: "provider-charter" };

export const A = {
  programRevenue: "acct-program-revenue",
  charterRevenue: "acct-charter-revenue",
  coachWages: "acct-coach-wages",
  salaries: "acct-salaries",
  powerboats: "acct-powerboats",
  boats: "acct-boats",
  resources: "acct-resources",
  travel: "acct-travel",
  cogs: "acct-cogs",
  insurance: "acct-insurance",
  payrollTax: "acct-payroll-tax",
  bonus: "acct-bonus",
  depreciation: "acct-depreciation",
  equipment: "acct-equipment",
  scholarships: "acct-scholarships",
  rent: "acct-rent",
  cardFees: "acct-card-fees",
} as const;

/**
 * `count` boats of a class on the asset list, sailboats unless `kind` says powerboat, with the dates
 * the organization got and disposed of them, as the rows `PlanData` takes.
 */
export function assetList(
  boats: {
    count: number;
    boat_class_id: Id;
    kind?: "sailboat" | "powerboat";
    acquired_on?: DateString;
    disposed_on?: DateString;
  }[],
): Pick<PlanData, "assets" | "boats"> {
  const list: Pick<PlanData, "assets" | "boats"> = { assets: [], boats: [] };
  for (const { count, boat_class_id, kind = "sailboat", acquired_on = null, disposed_on = null } of boats) {
    for (let i = 0; i < count; i++) {
      const id = `boat-${list.assets.length + 1}`;
      list.assets.push({ id, kind, name: null, acquired_on, disposed_on });
      list.boats.push({ id, asset_id: id, boat_class_id });
    }
  }
  return list;
}

/**
 * The engine, with a catalog offering for each plan offering that names its product and name, as `offering`
 * makes them, unless the data lists the catalog's offerings itself.
 */
export function computePlan(data: PlanData): EngineOutput {
  const planned = data.plan_offerings as (PlanOffering & Partial<OfferingInPlan>)[];
  const listed = new Set(data.offerings.map((o) => o.id));
  const offerings = [
    ...data.offerings,
    ...planned
      .filter((o) => o.offering_id !== null && !listed.has(o.offering_id))
      .map((o) => ({ id: o.offering_id!, product_id: o.product_id ?? "", name: o.name ?? null })),
  ];
  const out = engine({ ...data, offerings: [...new Map(offerings.map((o) => [o.id, o])).values()] });
  // Every plan a test calculates also checks that its explanations add up exactly as written.
  const problems = explanationProblems(out);
  if (problems.length > 0) throw new Error(`Explanations don't add up:\n${problems.slice(0, 10).join("\n")}`);
  // And that the values each result stores of how it's calculated hold together (cyc-seattle/platform#554).
  const wrong = valuesProblems(out);
  if (wrong.length > 0) throw new Error(`Values don't hold together:\n${wrong.slice(0, 10).join("\n")}`);
  return out;
}

export function emptyPlan(overrides: Partial<PlanData> = {}): PlanData {
  return {
    offerings: [],
    fiscal_year: 2027,
    organization: { id: "org", name: "A club", fiscal_year_start_month: 1 },
    organization_cost_accounts: (
      [
        ["coach_wages", A.coachWages],
        ["salaries", A.salaries],
        ["payroll_tax", A.payrollTax],
        ["powerboats", A.powerboats],
        ["boat_maintenance", A.boats],
        ["resources", A.resources],
        ["cogs", A.cogs],
      ] as const
    ).map(([cost_type, account_id]) => ({ id: `cost-${cost_type}`, organization_id: "org", cost_type, account_id })),
    products: [],
    program_areas: [],
    accounts: [
      account(A.programRevenue, "4100", "revenue"),
      account(A.charterRevenue, "4200", "revenue"),
      account(A.coachWages, "5100", "expense", "program"),
      account(A.salaries, "5110", "expense"),
      account(A.payrollTax, "5120", "expense"),
      account(A.bonus, "5130", "expense", "program"),
      account(A.powerboats, "5200", "expense", "program"),
      account(A.boats, "5210", "expense", "program"),
      account(A.resources, "5220", "expense", "program"),
      account(A.travel, "5300", "expense", "program"),
      account(A.cogs, "5400", "expense", "program"),
      account(A.scholarships, "5500", "expense", "program"),
      account(A.insurance, "6100", "expense", "management"),
      account(A.rent, "6150", "expense"),
      account(A.cardFees, "6160", "expense"),
      account(A.depreciation, "6200", "expense"),
      account(A.equipment, "6300", "expense"),
    ],
    form_990_lines: [
      { id: "990-VIII-2", part: "VIII", line: "2", name: "Program service revenue", parent_id: null },
      { id: F990.programService, part: "VIII", line: "2a", name: "Program service revenue", parent_id: "990-VIII-2" },
      { id: "990-IX-24", part: "IX", line: "24", name: "Other expenses", parent_id: null },
      { id: F990.otherExpenses, part: "IX", line: "24a", name: "Other expenses", parent_id: "990-IX-24" },
      {
        id: F990.grantsToIndividuals,
        part: "IX",
        line: "2",
        name: "Grants and other assistance to domestic individuals",
        parent_id: null,
      },
    ],
    qualifications: [],
    qualification_covers: [],
    boat_classes: [],
    assets: [],
    boats: [],
    staff_roles: [],
    staff_levels: [],
    plans: [],
    plan_programs: [],
    plan_offerings: [],
    plan_activities: [],
    plan_activity_blocks: [],
    plan_activity_staff: [],
    plan_activity_boats: [],
    plan_activity_costs: [],
    plan_labor_lines: [],
    plan_budget_lines: [],
    plan_payroll_taxes: [],
    plan_revenue_charges: [],
    plan_staff_levels: [],
    plan_salaried_positions: [],
    plan_salaried_bookings: [],
    plan_boat_rates: [],
    plan_boat_providers: [
      { id: PROVIDER.ours, plan_id: "v1", name: "A club", owned_by_organization: true },
      { id: PROVIDER.participants, plan_id: "v1", name: "Participants", owned_by_organization: false },
      { id: PROVIDER.charter, plan_id: "v1", name: "Charter", owned_by_organization: false },
    ],
    plan_boat_provider_rates: [],
    plan_pools: [],
    plan_bonus_owners: [],
    plan_bonus_owner_products: [],
    ...overrides,
  };
}

export function product(overrides: Partial<Product> = {}): Product {
  return {
    id: nextId("product"),
    name: "A program",
    kind: "program",
    revenue_account_id: A.programRevenue,
    program_area_id: null,
    ...overrides,
  };
}

export function area(overrides: Partial<ProgramArea> = {}): ProgramArea {
  return { id: nextId("area"), name: "An area", revenue_account_id: A.programRevenue, ...overrides };
}

export function charge(overrides: Partial<PlanRevenueCharge> = {}): PlanRevenueCharge {
  return {
    ...versioned("charge"),
    name: "A charge",
    rate: 0,
    product_kinds: ["program"],
    account_id: A.cardFees,
    note: null,
    ...overrides,
  };
}

/** A plan offering with the dates of the planned session it's in, which the tests make its activities from. */
export type DatedOffering = OfferingInPlan & { starts_on: string; ends_on: string };

/**
 * A plan offering, with the product and name its catalog offering would give it, which `computePlan` makes the
 * catalog offering from.
 */
export function offering(productId: string, overrides: Partial<DatedOffering> = {}): DatedOffering {
  const row = versioned("offering");
  return {
    ...row,
    offering_id: `catalog-${row.id}`,
    product_id: productId,
    name: "An offering",
    term_id: null,
    starts_on: "2027-06-01",
    ends_on: "2027-06-30",
    capacity: null,
    target_enrollment: null,
    price_cents: null,
    cogs_rate: null,
    note: null,
    ...overrides,
  };
}

export function activity(offeringId: string, overrides: Partial<PlanActivity> = {}): PlanActivity {
  return {
    ...versioned("activity"),
    offering_id: offeringId,
    date: "2027-06-01",
    start_time: "16:00",
    end_time: "18:00",
    kind: "practice",
    uses_boats: true,
    block_id: null,
    ...overrides,
  };
}

/** One activity on each date from `from` to `to` that falls on one of `weekdays` (ISO, 1 = Monday). */
export function weekly(
  offeringId: string,
  weekdays: number[],
  from: string,
  to: string,
  overrides: Partial<PlanActivity> = {},
): PlanActivity[] {
  const out: PlanActivity[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    if (weekdays.includes(weekday))
      out.push(activity(offeringId, { date: d.toISOString().slice(0, 10), ...overrides }));
  }
  return out;
}

/** A staff level's rate in the Operations Plan, for a staff level of its own unless `overrides` names one. */
export function staffLevel(overrides: Partial<PlanStaffLevel> = {}): PlanStaffLevel {
  const { id, plan_id } = versioned("level");
  return {
    id,
    plan_id,
    staff_level_id: `staff-level-${id}`,
    hourly_rate_cents: 2000,
    ...overrides,
  };
}

export function program(productId: string, overrides: Partial<PlanProgram> = {}): PlanProgram {
  return {
    ...versioned("program"),
    product_id: productId,
    staff_level_id: null,
    sailors_per_coach: null,
    sailboats_per_powerboat: null,
    note: null,
    ...overrides,
  };
}

/** Excludes each account from MTDC. */
export function excludeFromMtdc(data: PlanData, ...accountIds: string[]): PlanData {
  data.accounts = data.accounts.map((a) => (accountIds.includes(a.id) ? { ...a, included_in_mtdc: false } : a));
  return data;
}

/**
 * What an activity is given: staff, and boats of each class, such as RIBs. With `on_water`, it's on the water for that
 * many minutes in the middle of its time, the time off the water split evenly between its start and its end; with
 * `null`, it isn't on the water. Otherwise an activity given boats is on the water for its whole time, unless it
 * already has on-water times.
 */
export interface Given {
  staff?: Partial<PlanActivityStaff>[];
  boats?: Partial<PlanActivityBoats>[];
  on_water?: number | null | undefined;
}

/** The middle `minutes` of an activity's time, with the rest split evenly between its start and its end. */
export function onWater(a: Pick<PlanActivity, "start_time" | "end_time">, minutes: number) {
  const start = toMinutes(a.start_time!);
  const span = toMinutes(a.end_time!) - start;
  const out = start + Math.floor((span - minutes) / 2);
  return { on_water_start_time: time(out), on_water_end_time: time(out + minutes) };
}

/** For `block`: the minutes of setup before its first start, and of clean up after its last end, which its staff work. */
export interface Around {
  setup?: number;
  clean_up?: number;
}

type BlockRows = Pick<PlanData, "plan_activity_blocks" | "plan_activity_staff" | "plan_activity_boats"> &
  Partial<Pick<PlanData, "plan_activities">>;

/** The rows `given` puts on an activity. */
export function given(
  activity: PlanActivity,
  what: Given = {},
): Pick<PlanData, "plan_activity_staff" | "plan_activity_boats"> {
  if (typeof what.on_water === "number" && activity.start_time != null)
    Object.assign(activity, onWater(activity, what.on_water));
  else if (
    what.on_water === undefined &&
    (what.boats ?? []).length > 0 &&
    activity.on_water_start_time == null &&
    activity.on_water_end_time == null
  )
    Object.assign(activity, { on_water_start_time: activity.start_time, on_water_end_time: activity.end_time });
  return {
    plan_activity_staff: (what.staff ?? []).map((s) => ({
      ...versioned("staff"),
      activity_id: activity.id,
      staff_level_id: null,
      position_id: null,
      count: 1,
      pay: null,
      ...s,
    })),
    plan_activity_boats: (what.boats ?? []).map((b) => ({
      ...versioned("boats"),
      activity_id: activity.id,
      boat_class_id: "",
      provider_id: PROVIDER.ours,
      count: 0,
      ...b,
    })),
  };
}

const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const time = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * A block on the activities' date, holding them, with what it's given, as a block given staff and boats
 * was before they went on activities: on its one activity, or else on a shared activity with no offering
 * over the block's span. `around` adds a setup and a clean up, with copies of
 * its staff. Returns the rows to add to a plan, with `plan_activities` (the activities and the ones it
 * adds) only when it adds one, and puts the activities in it.
 */
export function block(
  activities: PlanActivity[],
  what: Given = {},
  overrides: Partial<PlanActivityBlock> = {},
  around: Around = {},
): BlockRows {
  const row: PlanActivityBlock = {
    ...versioned("block"),
    date: activities[0]?.date ?? "2027-06-01",
    name: "A block",
    ...overrides,
  };
  for (const a of activities) a.block_id = row.id;
  const timed = activities.length > 0 && activities.every((a) => a.start_time != null && a.end_time != null);
  const span = (list: PlanActivity[]) => ({
    start: Math.min(...list.map((a) => toMinutes(a.start_time!))),
    end: Math.max(...list.map((a) => toMinutes(a.end_time!))),
  });
  const one = activities.length === 1 ? activities[0]! : undefined;
  const added: PlanActivity[] = [];
  const supporting = (kind: "setup" | "clean_up", from: number, to: number) =>
    activity("", {
      offering_id: one?.offering_id ?? null,
      plan_id: row.plan_id,
      date: row.date,
      start_time: time(from),
      end_time: time(to),
      kind,
      uses_boats: false,
      block_id: row.id,
    });
  if (timed && (around.setup ?? 0) > 0) {
    added.push(supporting("setup", span(activities).start - around.setup!, span(activities).start));
  }
  if (timed && (around.clean_up ?? 0) > 0) {
    added.push(supporting("clean_up", span(activities).end, span(activities).end + around.clean_up!));
  }
  const copies = added.map((a) => given(a, { staff: what.staff ?? [] })).flatMap((r) => r.plan_activity_staff);
  const empty = (what.staff ?? []).length === 0 && (what.boats ?? []).length === 0;
  let holder = one;
  if (holder === undefined && !empty) {
    const sailing = activities.filter((a) => a.uses_boats);
    holder = activity("", {
      offering_id: null,
      plan_id: row.plan_id,
      date: row.date,
      start_time: timed ? time(span(activities).start) : null,
      end_time: timed ? time(span(activities).end) : null,
      kind: activities.find((a) => a.kind !== "travel")?.kind ?? "travel",
      uses_boats: sailing.length > 0,
      block_id: row.id,
    });
    added.push(holder);
  }
  const rows = holder ? given(holder, what) : { plan_activity_staff: [], plan_activity_boats: [] };
  const result: BlockRows = {
    plan_activity_blocks: [row],
    plan_activity_staff: [...rows.plan_activity_staff, ...copies],
    plan_activity_boats: rows.plan_activity_boats,
    ...(added.length > 0 && { plan_activities: [...activities, ...added] }),
  };
  inBlock.set(result, activities);
  return result;
}

// Each block's own activities, so `blocks` can list them all once one of them adds a shared one.
const inBlock = new WeakMap<BlockRows, PlanActivity[]>();

/** Several blocks' rows, merged. */
export function blocks(...each: BlockRows[]): BlockRows {
  const added = each.some((b) => b.plan_activities !== undefined);
  return {
    plan_activity_blocks: each.flatMap((b) => b.plan_activity_blocks),
    plan_activity_staff: each.flatMap((b) => b.plan_activity_staff),
    plan_activity_boats: each.flatMap((b) => b.plan_activity_boats),
    ...(added && { plan_activities: each.flatMap((b) => b.plan_activities ?? inBlock.get(b) ?? []) }),
  };
}

export function budgetLine(overrides: Partial<PlanBudgetLine> = {}): PlanBudgetLine {
  return {
    ...versioned("budget"),
    name: "A line",
    account_id: A.insurance,
    function: null,
    cost_center_type: "org",
    cost_center_id: null,
    amount_cents: 0,
    fiscal_year: 2027,
    note: null,
    ...overrides,
  };
}

export function laborLine(levelId: string, overrides: Partial<PlanLaborLine> = {}): PlanLaborLine {
  return {
    ...versioned("labor"),
    name: "Labor",
    cost_center_type: "org",
    cost_center_id: null,
    staff_level_id: levelId,
    hours: 0,
    account_id: A.coachWages,
    function: null,
    note: null,
    ...overrides,
  };
}

export function position(overrides: Partial<PlanSalariedPosition> = {}): PlanSalariedPosition {
  return {
    ...versioned("position"),
    name: "Director",
    annual_salary_cents: 1_200_000,
    ...overrides,
  };
}

export function pool(overrides: Partial<PlanPool> = {}): PlanPool {
  return { ...versioned("pool"), name: "Management and general", function: "management", ...overrides };
}

/** One of the year's rates, in the Operations Plan, on the travel account. */
export function rate(overrides: Partial<PlanRate> = {}): PlanRate {
  return {
    ...versioned("rate"),
    name: "Lodging, a night",
    amount_cents: 15_000,
    account_id: A.travel,
    unit: "nights",
    ...overrides,
  };
}

/** A cost of an activity, on the travel account. */
export function cost(activityId: string, overrides: Partial<PlanActivityCost> = {}): PlanActivityCost {
  return {
    ...versioned("cost"),
    activity_id: activityId,
    name: "Airfare",
    account_id: A.travel,
    amount_cents: 0,
    ...overrides,
  };
}

/** A payroll tax, a share of wages unless it sets `hourly_cents`. */
export function payrollTax(overrides: Partial<PlanPayrollTax> = {}): PlanPayrollTax {
  const hourly = overrides.hourly_cents != null;
  return {
    ...versioned("tax"),
    name: "Payroll tax",
    wage_share: hourly ? null : 0.1,
    hourly_cents: null,
    sort: null,
    ...overrides,
  };
}

/** Sums lines matching every given field, and whose line key starts with `line`. */
export function total(out: EngineOutput, match: Partial<CostLine> & { line?: string } = {}): number {
  const { line, ...fields } = match;
  return out.lines
    .filter((l) => Object.entries(fields).every(([k, v]) => l[k as keyof CostLine] === v))
    .filter((l) => line === undefined || l.line_key.startsWith(line))
    .reduce((t, l) => t + l.amount_cents, 0);
}

/** An offering's P&L, or a product's or program area's. */
export function pnlOf(out: EngineOutput, key: string, level: Pnl["level"] = "offering"): Pnl {
  const found = out.pnl.find((p) => p.level === level && p.subject_id === key);
  if (found === undefined) throw new Error(`No P&L for ${level} ${key}`);
  return found;
}
