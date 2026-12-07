import type { Context } from "./context.ts";
import { mtdc, revenue } from "./measures.ts";
import {
  count,
  differenceStep,
  formatMoney,
  formatPercent,
  money,
  percent,
  splitTerms,
  sumStep,
  termCents,
  termSteps,
  type Term,
} from "./explain.ts";
import { payrollTaxTerm } from "./payroll.ts";
import { compareTerms, type OfferingTerms } from "./terms.ts";
import type { BonusSummary, Id, PlanBonusOwner, PlanPayrollTax, PlanTerm } from "./types.ts";

interface Base {
  term: PlanTerm | null;
  /** Its offerings' revenue, and anything on its products. */
  revenue: number;
  /** Its direct costs, with scholarships left out, before any bonus. */
  direct: number;
  offeringIds: Id[];
}

/** One offering's share of a bonus, and its payroll taxes. */
interface Share {
  offering: Id;
  bonus: Term;
  taxes: { tax: PlanPayrollTax; term: Term }[];
}

/** A product's part of a bonus base's indirect costs: its rate × (its MTDC + the bonus's MTDC on it). */
interface ProductIndirect {
  name: string;
  rate: number;
  mtdc: number;
  bonus: number;
  cents: number;
}

/**
 * Records each bonus owner's bonus on its products' bonus base in each term, above zero. A term's loss doesn't lower
 * another term's bonus. Offerings in no term, and anything not on an offering, make one more base, for the year.
 * Scholarships never lower a base (cyc-seattle/platform#479). Every base is calculated before any bonus is booked, so
 * one bonus never counts in another's base.
 *
 * The bonus base is revenue − direct costs − indirect costs. A bonus and its payroll tax count in MTDC (2 CFR
 * 200.430(f)), so after indirect costs, a base's indirect costs are each product's rate × (its MTDC + the bonus's MTDC
 * on it), and the bonus is the one amount, to the cent, that's its rate × the base it leaves. A bonus pays for no
 * hours, so no tax by the hour is charged on it. Returns each bonus, by owner and term.
 */
export function bookBonuses(ctx: Context, terms: OfferingTerms, rates: Map<Id, number>): BonusSummary[] {
  ctx.settle();
  const bonuses = ctx.data.plan_bonus_owners.map((owner) => ({ owner, bases: basesOf(ctx, owner, terms) }));
  const taxes = ctx.payrollTaxes.filter((t) => t.wage_share != null);
  const taxAccount = taxes.length > 0 && bonuses.length > 0 ? ctx.costAccount("payroll_tax") : undefined;
  const summaries: BonusSummary[] = [];

  for (const { owner, bases } of bonuses) {
    const area = areaOf(ctx, owner);
    const after = (owner.basis ?? "after_indirect_costs") === "after_indirect_costs" && rates.size > 0;
    for (const base of bases) {
      const weights = weightsOf(ctx, base);
      const sharesOf = (bonus: number) => shares(owner, weights, bonus, taxAccount === undefined ? [] : taxes);
      const indirectOf = (bonus: number): ProductIndirect[] =>
        after ? productIndirect(ctx, base, rates, sharesOf(bonus), owner, taxAccount) : [];
      const bonusBase = (bonus: number) =>
        base.revenue - base.direct - indirectOf(bonus).reduce((t, p) => t + p.cents, 0);
      const bonusOf = (bonus: number) => Math.max(0, bonusTerm(owner, bonusBase(bonus), base.term).cents);
      // The bonus is the fixed point of B = rate × bonus base(B). Starting from 0, each step moves it less.
      let bonus = 0;
      for (let i = 0; i < 20 && weights.size > 0; i++) {
        const next = bonusOf(bonus);
        if (next === bonus) break;
        bonus = next;
      }
      const net = bonusBase(bonus);
      const indirect = indirectOf(bonus);
      if (weights.size === 0 && bonusOf(0) > 0) {
        ctx.warn(
          "bonus_without_offerings",
          `${owner.role_name}'s bonus has no offerings this year. It's left out.`,
          owner.id,
        );
      }
      if (bonus > 0) bookShares(ctx, owner, base, sharesOf(bonus), taxAccount);
      summaries.push({
        bonus_owner_id: owner.id,
        role_name: owner.role_name,
        position_id: owner.position_id ?? null,
        program_area_id: area,
        term_id: base.term?.id ?? null,
        bonus_rate: owner.bonus_rate,
        net_cents: net,
        bonus_cents: bonus,
        bonus_explanation: bonusSteps(owner, base, bonus, net, after ? indirect : null).join("\n"),
      });
    }
  }
  return summaries;
}

/** A base's name in a step, such as "bonus base in Spring". */
const baseLabel = (term: PlanTerm | null) =>
  term === null || term.name == null || term.name === "" ? "bonus base" : `bonus base in ${term.name}`;

/** The bonus on a base: its rate × the base, as a step. */
function bonusTerm(owner: PlanBonusOwner, base: number, term: PlanTerm | null): { cents: number; term: Term } {
  const t: Term = {
    key: `bonus:${owner.id}`,
    formula: { times: [percent(owner.bonus_rate), money(base, baseLabel(term))] },
  };
  return { cents: termCents(t), term: t };
}

/** How a bonus is calculated: its rate × the bonus base, then the base, then its indirect costs. */
function bonusSteps(
  owner: PlanBonusOwner,
  base: Base,
  bonus: number,
  net: number,
  indirect: ProductIndirect[] | null,
): string[] {
  const label = baseLabel(base.term);
  const first =
    net <= 0
      ? [`${formatMoney(0)}: the ${label} is ${formatMoney(net)}`]
      : bonus === 0
        ? [`${formatMoney(0)}: it has no offerings to charge it to`]
        : termSteps(bonusTerm(owner, net, base.term).term, bonus);
  const indirectCents = (indirect ?? []).reduce((t, p) => t + p.cents, 0);
  const steps = [
    ...first,
    differenceStep({ cents: net, label }, { cents: base.revenue, label: "revenue" }, [
      { cents: base.direct, label: "direct costs" },
      ...(indirect === null ? [] : [{ cents: indirectCents, label: "indirect costs" }]),
    ]),
  ];
  if (indirect === null || indirect.length === 0) return steps;
  const product = (p: ProductIndirect, label: string) =>
    `${formatMoney(p.cents)}${label} = ${formatPercent(p.rate)} indirect cost rate × (${formatMoney(p.mtdc)} MTDC + ${formatMoney(p.bonus)} bonus and its payroll tax)`;
  if (indirect.length === 1) return [...steps, product(indirect[0]!, " indirect costs")];
  return [
    ...steps,
    sumStep(
      indirectCents,
      indirect.map((p) => ({ cents: p.cents, label: p.name })),
      "indirect costs",
    ),
    ...indirect.map((p) => product(p, ` ${p.name}`)),
  ];
}

/** An offering's product's indirect cost rate, or undefined with none. */
function offeringRate(ctx: Context, rates: Map<Id, number>, offeringId: Id): number | undefined {
  const product = ctx.offeringsById.get(offeringId)?.product_id;
  return product === undefined ? undefined : rates.get(product);
}

/** How a base's bonus divides among its offerings: by revenue, or evenly when none has any. */
function weightsOf(ctx: Context, base: Base): Map<Id, number> {
  const weights = new Map<Id, number>();
  for (const key of base.offeringIds) {
    const r = revenue(ctx, key);
    if (r > 0) weights.set(key, r);
  }
  if (weights.size === 0) for (const key of base.offeringIds) weights.set(key, 0);
  return weights;
}

/** Each offering's share of a bonus, by revenue with the rounding on the last, and its payroll taxes. */
function shares(owner: PlanBonusOwner, weights: Map<Id, number>, bonus: number, taxes: PlanPayrollTax[]): Share[] {
  const offerings = [...weights.keys()];
  const total = [...weights.values()].reduce((t, w) => t + w, 0);
  const key = `bonus:${owner.id}`;
  const terms =
    offerings.length === 1
      ? [{ key, formula: { times: [money(bonus, "bonus")] }, note: `the whole bonus of ${owner.role_name}` }]
      : splitTerms(
          bonus,
          offerings.map((o) => ({
            key,
            formula:
              total > 0
                ? { times: [money(bonus, "bonus"), money(weights.get(o)!, "revenue")], per: [money(total, "revenue")] }
                : { times: [money(bonus, "bonus")], per: [count(offerings.length, "offerings")] },
          })),
        );
  return offerings.map((offering, i) => {
    const share = termCents(terms[i]!);
    return {
      offering,
      bonus: terms[i]!,
      taxes: taxes.map((tax) => ({
        tax,
        term: { ...payrollTaxTerm(tax, share, 0, "bonus"), key: `bonus_payroll_tax:${owner.id}:${tax.id}` },
      })),
    };
  });
}

/** A base's indirect costs, for each product: its rate × (its MTDC + the bonus's MTDC on its offerings). */
function productIndirect(
  ctx: Context,
  base: Base,
  rates: Map<Id, number>,
  bonusShares: Share[],
  owner: PlanBonusOwner,
  taxAccount: Id | undefined,
): ProductIndirect[] {
  const byProduct = new Map<Id, { mtdc: number; bonus: number }>();
  for (const key of base.offeringIds) {
    const product = ctx.offeringsById.get(key)?.product_id;
    if (product === undefined || offeringRate(ctx, rates, key) === undefined) continue;
    const p = byProduct.get(product) ?? { mtdc: 0, bonus: 0 };
    p.mtdc += Math.max(0, mtdc(ctx, key));
    const share = bonusShares.find((s) => s.offering === key);
    if (share !== undefined) {
      if (ctx.includedInMtdc(owner.account_id)) p.bonus += termCents(share.bonus);
      if (taxAccount !== undefined && ctx.includedInMtdc(taxAccount))
        for (const t of share.taxes) p.bonus += termCents(t.term);
    }
    byProduct.set(product, p);
  }
  return [...byProduct].map(([product, p]) => {
    const rate = rates.get(product)!;
    const term: Term = {
      key: "indirect",
      formula: { times: [percent(rate), { kind: "sum", parts: [money(p.mtdc), money(p.bonus)] }] },
    };
    return { name: ctx.products.get(product)?.name ?? product, rate, ...p, cents: termCents(term) };
  });
}

/** Books one term's bonus on its offerings, with its payroll taxes. */
function bookShares(ctx: Context, owner: PlanBonusOwner, base: Base, list: Share[], taxAccount: Id | undefined): void {
  if (!base.offeringIds.some((key) => revenue(ctx, key) > 0)) {
    // Its net came from elsewhere, such as revenue booked on a product, so its offerings share it evenly.
    ctx.warn(
      "bonus_without_revenue",
      `${owner.role_name}'s offerings have no revenue, so its bonus is split evenly.`,
      owner.id,
    );
  }
  for (const share of list) {
    ctx.book({
      cost_center_type: "offering",
      cost_center_id: share.offering,
      account_id: owner.account_id,
      function: ctx.functionFor(owner.account_id, null, "offering"),
      line_key: `bonus:${owner.id}`,
      line_name: `Bonus: ${owner.role_name}`,
      terms: [share.bonus],
      stage: "bonus",
    });
    if (taxAccount === undefined) continue;
    for (const { tax, term } of share.taxes) {
      ctx.book({
        cost_center_type: "offering",
        cost_center_id: share.offering,
        account_id: taxAccount,
        function: ctx.functionFor(owner.account_id, null, "offering"),
        line_key: `bonus_payroll_tax:${owner.id}:${tax.id}`,
        line_name: `${tax.name} on bonus: ${owner.role_name}`,
        terms: [term],
        stage: "bonus",
      });
    }
  }
  ctx.settle();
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
function basesOf(ctx: Context, owner: PlanBonusOwner, terms: OfferingTerms): Base[] {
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
    const base = bases.get(term?.id ?? null) ?? { term, revenue: 0, direct: 0, offeringIds: [] };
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
    if (type === "revenue") baseFor(term).revenue += e.amount;
    else if (type === "expense") baseFor(term).direct += e.amount;
  }
  if (owner.term_id == null) return [...bases.values()].sort((a, b) => compareTerms(a.term, b.term));
  const term = (ctx.data.plan_terms ?? []).find((t) => t.id === owner.term_id);
  if (term === undefined) {
    ctx.warn("unknown_bonus_term", `${owner.role_name}'s bonus term isn't in the plan, so it isn't paid.`, owner.id);
    return [];
  }
  return [baseFor(term)];
}
