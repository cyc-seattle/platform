// Checks that every explanation the engine writes adds up exactly as written (cyc-seattle/platform#475).
import { add, div, mul, ratio, sub, toCents, type Ratio } from "../../src/planning/explain.ts";
import type { EngineOutput } from "../../src/planning/index.ts";

/** A decimal, such as "1,234.56", exactly. */
function decimal(text: string): Ratio {
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  return ratio(BigInt(`${whole}${fraction}`), 10n ** BigInt(fraction.length));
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
      if (ch === "(" || ch === "−" || ch === "-") {
        tokens.push({ op: ch === "(" ? "(" : "neg" });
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
function evaluate(tokens: Token[]): Ratio {
  let pos = 0;
  const isOp = (t: Token | undefined, op: string) => t !== undefined && "op" in t && t.op === op;
  const factor = (): Ratio => {
    const t = tokens[pos++];
    if (t === undefined) throw new Error("A step ends too soon");
    if ("value" in t) return t.value;
    if (t.op === "neg") return mul(ratio(-1n, 1n), factor());
    if (t.op === "(") {
      const value = expr();
      if (isOp(tokens[pos], ")")) pos++;
      return value;
    }
    throw new Error(`Unexpected ${t.op} in a step`);
  };
  const term = (): Ratio => {
    let value = factor();
    while (isOp(tokens[pos], "×") || isOp(tokens[pos], "÷")) {
      const op = (tokens[pos++] as { op: string }).op;
      value = op === "×" ? mul(value, factor()) : div(value, factor());
    }
    return value;
  };
  const expr = (): Ratio => {
    let value = term();
    while (isOp(tokens[pos], "+") || isOp(tokens[pos], "−")) {
      const op = (tokens[pos++] as { op: string }).op;
      value = op === "+" ? add(value, term()) : sub(value, term());
    }
    return value;
  };
  return expr();
}

/** A written step's arithmetic, such as "$420.00 fee × 27 target enrollment", in whole cents. */
export function evaluateCents(text: string): number {
  return toCents(evaluate(tokenize(text)));
}

/** Whether a step's right side is arithmetic, not a name such as "Lodging on October 16". */
const isArithmetic = (text: string) => /^\s*[−\-(]?\s*\$?\d/.test(text);

/** Dollars as written, such as "$1,234.56" or "−$1.00", in cents. */
function cents(text: string): number {
  const negative = text.startsWith("−") || text.startsWith("-");
  const value = Math.round(Number(text.replace(/[−\-$,]/g, "")) * 100);
  return negative ? -value : value;
}

/** The amount a step starts with: the money before its "=", ",", or ":". */
function resultOf(step: string): number | null {
  const match = /^(−?\$[\d,]+\.\d+)/.exec(step);
  return match === null ? null : cents(match[1]!);
}

const BREAK_EVEN =
  /^\d+ enrollment(?:, its capacity)?: (\$[\d,.]+) in (?:fees|revenue) (?:covers (\$[\d,.]+) in costs|is (\$[\d,.]+) short of (\$[\d,.]+))$/;

/** What's wrong with one explanation's steps: a step whose arithmetic doesn't give its result. */
export function stepProblems(explanation: string): string[] {
  const problems: string[] = [];
  for (const step of explanation.split("\n")) {
    const breakEven = BREAK_EVEN.exec(step);
    if (breakEven !== null) {
      const [, revenue, covered, short, costs] = breakEven;
      if (covered !== undefined && cents(revenue!) < cents(covered)) problems.push(`doesn't cover: ${step}`);
      if (short !== undefined && cents(costs!) - cents(revenue!) !== cents(short)) problems.push(`not short: ${step}`);
      continue;
    }
    const at = step.indexOf(" = ");
    if (at < 0) {
      if (resultOf(step) === null) problems.push(`no result: ${step}`);
      continue;
    }
    const result = resultOf(step);
    if (!isArithmetic(step.slice(at + 3))) {
      if (result === null) problems.push(`no result: ${step}`);
      continue;
    }
    const calculated = evaluateCents(step.slice(at + 3));
    if (result === null || result !== calculated) problems.push(`${step} (calculates ${calculated})`);
  }
  return problems;
}

/** Each offering's MTDC share, as its P&L states it once: "$1,224.34 MTDC ÷ $455,354.64 programs' MTDC". */
function mtdcShares(out: EngineOutput): Map<string, string> {
  const shares = new Map<string, string>();
  for (const p of out.pnl) {
    if (p.level !== "offering") continue;
    const step = /× (\$[\d,.]+ MTDC ÷ \$[\d,.]+ programs' MTDC)(?: [+−] \$[\d,.]+ rounding)?$/m.exec(
      p.expense_explanation,
    );
    if (step !== null) shares.set(p.subject_id, step[1]!);
  }
  return shares;
}

/**
 * Every explanation's problems: each step must add up, and each explanation must start with its figure, a share of a
 * program cost included (cyc-seattle/platform#552). A pool line's "MTDC share" is its offering's, as its P&L states it.
 */
export function explanationProblems(out: EngineOutput): string[] {
  const problems: string[] = [];
  const check = (what: string, explanation: string | null, figure: number | null) => {
    if (explanation === null) return;
    for (const p of stepProblems(explanation)) problems.push(`${what}: ${p}`);
    const first = resultOf(explanation);
    if (figure !== null && first !== null && first !== figure) {
      problems.push(`${what}: starts with ${first}, not ${figure}: ${explanation.split("\n")[0]}`);
    }
  };
  const mtdc = mtdcShares(out);
  for (const l of out.lines) {
    const what = `line ${l.line_key} on ${l.cost_center_id}`;
    let explanation = l.explanation;
    if (explanation.includes("MTDC share")) {
      const share = l.cost_center_id === null ? undefined : mtdc.get(l.cost_center_id);
      if (share === undefined) problems.push(`${what}: an MTDC share its offering's P&L doesn't state`);
      else explanation = explanation.replaceAll("MTDC share", `(${share})`);
    }
    check(what, explanation, l.amount_cents);
  }
  for (const p of out.pnl) {
    const what = `${p.level} ${p.subject_id}${p.term_id === undefined ? "" : ` ${p.term_id}`}`;
    check(`${what} revenue`, p.revenue_explanation, p.revenue_cents);
    check(`${what} expenses`, p.expense_explanation, p.expense_cents);
    if (!p.expense_explanation.split("\n").some((s) => s.startsWith(`${fmt(p.mtdc_cents)} MTDC = `))) {
      problems.push(`${what} expenses: no MTDC step`);
    }
    check(`${what} break even`, p.breakeven_explanation, null);
  }
  for (const b of out.bonuses) check(`bonus ${b.bonus_owner_id} ${b.term_id}`, b.bonus_explanation, b.bonus_cents);
  for (const p of out.bonus_programs) {
    const what = `bonus ${p.bonus_index} program ${p.product_id}`;
    check(`${what} shared costs`, p.shared_explanation, p.shared_cents);
    check(`${what} part`, p.bonus_explanation, p.bonus_cents);
  }
  for (const b of out.bonus_lines) {
    if (b.line_index === null) {
      check(`bonus ${b.bonus_index} shared costs on ${b.offering_id}`, b.counted_explanation, b.counted_cents);
      continue;
    }
    const line = out.lines[b.line_index]!;
    const what = `bonus ${b.bonus_index} line ${line.line_key} on ${line.cost_center_id}`;
    const pooled = line.line_key.startsWith("pool:");
    check(`${what} counted`, b.counted_explanation, b.counted_cents);
    check(`${what} left out`, b.left_out_explanation, pooled ? line.amount_cents : line.amount_cents - b.counted_cents);
  }
  for (const p of out.positions) check(`position ${p.position_id}`, p.total_pay_explanation, p.total_pay_cents);
  return problems;
}

const fmt = (c: number) =>
  `${c < 0 ? "−" : ""}$${(Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
