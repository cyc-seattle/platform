// Checks that every explanation the engine writes adds up exactly as written (cyc-seattle/platform#475).
import { evaluateCents, isArithmetic } from "../../src/planning/explain.ts";
import type { EngineOutput } from "../../src/planning/index.ts";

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

/**
 * Every explanation's problems: each step must add up, and each explanation must start with its figure. A share of a
 * program cost starts with the whole cost, which its shares add up to.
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
  const shares = new Map<string, number>();
  for (const l of out.lines) {
    const id = `${l.line_key}|${l.explanation}`;
    shares.set(id, (shares.get(id) ?? 0) + l.amount_cents);
  }
  for (const l of out.lines) {
    const first = resultOf(l.explanation);
    const whole = first !== l.amount_cents && first === shares.get(`${l.line_key}|${l.explanation}`);
    check(`line ${l.line_key} on ${l.cost_center_id}`, l.explanation, whole ? first : l.amount_cents);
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
  for (const p of out.positions) check(`position ${p.position_id}`, p.total_pay_explanation, p.total_pay_cents);
  return problems;
}

const fmt = (c: number) =>
  `${c < 0 ? "−" : ""}$${(Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
