/**
 * How the engine writes how it calculated a figure: the result first, one step a line, such as "$2,800.00 = 140
 * Instructor hours × $20.00". Every amount is calculated from the step as written and rounded to the cent when it's
 * recorded, the accountant's way, so every written step adds up exactly (cyc-seattle/platform#475).
 */

/** One number in a step, with the words that say what it is. */
export type Operand =
  | { kind: "money"; cents: number; label?: string | undefined }
  | { kind: "count"; value: number; label?: string | undefined }
  | { kind: "percent"; rate: number; label?: string | undefined }
  /** Operands added up, written in parentheses. */
  | { kind: "sum"; parts: Operand[] };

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
}

export const money = (cents: number, label?: string): Operand => ({ kind: "money", cents, label });
export const count = (value: number, label?: string): Operand => ({ kind: "count", value, label });
export const percent = (rate: number, label?: string): Operand => ({ kind: "percent", rate, label });

const withCommas = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Cents as dollars, always with cents, such as "$1,340.00", or "$0.45235" for a rate in fractions of a cent. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "−" : "";
  const abs = Math.abs(cents);
  let text = (abs / 100).toFixed(Number.isInteger(abs) ? 2 : 6);
  if (!Number.isInteger(abs)) text = text.replace(/0+$/, "").replace(/\.(\d)$/, ".$10");
  const [whole, fraction] = text.split(".");
  return `${sign}$${withCommas(whole!)}.${fraction}`;
}

/** A count with up to 4 decimals, such as "2,080" or "87.5". */
export function formatCount(value: number): string {
  const [whole, fraction] = String(Number(value.toFixed(4))).split(".");
  return `${value < 0 && whole === "0" ? "-" : ""}${withCommas(whole!)}${fraction === undefined ? "" : `.${fraction}`}`;
}

/** A rate as a percentage, such as "6.2%". */
export function formatPercent(rate: number): string {
  return `${formatCount(Number((rate * 100).toPrecision(12)))}%`;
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
  }
}

/** A formula as words, such as "$420.00 fee × 27 target enrollment". */
export function formatFormula(f: Formula): string {
  let text = f.times.map(formatOperand).join(" × ");
  for (const o of f.per ?? []) text += ` ÷ ${formatOperand(o)}`;
  for (const o of f.minus ?? []) text += ` − ${formatOperand(o)}`;
  return text;
}

// Exact arithmetic on what's written, so a step's result is the same however it's checked.

interface Ratio {
  n: bigint;
  d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => {
  let [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
};

function ratio(n: bigint, d: bigint): Ratio {
  if (d === 0n) throw new Error("Division by zero in an explanation");
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}

const add = (a: Ratio, b: Ratio) => ratio(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Ratio, b: Ratio) => ratio(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Ratio, b: Ratio) => ratio(a.n * b.n, a.d * b.d);
const div = (a: Ratio, b: Ratio) => ratio(a.n * b.d, a.d * b.n);

/** A decimal, such as "1,234.56", exactly. */
function decimal(text: string): Ratio {
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  return ratio(BigInt(`${whole}${fraction}`), 10n ** BigInt(fraction.length));
}

/** Rounds dollars to whole cents, half away from zero. */
function toCents(dollars: Ratio): number {
  const n = dollars.n * 100n;
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const cents = (2n * abs + dollars.d) / (2n * dollars.d);
  return Number(negative ? -cents : cents);
}

type Token = { op: string } | { value: Ratio };

/**
 * The numbers and operators in a step's arithmetic. A number counts only where an operand can start, so a label with
 * digits in it, such as "Summer Camp week 1", is words.
 */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let expectOperand = true;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (expectOperand) {
      if (ch === "(") {
        tokens.push({ op: "(" });
        i++;
        continue;
      }
      if (ch === "−" || ch === "-") {
        tokens.push({ op: "neg" });
        i++;
        continue;
      }
      const match = /^\$?(\d[\d,]*(?:\.\d+)?)(%?)/.exec(text.slice(i));
      if (match !== null) {
        let value = decimal(match[1]!);
        if (match[2] === "%") value = div(value, ratio(100n, 1n));
        tokens.push({ value });
        expectOperand = false;
        i += match[0].length;
        continue;
      }
      // Words where an operand would be, such as a date in a name, aren't arithmetic.
      if (ch !== " ") expectOperand = false;
      i++;
      continue;
    }
    if ("×÷+−)".includes(ch)) {
      tokens.push({ op: ch });
      expectOperand = ch !== ")";
    }
    i++;
  }
  return tokens;
}

/** Evaluates `+ − × ÷` and parentheses, in the usual order, exactly. */
function evaluateTokens(tokens: Token[]): Ratio {
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (t: Token | undefined, op: string) => t !== undefined && "op" in t && t.op === op;
  const factor = (): Ratio => {
    const t = tokens[pos++];
    if (t === undefined) throw new Error("An explanation's step ends too soon");
    if ("value" in t) return t.value;
    if (t.op === "neg") return mul(ratio(-1n, 1n), factor());
    if (t.op === "(") {
      const value = expr();
      if (isOp(peek(), ")")) pos++;
      return value;
    }
    throw new Error(`Unexpected ${t.op} in an explanation's step`);
  };
  const term = (): Ratio => {
    let value = factor();
    while (isOp(peek(), "×") || isOp(peek(), "÷")) {
      const op = (tokens[pos++] as { op: string }).op;
      value = op === "×" ? mul(value, factor()) : div(value, factor());
    }
    return value;
  };
  const expr = (): Ratio => {
    let value = term();
    while (isOp(peek(), "+") || isOp(peek(), "−")) {
      const op = (tokens[pos++] as { op: string }).op;
      value = op === "+" ? add(value, term()) : sub(value, term());
    }
    return value;
  };
  return expr();
}

/** Whether a step's right side is arithmetic, not a name such as "Hotel on Sat Oct 17". */
export function isArithmetic(text: string): boolean {
  return /^\s*[−\-(]?\s*\$?\d/.test(text);
}

/** A written step's arithmetic, such as "$420.00 fee × 27 target enrollment", in whole cents. */
export function evaluateCents(text: string): number {
  return toCents(evaluateTokens(tokenize(text)));
}

/** A term's amount: its formula as written, rounded to the cent, with any rounding a split put on it. */
export function termCents(term: Term): number {
  return evaluateCents(formatFormula(term.formula)) + (term.rounding ?? 0);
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
    merged.set(t.key, { ...was, formula: { ...was.formula, times } });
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
 * Splits whole cents into shares, each its formula rounded, with the rounding difference on the last, so the shares
 * add up to the total exactly.
 */
export function splitTerms(total: number, shares: Term[]): Term[] {
  if (shares.length === 0) return [];
  const amounts = shares.map((s) => evaluateCents(formatFormula(s.formula)));
  const rest = amounts.slice(0, -1).reduce((t, a) => t + a, 0);
  const last = shares.length - 1;
  return shares.map((s, i) => (i === last ? { ...s, rounding: total - rest - amounts[last]! } : s));
}
