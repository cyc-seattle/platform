/**
 * The values each amount is calculated from, which results store in place of text (cyc-seattle/platform#554). Every
 * value is written to the quanta `explain.ts` writes it to, and an amount is its values' product rounded to the cent,
 * plus `rounding_cents`.
 */
import { count, formulaCents, money, percent } from "./explain.ts";
import type { How, Whole } from "./types.ts";

const QUANTITY_PLACES = 4;

const none: How = {
  calculated_as: "entered",
  quantity: null,
  quantity_unit: null,
  unit_rate_cents: null,
  percent_rate: null,
  percent_of_cents: null,
  percent_of: null,
  whole: null,
  share_percent: null,
  share_basis: null,
  rounding_cents: 0,
  whole_cents: null,
  split_total: null,
};

const places = (value: number, n: number) => Math.round(value * 10 ** n) / 10 ** n;

/** An amount a planner enters: a fixed cost, a capital purchase, an amount for a date, or a salary. */
export const entered = (): How => ({ ...none });

/** A quantity at a rate for each unit, such as 140 hours at $20.00. */
export const atRate = (quantity: number, unit: string, rateCents: number): How => ({
  ...none,
  calculated_as: "quantity_at_rate",
  quantity: places(quantity, QUANTITY_PLACES),
  quantity_unit: unit,
  unit_rate_cents: rateCents,
});

/** A percent of an amount, such as 6.2% of $4,926.13 wages. */
export const percentOf = (rate: number, ofCents: number, of: string): How => ({
  ...none,
  calculated_as: "percent_of_amount",
  percent_rate: rate,
  percent_of_cents: ofCents,
  percent_of: of,
});

/**
 * A share of a whole, by `basis` out of `total`: 0 when the total is. It holds its share of the whole's quantity, so
 * shares add up to quantities as well as amounts.
 */
export function shareOf(whole: Whole, wholeHow: How, wholeCents: number, basis: number, total: number): How {
  const fraction = total === 0 ? 0 : basis / total;
  return {
    ...none,
    calculated_as: "share",
    quantity: wholeHow.quantity === null ? null : places(wholeHow.quantity * fraction, QUANTITY_PLACES),
    quantity_unit: wholeHow.quantity === null ? null : wholeHow.quantity_unit,
    unit_rate_cents: wholeHow.quantity === null ? null : wholeHow.unit_rate_cents,
    whole,
    share_percent: places(fraction, 10),
    share_basis: basis,
    whole_cents: wholeCents,
    split_total: total,
  };
}

/** The amount a `How`'s values give, rounded to the cent, or null when they give none, as a blend's don't. */
export function valuesCents(how: How): number | null {
  switch (how.calculated_as) {
    case "entered":
      return null;
    case "quantity_at_rate":
      return how.quantity === null || how.unit_rate_cents === null
        ? null
        : formulaCents({ times: [count(how.quantity), money(how.unit_rate_cents)] });
    case "percent_of_amount":
      return formulaCents({ times: [percent(how.percent_rate ?? 0), money(how.percent_of_cents ?? 0)] });
    case "share":
      if (how.whole_cents === null || how.split_total === null || how.split_total === 0) return 0;
      return formulaCents({
        times: [money(how.whole_cents), count(how.share_basis ?? 0)],
        per: [count(how.split_total)],
      });
  }
}

/** `how` with the rounding that brings its values' product to `cents`. */
export function settledAt(how: How, cents: number): How {
  const product = valuesCents(how);
  return { ...how, rounding_cents: product === null ? 0 : cents - product };
}

const same = <T>(values: T[]): T | undefined => (values.every((v) => v === values[0]) ? values[0] : undefined);

/**
 * The values of an amount made of parts. One part keeps its own. Entered parts stay entered. Parts with a quantity in
 * one unit add up their quantities, keeping the rate only when every part has the same one, so a blend reads as an
 * average. Percents of one rate and base add up their bases. Anything else is a quantity at a rate with no quantity,
 * which explains nothing, or entered when every part is entered or a share with no quantity.
 */
export function mergeHows(parts: How[]): How {
  if (parts.length === 1) return parts[0]!;
  if (parts.length === 0 || parts.every((p) => p.calculated_as === "entered")) return entered();
  const unit = same(parts.map((p) => p.quantity_unit));
  if (parts.every((p) => p.quantity !== null) && unit != null) {
    const rate = same(parts.map((p) => p.unit_rate_cents));
    return {
      ...none,
      calculated_as: "quantity_at_rate",
      quantity: places(
        parts.reduce((t, p) => t + p.quantity!, 0),
        QUANTITY_PLACES,
      ),
      quantity_unit: unit,
      unit_rate_cents: rate ?? null,
    };
  }
  if (parts.every((p) => p.calculated_as === "percent_of_amount")) {
    const rate = same(parts.map((p) => p.percent_rate));
    const of = same(parts.map((p) => p.percent_of));
    if (rate !== undefined && of !== undefined) {
      return percentOf(
        rate!,
        parts.reduce((t, p) => t + (p.percent_of_cents ?? 0), 0),
        of!,
      );
    }
  }
  if (parts.every((p) => p.calculated_as === "entered" || (p.calculated_as === "share" && p.quantity === null))) {
    return entered();
  }
  return { ...none, calculated_as: "quantity_at_rate" };
}
