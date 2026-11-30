// Moves the plan-made catalog offerings with no Clubspot match back into the plan (cyc-seattle/platform#430, step 4;
// research/2026-11-30-plan-vs-catalog.md in cyc-seattle/workplace, decision 8). Each plan offering that plans one
// keeps its product and planned session, which cyc0038 filled, and loses its catalog offering. The catalog offering
// is deleted if nothing else references it, and archived if registrations, a schedule or activities do. Planned
// sessions with no catalog session are renamed by the catalog's naming rules, one plan at a time, and a plan's
// planned sessions left with one name and the same dates become one. Run once, by hand.
//
// The dry run only reads (every request is a GET). It writes a review for the maintainer, with each changed
// Financial Plan's totals as stored, as the engine works them out now, and after the move, and a plan of the writes:
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a token that reads the catalog and every plan> \
//     node scripts/plan-only-offerings.ts --review <review>.md --plan <plan>.json
//
// Apply it only once the engine that names a plan offering by its planned session has deployed, and Sail Team's
// plan screens read planned sessions. A frozen Financial Plan that changes is turned back into a draft, changed,
// and frozen again, which works its results out again (cyc-seattle/platform#415):
//
//   DIRECTUS_URL=… DIRECTUS_TOKEN=<a Plan Admin's token who is also an admin> \
//     node scripts/plan-only-offerings.ts --apply <plan>.json
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { computePlan, type PlanData } from "../src/planning/index.ts";
import { nameSessions } from "../src/syncs/clubspot/session-names.ts";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";
import { apply, directus, type Operation } from "./directus-rest.ts";

export interface CatalogOffering {
  id: string;
  product_id: string;
  name: string | null;
  starts_on: string | null;
  ends_on: string | null;
  archived_at: string | null;
  clubspot_class_id: string | null;
  session_id: string | null;
}
export interface PlanOffering {
  id: string;
  plan_id: string;
  offering_id: string | null;
  product_id: string | null;
  plan_session_id: string | null;
  starts_on: string | null;
  ends_on: string | null;
}
export interface PlanSession {
  id: string;
  plan_id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  session_id: string | null;
  sort: number | null;
}
export interface FinancialPlan {
  id: string;
  name: string;
  status: string;
}
export interface Snapshot {
  offerings: CatalogOffering[];
  planOfferings: PlanOffering[];
  planSessions: PlanSession[];
  plans: { id: string; financial_plan_id: string }[];
  financialPlans: FinancialPlan[];
  products: { id: string; name: string }[];
  programs: { product_id: string; program_group_id: string | null }[];
  raceTeamGroups: string[];
  /** Catalog offerings that registrations, a schedule or activities reference. */
  referenced: string[];
}

export interface Proposal {
  /** Each plan-only catalog offering, and the plan offerings that plan it. */
  moved: { offering: CatalogOffering; planOfferings: PlanOffering[]; deleted: boolean }[];
  /** Plan offerings left on their catalog offering, because neither they nor it has dates for a planned session. */
  undated: PlanOffering[];
  created: PlanSession[];
  renamed: { session: PlanSession; from: string }[];
  /** Planned sessions folded into another in their plan with the same name and dates. */
  merged: { into: PlanSession; from: PlanSession }[];
  toDecide: { session: PlanSession; tried: string[]; why?: string }[];
  refrozen: FinancialPlan[];
  operations: Operation[];
  /** The rows as they'd be after the move, for the engine's dry run. */
  after: { planOfferings: PlanOffering[]; planSessions: PlanSession[]; deletedOfferings: Set<string> };
}

/** A name without its program's, as "Guppies Week 3" is Week 3 of Guppies. */
export function withoutProgram(name: string, program: string | undefined): string {
  if (program === undefined || !name.toLowerCase().startsWith(`${program.toLowerCase()} `)) return name;
  return name.slice(program.length + 1).trim() || name;
}

const datesKey = (s: Pick<PlanSession, "plan_id" | "name" | "starts_on" | "ends_on">) =>
  `${s.plan_id}|${s.name.toLowerCase()}|${s.starts_on}|${s.ends_on}`;

export function propose(s: Snapshot, id: () => string = randomUUID): Proposal {
  const products = new Map(s.products.map((p) => [p.id, p]));
  const offeringById = new Map(s.offerings.map((o) => [o.id, o]));
  const planned = new Map<string, PlanOffering[]>();
  for (const po of s.planOfferings)
    if (po.offering_id !== null) planned.set(po.offering_id, [...(planned.get(po.offering_id) ?? []), po]);
  const referenced = new Set(s.referenced);

  // A plan-made offering with no Clubspot match has no catalog session: #440 gave every Clubspot-linked one its own.
  const planOnly = s.offerings.filter(
    (o) => o.session_id === null && o.clubspot_class_id === null && planned.has(o.id),
  );

  const planOfferings = new Map(s.planOfferings.map((po) => [po.id, { ...po }]));
  const sessions = new Map(s.planSessions.map((ps) => [ps.id, { ...ps }]));
  const created: PlanSession[] = [];
  const undated: PlanOffering[] = [];
  const moved: Proposal["moved"] = [];
  const fills = new Map<string, Partial<PlanOffering>>();
  const byKey = new Map<string, PlanSession>();
  for (const ps of sessions.values()) if (ps.session_id === null) byKey.set(datesKey(ps), ps);

  for (const offering of planOnly) {
    const theirs: PlanOffering[] = [];
    for (const original of planned.get(offering.id)!) {
      const po = planOfferings.get(original.id)!;
      const fill: Partial<PlanOffering> = {};
      if (po.product_id === null) fill.product_id = offering.product_id;
      if (po.plan_session_id === null) {
        const starts = po.starts_on ?? offering.starts_on;
        const ends = po.ends_on ?? offering.ends_on ?? starts;
        if (starts === null || ends === null) {
          undated.push(original);
          continue;
        }
        const name = withoutProgram(offering.name ?? "", products.get(offering.product_id)?.name);
        const key = datesKey({ plan_id: po.plan_id, name: name || "Session", starts_on: starts, ends_on: ends });
        let session = byKey.get(key);
        if (session === undefined) {
          session = {
            id: id(),
            plan_id: po.plan_id,
            name: name || "Session",
            starts_on: starts,
            ends_on: ends,
            session_id: null,
            sort: null,
          };
          byKey.set(key, session);
          sessions.set(session.id, session);
          created.push(session);
        }
        fill.plan_session_id = session.id;
      }
      Object.assign(po, fill, { offering_id: null });
      if (Object.keys(fill).length > 0) fills.set(po.id, fill);
      theirs.push(po);
    }
    if (theirs.length === 0) continue;
    // Still planned by a plan offering left on it, or referenced by an actual, it can't be deleted.
    const stillPlanned = theirs.length < planned.get(offering.id)!.length;
    moved.push({ offering, planOfferings: theirs, deleted: !stillPlanned && !referenced.has(offering.id) });
  }
  const movedOfferings = new Set(moved.flatMap((m) => m.planOfferings.map((po) => po.id)));

  // The rules name each plan's planned sessions with no catalog session, from what their offerings were called.
  const raceGroups = new Set(s.raceTeamGroups);
  const renamed: Proposal["renamed"] = [];
  const toDecide: Proposal["toDecide"] = [];
  // A planned session no offering runs in has nothing to name it by, so it keeps its name.
  const holding = new Set([...planOfferings.values()].map((po) => po.plan_session_id));
  const plansOf = new Map<string, PlanSession[]>();
  for (const ps of sessions.values())
    if (ps.session_id === null && holding.has(ps.id)) plansOf.set(ps.plan_id, [...(plansOf.get(ps.plan_id) ?? []), ps]);
  for (const [plan, planSessions] of plansOf) {
    const inPlan = [...planOfferings.values()].filter((po) => po.plan_id === plan && po.plan_session_id !== null);
    const sessionOf = new Map(inPlan.map((po) => [po.id, po.plan_session_id!]));
    const naming = inPlan.map((po) => {
      const catalog = offeringById.get(s.planOfferings.find((x) => x.id === po.id)!.offering_id ?? "");
      const product = po.product_id ?? catalog?.product_id ?? "";
      const own = catalog?.name ? withoutProgram(catalog.name, products.get(product)?.name) : null;
      return { id: po.id, product_id: product, name: own ?? sessions.get(po.plan_session_id!)!.name };
    });
    const named = planSessions.map((ps) => ({
      ...ps,
      registration_form_id: null,
      clubspot_session_id: null,
    }));
    const result = nameSessions(
      { sessions: [], offerings: naming, programs: s.programs, raceTeamGroups: [...raceGroups] },
      named,
      sessionOf,
      new Map(),
      products,
    );
    for (const n of named) {
      const ps = sessions.get(n.id)!;
      if (n.name === ps.name || n.name === "") continue;
      renamed.push({ session: ps, from: ps.name });
      ps.name = n.name;
    }
    for (const d of result.toDecide)
      toDecide.push({
        session: sessions.get(d.session.id)!,
        tried: d.tried,
        ...(d.why !== undefined && { why: d.why }),
      });
  }

  // One name and the same dates in a plan is one planned session.
  const merged: Proposal["merged"] = [];
  const keeper = new Map<string, PlanSession>();
  const ordered = [...sessions.values()]
    .filter((ps) => ps.session_id === null)
    .sort((a, b) => (a.sort ?? Infinity) - (b.sort ?? Infinity) || a.id.localeCompare(b.id));
  for (const ps of ordered) {
    const key = datesKey(ps);
    const into = keeper.get(key);
    if (into === undefined) {
      keeper.set(key, ps);
      continue;
    }
    merged.push({ into, from: ps });
    for (const po of planOfferings.values()) if (po.plan_session_id === ps.id) po.plan_session_id = into.id;
    sessions.delete(ps.id);
  }

  // Frozen Financial Plans whose rows change are turned back into drafts first, and frozen again last.
  const financialPlanOf = new Map(s.plans.map((p) => [p.id, p.financial_plan_id]));
  const touched = new Set<string>();
  for (const po of planOfferings.values())
    if (movedOfferings.has(po.id) || fills.has(po.id)) touched.add(financialPlanOf.get(po.plan_id)!);
  for (const { session } of renamed) touched.add(financialPlanOf.get(session.plan_id)!);
  for (const { from } of merged) touched.add(financialPlanOf.get(from.plan_id)!);
  const refrozen = s.financialPlans.filter((f) => touched.has(f.id) && f.status === "frozen");

  const createdIds = new Set(created.map((c) => c.id));
  const mergedIds = new Set(merged.map((m) => m.from.id));
  const operations: Operation[] = [
    ...refrozen.map((f): Operation => ({ op: "unfreeze", id: f.id })),
    ...created
      .filter((c) => !mergedIds.has(c.id))
      .map((c): Operation => ({
        op: "create",
        collection: "plan_sessions",
        row: { id: c.id, plan_id: c.plan_id, name: c.name, starts_on: c.starts_on, ends_on: c.ends_on },
      })),
    ...renamed
      .filter(({ session }) => !createdIds.has(session.id) && !mergedIds.has(session.id))
      .map(({ session }): Operation => ({
        op: "update",
        collection: "plan_sessions",
        id: session.id,
        patch: { name: session.name },
      })),
  ];
  // Each plan offering whose catalog offering, product or planned session changes, in one write each.
  const original = new Map(s.planOfferings.map((po) => [po.id, po]));
  const cleared: string[] = [];
  for (const po of planOfferings.values()) {
    const was = original.get(po.id)!;
    const patch: Record<string, unknown> = {};
    if (po.product_id !== was.product_id) patch["product_id"] = po.product_id;
    if (po.plan_session_id !== was.plan_session_id) patch["plan_session_id"] = po.plan_session_id;
    const clears = po.offering_id !== was.offering_id;
    if (Object.keys(patch).length === 0) {
      if (clears) cleared.push(po.id);
      continue;
    }
    if (clears) patch["offering_id"] = null;
    operations.push({ op: "update", collection: "plan_offerings", id: po.id, patch });
  }
  if (cleared.length > 0)
    operations.push({ op: "updateMany", collection: "plan_offerings", ids: cleared, patch: { offering_id: null } });
  for (const { from } of merged)
    if (!createdIds.has(from.id)) operations.push({ op: "delete", collection: "plan_sessions", id: from.id });
  const now = new Date().toISOString();
  for (const m of moved) {
    if (m.deleted) operations.push({ op: "delete", collection: "offerings", id: m.offering.id });
    else if (m.offering.archived_at === null)
      operations.push({ op: "update", collection: "offerings", id: m.offering.id, patch: { archived_at: now } });
  }
  operations.push(...refrozen.map((f): Operation => ({ op: "refreeze", id: f.id })));

  return {
    moved,
    undated,
    created: created.filter((c) => !mergedIds.has(c.id)),
    renamed,
    merged,
    toDecide,
    refrozen,
    operations,
    after: {
      planOfferings: [...planOfferings.values()],
      planSessions: [...sessions.values()],
      deletedOfferings: new Set(moved.filter((m) => m.deleted).map((m) => m.offering.id)),
    },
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

const short = (id: string) => id.slice(0, 8);
const dollars = (cents: number | undefined) =>
  cents === undefined ? "–" : `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

export function review(
  p: Proposal,
  s: Snapshot,
  totals: { plan: FinancialPlan; stored?: Totals; now?: Totals; after?: Totals }[],
): string {
  const products = new Map(s.products.map((x) => [x.id, x.name]));
  const financialPlanOf = new Map(s.plans.map((x) => [x.id, x.financial_plan_id]));
  const financialPlans = new Map(s.financialPlans.map((f) => [f.id, f.name]));
  const planName = (planId: string) => financialPlans.get(financialPlanOf.get(planId) ?? "") ?? short(planId);
  const sessionName = new Map(p.after.planSessions.map((ps) => [ps.id, ps.name]));
  const out: string[] = [
    "# Plan-only offerings: back into the plan",
    "",
    "Made by `scripts/plan-only-offerings.ts` from prod, read-only, for cyc-seattle/platform#430 (step 4).",
    "Nothing is written until the maintainer approves it. Correct any line, and the proposal is made again.",
    "",
    `In all: ${p.moved.length} catalog offerings go back into the plan, planned by ` +
      `${p.moved.reduce((n, m) => n + m.planOfferings.length, 0)} plan offerings. ` +
      `${p.moved.filter((m) => m.deleted).length} are deleted and ${p.moved.filter((m) => !m.deleted).length} archived. ` +
      `${p.renamed.length} planned sessions are renamed, ${p.merged.length} folded into another, and ${p.created.length} made.`,
    "",
    "## Totals",
    "",
    "Each changed Financial Plan's totals: as stored, as the engine works them out today, and after the move. A frozen",
    "one is frozen again, so its totals must not change.",
    "",
    "| Financial Plan | Status | Total | | Operating net | | | Changes? |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    "| | | stored → now → after | | stored → now → after | | | |",
  ];
  for (const t of totals) {
    const row = (field: (typeof TOTALS)[number]) =>
      `${dollars(t.stored?.[field])} → ${dollars(t.now?.[field])} → ${dollars(t.after?.[field])}`;
    const changes = TOTALS.some((f) => t.after?.[f] !== (t.plan.status === "frozen" ? t.stored : t.now)?.[f]);
    out.push(
      `| ${t.plan.name} | ${t.plan.status} | ${row("total_cents")} | | ${row("operating_net_cents")} | | | ${changes ? "**yes**" : "no"} |`,
    );
  }
  out.push("", "## What's left to decide", "");
  if (p.refrozen.length > 0)
    out.push(
      `- **Turned back into a draft and frozen again:** ${p.refrozen.map((f) => f.name).join(", ")}. Their results are worked out again when they're frozen again.`,
    );
  for (const d of p.toDecide)
    out.push(
      `- Planned session **${d.session.name}** \`${short(d.session.id)}\` in ${planName(d.session.plan_id)}: the rules can't name it cleanly${d.why ? ` (${d.why})` : ""}. They tried: ${d.tried.join("; ")}.`,
    );
  for (const po of p.undated)
    out.push(
      `- Plan offering \`${short(po.id)}\` in ${planName(po.plan_id)} has no dates anywhere, so it stays as it is.`,
    );
  if (p.refrozen.length + p.toDecide.length + p.undated.length === 0) out.push("Nothing.");

  out.push("", "## Offerings", "", "| Product | Catalog offering | Dates | Planned session | Plans | Then |");
  out.push("| --- | --- | --- | --- | --- | --- |");
  const sorted = [...p.moved].sort(
    (a, b) =>
      (products.get(a.offering.product_id) ?? "").localeCompare(products.get(b.offering.product_id) ?? "") ||
      (a.offering.starts_on ?? "").localeCompare(b.offering.starts_on ?? ""),
  );
  for (const m of sorted) {
    const o = m.offering;
    const dates = o.starts_on === o.ends_on || o.ends_on === null ? `${o.starts_on}` : `${o.starts_on} to ${o.ends_on}`;
    const planned = [...new Set(m.planOfferings.map((po) => sessionName.get(po.plan_session_id ?? "") ?? "–"))];
    const plans = [...new Set(m.planOfferings.map((po) => planName(po.plan_id)))];
    out.push(
      `| ${products.get(o.product_id) ?? short(o.product_id)} | ${o.name ?? ""} \`${short(o.id)}\` | ${dates} | ${planned.join(", ")} | ${plans.join(", ")} | ${m.deleted ? "deleted" : "archived: an actual references it"} |`,
    );
  }

  out.push(
    "",
    "## Planned sessions renamed",
    "",
    "| Financial Plan | Was | Now | Dates |",
    "| --- | --- | --- | --- |",
  );
  for (const r of [...p.renamed].sort((a, b) => planName(a.session.plan_id).localeCompare(planName(b.session.plan_id))))
    out.push(
      `| ${planName(r.session.plan_id)} | ${r.from} | ${r.session.name} | ${r.session.starts_on} to ${r.session.ends_on} |`,
    );
  if (p.merged.length > 0) {
    out.push("", "## Planned sessions folded together", "", "| Financial Plan | Name | Dates | Folded into |");
    out.push("| --- | --- | --- | --- |");
    for (const m of p.merged)
      out.push(
        `| ${planName(m.from.plan_id)} | ${m.from.name} | ${m.from.starts_on} to ${m.from.ends_on} | \`${short(m.into.id)}\` |`,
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
  const [offerings, planOfferings, planSessions, plans, financialPlans, products, programs, raceTeams] =
    await Promise.all([
      get<CatalogOffering>("offerings", [
        "id",
        "product_id",
        "name",
        "starts_on",
        "ends_on",
        "archived_at",
        "clubspot_class_id",
        "session_id",
      ]),
      get<PlanOffering>("plan_offerings", [
        "id",
        "plan_id",
        "offering_id",
        "product_id",
        "plan_session_id",
        "starts_on",
        "ends_on",
      ]),
      get<PlanSession>("plan_sessions", ["id", "plan_id", "name", "starts_on", "ends_on", "session_id", "sort"]),
      get<{ id: string; financial_plan_id: string }>("plans", ["id", "financial_plan_id"]),
      get<FinancialPlan>("financial_plans", ["id", "name", "status"]),
      get<{ id: string; name: string }>("products", ["id", "name"]),
      get<{ product_id: string; program_group_id: string | null }>("programs", ["product_id", "program_group_id"]),
      get<{ program_group_id: string }>("race_teams", ["program_group_id"]),
    ]);
  const candidates = offerings.filter((o) => o.session_id === null).map((o) => o.id);
  const referenced = new Set<string>();
  for (let i = 0; i < candidates.length; i += 50) {
    const filter = { offering_id: { _in: candidates.slice(i, i + 50) } };
    for (const collection of ["registrations", "offering_schedule", "activities"])
      for (const row of await get<{ offering_id: string }>(collection, ["offering_id"], filter))
        referenced.add(row.offering_id);
  }
  return {
    offerings,
    planOfferings,
    planSessions,
    plans,
    financialPlans,
    products,
    programs,
    raceTeamGroups: raceTeams.map((r) => r.program_group_id),
    referenced: [...referenced],
  };
}

/** Each Financial Plan's engine input as the hook loads it, but read over REST. */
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

/** The engine's totals now and after the move, beside the stored ones, for each Financial Plan the move changes. */
async function dryTotals(p: Proposal, s: Snapshot) {
  const { get } = await directus();
  const financialPlanOf = new Map(s.plans.map((x) => [x.id, x.financial_plan_id]));
  const changed = new Set([
    ...p.moved.flatMap((m) => m.planOfferings.map((po) => financialPlanOf.get(po.plan_id)!)),
    ...p.renamed.map((r) => financialPlanOf.get(r.session.plan_id)!),
  ]);
  const rows = [];
  for (const plan of s.financialPlans.filter((f) => changed.has(f.id))) {
    const [stored] = await get<Totals>("plan_results", [...TOTALS], { financial_plan_id: { _eq: plan.id } });
    const data = await planData(plan.id);
    const now = totalsOf(data);
    const inPlan = new Set(data.plans.map((x) => x.id));
    const after = totalsOf({
      ...data,
      offerings: data.offerings.filter((o) => !p.after.deletedOfferings.has(o.id)),
      plan_offerings: data.plan_offerings.map((po) => {
        const moved = p.after.planOfferings.find((x) => x.id === po.id);
        if (moved === undefined) return po;
        const { offering_id, product_id, plan_session_id } = moved;
        return { ...po, offering_id, product_id, plan_session_id };
      }),
      plan_sessions: p.after.planSessions.filter((ps) => inPlan.has(ps.plan_id)),
    });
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
    throw new Error(
      "Usage: node scripts/plan-only-offerings.ts --review <file>.md --plan <file>.json | --apply <file>.json",
    );
  const snapshot = await read();
  const p = propose(snapshot);
  const totals = await dryTotals(p, snapshot);
  fs.writeFileSync(reviewFile, review(p, snapshot, totals) + "\n");
  fs.writeFileSync(
    planFile,
    JSON.stringify({ made: new Date().toISOString(), operations: p.operations }, null, 2) + "\n",
  );
  process.stdout.write(`Wrote ${reviewFile} and ${planFile}: ${p.operations.length} operations.\n`);
}

if (process.argv[1] === import.meta.filename) await main();
