import type { Context, Entry } from "./context.ts";
import { mtdc } from "./measures.ts";
import type { Id, CalcData } from "./types.ts";

/** The year's indirect costs, and how much of them the indirect cost rates recover. */
export interface IndirectCosts {
  /** Everything in every pool. */
  indirect: number;
  /** What the rates charge the offerings. */
  recovered: number;
  /** The one rate that would recover every indirect cost: indirect costs ÷ every product's MTDC. Null with no MTDC. */
  full_recovery_rate: number | null;
}

/** Each product's indirect cost rate, from its `plan_indirect_cost_rates` row. A product with none has no rate. */
export function indirectCostRates(data: CalcData): Map<Id, number> {
  return new Map((data.plan_indirect_cost_rates ?? []).map((r) => [r.product_id, r.indirect_cost_rate]));
}

/**
 * Charges each offering its product's indirect cost rate × its own MTDC, fixed for the year, so one program's year
 * never changes another's charge (cyc-seattle/platform#296). The charge is split over the pools' lines by their
 * size, keeping each line's account and function. What it doesn't cover of each line is under-recovered, and stays
 * with the organization, or, when the rates recover more, is a credit there. The `unrecovered:` key predates the
 * word under-recovered, and stays so stored results keep it.
 */
export function allocateIndirectCosts(ctx: Context): IndirectCosts {
  const rates = indirectCostRates(ctx.data);
  const pooled: Entry[] = [];
  const kept: Entry[] = [];
  for (const e of ctx.entries) (e.cost_center_type === "pool" ? pooled : kept).push(e);
  const indirect = pooled.reduce((t, e) => t + e.amount, 0);

  const charges = new Map<Id, number>();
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
    charges.set(o.id, (rate ?? 0) * own);
  }
  const full_recovery_rate = base > 0 ? indirect / base : null;
  let recovered = [...charges.values()].reduce((t, c) => t + c, 0);
  if (indirect === 0 && recovered > 0) {
    ctx.warn("no_indirect_costs", "There are no indirect costs, so no product pays its indirect cost rate.");
    recovered = 0;
  }

  const pools = new Map(ctx.data.plan_pools.map((p) => [p.id, p]));
  ctx.entries.splice(0, ctx.entries.length, ...kept);
  for (const e of pooled) {
    const name = pools.get(e.cost_center_id ?? "")?.name ?? "Pool";
    const part = recovered === 0 ? 0 : e.amount / indirect;
    const base = {
      account_id: e.account_id,
      function: e.function,
      stage: "pool" as const,
      pool_id: e.cost_center_id,
      line_name: e.line_name,
    };
    for (const [key, charge] of charges) {
      ctx.book({
        ...base,
        cost_center_type: "offering",
        cost_center_id: key,
        amount: charge * part,
        line_key: `pool:${e.cost_center_id}:${e.line_key}`,
        explanation: `${name}: ${e.explanation}, its part of its indirect cost rate × its MTDC`,
      });
    }
    const left = e.amount - recovered * part;
    ctx.book({
      ...base,
      cost_center_type: "org",
      cost_center_id: null,
      amount: left,
      line_key: `unrecovered:${e.cost_center_id}:${e.line_key}`,
      explanation: `${name}: ${e.explanation}, ${left >= 0 ? "under-recovered" : "over-recovered"} by the indirect cost rates`,
    });
  }
  return { indirect, recovered, full_recovery_rate };
}
