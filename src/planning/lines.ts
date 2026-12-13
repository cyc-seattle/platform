import { addSharedCost, type Context, type EntryInput } from "./context.ts";
import { count, explainTerms, mergeTerms, money, splitTerms, termCents, termSteps, type Term } from "./explain.ts";
import { spreadWeights } from "./measures.ts";
import type { CostCenterType, Id, PlanBudgetLine } from "./types.ts";
import { atRate, entered, mergeHows, settledAt, shareOf } from "./values.ts";

/**
 * Records amounts on their cost centers. Amounts on an offering, a pool or the organization are
 * recorded right away. Amounts on a product or program area wait until `flush`, then are divided
 * among its offerings by MTDC, so every offering's own costs are in first, whatever order the lines
 * come in. Each offering's share is explained by its own step, then the whole cost's, so a statement that adds the
 * shares back up can show the cost once (cyc-seattle/platform#552). The weight is the offering's MTDC before program
 * and area costs are spread, its "own MTDC".
 */
export class CostCenterBooker {
  private readonly ctx: Context;
  private readonly weights = new Map<Id, Map<Id, number> | null>();
  private readonly pending: EntryInput[] = [];

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  private weightsFor(type: "product" | "program_area", key: Id): Map<Id, number> | null {
    const id = `${type}:${key}`;
    if (!this.weights.has(id)) this.weights.set(id, spreadWeights(this.ctx, type, key));
    return this.weights.get(id) ?? null;
  }

  add(entry: EntryInput): void {
    const spread = entry.cost_center_type === "product" || entry.cost_center_type === "program_area";
    if (spread && entry.cost_center_id != null) this.pending.push(entry);
    else this.ctx.book(entry);
  }

  flush(): void {
    this.ctx.settle();
    const pending = this.pending.splice(0);
    const weights = pending.map((entry) =>
      this.weightsFor(entry.cost_center_type as "product" | "program_area", entry.cost_center_id as Id),
    );
    pending.forEach((entry, i) => {
      const w = weights[i] ?? null;
      const key = entry.cost_center_id ?? "";
      const name =
        entry.cost_center_type === "product"
          ? (this.ctx.products.get(key)?.name ?? key)
          : (this.ctx.areas.get(key)?.name ?? key);
      if (w === null) {
        this.ctx.warn(
          `${entry.cost_center_type}_without_offerings`,
          `${name} has no offerings this year, so ${entry.line_name} stays on it.`,
          entry.cost_center_id ?? undefined,
        );
        this.ctx.book(entry);
        return;
      }
      const terms = mergeTerms(entry.terms);
      const total = terms.reduce((t, term) => t + termCents(term), 0);
      if (total === 0) return;
      const steps = explainTerms(terms);
      const base = [...w.values()].reduce((t, v) => t + v, 0);
      const offerings = [...w.keys()];
      const whole = addSharedCost(this.ctx, {
        name: entry.line_name,
        amount_cents: total,
        how: settledAt(mergeHows(terms.map((t) => t.how!)), total),
        split_by: base > 0 ? "own_mtdc" : "evenly",
        split_total: base > 0 ? base : offerings.length,
        cost_center_type: entry.cost_center_type,
        cost_center_id: entry.cost_center_id,
      });
      const wholeHow = this.ctx.sharedCosts[whole]!.how;
      const shares = splitTerms(
        total,
        offerings.map((o) => ({
          key: o,
          formula:
            base > 0
              ? {
                  times: [money(total, entry.line_name), money(w.get(o)!, "own MTDC")],
                  per: [money(base, `${name} own MTDC`)],
                }
              : { times: [money(total, entry.line_name)], per: [count(offerings.length, "offerings")] },
        })),
      );
      shares.forEach((share, j) => {
        const amount = termCents(share);
        this.ctx.book({
          ...entry,
          cost_center_type: "offering",
          cost_center_id: offerings[j]!,
          amount,
          steps: [...termSteps(share, amount), ...steps],
          how: shareOf(
            { shared_cost_index: whole },
            wholeHow,
            total,
            base > 0 ? w.get(offerings[j]!)! : 1,
            base > 0 ? base : offerings.length,
          ),
          paid_hours: (entry.paid_hours ?? 0) * (base > 0 ? w.get(offerings[j]!)! / base : 1 / offerings.length),
        });
      });
    });
    this.ctx.settle();
  }
}

/** The cost centers that are one of their kind, so a line on one names no row. */
const withoutId = (type: CostCenterType) => type === "org" || type === "fundraising";

function checkCostCenter(ctx: Context, type: CostCenterType, key: Id | null, line: string): boolean {
  const known =
    type === "org" ||
    type === "fundraising" ||
    (type === "offering" && key != null && ctx.offeringsById.has(key)) ||
    (type === "product" && key != null && ctx.products.has(key)) ||
    (type === "program_area" && key != null && ctx.areas.has(key)) ||
    (type === "pool" && key != null && ctx.data.plan_pools.some((p) => p.id === key));
  if (!known)
    ctx.warn("unknown_cost_center", `Line ${line}'s ${type.replace("_", " ")} ${key ?? ""} isn't in the plan.`, line);
  return known;
}

/**
 * Warns about a Program Plan line that moves a cost off its area's programs, for a Plan Admin to
 * look over before making the plan active (cyc-seattle/platform#251). Only a Plan Admin changes the
 * Operations Plan, so its lines never get these. An expense on the organization has a warning of its own.
 */
function warnCostShift(
  ctx: Context,
  line: Pick<PlanBudgetLine, "plan_id" | "id" | "name" | "cost_center_type">,
  expense: boolean,
): void {
  if (expense && line.cost_center_type === "org") {
    ctx.warn(
      "expense_on_organization",
      `${line.name} is charged to ${ctx.data.organization.name}, so no program pays it. Charge it to a program, ` +
        `a program area, a pool, or Fundraising.`,
      line.id,
      { plan_id: line.plan_id },
    );
    return;
  }
  if (ctx.planOf.get(line.plan_id)?.kind !== "program_area") return;
  const warn = (message: string) => ctx.warn("cost_off_programs", message, line.id, { plan_id: line.plan_id });
  if (line.cost_center_type === "org") warn(`${line.name} is charged to ${ctx.data.organization.name}.`);
  else if (line.cost_center_type === "pool") warn(`${line.name} is charged to an indirect cost pool.`);
  else if (line.cost_center_type === "fundraising") warn(`${line.name} is charged to Fundraising.`);
}

/**
 * Records the plan year's `plan_budget_lines`. Capital goes in the capital list, so a line on an asset account, which
 * the database refuses but can be left from before it did, is left out, with a warning.
 */
export function bookBudgetLines(ctx: Context, booker: CostCenterBooker): void {
  for (const line of ctx.data.plan_budget_lines) {
    if (line.fiscal_year !== ctx.data.fiscal_year) continue;
    if (ctx.accountType(line.account_id) === "asset") {
      ctx.warn(
        "capital_budget_line",
        `${line.name} is on an asset account, so it's left out. Add it to the capital list instead.`,
        line.id,
        { plan_id: line.plan_id },
      );
      continue;
    }
    if (!checkCostCenter(ctx, line.cost_center_type, line.cost_center_id, line.id)) continue;
    warnCostShift(ctx, line, ctx.accountType(line.account_id) === "expense");
    booker.add({
      cost_center_type: line.cost_center_type,
      cost_center_id: withoutId(line.cost_center_type) ? null : line.cost_center_id,
      account_id: line.account_id,
      function: ctx.functionFor(line.account_id, line.function, line.cost_center_type),
      line_key: `budget:${line.id}`,
      line_name: line.name,
      terms: [enteredTerm(`budget:${line.id}`, line.amount_cents)],
    });
  }
}

/** Records `plan_labor_lines`: hours × the staff level's rate, as wages. */
export function bookLaborLines(ctx: Context, booker: CostCenterBooker): void {
  const rates = new Map(ctx.data.plan_staff_levels.map((l) => [l.staff_level_id, l.hourly_rate_cents]));
  const names = new Map(ctx.data.staff_levels.map((l) => [l.id, l.name]));
  for (const line of ctx.data.plan_labor_lines) {
    if (!checkCostCenter(ctx, line.cost_center_type, line.cost_center_id, line.id)) continue;
    warnCostShift(ctx, line, true);
    const level = line.staff_level_id;
    const rate = level == null ? undefined : rates.get(level);
    if (level == null || rate === undefined) {
      ctx.warn("unknown_staff_level", `Labor line ${line.id}'s staff level has no rate. It's left out.`, line.id);
      continue;
    }
    booker.add({
      cost_center_type: line.cost_center_type,
      cost_center_id: withoutId(line.cost_center_type) ? null : line.cost_center_id,
      account_id: line.account_id,
      function: ctx.functionFor(line.account_id, line.function, line.cost_center_type),
      line_key: `labor:${line.id}`,
      line_name: line.name,
      terms: [
        {
          key: `labor:${line.id}`,
          formula: { times: [count(line.hours, "hours"), money(rate, names.get(level) ?? "an hour")] },
          how: atRate(line.hours, "hours", rate),
        },
      ],
      wages: true,
      paid_hours: rate > 0 ? line.hours : 0,
    });
  }
}

/** An amount a planner enters, such as a budget line's. */
export function enteredTerm(key: string, cents: number, note = "entered as a fixed cost"): Term {
  return { key, formula: { times: [money(cents)] }, note, how: entered() };
}
