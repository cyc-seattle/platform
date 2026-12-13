import { addSharedCost, type Context, type EntryInput, type WarningScope } from "./context.ts";
import type { CostCenterBooker } from "./lines.ts";
import { count, explainTerms, mergeTerms, money, splitTerms, termCents, termSteps, type Term } from "./explain.ts";
import { activityName, AROUND, type ScheduledActivity } from "./activities.ts";
import type {
  Asset,
  ComputedActivity,
  DateString,
  Id,
  PlanActivityBlock,
  PlanActivityBoats,
  PlanActivityStaff,
  OfferingInPlan,
  PlanProgram,
  WarningSeverity,
} from "./types.ts";
import { dayOf, daysOf, nextDay, timesOf } from "./dates.ts";
import { termName } from "./names.ts";
import { atRate, entered, mergeHows, settledAt, shareOf } from "./values.ts";

/** Hours a salaried position coached, on an offering or, in a block with none, its program area. */
export interface SalariedCoaching {
  position_id: Id;
  /** Null when the hours are on a block's program area. */
  offering_id: Id | null;
  program_area_id?: Id | null;
  hours: number;
  /** `salary` hours are charged at the salary's hourly equivalent; `hourly` ones are paid as wages. */
  pay: "salary" | "hourly";
  /** The wages for `hourly` hours. */
  wages: number;
}

/** A salaried position's year of coaching two activities at once. */
export interface DoubleBooked {
  /** Hours another coach would need: n − 1 for each hour it's on n activities at once. */
  hours: number;
  /** Dates it's on two blocks at once. */
  dates: number;
}

/** Whole kids expected: `target_enrollment`, or none when it's empty. */
export function enrollmentOf(offering: OfferingInPlan): number {
  return Math.round(offering.target_enrollment ?? 0);
}

/** The most enrollments an offering takes: its `capacity`, or else its target enrollment. */
export function capacityOf(offering: OfferingInPlan): number {
  return offering.capacity ?? enrollmentOf(offering);
}

/**
 * An activity with what it's given, and the activities whose offerings pay for it: itself, or, for an
 * activity with no offering, its block's activities that have one.
 */
interface Block {
  activity: ScheduledActivity;
  /** Its block, or null when it's in none. */
  block: PlanActivityBlock | null;
  /** The activities it's checked with: its block's, or itself alone. */
  group: Id;
  /** How a warning names it: its block's name, or else its offering's. */
  name: string;
  plan_id: Id;
  date: DateString;
  /** Minutes after midnight; null when it has no times. */
  start: number | null;
  end: number | null;
  paid_minutes: number;
  /** When its boats are on the water, or null when they aren't (cyc-seattle/platform#544). */
  water: Times | null;
  uses_boats: boolean;
  staff: PlanActivityStaff[];
  /** Its boats of each class: the organization's own, and every other provider's. */
  boats: BoatsGiven[];
  /** Its boat rows, each with its provider. */
  boatRows: PlanActivityBoats[];
  /** The activities that pay for it, each with its share of its costs, by its offering's participants. */
  shares: Map<ScheduledActivity, number>;
  /** The activities in `shares`. */
  members: ScheduledActivity[];
  /** The program area that pays for it, in a block with no offerings (cyc-seattle/platform#542). */
  area: Id | null;
}

/** An activity's boats of one class, the organization's own and every other provider's. */
interface BoatsGiven {
  boat_class_id: Id;
  ours: number;
  others: number;
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

/**
 * `n` of something, in words: "9 Sailqubes", "1 Opti". Only a one-word name is made plural, and not one that already
 * ends in "s", such as RIBs; any other name is used as given, since adding an "s" to "Laser Radial" reads wrong.
 */
function countOf(n: number, name: string): string {
  return `${n} ${n === 1 ? name : pluralOf(name)}`;
}

function pluralOf(name: string): string {
  return /^\S+$/.test(name) && !/s$/i.test(name) ? `${name}s` : name;
}

/** Names as a sentence lists them: `a`, `a and b`, or `a, b, and c`. */
function listOf(names: string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** The offerings whose participants an activity takes, other than travel, setup and clean up, each once. */
function offeringsIn(block: Block): OfferingInPlan[] {
  return [
    ...new Map(block.members.filter((a) => !AROUND.has(a.kind)).map((a) => [a.offering!.id, a.offering!])).values(),
  ];
}

/** More sailors than any block takes, so its seats seating this many on the water seat any number. */
const UNLIMITED = 100_000;

/** A block's cap or share of its sailors on the water at once, when it has either. */
function onWaterLimit(list: Block[]): { cap: number | null; share: number | null } | null {
  const row = list.find((b) => b.block !== null)?.block;
  const cap = row?.on_water_cap ?? null;
  const share = row?.on_water_share ?? null;
  return cap === null && share === null ? null : { cap, share };
}

/**
 * Each offering's sailors on the water at once in a block, for `n` of each (cyc-seattle/platform#496): all of
 * them, or with a cap or share, the smaller, in whole sailors split among the offerings by their `n`.
 */
function onWater(list: Block[], n: (o: OfferingInPlan) => number): (o: OfferingInPlan) => number {
  const limit = onWaterLimit(list);
  if (limit === null) return n;
  const offerings = [...new Map(list.flatMap((b) => offeringsIn(b)).map((o) => [o.id, o])).values()];
  const total = sum(offerings.map(n));
  const most = Math.min(
    total,
    limit.cap ?? Infinity,
    limit.share === null ? Infinity : Math.ceil(limit.share * total - 1e-9),
  );
  // Infinite room, as when only boats given are checked, has no share to take.
  if (most >= total || !Number.isFinite(total)) return n;
  // Whole sailors, by largest remainder; the id settles a tie, so the rows' order can't.
  const exact = offerings.map((o) => {
    const x = (n(o) * most) / total;
    return { o, whole: Math.floor(x + 1e-9), part: x - Math.floor(x + 1e-9) };
  });
  const result = new Map(exact.map(({ o, whole }) => [o.id, whole]));
  let left = most - sum(result.values());
  for (const { o } of [...exact].sort((a, b) => b.part - a.part || a.o.id.localeCompare(b.o.id))) {
    if (left <= 0) break;
    result.set(o.id, result.get(o.id)! + 1);
    left -= 1;
  }
  return (o) => result.get(o.id) ?? n(o);
}

/** Whether the organization has the asset on `date`. */
function hasOn(asset: Asset, date: DateString): boolean {
  return (
    (asset.acquired_on == null || asset.acquired_on <= date) && (asset.disposed_on == null || date < asset.disposed_on)
  );
}

function groupBy<T>(rows: T[], key: (row: T) => Id): Map<Id, T[]> {
  const groups = new Map<Id, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

export class Staffing {
  private readonly ctx: Context;
  private readonly warned = new Set<string>();

  /** The providers whose boats are the organization's own. */
  private readonly ownProviders: Set<Id>;

  /** Takes the costs a program area pays, to divide among its offerings once theirs are in. */
  private readonly booker: CostCenterBooker;

  constructor(ctx: Context, booker: CostCenterBooker) {
    this.ctx = ctx;
    this.booker = booker;
    this.ownProviders = new Set(ctx.data.plan_boat_providers.filter((p) => p.owned_by_organization).map((p) => p.id));
  }

  /** Warns once for each row and plan, about the first date it's seen on. */
  private warnOnce(code: string, message: string, key: string, scope: WarningScope = {}): void {
    const id = `${code}|${key}|${scope.plan_id ?? ""}`;
    if (this.warned.has(id)) return;
    this.warned.add(id);
    this.ctx.warn(code, message, key, scope);
  }

  /**
   * Gathers each activity's staff and boats, and who pays for them. An activity with an offering is its
   * offering's. One with none is shared by its block's offerings, by their participants, each offering
   * counted once and its share split among its activities in the block.
   */
  private blocks(scheduled: ScheduledActivity[]): Map<Id, Block> {
    const { data } = this.ctx;
    const staff = groupBy(data.plan_activity_staff, (r) => r.activity_id);
    const boats = groupBy(data.plan_activity_boats, (r) => r.activity_id);
    const rows = new Map(data.plan_activity_blocks.map((b) => [b.id, b]));
    const blockOf = new Map<ScheduledActivity, PlanActivityBlock | null>();
    const members = new Map<Id, ScheduledActivity[]>();
    for (const a of scheduled) {
      const id = a.stored.block_id;
      const row = id == null ? undefined : rows.get(id);
      if (id != null && row === undefined) {
        this.ctx.warn("unknown_block", `${activityName(this.ctx, a)} is in a missing block.`, a.stored.id);
      }
      if (row !== undefined && row.date !== a.date) {
        this.ctx.warn(
          "block_date_mismatch",
          `${activityName(this.ctx, a)} is in ${row.name}, on ${dayOf(row.date)}.`,
          a.stored.id,
          { plan_id: a.stored.plan_id, date: a.date },
        );
      }
      // An activity with no offering in a missing block has no one to pay for it.
      if (row === undefined && a.offering === null) continue;
      blockOf.set(a, row ?? null);
      if (row !== undefined) members.set(row.id, [...(members.get(row.id) ?? []), a]);
    }

    const areas = new Map<Id, Id | null>();
    for (const [id, list] of members) areas.set(id, this.areaOf(rows.get(id)!, list));

    const result = new Map<Id, Block>();
    for (const [a, row] of blockOf) {
      let shares: Map<ScheduledActivity, number>;
      if (a.offering !== null) {
        shares = new Map([[a, 1]]);
      } else {
        const list = (members.get(row!.id) ?? []).filter((m) => m.offering !== null);
        // Each offering's participants count once, split among its activities in the block.
        const enrollment = (m: ScheduledActivity) => this.ctx.enrollment.get(m.offering!.id) ?? 0;
        const byOffering = groupBy(list, (m) => m.offering!.id);
        const total = sum([...byOffering.values()].map((own) => enrollment(own[0]!)));
        shares = new Map(
          list.map((m) => [
            m,
            (total > 0 ? enrollment(m) / total : 1 / byOffering.size) / byOffering.get(m.offering!.id)!.length,
          ]),
        );
      }
      result.set(a.stored.id, {
        activity: a,
        block: row,
        group: row?.id ?? a.stored.id,
        name: row?.name ?? this.ctx.offeringName(a.offering!),
        plan_id: a.stored.plan_id,
        date: a.date as DateString,
        start: a.start_minutes,
        end: a.end_minutes,
        paid_minutes: a.paid_minutes,
        water: a.water_start_minutes === null ? null : { start: a.water_start_minutes, end: a.water_end_minutes },
        uses_boats: a.uses_boats,
        staff: staff.get(a.stored.id) ?? [],
        boats: this.byClass(boats.get(a.stored.id) ?? []),
        boatRows: boats.get(a.stored.id) ?? [],
        shares,
        members: [...shares.keys()],
        area: a.offering === null ? (areas.get(row!.id) ?? null) : null,
      });
    }
    return result;
  }

  /**
   * The program area that pays for a block's activities with no offering: its own, when none of its activities has an
   * offering. A block with offerings shares its costs among them, and one with neither costs nothing.
   */
  private areaOf(row: PlanActivityBlock, list: ScheduledActivity[]): Id | null {
    const scope = { plan_id: row.plan_id, date: row.date };
    const area = row.program_area_id ?? null;
    const name = area === null ? undefined : this.ctx.areas.get(area)?.name;
    if (list.some((a) => a.offering !== null)) {
      if (area !== null) {
        this.ctx.warn(
          "block_area_ignored",
          `${row.name} names ${name ?? "a program area"}, but its own offerings share its costs, so ` +
            `${name ?? "the area"} doesn't.`,
          row.id,
          scope,
        );
      }
      return null;
    }
    if (area !== null && name === undefined) {
      this.ctx.warn("unknown_cost_center", `${row.name}'s program area ${area} isn't in the plan.`, row.id, scope);
    }
    if (area === null || name === undefined) {
      this.ctx.warn(
        "block_without_payer",
        `${row.name} on ${dayOf(row.date)} has no offerings or program area, so its activities cost nothing.`,
        row.id,
        scope,
      );
      return null;
    }
    return area;
  }

  /** Boat rows by class, split into the organization's own and every other provider's. */
  private byClass(rows: PlanActivityBoats[]): BoatsGiven[] {
    const owned = this.ownProviders;
    const result = new Map<Id, BoatsGiven>();
    for (const r of rows) {
      const given = result.get(r.boat_class_id) ?? { boat_class_id: r.boat_class_id, ours: 0, others: 0 };
      if (owned.has(r.provider_id)) given.ours += r.count;
      else given.others += r.count;
      result.set(r.boat_class_id, given);
    }
    return [...result.values()];
  }

  /** Each program's settings, by its product. */
  private programs(): Map<Id, PlanProgram> {
    return new Map(this.ctx.data.plan_programs.map((p) => [p.product_id, p]));
  }

  /** The seats an activity's boats give, every provider's, or 0 when it uses none. */
  private seatsOf(block: Block, warn = false): number {
    if (!block.uses_boats) return 0;
    const classes = new Map(this.ctx.data.boat_classes.map((c) => [c.id, c]));
    let seats = 0;
    for (const b of block.boats) {
      // A powerboat's class takes 0, without a warning.
      const perBoat = classes.get(b.boat_class_id)?.max_capacity;
      if (perBoat == null) {
        if (warn) {
          this.warnOnce(
            "no_max_capacity",
            `Add ${classes.get(b.boat_class_id)?.name ?? b.boat_class_id}'s max capacity to check there are enough.`,
            b.boat_class_id,
            { plan_id: block.plan_id, date: block.date },
          );
        }
        continue;
      }
      seats += (b.ours + b.others) * perBoat;
    }
    return seats;
  }

  /**
   * The participants an activity's sailboats seat: its offering's `n`, or, for one with no offering, what
   * the seats of its block's own activities leave of each offering's `n`.
   */
  private participantsFor(block: Block, list: Block[], n: (o: OfferingInPlan) => number): number {
    if (block.activity.offering !== null) return offeringsIn(block).length === 0 ? 0 : n(block.activity.offering);
    const own = this.ownSeats(list);
    return sum(offeringsIn(block).map((o) => Math.max(0, n(o) - (own.get(o.id) ?? 0))));
  }

  /** The most seats each offering's own activities give at once, by its id. */
  private ownSeats(list: Block[]): Map<Id, number> {
    const result = new Map<Id, number>();
    for (const b of list) {
      const o = b.activity.offering;
      if (o !== null) result.set(o.id, Math.max(result.get(o.id) ?? 0, this.seatsOf(b)));
    }
    return result;
  }

  /**
   * Records the most participants of each offering its block's seats take with every other offering
   * full. An activity's seats take its own offering's participants; a shared one's take any offering's
   * that its own activities' don't. Coaches don't limit it, since more can always be hired.
   */
  private checkCapacity(list: Block[], allocated: Map<Id, number>): void {
    const { ctx } = this;
    if (!list.some((b) => b.uses_boats)) return;
    const offerings = [...new Map(list.flatMap((b) => offeringsIn(b)).map((o) => [o.id, o])).values()];
    const most = (o: OfferingInPlan) => ctx.capacity.get(o.id) ?? 0;
    const warns = sum(offerings.map(most)) > 0;
    for (const b of list) this.seatsOf(b, warns);
    const own = this.ownSeats(list);
    const shared = Math.max(0, ...list.filter((b) => b.activity.offering === null).map((b) => this.seatsOf(b)));
    const ownOf = (o: OfferingInPlan) => own.get(o.id) ?? 0;
    const limited = onWaterLimit(list) !== null;
    // What's left for each offering once the others are full.
    for (const o of offerings) {
      let n: number;
      if (!limited) {
        const others = sum(offerings.filter((p) => p !== o).map((p) => Math.max(0, most(p) - ownOf(p))));
        n = ownOf(o) + Math.max(0, shared - others);
      } else {
        // The seats take only the sailors on the water, so the most is the largest enrollment whose sailors on the
        // water still fit, found by halving; none when the seats always fit them, as under a cap they can seat.
        const fits = (e: number) => {
          const on = onWater(list, (p) => (p === o ? e : most(p)));
          const others = sum(offerings.filter((p) => p !== o).map((p) => Math.max(0, on(p) - ownOf(p))));
          return Math.max(0, on(o) - ownOf(o)) <= Math.max(0, shared - others);
        };
        if (fits(UNLIMITED)) continue;
        let [low, high] = [0, UNLIMITED];
        while (high - low > 1) {
          const mid = Math.floor((low + high) / 2);
          if (fits(mid)) low = mid;
          else high = mid;
        }
        n = low;
      }
      allocated.set(o.id, Math.min(allocated.get(o.id) ?? Infinity, n));
    }
  }

  /**
   * An error where a block's boats seat fewer than its participants expected: for each offering, its own
   * activities' seats, and a shared activity's seats for what those leave. With a shared activity, the
   * error is the block's, since any offering's sailors can take its seats. The other boat checks assume
   * a block gets more of the boats it's given, but the P&L costs only those.
   */
  private checkSeats(blocks: Block[]): void {
    const { ctx } = this;
    for (const list of groupBy(blocks, (b) => b.group).values()) {
      // A block given no sailboats yet isn't allocated, as `ownedFor` treats it.
      if (!list.some((b) => this.seatsOf(b) > 0)) continue;
      const first = list[0]!;
      const scope = { plan_id: first.plan_id, date: first.date, severity: "error" as const };
      const expected = onWater(list, (o) => ctx.enrollment.get(o.id) ?? 0);
      const sailors = onWaterLimit(list) === null ? "sailors expected" : "sailors on the water";
      const offerings = [
        ...new Map(list.filter((b) => b.uses_boats).flatMap((b) => offeringsIn(b).map((o) => [o.id, o]))).values(),
      ];
      const own = this.ownSeats(list);
      const ownOf = (o: OfferingInPlan) => own.get(o.id) ?? 0;
      const shared = Math.max(0, ...list.filter((b) => b.activity.offering === null).map((b) => this.seatsOf(b)));
      if (shared > 0) {
        const left = sum(offerings.map((o) => Math.max(0, expected(o) - ownOf(o))));
        if (left <= shared) continue;
        const seats = sum(offerings.map((o) => Math.min(expected(o), ownOf(o)))) + shared;
        const total = sum(offerings.map(expected));
        ctx.warn(
          "boats_seat_too_few",
          `${first.name}'s boats seat ${seats} of the ${total} ${sailors}.`,
          first.group,
          scope,
        );
        continue;
      }
      for (const o of offerings) {
        if (ownOf(o) >= expected(o)) continue;
        const where = first.block === null ? "" : `${first.name}: `;
        ctx.warn(
          "boats_seat_too_few",
          `${where}${ctx.offeringName(o)}'s boats seat ${ownOf(o)} of the ${expected(o)} ${sailors}.`,
          first.group,
          scope,
        );
      }
    }
  }

  /** How many boats of each class the organization has on `date`. */
  private ownedOn(date: DateString): Map<Id, number> {
    const assets = new Map(this.ctx.data.assets.map((a) => [a.id, a]));
    const result = new Map<Id, number>();
    for (const b of this.ctx.data.boats) {
      const asset = assets.get(b.asset_id);
      if (asset !== undefined && hasOn(asset, date))
        result.set(b.boat_class_id, (result.get(b.boat_class_id) ?? 0) + 1);
    }
    return result;
  }

  /**
   * The boats of each class an activity that uses boats would need of the organization's own for `most`
   * of the participants it seats (`participantsFor`): every offering full, or the participants expected.
   * Its sailboats are what it's given, and more of one class if their seats, with other providers' boats,
   * are too few, unless a shared activity in its block has sailboats to seat them. Other providers' boats stay
   * as given. Powerboats are checked by `checkPowerboats`.
   */
  private ownedFor(block: Block, list: Block[], most: (o: OfferingInPlan) => number): Map<Id, number> {
    const result = new Map<Id, number>();
    if (!block.uses_boats) return result;
    const { ctx } = this;
    const capacity = new Map(ctx.data.boat_classes.map((c) => [c.id, c.max_capacity]));
    const given = (b: BoatsGiven) => b.ours + b.others;
    const sailboats = block.boats.filter((b) => (capacity.get(b.boat_class_id) ?? 0) > 0);
    for (const b of sailboats) result.set(b.boat_class_id, b.ours);
    const sharedSeats = list.some(
      (x) =>
        x.activity.offering === null && x.uses_boats && x.boats.some((b) => (capacity.get(b.boat_class_id) ?? 0) > 0),
    );
    if (block.activity.offering !== null && sharedSeats) return result;
    // The seats it's short come in the fewest more of the organization's boats: of the class it gives that seats
    // the most, of those, the one it gives most of (cyc-seattle/platform#313), then the one it has most of that
    // day. The class's id settles the rest, so the rows' order can't. Only when it gives no sailboats of its own
    // does another provider's class grow, since another provider can supply more.
    const short =
      this.participantsFor(block, list, most) - sum(sailboats.map((b) => given(b) * capacity.get(b.boat_class_id)!));
    const perBoat = (b: BoatsGiven) => capacity.get(b.boat_class_id)!;
    const owned = this.ownedOn(block.date);
    const ours = sailboats.some((b) => b.ours > 0);
    const offered = (b: BoatsGiven) => (ours ? b.ours : given(b));
    const rank = (b: BoatsGiven) => [perBoat(b), offered(b), owned.get(b.boat_class_id) ?? 0];
    const before = (x: BoatsGiven, b: BoatsGiven) => {
      const [rx, rb] = [rank(x), rank(b)];
      const i = rx.findIndex((n, j) => n !== rb[j]);
      return i >= 0 ? rx[i]! > rb[i]! : x.boat_class_id <= b.boat_class_id;
    };
    const roomiest = sailboats
      .filter((b) => offered(b) > 0)
      .reduce<BoatsGiven | undefined>((x, b) => (x && before(x, b) ? x : b), undefined);
    if (short > 0 && roomiest !== undefined) {
      const id = roomiest.boat_class_id;
      result.set(id, result.get(id)! + Math.ceil(short / perBoat(roomiest) - 1e-9));
    }
    return result;
  }

  /** Costs on activities several offerings share, by line and offerings, to split once they're all in. */
  private readonly shared = new Map<
    string,
    {
      input: Omit<EntryInput, "terms" | "cost_center_id">;
      terms: Term[];
      weights: Map<Id, number>;
      hours: number;
      area: Id | null;
    }
  >();

  /**
   * Books a cost on an activity: on its offering, or, for an activity its block's offerings share, with the rest of
   * the same line those offerings share, which `bookShared` splits among them. One its block's program area pays goes
   * with the rest of that area's line.
   */
  private book(
    block: Block,
    account: Id | undefined,
    terms: Term[],
    line: string,
    name: string,
    { wages = false, paidHours = 0, excludedFromMtdc = false } = {},
  ): void {
    if (terms.length === 0 || account === undefined) return;
    if (block.area !== null) {
      // An area's offerings get one line for each of its blocks, so a statement says what it's for.
      line = `block:${block.block!.id}:${line}`;
      name = `${block.name}: ${name}`;
    }
    const input = {
      cost_center_type: "offering" as const,
      account_id: account,
      function: this.ctx.functionFor(account, null, "offering"),
      line_name: name,
      wages,
      excluded_from_mtdc: excludedFromMtdc,
    };
    const own = block.activity.offering;
    if (own !== null) {
      this.ctx.book({
        ...input,
        cost_center_id: own.id,
        line_key: `${line}:${own.id}`,
        line_kind: line,
        terms,
        paid_hours: paidHours,
      });
      return;
    }
    const weights = new Map<Id, number>();
    for (const m of block.members) weights.set(m.offering!.id, this.ctx.enrollment.get(m.offering!.id) ?? 0);
    const id = [
      line,
      account,
      excludedFromMtdc,
      block.area ?? "",
      ...[...weights].sort(([a], [b]) => a.localeCompare(b)).flat(),
    ].join("|");
    const group = this.shared.get(id) ?? {
      input: { ...input, line_key: line, paid_hours: 0 },
      terms: [],
      weights,
      hours: 0,
      area: block.area,
    };
    group.terms.push(...terms);
    group.hours += paidHours;
    this.shared.set(id, group);
  }

  /**
   * Splits each line of shared activities' costs among the offerings that share them, by target enrollment, or evenly
   * when none has any, rounded as `splitTerms` rounds. A program area's line goes to the booker, which divides it among
   * the area's offerings by MTDC.
   */
  private bookShared(): void {
    for (const { input, terms, weights, hours, area } of this.shared.values()) {
      if (area !== null) {
        this.booker.add({
          ...input,
          cost_center_type: "program_area",
          cost_center_id: area,
          line_key: input.line_key,
          terms,
          paid_hours: hours,
        });
        continue;
      }
      const merged = mergeTerms(terms);
      const total = merged.reduce((t, term) => t + termCents(term), 0);
      if (total === 0) continue;
      const detail = explainTerms(merged);
      const offerings = [...weights.keys()];
      const enrolled = sum(weights.values());
      const whole = addSharedCost(this.ctx, {
        name: input.line_name,
        amount_cents: total,
        how: settledAt(mergeHows(merged.map((term) => term.how!)), total),
        split_by: enrolled > 0 ? "target_enrollment" : "evenly",
        split_total: enrolled > 0 ? enrolled : offerings.length,
        cost_center_type: "offering",
        cost_center_id: offerings[0] ?? null,
      });
      const wholeHow = this.ctx.sharedCosts[whole]!.how;
      const shares = splitTerms(
        total,
        offerings.map((o) => ({
          key: input.line_key,
          formula:
            enrolled > 0
              ? {
                  times: [money(total, "shared activities"), count(weights.get(o)!, "target enrollment")],
                  per: [count(enrolled, "target enrollment")],
                }
              : { times: [money(total, "shared activities")], per: [count(offerings.length, "offerings")] },
          detail,
          how: shareOf(
            { shared_cost_index: whole },
            wholeHow,
            total,
            enrolled > 0 ? weights.get(o)! : 1,
            enrolled > 0 ? enrolled : offerings.length,
          ),
        })),
      );
      shares.forEach((term, i) => {
        const o = offerings[i]!;
        this.ctx.book({
          ...input,
          cost_center_id: o,
          line_key: `${input.line_key}:${o}`,
          line_kind: input.line_key,
          terms: [term],
          paid_hours: hours * (enrolled > 0 ? weights.get(o)! / enrolled : 1 / offerings.length),
        });
      });
    }
    this.shared.clear();
  }

  /**
   * Charges each provider's day rate for a boat class once a day, for the most of its boats of the class out at
   * once that day, from their activities' start to end, shared among the activities that use them by how many each
   * does. A class it has no rate for is free. The cost is a rental, so it's left out of MTDC (2 CFR 200.1).
   */
  private bookProviderDays(blocks: Block[]): void {
    const { ctx } = this;
    const providers = new Map(ctx.data.plan_boat_providers.map((p) => [p.id, p]));
    const rates = new Map(ctx.data.plan_boat_provider_rates.map((r) => [`${r.provider_id}:${r.boat_class_id}`, r]));
    const classes = new Map(ctx.data.boat_classes.map((c) => [c.id, c]));
    for (const list of groupBy(blocks, (b) => b.date).values()) {
      const used = list.flatMap((block) =>
        block.boatRows.flatMap((b) => {
          const key = `${b.provider_id}:${b.boat_class_id}`;
          return b.count > 0 && rates.has(key) ? [{ block, key, n: b.count }] : [];
        }),
      );
      for (const [key, uses] of groupBy(used, (u) => u.key)) {
        const rate = rates.get(key)!;
        const name = classes.get(rate.boat_class_id)?.name ?? rate.boat_class_id;
        const line = `boat_days:${key}`;
        const lineName = `Boats from ${providers.get(rate.provider_id)?.name ?? "another provider"}: ${name}`;
        const most = peakOf(uses, edgesOf(uses.map((u) => u.block)), (u, at) => (onAt(u.block, at) ? u.n : 0)).total;
        const day: Term = {
          key: line,
          formula: { times: [count(most, `${name} days`), money(rate.per_day_cents)] },
          adds: 0,
          how: atRate(most, "boat days", rate.per_day_cents),
        };
        const total = sum(uses.map((u) => u.n));
        const account = ctx.costAccount("resources");
        if (uses.length === 1) {
          this.book(uses[0]!.block, account, [day], line, lineName, { excludedFromMtdc: true });
          continue;
        }
        // Activities using the provider's boats of the class that day share their cost by how many each uses.
        const dayCents = termCents(day);
        const first = uses[0]!.block;
        const whole = addSharedCost(ctx, {
          name: `${lineName} on ${dayOf(list[0]!.date)}`,
          amount_cents: dayCents,
          how: settledAt(day.how!, dayCents),
          split_by: "boats",
          split_total: total,
          ...(first.area !== null
            ? { cost_center_type: "program_area" as const, cost_center_id: first.area }
            : {
                cost_center_type: "offering" as const,
                cost_center_id: first.activity.offering?.id ?? first.members[0]?.offering?.id ?? null,
              }),
        });
        const shares = splitTerms(
          dayCents,
          uses.map(({ n }) => ({
            key: `${line}:${list[0]!.date}`,
            formula: {
              times: [money(dayCents, "boats that day"), count(n, pluralOf(name))],
              per: [count(total, `${pluralOf(name)} out`)],
            },
            detail: termSteps(day, dayCents),
            how: shareOf({ shared_cost_index: whole }, ctx.sharedCosts[whole]!.how, dayCents, n, total),
          })),
        );
        uses.forEach(({ block }, i) =>
          this.book(block, account, [shares[i]!], line, lineName, { excludedFromMtdc: true }),
        );
      }
    }
  }

  /**
   * Warns when more of the organization's boats of one class are given to activities at once on a date
   * than it has that day on the asset list, and else when it hasn't enough for every activity to run
   * full (cyc-seattle/platform#294): an error when it hasn't enough even for the sailors expected
   * (cyc-seattle/platform#313). Every class that seats no sailors is a powerboat, and any coach
   * boat can stand in for another, so they're counted together; only `checkPowerboats` finds them
   * short. A sailboat class that runs short
   * is covered by spare boats of the other classes a program in the block can sail, and, when it's short
   * of boats needed, only for that program's sailors (cyc-seattle/platform#313). Other providers' boats don't count. A
   * class it has none of that day comes only from other providers, and more can. Each warning is the organization's,
   * one a day for each class, naming no block. Returns the dates with more powerboats given than it has.
   */
  private checkInventory(blocks: Block[]): Set<string> {
    const { ctx } = this;
    const dates = groupBy(blocks, (b) => b.date);
    const classes = new Map(ctx.data.boat_classes.map((c) => [c.id, c]));
    const POWERBOATS = "powerboats";
    // What a class is counted as: itself, or every powerboat together.
    const kindOf = (id: Id) => (classes.get(id)?.max_capacity === 0 ? POWERBOATS : id);
    const nameOf = (kind: string) => (kind === POWERBOATS ? "powerboat" : (classes.get(kind)?.name ?? kind));
    const countIn = (n: number, kind: string) =>
      kind === POWERBOATS ? `${n} powerboat${n === 1 ? "" : "s"}` : countOf(n, nameOf(kind));
    const assets = new Map(ctx.data.assets.map((a) => [a.id, a]));
    const boats = ctx.data.boats.flatMap((b) => {
      const asset = assets.get(b.asset_id);
      return asset === undefined ? [] : [{ asset, kind: kindOf(b.boat_class_id) }];
    });
    const groups = groupBy(blocks, (b) => b.group);
    const ownedAt = (n: (o: OfferingInPlan) => number) =>
      new Map(blocks.map((b) => [b, this.ownedFor(b, groups.get(b.group)!, onWater(groups.get(b.group)!, n))]));
    // How many boats of a kind a block needs, of those it needs of each class.
    const needOf = (need: Map<Block, Map<Id, number>>) => (b: Block, kind: string) =>
      sum([...need.get(b)!].filter(([id]) => kindOf(id) === kind).map(([, n]) => n));
    const atMax = ownedAt((o) => ctx.capacity.get(o.id) ?? 0);
    const expected = ownedAt((o) => ctx.enrollment.get(o.id) ?? 0);
    const organization = ctx.data.organization.name;
    const sails = new Map<Id, Set<Id>>();
    const productOf = new Map((ctx.data.programs ?? []).map((p) => [p.id, p.product_id]));
    for (const row of ctx.data.program_boat_classes ?? []) {
      const product = productOf.get(row.program_id);
      if (product == null) continue;
      sails.set(product, (sails.get(product) ?? new Set()).add(row.boat_class_id));
    }
    /**
     * The classes that can stand in for `kind` on a block, and the most seats each can take: the `most`
     * participants of its programs that can sail the class, less the seats of it the block is given.
     */
    const standIns = (block: Block, kind: string, most: (o: OfferingInPlan) => number) => {
      const offerings = offeringsIn(block);
      const ids = new Set(offerings.flatMap((o) => [...(sails.get(o.product_id) ?? [])]));
      return [...ids]
        .filter((id) => id !== kind && (classes.get(id)?.max_capacity ?? 0) > 0)
        .sort()
        .map((id) => {
          const sailors = sum(offerings.filter((o) => sails.get(o.product_id)?.has(id)).map(most));
          const taken = sum(
            block.boats
              .filter((b) => b.boat_class_id === id)
              .map((b) => (b.ours + b.others) * classes.get(id)!.max_capacity!),
          );
          return { id, room: sailors - taken };
        });
    };
    // Boats given stand in boat for boat; boats needed, only for the sailors who can sail the class.
    const full = (o: OfferingInPlan) => ctx.capacity.get(o.id) ?? 0;
    const enrolled = (o: OfferingInPlan) => ctx.enrollment.get(o.id) ?? 0;
    const over: Shortage[] = [];
    const tooFew: Shortage[] = [];
    const powerboatsOver = new Set<string>();
    for (const [date, list] of dates) {
      const has = (a: Asset) => hasOn(a, date);
      // A block's boats are out from its start to its end, on the water or not (cyc-seattle/platform#544).
      const edges = edgesOf(list);
      const peak = (used: (b: Block) => number) => peakOf(list, edges, (b, at) => (onAt(b, at) ? used(b) : 0));
      const haveOf = (kind: string) => boats.filter((b) => b.kind === kind && has(b.asset)).length;
      // Boats each check has already borrowed from a class on this date, so none is lent twice.
      const lent = new Map<string, Map<string, number>>();
      /**
       * Whether spare boats of the classes that can stand in seat the `short` boats of `kind` that
       * the blocks `at` use. A class's spare boats are those the organization has that day, less the
       * most of them `used` at once that day. A block lends out no more seats than its own boats take.
       */
      const covered = (
        kind: string,
        short: number,
        at: { item: Block; n: number }[],
        used: (b: Block, kind: string) => number,
        check: string,
        most: (o: OfferingInPlan) => number,
      ) => {
        const perBoat = classes.get(kind)?.max_capacity ?? 0;
        if (kind === POWERBOATS || perBoat <= 0) return false;
        const done = lent.get(check) ?? new Map<string, number>();
        const borrowed = new Map<string, number>();
        let seats = short * perBoat;
        for (const { item: block, n } of at) {
          let own = n * perBoat;
          for (const { id, room } of standIns(block, kind, onWater(groups.get(block.group)!, most))) {
            if (seats <= 0 || own <= 0) break;
            const takes = classes.get(id)!.max_capacity!;
            const spare = haveOf(id) - peak((b) => used(b, id)).total - (done.get(id) ?? 0) - (borrowed.get(id) ?? 0);
            const n = Math.min(spare, Math.ceil(Math.min(seats, own, room) / takes));
            if (n <= 0) continue;
            borrowed.set(id, (borrowed.get(id) ?? 0) + n);
            seats -= n * takes;
            own -= n * takes;
          }
        }
        if (seats > 0) return false;
        for (const [id, n] of borrowed) done.set(id, (done.get(id) ?? 0) + n);
        lent.set(check, done);
        return true;
      };
      const given = (b: Block, kind: string) =>
        sum(b.boats.filter((x) => kindOf(x.boat_class_id) === kind).map((x) => x.ours));
      // One for the organization, about what's short, at the moment the most are out, in each plan out then.
      const shortage = (kind: string, most: Peak<Block>, detail: string, severity: WarningSeverity) => ({
        date: date as DateString,
        subject: kind,
        times: timesOf(most.start, most.end),
        detail: `${detail} ${organization} has ${haveOf(kind)}.`,
        severity,
        plans: new Set(most.at.map((o) => o.item.plan_id)),
      });
      const kinds = new Set(
        list.flatMap((b) => [...b.boats.map((x) => kindOf(x.boat_class_id)), ...[...atMax.get(b)!.keys()].map(kindOf)]),
      );
      for (const kind of kinds) {
        const have = haveOf(kind);
        const out = peak((b) => given(b, kind));
        if (out.total > have && !covered(kind, out.total - have, out.at, given, "given", () => Infinity)) {
          over.push(shortage(kind, out, `${countIn(out.total, kind)} out at once.`, "warning"));
          if (kind === POWERBOATS) powerboatsOver.add(date);
          continue;
        }
        if (have === 0) continue;
        const short = (
          need: Map<Block, Map<Id, number>>,
          when: string,
          severity: WarningSeverity,
          check: string,
          most: (o: OfferingInPlan) => number,
        ) => {
          const needed = needOf(need);
          const top = peak((b) => needed(b, kind));
          if (top.total <= have) return false;
          if (covered(kind, top.total - have, top.at, needed, check, most)) return false;
          tooFew.push(shortage(kind, top, `${countIn(top.total, kind)} needed ${when}.`, severity));
          return true;
        };
        if (!short(expected, "for the sailors expected", "error", "expected", enrolled))
          short(atMax, "if every program fills", "warning", "max", full);
      }
    }
    warnEachDay(ctx, "over_inventory_boats", over);
    warnEachDay(ctx, "short_of_boats", tooFew);
    return powerboatsOver;
  }

  /**
   * The sailboats of each class an activity that uses boats has on the water for `participants`: other providers' boats
   * first, then the roomiest classes of the organization's it's given, until they seat them. With `every`, all it's given.
   * Either way, if they seat too few, more of the roomiest class it's given, as `ownedFor` adds.
   */
  private sailboatsFor(block: Block, participants: number, every: boolean): Map<Id, number> {
    const result = new Map<Id, number>();
    if (!block.uses_boats) return result;
    const capacity = new Map(this.ctx.data.boat_classes.map((c) => [c.id, c.max_capacity ?? 0]));
    const rows = block.boats.filter((b) => (capacity.get(b.boat_class_id) ?? 0) > 0);
    const roomiest = (n: (b: BoatsGiven) => number) =>
      rows
        .map((b) => ({ id: b.boat_class_id, perBoat: capacity.get(b.boat_class_id)!, n: n(b) }))
        .filter((g) => g.n > 0)
        .sort((x, y) => y.perBoat - x.perBoat || y.n - x.n || x.id.localeCompare(y.id));
    const given = roomiest((b) => b.ours);
    const brought = roomiest((b) => b.others);
    const add = (id: Id, n: number) => {
      if (n > 0) result.set(id, (result.get(id) ?? 0) + n);
    };
    let left = participants;
    for (const g of [...brought, ...given]) {
      const n = every ? g.n : Math.min(g.n, Math.max(0, Math.ceil(left / g.perBoat - 1e-9)));
      add(g.id, n);
      left -= n * g.perBoat;
    }
    const more = given[0] ?? brought[0];
    if (left > 0 && more !== undefined) add(more.id, Math.ceil(left / more.perBoat - 1e-9));
    return result;
  }

  /**
   * Warns when, at some moment, a block's activities under way have fewer staff than their programs'
   * `sailors_per_coach` need for the participants expected then. Staff are on for their activity's whole time. Staff
   * are hired to match enrollment, so there's no check of every offering full. Any staff on them count, salaried or
   * not, and travel, setup and clean up need none. A program with no `sailors_per_coach` needs none.
   */
  private checkStaff(blocks: Block[], programs: Map<Id, PlanProgram>): void {
    const { ctx } = this;
    const found: Shortage[] = [];
    for (const list of groupBy(blocks, (b) => b.group).values()) {
      const needed = (at: Block[], most: (o: OfferingInPlan) => number) =>
        sum(
          [
            ...new Map(
              at.flatMap((b) => (b.activity.offering === null ? [] : offeringsIn(b))).map((o) => [o.id, o]),
            ).values(),
          ].map((o) => {
            const perCoach = programs.get(o.product_id)?.sailors_per_coach;
            return perCoach == null || perCoach <= 0 ? 0 : most(o) / perCoach;
          }),
        );
      const has = (at: Block[]) => sum(at.flatMap((b) => b.staff.map((s) => Math.max(0, s.count))));
      const expected = onWater(list, (o) => ctx.enrollment.get(o.id) ?? 0);
      for (const r of shortRanges(list, (at) => needed(at, expected), has)) {
        found.push({
          date: list[0]!.date,
          subject: list[0]!.group,
          times: timesOf(r.start, r.end),
          detail: `${list[0]!.name} needs ${r.needed} staff. It has ${r.given}.`,
          severity: "error",
          plans: new Set(r.at.map((b) => b.plan_id)),
        });
      }
    }
    warnByDays(ctx, "short_of_staff", found);
  }

  /**
   * Warns when too few powerboats are on the water for the sailboats there, each activity's boats on the water for its
   * on-water times, and none for one without them. A block's powerboats cover only its own sailboats, since the plan
   * doesn't say where a block is. At each moment of a date, a block's activities on the water then need, together, Σ (each one's sailboats ÷ its strictest
   * program's `sailboats_per_powerboat`), rounded up, and it's short when that's more than the powerboats it's given:
   * an error, for the sailboats the participants expected need. Powerboats given grow with enrollment, as staff do,
   * so with every offering full, every block out at once is checked together only against the powerboats the
   * organization has: one warning for the organization, unless `over` already has the date for powerboats given
   * beyond it. A program with no ratio needs none, with a data warning.
   */
  private checkPowerboats(blocks: Block[], programs: Map<Id, PlanProgram>, over: Set<string>): void {
    const { ctx } = this;
    const classes = new Map(ctx.data.boat_classes.map((c) => [c.id, c]));
    const isPowerboat = (id: Id) => classes.get(id)?.max_capacity === 0;
    const assets = new Map(ctx.data.assets.map((a) => [a.id, a]));
    const powerboats = ctx.data.boats.flatMap((b) => {
      const asset = assets.get(b.asset_id);
      return asset !== undefined && isPowerboat(b.boat_class_id) ? [asset] : [];
    });
    const groups = groupBy(blocks, (b) => b.group);
    const organization = ctx.data.organization.name;
    const found: Shortage[] = [];
    const short: Shortage[] = [];
    for (const [date, list] of groupBy(blocks, (b) => b.date)) {
      const have = powerboats.filter((a) => hasOn(a, date)).length;
      const on = list.flatMap((block) => {
        const water = block.water;
        if (!block.uses_boats || water === null) return [];
        const offerings = offeringsIn(block);
        const group = groups.get(block.group)!;
        const full = sum(
          this.sailboatsFor(
            block,
            this.participantsFor(
              block,
              group,
              onWater(group, (o) => ctx.capacity.get(o.id) ?? 0),
            ),
            true,
          ).values(),
        );
        const powered = block.boats.filter((b) => isPowerboat(b.boat_class_id));
        const given = sum(powered.map((b) => b.ours + b.others));
        if (full === 0 && given === 0) return [];
        const ratios = offerings.flatMap((o) => {
          const ratio = programs.get(o.product_id)?.sailboats_per_powerboat;
          if (ratio != null && ratio > 0) return [ratio];
          if (full > 0) {
            const term = (ctx.data.plan_terms ?? []).find((t) => t.id === o.term_id)?.name;
            const program = `${termName(ctx.data.fiscal_year, term)} ${ctx.products.get(o.product_id)?.name ?? o.name}`;
            this.warnOnce(
              "no_sailboats_per_powerboat",
              `Add ${program}'s sailboats per powerboat to check there are enough powerboats.`,
              o.product_id,
              { plan_id: block.plan_id, date },
            );
          }
          return [];
        });
        const ratio = ratios.length === 0 ? null : Math.min(...ratios);
        const sailboats = this.sailboatsFor(
          block,
          this.participantsFor(
            block,
            group,
            onWater(group, (o) => ctx.enrollment.get(o.id) ?? 0),
          ),
          false,
        );
        return [
          {
            ...water,
            block,
            given,
            // Other providers' powerboats stay as given when every offering fills, as their sailboats do.
            lent: sum(powered.map((b) => b.others)),
            ratio,
            sailboats: ratio === null ? new Map<Id, number>() : sailboats,
            expected: ratio === null ? 0 : sum(sailboats.values()) / ratio,
            full: ratio === null ? 0 : full / ratio,
          },
        ];
      });
      type On = (typeof on)[number];
      // Each class's sailboats at a ratio, and the powerboats they need: "10 SailQubes at 8 per powerboat (1.25)".
      const terms = (at: On[]) => {
        const shares = new Map<string, { id: Id; n: number; ratio: number }>();
        for (const b of at) {
          for (const [id, n] of b.sailboats) {
            const key = `${id}|${b.ratio}`;
            const share = shares.get(key) ?? { id, n: 0, ratio: b.ratio! };
            share.n += n;
            shares.set(key, share);
          }
        }
        return [...shares.values()].map(
          ({ id, n, ratio }) =>
            `${countOf(n, classes.get(id)?.name ?? id)} at ${ratio} per powerboat (${round2(n / ratio)})`,
        );
      };
      const powerboatsIn = (n: number) => `${n} powerboat${n === 1 ? "" : "s"}`;
      for (const own of groupBy(on, (b) => b.block.group).values()) {
        const first = own[0]!.block;
        const ranges = shortRanges(
          own,
          (at) => sum(at.map((b) => b.expected)),
          (at) => sum(at.map((b) => b.given)),
        );
        for (const r of ranges) {
          found.push({
            date,
            subject: first.group,
            times: timesOf(r.start, r.end),
            detail: `${first.name} needs ${powerboatsIn(r.needed)} and has ${r.given}: ${listOf(terms(r.peak))}.`,
            severity: "error",
            plans: new Set(r.at.map((b) => b.block.plan_id)),
          });
        }
      }
      // Already more out than the organization has, which says it's short.
      if (have === 0 || over.has(date)) continue;
      const fleet = shortRanges(
        on,
        (at) => sum(at.map((b) => b.full)),
        (at) => have + sum(at.map((b) => b.lent)),
      );
      for (const r of fleet) {
        const more = r.given - have;
        const has = `${organization} has ${have}${more > 0 ? `, and ${more} more ${more === 1 ? "is" : "are"} given` : ""}.`;
        short.push({
          date,
          subject: "powerboats",
          times: timesOf(r.start, r.end),
          detail: `${powerboatsIn(r.needed)} needed if every program fills. ${has}`,
          severity: "warning",
          plans: new Set(r.at.map((b) => b.block.plan_id)),
        });
      }
    }
    warnByDays(ctx, "short_of_powerboats", found);
    warnEachDay(ctx, "short_of_powerboats", short);
  }

  /**
   * Warns when a salaried position coaches two blocks whose times overlap. It's still charged to
   * both. Returns each position's double-booked hours and dates.
   */
  private checkDoubleBooked(blocks: Block[]): Map<Id, DoubleBooked> {
    const byDay = new Map<string, Block[]>();
    // Setup and clean up, and an activity with no offering or times, never clash, as they didn't when they were a block's.
    for (const b of blocks.filter((b) => !aroundOnly(b) && !(b.activity.offering === null && b.start === null))) {
      for (const s of b.staff) {
        if (s.position_id == null || s.count <= 0) continue;
        const id = `${s.position_id}|${b.date}`;
        byDay.set(id, [...(byDay.get(id) ?? []), b]);
      }
    }
    const names = new Map(this.ctx.data.plan_salaried_positions.map((p) => [p.id, p.name]));
    const result = new Map<Id, DoubleBooked>();
    for (const [id, list] of byDay) {
      const [key, date] = id.split("|") as [Id, string];
      const clash = list.flatMap((x, i) =>
        list.slice(i + 1).flatMap((y) => (overlaps(x, y) ? [[x, y] as const] : [])),
      )[0];
      if (clash === undefined) continue;
      const hours = extraCoachMinutes(list) / 60;
      const total = result.get(key) ?? { hours: 0, dates: 0 };
      result.set(key, { hours: total.hours + hours, dates: total.dates + 1 });
      for (const plan of new Set(list.map((b) => b.plan_id))) {
        this.ctx.warn(
          "position_double_booked",
          `${names.get(key) ?? key} is on ${clash[0].name} and ${clash[1].name} at once` +
            (hours > 0 ? ` for ${round2(hours)} hours.` : "."),
          key,
          { plan_id: plan, date },
        );
      }
    }
    return result;
  }

  /**
   * Costs every block's staff and boats, and checks them against the limits. Without `checks`, it
   * skips the checks that only warn, for a calculation that reads only its costs.
   */
  run(
    scheduled: ScheduledActivity[],
    checks = true,
  ): {
    activities: ComputedActivity[];
    coaching: SalariedCoaching[];
    doubleBooked: Map<Id, DoubleBooked>;
    /** Each offering id's allocated capacity: the most participants its activities' boats can seat. */
    allocated: Map<Id, number>;
  } {
    const { ctx } = this;
    const blocks = this.blocks(scheduled);
    const programs = this.programs();
    const allocated = new Map<Id, number>();
    // By date, so a warning given once names the first date it's seen on.
    for (const list of groupBy(byDate(blocks), (b) => b.group).values()) this.checkCapacity(list, allocated);
    if (checks) {
      this.checkSeats(byDate(blocks));
      const powerboatsOver = this.checkInventory(byDate(blocks));
      this.checkStaff(byDate(blocks), programs);
      this.checkPowerboats(byDate(blocks), programs, powerboatsOver);
    }
    const doubleBooked = checks ? this.checkDoubleBooked([...blocks.values()]) : new Map<Id, DoubleBooked>();

    const coaching: SalariedCoaching[] = [];
    const rates = new Map(ctx.data.plan_staff_levels.map((l) => [l.staff_level_id, l.hourly_rate_cents]));
    const levelNames = new Map(ctx.data.staff_levels.map((l) => [l.id, l.name]));
    const positions = new Map(ctx.data.plan_salaried_positions.map((p) => [p.id, p]));
    const boatClasses = new Map(ctx.data.boat_classes.map((c) => [c.id, c]));
    const boatRates = new Map(ctx.data.plan_boat_rates.map((r) => [r.boat_class_id, r]));
    const given = new Map<ScheduledActivity, { coaches: number; boats: number }>();

    for (const block of byDate(blocks)) {
      const scope = { plan_id: block.plan_id, date: block.date };
      // Staff are paid for the whole activity, and its boats cost only while they're on the water.
      const paidHours = block.paid_minutes / 60;
      const waterHours = block.water === null || block.start === null ? 0 : minutesIn(block.water) / 60;

      const wageTerms: Term[] = [];
      // The hours paid at more than $0, which a payroll tax by the hour is charged on.
      let paid = 0;
      for (const s of block.staff) {
        if (s.count <= 0) continue;
        if (s.position_id != null) {
          const position = positions.get(s.position_id);
          if (s.pay === "hourly") {
            const hours = s.count * paidHours;
            const rate = position?.hourly_coaching_rate_cents;
            if (position !== undefined && rate == null) {
              this.warnOnce(
                "no_hourly_rate",
                `${position.name} has no hourly coaching rate, so its hours cost nothing.`,
                position.id,
                scope,
              );
            }
            if (position !== undefined && (rate ?? 0) > 0) {
              wageTerms.push({
                key: `position:${position.id}`,
                formula: { times: [count(hours, `${position.name} hours`), money(rate!)] },
                adds: 0,
                how: atRate(hours, "hours", rate!),
              });
              paid += hours;
            }
            for (const [a, share] of block.shares) {
              coaching.push({
                position_id: s.position_id,
                offering_id: a.offering!.id,
                hours: hours * share,
                pay: "hourly",
                wages: hours * share * (rate ?? 0),
              });
            }
            if (block.area !== null) {
              coaching.push({
                position_id: s.position_id,
                offering_id: null,
                program_area_id: block.area,
                hours,
                pay: "hourly",
                wages: hours * (rate ?? 0),
              });
            }
          } else {
            const hours = s.count * paidHours;
            for (const [a, share] of block.shares) {
              coaching.push({
                position_id: s.position_id,
                offering_id: a.offering!.id,
                hours: hours * share,
                pay: "salary",
                wages: 0,
              });
            }
            if (block.area !== null) {
              coaching.push({
                position_id: s.position_id,
                offering_id: null,
                program_area_id: block.area,
                hours,
                pay: "salary",
                wages: 0,
              });
            }
          }
          continue;
        }
        const rate = s.staff_level_id == null ? undefined : rates.get(s.staff_level_id);
        if (rate === undefined) {
          this.warnOnce(
            "unknown_staff_level",
            `${block.name}'s staff level has no rate, so they cost nothing.`,
            s.staff_level_id ?? s.id,
            scope,
          );
          continue;
        }
        if (rate > 0) {
          wageTerms.push({
            key: `level:${s.staff_level_id}`,
            formula: {
              times: [count(s.count * paidHours, `${levelNames.get(s.staff_level_id!) ?? "staff"} hours`), money(rate)],
            },
            adds: 0,
            how: atRate(s.count * paidHours, "hours", rate),
          });
          paid += s.count * paidHours;
        }
      }
      this.book(block, ctx.costAccount("coach_wages"), wageTerms, "coach_wages", "Coach wages", {
        wages: true,
        paidHours: paid,
      });

      for (const b of block.boats) {
        const rate = boatRates.get(b.boat_class_id);
        if (rate === undefined || b.ours <= 0 || !block.uses_boats || waterHours <= 0) continue;
        const boatClass = boatClasses.get(b.boat_class_id);
        const upkeep = rate.maintenance_per_boat_hour_cents + (rate.fuel_per_hour_cents ?? 0);
        if (upkeep === 0) continue;
        this.book(
          block,
          boatClass?.account_id ?? ctx.costAccount("boat_maintenance"),
          [
            {
              key: `boats:${b.boat_class_id}`,
              formula: {
                times: [
                  count(b.ours * waterHours, `${boatClass?.name ?? "boat"} hours`),
                  money(upkeep, "fuel and upkeep"),
                ],
              },
              adds: 0,
              how: atRate(b.ours * waterHours, "boat hours", upkeep),
            },
          ],
          `boats:${b.boat_class_id}`,
          `Boats: ${boatClass?.name ?? "boats"}`,
        );
      }

      const coaches = sum(block.staff.map((s) => s.count));
      const boats = sum(block.boats.map((b) => b.ours + b.others));
      for (const [a, share] of block.shares) {
        const was = given.get(a) ?? { coaches: 0, boats: 0 };
        given.set(a, { coaches: was.coaches + coaches * share, boats: was.boats + boats * share });
      }
    }

    this.bookProviderDays(byDate(blocks));

    this.bookCosts(blocks);
    this.bookShared();

    return {
      coaching,
      doubleBooked,
      allocated,
      activities: scheduled.map((a) => ({
        offering_id: a.offering?.id ?? null,
        activity_id: a.stored.id,
        date: a.date,
        kind: a.kind,
        paid_minutes: a.paid_minutes,
        uses_boats: a.uses_boats,
        coaches: given.get(a)?.coaches ?? 0,
        boats: given.get(a)?.boats ?? 0,
        block_id: blocks.get(a.stored.id)?.block?.id ?? null,
      })),
    };
  }

  /**
   * Books each activity's costs as its staff and boats are: its quantity at one of the year's rates, on the rate's
   * account, or else the whole amount entered, on its own. The account says whether it counts toward MTDC.
   */
  private bookCosts(blocks: Map<Id, Block>): void {
    const rates = new Map((this.ctx.data.plan_rates ?? []).map((r) => [r.id, r]));
    for (const cost of this.ctx.data.plan_activity_costs ?? []) {
      const block = blocks.get(cost.activity_id);
      if (block === undefined) continue;
      const scope = { plan_id: block.plan_id, date: block.date };
      if (block.shares.size === 0 && block.area === null) {
        this.warnOnce(
          "cost_without_offerings",
          `${cost.name} on ${block.name} has no offering in its block to pay for it, so it costs nothing.`,
          cost.id,
          scope,
        );
        continue;
      }
      const rate = cost.rate_id == null ? undefined : rates.get(cost.rate_id);
      if (cost.rate_id != null && rate === undefined) {
        this.warnOnce(
          "unknown_rate",
          `${cost.name} on ${block.name} is at a rate the Operations Plan doesn't have, so it costs nothing.`,
          cost.id,
          scope,
        );
        continue;
      }
      if (rate === undefined && (cost.amount_cents == null || cost.account_id == null)) {
        this.warnOnce(
          "cost_without_amount",
          `${cost.name} on ${block.name} has no rate, or no amount and account, so it costs nothing.`,
          cost.id,
          scope,
        );
        continue;
      }
      const term: Term =
        rate === undefined
          ? {
              key: `cost:${cost.id}`,
              formula: { times: [money(cost.amount_cents!)] },
              named: `${cost.name} on ${dayOf(block.date)}`,
              how: entered(),
            }
          : {
              key: `cost:${cost.id}`,
              formula: { times: [count(cost.quantity ?? 1, rate.unit), money(rate.amount_cents, rate.name)] },
              how: atRate(cost.quantity ?? 1, rate.unit, rate.amount_cents),
            };
      this.book(block, rate?.account_id ?? cost.account_id!, [term], `costs:${cost.name}`, cost.name);
    }
  }
}

/** Whether an activity is a setup or clean up. */
const aroundOnly = (b: Block) => b.activity.kind === "setup" || b.activity.kind === "clean_up";

const byDate = (blocks: Map<Id, Block>) => [...blocks.values()].sort((x, y) => x.date.localeCompare(y.date));

/** A date's shortage: what it's short, and when. */
interface Shortage {
  date: DateString;
  /** The block it's about: its id, or a lone activity's; or what's short, for a shortage of the whole fleet. */
  subject: string;
  times: string;
  /** What's short, such as "Summer Camp needs 2 staff. It has 1." */
  detail: string;
  severity: WarningSeverity;
  plans: Set<Id>;
}

/**
 * Warns about each run of consecutive days short the same way at the same times, once, naming them:
 * "Mon-Fri July 5-9, 9:00 am-4:00 pm: Summer Camp needs 2 staff. It has 1."
 */
function warnByDays(ctx: Context, code: string, found: Shortage[]): void {
  const runs: { first: Shortage; last: DateString; plans: Set<Id> }[] = [];
  const open = new Map<string, (typeof runs)[number]>();
  for (const s of [...found].sort((x, y) => x.date.localeCompare(y.date))) {
    const key = `${s.subject}|${s.times}|${s.detail}|${s.severity}`;
    const run = open.get(key);
    if (run !== undefined && (run.last === s.date || nextDay(run.last) === s.date)) {
      run.last = s.date;
      for (const p of s.plans) run.plans.add(p);
      continue;
    }
    const next = { first: s, last: s.date, plans: new Set(s.plans) };
    runs.push(next);
    open.set(key, next);
  }
  for (const { first, last, plans } of runs) {
    const message = `${daysOf(first.date, last)}, ${first.times}: ${first.detail}`;
    for (const plan of plans)
      ctx.warn(code, message, first.subject, { plan_id: plan, date: first.date, severity: first.severity });
  }
}

/** Warns about each day short, on its own, so it shows beside its date: "Tue June 22, 9:00 am-4:00 pm: …". */
function warnEachDay(ctx: Context, code: string, found: Shortage[]): void {
  for (const s of found) {
    const message = `${daysOf(s.date, s.date)}, ${s.times}: ${s.detail}`;
    for (const plan of s.plans)
      ctx.warn(code, message, s.subject, { plan_id: plan, date: s.date, severity: s.severity });
  }
}

interface ShortRange<T> {
  start: number | null;
  end: number | null;
  needed: number;
  given: number;
  at: T[];
  /** Those out at the moment the most is needed. */
  peak: T[];
}

/**
 * The spans of a date when the activities out then need more, together, than they're given, each with
 * the most needed in it, rounded up, and what was given at that moment. One with no times is out all day.
 */
function shortRanges<T extends Times>(
  out: T[],
  need: (at: T[]) => number,
  given: (at: T[]) => number,
): ShortRange<T>[] {
  const result: ShortRange<T>[] = [];
  let last: ShortRange<T> | undefined;
  for (const span of slicesOf(edgesOf(out))) {
    const at = out.filter((o) => onAt(o, span.start));
    const needed = Math.ceil(need(at) - 1e-9);
    const has = given(at);
    if (needed <= has) {
      last = undefined;
      continue;
    }
    if (last !== undefined && last.end === span.start) {
      last.end = span.end;
      for (const o of at) if (!last.at.includes(o)) last.at.push(o);
      if (needed > last.needed) Object.assign(last, { needed, given: has, peak: at });
      continue;
    }
    last = { ...span, needed, given: has, at: [...at], peak: at };
    result.push(last);
  }
  return result;
}

/** Whether two activities' times overlap. One with no times overlaps everything on its date. */
function overlaps(x: Times, y: Times): boolean {
  if (x.start === null || x.end === null || y.start === null || y.end === null) return true;
  return x.start < y.end && y.start < x.end;
}

/** A start and end in minutes after midnight, either null when there are no times. */
interface Times {
  start: number | null;
  end: number | null;
}

const NO_TIMES: Times = { start: null, end: null };

/** Whether something is on at the moment `at`. One with no times, or at a moment of a day with none, is on all day. */
function onAt(times: Times | null, at: number | null): boolean {
  if (times === null || times.start === null || times.end === null || at === null) return true;
  return times.start <= at && at < times.end;
}

/** The minutes in some times; none when there are none. */
function minutesIn(times: Times): number {
  return times.start === null || times.end === null ? 0 : times.end - times.start;
}

/** Every start and end among `times`. */
function edgesOf(times: (Times | null)[]): number[] {
  return times.flatMap((t) => (t === null || t.start === null || t.end === null ? [] : [t.start, t.end]));
}

/** The slices of a day between its `edges`, or the whole day when there are too few. */
function slicesOf(edges: number[]): Times[] {
  const sorted = [...new Set(edges)].sort((x, y) => x - y);
  return sorted.length < 2 ? [NO_TIMES] : sorted.slice(0, -1).map((at, i) => ({ start: at, end: sorted[i + 1]! }));
}

/** The most of something out at once in a day, what had it out then, and for how long it stayed that many. */
interface Peak<T> extends Times {
  total: number;
  at: { item: T; n: number }[];
}

/**
 * The most of something out at one moment of a day, where `n` is how many an item has out at a moment and `edges` are
 * every moment that can change. It lasts from when it's first reached until the count drops.
 */
function peakOf<T>(items: T[], edges: number[], n: (item: T, at: number | null) => number): Peak<T> {
  let best: Peak<T> = { total: 0, at: [], ...NO_TIMES };
  let lasting = false;
  for (const slice of slicesOf(edges)) {
    const at = items.flatMap((item) => {
      const k = n(item, slice.start);
      return k > 0 ? [{ item, n: k }] : [];
    });
    const total = sum(at.map((o) => o.n));
    if (total > best.total) {
      best = { total, at, ...slice };
      lasting = true;
    } else if (lasting && total === best.total && slice.start === best.end) best.end = slice.end;
    else lasting = false;
  }
  return best;
}

/**
 * Minutes another coach would cover among one position's blocks on one date: at each moment it's on
 * n blocks, n − 1. Blocks with no times add nothing.
 */
function extraCoachMinutes(list: Times[]): number {
  const edges = list
    .flatMap((b) =>
      b.start === null || b.end === null
        ? []
        : [
            { at: b.start, step: 1 },
            { at: b.end, step: -1 },
          ],
    )
    .sort((x, y) => x.at - y.at || x.step - y.step);
  let on = 0;
  let last = 0;
  let minutes = 0;
  for (const { at, step } of edges) {
    if (on > 1) minutes += (on - 1) * (at - last);
    on += step;
    last = at;
  }
  return minutes;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
