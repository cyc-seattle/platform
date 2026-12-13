import { AROUND } from "./activities.ts";
import type { Context } from "./context.ts";
import { count, money, percent, type Formula } from "./explain.ts";
import type { ComputedActivity, How } from "./types.ts";
import { atRate, percentOf } from "./values.ts";

/**
 * Counts each offering's days, the dates it has an activity other than travel, setup or clean up, and its activity
 * minutes, start to end, in those activities and in the ones its blocks' offerings share.
 */
export function countDays(ctx: Context, activities: ComputedActivity[]): void {
  const dates = new Map<string, Set<string>>();
  const blocks = new Map<string, Set<string>>();
  for (const a of activities) {
    if (a.offering_id === null) continue;
    if (a.block_id !== null) blocks.set(a.block_id, (blocks.get(a.block_id) ?? new Set()).add(a.offering_id));
    if (AROUND.has(a.kind)) continue;
    dates.set(a.offering_id, (dates.get(a.offering_id) ?? new Set()).add(a.date));
  }
  for (const [key, set] of dates) ctx.days.set(key, set.size);
  for (const a of activities) {
    if (AROUND.has(a.kind) || a.paid_minutes === 0) continue;
    const offerings = a.offering_id !== null ? [a.offering_id] : [...(blocks.get(a.block_id ?? "") ?? [])];
    for (const key of offerings) ctx.activityMinutes.set(key, (ctx.activityMinutes.get(key) ?? 0) + a.paid_minutes);
  }
}

/**
 * Records each offering's revenue, its fee or price × its target enrollment, with its COGS and the Operations
 * Plan's charges on revenue. A charge on a revenue account adds revenue; on an expense account, a cost.
 */
export function bookRevenue(ctx: Context): void {
  for (const offering of ctx.data.plan_offerings) {
    const product = ctx.products.get(offering.product_id);
    if (product === undefined) {
      ctx.warn("unknown_product", `Offering ${offering.id}'s product doesn't exist.`, offering.id);
      continue;
    }
    const enrollment = ctx.enrollment.get(offering.id) ?? 0;
    const price = offering.price_cents ?? 0;
    const total = price * enrollment;
    if (total === 0) continue;
    const revenueAccount = ctx.revenueAccount(product);
    if (revenueAccount == null) {
      ctx.warn("no_revenue_account", `${product.name}'s revenue is left out.`, product.id);
      continue;
    }
    const book = (account: string, line: string, name: string, formula: Formula, how: How): void =>
      ctx.book({
        cost_center_type: "offering",
        cost_center_id: offering.id,
        account_id: account,
        function: ctx.functionFor(account, null, "offering"),
        line_key: `${line}:${offering.id}`,
        line_kind: line,
        line_name: name,
        terms: [{ key: line, formula, how }],
      });

    // A program's offering has a fee, and anything else a price (cyc-seattle/platform#478).
    const fee = product.kind === "program" ? "fee" : "price";
    book(
      revenueAccount,
      "revenue",
      "Revenue",
      { times: [money(price, fee), count(enrollment, "target enrollment")] },
      atRate(enrollment, "enrollments", price),
    );
    const revenue = money(total, "revenue");
    if (offering.cogs_rate != null && offering.cogs_rate > 0) {
      const cogs = ctx.costAccount("cogs");
      if (cogs !== undefined)
        book(
          cogs,
          "cogs",
          "Cost of goods sold",
          { times: [percent(offering.cogs_rate), revenue] },
          percentOf(offering.cogs_rate, total, "revenue"),
        );
    }
    for (const charge of ctx.data.plan_revenue_charges) {
      if (!(charge.product_kinds ?? []).includes(product.kind)) continue;
      book(
        charge.account_id,
        `charge:${charge.id}`,
        charge.name,
        { times: [percent(charge.rate), revenue] },
        percentOf(charge.rate, total, "revenue"),
      );
    }
  }
}
