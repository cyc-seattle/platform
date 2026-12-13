import { addSharedCost, type Context, type Entry } from "./context.ts";
import { revenue } from "./measures.ts";
import {
  count,
  differenceStep,
  formatFormula,
  formatMoney,
  formulaCents,
  money,
  percent,
  splitTerms,
  sumStep,
  termCents,
  termSteps,
  type Term,
} from "./explain.ts";
import { payrollTax, payrollTaxTerm } from "./payroll.ts";
import { compareTerms, type OfferingTerms } from "./terms.ts";
import { entered, percentOf, settledAt, shareOf } from "./values.ts";
import type {
  BonusLine,
  BonusProgram,
  BonusSummary,
  CostLine,
  Id,
  LeftOutReason,
  PlanBonusOwner,
  PlanBonusOwnerProduct,
  PlanPayrollTax,
  PlanTerm,
} from "./types.ts";

interface Base {
  term: PlanTerm | null;
  /** Each of its programs, in the order the owner names them. */
  programs: Program[];
  offeringIds: Id[];
  /** Each offering's bonus direct costs, which its program's shared costs are split by. */
  offeringDirect: Map<Id, number>;
  /** What the base counts of each line it reads, by `lineKey`. */
  counted: Map<string, Counted>;
}

/** What a bonus base counts of one line, and what it leaves out, with why. */
export interface Counted {
  amount: number;
  name: string;
  counted: number;
  left: { cents: number; label: string; steps: string[]; reason: LeftOutReason }[];
}

/** The line a step's entry is in: what `sumLines` merges by. */
export const lineKey = (
  l: Pick<Entry, "cost_center_type" | "cost_center_id" | "account_id" | "function" | "line_key">,
) => [l.cost_center_type, l.cost_center_id, l.account_id, l.function, l.line_key].join("|");

/** One program's part of a base, and the rates the owner earns on it. */
interface Program {
  product: Id;
  name: string;
  bonus_rate: number;
  shared_cost_rate: number;
  /** Its offerings' revenue, and anything on its product. */
  revenue: number;
  /**
   * Its bonus direct costs, which its shared costs are a rate of: its direct costs before any bonus, less
   * scholarships, the owner's own salary and its taxes.
   */
  direct: number;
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
export function bookBonuses(ctx: Context, terms: OfferingTerms): { summaries: BonusSummary[]; details: BonusDetail[] } {
  ctx.settle();
  const bonuses = ctx.data.plan_bonus_owners.map((owner) => ({ owner, bases: basesOf(ctx, owner, terms) }));
  const taxes = ctx.payrollTaxes.filter((t) => t.wage_share != null);
  const taxAccount = taxes.length > 0 && bonuses.length > 0 ? ctx.costAccount("payroll_tax") : undefined;
  const summaries: BonusSummary[] = [];
  const details: BonusDetail[] = [];
  // Each program's index in `bonus_programs`, which `bonusRows` writes in this order.
  let programs = 0;

  for (const { owner, bases } of bonuses) {
    const area = areaOf(ctx, owner);
    for (const base of bases) {
      const parts = base.programs.map((p) => bonusTerm(p, base.term));
      const whole = wholeTerm(base);
      const sum = whole === undefined ? parts.reduce((t, p) => t + termCents(p), 0) : termCents(whole);
      const offerings = base.offeringIds.length > 0;
      const bonus = offerings ? Math.max(0, sum) : 0;
      let list: Share[] = [];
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
        const first = programs;
        list = shares(ctx, owner, base, bonus, detail, taxAccount === undefined ? [] : taxes, (p) => {
          return first + base.programs.indexOf(p);
        });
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
      details.push(detailOf(ctx, owner, base, bonus, list));
      programs += base.programs.length;
    }
  }
  return { summaries, details };
}

/** One bonus's programs and what its base counts of each line, for `bonusRows`. */
export interface BonusDetail {
  role_name: string;
  programs: {
    product: Id;
    name: string;
    revenue: number;
    direct: number;
    shared_cost_rate: number;
    shared: number;
    base: number;
    bonus: number;
    shared_steps: string[];
    bonus_steps: string[];
    share_percent: number | null;
    rounding: number;
  }[];
  offerings: { id: Id; product: Id; direct: number }[];
  counted: Map<string, Counted>;
}

/** Each program's part of a bonus, and how its shared costs and its part are calculated. */
function detailOf(ctx: Context, owner: PlanBonusOwner, base: Base, bonus: number, list: Share[]): BonusDetail {
  const label = baseLabel(base.term);
  const carrying = base.programs.filter((p) => baseCents(p) > 0);
  const bases = carrying.reduce((t, p) => t + baseCents(p), 0);
  const partOf = (product: Id) =>
    list
      .filter((s) => ctx.offeringsById.get(s.offering)?.product_id === product)
      .reduce((t, s) => t + termCents(s.bonus), 0);
  const term = base.term?.name ? ` in ${base.term.name}` : "";
  // The programs that carry the bonus, as `shares` splits it.
  const withOfferings = carrying.filter((p) =>
    base.offeringIds.some((o) => ctx.offeringsById.get(o)?.product_id === p.product),
  );
  const carried = withOfferings.reduce((t, p) => t + baseCents(p), 0);
  return {
    role_name: owner.role_name,
    programs: base.programs.map((p) => {
      const shared = termCents(sharedTerm(p));
      const part = partOf(p.product);
      const sharedSteps = [`${formatMoney(shared)} ${p.name} shared costs = ${formatFormula(sharedTerm(p).formula)}`];
      let bonusSteps: string[];
      if (part === 0) {
        bonusSteps = [
          baseCents(p) <= 0
            ? `${formatMoney(0)}: its ${label} is ${formatMoney(baseCents(p))}`
            : `${formatMoney(0)}: there's no bonus${term}`,
        ];
      } else if (part === bonus) {
        bonusSteps = [`${formatMoney(part)}, the whole bonus${term}`];
      } else if (carrying.length > 1 && baseCents(p) > 0) {
        const f: Term = {
          key: "part",
          formula: {
            times: [money(bonus, "bonus"), money(baseCents(p), `${p.name} ${label}`)],
            per: [money(bases, "bonus bases above zero")],
          },
        };
        bonusSteps = termSteps({ ...f, rounding: part - termCents(f) }, part);
      } else bonusSteps = [`${formatMoney(part)}, its offerings' shares of the bonus by revenue`];
      return {
        product: p.product,
        name: p.name,
        revenue: p.revenue,
        direct: p.direct,
        shared_cost_rate: p.shared_cost_rate,
        shared,
        base: baseCents(p),
        bonus: part,
        shared_steps: sharedSteps,
        bonus_steps: bonusSteps,
        share_percent: part !== 0 && withOfferings.includes(p) ? baseCents(p) / carried : null,
        rounding:
          part !== 0 && withOfferings.includes(p)
            ? part - formulaCents({ times: [money(bonus), money(baseCents(p))], per: [money(carried)] })
            : 0,
      };
    }),
    offerings: base.offeringIds.map((id) => ({
      id,
      product: ctx.offeringsById.get(id)?.product_id ?? "",
      direct: Math.max(0, base.offeringDirect.get(id) ?? 0),
    })),
    counted: base.counted,
  };
}

/** A base's name in a step, such as "bonus base in Spring". */
const baseLabel = (term: PlanTerm | null) =>
  term === null || term.name == null || term.name === "" ? "bonus base" : `bonus base in ${term.name}`;

/** A program's shared costs: its shared cost rate × its MTDC. */
const sharedTerm = (p: Program): Term => ({
  key: "shared",
  formula: { times: [percent(p.shared_cost_rate, "shared cost rate"), money(p.direct, "bonus direct costs")] },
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
 * Each offering's share of a bonus, and its payroll taxes. The programs with a bonus base above zero carry it, by their
 * bases, as SailOps charges it; a program that lowered the bonus carries none. Within a program, its offerings carry
 * its part by revenue, or evenly when none has any. When no such program has an offering here, the base's offerings
 * carry it by revenue. Each split rounds its shares, as `splitTerms` does, so a share is a percent of its
 * program's part (cyc-seattle/platform#554).
 */
function shares(
  ctx: Context,
  owner: PlanBonusOwner,
  base: Base,
  bonus: number,
  detail: string[],
  taxes: PlanPayrollTax[],
  programIndex: (p: Program) => number,
): Share[] {
  const label = baseLabel(base.term);
  const offeringsOf = (p: Program) =>
    base.offeringIds.filter((o) => ctx.offeringsById.get(o)?.product_id === p.product);
  const carrying = base.programs.filter((p) => baseCents(p) > 0 && offeringsOf(p).length > 0);
  const bases = carrying.reduce((t, p) => t + baseCents(p), 0);
  const key = `bonus:${owner.id}`;
  const partTerms =
    carrying.length > 1
      ? splitTerms(
          bonus,
          carrying.map((p) => ({
            key,
            formula: {
              times: [money(bonus, "bonus"), money(baseCents(p), `${p.name} ${label}`)],
              per: [money(bases, "bonus bases above zero")],
            },
          })),
        )
      : [];
  const groups =
    carrying.length > 0
      ? carrying.map((p, i) => ({
          program: p as Program | undefined,
          offerings: offeringsOf(p),
          part: carrying.length > 1 ? termCents(partTerms[i]!) : bonus,
          partTerm: carrying.length > 1 ? partTerms[i] : undefined,
        }))
      : [{ program: undefined, offerings: base.offeringIds, part: bonus, partTerm: undefined }];
  const single = groups.length === 1 && groups[0]!.offerings.length === 1;
  const terms: { offering: Id; term: Term }[] = [];
  for (const { program, offerings, part, partTerm } of groups) {
    const partLabel = program === undefined || groups.length === 1 ? "bonus" : `${program.name} part of the bonus`;
    const earning = offerings.filter((o) => revenue(ctx, o) > 0);
    const byRevenue = earning.length > 0 || offerings.length === 1;
    const listed = earning.length > 0 ? earning : offerings;
    if (!byRevenue) {
      // Its net came from elsewhere, such as revenue booked on a product, so its offerings share it evenly.
      ctx.warn(
        "bonus_without_revenue",
        `${owner.role_name}'s offerings have no revenue, so its bonus is split evenly.`,
        owner.id,
      );
    }
    const basisOf = (o: Id) => (byRevenue ? Math.max(0, revenue(ctx, o)) : 1);
    let total = listed.reduce((t, o) => t + basisOf(o), 0);
    // A lone offering with no revenue still carries the whole part.
    const basis = total === 0 ? () => 1 : basisOf;
    if (total === 0) total = listed.length;
    // A program's part, shared by its offerings' revenue, which is the program's: otherwise a shared cost of its own.
    const whole =
      program !== undefined && byRevenue && total === program.revenue
        ? { bonus_program_index: programIndex(program) }
        : {
            shared_cost_index: addSharedCost(ctx, {
              name: program === undefined ? `Bonus: ${owner.role_name}` : `Bonus: ${owner.role_name}, ${program.name}`,
              amount_cents: part,
              how: entered(),
              split_by: byRevenue ? "revenue" : "evenly",
              split_total: total,
              cost_center_type: "offering",
              cost_center_id: listed[0] ?? null,
            }),
          };
    // A lone offering's share is its program's part, written as that part's own step.
    const steps = partTerm === undefined || listed.length === 1 ? detail : [...termSteps(partTerm), ...detail];
    const split = splitTerms(
      part,
      listed.map((o): Term => ({
        key,
        formula:
          listed.length === 1
            ? (partTerm?.formula ?? { times: [money(part, partLabel)] })
            : byRevenue
              ? { times: [money(part, partLabel), money(revenue(ctx, o), "revenue")], per: [money(total, "revenue")] }
              : { times: [money(part, partLabel)], per: [count(listed.length, "offerings")] },
        ...(single ? { note: `the whole bonus of ${owner.role_name}` } : {}),
        detail: steps,
        how: shareOf(whole, entered(), part, basis(o), total),
      })),
    );
    listed.forEach((o, i) => terms.push({ offering: o, term: split[i]! }));
  }
  return terms.map(({ offering, term }) => {
    const share = termCents(term);
    return {
      offering,
      bonus: term,
      taxes: taxes.map((tax) => ({
        tax,
        term: { ...payrollTaxTerm(tax, share, 0, "bonus", "bonus"), key: `bonus_payroll_tax:${owner.id}:${tax.id}` },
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
function ownSalaryOn(
  ctx: Context,
  position: Id | null,
  role: string,
): Map<Id, { cents: number; taxes: number; parts: { line: string; cents: number; label: string; steps: string[] }[] }> {
  const pay = new Map<
    Id,
    { cents: number; taxes: number; parts: { line: string; cents: number; label: string; steps: string[] }[] }
  >();
  if (position === null) return pay;
  const account = ctx.costAccount("payroll_tax");
  for (const e of ctx.entries) {
    if (e.stage !== "direct" || e.cost_center_type !== "offering" || e.cost_center_id == null) continue;
    if (!isOwnSalary(e, position)) continue;
    const sum = pay.get(e.cost_center_id) ?? { cents: 0, taxes: 0, parts: [] };
    for (const tax of ctx.payrollTaxes) {
      // Whole cents, as the tax lines are booked, so a bonus base never carries a fraction of a cent.
      const cents = Math.round(payrollTax(tax, e.amount, e.paid_hours));
      sum.taxes += cents;
      if (account === undefined || cents === 0) continue;
      const term = payrollTaxTerm(tax, e.amount, e.paid_hours, `${role}'s salary`);
      sum.parts.push({
        line: lineKey({ ...e, account_id: account, line_key: `payroll_tax:${tax.id}` }),
        cents,
        label: `${tax.name} on ${role}'s salary`,
        steps: termSteps({ ...term, rounding: cents - termCents(term) }, cents),
      });
    }
    sum.cents += e.amount;
    pay.set(e.cost_center_id, sum);
  }
  for (const sum of pay.values()) sum.cents += sum.taxes;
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
    const base = bases.get(term?.id ?? null) ?? {
      term,
      programs: [],
      offeringIds: [],
      offeringDirect: new Map(),
      counted: new Map(),
      byProduct: new Map(),
    };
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
      };
      base.byProduct.set(product, program);
    }
    return program;
  };
  const ownPay = ownSalaryOn(ctx, owner.position_id ?? null, owner.role_name);
  const owned = new Map<Id, Id>();
  for (const o of ctx.data.plan_offerings) {
    if (!rows.has(o.product_id)) continue;
    owned.set(o.id, o.product_id);
    const term = terms.get(o.id) ?? null;
    programOf(term, o.product_id);
    const base = bases.get(term?.id ?? null)!;
    base.offeringIds.push(o.id);
    base.offeringDirect.set(o.id, 0);
  }
  const left = (cents: number, label: string, steps: string[], reason: LeftOutReason) => ({
    cents,
    label,
    steps,
    reason,
  });
  for (const e of ctx.entries) {
    if (e.stage !== "direct" || e.cost_center_id == null) continue;
    const type = ctx.accountType(e.account_id);
    if (type !== "revenue" && type !== "expense") continue;
    const scholarship = ctx.isScholarship(e.account_id);
    const ownSalary = isOwnSalary(e, owner.position_id ?? null);
    let base: Base;
    let program: Program | undefined;
    if (e.cost_center_type === "offering" && owned.has(e.cost_center_id)) {
      const term = terms.get(e.cost_center_id) ?? null;
      base = bases.get(term?.id ?? null)!;
      if (!scholarship && !ownSalary) program = programOf(term, owned.get(e.cost_center_id)!);
    } else if (e.cost_center_type === "product" && rows.has(e.cost_center_id)) {
      if (scholarship || ownSalary) continue;
      program = programOf(null, e.cost_center_id);
      base = bases.get(null)!;
    } else continue;
    const line = base.counted.get(lineKey(e)) ?? { amount: 0, name: e.line_name, counted: 0, left: [] };
    base.counted.set(lineKey(e), line);
    line.amount += e.amount;
    if (scholarship) {
      line.left.push(
        left(
          e.amount,
          "scholarships",
          [`${formatMoney(e.amount)}: scholarships never count in a bonus base`],
          "scholarship",
        ),
      );
      continue;
    }
    if (ownSalary) {
      line.left.push(
        left(
          e.amount,
          `${owner.role_name}'s salary`,
          [`${formatMoney(e.amount)}: ${owner.role_name}'s own salary never counts in their bonus base`],
          "owner_pay",
        ),
      );
      continue;
    }
    line.counted += e.amount;
    if (type === "revenue") program!.revenue += e.amount;
    else {
      program!.direct += e.amount;
      if (e.cost_center_type === "offering") {
        base.offeringDirect.set(e.cost_center_id, (base.offeringDirect.get(e.cost_center_id) ?? 0) + e.amount);
      }
    }
  }
  // Its salary's taxes are booked with every other wage's, so they come off by what they charge on it.
  for (const [offering, pay] of ownPay) {
    const product = owned.get(offering);
    if (product === undefined) continue;
    const term = terms.get(offering) ?? null;
    programOf(term, product).direct -= pay.taxes;
    const own = bases.get(term?.id ?? null)!;
    own.offeringDirect.set(offering, (own.offeringDirect.get(offering) ?? 0) - pay.taxes);
    const counted = own.counted;
    for (const part of pay.parts) {
      const line = counted.get(part.line);
      if (line === undefined) {
        // Every wage on an offering has each payroll tax booked on it, so this means the books and the base disagree.
        ctx.warn(
          "bonus_tax_without_line",
          `${part.label} on ${ctx.offeringName(ctx.offeringsById.get(offering)!)} has no payroll tax line to take it ` +
            `from, so ${owner.role_name}'s bonus base counts it.`,
          owner.id,
          { severity: "error" },
        );
        continue;
      }
      line.counted -= part.cents;
      line.left.push(left(part.cents, part.label, part.steps, "owner_pay_taxes"));
    }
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
  return [bases.get(term.id) ?? { term, programs: [], offeringIds: [], offeringDirect: new Map(), counted: new Map() }];
}

/** Steps that add parts up: their sum first, when there's more than one, then each one's. */
function partsSteps(total: number, parts: { cents: number; label: string; steps: string[] }[]): string[] {
  if (parts.length === 1) return parts[0]!.steps;
  return [sumStep(total, parts), ...parts.flatMap((p) => p.steps)];
}

/**
 * Each bonus's programs, and what its base counts of each line on its offerings (cyc-seattle/platform#552). A base
 * reads revenue and direct costs less what it leaves out, and in place of indirect costs takes shared costs: each
 * program's are split over its offerings by their bonus direct costs, and an offering's over its indirect cost lines by their
 * share of its indirect costs, so each line shows its part. Lines booked after the bases, the bonuses and their taxes,
 * count for nothing.
 */
export function bonusRows(
  ctx: Context,
  lines: CostLine[],
  details: BonusDetail[],
): { programs: BonusProgram[]; lines: BonusLine[] } {
  const index = new Map(lines.map((l, i) => [lineKey(l), i]));
  const onOffering = new Map<Id, number[]>();
  lines.forEach((l, i) => {
    if (l.cost_center_type !== "offering" || l.cost_center_id === null) return;
    onOffering.set(l.cost_center_id, [...(onOffering.get(l.cost_center_id) ?? []), i]);
  });
  const programs: BonusProgram[] = [];
  const rows: BonusLine[] = [];
  details.forEach((d, bonus_index) => {
    const seen = new Set<number>();
    const programIndex = new Map<Id, number>();
    for (const p of d.programs) {
      programIndex.set(p.product, programs.length);
      programs.push({
        bonus_index,
        product_id: p.product,
        revenue_cents: p.revenue,
        direct_cents: p.direct,
        shared_cost_rate: p.shared_cost_rate,
        shared_cents: p.shared,
        base_cents: p.base,
        bonus_cents: p.bonus,
        shared_explanation: p.shared_steps.join("\n"),
        bonus_explanation: p.bonus_steps.join("\n"),
        share_percent: p.share_percent,
        rounding_cents: p.rounding,
      });
    }
    for (const [key, c] of d.counted) {
      const line_index = index.get(key);
      if (line_index === undefined) continue;
      seen.add(line_index);
      const amount = lines[line_index]!.amount_cents;
      const leftOut = c.left.reduce((t, l) => t + l.cents, 0);
      rows.push({
        bonus_index,
        line_index,
        offering_id: null,
        counted_cents: c.counted,
        counted_explanation:
          leftOut === 0 || c.counted === 0
            ? null
            : differenceStep(
                { cents: c.counted },
                { cents: amount, label: c.name },
                c.left.map((l) => ({ cents: l.cents, label: l.label })),
              ),
        left_out_explanation: leftOut === 0 ? null : partsSteps(leftOut, c.left).join("\n"),
        left_out_reason: leftOut === 0 ? null : c.left[0]!.reason,
        how: null,
      });
    }
    for (const p of d.programs) {
      const offerings = d.offerings.filter((o) => o.product === p.product);
      // Its shared costs are a share of the program's, by bonus direct costs.
      const program = { bonus_program_index: programIndex.get(p.product)! };
      const programHow = percentOf(p.shared_cost_rate, p.direct, "bonus direct costs");
      const total = offerings.reduce((t, o) => t + o.direct, 0);
      // Split by the program's own bonus direct costs, unless its offerings' don't add up to them, as when a cost is
      // on the product itself: then the split is a shared cost of its own.
      const whole =
        total === p.direct
          ? program
          : {
              shared_cost_index: addSharedCost(ctx, {
                name: `${p.name} shared costs`,
                amount_cents: p.shared,
                how: settledAt(programHow, p.shared),
                split_by: "bonus_direct_costs",
                split_total: total,
                cost_center_type: "product",
                cost_center_id: p.product,
              }),
            };
      const wholeHow = "shared_cost_index" in whole ? ctx.sharedCosts[whole.shared_cost_index]!.how : programHow;
      const offeringHow = (o: { direct: number }) => shareOf(whole, wholeHow, p.shared, o.direct, total);
      const shares =
        offerings.length === 1
          ? [{ cents: p.shared, steps: [] as string[] }]
          : splitTerms(
              p.shared,
              offerings.map((o): Term => ({
                key: "shared",
                formula:
                  total > 0
                    ? {
                        times: [money(p.shared, `${p.name} shared costs`), money(o.direct, "bonus direct costs")],
                        per: [money(total, `${p.name} bonus direct costs`)],
                      }
                    : { times: [money(0)] },
              })),
            ).map((t) => ({ cents: termCents(t), steps: termSteps(t) }));
      offerings.forEach((o, j) => {
        const own = (onOffering.get(o.id) ?? []).filter((i) => !seen.has(i));
        const pooled = own.filter((i) => lines[i]!.line_key.startsWith("pool:"));
        const indirect = pooled.reduce((t, i) => t + lines[i]!.amount_cents, 0);
        const shared = shares[j]!;
        if (indirect === 0 && shared.cents !== 0) {
          // No indirect cost lines to split them over, so the shared costs are a row of their own.
          rows.push({
            bonus_index,
            line_index: null,
            offering_id: o.id,
            counted_cents: shared.cents,
            counted_explanation: [...shared.steps, ...p.shared_steps].join("\n"),
            left_out_explanation: null,
            left_out_reason: null,
            how: settledAt(offeringHow(o), shared.cents),
          });
        }
        // The offering's shared costs, split over its indirect cost lines by their amounts.
        const whole =
          indirect > 0
            ? addSharedCost(ctx, {
                name: `${p.name} shared costs`,
                amount_cents: shared.cents,
                how: settledAt(offeringHow(o), shared.cents),
                split_by: "indirect_costs",
                split_total: indirect,
                cost_center_type: "offering",
                cost_center_id: o.id,
              })
            : null;
        const parts =
          indirect > 0
            ? splitTerms(
                shared.cents,
                pooled.map((i): Term => ({
                  key: "part",
                  formula: {
                    times: [money(shared.cents, "shared costs"), money(lines[i]!.amount_cents, lines[i]!.line_name)],
                    per: [money(indirect, "indirect costs")],
                  },
                })),
              )
            : [];
        pooled.forEach((line_index, k) => {
          const amount = lines[line_index]!.amount_cents;
          const part = parts[k]!;
          rows.push({
            bonus_index,
            line_index,
            offering_id: null,
            counted_cents: termCents(part),
            counted_explanation: [...termSteps(part), ...shared.steps, ...p.shared_steps].join("\n"),
            left_out_explanation: `${formatMoney(amount)}: indirect costs never count in a bonus base; shared costs take their place`,
            left_out_reason: "indirect_costs",
            how: settledAt(
              shareOf({ shared_cost_index: whole! }, ctx.sharedCosts[whole!]!.how, shared.cents, amount, indirect),
              termCents(part),
            ),
          });
        });
        for (const line_index of own) {
          if (pooled.includes(line_index)) continue;
          const l = lines[line_index]!;
          const type = ctx.accountType(l.account_id);
          if (type !== "revenue" && type !== "expense") continue;
          rows.push({
            bonus_index,
            line_index,
            offering_id: null,
            counted_cents: 0,
            counted_explanation: null,
            left_out_explanation: `${formatMoney(l.amount_cents)}: bonuses and their taxes never count in a bonus base`,
            left_out_reason: "bonus",
            how: null,
          });
        }
      });
    }
  });
  return { programs, lines: rows };
}
