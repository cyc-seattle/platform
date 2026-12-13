import { scheduleActivities } from "./activities.ts";
import { bonusRows, bookBonuses } from "./bonus.ts";
import { bookCapitalItems, rankCapital } from "./capital.ts";
import { Context, entryHow, entrySteps, type Entry } from "./context.ts";
import {
  count,
  differenceStep,
  formatMoney,
  money,
  percent,
  sumStep,
  termCents,
  termSteps,
  type Term,
} from "./explain.ts";
import { bookBudgetLines, bookLaborLines, CostCenterBooker } from "./lines.ts";
import { mtdc } from "./measures.ts";
import { bookPayrollTax, payrollTax } from "./payroll.ts";
import { allocateIndirectCosts, type IndirectCosts } from "./pools.ts";
import { bookRevenue, countDays } from "./revenue.ts";
import { mergeHows, settledAt } from "./values.ts";
import { bookSalaries, type PositionCharges } from "./salaried.ts";
import { compareTerms, offeringTerms, type OfferingTerms } from "./terms.ts";
import { enrollmentOf, capacityOf, round2, Staffing, type DoubleBooked, type SalariedCoaching } from "./staffing.ts";
import type {
  CostLine,
  EngineOutput,
  EngineWarning,
  Id,
  OrganizationTotals,
  Pnl,
  CalcData,
  PlanData,
  OfferingInPlan,
  PositionSummary,
  Totals,
} from "./types.ts";

/**
 * Calculates the plan year's P&L from a plan's rows. The steps run in the order
 * docs/planning-engine.md gives, each reading only what earlier steps recorded.
 */
export function computePlan(input: PlanData): EngineOutput {
  const data = withOfferings(input);
  const output = calculate(data, new Map());
  // Only for offerings' names: its own warnings are already in the output.
  const names = new Context(data);
  const yearRate =
    output.organization.indirect.allocated_cents === 0 ? 0 : (output.organization.indirect.indirect_cost_rate ?? 0);
  for (const row of output.pnl) {
    if (row.level !== "offering") continue;
    const offering = data.plan_offerings.find((o) => o.id === row.subject_id);
    if (offering === undefined) continue;
    const program = names.products.get(offering.product_id)?.kind === "program";
    const rate = program ? yearRate : 0;
    const fees = program ? "fees" : "revenue";
    const found = breakeven(data, offering, row.net_cents, rate, fees);
    row.breakeven_enrollment = found.enrollment;
    row.breakeven_explanation = found.steps === null ? null : found.steps.join("\n");
    row.breakeven_revenue_cents = found.at?.revenue ?? null;
    row.breakeven_costs_cents = found.at?.costs ?? null;
    row.short_revenue_cents = found.short?.revenue ?? null;
    row.short_costs_cents = found.short?.costs ?? null;
    output.warnings.push(...offeringWarnings(offering, names.offeringName(offering), row));
  }
  return output;
}

/**
 * `input` with each plan offering's product, its own else its catalog offering's, and its name, its planned
 * session's else its catalog offering's (cyc-seattle/platform#430). One with neither keeps its id for a name, and
 * one with no product has none, which the revenue warns about.
 */
function withOfferings(input: PlanData): CalcData {
  const catalog = new Map(input.offerings.map((o) => [o.id, o]));
  const sessions = new Map((input.plan_sessions ?? []).map((s) => [s.id, s]));
  return {
    ...input,
    plan_offerings: input.plan_offerings.map((o) => {
      const offering = o.offering_id == null ? undefined : catalog.get(o.offering_id);
      const session = o.plan_session_id == null ? undefined : sessions.get(o.plan_session_id);
      return {
        ...o,
        product_id: o.product_id ?? offering?.product_id ?? "",
        name: session?.name ?? offering?.name ?? o.offering_id ?? o.id,
      };
    }),
  };
}

/**
 * An error when an offering's target enrollment is more than its capacity, and a warning when it needs more than its
 * target to pay for itself, or never does.
 */
function offeringWarnings(offering: OfferingInPlan, name: string, row: Pnl): EngineWarning[] {
  const about = { subject_id: offering.id, plan_id: offering.plan_id };
  const warnings: EngineWarning[] = [];
  if (offering.capacity == null) return warnings;
  const target = offering.target_enrollment;
  if (target != null && target > offering.capacity) {
    warnings.push({
      code: "target_above_capacity",
      message: `${name}'s target is ${target}, more than its capacity of ${offering.capacity}.`,
      category: "data",
      severity: "error",
      ...about,
    });
  }
  const breakeven = row.breakeven_enrollment;
  if (breakeven === null) {
    warnings.push({
      code: "never_breaks_even",
      message: `${name} loses money even when full.`,
      category: "data",
      severity: "warning",
      ...about,
    });
  } else if (breakeven > row.enrollment) {
    warnings.push({
      code: "breakeven_above_target",
      message: `${name} breaks even at ${breakeven}. Target is ${row.enrollment}.`,
      category: "data",
      severity: "warning",
      ...about,
    });
  }
  return warnings;
}

/**
 * The fewest enrollments, from 1 up to the offering's capacity, at which its net is zero or more. Recalculating the
 * whole plan for each number would take seconds, so only the offering's own slice is, with the year's indirect cost
 * rate on the slice's MTDC at that number, and whatever lies outside it, such as its bonus, stays as planned. Its revenue
 * grows by the same amount with each enrollment, and its share of each activity block's costs by less and less, so
 * once it pays for itself, more enrollments still do.
 * That lets a bisection find the number in a few calculations, not one for each (cyc-seattle/platform#426).
 */
function breakeven(data: CalcData, offering: OfferingInPlan, planned: number, rate: number, fees: string): BreakEven {
  const none: BreakEven = { enrollment: null, steps: null, at: null, short: null };
  if (offering.capacity == null) return none;
  const slice = sliceOf(data, offering);
  const at = new Map<number, { revenue: number; net: number }>();
  const resultAt = (n: number) => {
    const known = at.get(n);
    if (known !== undefined) return known;
    const row = calculate(slice, new Map([[offering.id, n]]), false).pnl.find(
      (p) => p.level === "offering" && p.subject_id === offering.id,
    );
    const indirect =
      row === undefined
        ? 0
        : termCents({ key: "indirect", formula: { times: [percent(rate), money(Math.max(0, row.mtdc_cents))] } });
    const result = { revenue: row?.revenue_cents ?? 0, net: row === undefined ? 0 : row.net_cents - indirect };
    at.set(n, result);
    return result;
  };
  const outside = planned - resultAt(enrollmentOf(offering)).net;
  const netAt = (n: number) => resultAt(n).net + outside;
  const pays = (n: number) => netAt(n) >= 0;
  /** What `n` enrollment brings in, and what it costs. */
  const figures = (n: number) => ({ revenue: resultAt(n).revenue, costs: resultAt(n).revenue - netAt(n) });
  /** What `n` enrollment brings in, against what it costs. */
  const step = (n: number, label = `${n} enrollment`) => {
    const { revenue, costs } = figures(n);
    return revenue >= costs
      ? `${label}: ${formatMoney(revenue)} in ${fees} covers ${formatMoney(costs)} in costs`
      : `${label}: ${formatMoney(revenue)} in ${fees} is ${formatMoney(costs - revenue)} short of ${formatMoney(costs)}`;
  };
  if (offering.capacity < 1) return none;
  if (pays(1)) return { enrollment: 1, steps: [step(1)], at: figures(1), short: null };
  if (!pays(offering.capacity)) {
    return {
      enrollment: null,
      steps: [step(offering.capacity, `${offering.capacity} enrollment, its capacity`)],
      at: figures(offering.capacity),
      short: null,
    };
  }
  // It doesn't pay at `low`, and does at `high`.
  let low = 1;
  let high = offering.capacity;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (pays(mid)) high = mid;
    else low = mid;
  }
  return { enrollment: high, steps: [step(high), step(high - 1)], at: figures(high), short: figures(high - 1) };
}

/** Break even, and the revenue and costs at it, or at capacity with none, and at one fewer. */
interface BreakEven {
  enrollment: number | null;
  steps: string[] | null;
  at: { revenue: number; costs: number } | null;
  short: { revenue: number; costs: number } | null;
}

/**
 * The rows that change with an offering's participants: it, its activities and lines, and its
 * blocks with their activities, and every activity's staff, boats and costs. Pools, bonuses and bookings are left out.
 */
function sliceOf(data: CalcData, offering: OfferingInPlan): CalcData {
  const own = data.plan_activities.filter((a) => a.offering_id === offering.id);
  const blockIds = new Set(own.flatMap((a) => (a.block_id == null ? [] : [a.block_id])));
  const activities = data.plan_activities.filter(
    (a) => a.offering_id === offering.id || (a.block_id != null && blockIds.has(a.block_id)),
  );
  const activityIds = new Set(activities.map((a) => a.id));
  const offeringIds = new Set(
    activities.flatMap((a) => (a.offering_id == null ? [] : [a.offering_id])).concat(offering.id),
  );
  const onActivities = <T extends { activity_id: Id }>(rows: T[]) => rows.filter((r) => activityIds.has(r.activity_id));
  const onOffering = <T extends { cost_center_type: string; cost_center_id: Id | null }>(rows: T[]) =>
    rows.filter((r) => r.cost_center_type === "offering" && r.cost_center_id === offering.id);
  return {
    ...data,
    plan_offerings: data.plan_offerings.filter((o) => offeringIds.has(o.id)),
    plan_activities: activities,
    plan_activity_blocks: data.plan_activity_blocks.filter((b) => blockIds.has(b.id)),
    plan_activity_staff: onActivities(data.plan_activity_staff),
    plan_activity_boats: onActivities(data.plan_activity_boats),
    plan_activity_costs: onActivities(data.plan_activity_costs ?? []),
    plan_labor_lines: onOffering(data.plan_labor_lines),
    plan_budget_lines: onOffering(data.plan_budget_lines),
    plan_salaried_bookings: [],
    plan_pools: [],
    plan_bonus_owners: [],
    plan_bonus_owner_products: [],
  };
}

/** The plan with each offering's target enrollment, or the number `enrollment` gives it instead. */
function calculate(data: CalcData, enrollment: Map<Id, number>, checks = true): EngineOutput {
  const ctx = new Context(data);
  for (const o of data.plan_offerings) {
    ctx.enrollment.set(o.id, enrollment.get(o.id) ?? enrollmentOf(o));
    ctx.capacity.set(o.id, capacityOf(o));
  }
  checkAreas(ctx);
  const terms = offeringTerms(ctx);

  // The costs of a block a program area pays wait in the booker, with the lines on areas.
  const booker = new CostCenterBooker(ctx);
  const { activities, coaching, doubleBooked, allocated } = new Staffing(ctx, booker).run(
    scheduleActivities(ctx),
    checks,
  );
  countDays(ctx, activities);
  bookRevenue(ctx);

  bookBudgetLines(ctx, booker);
  bookCapitalItems(ctx, booker);
  bookLaborLines(ctx, booker);
  const charged = bookSalaries(ctx, coaching, booker);
  booker.flush();
  bookPayrollTax(ctx);

  const { summaries: bonuses, details } = bookBonuses(ctx, terms);
  const mtdcByOffering = new Map(ctx.data.plan_offerings.map((o) => [o.id, mtdc(ctx, o.id)]));
  const indirect = allocateIndirectCosts(ctx);
  const bonusByPosition = new Map<Id, number>();
  for (const b of bonuses) {
    if (b.position_id == null) continue;
    bonusByPosition.set(b.position_id, (bonusByPosition.get(b.position_id) ?? 0) + b.bonus_cents);
  }

  const lines = sumLines(ctx);
  checkForm990Lines(ctx, lines);
  const organization = organizationTotals(ctx, lines, indirect);
  const bonusParts = bonusRows(ctx, lines, details);
  return {
    lines,
    pnl: summarize(ctx, lines, mtdcByOffering, allocated, terms, indirect),
    organization,
    activities,
    positions: summarizePositions(ctx, coaching, charged, bonusByPosition, doubleBooked),
    bonuses,
    bonus_programs: bonusParts.programs,
    bonus_lines: bonusParts.lines,
    shared_costs: ctx.sharedCosts,
    capital: rankCapital(ctx, organization),
    warnings: ctx.warnings,
  };
}

/**
 * Warns about a program with no program area, an area on another kind of product, and an offering
 * in the wrong plan: a program area's plan holds only its own programs, and the Operations Plan only
 * products in no area. The catalog stays live, so the database can't check these.
 */
function checkAreas(ctx: Context): void {
  for (const offering of ctx.data.plan_offerings) {
    const product = ctx.products.get(offering.product_id);
    if (product === undefined) continue;
    if (product.kind === "program" && product.program_area_id == null) {
      ctx.warn("program_without_area", `${product.name} has no program area.`, product.id);
    } else if (product.kind !== "program" && product.program_area_id != null) {
      ctx.warn("area_on_non_program", `${product.name} isn't a program, but it's in an area.`, product.id);
    }
    const plan = ctx.planOf.get(offering.plan_id);
    if (plan === undefined) continue;
    const wrong =
      plan.kind === "operations"
        ? product.program_area_id != null
        : product.program_area_id != null && product.program_area_id !== plan.program_area_id;
    if (wrong) {
      const message =
        plan.kind === "operations"
          ? `${ctx.offeringName(offering)} is in the Operations Plan, but its program is in an area.`
          : `${ctx.offeringName(offering)} is in another area's plan.`;
      ctx.warn("offering_in_wrong_plan", message, offering.id);
    }
  }
  // An offering is planned once in a Financial Plan; Directus can't make the pair unique.
  const planned = new Map<Id, OfferingInPlan[]>();
  for (const o of ctx.data.plan_offerings)
    if (o.offering_id != null) planned.set(o.offering_id, [...(planned.get(o.offering_id) ?? []), o]);
  for (const twice of planned.values()) {
    if (twice.length < 2) continue;
    const name = ctx.offeringName(twice[0]!);
    for (const o of twice) {
      ctx.warn("offering_planned_twice", `${name} is planned ${twice.length} times. Plan it once.`, o.id, {
        plan_id: o.plan_id,
      });
    }
  }
}

/** Each salaried position's year: its salary, where its hours went, and its hourly wages and bonus. */
function summarizePositions(
  ctx: Context,
  coaching: SalariedCoaching[],
  charged: Map<Id, PositionCharges>,
  bonuses: Map<Id, number>,
  doubleBooked: Map<Id, DoubleBooked>,
): PositionSummary[] {
  const known = new Set(ctx.data.plan_salaried_positions.map((p) => p.id));
  const named = [
    ...coaching.map((c) => c.position_id),
    ...ctx.data.plan_bonus_owners.flatMap((o) => (o.position_id == null ? [] : [o.position_id])),
  ];
  for (const key of new Set(named)) {
    if (!known.has(key)) {
      ctx.warn("unknown_position", `Salaried position ${key} isn't in the plan.`, key);
    }
  }
  return ctx.data.plan_salaried_positions.map((position) => {
    const hourly = coaching.filter((c) => c.position_id === position.id && c.pay === "hourly");
    const charges = charged.get(position.id);
    const bonus = bonuses.get(position.id) ?? 0;
    const hourlyHours = hourly.reduce((t, c) => t + c.hours, 0);
    const hourlyTerm: Term | null =
      (position.hourly_coaching_rate_cents ?? 0) > 0 && hourlyHours > 0
        ? {
            key: "hourly",
            formula: {
              times: [count(Number(hourlyHours.toFixed(4)), "hours"), money(position.hourly_coaching_rate_cents!)],
            },
          }
        : null;
    const hourlyCents = hourlyTerm === null ? 0 : termCents(hourlyTerm);
    const total = position.annual_salary_cents + hourlyCents + bonus;
    // The hours behind its pay: those its salary is allocated to, and those it coaches by the hour at a rate of its own.
    const paidHours = (charges?.allocated_hours ?? 0) + (hourlyCents > 0 ? hourlyHours : 0);
    return {
      position_id: position.id,
      name: position.name,
      salary_cents: position.annual_salary_cents,
      salaried_coaching_hours: charges?.coaching_hours ?? 0,
      salaried_coaching_cents: Math.round(charges?.coaching_cents ?? 0),
      hourly_coaching_hours: hourlyHours,
      hourly_coaching_cents: hourlyCents,
      booking_hours: charges?.booking_hours ?? 0,
      booking_cents: Math.round(charges?.booking_cents ?? 0),
      bonus_cents: bonus,
      total_pay_cents: total,
      total_pay_explanation: totalPaySteps(position.annual_salary_cents, charges, hourlyTerm, bonus).join("\n"),
      payroll_tax_cents: Math.round(ctx.payrollTaxes.reduce((t, tax) => t + payrollTax(tax, total, paidHours), 0)),
      double_booked_hours: round2(doubleBooked.get(position.id)?.hours ?? 0),
      double_booked_dates: doubleBooked.get(position.id)?.dates ?? 0,
    };
  });
}

/**
 * How a position's total pay is calculated: its salary, hourly coaching and bonus, then where its salary goes, its
 * coaching and each booking by its share of the hours allocated.
 */
function totalPaySteps(
  salary: number,
  charges: PositionCharges | undefined,
  hourly: Term | null,
  bonus: number,
): string[] {
  const hourlyCents = hourly === null ? 0 : termCents(hourly);
  const parts = [
    ...(charges === undefined || charges.coaching_cents === 0
      ? []
      : [{ cents: charges.coaching_cents, label: "coaching" }]),
    ...(charges?.bookings ?? []).map((b) => ({ cents: b.cents, label: b.name })),
  ];
  const split = parts.length > 1 ? parts : [];
  const salarySteps = [
    ...(charges?.coaching_cents ? charges.coaching_steps : []),
    ...(charges?.bookings ?? []).flatMap((b) => b.steps),
  ];
  if (hourlyCents === 0 && bonus === 0) {
    if (split.length === 0) return [`${formatMoney(salary)} = ${formatMoney(salary)} salary`];
    return [sumStep(salary, split), ...salarySteps];
  }
  return [
    sumStep(salary + hourlyCents + bonus, [
      { cents: salary, label: "salary" },
      ...(hourlyCents === 0 ? [] : [{ cents: hourlyCents, label: "hourly coaching" }]),
      ...(bonus === 0 ? [] : [{ cents: bonus, label: "bonus" }]),
    ]),
    ...(split.length === 0 ? [] : [sumStep(salary, split, "salary"), ...salarySteps]),
    ...(hourly === null ? [] : termSteps(hourly, hourlyCents)),
  ];
}

/**
 * The organization's year from every line. A capital purchase is any line on an asset account. Cost of goods sold is
 * netted from sales (Form 990 Part VIII line 10), so it lowers revenue, and isn't an expense.
 */
function organizationTotals(ctx: Context, lines: CostLine[], indirect: IndirectCosts): OrganizationTotals {
  let revenue = 0;
  let expenses = 0;
  let capital = 0;
  for (const l of lines) {
    const type = ctx.accountType(l.account_id);
    if (type === "asset") capital += l.amount_cents;
    else if (type === "revenue") revenue += l.amount_cents;
    else if (type === "expense" && ctx.isCogs(l.account_id)) revenue -= l.amount_cents;
    else if (type === "expense") expenses += l.amount_cents;
  }
  return {
    revenue_cents: revenue,
    expenses_cents: expenses,
    change_in_net_assets_cents: revenue - expenses,
    capital_purchases_cents: capital,
    net_change_in_cash_cents: revenue - expenses - capital,
    indirect: {
      indirect_cents: Math.round(indirect.indirect),
      allocated_cents: Math.round(indirect.allocated),
      unallocated_cents: Math.round(indirect.indirect) - Math.round(indirect.allocated),
      program_mtdc_cents: Math.round(indirect.base),
      indirect_cost_rate: indirect.rate,
    },
  };
}

/** Warns about each revenue or expense account a line is booked to with no Form 990 line, which reports group by. */
function checkForm990Lines(ctx: Context, lines: CostLine[]): void {
  for (const id of new Set(lines.map((l) => l.account_id))) {
    const account = ctx.accounts.get(id);
    if (account === undefined || (account.type !== "revenue" && account.type !== "expense")) continue;
    if (account.form_990_line_id != null) continue;
    ctx.warn("no_form_990_line", `${account.number} ${account.name} has no Form 990 line.`, id);
  }
}

/** Each settled entry as a line, in whole cents, with its steps. */
function sumLines(ctx: Context): CostLine[] {
  ctx.settle();
  const lines = new Map<string, { line: CostLine; entries: Entry[] }>();
  for (const e of ctx.entries) {
    const id = [e.cost_center_type, e.cost_center_id, e.account_id, e.function, e.line_key].join("|");
    const was = lines.get(id);
    if (was !== undefined) {
      was.line.amount_cents += e.amount;
      was.entries.push(e);
      continue;
    }
    lines.set(id, {
      line: {
        cost_center_type: e.cost_center_type,
        cost_center_id: e.cost_center_id,
        account_id: e.account_id,
        function: e.function,
        amount_cents: e.amount,
        line_key: e.line_key,
        line_name: e.line_name,
        explanation: "",
        pool_id: e.pool_id,
        line_kind: e.line_kind,
        how: entryHow(e),
      },
      entries: [e],
    });
  }
  return [...lines.values()]
    .map(({ line, entries }) => {
      const steps =
        entries.length === 1
          ? entrySteps(entries[0]!)
          : [
              sumStep(
                line.amount_cents,
                entries.map((e) => ({ cents: e.amount })),
              ),
              ...entries.flatMap(entrySteps),
            ];
      const how = settledAt(mergeHows(entries.map(entryHow)), line.amount_cents);
      return { ...line, explanation: steps.join("\n"), how };
    })
    .sort(
      (a, b) =>
        (a.cost_center_id ?? "").localeCompare(b.cost_center_id ?? "") ||
        a.line_key.localeCompare(b.line_key) ||
        a.account_id.localeCompare(b.account_id) ||
        a.cost_center_type.localeCompare(b.cost_center_type),
    )
    .filter((l) => l.amount_cents !== 0);
}

/** Hours to the hundredth, as `plan_result_pnl` stores them. */
const hours = (h: number) => Math.round(h * 100) / 100;

/** Each plan-year offering's P&L, then each product's, then each program area's, then each area's terms. */
function summarize(
  ctx: Context,
  lines: CostLine[],
  mtdcByOffering: Map<Id, number>,
  allocated: Map<Id, number>,
  terms: OfferingTerms,
  indirect: IndirectCosts,
): Pnl[] {
  const { charges } = indirect;
  /** The MTDC of offerings' programs, which their indirect costs are a share of. */
  const programMtdc = (offerings: Pnl[]) => offerings.reduce((t, s) => t + (indirect.mtdc.get(s.subject_id) ?? 0), 0);
  const pnl = (
    level: Pnl["level"],
    key: Id,
    own: CostLine[],
    counts: Pick<Pnl, "mtdc_cents" | "enrollment" | "days" | "sailor_days" | "activity_hours">,
    limits: Pick<Pnl, "capacity" | "allocated_capacity"> = { capacity: null, allocated_capacity: null },
    shareOf: number | null = null,
  ): Pnl => {
    const byAccount = new Map<Id, number>();
    let revenue = 0;
    let expense = 0;
    for (const l of own) {
      byAccount.set(l.account_id, (byAccount.get(l.account_id) ?? 0) + l.amount_cents);
      const type = ctx.accountType(l.account_id);
      if (type === "revenue") revenue += l.amount_cents;
      else if (type === "expense") expense += l.amount_cents;
    }
    return {
      level,
      subject_id: key,
      revenue_cents: revenue,
      expense_cents: expense,
      net_cents: revenue - expense,
      by_account: [...byAccount]
        .filter(([, amount]) => amount !== 0)
        .map(([account_id, amount_cents]) => ({ account_id, amount_cents }))
        .sort((a, b) => a.account_id.localeCompare(b.account_id)),
      ...counts,
      ...limits,
      breakeven_enrollment: null,
      revenue_explanation: revenueSteps(ctx, level, own, revenue).join("\n"),
      expense_explanation: expenseSteps(
        ctx,
        own,
        expense,
        counts.mtdc_cents,
        level === "offering" ? charges.get(key) : undefined,
        level === "offering" ? ctx.products.get(ctx.offeringsById.get(key)?.product_id ?? "")?.name : undefined,
        level === "offering",
        shareOf === null ? undefined : { mtdc: shareOf, indirect: indirect.indirect, base: indirect.base },
      ).join("\n"),
      breakeven_explanation: null,
      indirect_share_percent: indirectShare(level, key, own, shareOf),
      breakeven_revenue_cents: null,
      breakeven_costs_cents: null,
      short_revenue_cents: null,
      short_costs_cents: null,
    };
  };
  /** Its programs' MTDC ÷ every program's MTDC, when it has indirect costs. */
  const indirectShare = (level: Pnl["level"], key: Id, own: CostLine[], group: number | null): number | null => {
    if (indirect.base <= 0 || !own.some((l) => l.line_key.startsWith("pool:") && l.amount_cents !== 0)) return null;
    const mtdc = level === "offering" ? (indirect.mtdc.get(key) ?? 0) : (group ?? 0);
    return Math.round((mtdc / indirect.base) * 1e10) / 1e10;
  };

  const offerings = [...ctx.data.plan_offerings].sort((a, b) => a.id.localeCompare(b.id));
  const offeringPnl = offerings.map((o) => {
    const enrollment = ctx.enrollment.get(o.id) ?? 0;
    const days = ctx.days.get(o.id) ?? 0;
    const activity_hours = hours((ctx.activityMinutes.get(o.id) ?? 0) / 60);
    return pnl(
      "offering",
      o.id,
      lines.filter((l) => l.cost_center_type === "offering" && l.cost_center_id === o.id),
      {
        mtdc_cents: Math.round(mtdcByOffering.get(o.id) ?? 0),
        enrollment,
        days,
        sailor_days: enrollment * days,
        activity_hours,
      },
      { capacity: ctx.capacity.get(o.id) ?? 0, allocated_capacity: allocated.get(o.id) ?? null },
    );
  });

  const productIds = new Set(offerings.map((o) => o.product_id));
  for (const l of lines)
    if (l.cost_center_type === "product" && l.cost_center_id !== null) productIds.add(l.cost_center_id);
  const productPnl = [...productIds].sort().map((id) => {
    const own = offeringPnl.filter((s) => ctx.offeringsById.get(s.subject_id)?.product_id === id);
    const keys = new Set(own.map((s) => s.subject_id));
    const add = (field: "mtdc_cents" | "enrollment" | "days" | "sailor_days" | "activity_hours"): number =>
      own.reduce((t, s) => t + s[field], 0);
    return pnl(
      "product",
      id,
      lines.filter(
        (l) =>
          (l.cost_center_type === "offering" && l.cost_center_id !== null && keys.has(l.cost_center_id)) ||
          (l.cost_center_type === "product" && l.cost_center_id === id),
      ),
      {
        mtdc_cents: add("mtdc_cents"),
        enrollment: add("enrollment"),
        days: add("days"),
        sailor_days: add("sailor_days"),
        activity_hours: hours(add("activity_hours")),
      },
      undefined,
      programMtdc(own),
    );
  });
  const areaIds = new Set<Id>();
  for (const o of offerings) {
    const area = ctx.products.get(o.product_id)?.program_area_id;
    if (area != null) areaIds.add(area);
  }
  for (const l of lines)
    if (l.cost_center_type === "program_area" && l.cost_center_id !== null) areaIds.add(l.cost_center_id);
  const areaPnl: Pnl[] = [];
  const termPnl: Pnl[] = [];
  for (const id of [...areaIds].sort()) {
    const own = offeringPnl.filter((s) => {
      const product = ctx.offeringsById.get(s.subject_id)?.product_id;
      return product !== undefined && ctx.products.get(product)?.program_area_id === id;
    });
    const products = new Set(own.map((s) => ctx.offeringsById.get(s.subject_id)?.product_id));
    // Costs left on the area or a product, because it had no offerings to divide them among, are in no term.
    const rollup = (level: Pnl["level"], offerings: Pnl[], leftovers: boolean): Pnl => {
      const keys = new Set(offerings.map((s) => s.subject_id));
      const add = (field: "mtdc_cents" | "enrollment" | "days" | "sailor_days" | "activity_hours"): number =>
        offerings.reduce((t, s) => t + s[field], 0);
      return pnl(
        level,
        id,
        lines.filter(
          (l) =>
            (l.cost_center_type === "offering" && l.cost_center_id !== null && keys.has(l.cost_center_id)) ||
            (leftovers && l.cost_center_type === "product" && products.has(l.cost_center_id ?? undefined)) ||
            (leftovers && l.cost_center_type === "program_area" && l.cost_center_id === id),
        ),
        {
          mtdc_cents: add("mtdc_cents"),
          enrollment: add("enrollment"),
          days: add("days"),
          sailor_days: add("sailor_days"),
          activity_hours: hours(add("activity_hours")),
        },
        undefined,
        programMtdc(offerings),
      );
    };
    areaPnl.push(rollup("program_area", own, true));
    const termOf = (s: Pnl) => terms.get(s.subject_id) ?? null;
    const areaTerms = [...new Map(own.map((s) => [termOf(s)?.id, termOf(s)])).values()].filter((t) => t !== null);
    for (const term of [...areaTerms.sort(compareTerms), null]) {
      const inTerm = own.filter((s) => termOf(s)?.id === term?.id);
      const row = { ...rollup("program_area_term", inTerm, term === null), term_id: term?.id ?? null };
      if (inTerm.length > 0 || row.by_account.length > 0) termPnl.push(row);
    }
  }
  return [...offeringPnl, ...productPnl, ...areaPnl, ...termPnl];
}

/**
 * How a P&L's revenue is calculated. An offering's is its revenue lines; a product's, its offerings'; a program
 * area's, its products'.
 */
function revenueSteps(ctx: Context, level: Pnl["level"], own: CostLine[], revenue: number): string[] {
  const revenueLines = own.filter((l) => ctx.accountType(l.account_id) === "revenue");
  if (revenueLines.length === 1) return revenueLines[0]!.explanation.split("\n");
  if (level === "offering") {
    if (revenueLines.length === 0) return [`${formatMoney(0)}: no revenue`];
    return [
      sumStep(
        revenue,
        revenueLines.map((l) => ({ cents: l.amount_cents, label: l.line_name })),
      ),
      ...revenueLines.flatMap((l) => l.explanation.split("\n")),
    ];
  }
  const groupOf = (l: CostLine): string => {
    if (l.cost_center_type !== "offering") return l.line_name;
    const offering = ctx.offeringsById.get(l.cost_center_id ?? "");
    if (offering === undefined) return l.line_name;
    return level === "product"
      ? ctx.offeringName(offering)
      : (ctx.products.get(offering.product_id)?.name ?? l.line_name);
  };
  const groups = new Map<string, number>();
  for (const l of revenueLines) groups.set(groupOf(l), (groups.get(groupOf(l)) ?? 0) + l.amount_cents);
  if (groups.size === 0) return [`${formatMoney(0)}: no revenue`];
  return [
    sumStep(
      revenue,
      [...groups].map(([label, cents]) => ({ cents, label })),
    ),
  ];
}

/**
 * How a P&L's expenses are calculated: direct costs + indirect costs, its indirect costs as its programs' share of the
 * programs' MTDC, and MTDC as direct costs − excluded direct costs. A product's or area's share adds up its offerings',
 * each rounded, so it says how far that is from the share calculated whole.
 */
function expenseSteps(
  ctx: Context,
  own: CostLine[],
  expense: number,
  mtdc: number,
  charge: { cents: number; term: Term | null } | undefined,
  product: string | undefined,
  offering: boolean,
  group?: { mtdc: number; indirect: number; base: number },
): string[] {
  const expenses = own.filter((l) => ctx.accountType(l.account_id) === "expense");
  const indirect = expenses.filter((l) => l.line_key.startsWith("pool:")).reduce((t, l) => t + l.amount_cents, 0);
  const direct = expense - indirect;
  const steps = [
    sumStep(expense, [
      { cents: direct, label: "direct costs" },
      { cents: indirect, label: "indirect costs" },
    ]),
  ];
  if (offering && indirect === 0) {
    if (charge === undefined)
      steps.push(`${formatMoney(0)} indirect costs: ${product ?? "its product"} isn't a program`);
    else if (mtdc <= 0) steps.push(`${formatMoney(0)} indirect costs: it has no MTDC`);
    else steps.push(`${formatMoney(0)} indirect costs: there are no indirect costs to allocate`);
  } else if (charge?.term != null && charge.cents === indirect) steps.push(...termSteps(charge.term, indirect));
  else if (group !== undefined && indirect !== 0 && group.base > 0) {
    const whole: Term = {
      key: "indirect",
      formula: {
        times: [
          money(group.indirect, "indirect costs"),
          money(group.mtdc, mtdc === group.mtdc ? "MTDC" : "program MTDC"),
        ],
        per: [money(group.base, "programs' MTDC")],
      },
    };
    steps.push(...termSteps({ ...whole, rounding: indirect - termCents(whole) }, indirect));
  }
  steps.push(
    differenceStep({ cents: mtdc, label: "MTDC" }, { cents: direct, label: "direct costs" }, [
      { cents: direct - mtdc, label: "excluded direct costs" },
    ]),
  );
  return steps;
}

function divide(totals: Totals, by: number): Totals | null {
  if (by <= 0) return null;
  return {
    revenue_cents: Math.round(totals.revenue_cents / by),
    expense_cents: Math.round(totals.expense_cents / by),
    net_cents: Math.round(totals.net_cents / by),
  };
}

/** An offering's or product's P&L for one day it runs. Null when it has no days. */
export function perDay(pnl: Pnl): Totals | null {
  return divide(pnl, pnl.days);
}

/** An offering's or product's P&L for one sailor on one day. Null when it has no sailor-days. */
export function perSailorDay(pnl: Pnl): Totals | null {
  return divide(pnl, pnl.sailor_days);
}
