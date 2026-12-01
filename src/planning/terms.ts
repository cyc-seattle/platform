import type { Context } from "./context.ts";
import { dayOf } from "./dates.ts";
import { termName } from "./names.ts";
import type { Id, PlanTerm } from "./types.ts";

/** Each offering's term, by offering id, in no particular order. Null for an offering in none. */
export type OfferingTerms = Map<Id, PlanTerm | null>;

/**
 * Finds each offering's term in the plan's terms. An offering whose term isn't there, such as one deleted
 * from the Operations Plan, is in none, with a warning. So is a planned session that starts outside its offering's
 * term, but the year term's, whose dates don't limit it (cyc-seattle/platform#457).
 */
export function offeringTerms(ctx: Context): OfferingTerms {
  const terms = new Map((ctx.data.plan_terms ?? []).map((t) => [t.id, t]));
  const sessions = new Map((ctx.data.plan_sessions ?? []).map((s) => [s.id, s]));
  const byOffering: OfferingTerms = new Map();
  for (const o of ctx.data.plan_offerings) {
    const term = o.term_id == null ? null : (terms.get(o.term_id) ?? null);
    if (o.term_id != null && term === null) {
      ctx.warn("unknown_term", `${ctx.offeringName(o)}'s term isn't in the Operations Plan, so it's in no term.`, o.id);
    }
    const starts = o.plan_session_id == null ? undefined : sessions.get(o.plan_session_id)?.starts_on;
    if (term?.name && starts !== undefined && (starts < term.starts_on || starts > term.ends_on)) {
      ctx.warn(
        "outside_term",
        `${ctx.offeringName(o)} starts on ${dayOf(starts)}, outside ${termName(ctx.data.fiscal_year, term.name)}, ${dayOf(term.starts_on)} to ${dayOf(term.ends_on)}.`,
        o.id,
      );
    }
    byOffering.set(o.id, term);
  }
  return byOffering;
}

/** Orders terms by their first days, then names, the year term first, with no term (null) last. */
export function compareTerms(a: PlanTerm | null, b: PlanTerm | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return (
    a.starts_on.localeCompare(b.starts_on) || (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id)
  );
}
