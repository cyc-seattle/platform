// Checks the values every result stores of how its amount is calculated (cyc-seattle/platform#554).
import type { EngineOutput, How } from "../../src/planning/index.ts";
import { formulaCents, money } from "../../src/planning/explain.ts";
import { valuesCents } from "../../src/planning/values.ts";

const close = (a: number, b: number, places: number) => Math.abs(a - b) < 10 ** -places / 2 + 1e-12;

/** A split's last share takes the rest of each share's rounding, so it's a few cents at most. */
const MOST_ROUNDING = 5;

/**
 * Every result's values' problems: each row says how it's calculated, its values give its amount to within rounding,
 * and a share's whole and total are its whole's, as the row it names stores them.
 */
export function valuesProblems(out: EngineOutput): string[] {
  const problems: string[] = [];
  /** A share's whole amount and total, from the row it names. On a bonus base's row, a bonus program's is its shared costs. */
  const wholeOf = (how: How, bonusBase: boolean): { cents: number; total: number } | undefined => {
    const whole = how.whole!;
    if ("shared_cost_index" in whole) {
      const cost = out.shared_costs[whole.shared_cost_index];
      return cost && { cents: cost.amount_cents, total: cost.split_total };
    }
    if ("position_id" in whole) {
      const position = out.positions.find((p) => p.position_id === whole.position_id);
      return (
        position && {
          cents: position.salary_cents,
          total: position.salaried_coaching_hours + position.booking_hours,
        }
      );
    }
    const program = out.bonus_programs[whole.bonus_program_index];
    if (program === undefined) return undefined;
    return bonusBase
      ? { cents: program.shared_cents, total: program.bonus_mtdc_cents }
      : { cents: program.bonus_cents, total: program.revenue_cents };
  };
  const check = (what: string, how: How | null, cents: number, bonusBase = false) => {
    if (how === null) return;
    const product = valuesCents(how);
    if (product !== null && product + how.rounding_cents !== cents) {
      problems.push(`${what}: its values give ${product} + ${how.rounding_cents} rounding, not ${cents}`);
    }
    if (Math.abs(how.rounding_cents) > MOST_ROUNDING) problems.push(`${what}: ${how.rounding_cents} rounding`);
    if (how.calculated_as === "quantity_at_rate" && how.quantity === null) problems.push(`${what}: explains nothing`);
    if (how.calculated_as !== "share") return;
    const whole = how.whole === null ? undefined : wholeOf(how, bonusBase);
    if (whole === undefined) {
      problems.push(`${what}: a share of a whole that isn't in the results`);
      return;
    }
    if (whole.cents !== how.whole_cents) problems.push(`${what}: a share of ${how.whole_cents}, not ${whole.cents}`);
    if (!close(whole.total, how.split_total ?? 0, 4)) {
      problems.push(`${what}: a share out of ${how.split_total}, not ${whole.total}`);
    }
    const fraction = whole.total === 0 ? 0 : (how.share_basis ?? 0) / whole.total;
    if (!close(fraction, how.share_percent ?? 0, 9)) {
      problems.push(`${what}: a share of ${how.share_percent}, not ${how.share_basis} ÷ ${whole.total}`);
    }
  };
  for (const l of out.lines) check(`line ${l.line_key} on ${l.cost_center_id}`, l.how, l.amount_cents);
  out.shared_costs.forEach((c, i) =>
    check(`shared cost ${i} ${c.name}`, c.how, c.amount_cents, c.split_by === "indirect_costs"),
  );
  for (const b of out.bonus_lines) {
    const line = b.line_index === null ? null : out.lines[b.line_index]!;
    const what = `bonus ${b.bonus_index} ${line === null ? `shared costs on ${b.offering_id}` : `line ${line.line_key}`}`;
    check(what, b.how, b.counted_cents, true);
    const leftOut = line !== null && (line.line_key.startsWith("pool:") || b.counted_cents !== line.amount_cents);
    if (leftOut && b.left_out_reason === null) problems.push(`${what}: leaves out part of the line, with no reason`);
  }
  for (const p of out.bonus_programs) {
    const what = `bonus ${p.bonus_index} program ${p.product_id}`;
    if (p.bonus_cents !== 0 && p.share_percent === null) problems.push(`${what}: a part with no share`);
    if (p.share_percent === null) continue;
    const carrying = out.bonus_programs.filter((q) => q.bonus_index === p.bonus_index && q.share_percent !== null);
    const bases = carrying.reduce((t, q) => t + q.base_cents, 0);
    const bonus = out.bonuses[p.bonus_index]!.bonus_cents;
    const part = formulaCents({ times: [money(bonus), money(p.base_cents)], per: [money(bases)] });
    if (part + p.rounding_cents !== p.bonus_cents) {
      problems.push(`${what}: its share gives ${part} + ${p.rounding_cents} rounding, not ${p.bonus_cents}`);
    }
    if (!close(p.base_cents / bases, p.share_percent, 9)) problems.push(`${what}: a share of ${p.share_percent}`);
    if (Math.abs(p.rounding_cents) > MOST_ROUNDING) problems.push(`${what}: ${p.rounding_cents} rounding`);
  }
  for (const p of out.pnl) {
    if (p.level !== "offering") continue;
    const pooled = out.lines.some((l) => l.cost_center_id === p.subject_id && l.line_key.startsWith("pool:"));
    if (pooled && p.indirect_share_percent === null) problems.push(`offering ${p.subject_id}: no MTDC share`);
    if (p.breakeven_explanation !== null && p.breakeven_revenue_cents === null) {
      problems.push(`offering ${p.subject_id}: break even with no figures`);
    }
  }
  return problems;
}
