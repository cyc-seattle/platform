import type {
  Account,
  AccountFunction,
  Form990Line,
  CostCenterType,
  CostType,
  DateString,
  EngineWarning,
  Id,
  CalcData,
  OfferingInPlan,
  PlanPayrollTax,
  PlanPool,
  Plan,
  Product,
  ProgramArea,
  How,
  SharedCost,
  WarningCategory,
  WarningSeverity,
} from "./types.ts";
import { explainTerms, mergeTerms, sumStep, termCents, type Term } from "./explain.ts";
import { mergeHows } from "./values.ts";
import { offeringNames, type OfferingNames } from "./names.ts";

/** The warnings about what the blocks are given, or when they run. The rest are about the data. */
const ALLOCATION_WARNINGS = new Set([
  "over_inventory_boats",
  "short_of_boats",
  "boats_seat_too_few",
  "short_of_staff",
  "short_of_powerboats",
  "closed_date",
  "position_double_booked",
]);

/** Each cost type as a warning names it. */
const COST_TYPES: Record<CostType, string> = {
  coach_wages: "coach wages",
  salaries: "salaries",
  payroll_tax: "payroll tax",
  powerboats: "powerboats",
  boat_maintenance: "boat maintenance",
  resources: "boat charters and other providers' boats",
  cogs: "cost of goods sold",
};

/** Where a warning applies: a plan, and a date. */
export interface WarningScope {
  plan_id?: Id;
  date?: DateString;
  /** `error` when the plan can't run as allocated for the sailors expected. */
  severity?: WarningSeverity;
}

/** The step that recorded an entry. `direct` and `bonus` entries count in MTDC; indirect costs, `pool`, never do. */
export type Stage = "direct" | "pool" | "bonus";

/** One line's amount, in whole cents once it's settled, with how it was calculated. */
export interface Entry {
  cost_center_type: CostCenterType;
  cost_center_id: Id | null;
  account_id: Id;
  function: AccountFunction | null;
  amount: number;
  line_key: string;
  /** The kind of line, the same on every offering: `line_key` without the offering it's on. */
  line_kind: string;
  /** What the line is, in plain words. */
  line_name: string;
  /** How the amount is calculated. Once settled, the amount is their sum. */
  terms: Term[];
  /** With `steps`, the values its amount is calculated from; otherwise its terms'. */
  how?: How | undefined;
  /**
   * In place of the terms' steps, a share's own step and then the steps of the cost it's a share of, such as a program
   * cost's (cyc-seattle/platform#552). Its amount is set, not calculated.
   */
  steps?: string[] | undefined;
  stage: Stage;
  /** For indirect costs, the pool whose line it is. */
  pool_id: Id | null;
  /**
   * Left out of MTDC whatever its account says: boat charters, until the treasurer books them to an account of their
   * own, since prod's also holds travel, which counts (cyc-seattle/platform#478).
   */
  excluded_from_mtdc: boolean;
  /** Whether it's wages, which a payroll tax on wages is charged on. */
  wages: boolean;
  /** The paid hours behind a wage, which a payroll tax by the hour is charged on. */
  paid_hours: number;
  /** Whether it's rounded and merged with the rest of its line. */
  settled: boolean;
}

export type EntryInput = Omit<
  Entry,
  "amount" | "stage" | "pool_id" | "excluded_from_mtdc" | "wages" | "paid_hours" | "settled" | "line_kind"
> &
  Partial<Pick<Entry, "stage" | "pool_id" | "excluded_from_mtdc" | "wages" | "paid_hours" | "line_kind">> & {
    /** Only with `steps`: the share's whole cents. Otherwise the terms give the amount. */
    amount?: number;
  };

/** What makes entries one line: they merge when they're settled. */
function lineId(e: Entry): string {
  return [
    e.cost_center_type,
    e.cost_center_id,
    e.account_id,
    e.function,
    e.line_key,
    e.stage,
    e.pool_id,
    e.excluded_from_mtdc,
  ].join("|");
}

/** The steps of a line made of fixed shares and terms: their sum, then each one's. */
function stepsOf(fixed: Entry[], terms: Term[]): string[] {
  const termAmounts = terms.map((t) => termCents(t));
  const parts = [...fixed.map((e) => ({ cents: e.amount })), ...termAmounts.map((cents) => ({ cents }))];
  const total = parts.reduce((t, p) => t + p.cents, 0);
  return [sumStep(total, parts), ...fixed.flatMap((e) => e.steps ?? []), ...terms.flatMap((t) => explainTerms([t]))];
}

/** Lookups over the input, and the entries recorded so far, shared by every step. */
export class Context {
  readonly entries: Entry[] = [];
  readonly warnings: EngineWarning[] = [];
  /** Each cost split among shares, which a share names by its index. */
  readonly sharedCosts: SharedCost[] = [];

  readonly accounts: Map<Id, Account>;
  readonly form990Lines: Map<Id, Form990Line>;
  readonly pools: Map<Id, PlanPool>;
  readonly products: Map<Id, Product>;
  readonly areas: Map<Id, ProgramArea>;
  /** Each plan, by its id. */
  readonly planOf: Map<Id, Plan>;
  readonly offeringsById: Map<Id, OfferingInPlan>;
  /** Expected enrollment per offering id, which the costs and revenue use. */
  readonly enrollment = new Map<Id, number>();
  /** The most sailors each offering id takes, which the checks use. */
  readonly capacity = new Map<Id, number>();
  /** Days per offering id: the dates it has an activity other than travel. */
  readonly days = new Map<Id, number>();
  /** Activity minutes per offering id, in its own activities and those its blocks share. */
  readonly activityMinutes = new Map<Id, number>();
  /** The year's payroll taxes, each with a share of wages or an amount an hour. */
  readonly payrollTaxes: PlanPayrollTax[];
  private readonly costAccounts: Map<CostType, Id>;

  readonly data: CalcData;

  private names: Map<Id, OfferingNames> | undefined;

  /**
   * An offering's full name, such as "2026 Summer Guppies Sailing · Week 3" (`offeringNames`). Its own name is its
   * session's, but one named before that may start with its program's, which it leaves out.
   */
  offeringName(offering: OfferingInPlan): string {
    this.names ??= offeringNames(
      this.data.fiscal_year,
      this.data.plan_offerings.map((o) => {
        const program = this.products.get(o.product_id)?.name ?? "";
        const session =
          o.name === program ? "" : o.name.startsWith(`${program} `) ? o.name.slice(program.length + 1) : o.name;
        return { id: o.id, product_id: o.product_id, program, session, term_id: o.term_id ?? null };
      }),
      this.data.plan_terms ?? [],
    );
    return this.names.get(offering.id)?.full ?? offering.name;
  }

  constructor(data: CalcData) {
    this.data = data;
    this.accounts = new Map(data.accounts.map((a) => [a.id, a]));
    this.form990Lines = new Map(data.form_990_lines.map((l) => [l.id, l]));
    this.pools = new Map(data.plan_pools.map((p) => [p.id, p]));
    this.products = new Map(data.products.map((p) => [p.id, p]));
    this.areas = new Map(data.program_areas.map((a) => [a.id, a]));
    this.planOf = new Map(data.plans.map((p) => [p.id, p]));
    this.offeringsById = new Map(data.plan_offerings.map((o) => [o.id, o]));
    this.payrollTaxes = this.checkPayrollTaxes(data.plan_payroll_taxes);
    this.costAccounts = new Map(
      data.organization_cost_accounts
        .filter((c) => c.organization_id === data.organization.id)
        .map((c) => [c.cost_type, c.account_id]),
    );
  }

  /** The taxes that set exactly one of a share of wages and an amount an hour. */
  private checkPayrollTaxes(taxes: PlanPayrollTax[]): PlanPayrollTax[] {
    return taxes.filter((tax) => {
      if ((tax.wage_share == null) !== (tax.hourly_cents == null)) return true;
      this.warn(
        "payroll_tax_basis",
        `${tax.name} needs a share of wages or an hourly amount, not both. It's left out.`,
        tax.id,
      );
      return false;
    });
  }

  /** The account the organization records a calculated cost type in. */
  costAccount(type: CostType): Id | undefined {
    const account = this.costAccounts.get(type);
    if (account === undefined) {
      this.warn("no_cost_account", `No account for ${COST_TYPES[type]}, so it's left out.`, type);
    }
    return account;
  }

  warn(code: string, message: string, subjectId?: string, scope: WarningScope = {}): void {
    const same = (w: EngineWarning) =>
      w.code === code && w.message === message && w.plan_id === scope.plan_id && w.date === scope.date;
    if (this.warnings.some(same)) return;
    const category: WarningCategory = ALLOCATION_WARNINGS.has(code) ? "allocation" : "data";
    this.warnings.push({
      code,
      message,
      category,
      severity: scope.severity ?? "warning",
      ...(subjectId !== undefined && { subject_id: subjectId }),
      ...(scope.plan_id !== undefined && { plan_id: scope.plan_id }),
      ...(scope.date !== undefined && { date: scope.date }),
    });
  }

  /**
   * Records an entry. One in a pool takes its pool's function, whatever its account or line says, since a pool such as
   * program admin holds salary on accounts other functions use too (cyc-seattle/platform#478). Its shares keep that
   * function.
   */
  book(entry: EntryInput): void {
    if (entry.steps !== undefined && (entry.amount === undefined || entry.amount === 0)) return;
    if (entry.steps === undefined && entry.terms.length === 0) return;
    if (entry.steps === undefined ? entry.terms.some((t) => t.how === undefined) : entry.how === undefined) {
      throw new Error(`${entry.line_key} is booked without the values its amount is calculated from`);
    }
    const pooled = entry.cost_center_type === "pool" && entry.function !== null;
    const fn = pooled ? (this.pools.get(entry.cost_center_id ?? "")?.function ?? "management") : entry.function;
    this.entries.push({
      stage: "direct",
      pool_id: null,
      excluded_from_mtdc: false,
      wages: false,
      paid_hours: 0,
      line_kind: entry.line_key,
      ...entry,
      amount: entry.amount ?? 0,
      function: fn,
      settled: false,
    });
  }

  /**
   * Merges each line's new entries and rounds it to the cent, the accountant's way: each amount is rounded when it's
   * recorded, and every later step reads the rounded amount. A line that comes to $0.00 is dropped.
   */
  settle(): void {
    if (this.entries.every((e) => e.settled)) return;
    const lines = new Map<string, Entry[]>();
    const settled: Entry[] = [];
    for (const e of this.entries) {
      if (e.settled) settled.push(e);
      else lines.set(lineId(e), [...(lines.get(lineId(e)) ?? []), e]);
    }
    for (const list of lines.values()) {
      const first = list[0]!;
      const fixed = list.filter((e) => e.steps !== undefined);
      const terms = mergeTerms(list.flatMap((e) => (e.steps === undefined ? e.terms : [])));
      const amount = fixed.reduce((t, e) => t + e.amount, 0) + terms.reduce((t, term) => t + termCents(term), 0);
      if (amount === 0) continue;
      settled.push({
        ...first,
        amount,
        terms,
        how: mergeHows([...fixed.map(entryHow), ...terms.map((t) => t.how!)]),
        steps:
          fixed.length === 0
            ? undefined
            : fixed.length === 1 && terms.length === 0
              ? fixed[0]!.steps
              : stepsOf(fixed, terms),
        paid_hours: list.reduce((t, e) => t + e.paid_hours, 0),
        settled: true,
      });
    }
    this.entries.splice(0, this.entries.length, ...settled);
  }

  /**
   * An entry's function. Only an expense has one (ASC 958-720-45), and cost of goods sold, netted from sales, isn't
   * one. Otherwise it's the line's if set, a cost charged to a program is `program` (cyc-seattle/platform#144), and
   * anything else takes its account's default.
   */
  functionFor(
    accountId: Id,
    explicit: AccountFunction | null | undefined,
    costCenter: CostCenterType,
  ): AccountFunction | null {
    const account = this.accounts.get(accountId);
    if (account?.type !== "expense" || this.isCogs(accountId)) return null;
    if (costCenter === "fundraising") return "fundraising";
    if (explicit != null) return explicit;
    if (costCenter === "offering" || costCenter === "product" || costCenter === "program_area") return "program";
    return account?.default_function ?? "management";
  }

  accountType(accountId: Id): Account["type"] | undefined {
    return this.accounts.get(accountId)?.type;
  }

  /** Whether an account's costs count in MTDC. An account the catalog doesn't have counts. */
  includedInMtdc(accountId: Id): boolean {
    return this.accounts.get(accountId)?.included_in_mtdc ?? true;
  }

  /**
   * Whether an account holds scholarships: its Form 990 line is Part IX line 2, grants to individuals. A bonus's base
   * leaves them out (cyc-seattle/platform#479).
   */
  isScholarship(accountId: Id): boolean {
    const id = this.accounts.get(accountId)?.form_990_line_id;
    const line = id == null ? undefined : this.form990Lines.get(id);
    return line?.part === "IX" && line.line === "2";
  }

  /** Whether an account is the one the organization records cost of goods sold in. */
  isCogs(accountId: Id): boolean {
    return this.costAccounts.get("cogs") === accountId;
  }

  /** Whether `accountId` is `ancestorId` or under it. */
  accountUnder(accountId: Id, ancestorId: Id): boolean {
    const seen = new Set<Id>();
    for (let a = this.accounts.get(accountId); a !== undefined && !seen.has(a.id);) {
      if (a.id === ancestorId) return true;
      seen.add(a.id);
      a = a.parent_id == null ? undefined : this.accounts.get(a.parent_id);
    }
    return false;
  }

  /** The account a product's sales are booked to: its program area's, or its own outside an area. */
  revenueAccount(product: Product): Id | null {
    const area = product.program_area_id == null ? undefined : this.areas.get(product.program_area_id);
    if (area === undefined) return product.revenue_account_id;
    if (product.revenue_account_id != null && product.revenue_account_id !== area.revenue_account_id) {
      this.warn(
        "revenue_account_differs",
        `${product.name}'s revenue goes to ${area.name}'s account, not its own.`,
        product.id,
      );
    }
    return area.revenue_account_id;
  }
}

/** Records a cost split among shares, returning the index its shares name it by. */
export function addSharedCost(ctx: Context, cost: SharedCost): number {
  ctx.sharedCosts.push(cost);
  return ctx.sharedCosts.length - 1;
}

/** The values an entry's amount is calculated from: its own, or its terms'. */
export function entryHow(e: Pick<Entry, "how" | "terms">): How {
  return e.how ?? mergeHows(e.terms.map((t) => t.how!));
}

/** An entry's steps, the result first, one a line. */
export function entrySteps(e: Entry): string[] {
  return e.steps ?? explainTerms(e.terms);
}
