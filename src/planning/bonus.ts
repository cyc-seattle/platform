import type { Context, Entry } from "./context.ts";
import { mtdc, revenue } from "./measures.ts";
import {
  count,
  differenceStep,
  formatFormula,
  formatMoney,
  money,
  percent,
  splitTerms,
  sumStep,
  termCents,
  termSteps,
  type Formula,
  type Term,
} from "./explain.ts";
import { payrollTax, payrollTaxTerm } from "./payroll.ts";
import { compareTerms, type OfferingTerms } from "./terms.ts";
import type { BonusSummary, Id, PlanBonusOwner, PlanBonusOwnerProduct, PlanPayrollTax, PlanTerm } from "./types.ts";

interface Base {
  term: PlanTerm | null;
  /** Each of its programs, in the order the owner names them. */
  programs: Program[];
  offeringIds: Id[];
}

/** One program's part of a base, and the rates the owner earns on it. */
interface Program {
  product: Id;
  name: string;
  bonus_rate: number;
  shared_cost_rate: number;
  /** Its offerings' revenue, and anything on its product. */
  revenue: number;
  /** Its direct costs, with scholarships left out, before any bonus. */
  direct: number;
  /** Its offerings' MTDC, before any bonus. */
  mtdc: number;
}

/** One offering's share of a bonus, and its payroll taxes. */
interface Share {
  offering: Id;
  bonus: Term;
  taxes: { tax: PlanPayrollTax; term: Term }[];
}

/**
 * Records each bonus owner's bonus in each term its programs have an offering in, above zero. A term's loss doesn't
 * lower another term's bonus. Offerings in no term, and anything not on an offering, make one more base, for the year.
 *
 * Each program's bonus base is revenue − direct costs − its shared cost rate × its MTDC, and the owner earns its bonus
 * rate on it. The shared cost rate is set, so no other program's year moves the base. Scholarships never lower it
 * (cyc-seattle/platform#479), nor does the salary of the position the bonus pays, or its taxes. Every base is
 * calculated before any bonus is booked, so no bonus counts in one. A bonus pays for no hours, so no tax by the hour is
 * charged on it. Returns each bonus, by owner and term.
 */
export function bookBonuses(ctx: Context, terms: OfferingTerms): BonusSummary[] {
  ctx.settle();
  const bonuses = ctx.data.plan_bonus_owners.map((owner) => ({ owner, bases: basesOf(ctx, owner, terms) }));
  const taxes = ctx.payrollTaxes.filter((t) => t.wage_share != null);
  const taxAccount = taxes.length > 0 && bonuses.length > 0 ? ctx.costAccount("payroll_tax") : undefined;
  const summaries: BonusSummary[] = [];

  for (const { owner, bases } of bonuses) {
    const area = areaOf(ctx, owner);
    for (const base of bases) {
      const parts = base.programs.map((p) => bonusTerm(p, base.term));
      const whole = wholeTerm(base);
      const sum = whole === undefined ? parts.reduce((t, p) => t + termCents(p), 0) : termCents(whole);
      const offerings = base.offeringIds.length > 0;
      const bonus = offerings ? Math.max(0, sum) : 0;
      if (!offerings && sum > 0) {
        ctx.warn(
          "bonus_without_offerings",
          `${owner.role_name}'s bonus has no offerings this year. It's left out.`,
          owner.id,
        );
      }
      if (bonus > 0) {
        const detail =
          whole !== undefined
            ? termSteps(whole)
            : parts.length === 1
              ? termSteps(parts[0]!)
              : [
                  sumStep(
                    sum,
                    base.programs.map((p, i) => ({ cents: termCents(parts[i]!), label: p.name })),
                  ),
                ];
        const list = shares(ctx, owner, base, bonus, detail, taxAccount === undefined ? [] : taxes);
        bookShares(ctx, owner, list, taxAccount);
      }
      const rates = new Set(base.programs.map((p) => p.bonus_rate));
      summaries.push({
        bonus_owner_id: owner.id,
        role_name: owner.role_name,
        position_id: owner.position_id ?? null,
        program_area_id: area,
        term_id: base.term?.id ?? null,
        bonus_rate: rates.size === 1 ? [...rates][0]! : null,
        net_cents: base.programs.reduce((t, p) => t + baseCents(p), 0),
        bonus_cents: bonus,
        bonus_explanation: bonusSteps(base, parts, whole, sum, offerings).join("\n"),
      });
    }
  }
  return summaries;
}

/** A base's name in a step, such as "bonus base in Spring". */
const baseLabel = (term: PlanTerm | null) =>
  term === null || term.name == null || term.name === "" ? "bonus base" : `bonus base in ${term.name}`;

/** A program's shared costs: its shared cost rate × its MTDC. */
const sharedTerm = (p: Program): Term => ({
  key: "shared",
  formula: { times: [percent(p.shared_cost_rate, "shared cost rate"), money(p.mtdc, "MTDC")] },
});

/** A program's bonus base: revenue − direct costs − shared costs. */
const baseCents = (p: Program) => p.revenue - p.direct - termCents(sharedTerm(p));

/** A program's part of a bonus: its bonus rate × its bonus base. */
function bonusTerm(p: Program, term: PlanTerm | null): Term {
  return {
    key: "bonus",
    formula: { times: [percent(p.bonus_rate), money(baseCents(p), `${p.name} ${baseLabel(term)}`)] },
  };
}

/**
 * A bonus with more than one program, all at one bonus rate: the rate × their bonus bases' sum, rounded once, so the
 * bonus reads as one step. Undefined otherwise, when each program's part is rounded on its own.
 */
function wholeTerm(base: Base): Term | undefined {
  const rates = new Set(base.programs.map((p) => p.bonus_rate));
  if (base.programs.length < 2 || rates.size !== 1) return undefined;
  const total = base.programs.reduce((t, p) => t + baseCents(p), 0);
  return { key: "bonus", formula: { times: [percent([...rates][0]!), money(total, baseLabel(base.term))] } };
}

/** How a bonus is calculated: each program's part, its bonus rate × its bonus base, then the base's parts. */
function bonusSteps(base: Base, parts: Term[], whole: Term | undefined, sum: number, offerings: boolean): string[] {
  if (base.programs.length === 0) return [`${formatMoney(0)}: it has no offerings to charge it to`];
  const label = baseLabel(base.term);
  const one = base.programs.length === 1 ? base.programs[0]! : undefined;
  const steps: string[] = [];
  const total = base.programs.reduce((t, p) => t + baseCents(p), 0);
  if (sum <= 0) {
    steps.push(
      one !== undefined
        ? `${formatMoney(0)}: the ${one.name} ${label} is ${formatMoney(baseCents(one))}`
        : whole !== undefined
          ? `${formatMoney(0)}: the ${label} is ${formatMoney(total)}`
          : `${formatMoney(0)}: its programs' parts come to ${formatMoney(sum)}`,
    );
  } else if (!offerings) steps.push(`${formatMoney(0)}: it has no offerings to charge it to`);
  if (whole !== undefined) {
    if (steps.length === 0) steps.push(...termSteps(whole));
    steps.push(
      sumStep(
        total,
        base.programs.map((p) => ({ cents: baseCents(p), label: `${p.name} ${label}` })),
        label,
      ),
    );
  } else if (one === undefined) {
    steps.push(
      sumStep(
        sum,
        base.programs.map((p, i) => ({ cents: termCents(parts[i]!), label: p.name })),
      ),
    );
  }
  base.programs.forEach((p, i) => {
    if (whole === undefined && (one === undefined || steps.length === 0)) steps.push(...termSteps(parts[i]!));
    const shared = termCents(sharedTerm(p));
    steps.push(
      differenceStep({ cents: baseCents(p), label: `${p.name} ${label}` }, { cents: p.revenue, label: "revenue" }, [
        { cents: p.direct, label: "direct costs" },
        ...(p.shared_cost_rate === 0 ? [] : [{ cents: shared, label: "shared costs" }]),
      ]),
    );
    if (p.shared_cost_rate !== 0) {
      steps.push(`${formatMoney(shared)} ${p.name} shared costs = ${formatFormula(sharedTerm(p).formula)}`);
    }
  });
  return steps;
}

/**
 * Each offering's share of a bonus, with the rounding on the last, and its payroll taxes. The programs with a bonus
 * base above zero carry it, by their bases, as SailOps charges it; a program that lowered the bonus carries none.
 * Within a program, its offerings carry its share by revenue, or evenly when none has any. When no such program has an
 * offering here, the base's offerings carry it by revenue.
 */
function shares(
  ctx: Context,
  owner: PlanBonusOwner,
  base: Base,
  bonus: number,
  detail: string[],
  taxes: PlanPayrollTax[],
): Share[] {
  const label = baseLabel(base.term);
  const offeringsOf = (p: Program) =>
    base.offeringIds.filter((o) => ctx.offeringsById.get(o)?.product_id === p.product);
  const carrying = base.programs.filter((p) => baseCents(p) > 0 && offeringsOf(p).length > 0);
  const groups =
    carrying.length > 0
      ? carrying.map((p) => ({ program: p, offerings: offeringsOf(p) }))
      : [{ program: undefined, offerings: base.offeringIds }];
  const bases = carrying.reduce((t, p) => t + baseCents(p), 0);
  const key = `bonus:${owner.id}`;
  const parts: { offering: Id; formula: Formula }[] = [];
  for (const { program, offerings } of groups) {
    const formula = (): Formula => ({ times: [money(bonus, "bonus")], per: [] });
    const byBase = (f: Formula) => {
      if (program === undefined || groups.length === 1) return f;
      f.times.push(money(baseCents(program), `${program.name} ${label}`));
      f.per!.push(money(bases, "bonus bases above zero"));
      return f;
    };
    const earning = offerings.filter((o) => revenue(ctx, o) > 0);
    if (offerings.length === 1) parts.push({ offering: offerings[0]!, formula: byBase(formula()) });
    else if (earning.length > 0) {
      const total = earning.reduce((t, o) => t + revenue(ctx, o), 0);
      for (const o of earning) {
        const f = byBase(formula());
        f.times.push(money(revenue(ctx, o), "revenue"));
        f.per!.push(money(total, "revenue"));
        parts.push({ offering: o, formula: f });
      }
    } else {
      // Its net came from elsewhere, such as revenue booked on a product, so its offerings share it evenly.
      ctx.warn(
        "bonus_without_revenue",
        `${owner.role_name}'s offerings have no revenue, so its bonus is split evenly.`,
        owner.id,
      );
      for (const o of offerings) {
        const f = byBase(formula());
        f.per!.push(count(offerings.length, "offerings"));
        parts.push({ offering: o, formula: f });
      }
    }
  }
  const terms: Term[] =
    parts.length === 1
      ? [{ key, formula: { times: [money(bonus, "bonus")] }, note: `the whole bonus of ${owner.role_name}`, detail }]
      : splitTerms(
          bonus,
          parts.map((p) => ({ key, formula: p.formula, detail })),
        );
  return parts.map(({ offering }, i) => {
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

/** Books one term's bonus on its offerings, with its payroll taxes. */
function bookShares(ctx: Context, owner: PlanBonusOwner, list: Share[], taxAccount: Id | undefined): void {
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

const isOwnSalary = (e: Entry, position: Id | null) =>
  position !== null && e.wages && e.line_key.startsWith(`salary:${position}:`);

/**
 * The bonus's own position's salary on each offering, and the payroll taxes on it, which its bonus base leaves out, so
 * a bonus doesn't pay for its own salary.
 */
function ownSalaryOn(ctx: Context, position: Id | null): Map<Id, { cents: number; taxes: number }> {
  const pay = new Map<Id, { cents: number; taxes: number }>();
  if (position === null) return pay;
  for (const e of ctx.entries) {
    if (e.stage !== "direct" || e.cost_center_type !== "offering" || e.cost_center_id == null) continue;
    if (!isOwnSalary(e, position)) continue;
    // Whole cents, as the tax lines are booked, so a bonus base never carries a fraction of a cent.
    const taxes = ctx.payrollTaxes.reduce((t, tax) => t + Math.round(payrollTax(tax, e.amount, e.paid_hours)), 0);
    const sum = pay.get(e.cost_center_id) ?? { cents: 0, taxes: 0 };
    sum.taxes += taxes;
    sum.cents += e.amount + taxes;
    pay.set(e.cost_center_id, sum);
  }
  return pay;
}

/**
 * Each term the owner's programs have an offering in, with each program's revenue, direct costs and MTDC there, in
 * term order and then no term. An owner with a `term_id` has only that term's. An area plan's bonus counts only that
 * area's programs, and warns about any other.
 */
function basesOf(ctx: Context, owner: PlanBonusOwner, terms: OfferingTerms): Base[] {
  const plan = ctx.planOf.get(owner.plan_id);
  const rows = new Map<Id, PlanBonusOwnerProduct>();
  for (const row of ctx.data.plan_bonus_owner_products) {
    if (row.bonus_owner_id !== owner.id) continue;
    const product = ctx.products.get(row.product_id);
    const name = product?.name ?? row.product_id;
    if (plan?.kind === "program_area" && product?.program_area_id !== plan.program_area_id) {
      ctx.warn(
        "bonus_outside_area",
        `${owner.role_name}'s bonus names ${name}, from another area. It's left out.`,
        owner.id,
      );
      continue;
    }
    if (rows.has(row.product_id)) {
      ctx.warn("bonus_program_twice", `${owner.role_name}'s bonus names ${name} twice. Only the first counts.`, row.id);
      continue;
    }
    rows.set(row.product_id, row);
  }
  const order = [...rows.keys()];

  const bases = new Map<Id | null, Base & { byProduct: Map<Id, Program> }>();
  const programOf = (term: PlanTerm | null, product: Id): Program => {
    const base = bases.get(term?.id ?? null) ?? { term, programs: [], offeringIds: [], byProduct: new Map() };
    bases.set(term?.id ?? null, base);
    let program = base.byProduct.get(product);
    if (program === undefined) {
      const row = rows.get(product)!;
      program = {
        product,
        name: ctx.products.get(product)?.name ?? product,
        bonus_rate: row.bonus_rate,
        shared_cost_rate: row.shared_cost_rate,
        revenue: 0,
        direct: 0,
        mtdc: 0,
      };
      base.byProduct.set(product, program);
    }
    return program;
  };
  const ownPay = ownSalaryOn(ctx, owner.position_id ?? null);
  const owned = new Map<Id, Id>();
  for (const o of ctx.data.plan_offerings) {
    if (!rows.has(o.product_id)) continue;
    owned.set(o.id, o.product_id);
    const term = terms.get(o.id) ?? null;
    programOf(term, o.product_id).mtdc += Math.max(0, mtdc(ctx, o.id) - (ownPay.get(o.id)?.cents ?? 0));
    bases.get(term?.id ?? null)!.offeringIds.push(o.id);
  }
  for (const e of ctx.entries) {
    if (e.stage !== "direct" || e.cost_center_id == null || ctx.isScholarship(e.account_id)) continue;
    if (isOwnSalary(e, owner.position_id ?? null)) continue;
    let program: Program;
    if (e.cost_center_type === "offering" && owned.has(e.cost_center_id)) {
      program = programOf(terms.get(e.cost_center_id) ?? null, owned.get(e.cost_center_id)!);
    } else if (e.cost_center_type === "product" && rows.has(e.cost_center_id)) {
      program = programOf(null, e.cost_center_id);
    } else continue;
    const type = ctx.accountType(e.account_id);
    if (type === "revenue") program.revenue += e.amount;
    else if (type === "expense") program.direct += e.amount;
  }
  // Its salary's taxes are booked with every other wage's, so they come off by what they charge on it.
  for (const [offering, pay] of ownPay) {
    const product = owned.get(offering);
    if (product !== undefined) programOf(terms.get(offering) ?? null, product).direct -= pay.taxes;
  }
  for (const base of bases.values()) {
    base.programs = order.flatMap((product) => {
      const program = base.byProduct.get(product);
      return program === undefined ? [] : [program];
    });
  }
  if (owner.term_id == null) return [...bases.values()].sort((a, b) => compareTerms(a.term, b.term));
  const term = (ctx.data.plan_terms ?? []).find((t) => t.id === owner.term_id);
  if (term === undefined) {
    ctx.warn("unknown_bonus_term", `${owner.role_name}'s bonus term isn't in the plan, so it isn't paid.`, owner.id);
    return [];
  }
  return [bases.get(term.id) ?? { term, programs: [], offeringIds: [] }];
}
