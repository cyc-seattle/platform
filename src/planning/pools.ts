import { addSharedCost, entryHow, type Context, type Entry } from "./context.ts";
import { money, share, splitTerms, termCents, type Term } from "./explain.ts";
import { mtdc } from "./measures.ts";
import type { Id } from "./types.ts";
import { settledAt, shareOf as shareHow } from "./values.ts";

/** The year's indirect costs, and how they're allocated. */
export interface IndirectCosts {
  /** Everything in every pool. */
  indirect: number;
  /** What the program offerings take. All of it, unless no program has any MTDC. */
  allocated: number;
  /** Every program offering's MTDC. */
  base: number;
  /** The year's indirect cost rate: indirect costs ÷ every program offering's MTDC. Null with no MTDC. */
  rate: number | null;
  /** Each program offering's indirect costs, and how they're calculated: null when it takes none. */
  charges: Map<Id, { cents: number; term: Term | null }>;
  /** Each program offering's MTDC above zero, which its share is by. */
  mtdc: Map<Id, number>;
}

/**
 * Allocates the indirect costs to the program offerings by their share of MTDC. Every other product takes none
 * (cyc-seattle/platform#242). Each offering's share is split over the pools' lines, keeping each line's account and
 * function, so that both each offering's share and each line add up exactly. With no program MTDC, the indirect costs
 * stay on the organization.
 */
export function allocateIndirectCosts(ctx: Context): IndirectCosts {
  ctx.settle();
  const pooled: Entry[] = [];
  const kept: Entry[] = [];
  for (const e of ctx.entries) (e.cost_center_type === "pool" ? pooled : kept).push(e);
  const indirect = pooled.reduce((t, e) => t + e.amount, 0);

  const own = new Map<Id, number>();
  const charges = new Map<Id, { cents: number; term: Term | null }>();
  for (const o of ctx.data.plan_offerings) {
    if (ctx.products.get(o.product_id)?.kind !== "program") continue;
    const m = Math.max(0, mtdc(ctx, o.id));
    if (m > 0) own.set(o.id, m);
    charges.set(o.id, { cents: 0, term: null });
  }
  const base = [...own.values()].reduce((t, m) => t + m, 0);
  const rate = base > 0 ? indirect / base : null;
  if (pooled.length === 0) return { indirect, allocated: 0, base, rate, charges, mtdc: own };

  ctx.entries.splice(0, ctx.entries.length, ...kept);
  const base_ = (e: Entry) => ({
    account_id: e.account_id,
    function: e.function,
    stage: "pool" as const,
    pool_id: e.cost_center_id,
    line_name: e.line_name,
  });
  if (base === 0) {
    if (indirect !== 0) {
      ctx.warn("no_program_mtdc", "No program has any MTDC, so the indirect costs stay with the organization.");
    }
    for (const e of pooled) {
      ctx.book({
        ...base_(e),
        cost_center_type: "org",
        cost_center_id: null,
        line_key: `unallocated:${e.cost_center_id}:${e.line_key}`,
        terms: [
          {
            key: `unallocated:${e.cost_center_id}:${e.line_key}`,
            formula: { times: [money(e.amount, e.line_name)] },
            how: entryHow(e),
          },
        ],
      });
    }
    ctx.settle();
    return { indirect, allocated: 0, base, rate, charges, mtdc: own };
  }

  const offerings = [...own.keys()];
  const shareOf = (key: string, amount: number, label: string) =>
    offerings.map((o): Term => ({
      key,
      formula: { times: [money(amount, label), money(own.get(o)!, "MTDC")], per: [money(base, "programs' MTDC")] },
    }));
  // A pool line names the offering's MTDC share, which its P&L states once (cyc-seattle/platform#552).
  const lineShare = (key: string, e: Entry, whole: number) =>
    offerings.map((o): Term => ({
      key,
      formula: { times: [money(e.amount, e.line_name), share(own.get(o)!, base, "MTDC share")] },
      how: shareHow({ shared_cost_index: whole }, ctx.sharedCosts[whole]!.how, e.amount, own.get(o)!, base),
    }));
  const totals = splitTerms(indirect, shareOf("indirect", indirect, "indirect costs"));
  offerings.forEach((o, i) => charges.set(o, { cents: termCents(totals[i]!), term: totals[i]! }));

  // Each line but the last is split over the offerings, so it adds up. The last takes what's left of each offering's
  // share, so each offering's lines add up to its share too.
  const booked = offerings.map(() => 0);
  pooled.forEach((e, line) => {
    const key = `pool:${e.cost_center_id}:${e.line_key}`;
    const whole = addSharedCost(ctx, {
      name: e.line_name,
      amount_cents: e.amount,
      how: settledAt(entryHow(e), e.amount),
      split_by: "mtdc",
      split_total: base,
      cost_center_type: "pool",
      cost_center_id: e.cost_center_id,
    });
    const terms =
      line < pooled.length - 1
        ? splitTerms(e.amount, lineShare(key, e, whole))
        : lineShare(key, e, whole).map((t, i) => {
            const rest = charges.get(offerings[i]!)!.cents - booked[i]!;
            return { ...t, rounding: rest - termCents(t) };
          });
    terms.forEach((term, i) => {
      booked[i] = booked[i]! + termCents(term);
      ctx.book({
        ...base_(e),
        cost_center_type: "offering",
        cost_center_id: offerings[i]!,
        line_key: key,
        terms: [term],
      });
    });
  });
  ctx.settle();
  return { indirect, allocated: indirect, base, rate, charges, mtdc: own };
}
