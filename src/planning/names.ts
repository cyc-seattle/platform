// How people name terms and offerings (cyc-seattle/platform#457): a full name where no year is on the page, such as
// the engine's warnings and Sync from plan's review, and a shorter label where it is, such as a plan's reports.
import type { Id } from "./types.ts";

/** A term as people say it: its year, then its name, such as "2026 Spring", or just "2026" for the year term. */
export function termName(year: number, name: string | null | undefined): string {
  return name ? `${year} ${name}` : String(year);
}

/** An offering, as far as its name goes. */
export interface NamedOffering {
  id: Id;
  /** Its program or product. */
  product_id: Id;
  /** The program's or product's name. */
  program: string;
  /** Its session's name, such as "Week 3", which tells it apart from the program's others in its term. */
  session: string;
  /** Its term, or none. */
  term_id: Id | null;
}

/** An offering's full name, such as "2026 Fall K Pod · Tuesdays & Wednesdays", and its label, "K Pod · Fall · Tuesdays & Wednesdays". */
export interface OfferingNames {
  full: string;
  label: string;
}

/**
 * Names each of a year's offerings. Both name the session only where the program has more than one offering in that
 * term. A label leaves out the year, and the term's name when it has none or holds all of the program's offerings.
 * `offerings` are all of the year's, since a name depends on the program's others.
 */
export function offeringNames(
  year: number,
  offerings: readonly NamedOffering[],
  terms: readonly { id: Id; name: string | null }[],
): Map<Id, OfferingNames> {
  const termNames = new Map(terms.map((t) => [t.id, t.name || null]));
  const byProgram = new Map<Id, NamedOffering[]>();
  for (const o of offerings) byProgram.set(o.product_id, [...(byProgram.get(o.product_id) ?? []), o]);
  const names = new Map<Id, OfferingNames>();
  for (const o of offerings) {
    const program = byProgram.get(o.product_id)!;
    const inTerm = program.filter((p) => p.term_id === o.term_id);
    const session = inTerm.length > 1 && o.session !== "" ? o.session : null;
    const term = o.term_id === null ? null : (termNames.get(o.term_id) ?? null);
    const showTerm = term !== null && inTerm.length < program.length;
    names.set(o.id, {
      full: [`${termName(year, term)} ${o.program}`, session].filter((p) => p !== null).join(" · "),
      label: [o.program, showTerm ? term : null, session].filter((p) => p !== null).join(" · "),
    });
  }
  return names;
}
