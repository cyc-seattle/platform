import type { Context, Entry } from "./context.ts";
import { money, percent, splitTerms, termCents, type Term } from "./explain.ts";
import { mtdc } from "./measures.ts";
import type { Id } from "./types.ts";

/** The year's indirect costs, and how much of them the indirect cost rates recover. */
export interface IndirectCosts {
  /** Everything in every pool. */
  indirect: number;
  /** What the rates charge the offerings. */
  recovered: number;
  /** The one rate that would recover every indirect cost: indirect costs ÷ every product's MTDC. Null with no MTDC. */
  full_recovery_rate: number | null;
  /** Each offering's indirect costs, and how they're calculated: null when its product has no rate. */
  charges: Map<Id, { cents: number; term: Term | null }>;
}

/**
 * Each product's indirect cost rate, from its `plan_indirect_cost_rates` row. A product with none has no rate. The
 * database allows one row for each product; the engine warns about any more, and counts the first.
 */
export function indirectCostRates(ctx: Context): Map<Id, number> {
  const rates = new Map<Id, number>();
  for (const r of ctx.data.plan_indirect_cost_rates ?? []) {
    if (!rates.has(r.product_id)) rates.set(r.product_id, r.indirect_cost_rate);
    else {
      const name = ctx.products.get(r.product_id)?.name ?? r.product_id;
      ctx.warn(
        "many_indirect_cost_rates",
        `${name} has more than one indirect cost rate. Only the first counts.`,
        r.id,
      );
    }
  }
  return rates;
}

/**
 * Charges each offering its product's indirect cost rate × its own MTDC, fixed for the year, so one program's year
 * never changes another's charge (cyc-seattle/platform#296). The charge is split over the pools' lines by their
 * size, keeping each line's account and function. What it doesn't cover of each line is under-recovered, and stays
 * with the organization, or, when the rates recover more, is a credit there. The `unrecovered:` key predates the
 * word under-recovered, and stays so stored results keep it.
 */
export function allocateIndirectCosts(ctx: Context, rates: Map<Id, number>): IndirectCosts {
  ctx.settle();
  const pooled: Entry[] = [];
  const kept: Entry[] = [];
  for (const e of ctx.entries) (e.cost_center_type === "pool" ? pooled : kept).push(e);
  const indirect = pooled.reduce((t, e) => t + e.amount, 0);

  const charges = new Map<Id, { cents: number; term: Term | null }>();
  let base = 0;
  for (const o of ctx.data.plan_offerings) {
    if (!ctx.products.has(o.product_id)) continue;
    const own = Math.max(0, mtdc(ctx, o.id));
    base += own;
    const rate = rates.get(o.product_id);
    if (rate === undefined && pooled.length > 0) {
      const name = ctx.products.get(o.product_id)?.name ?? o.product_id;
      ctx.warn(
        "no_indirect_cost_rate",
        `${name} has no indirect cost rate, so it pays no indirect costs.`,
        o.product_id,
        {
          plan_id: o.plan_id,
        },
      );
    }
    const term: Term | null =
      rate === undefined
        ? null
        : { key: "indirect", formula: { times: [percent(rate, "indirect cost rate"), money(own, "MTDC")] } };
    charges.set(o.id, { cents: term === null ? 0 : termCents(term), term });
  }
  const full_recovery_rate = base > 0 ? indirect / base : null;
  let recovered = [...charges.values()].reduce((t, c) => t + c.cents, 0);
  if (indirect === 0 && recovered > 0) {
    ctx.warn("no_indirect_costs", "There are no indirect costs, so no product pays its indirect cost rate.");
    recovered = 0;
    for (const [key, c] of charges) charges.set(key, { ...c, cents: 0 });
  }

  ctx.entries.splice(0, ctx.entries.length, ...kept);
  const recoveredOf = pooled.map(() => 0);
  const base_ = (e: Entry) => ({
    account_id: e.account_id,
    function: e.function,
    stage: "pool" as const,
    pool_id: e.cost_center_id,
    line_name: e.line_name,
  });
  for (const [key, charge] of charges) {
    if (charge.cents === 0) continue;
    // Each pooled line takes its part of the offering's indirect costs, and the last any rounding difference.
    const shares = splitTerms(
      charge.cents,
      pooled.map((e) => ({
        key: `pool:${e.cost_center_id}:${e.line_key}`,
        formula: {
          times: [money(charge.cents, "indirect costs"), money(e.amount, e.line_name)],
          per: [money(indirect, "indirect costs")],
        },
      })),
    );
    shares.forEach((term, i) => {
      const e = pooled[i]!;
      recoveredOf[i] = recoveredOf[i]! + termCents(term);
      ctx.book({
        ...base_(e),
        cost_center_type: "offering",
        cost_center_id: key,
        line_key: `pool:${e.cost_center_id}:${e.line_key}`,
        terms: [term],
      });
    });
  }
  pooled.forEach((e, i) => {
    ctx.book({
      ...base_(e),
      cost_center_type: "org",
      cost_center_id: null,
      line_key: `unrecovered:${e.cost_center_id}:${e.line_key}`,
      terms: [
        {
          key: `unrecovered:${e.cost_center_id}:${e.line_key}`,
          formula: { times: [money(e.amount, e.line_name)], minus: [money(recoveredOf[i]!, "recovered")] },
        },
      ],
    });
  });
  ctx.settle();
  return { indirect, recovered, full_recovery_rate, charges };
}
