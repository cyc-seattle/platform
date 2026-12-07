import type { Context, Entry } from "./context.ts";
import type { Id } from "./types.ts";

/** Indirect costs never count in an offering's base. Bonuses do (2 CFR 200.430(f)). */
function counts(entry: Entry): boolean {
  return entry.stage !== "pool";
}

/** Sums the entries an offering's base counts, weighting each by `weigh`. */
function sumEntries(ctx: Context, offeringId: Id, weigh: (e: Entry) => number): number {
  ctx.settle();
  let total = 0;
  for (const e of ctx.entries) {
    if (e.cost_center_type !== "offering" || e.cost_center_id !== offeringId || !counts(e)) continue;
    total += e.amount * weigh(e);
  }
  return total;
}

/** Modified total direct costs: an offering's direct costs, less those on accounts excluded from MTDC. */
export function mtdc(ctx: Context, offeringId: Id): number {
  return sumEntries(ctx, offeringId, (e) =>
    ctx.accountType(e.account_id) === "expense" && ctx.includedInMtdc(e.account_id) && !e.excluded_from_mtdc ? 1 : 0,
  );
}

export function revenue(ctx: Context, offeringId: Id): number {
  return sumEntries(ctx, offeringId, (e) => (ctx.accountType(e.account_id) === "revenue" ? 1 : 0));
}

/**
 * Each offering's MTDC, which an amount on a product or program area divides among them by. Null when it has no
 * offerings.
 */
export function spreadWeights(ctx: Context, type: "product" | "program_area", key: Id): Map<Id, number> | null {
  const offerings = ctx.data.plan_offerings.filter((o) =>
    type === "product" ? o.product_id === key : ctx.products.get(o.product_id)?.program_area_id === key,
  );
  if (offerings.length === 0) return null;
  return new Map(offerings.map((o) => [o.id, Math.max(0, mtdc(ctx, o.id))]));
}
