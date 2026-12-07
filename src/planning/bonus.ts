import type { Context } from "./context.ts";
import { mtdc, revenue } from "./measures.ts";
import { payrollTaxBasis } from "./payroll.ts";
import { compareTerms, type OfferingTerms } from "./terms.ts";
import type { BonusSummary, Id, PlanBonusOwner, PlanPayrollTax, PlanTerm } from "./types.ts";

interface Base {
  term: PlanTerm | null;
  /** Revenue less direct costs, with scholarships left out, and less indirect costs on the MTDC before any bonus. */
  net: number;
  offeringIds: Id[];
}

/**
 * Records each bonus owner's bonus on its products' net in each term, above zero, after indirect costs or before
 * them. A term's loss doesn't lower another term's bonus. Offerings in no term, and anything not on an offering,
 * make one more base, for the year. Scholarships never lower a base (cyc-seattle/platform#479). Every base is
 * calculated before any bonus is booked, so one bonus never counts in another's base.
 *
 * A bonus and its payroll tax count in MTDC (2 CFR 200.430(f)), so a bonus after indirect costs carries its own: with
 * b its rate, N its base and k the indirect cost rate on each dollar of it, B = b × (N − k × B), so B = b × N ÷ (1 +
 * b × k). k is its offerings' rates, weighted as the bonus is divided among them, by revenue, × 1 plus the share of
 * wages the payroll taxes take. A bonus pays for no hours, so no tax by the hour is charged on it.
 * Returns each bonus, by owner and term.
 */
export function bookBonuses(ctx: Context, terms: OfferingTerms, rates: Map<Id, number>): BonusSummary[] {
  const bonuses = ctx.data.plan_bonus_owners.map((owner) => ({ owner, bases: basesOf(ctx, owner, terms, rates) }));
  const taxes = ctx.payrollTaxes.filter((t) => t.wage_share != null);
  const taxAccount = taxes.length > 0 && bonuses.length > 0 ? ctx.costAccount("payroll_tax") : undefined;
  const taxShare =
    taxAccount === undefined || !ctx.includedInMtdc(taxAccount)
      ? 0
      : taxes.reduce((t, x) => t + (x.wage_share ?? 0), 0);
  const summaries: BonusSummary[] = [];

  for (const { owner, bases } of bonuses) {
    const area = areaOf(ctx, owner);
    const after = (owner.basis ?? "after_indirect_costs") === "after_indirect_costs";
    const inMtdc = (ctx.includedInMtdc(owner.account_id) ? 1 : 0) + taxShare;
    for (const base of bases) {
      const weights = weightsOf(ctx, base);
      const total = [...weights.values()].reduce((t, w) => t + w, 0);
      const rate =
        total === 0 ? 0 : [...weights].reduce((t, [key, w]) => t + (w / total) * offeringRate(ctx, rates, key), 0);
      const k = after ? rate * inMtdc : 0;
      const bonus = base.net > 0 ? (owner.bonus_rate * base.net) / (1 + owner.bonus_rate * k) : 0;
      const booked = bonus === 0 ? 0 : bookBonus(ctx, owner, base, bonus, weights, taxes, taxAccount);
      summaries.push({
        bonus_owner_id: owner.id,
        role_name: owner.role_name,
        position_id: owner.position_id ?? null,
        program_area_id: area,
        term_id: base.term?.id ?? null,
        bonus_rate: owner.bonus_rate,
        net_cents: Math.round(base.net - k * bonus),
        bonus_cents: Math.round(booked),
      });
    }
  }
  return summaries;
}

/** An offering's product's indirect cost rate, or 0 with none. */
function offeringRate(ctx: Context, rates: Map<Id, number>, offeringId: Id): number {
  const product = ctx.offeringsById.get(offeringId)?.product_id;
  return product === undefined ? 0 : (rates.get(product) ?? 0);
}

/** How a base's bonus divides among its offerings: by revenue, or evenly when none has any. */
function weightsOf(ctx: Context, base: Base): Map<Id, number> {
  const weights = new Map<Id, number>();
  for (const key of base.offeringIds) {
    const r = revenue(ctx, key);
    if (r > 0) weights.set(key, r);
  }
  if (weights.size === 0) for (const key of base.offeringIds) weights.set(key, 1);
  return weights;
}

/** Books one term's bonus on its offerings, by `weights`. Returns what it booked. */
function bookBonus(
  ctx: Context,
  owner: PlanBonusOwner,
  base: Base,
  bonus: number,
  weights: Map<Id, number>,
  taxes: PlanPayrollTax[],
  taxAccount: Id | undefined,
): number {
  if (weights.size === 0) {
    ctx.warn(
      "bonus_without_offerings",
      `${owner.role_name}'s bonus has no offerings this year. It's left out.`,
      owner.id,
    );
    return 0;
  }
  if (!base.offeringIds.some((key) => revenue(ctx, key) > 0)) {
    // Its net came from elsewhere, such as revenue booked on a product, so its offerings share it evenly.
    ctx.warn(
      "bonus_without_revenue",
      `${owner.role_name}'s offerings have no revenue, so its bonus is split evenly.`,
      owner.id,
    );
  }
  const total = [...weights.values()].reduce((t, w) => t + w, 0);
  for (const [key, w] of weights) {
    const amount = (bonus * w) / total;
    ctx.book({
      cost_center_type: "offering",
      cost_center_id: key,
      account_id: owner.account_id,
      function: ctx.functionFor(owner.account_id, null, "offering"),
      amount,
      line_key: `bonus:${owner.id}`,
      line_name: `Bonus: ${owner.role_name}`,
      explanation: `${owner.role_name}: ${owner.bonus_rate} × net of its products ${base.term === null ? "in no term" : `in ${base.term.name}`}`,
      stage: "bonus",
    });
    if (taxAccount === undefined) continue;
    for (const tax of taxes) {
      ctx.book({
        cost_center_type: "offering",
        cost_center_id: key,
        account_id: taxAccount,
        function: ctx.functionFor(owner.account_id, null, "offering"),
        amount: amount * (tax.wage_share ?? 0),
        line_key: `bonus_payroll_tax:${owner.id}:${tax.id}`,
        line_name: `${tax.name} on bonus: ${owner.role_name}`,
        explanation: `${payrollTaxBasis(tax)} on ${owner.role_name}'s bonus`,
        stage: "bonus",
      });
    }
  }
  return bonus;
}

/** The program area of all the owner's products, or null when they're in more than one or none. */
function areaOf(ctx: Context, owner: PlanBonusOwner): Id | null {
  const areas = new Set(
    ctx.data.plan_bonus_owner_products
      .filter((row) => row.bonus_owner_id === owner.id)
      .map((row) => ctx.products.get(row.product_id)?.program_area_id ?? null),
  );
  return areas.size === 1 ? ([...areas][0] ?? null) : null;
}

/**
 * The owner's products' net in each term they have an offering in, with those offerings, in term
 * order and then no term. An owner with a `term_id` has only that term's. An area plan's bonus
 * counts only that area's products, and warns about any other.
 */
function basesOf(ctx: Context, owner: PlanBonusOwner, terms: OfferingTerms, rates: Map<Id, number>): Base[] {
  const plan = ctx.planOf.get(owner.plan_id);
  const products = new Set<Id>();
  for (const row of ctx.data.plan_bonus_owner_products) {
    if (row.bonus_owner_id !== owner.id) continue;
    const product = ctx.products.get(row.product_id);
    if (plan?.kind === "program_area" && product?.program_area_id !== plan.program_area_id) {
      ctx.warn(
        "bonus_outside_area",
        `${owner.role_name}'s bonus names ${product?.name ?? row.product_id}, from another area. It's left out.`,
        owner.id,
      );
      continue;
    }
    products.add(row.product_id);
  }

  const bases = new Map<Id | null, Base>();
  const baseFor = (term: PlanTerm | null): Base => {
    const base = bases.get(term?.id ?? null) ?? { term, net: 0, offeringIds: [] };
    bases.set(term?.id ?? null, base);
    return base;
  };
  const owned = new Set<Id>();
  for (const o of ctx.data.plan_offerings) {
    if (!products.has(o.product_id)) continue;
    owned.add(o.id);
    baseFor(terms.get(o.id) ?? null).offeringIds.push(o.id);
  }
  for (const e of ctx.entries) {
    if (e.stage !== "direct" || e.cost_center_id == null || ctx.isScholarship(e.account_id)) continue;
    let term: PlanTerm | null;
    if (e.cost_center_type === "offering" && owned.has(e.cost_center_id)) {
      term = terms.get(e.cost_center_id) ?? null;
    } else if (e.cost_center_type === "product" && products.has(e.cost_center_id)) {
      term = null;
    } else continue;
    const type = ctx.accountType(e.account_id);
    if (type === "revenue") baseFor(term).net += e.amount;
    else if (type === "expense") baseFor(term).net -= e.amount;
  }
  if ((owner.basis ?? "after_indirect_costs") === "after_indirect_costs") {
    for (const base of bases.values()) {
      for (const key of base.offeringIds) base.net -= offeringRate(ctx, rates, key) * Math.max(0, mtdc(ctx, key));
    }
  }
  if (owner.term_id == null) return [...bases.values()].sort((a, b) => compareTerms(a.term, b.term));
  const term = (ctx.data.plan_terms ?? []).find((t) => t.id === owner.term_id);
  if (term === undefined) {
    ctx.warn("unknown_bonus_term", `${owner.role_name}'s bonus term isn't in the plan, so it isn't paid.`, owner.id);
    return [];
  }
  return [baseFor(term)];
}
