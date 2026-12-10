import type { Context } from "./context.ts";
import type { CostCenterBooker } from "./lines.ts";
import type { SalariedCoaching } from "./staffing.ts";
import {
  count,
  formatCount,
  formatMoney,
  formatPercent,
  money,
  splitTerms,
  termCents,
  termSteps,
  type Term,
} from "./explain.ts";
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
/** Hours in a warning, whole, so a sum such as 546.0001 reads as 546. */
const wholeHours = (hours: number) => formatCount(Math.round(hours));

/**
 * Charges each salaried position's salary. Its `ga_share` comes off the top, and the rest is split
 * among what its coaching and management hours served, by their share of those hours, however many
 * there are. Its `ga_share`, or all of it with no hours, goes to its remainder pool, or the
 * organization if it has none. Its coaching share is then split among the offerings it coached by
 * their hours, so the shares add up to it.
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
    const gaShare = position.ga_share ?? 0;
    const hoursAYear =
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
      })
      .filter((b) => b.hours > 0);

    const allHours = hoursOf(coachingHours + bookings.reduce((t, b) => t + b.hours, 0));
    const gaHours = hoursAYear === null ? 0 : hoursOf(gaShare * hoursAYear);
    if (hoursAYear !== null && allHours + gaHours > hoursAYear) {
      ctx.warn(
        "position_over_hours_a_year",
        `${position.name} is booked for ${wholeHours(allHours + gaHours)} hours, more than their ` +
          `${wholeHours(hoursAYear)} hours a year. ${wholeHours(allHours)} on programs, ` +
          `${wholeHours(gaHours)} on management and general.`,
        position.id,
      );
    }

    // Programs share its salary less its `ga_share` by their hours, so their charges add up to it.
    const toPrograms = allHours > 0 ? Math.round(salary * (1 - gaShare)) : 0;
    const toProgramsSteps =
      gaShare > 0 ? [`${formatMoney(toPrograms)} = ${formatPercent(1 - gaShare)} × ${formatMoney(salary)} salary`] : [];
    // Its hours a year, for a tax by the hour, go where its salary does.
    const paidHoursFor = (hours: number) =>
      hoursAYear === null || allHours <= 0 ? 0 : (hoursAYear * (1 - gaShare) * hours) / allHours;
    const share = (key: string, hours: number): Term => ({
      key,
      formula: {
        times: [
          money(toPrograms, gaShare > 0 ? "salary less management and general" : "salary"),
          count(hours, "hours"),
        ],
        per: [count(allHours, "hours on programs")],
      },
      detail: toProgramsSteps,
    });
    const shares =
      allHours > 0
        ? splitTerms(toPrograms, [
            ...(coachingHours > 0 ? [share(`salary:${position.id}:coaching`, coachingHours)] : []),
            ...bookings.map((b) => share(`salary:${position.id}:management:${b.id}`, b.hours)),
          ])
        : [];
    const coachingTerm = coachingHours > 0 && shares.length > 0 ? shares[0]! : null;
    const bookingTerms = coachingTerm === null ? shares : shares.slice(1);

    const coachingCents = coachingTerm === null ? 0 : termCents(coachingTerm);
    const coachingSteps = coachingTerm === null ? [] : termSteps(coachingTerm, coachingCents);
    if (coachingTerm !== null && coachingCents !== 0) {
      const offeringShares =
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
      offeringShares.forEach((term, i) => {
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
          paid_hours: paidHoursFor(hours),
        });
      });
    }

    const booked: PositionCharges["bookings"] = [];
    bookings.forEach((b, i) => {
      const term = bookingTerms[i]!;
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
        paid_hours: paidHoursFor(b.hours),
      });
    });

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
      paid_hours: hoursAYear === null ? 0 : hoursAYear - paidHoursFor(allHours),
    });
  }
  return charged;
}
