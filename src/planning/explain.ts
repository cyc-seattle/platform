/**
 * How the engine writes how it calculated a figure: the result first, one step a line, such as "$2,800.00 = 140
 * Instructor hours × $20.00". Every amount is calculated from the step as written and rounded to the cent when it's
 * recorded, the accountant's way, so every written step adds up exactly (cyc-seattle/platform#475).
 */

import type { How } from "./types.ts";
import { mergeHows } from "./values.ts";

/** One number in a step, with the words that say what it is. */
export type Operand =
  | { kind: "money"; cents: number; label?: string | undefined }
  | { kind: "count"; value: number; label?: string | undefined }
  | { kind: "percent"; rate: number; label?: string | undefined }
  /** Operands added up, written in parentheses. */
  | { kind: "sum"; parts: Operand[] }
  /** A ratio of money stated once elsewhere, written only by its name, such as "MTDC share". */
  | { kind: "share"; of: number; per: number; label: string };

/** A step's arithmetic: its `times` multiplied, divided by each of `per`, then each of `minus` taken off. */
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
  /** A split's rounding difference, in cents, which goes on its last share. */
  rounding?: number;
  /** In place of a formula, what the amount is, such as "entered as a fixed cost". */
  note?: string;
  /** In place of a formula, the name of what was entered, such as "Hotel on Sat Oct 17", written after "=". */
  named?: string;
  /** Steps that explain one of the formula's operands, written after it. */
  detail?: string[];
  /** The values its amount is calculated from, which results store (cyc-seattle/platform#554). Every booked term has them. */
  how?: How;
}

export const money = (cents: number, label?: string): Operand => ({ kind: "money", cents, label });
export const count = (value: number, label?: string): Operand => ({ kind: "count", value, label });
export const percent = (rate: number, label?: string): Operand => ({ kind: "percent", rate, label });
export const share = (of: number, per: number, label: string): Operand => ({ kind: "share", of, per, label });

const withCommas = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** The quanta each kind of number is written to: money to a ten-thousandth of a cent, so a rate such as L&I's
 * $0.45235 an hour stays exact, counts to 4 decimals, and rates to a hundred-millionth of a percent. */
const MONEY_PLACES = 4;
const COUNT_PLACES = 4;
const RATE_PLACES = 10;

/** `value` × 10^places, as the whole number it's written as. */
const quantize = (value: number, places: number): bigint => BigInt(Math.round(value * 10 ** places));

/** A whole number of 10^-places, written as a decimal with at least `min` places, and commas. */
function decimalText(q: bigint, places: number, min: number): string {
  const negative = q < 0n;
  const digits = (negative ? -q : q).toString().padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places);
  let fraction = places === 0 ? "" : digits.slice(digits.length - places).replace(/0+$/, "");
  fraction = fraction.padEnd(min, "0");
  return `${negative ? "−" : ""}${withCommas(whole)}${fraction === "" ? "" : `.${fraction}`}`;
}

/** Cents as dollars, always with cents, such as "$1,340.00", or "$0.45235" for a rate in fractions of a cent. */
export function formatMoney(cents: number): string {
  const text = decimalText(quantize(cents, MONEY_PLACES), MONEY_PLACES + 2, 2);
  return text.startsWith("−") ? `−$${text.slice(1)}` : `$${text}`;
}

/** A count with up to 4 decimals, such as "2,080" or "87.5". */
export function formatCount(value: number): string {
  return decimalText(quantize(value, COUNT_PLACES), COUNT_PLACES, 0);
}

/** A rate as a percentage, such as "6.2%". */
export function formatPercent(rate: number): string {
  return `${decimalText(quantize(rate, RATE_PLACES), RATE_PLACES - 2, 0)}%`;
}

function formatOperand(o: Operand): string {
  const labelled = (text: string, label?: string | undefined) =>
    label === undefined || label === "" ? text : `${text} ${label}`;
  switch (o.kind) {
    case "money":
      return labelled(formatMoney(o.cents), o.label);
    case "count":
      return labelled(formatCount(o.value), o.label);
    case "percent":
      return labelled(formatPercent(o.rate), o.label);
    case "sum":
      return `(${o.parts.map(formatOperand).join(" + ")})`;
    case "share":
      return o.label;
  }
}

/** A formula as words, such as "$420.00 fee × 27 target enrollment". */
export function formatFormula(f: Formula): string {
  let text = f.times.map(formatOperand).join(" × ");
  for (const o of f.per ?? []) text += ` ÷ ${formatOperand(o)}`;
  for (const o of f.minus ?? []) text += ` − ${formatOperand(o)}`;
  return text;
}

// Exact arithmetic on the numbers as they're written, so a step's result is the same however it's checked.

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
  if (d === 0n) throw new Error("Division by zero in an explanation");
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

/** One term's step, such as "$2,800.00 = 140 Instructor hours × $20.00", with the steps that explain it. */
export function termSteps(term: Term, cents = termCents(term)): string[] {
  if (term.note !== undefined) return [`${formatMoney(cents)}, ${term.note}`, ...(term.detail ?? [])];
  if (term.named !== undefined) return [`${formatMoney(cents)} = ${term.named}`, ...(term.detail ?? [])];
  const rounding =
    term.rounding === undefined || term.rounding === 0
      ? ""
      : ` ${term.rounding > 0 ? "+" : "−"} ${formatMoney(Math.abs(term.rounding))} rounding`;
  return [`${formatMoney(cents)} = ${formatFormula(term.formula)}${rounding}`, ...(term.detail ?? [])];
}

/** The steps for an amount made of terms: their sum first, when there's more than one, then each term's. */
export function explainTerms(terms: Term[]): string[] {
  if (terms.length === 0) return [];
  const amounts = terms.map((t) => termCents(t));
  if (terms.length === 1) return termSteps(terms[0]!, amounts[0]);
  const total = amounts.reduce((t, a) => t + a, 0);
  const sum = amounts.map((a, i) => (i === 0 ? formatMoney(a) : `${a < 0 ? "−" : "+"} ${formatMoney(Math.abs(a))}`));
  return [`${formatMoney(total)} = ${sum.join(" ")}`, ...terms.flatMap((t, i) => termSteps(t, amounts[i]))];
}

/** A sum written out: "$12,100.61 = $10,480.49 direct costs + $1,620.12 indirect costs". */
export function sumStep(
  total: number,
  parts: { cents: number; label?: string | undefined }[],
  totalLabel?: string,
): string {
  const text = parts
    .map((p, i) => {
      const amount = i === 0 ? formatMoney(p.cents) : `${p.cents < 0 ? "−" : "+"} ${formatMoney(Math.abs(p.cents))}`;
      return p.label === undefined ? amount : `${amount} ${p.label}`;
    })
    .join(" ");
  return `${formatMoney(total)}${totalLabel === undefined ? "" : ` ${totalLabel}`} = ${text}`;
}

/** A difference written out: "$6,480.50 MTDC = $10,480.50 direct costs − $4,000.00 excluded direct costs". */
export function differenceStep(
  total: { cents: number; label?: string | undefined },
  from: { cents: number; label?: string | undefined },
  less: { cents: number; label?: string | undefined }[],
): string {
  const part = (p: { cents: number; label?: string | undefined }) =>
    p.label === undefined ? formatMoney(p.cents) : `${formatMoney(p.cents)} ${p.label}`;
  return `${part(total)} = ${[part(from), ...less.map(part)].join(" − ")}`;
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
