import type { Context } from "./context.ts";
import type { CostCenterBooker } from "./lines.ts";
import type { SalariedCoaching } from "./staffing.ts";
import { count, formatMoney, formatPercent, money, splitTerms, termCents, termSteps, type Term } from "./explain.ts";
import type { Id } from "./types.ts";

/** What a position's hours charged to programs, by position id, for its summary. */
export interface PositionCharges {
  coaching_hours: number;
  coaching_cents: number;
  booking_hours: number;
  booking_cents: number;
  /** Each booking's charge, with its product's or program area's name. */
  bookings: { name: string; cents: number; steps: string[] }[];
  /** How the coaching charge is calculated. */
  coaching_steps: string[];
  remainder_cents: number;
  /** The pool the rest of its salary goes to, or null for the organization. */
  remainder_pool: string | null;
}

/** Hours as they're written in a step: to 4 decimals. */
const hoursOf = (hours: number) => Number(hours.toFixed(4));

/**
 * Charges each salaried position's salary: its coaching and management hours at its hourly
 * equivalent go to what they served, and the rest, including its `ga_share` off the top, goes to its
 * remainder pool, or the organization if it has none. Its coaching is calculated once for the position, then split
 * among the offerings it coached by their hours, so the shares add up to it.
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
    const paid =
      position.paid_hours_per_year != null && position.paid_hours_per_year > 0 ? position.paid_hours_per_year : null;

    const byOffering = new Map<Id, number>();
    for (const c of coaching) {
      if (c.position_id !== position.id || c.pay !== "salary") continue;
      byOffering.set(c.offering_id, (byOffering.get(c.offering_id) ?? 0) + c.hours);
    }
    const offeringHours = [...byOffering].map(([key, h]) => [key, hoursOf(h)] as const).filter(([, h]) => h > 0);
    const coachingHours = hoursOf(offeringHours.reduce((t, [, h]) => t + h, 0));
    const bookings = ctx.data.plan_salaried_bookings
      .filter((b) => b.position_id === position.id)
      .filter((b) => {
        if ((b.product_id == null) !== (b.program_area_id == null)) return true;
        ctx.warn("booking_cost_center", `Booking ${b.id} needs a product or an area, not both. It's left out.`, b.id);
        return false;
      });
    if (paid === null && (offeringHours.length > 0 || bookings.length > 0)) {
      ctx.warn(
        "no_paid_hours",
        `${position.name} has no paid hours a year, so its hours on programs cost nothing.`,
        position.id,
      );
    }

    // What its hours on programs may take: its salary less its `ga_share`. More is scaled down to fit.
    const allHours = hoursOf(coachingHours + bookings.reduce((t, b) => t + b.hours, 0));
    const available = Math.round(salary * (1 - (position.ga_share ?? 0)));
    const demand = paid === null ? 0 : (salary * allHours) / paid;
    const scaled = demand > available && demand > 0;
    if (scaled) {
      ctx.warn(
        "position_overbooked",
        `${position.name}'s hours on programs cost more than its salary allows, so they're cut to fit.`,
        position.id,
      );
    }
    const availableSteps = scaled
      ? [`${formatMoney(available)} = ${formatPercent(1 - (position.ga_share ?? 0))} × ${formatMoney(salary)} salary`]
      : [];
    /** The charge for `hours` on programs: at the salary's hourly equivalent, or its share of what's available. */
    const charge = (key: string, hours: number): Term | null =>
      paid === null || hours <= 0
        ? null
        : scaled
          ? {
              key,
              formula: {
                times: [money(available, "available"), count(hours, "hours")],
                per: [count(allHours, "hours on programs")],
              },
              detail: availableSteps,
            }
          : {
              key,
              formula: { times: [money(salary, "salary"), count(hours, "hours")], per: [count(paid, "paid hours")] },
            };

    const coachingTerm = charge(`salary:${position.id}:coaching`, coachingHours);
    const coachingCents = coachingTerm === null ? 0 : termCents(coachingTerm);
    const coachingSteps = coachingTerm === null ? [] : termSteps(coachingTerm, coachingCents);
    if (coachingTerm !== null && coachingCents !== 0) {
      const shares =
        offeringHours.length === 1
          ? [coachingTerm]
          : splitTerms(
              coachingCents,
              offeringHours.map(([, h]) => ({
                key: `salary:${position.id}:coaching`,
                formula: {
                  times: [money(coachingCents, "coaching"), count(h, "hours")],
                  per: [count(coachingHours, "hours")],
                },
                detail: coachingSteps,
              })),
            );
      shares.forEach((term, i) => {
        const [offering, hours] = offeringHours[i]!;
        booker.add({
          cost_center_type: "offering",
          cost_center_id: offering,
          account_id: account,
          function: ctx.functionFor(account, null, "offering"),
          line_key: `salary:${position.id}:coaching`,
          line_name: `${position.name}: coaching`,
          terms: [term],
          wages: true,
          paid_hours: scaled ? (hours * available) / demand : hours,
        });
      });
    }

    const booked: PositionCharges["bookings"] = [];
    for (const b of bookings) {
      const term = charge(`salary:${position.id}:management:${b.id}`, b.hours);
      if (term === null) continue;
      const cents = termCents(term);
      const type = b.product_id != null ? ("product" as const) : ("program_area" as const);
      const key = (b.product_id ?? b.program_area_id) as Id;
      const name = type === "product" ? (ctx.products.get(key)?.name ?? key) : (ctx.areas.get(key)?.name ?? key);
      booked.push({ name, cents, steps: termSteps(term, cents) });
      booker.add({
        cost_center_type: type,
        cost_center_id: key,
        account_id: account,
        function: ctx.functionFor(account, null, "offering"),
        line_key: `salary:${position.id}:management`,
        line_name: `${position.name}: management`,
        terms: [term],
        wages: true,
        paid_hours: scaled ? (b.hours * available) / demand : b.hours,
      });
    }

    const remainderPool = position.remainder_pool_id == null ? undefined : pools.get(position.remainder_pool_id);
    const chargedCents = coachingCents + booked.reduce((t, b) => t + b.cents, 0);
    const remainder = salary - chargedCents;
    charged.set(position.id, {
      coaching_hours: coachingHours,
      coaching_cents: coachingCents,
      booking_hours: bookings.reduce((t, b) => t + b.hours, 0),
      booking_cents: chargedCents - coachingCents,
      bookings: booked,
      coaching_steps: coachingSteps,
      remainder_cents: remainder,
      remainder_pool: remainderPool?.name ?? null,
    });
    booker.add({
      cost_center_type: remainderPool === undefined ? "org" : "pool",
      cost_center_id: remainderPool?.id ?? null,
      account_id: account,
      function: ctx.functionFor(account, null, "pool"),
      line_key: `salary:${position.id}:remainder`,
      line_name: `${position.name}: rest of salary`,
      terms: [
        {
          key: `salary:${position.id}:remainder`,
          formula: {
            times: [money(salary, "salary")],
            minus: [
              ...(coachingCents === 0 ? [] : [money(coachingCents, "coaching")]),
              ...booked.map((b) => money(b.cents, b.name)),
            ],
          },
        },
      ],
      wages: true,
      // Its paid hours less those its hours on programs were charged for.
      paid_hours: paid === null ? 0 : Math.max(0, paid - (scaled ? (allHours * available) / demand : allHours)),
    });
  }
  return charged;
}
