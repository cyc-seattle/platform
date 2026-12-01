// Puts every offering in a term, in the plan and the catalog (cyc-seattle/platform#457). Each Operations Plan that has
// no term with no name gets one for its whole year, and every plan offering in no term moves into it, as do 2026's
// Adult Learn to Sail offerings. Each year with a plan in force gets catalog terms from that plan's terms, written back
// to the terms with their names in every Financial Plan for the year. Each catalog offering takes its term from the
// plan offering that links to it, the plan in force's first. One no plan links to takes its term from its Clubspot
// camp's name, as the maintainer decided on cyc-seattle/platform#457: a season named in it, for the year the camp
// starts in, a winter that starts in January or February being the year before's; else that year's term with no
// name. A term no plan in force has is made: a season over its camps' dates, a whole year over the year. Run once, by
// hand.
//
// The dry run only reads (every request is a GET). It writes a review for the maintainer, with each changed Financial
// Plan's totals as stored, as the engine works them out now, and after the change, and a plan of the writes:
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a token that reads the catalog, Clubspot camps and every plan> \
//     node scripts/terms.ts --review <review>.md --plan <plan>.json
//
// Apply it only once the release that adds catalog terms has deployed. A frozen Financial Plan that changes is turned
// back into a draft, changed, and frozen again, which works its results out again (cyc-seattle/platform#415):
//
//   DIRECTUS_URL=… DIRECTUS_TOKEN=<a Plan Admin's token who is also an admin> node scripts/terms.ts --apply <plan>.json
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { computePlan, planInForce, type PlanData } from "../src/planning/index.ts";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";
import { apply, directus, type Operation } from "./directus-rest.ts";

/** The program whose 2026 offerings move into the year term (research/2026-11-30-seasons-sessions-options.md). */
export const YEAR_TERM_PROGRAM = { name: "Adult Learn to Sail", year: 2026 };

export interface FinancialPlan {
  id: string;
  name: string;
  status: string;
  organization_id: string;
  fiscal_year: number;
  effective_from: string | null;
}
export interface PlanTerm {
  id: string;
  plan_id: string;
  name: string | null;
  starts_on: string;
  ends_on: string;
  term_id: string | null;
}
export interface PlanOffering {
  id: string;
  plan_id: string;
  term_id: string | null;
  product_id: string | null;
  offering_id: string | null;
  plan_session_id: string | null;
}
export interface CatalogOffering {
  id: string;
  product_id: string;
  session_id: string;
  term_id: string | null;
}
export interface CatalogTerm {
  id: string;
  year: number;
  name: string | null;
  starts_on: string;
  ends_on: string;
}
export interface Snapshot {
  financialPlans: FinancialPlan[];
  plans: { id: string; financial_plan_id: string; kind: string }[];
  planTerms: PlanTerm[];
  planOfferings: PlanOffering[];
  planSessions: { id: string; name: string; starts_on: string }[];
  products: { id: string; name: string }[];
  offerings: CatalogOffering[];
  sessions: { id: string; name: string; starts_on: string; ends_on: string; clubspot_camp_id: string | null }[];
  camps: { id: string; name: string; start_date: string | null; end_date: string | null }[];
  terms: CatalogTerm[];
}

/** A plan offering whose term changes, and why. */
export interface Move {
  planOffering: PlanOffering;
  from: string | null;
  to: string;
  why: "no term" | "unknown term" | "year term program";
}

/** A catalog offering's term, and where it came from. */
export interface Placed {
  offering: CatalogOffering;
  term: CatalogTerm;
  /** The Financial Plan whose plan offering gave it, or none when its camp did. */
  from: FinancialPlan | null;
  /** Which rule set its term: a plan offering's, the season in its camp's name, or the whole year. */
  rule: "plan" | "camp season" | "whole year";
  /** Its Clubspot camp's name, if it has one. */
  camp: string | null;
  /** Other terms the year's Financial Plans give it. */
  others: string[];
}

export interface Proposal {
  yearTerms: PlanTerm[];
  moves: Move[];
  /** Catalog terms to make, and ones whose dates the plan in force changes. */
  made: CatalogTerm[];
  redated: { term: CatalogTerm; starts_on: string; ends_on: string }[];
  writtenBack: { planTerm: PlanTerm; term_id: string }[];
  placed: Placed[];
  refrozen: FinancialPlan[];
  operations: Operation[];
  /** Each changed plan's terms and offerings after the change, for the engine's dry run. */
  after: { planTerms: PlanTerm[]; planOfferings: PlanOffering[] };
}

const nameOf = (name: string | null | undefined) => name || null;
export const termLabel = (year: number, name: string | null) => (name ? `${year} ${name}` : String(year));

const SEASONS = ["Spring", "Summer", "Fall", "Winter"] as const;
/** The season a camp's name names, such as Winter in "2027 Winter Singlehanded Race Teams", or none. */
export function seasonIn(name: string): (typeof SEASONS)[number] | null {
  return SEASONS.find((season) => new RegExp(`\\b${season}\\b`, "i").test(name)) ?? null;
}

/** Stops on what the script can't decide: two terms with one name in a plan, or a catalog offering with no date. */
function check(s: Snapshot): void {
  const seen = new Map<string, PlanTerm>();
  const twice: string[] = [];
  for (const t of s.planTerms) {
    const key = `${t.plan_id}|${nameOf(t.name) ?? ""}`;
    if (seen.has(key)) twice.push(`${t.name ?? "(no name)"} in plan ${t.plan_id}`);
    seen.set(key, t);
  }
  const sessions = new Map(s.sessions.map((x) => [x.id, x]));
  const undated = s.offerings.filter((o) => !sessions.get(o.session_id)?.starts_on).map((o) => o.id);
  const problems = [
    ...twice.map((t) => `Two terms named ${t}.`),
    ...undated.map((id) => `Catalog offering ${id} has no session date.`),
  ];
  if (problems.length > 0) throw new Error(`terms: decide these first:\n${problems.join("\n")}`);
}

export function propose(s: Snapshot, today: string, id: () => string = randomUUID): Proposal {
  check(s);
  const sets = new Map(s.financialPlans.map((f) => [f.id, f]));
  const setOfPlan = new Map(s.plans.map((p) => [p.id, sets.get(p.financial_plan_id)!]));
  const operationsOf = new Map(s.plans.filter((p) => p.kind === "operations").map((p) => [p.financial_plan_id, p.id]));
  const products = new Map(s.products.map((p) => [p.id, p.name]));
  const catalog = new Map(s.offerings.map((o) => [o.id, o]));

  // The plan: a year term in each Operations Plan without one, and the offerings that move into it.
  const planTerms = s.planTerms.map((t) => ({ ...t }));
  const yearTerms: PlanTerm[] = [];
  const yearTermOf = new Map<string, PlanTerm>();
  for (const f of s.financialPlans) {
    const ops = operationsOf.get(f.id);
    if (ops === undefined) continue;
    let term = planTerms.find((t) => t.plan_id === ops && nameOf(t.name) === null);
    if (term === undefined) {
      term = {
        id: id(),
        plan_id: ops,
        name: null,
        starts_on: `${f.fiscal_year}-01-01`,
        ends_on: `${f.fiscal_year}-12-31`,
        term_id: null,
      };
      planTerms.push(term);
      yearTerms.push(term);
    }
    yearTermOf.set(f.id, term);
  }
  const termById = new Map(planTerms.map((t) => [t.id, t]));
  const moves: Move[] = [];
  const planOfferings = s.planOfferings.map((po) => {
    const set = setOfPlan.get(po.plan_id)!;
    const yearTerm = yearTermOf.get(set.id);
    if (yearTerm === undefined) return po;
    const product = po.product_id ?? catalog.get(po.offering_id ?? "")?.product_id;
    const known = po.term_id !== null && termById.get(po.term_id)?.plan_id === operationsOf.get(set.id);
    const why: Move["why"] | null =
      po.term_id === null
        ? "no term"
        : !known
          ? "unknown term"
          : set.fiscal_year === YEAR_TERM_PROGRAM.year &&
              products.get(product ?? "") === YEAR_TERM_PROGRAM.name &&
              po.term_id !== yearTerm.id
            ? "year term program"
            : null;
    if (why === null) return po;
    moves.push({ planOffering: po, from: po.term_id, to: yearTerm.id, why });
    return { ...po, term_id: yearTerm.id };
  });

  // The catalog: terms from each year's plan in force, and a year term for every year an offering is in.
  const terms = s.terms.map((t) => ({ ...t }));
  const made: CatalogTerm[] = [];
  const redated: Proposal["redated"] = [];
  const findTerm = (year: number, name: string | null) =>
    terms.find((t) => t.year === year && nameOf(t.name) === nameOf(name));
  const ensure = (year: number, name: string | null, starts_on: string, ends_on: string) => {
    const found = findTerm(year, name);
    if (found !== undefined) return found;
    const term = { id: id(), year, name: nameOf(name), starts_on, ends_on };
    terms.push(term);
    made.push(term);
    return term;
  };
  const byYear = new Map<string, FinancialPlan[]>();
  for (const f of s.financialPlans) {
    const key = `${f.organization_id}|${f.fiscal_year}`;
    byYear.set(key, [...(byYear.get(key) ?? []), f]);
  }
  const inForce = new Map<number, FinancialPlan>();
  for (const year of byYear.values()) {
    const f = planInForce(year, today);
    if (f !== undefined) inForce.set(f.fiscal_year, f);
  }
  for (const f of [...inForce.values()].sort((a, b) => a.fiscal_year - b.fiscal_year)) {
    const ops = operationsOf.get(f.id);
    for (const t of planTerms.filter((x) => x.plan_id === ops).sort((a, b) => a.starts_on.localeCompare(b.starts_on))) {
      const term = ensure(f.fiscal_year, t.name, t.starts_on, t.ends_on);
      if (!made.includes(term) && (term.starts_on !== t.starts_on || term.ends_on !== t.ends_on)) {
        redated.push({ term: { ...term }, starts_on: t.starts_on, ends_on: t.ends_on });
        Object.assign(term, { starts_on: t.starts_on, ends_on: t.ends_on });
      }
    }
  }
  // Each plan term in a year with catalog terms links to the one with its name.
  const writtenBack: Proposal["writtenBack"] = [];
  for (const t of planTerms) {
    const set = setOfPlan.get(t.plan_id)!;
    if (!inForce.has(set.fiscal_year)) continue;
    const term = findTerm(set.fiscal_year, t.name);
    if (term === undefined || t.term_id === term.id) continue;
    t.term_id = term.id;
    if (!yearTerms.includes(t)) writtenBack.push({ planTerm: t, term_id: term.id });
  }

  // Each catalog offering's term: from the plan offerings that link to it, the plan in force's first, then the
  // latest active Financial Plan's; else its session's year's year term.
  const sessions = new Map(s.sessions.map((x) => [x.id, x]));
  const camps = new Map(s.camps.map((c) => [c.id, c]));
  const campOf = (o: CatalogOffering) => {
    const id = sessions.get(o.session_id)?.clubspot_camp_id;
    return id ? camps.get(id) : undefined;
  };
  // The catalog's terms and the plans in force's, whose dates the camps don't change.
  const planned = new Set(terms.map((t) => t.id));
  const linking = new Map<string, PlanOffering[]>();
  for (const po of planOfferings)
    if (po.offering_id !== null) linking.set(po.offering_id, [...(linking.get(po.offering_id) ?? []), po]);
  const rank = (f: FinancialPlan) => (inForce.get(f.fiscal_year)?.id === f.id ? "2" : "1") + (f.effective_from ?? "");
  const placed: Placed[] = [];
  for (const o of s.offerings) {
    const candidates = (linking.get(o.id) ?? [])
      .map((po) => ({ po, set: setOfPlan.get(po.plan_id)! }))
      .filter(({ set, po }) => inForce.has(set.fiscal_year) && po.term_id !== null)
      .sort((a, b) => rank(b.set).localeCompare(rank(a.set)));
    const termOf = (po: PlanOffering, set: FinancialPlan) =>
      findTerm(set.fiscal_year, termById.get(po.term_id!)?.name ?? null);
    const best = candidates[0];
    if (best !== undefined) {
      const term = termOf(best.po, best.set)!;
      const others = [
        ...new Set(candidates.map((c) => termOf(c.po, c.set)).filter((t) => t !== undefined && t.id !== term.id)),
      ].map((t) => termLabel(t!.year, t!.name));
      placed.push({ offering: o, term, from: best.set, others, rule: "plan", camp: campOf(o)?.name ?? null });
      continue;
    }
    const session = sessions.get(o.session_id)!;
    const camp = campOf(o);
    const season = seasonIn(camp?.name ?? "");
    const first = (camp?.start_date ?? session.starts_on).slice(0, 10);
    const last = (camp?.end_date ?? session.ends_on ?? session.starts_on).slice(0, 10);
    // A winter that starts in the new year is the one that began the December before.
    const year = Number(first.slice(0, 4)) - (season === "Winter" && Number(first.slice(5, 7)) <= 2 ? 1 : 0);
    if (season === null) {
      const term = ensure(year, null, `${year}-01-01`, `${year}-12-31`);
      placed.push({ offering: o, term, from: null, others: [], rule: "whole year", camp: camp?.name ?? null });
      continue;
    }
    const term = ensure(year, season, first, last);
    // A season no plan in force has spans the camps that name it.
    if (!planned.has(term.id)) {
      if (first < term.starts_on) term.starts_on = first;
      if (last > term.ends_on) term.ends_on = last;
    }
    placed.push({ offering: o, term, from: null, others: [], rule: "camp season", camp: camp?.name ?? null });
  }

  // Frozen Financial Plans whose rows change, other than a term's catalog term, are turned back into drafts first.
  const touched = new Set([
    ...yearTerms.map((t) => setOfPlan.get(t.plan_id)!.id),
    ...moves.map((m) => setOfPlan.get(m.planOffering.plan_id)!.id),
  ]);
  const refrozen = s.financialPlans.filter((f) => touched.has(f.id) && f.status === "frozen");

  const grouped = <T>(rows: T[], key: (row: T) => string) => {
    const groups = new Map<string, T[]>();
    for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
    return groups;
  };
  const operations: Operation[] = [
    ...made.map((t): Operation => ({ op: "create", collection: "terms", row: { ...t } })),
    ...redated.map((r): Operation => ({
      op: "update",
      collection: "terms",
      id: r.term.id,
      patch: { starts_on: r.starts_on, ends_on: r.ends_on },
    })),
    ...refrozen.map((f): Operation => ({ op: "unfreeze", id: f.id })),
    ...yearTerms.map((t): Operation => ({ op: "create", collection: "plan_terms", row: { ...t } })),
    ...[...grouped(moves, (m) => m.to)].map(([to, ms]): Operation => ({
      op: "updateMany",
      collection: "plan_offerings",
      ids: ms.map((m) => m.planOffering.id),
      patch: { term_id: to },
    })),
    ...writtenBack.map((w): Operation => ({
      op: "update",
      collection: "plan_terms",
      id: w.planTerm.id,
      patch: { term_id: w.term_id },
    })),
    ...[
      ...grouped(
        placed.filter((p) => p.offering.term_id !== p.term.id),
        (p) => p.term.id,
      ),
    ].map(([term, ps]): Operation => ({
      op: "updateMany",
      collection: "offerings",
      ids: ps.map((p) => p.offering.id),
      patch: { term_id: term },
    })),
    ...refrozen.map((f): Operation => ({ op: "refreeze", id: f.id })),
  ];
  return {
    yearTerms,
    moves,
    made,
    redated,
    writtenBack,
    placed,
    refrozen,
    operations,
    after: { planTerms, planOfferings },
  };
}

/** A Financial Plan's headline totals, in cents. */
export interface Totals {
  operating_net_cents: number;
  fundraising_net_cents: number;
  capital_cents: number;
  total_cents: number;
}
const TOTALS = ["operating_net_cents", "fundraising_net_cents", "capital_cents", "total_cents"] as const;

const dollars = (cents: number | undefined) =>
  cents === undefined ? "–" : `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const short = (id: string) => id.slice(0, 8);

export function review(
  p: Proposal,
  s: Snapshot,
  totals: { plan: FinancialPlan; stored?: Totals; now?: Totals; after?: Totals }[],
): string {
  const sets = new Map(s.financialPlans.map((f) => [f.id, f]));
  const setOfPlan = new Map(s.plans.map((x) => [x.id, sets.get(x.financial_plan_id)!]));
  const products = new Map(s.products.map((x) => [x.id, x.name]));
  const catalog = new Map(s.offerings.map((o) => [o.id, o]));
  const sessions = new Map([...s.planSessions, ...s.sessions].map((x) => [x.id, x]));
  const planTerms = new Map(p.after.planTerms.map((t) => [t.id, t]));
  const planTermLabel = (id: string | null) => {
    if (id === null) return "no term";
    const t = planTerms.get(id);
    return t === undefined ? `unknown term \`${short(id)}\`` : termLabel(setOfPlan.get(t.plan_id)!.fiscal_year, t.name);
  };
  const programOf = (po: PlanOffering) =>
    products.get(po.product_id ?? catalog.get(po.offering_id ?? "")?.product_id ?? "") ?? "–";
  const out: string[] = [
    "# Terms on every offering",
    "",
    "Made by `scripts/terms.ts`, read-only, for cyc-seattle/platform#457. Nothing is written until the maintainer",
    "approves it.",
    "",
    `In all: ${p.yearTerms.length} Operations Plans get a term with no name, for the whole year; ` +
      `${p.moves.length} plan offerings move into it; ${p.made.length} catalog terms are made and ` +
      `${p.redated.length} change their dates; ${p.writtenBack.length} plan terms link to their catalog term; and ` +
      `${p.placed.filter((x) => x.offering.term_id !== x.term.id).length} catalog offerings get a term.`,
    "",
    "## Totals",
    "",
    "Each changed Financial Plan's totals: as stored, as the engine works them out today, and after the change. A",
    "frozen one is frozen again, so its totals must not change.",
    "",
    "| Financial Plan | Status | Total, stored → now → after | Operating net, stored → now → after | Changes? |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const t of totals) {
    const row = (field: (typeof TOTALS)[number]) =>
      `${dollars(t.stored?.[field])} → ${dollars(t.now?.[field])} → ${dollars(t.after?.[field])}`;
    const changes = TOTALS.some((f) => t.after?.[f] !== t.now?.[f]);
    out.push(
      `| ${t.plan.name} | ${t.plan.status} | ${row("total_cents")} | ${row("operating_net_cents")} | ${changes ? "**yes**" : "no"} |`,
    );
  }
  out.push("", "## Turned back into a draft and frozen again", "");
  out.push(p.refrozen.length === 0 ? "None." : p.refrozen.map((f) => `- ${f.name}`).join("\n"));

  out.push("", "## Plan offerings whose term changes", "");
  out.push("| Financial Plan | Program | Session | From | To | Why |", "| --- | --- | --- | --- | --- | --- |");
  const moves = [...p.moves].sort(
    (a, b) =>
      setOfPlan.get(a.planOffering.plan_id)!.name.localeCompare(setOfPlan.get(b.planOffering.plan_id)!.name) ||
      programOf(a.planOffering).localeCompare(programOf(b.planOffering)),
  );
  for (const m of moves) {
    const po = m.planOffering;
    out.push(
      `| ${setOfPlan.get(po.plan_id)!.name} | ${programOf(po)} | ${sessions.get(po.plan_session_id ?? "")?.name ?? "–"} | ${planTermLabel(m.from)} | ${planTermLabel(m.to)} | ${m.why} |`,
    );
  }

  out.push("", "## Catalog terms", "", "| Term | First day | Last day | |", "| --- | --- | --- | --- |");
  for (const t of p.made) out.push(`| ${termLabel(t.year, t.name)} | ${t.starts_on} | ${t.ends_on} | made |`);
  for (const r of p.redated)
    out.push(
      `| ${termLabel(r.term.year, r.term.name)} | ${r.term.starts_on} → ${r.starts_on} | ${r.term.ends_on} → ${r.ends_on} | dates change |`,
    );

  out.push(
    "",
    "## Catalog offerings' terms",
    "",
    "Each catalog offering's term, and the rule that set it: a plan offering that links to it, the season its Clubspot",
    "camp's name gives, or the whole year when its camp names none.",
    "",
    "| Term | By a plan | By its camp's season | Whole year |",
    "| --- | --- | --- | --- |",
  );
  const counts = new Map<string, { label: string; plan: number; season: number; year: number }>();
  for (const x of p.placed) {
    const c = counts.get(x.term.id) ?? { label: termLabel(x.term.year, x.term.name), plan: 0, season: 0, year: 0 };
    if (x.rule === "plan") c.plan++;
    else if (x.rule === "camp season") c.season++;
    else c.year++;
    counts.set(x.term.id, c);
  }
  for (const c of [...counts.values()].sort((a, b) => a.label.localeCompare(b.label)))
    out.push(`| ${c.label} | ${c.plan} | ${c.season} | ${c.year} |`);
  const RULES = { plan: "Plan", "camp season": "Camp's season", "whole year": "Whole year" };
  out.push("", "| Term | Program | Session | Starts | Camp | Rule |", "| --- | --- | --- | --- | --- | --- |");
  const label = (x: Placed) => termLabel(x.term.year, x.term.name);
  const startOf = (x: Placed) => s.sessions.find((y) => y.id === x.offering.session_id)?.starts_on ?? "";
  for (const x of [...p.placed].sort(
    (a, b) =>
      label(a).localeCompare(label(b)) ||
      (products.get(a.offering.product_id) ?? "").localeCompare(products.get(b.offering.product_id) ?? "") ||
      startOf(a).localeCompare(startOf(b)),
  )) {
    const rule = x.rule === "plan" ? `${RULES.plan}: ${x.from!.name}` : RULES[x.rule];
    out.push(
      `| ${label(x)} | ${products.get(x.offering.product_id) ?? "–"} | ${sessions.get(x.offering.session_id)?.name ?? "–"} | ${startOf(x)} | ${x.camp ?? "–"} | ${rule} |`,
    );
  }
  const split = p.placed.filter((x) => x.others.length > 0);
  if (split.length > 0) {
    out.push("", "Catalog offerings the year's Financial Plans put in different terms, which take the first's:", "");
    out.push("| Program | Session | Term | Also |", "| --- | --- | --- | --- |");
    for (const x of split)
      out.push(
        `| ${products.get(x.offering.product_id) ?? "–"} | ${sessions.get(x.offering.session_id)?.name ?? "–"} | ${termLabel(x.term.year, x.term.name)}, from ${x.from!.name} | ${x.others.join(", ")} |`,
      );
  }
  return out.join("\n");
}

/** The schemas the frozen-plans hook reads its plan collections and decimals from. */
function planConfig() {
  const dir = path.resolve(import.meta.dirname, "../schemas");
  const schemas = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => ({ name: f.replace(/\.yaml$/, ""), schema: yaml.load(fs.readFileSync(path.join(dir, f), "utf8")) }));
  return frozenPlansConfig(schemas as Parameters<typeof frozenPlansConfig>[0], false, "dry run");
}

// The catalog the engine reads, as frozen-plans.cjs loads it.
const CATALOG = [
  "products",
  "program_areas",
  "accounts",
  "qualifications",
  "qualification_covers",
  "boat_classes",
  "assets",
  "boats",
  "staff_roles",
  "staff_levels",
  "programs",
  "program_boat_classes",
  "offerings",
];

async function read(): Promise<Snapshot> {
  const { get } = await directus();
  const [financialPlans, plans, planTerms, planOfferings, planSessions, products, offerings, sessions, terms] =
    await Promise.all([
      get<FinancialPlan>("financial_plans", [
        "id",
        "name",
        "status",
        "organization_id",
        "fiscal_year",
        "effective_from",
      ]),
      get<Snapshot["plans"][number]>("plans", ["id", "financial_plan_id", "kind"]),
      get<PlanTerm>("plan_terms", ["id", "plan_id", "name", "starts_on", "ends_on", "term_id"]),
      get<PlanOffering>("plan_offerings", ["id", "plan_id", "term_id", "product_id", "offering_id", "plan_session_id"]),
      get<Snapshot["planSessions"][number]>("plan_sessions", ["id", "name", "starts_on"]),
      get<Snapshot["products"][number]>("products", ["id", "name"]),
      get<CatalogOffering>("offerings", ["id", "product_id", "session_id", "term_id"]),
      get<Snapshot["sessions"][number]>("sessions", ["id", "name", "starts_on", "ends_on", "clubspot_camp_id"]),
      get<CatalogTerm>("terms", ["id", "year", "name", "starts_on", "ends_on"]),
    ]);
  const camps = await get<Snapshot["camps"][number]>("clubspot_camps", ["id", "name", "start_date", "end_date"]);
  return { financialPlans, plans, planTerms, planOfferings, planSessions, products, offerings, sessions, camps, terms };
}

/** A Financial Plan's engine input as the hook loads it, but read over REST. */
async function planData(financialPlanId: string): Promise<PlanData> {
  const { get } = await directus();
  const config = planConfig();
  const asEngine = (table: string, rows: Record<string, unknown>[]) => {
    const decimals = new Set(config.decimals[table] ?? []);
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([f, v]) => [f, v !== null && decimals.has(f) ? Number(v) : v])),
    );
  };
  const [set] = await get<{ id: string; fiscal_year: number; organization_id: string }>(
    "financial_plans",
    ["id", "fiscal_year", "organization_id"],
    { id: { _eq: financialPlanId } },
  );
  const plans = await get<{ id: string }>("plans", ["id", "kind", "program_area_id"], {
    financial_plan_id: { _eq: financialPlanId },
  });
  const ids = plans.map((p) => p.id);
  const data: Record<string, unknown> = {};
  for (const table of CATALOG) data[table] = asEngine(table, await get(table, ["*"]));
  for (const table of config.rows) data[table] = asEngine(table, await get(table, ["*"], { plan_id: { _in: ids } }));
  const [organization] = await get("organizations", ["*"], { id: { _eq: set!.organization_id } });
  return {
    ...data,
    fiscal_year: set!.fiscal_year,
    organization,
    organization_cost_accounts: await get("organization_cost_accounts", ["*"], {
      organization_id: { _eq: set!.organization_id },
    }),
    plans,
  } as unknown as PlanData;
}

const totalsOf = (data: PlanData): Totals => {
  const { operating, fundraising, capital_cents, total_cents } = computePlan(data).organization;
  return {
    operating_net_cents: operating.net_cents,
    fundraising_net_cents: fundraising.net_cents,
    capital_cents,
    total_cents,
  };
};

/** The engine's totals now and after the change, beside the stored ones, for each Financial Plan it changes. */
async function dryTotals(p: Proposal, s: Snapshot) {
  const { get } = await directus();
  const setOfPlan = new Map(s.plans.map((x) => [x.id, x.financial_plan_id]));
  const changed = new Set([
    ...p.yearTerms.map((t) => setOfPlan.get(t.plan_id)!),
    ...p.moves.map((m) => setOfPlan.get(m.planOffering.plan_id)!),
  ]);
  const rows = [];
  for (const plan of s.financialPlans.filter((f) => changed.has(f.id))) {
    const [stored] = await get<Totals>("plan_results", [...TOTALS], { financial_plan_id: { _eq: plan.id } });
    const data = await planData(plan.id);
    const now = totalsOf(data);
    const inPlan = new Set(data.plans.map((x) => x.id));
    const termOf = new Map(p.after.planOfferings.map((po) => [po.id, po.term_id]));
    const after = totalsOf({
      ...data,
      plan_terms: p.after.planTerms.filter((t) => inPlan.has(t.plan_id)),
      plan_offerings: data.plan_offerings.map((po) => ({ ...po, term_id: termOf.get(po.id) ?? po.term_id })),
    } as PlanData);
    rows.push({ plan, ...(stored !== undefined && { stored }), now, after });
  }
  return rows;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const applying = flag("--apply");
  if (applying !== undefined) return apply(applying);
  const reviewFile = flag("--review");
  const planFile = flag("--plan");
  if (reviewFile === undefined || planFile === undefined)
    throw new Error("Usage: node scripts/terms.ts --review <file>.md --plan <file>.json | --apply <file>.json");
  const snapshot = await read();
  const p = propose(snapshot, new Date().toISOString().slice(0, 10));
  const totals = await dryTotals(p, snapshot);
  fs.writeFileSync(reviewFile, review(p, snapshot, totals) + "\n");
  fs.writeFileSync(
    planFile,
    JSON.stringify({ made: new Date().toISOString(), operations: p.operations }, null, 2) + "\n",
  );
  process.stdout.write(`Wrote ${reviewFile} and ${planFile}: ${p.operations.length} operations.\n`);
}

if (process.argv[1] === import.meta.filename) await main();
