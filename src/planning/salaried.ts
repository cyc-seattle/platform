import type { Context } from "./context.ts";
import type { CostCenterBooker } from "./lines.ts";
import type { SalariedCoaching } from "./staffing.ts";
import { count, money, splitTerms, termCents, termSteps, type Term } from "./explain.ts";
import type { CostCenterType, Id, PlanSalariedBooking } from "./types.ts";
import { entered, shareOf } from "./values.ts";

/** Where a position's salary went, by position id, for its summary. */
export interface PositionCharges {
  coaching_hours: number;
  coaching_cents: number;
  booking_hours: number;
  booking_cents: number;
  /** Each booking's charge, with its product's, program area's or pool's name. */
  bookings: { name: string; cents: number; steps: string[] }[];
  /** How each offering's and area's coaching charge is calculated. */
  coaching_steps: string[];
  /** Its coaching hours and booked hours: the hours its salary pays for. */
  allocated_hours: number;
}

/** Hours as they're written in a step: to 4 decimals. */
const hoursOf = (hours: number) => Number(hours.toFixed(4));

/** A booking's cost center: the one of its product, program area and pool it names. */
function costCenterOf(b: PlanSalariedBooking): { type: CostCenterType; key: Id } | null {
  const named = [
    ...(b.product_id != null ? [{ type: "product" as const, key: b.product_id }] : []),
    ...(b.program_area_id != null ? [{ type: "program_area" as const, key: b.program_area_id }] : []),
    ...(b.pool_id != null ? [{ type: "pool" as const, key: b.pool_id }] : []),
  ];
  return named.length === 1 ? named[0]! : null;
}

/**
 * Charges each salaried position's salary to what its hours are allocated to: the offerings it coaches on salary, the
 * program areas of blocks with no offerings it works, and the products, program areas and pools its hours are booked
 * to. Each, every offering and area it coached included, gets salary × its hours ÷ all of them, so the charges add up
 * to the salary. A position with no hours allocated stays on the organization, with an error.
 */
export function bookSalaries(
  ctx: Context,
  coaching: SalariedCoaching[],
  booker: CostCenterBooker,
): Map<Id, PositionCharges> {
  const charged = new Map<Id, PositionCharges>();
  if (ctx.data.plan_salaried_positions.length === 0) return charged;
  const account = ctx.costAccount("salaries");
  if (account === undefined) return charged;
  const pools = new Map(ctx.data.plan_pools.map((p) => [p.id, p]));

  for (const position of ctx.data.plan_salaried_positions) {
    const salary = position.annual_salary_cents;

    // By offering, or by program area for a block with no offerings (cyc-seattle/platform#542).
    const byCenter = new Map<string, { type: "offering" | "program_area"; key: Id; hours: number }>();
    for (const c of coaching) {
      if (c.position_id !== position.id || c.pay !== "salary") continue;
      const center =
        c.offering_id !== null
          ? { type: "offering" as const, key: c.offering_id }
          : { type: "program_area" as const, key: c.program_area_id! };
      const id = `${center.type}:${center.key}`;
      byCenter.set(id, { ...center, hours: (byCenter.get(id)?.hours ?? 0) + c.hours });
    }
    const coachedHours = [...byCenter.values()]
      .map((c) => ({ ...c, hours: hoursOf(c.hours) }))
      .filter((c) => c.hours > 0);
    const coachingHours = hoursOf(coachedHours.reduce((t, c) => t + c.hours, 0));
    const bookings = ctx.data.plan_salaried_bookings
      .filter((b) => b.position_id === position.id)
      .flatMap((b) => {
        const center = costCenterOf(b);
        if (center?.type === "pool" && !pools.has(center.key)) {
          ctx.warn(
            "unknown_cost_center",
            `Booking ${b.id}'s pool ${center.key} isn't in the plan. It's left out.`,
            b.id,
          );
          return [];
        }
        if (center !== null) return b.hours > 0 ? [{ booking: b, ...center }] : [];
        ctx.warn(
          "booking_cost_center",
          `Booking ${b.id} needs one of a product, a program area or a pool. It's left out.`,
          b.id,
        );
        return [];
      });

    const bookedHours = hoursOf(bookings.reduce((t, b) => t + b.booking.hours, 0));
    const allHours = hoursOf(coachingHours + bookedHours);
    if (allHours <= 0) {
      if (salary !== 0) {
        ctx.warn(
          "salary_not_allocated",
          `${position.name}'s salary isn't allocated to anything. Book their hours to a program area or to ` +
            `Management and general.`,
          position.id,
          { severity: "error" },
        );
      }
      charged.set(position.id, {
        coaching_hours: 0,
        coaching_cents: 0,
        booking_hours: 0,
        booking_cents: 0,
        bookings: [],
        coaching_steps: [],
        allocated_hours: 0,
      });
      booker.add({
        cost_center_type: "org",
        cost_center_id: null,
        account_id: account,
        function: ctx.functionFor(account, null, "org"),
        line_key: `salary:${position.id}:unallocated`,
        line_name: `${position.name}: salary`,
        terms: [
          {
            key: `salary:${position.id}:unallocated`,
            formula: { times: [money(salary, "salary")] },
            how: entered(),
          },
        ],
        wages: true,
        paid_hours: 0,
      });
      continue;
    }

    // One split, so every share is its hours' share of the salary (cyc-seattle/platform#554). Each holds its hours, so
    // salary lines add up to hours at an average rate.
    const salaryHow = { ...entered(), quantity: allHours, quantity_unit: "hours" };
    const share = (key: string, hours: number): Term => ({
      key,
      formula: {
        times: [money(salary, "salary"), count(hours, "hours")],
        per: [count(allHours, "hours allocated")],
      },
      how: shareOf({ position_id: position.id }, salaryHow, salary, hours, allHours),
    });
    const shares = splitTerms(salary, [
      ...coachedHours.map((c) => share(`salary:${position.id}:coaching`, c.hours)),
      ...bookings.map((b) => share(`salary:${position.id}:${b.type}:${b.booking.id}`, b.booking.hours)),
    ]);
    const coachingTerms = shares.slice(0, coachedHours.length);
    const bookingTerms = shares.slice(coachedHours.length);

    const coachingCents = coachingTerms.reduce((t, term) => t + termCents(term), 0);
    const coachingSteps = coachingTerms.flatMap((term) => termSteps(term));
    coachingTerms.forEach((term, i) => {
      const { type, key, hours } = coachedHours[i]!;
      booker.add({
        cost_center_type: type,
        cost_center_id: key,
        account_id: account,
        function: ctx.functionFor(account, null, type),
        line_key: `salary:${position.id}:coaching`,
        line_name: `${position.name}: coaching`,
        terms: [term],
        wages: true,
        paid_hours: hours,
      });
    });

    const booked: PositionCharges["bookings"] = [];
    bookings.forEach(({ booking, type, key }, i) => {
      const term = bookingTerms[i]!;
      const cents = termCents(term);
      const name =
        type === "product"
          ? (ctx.products.get(key)?.name ?? key)
          : type === "program_area"
            ? (ctx.areas.get(key)?.name ?? key)
            : (pools.get(key)?.name ?? key);
      booked.push({ name, cents, steps: termSteps(term, cents) });
      booker.add({
        cost_center_type: type,
        cost_center_id: key,
        account_id: account,
        function: ctx.functionFor(account, null, type === "pool" ? "pool" : "offering"),
        line_key: `salary:${position.id}:${type === "pool" ? "pool" : "management"}`,
        line_name: `${position.name}: ${type === "pool" ? name : "management"}`,
        terms: [term],
        wages: true,
        paid_hours: booking.hours,
      });
    });

    charged.set(position.id, {
      coaching_hours: coachingHours,
      coaching_cents: coachingCents,
      booking_hours: bookedHours,
      booking_cents: booked.reduce((t, b) => t + b.cents, 0),
      bookings: booked,
      coaching_steps: coachingSteps,
      allocated_hours: allHours,
    });
  }
  return charged;
}
