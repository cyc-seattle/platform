// Row types named as docs/planning-schema.md names its collections and fields, so a caller maps
// Directus rows onto them as they are. Optional fields are `null` when empty, as Directus returns them.

/** A `uuid`. */
export type Id = string;
/** A `date`, as `YYYY-MM-DD`. */
export type DateString = string;
/** A `time`, as `HH:MM` or `HH:MM:SS`. */
export type TimeString = string;

/** The columns every row of a plan carries. */
export interface PlanRow {
  id: Id;
  plan_id: Id;
}

export type CostCenterType = "offering" | "product" | "program_area" | "pool" | "fundraising" | "org";
export type AccountFunction = "program" | "management" | "fundraising";

// `core` catalog

export type ProductKind = "program" | "charter" | "storage_lease" | "merchandise" | "event_hosting" | "other";

export interface Product {
  id: Id;
  name: string;
  kind: ProductKind;
  /** For a product in no program area. A product in one uses the area's. */
  revenue_account_id: Id | null;
  /** Every program has one; merchandise, storage and charters have none. */
  program_area_id: Id | null;
}

/** What the organization sells: one product in one session, such as Guppies week 3 of summer 2027. */
export interface Offering {
  id: Id;
  product_id: Id;
  /** Its session's name, such as "Week 3", shown after the product's name. */
  name: string | null;
}

/** A part of the organization's programs, such as Summer, with its revenue account. */
export interface ProgramArea {
  id: Id;
  name: string;
  revenue_account_id: Id;
}

export interface Account {
  id: Id;
  number: string;
  name: string;
  type: "revenue" | "expense" | "asset" | "liability" | "net_assets";
  /** The `form_990_lines` row it's reported on. */
  form_990_line_id: Id | null;
  default_function: AccountFunction | null;
  parent_id: Id | null;
  contra_account_id: Id | null;
  retired: boolean;
  /** Whether its costs count in MTDC. Cleared for a cost 2 CFR 200.1 leaves out, such as rent or scholarships. */
  included_in_mtdc: boolean;
}

/** A line of IRS Form 990, such as Part IX line 2, grants and other assistance to domestic individuals. */
export interface Form990Line {
  id: Id;
  part: "VIII" | "IX" | "X";
  /** Such as 2 or 11g. */
  line: string;
  name: string;
  /** The line it's part of, such as 11 for 11g; null for a line of its own. */
  parent_id: Id | null;
}

export interface Qualification {
  id: Id;
  name: string;
}

export interface QualificationCover {
  qualification_id: Id;
  covers_id: Id;
}

/** A lasting program in the catalog, such as K Pod, for a program product. */
export interface Program {
  id: Id;
  product_id: Id | null;
}

/** A boat class a program's sailors can sail. */
export interface ProgramBoatClass {
  program_id: Id;
  boat_class_id: Id;
}

// HR

/** A staff level's grade, in the order planning lists a role's levels. */
export type StaffGrade = "volunteer" | "junior" | "standard" | "senior" | "head";

/** A job staff are paid by the hour for, such as Instructor. */
export interface StaffRole {
  id: Id;
  name: string;
  /** Where planning lists its levels among the roles'. */
  sort: number | null;
}

/** A role at a grade, such as Senior Instructor. Each Operations Plan sets its rate. */
export interface StaffLevel {
  id: Id;
  name: string;
  role_id: Id;
  grade: StaffGrade;
}

export interface BoatClass {
  id: Id;
  name: string;
  /** The most sailors one boat can safely take. */
  max_capacity: number | null;
  footprint_sq_ft: number | null;
  /** Where its own boats' fuel and upkeep are booked; empty for the boat maintenance cost type's. */
  account_id?: Id | null;
}

/** Something the organization owns: a sailboat, a powerboat, a motor, or other equipment. */
export interface Asset {
  id: Id;
  kind: "sailboat" | "powerboat" | "motor" | "other";
  name: string | null;
  /** The day the organization got it, or expects to; empty counts it from the start. */
  acquired_on: DateString | null;
  /** The day it stopped being the organization's; empty while it still is. */
  disposed_on: DateString | null;
}

/** A sailboat or powerboat asset's class. */
export interface Boat {
  id: Id;
  asset_id: Id;
  boat_class_id: Id;
}

export interface Organization {
  id: Id;
  name: string;
  /** The fiscal year's first month, 1–12. */
  fiscal_year_start_month: number;
}

/** A cost the engine calculates. The organization sets which account each is recorded in. */
export type CostType =
  "coach_wages" | "salaries" | "payroll_tax" | "powerboats" | "boat_maintenance" | "resources" | "cogs";

export interface OrganizationCostAccount {
  id: Id;
  organization_id: Id;
  cost_type: CostType;
  account_id: Id;
}

// Plans

/** A plan: a program area's for one year, or the organization's Operations Plan. */
export interface Plan {
  id: Id;
  kind: "program_area" | "operations";
  program_area_id: Id | null;
}

// Program area plan

/** What an activity is. Travel, setup and clean up are the time around the others (`AROUND`). */
export type ActivityKind = "practice" | "regatta" | "clinic" | "travel" | "setup" | "clean_up";

export interface PlanOffering extends PlanRow {
  /** The catalog offering it became, an actual, or none yet (cyc-seattle/platform#430). */
  offering_id: Id | null;
  /** The program it runs, or the product it sells. Its catalog offering's when it has none of its own. */
  product_id?: Id | null;
  /** The planned session it runs in, which names it. */
  plan_session_id?: Id | null;
  /** A `plan_terms` id in the Operations Plan (cyc-seattle/platform#457). The engine counts one it can't find as none. */
  term_id: Id | null;
  capacity: number | null;
  target_enrollment: number | null;
  /** Per kid. */
  price_cents: number | null;
  cogs_rate: number | null;
  note: string | null;
}

/** A plan offering with its product and name, as the engine reads it. */
export interface OfferingInPlan extends PlanOffering {
  product_id: Id;
  name: string;
}

/** A program's settings in a Program Plan: who coaches it, and how many sailors each coach takes. */
export interface PlanProgram extends PlanRow {
  /** The program's product. */
  product_id: Id;
  /** The staff level that coaches it. */
  staff_level_id: Id | null;
  sailors_per_coach: number | null;
  /** How many of its sailboats on the water one powerboat can safely watch; none when it's empty. */
  sailboats_per_powerboat?: number | null;
  /** The program's rules and intent, in the planner's words. The engine never reads it. */
  note: string | null;
}

/** One dated activity, or a travel day, as the planner or a scheduling tool entered it. */
export interface PlanActivity extends PlanRow {
  /** Null for an activity its block's offerings share, such as their setup. */
  offering_id: Id | null;
  date: DateString;
  start_time: TimeString | null;
  end_time: TimeString | null;
  /** When its boats go on and come off the water, within its times; empty means its start or end. */
  on_water_start_time?: TimeString | null;
  on_water_end_time?: TimeString | null;
  kind: ActivityKind;
  uses_boats: boolean;
  /** The block whose offerings share its costs, if any. */
  block_id: Id | null;
}

/** Activities on one date whose offerings share the costs of the ones with no offering, or, with none, its program area. */
export interface PlanActivityBlock extends PlanRow {
  date: DateString;
  name: string;
  /** The most of its sailors on the water at once; none when it's empty. */
  on_water_cap?: number | null;
  /** The share of its sailors on the water at once, 0.6 for 60%; all of them when it's empty. */
  on_water_share?: number | null;
  /** The program area that pays for its activities when it has no offerings, such as Summer for camp setup. */
  program_area_id?: Id | null;
}

/** Staff on an activity: a number at one staff level, or a salaried position. */
export interface PlanActivityStaff extends PlanRow {
  activity_id: Id;
  /** The staff level of hourly or volunteer staff. */
  staff_level_id: Id | null;
  /** A `plan_salaried_positions` id. */
  position_id: Id | null;
  count: number;
  /** How a salaried position is paid for the activity: out of its salary (the default), or by the hour at its own rate. */
  pay: "salary" | "hourly" | null;
}

/** Boats of one class on an activity, and who supplies them. */
export interface PlanActivityBoats extends PlanRow {
  activity_id: Id;
  boat_class_id: Id;
  /** In the Operations Plan's `plan_boat_providers`. */
  provider_id: Id;
  count: number;
}

/**
 * A cost of an activity, such as airfare or food: its quantity at one of the year's rates, or else the whole amount
 * the planner works out.
 */
export interface PlanActivityCost extends PlanRow {
  activity_id: Id;
  name: string;
  /** A `plan_rates` id, in the Operations Plan. */
  rate_id?: Id | null;
  /** How many at the rate. Only a cost at a rate uses it. */
  quantity?: number | null;
  /** Where it's booked, for a cost with no rate. */
  account_id: Id | null;
  /** The whole cost, for a cost with no rate. */
  amount_cents: number | null;
}

/** A standard price for the year, such as lodging a night, in the Operations Plan. */
export interface PlanRate extends PlanRow {
  name: string;
  /** For one. */
  amount_cents: number;
  account_id: Id;
  /** What it's for, as it reads after a number, such as "nights". */
  unit: string;
}

export interface PlanLaborLine extends PlanRow {
  name: string;
  cost_center_type: CostCenterType;
  cost_center_id: Id | null;
  /** Who does the work. */
  staff_level_id: Id | null;
  hours: number;
  account_id: Id;
  function: AccountFunction | null;
  note: string | null;
}

export interface PlanBudgetLine extends PlanRow {
  name: string;
  account_id: Id;
  function: AccountFunction | null;
  cost_center_type: CostCenterType;
  cost_center_id: Id | null;
  amount_cents: number;
  fiscal_year: number;
  note: string | null;
}

/**
 * Something lasting the Operations Plan means to buy, ranked by `sort` with the most needed first.
 * Its account is an asset account.
 */
export interface PlanCapitalItem extends PlanRow {
  name: string;
  amount_cents: number;
  account_id: Id;
  sort: number;
  note?: string | null;
  link?: string | null;
}

// Operations plan

/**
 * One tax the employer pays on its staff, charged the way it's collected: a share of wages, or an
 * amount for each paid hour, such as Washington's L&I. A row sets one of the two.
 */
export interface PlanPayrollTax extends PlanRow {
  name: string;
  /** A share of every wage, such as 0.062 for Social Security. */
  wage_share: number | null;
  /** The employer's cost for each paid hour, in cents, which can be fractional. */
  hourly_cents: number | null;
  sort: number | null;
}

/** A staff level's rate for the year. A volunteer's is 0. Found by its level. */
export interface PlanStaffLevel extends PlanRow {
  staff_level_id: Id;
  hourly_rate_cents: number;
}

export interface PlanSalariedPosition extends PlanRow {
  name: string;
  annual_salary_cents: number;
  /** What it's paid an hour to coach an offering that pays it by the hour, instead of the offering's level. */
  hourly_coaching_rate_cents?: number | null;
}

/** Hours charged to a product, to a program area and shared among its offerings, or to a pool: one of the three. */
export interface PlanSalariedBooking extends PlanRow {
  position_id: Id;
  product_id: Id | null;
  program_area_id: Id | null;
  pool_id?: Id | null;
  hours: number;
}

/** A boat class's rates for the year. */
export interface PlanBoatRate extends PlanRow {
  boat_class_id: Id;
  /** Upkeep for each hour one of the organization's boats of the class is on the water. */
  maintenance_per_boat_hour_cents: number;
  /** Fuel for each hour one is on the water. */
  fuel_per_hour_cents?: number | null;
}

/** Who supplies boats, such as the organization, a charter company, participants or a regatta host. */
export interface PlanBoatProvider extends PlanRow {
  name: string;
  /** Its boats are the organization's: they count against the asset list, and cost upkeep and fuel. */
  owned_by_organization: boolean;
}

/** What one of a provider's boats of a class costs a day. A class with no rate is free. */
export interface PlanBoatProviderRate extends PlanRow {
  provider_id: Id;
  boat_class_id: Id;
  per_day_cents: number;
}

/** An indirect cost pool, such as Management and general, which is allocated to the programs by MTDC share. */
export interface PlanPool extends PlanRow {
  name: string;
  /** The function of every line in it, such as `program` for program admin. */
  function: AccountFunction;
}

export interface PlanBonusOwner extends PlanRow {
  role_name: string;
  account_id: Id;
  /** A `plan_salaried_positions` id: the position the bonus pays. */
  position_id?: Id | null;
  /** A `plan_terms` id: the one term it's paid in. Empty pays in every term, and on the year. */
  term_id?: Id | null;
}

/** A program a bonus owner earns a bonus on, and its rates. */
export interface PlanBonusOwnerProduct extends PlanRow {
  bonus_owner_id: Id;
  product_id: Id;
  /** The share of the program's bonus base the owner earns, such as 0.05. */
  bonus_rate: number;
  /** The set charge on the program's MTDC that its bonus base takes for shared costs, such as 0.35. It may be 0. */
  shared_cost_rate: number;
}

/** A charge set as a share of each offering's revenue, such as scholarships or card fees. */
export interface PlanRevenueCharge extends PlanRow {
  name: string;
  /** A share, such as 0.02 for 2%. */
  rate: number;
  /** The kinds of product it applies to. */
  product_kinds: ProductKind[] | null;
  /** A revenue account adds revenue; an expense account adds a cost. */
  account_id: Id;
  note: string | null;
}

/** A day the organization is closed, such as Labor Day. */
export interface PlanClosedDate extends PlanRow {
  date: DateString;
  name: string;
}

/** A planned session, such as Week 8 or Tuesdays & Thursdays, which names its plan's offerings in it. */
export interface PlanSession extends PlanRow {
  name: string;
  starts_on: DateString;
  ends_on: DateString;
}

/**
 * A part of the plan's year in the Operations Plan, such as Spring, or the whole year, which an offering is in
 * (cyc-seattle/platform#457). Its year is its Financial Plan's.
 */
export interface PlanTerm extends PlanRow {
  /** Such as "Spring", without the year; none for the year term, which covers the whole year. */
  name: string | null;
  starts_on: DateString;
  ends_on: DateString;
  /** The catalog term it became, which Sync from plan writes back. */
  term_id?: Id | null;
}

/** The catalog plus every row of the plans being calculated. */
export interface PlanData {
  /** The plan year. Fiscal year N ends in calendar year N. */
  fiscal_year: number;
  organization: Organization;
  organization_cost_accounts: OrganizationCostAccount[];

  products: Product[];
  program_areas: ProgramArea[];
  accounts: Account[];
  form_990_lines: Form990Line[];
  qualifications: Qualification[];
  qualification_covers: QualificationCover[];
  /** The catalog's programs, and the boat classes each can sail, which can stand in for each other. */
  programs?: Program[];
  program_boat_classes?: ProgramBoatClass[];
  boat_classes: BoatClass[];
  /** The asset list, with its boats, which the engine counts by class on each day. */
  assets: Asset[];
  boats: Boat[];
  staff_roles: StaffRole[];
  staff_levels: StaffLevel[];
  /** The catalog offerings the plans' offerings became, which name one with no product or session of its own. */
  offerings: Offering[];

  /** The plans being calculated, so the engine can tell which plan each row is in. */
  plans: Plan[];

  plan_programs: PlanProgram[];
  plan_offerings: PlanOffering[];
  plan_sessions?: PlanSession[];
  plan_activities: PlanActivity[];
  plan_activity_blocks: PlanActivityBlock[];
  plan_activity_staff: PlanActivityStaff[];
  plan_activity_boats: PlanActivityBoats[];
  plan_activity_costs?: PlanActivityCost[];
  plan_rates?: PlanRate[];
  plan_labor_lines: PlanLaborLine[];
  plan_budget_lines: PlanBudgetLine[];

  plan_payroll_taxes: PlanPayrollTax[];
  plan_revenue_charges: PlanRevenueCharge[];
  plan_staff_levels: PlanStaffLevel[];
  plan_salaried_positions: PlanSalariedPosition[];
  plan_salaried_bookings: PlanSalariedBooking[];
  plan_boat_rates: PlanBoatRate[];
  plan_boat_providers: PlanBoatProvider[];
  plan_boat_provider_rates: PlanBoatProviderRate[];
  plan_pools: PlanPool[];
  plan_bonus_owners: PlanBonusOwner[];
  plan_bonus_owner_products: PlanBonusOwnerProduct[];
  plan_closed_dates?: PlanClosedDate[];
  plan_capital_items?: PlanCapitalItem[];
  plan_terms?: PlanTerm[];
}

/** `PlanData` with each plan offering's product and name, as the engine works on it. */
export type CalcData = Omit<PlanData, "plan_offerings"> & { plan_offerings: OfferingInPlan[] };

// Output

/** How an amount is calculated (cyc-seattle/platform#554). */
export type CalculatedAs = "entered" | "quantity_at_rate" | "percent_of_amount" | "share";

/** What a shared cost's shares are by. */
export type SplitBy =
  | "target_enrollment"
  | "own_mtdc"
  | "mtdc"
  | "hours"
  | "revenue"
  | "boats"
  | "bonus_mtdc"
  | "indirect_costs"
  | "bonus_base"
  | "evenly";

/**
 * The whole a share is of: a shared cost, a position's salary, or a bonus program's part of its bonus (or, for a
 * bonus base's shares, its shared costs). Shared costs and bonus programs are named by their index in the output.
 */
export type Whole = { shared_cost_index: number } | { position_id: Id } | { bonus_program_index: number };

/**
 * The values an amount is calculated from, which results store in place of text (cyc-seattle/platform#554). An amount
 * that blends rates or parts holds their quantities added up, with no `unit_rate_cents`, so it reads as an average.
 */
export interface How {
  calculated_as: CalculatedAs;
  quantity: number | null;
  /** What `quantity` counts, such as "hours", "boat hours" or a rate's own unit. */
  quantity_unit: string | null;
  /** The rate for one unit, when every part has the same one. */
  unit_rate_cents: number | null;
  /** A percent, as a fraction: 0.062 is 6.2%. */
  percent_rate: number | null;
  percent_of_cents: number | null;
  /** What `percent_of_cents` is, such as "wages" or "revenue". */
  percent_of: string | null;
  whole: Whole | null;
  /** Its share, as a fraction: `share_basis` / the whole's total. */
  share_percent: number | null;
  /** What its share is by, such as 20 target enrollment, or an MTDC in cents. */
  share_basis: number | null;
  /** How far the amount is from its values' product, from rounding. */
  rounding_cents: number;
  /** For a share, the whole's amount and what all its shares are by, which the rounding is found from. Not stored. */
  whole_cents: number | null;
  split_total: number | null;
}

/** A cost split among shares, which each share's `how.whole` names (cyc-seattle/platform#554). */
export interface SharedCost {
  name: string;
  amount_cents: number;
  how: How;
  split_by: SplitBy;
  /** What all its shares are by: target enrollment, hours, or money in cents. */
  split_total: number;
  /** Where it's charged, which says which plan holds it. */
  cost_center_type: CostCenterType;
  cost_center_id: Id | null;
}

/** Why a bonus base leaves out some of a line. */
export type LeftOutReason = "scholarship" | "owner_pay" | "owner_pay_taxes" | "indirect_costs" | "bonus";

/** One line of cost or revenue for the plan year, on one offering, product, pool or the organization. */
export interface CostLine {
  cost_center_type: CostCenterType;
  cost_center_id: Id | null;
  account_id: Id;
  function: AccountFunction | null;
  /** Always positive: the account's type says whether it's revenue or expense. */
  amount_cents: number;
  line_key: string;
  /** What the line is, in plain words, such as "Payroll tax". */
  line_name: string;
  /** How the amount is calculated, the result first, one step a line. */
  explanation: string;
  /** For indirect costs, the pool whose line it is. */
  pool_id: Id | null;
  /** The kind of line, the same on every offering, which lines summed across offerings are grouped by. */
  line_kind: string;
  how: How;
}

/** Revenue, expenses and net, in cents. */
export interface Totals {
  revenue_cents: number;
  expense_cents: number;
  net_cents: number;
}

/** One offering's P&L for the plan year, or a product's or program area's, which adds up its offerings. */
export interface Pnl extends Totals {
  /** `program_area_term` is a program area's offerings in one term, or in none. */
  level: "offering" | "product" | "program_area" | "program_area_term";
  /** An offering's, a product's, or a program area's id. */
  subject_id: Id;
  /** A `program_area_term`'s `plan_terms` id, null for its offerings in no term. Only that level has one. */
  term_id?: Id | null;
  /** Each account's total, revenue and expense alike. */
  by_account: { account_id: Id; amount_cents: number }[];
  mtdc_cents: number;
  enrollment: number;
  /** The dates it has an activity other than travel. */
  days: number;
  /** Enrollment × days. */
  sailor_days: number;
  /**
   * The time of its activities other than travel, setup and clean up, start to end, and of those its blocks'
   * offerings share, in hours to the hundredth. Time ashore is still programming, so it's more than time on the water.
   */
  activity_hours: number;
  /** The most enrollments an offering takes: its `capacity`, or else its target enrollment. Null for a product or area. */
  capacity: number | null;
  /**
   * The most participants an offering's allocated boats can seat, with every other offering in its activity blocks
   * full. Staff don't limit it, since more can be hired. Null when none of its activities use boats, and for a
   * product or area.
   */
  allocated_capacity: number | null;
  /**
   * The fewest enrollments, from 1 up to its capacity, at which an offering's net is zero or more, with its
   * indirect costs at the year's indirect cost rate. Null when it isn't, even when full, when it has no capacity, and for a product or
   * area.
   */
  breakeven_enrollment: number | null;
  /** How its revenue, expenses and break even are calculated, the result first, one step a line. */
  revenue_explanation: string;
  expense_explanation: string;
  /** Null without a break even to explain: for a product or area, or an offering with no capacity. */
  breakeven_explanation: string | null;
  /** Its programs' MTDC ÷ every program's MTDC, which its indirect costs are a share of. Null with none. */
  indirect_share_percent: number | null;
  /** Revenue and costs at break even, or at capacity when it never breaks even. Null without a break even to explain. */
  breakeven_revenue_cents: number | null;
  breakeven_costs_cents: number | null;
  /** Revenue and costs at one enrollment fewer than break even. Null when break even is 1, or there's none. */
  short_revenue_cents: number | null;
  short_costs_cents: number | null;
}

/** An activity with the staffing the engine gave it. */
export interface ComputedActivity {
  /** Null for an activity its block's offerings share. */
  offering_id: Id | null;
  activity_id: Id;
  date: DateString;
  kind: ActivityKind;
  /** Its minutes, start to end. */
  paid_minutes: number;
  uses_boats: boolean;
  /** Its staff and boats, every provider's, with its share of those its block's offerings share. */
  coaches: number;
  boats: number;
  block_id: Id | null;
}

/** `allocation` when the blocks break a limit or a closed day; `data` when a row is missing or wrong. */
export type WarningCategory = "allocation" | "data";

/** `error` when the plan can't run as allocated for the sailors expected; otherwise `warning`. */
export type WarningSeverity = "warning" | "error";

export interface EngineWarning {
  code: string;
  message: string;
  category: WarningCategory;
  severity: WarningSeverity;
  /** The id of the row it's about, when there is one. */
  subject_id?: string;
  /** The plan it's about, when there is one. */
  plan_id?: Id;
  /** The date it's about, when there is one. */
  date?: DateString;
}

/**
 * The organization's year (docs/glossary.md). Revenue is net of cost of goods sold. A capital purchase is on an asset
 * account, and never reaches a program area. Breakdowns, such as revenue by source or expenses by function, come from
 * the lines.
 */
export interface OrganizationTotals {
  revenue_cents: number;
  expenses_cents: number;
  /** Revenue less expenses. */
  change_in_net_assets_cents: number;
  /** Positive. */
  capital_purchases_cents: number;
  /** Change in net assets less capital purchases, with cash moving in the year it's earned or spent. */
  net_change_in_cash_cents: number;
  indirect: IndirectTotals;
}

/** The year's indirect costs, and how they're allocated to the programs by MTDC share (2 CFR 200 Appendix IV). */
export interface IndirectTotals {
  /** Everything in every indirect cost pool. */
  indirect_cents: number;
  /** What the program offerings take: all of it, unless no program has any MTDC. */
  allocated_cents: number;
  /** What stays on the organization: indirect costs less allocated. */
  unallocated_cents: number;
  /** Every program offering's MTDC, which the indirect costs are allocated by. */
  program_mtdc_cents: number;
  /** The year's indirect cost rate: indirect costs ÷ every program offering's MTDC. Null with no MTDC. */
  indirect_cost_rate: number | null;
}

/**
 * One planned purchase in the ranked capital list: the year's change in net assets pays for each in rank order, as
 * far as it goes.
 */
export interface CapitalRank {
  rank: number;
  /** The `plan_capital_items` id. */
  item_id: Id;
  name: string;
  account_id: Id;
  amount_cents: number;
  /** This item's amount plus every item ranked above it. */
  running_cents: number;
  /** Whether the change in net assets covers `running_cents`. */
  funded: boolean;
}

/** One salaried position's year: what it's paid, and where its hours went. */
export interface PositionSummary {
  position_id: Id;
  name: string;
  salary_cents: number;
  /** Hours it coached out of its salary, and what they charged to the offerings. */
  salaried_coaching_hours: number;
  salaried_coaching_cents: number;
  /** Hours it coached for an hourly wage, on top of its salary, and the wages. */
  hourly_coaching_hours: number;
  hourly_coaching_cents: number;
  /** Its `plan_salaried_bookings` hours, and what they charged. */
  booking_hours: number;
  booking_cents: number;
  /** Every bonus that names it. */
  bonus_cents: number;
  /** Salary, hourly wages and bonus. */
  total_pay_cents: number;
  /** How its total pay is calculated, and where its salary goes, one step a line. */
  total_pay_explanation: string;
  /** The year's payroll taxes on its total pay and paid hours. */
  payroll_tax_cents: number;
  /** Hours another coach would need while it's on two or more groups at once: n − 1 for n groups. */
  double_booked_hours: number;
  /** Dates it's on two or more groups at once. */
  double_booked_dates: number;
}

/** A bonus owner's bonus for one term, or on its offerings in no term for the year. */
export interface BonusSummary {
  bonus_owner_id: Id;
  role_name: string;
  position_id: Id | null;
  /** The program area of all the owner's products, or null when they're in more than one. */
  program_area_id: Id | null;
  /** A `plan_terms` id, or null for its offerings in no term. */
  term_id: Id | null;
  /** The bonus rate of every program in it, or null when they differ. */
  bonus_rate: number | null;
  /** Its programs' bonus bases added up, which can be below zero. */
  net_cents: number;
  bonus_cents: number;
  /** How the bonus is calculated, the result first, one step a line. */
  bonus_explanation: string;
}

/** One program's part of a bonus: its bonus base, its shared costs, and its part of the bonus. */
export interface BonusProgram {
  /** The index of its bonus in `bonuses`. */
  bonus_index: number;
  product_id: Id;
  revenue_cents: number;
  /** As its base counts them: no scholarships, none of the owner's own salary or its taxes, and no bonus. */
  direct_cents: number;
  /** Its offerings' MTDC less the owner's own salary and its taxes, which its shared costs are a rate of. */
  bonus_mtdc_cents: number;
  shared_cost_rate: number;
  shared_cents: number;
  base_cents: number;
  /** Its part of the bonus: nothing when its base is at or below zero. */
  bonus_cents: number;
  /** How its shared costs are calculated, the result first, one step a line. */
  shared_explanation: string;
  /** How its part of the bonus is calculated. */
  bonus_explanation: string;
  /** The owner's own salary and its taxes, which its bonus MTDC leaves out. */
  owner_pay_cents: number;
  /** Its base ÷ every base above zero in its bonus. Null when its base carries none of the bonus. */
  share_percent: number | null;
}

/** What a bonus base counts of one line on its offerings (cyc-seattle/platform#552). */
export interface BonusLine {
  /** The index of its bonus in `bonuses`. */
  bonus_index: number;
  /** The index of the line in `lines`, or null for an offering's shared costs with no indirect cost lines to split
   * them over. */
  line_index: number | null;
  /** For a row with no line, the offering whose shared costs it is. */
  offering_id: Id | null;
  /** What the base counts of it: for an indirect cost, its part of the shared costs in its place. */
  counted_cents: number;
  /** How the counted part is calculated, when it's neither all of the line nor none. */
  counted_explanation: string | null;
  /** Why the rest is left out, when any is, the amount first. */
  left_out_explanation: string | null;
  /** Why the rest is left out, when any is. */
  left_out_reason: LeftOutReason | null;
  /** For a part of the shared costs, how it's calculated as a share. */
  how: How | null;
}

export interface EngineOutput {
  lines: CostLine[];
  /** Each offering's P&L, then each product's, then each program area's, then each area's terms. */
  pnl: Pnl[];
  /** Each bonus owner's bonus in each term it has offerings in, then in no term. */
  bonuses: BonusSummary[];
  /** Each bonus's programs. */
  bonus_programs: BonusProgram[];
  /** What each bonus's base counts of each line on its offerings. */
  bonus_lines: BonusLine[];
  /** Each cost split among shares, which the shares name by index. */
  shared_costs: SharedCost[];
  organization: OrganizationTotals;
  activities: ComputedActivity[];
  /** Each salaried position's pay for the year. */
  positions: PositionSummary[];
  /** The planned capital purchases, most needed first. */
  capital: CapitalRank[];
  warnings: EngineWarning[];
}
