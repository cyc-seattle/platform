/**
 * How the engine calculates an amount: a formula of numbers as they'd be written, such as 140 hours × $20.00,
 * calculated exactly and rounded to the cent when it's recorded, the accountant's way (cyc-seattle/platform#475).
 * Results store the values an amount is calculated from, not text (cyc-seattle/platform#554).
 */

import type { How } from "./types.ts";
import { mergeHows } from "./values.ts";

/** One number in a formula, with the words that say what it is, for a reader of the code. */
export type Operand =
  | { kind: "money"; cents: number; label?: string | undefined }
  | { kind: "count"; value: number; label?: string | undefined }
  | { kind: "percent"; rate: number; label?: string | undefined }
  /** Operands added up. */
  | { kind: "sum"; parts: Operand[] }
  /** A ratio of money, such as an MTDC share. */
  | { kind: "share"; of: number; per: number; label: string };

/** An amount's arithmetic: its `times` multiplied, divided by each of `per`, then each of `minus` taken off. */
export interface Formula {
  times: Operand[];
  per?: Operand[];
  minus?: Operand[];
}

/** One part of an amount, as booked. Terms with the same key on one line add up into one. */
export interface Term {
  key: string;
  formula: Formula;
  /** The index in `formula.times` of the count that adds up when terms with the same key merge. */
  adds?: number;
  /** A split's rounding difference, in cents, which goes on one of its shares. */
  rounding?: number;
  /** The values its amount is calculated from, which results store (cyc-seattle/platform#554). Every booked term has them. */
  how?: How;
}

export const money = (cents: number, label?: string): Operand => ({ kind: "money", cents, label });
export const count = (value: number, label?: string): Operand => ({ kind: "count", value, label });
export const percent = (rate: number, label?: string): Operand => ({ kind: "percent", rate, label });
export const share = (of: number, per: number, label: string): Operand => ({ kind: "share", of, per, label });

/** The quanta each kind of number is written to: money to a ten-thousandth of a cent, so a rate such as L&I's
 * $0.45235 an hour stays exact, counts to 4 decimals, and rates to a hundred-millionth of a percent. */
const MONEY_PLACES = 4;
const COUNT_PLACES = 4;
const RATE_PLACES = 10;

/** `value` × 10^places, as the whole number it's written as. */
const quantize = (value: number, places: number): bigint => BigInt(Math.round(value * 10 ** places));

// Exact arithmetic on the numbers as they're written, so an amount is the same however it's checked.

export interface Ratio {
  n: bigint;
  d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => {
  let [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
};

export function ratio(n: bigint, d: bigint): Ratio {
  if (d === 0n) throw new Error("Division by zero in an amount");
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}

export const add = (a: Ratio, b: Ratio) => ratio(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Ratio, b: Ratio) => ratio(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a: Ratio, b: Ratio) => ratio(a.n * b.n, a.d * b.d);
export const div = (a: Ratio, b: Ratio) => ratio(a.n * b.d, a.d * b.n);

/** Rounds dollars to whole cents, half away from zero. */
export function toCents(dollars: Ratio): number {
  const n = dollars.n * 100n;
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const cents = (2n * abs + dollars.d) / (2n * dollars.d);
  return Number(negative ? -cents : cents);
}

/** An operand's value as it's written: money in dollars, a rate as a fraction. */
function valueOf(o: Operand): Ratio {
  switch (o.kind) {
    case "money":
      return ratio(quantize(o.cents, MONEY_PLACES), 10n ** BigInt(MONEY_PLACES + 2));
    case "count":
      return ratio(quantize(o.value, COUNT_PLACES), 10n ** BigInt(COUNT_PLACES));
    case "percent":
      return ratio(quantize(o.rate, RATE_PLACES), 10n ** BigInt(RATE_PLACES));
    case "sum":
      return o.parts.map(valueOf).reduce(add, ratio(0n, 1n));
    case "share":
      return div(valueOf(money(o.of)), valueOf(money(o.per)));
  }
}

/** A formula's result in dollars, exactly: its `times` multiplied, divided by each of `per`, less each of `minus`. */
function formulaValue(f: Formula): Ratio {
  let value = f.times.map(valueOf).reduce(mul, ratio(1n, 1n));
  for (const o of f.per ?? []) value = div(value, valueOf(o));
  for (const o of f.minus ?? []) value = sub(value, valueOf(o));
  return value;
}

/** A formula's result in whole cents. */
export function formulaCents(f: Formula): number {
  return toCents(formulaValue(f));
}

/** A term's amount: its formula as written, rounded to the cent, with any rounding a split put on it. */
export function termCents(term: Term): number {
  return formulaCents(term.formula) + (term.rounding ?? 0);
}

/** Adds up terms with the same key: the count at `adds` sums, and the rest stays as the first had it. */
export function mergeTerms(terms: Term[]): Term[] {
  const merged = new Map<string, Term>();
  for (const t of terms) {
    const was = merged.get(t.key);
    if (was === undefined || was.adds === undefined || t.adds === undefined) {
      merged.set(merged.has(t.key) ? `${t.key}#${merged.size}` : t.key, t);
      continue;
    }
    const times = [...was.formula.times];
    const a = times[was.adds] as Extract<Operand, { kind: "count" }>;
    const b = t.formula.times[t.adds] as Extract<Operand, { kind: "count" }>;
    times[was.adds] = { ...a, value: a.value + b.value };
    const how = was.how === undefined || t.how === undefined ? {} : { how: mergeHows([was.how, t.how]) };
    merged.set(t.key, { ...was, formula: { ...was.formula, times }, ...how });
  }
  return [...merged.values()];
}

/**
 * Splits whole cents into shares, each its formula rounded, with the rounding difference on the last share that isn't
 * a whole number of cents already, or else the last, so the shares add up to the total exactly and an exact share,
 * such as 20% of $70,000.00, carries no rounding.
 */
export function splitTerms(total: number, shares: Term[]): Term[] {
  if (shares.length === 0) return [];
  const amounts = shares.map((s) => formulaCents(s.formula));
  const exact = shares.map((s) => {
    const cents = mul(formulaValue(s.formula), ratio(100n, 1n));
    return cents.d === 1n;
  });
  const inexact = exact.lastIndexOf(false);
  const at = inexact < 0 ? shares.length - 1 : inexact;
  const rest = amounts.reduce((t, a, i) => (i === at ? t : t + a), 0);
  return shares.map((s, i) => (i === at ? { ...s, rounding: total - rest - amounts[at]! } : s));
}
