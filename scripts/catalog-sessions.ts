// Gives every catalog offering a session (cyc-seattle/platform#430, migration steps 3 to 5): one session for each
// Clubspot session an offering links, merges each plan-made offering into the Clubspot offering it duplicates, and
// gives the rest sessions of their own. Run once, by hand.
//
// The dry run only reads (every request is a GET). It writes a review for the maintainer and a plan of the writes:
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a token that reads the catalog, plans and Clubspot> \
//     node scripts/catalog-sessions.ts --review <review>.md --plan <plan>.json
//
// Once the maintainer approves the review, a Plan Admin who is also an admin applies the plan as it was reviewed.
// Creates carry their IDs and updates are whole values, so running it again does nothing new. A frozen Financial
// Plan whose offerings move is turned back into a draft, changed, and frozen again (cyc-seattle/platform#415):
//
//   DIRECTUS_URL=… DIRECTUS_TOKEN=<a Plan Admin's token> node scripts/catalog-sessions.ts --apply <plan>.json
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { datedName } from "./catalog-names.ts";

export interface ClubspotSession {
  id: string;
  camp_id: string;
  name: string | null;
  start_date: string | null;
  end_date: string | null;
}
export interface Form {
  id: string;
  name: string;
  clubspot_camp_id: string | null;
}
export interface Offering {
  id: string;
  product_id: string;
  name: string | null;
  starts_on: string | null;
  ends_on: string | null;
  registration_form_id: string | null;
  archived_at: string | null;
  clubspot_class_id: string | null;
  clubspot_session_id: string | null;
  session_id: string | null;
}
export interface Product {
  id: string;
  name: string;
  kind: string;
}
export interface PlanOffering {
  id: string;
  offering_id: string;
  financial_plan_id: string;
}
export interface FinancialPlan {
  id: string;
  name: string;
  status: string;
  fiscal_year?: number | null;
}
export interface Snapshot {
  sessions: ClubspotSession[];
  forms: Form[];
  offerings: Offering[];
  products: Product[];
  planOfferings: PlanOffering[];
  financialPlans: FinancialPlan[];
}

export interface NewSession {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  registration_form_id: string | null;
  clubspot_session_id: string | null;
  sort: number;
}
export type Operation =
  | { op: "create"; collection: string; row: Record<string, unknown> & { id: string } }
  | { op: "update"; collection: string; id: string; patch: Record<string, unknown> }
  | { op: "updateMany"; collection: string; ids: string[]; patch: Record<string, unknown> }
  | { op: "unfreeze"; id: string }
  | { op: "refreeze"; id: string };

export interface Merge {
  from: Offering;
  into: Offering;
}
/** A plan-made offering that matches more than one Clubspot offering, or none, so nothing is merged. */
export interface Unmerged {
  offering: Offering;
  why: string;
  candidates: Offering[];
}
export interface Proposal {
  sessions: NewSession[];
  sessionOf: Map<string, string>;
  merges: Merge[];
  unmerged: Unmerged[];
  /** Plan offerings left on a duplicate, because their Financial Plan already plans the offering it merges into. */
  doubled: { planOffering: PlanOffering; merge: Merge }[];
  refrozen: FinancialPlan[];
  /** Program offerings with no dates, put in a year session for the maintainer to check. */
  undated: Offering[];
  operations: Operation[];
}

const MONTHS = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
/** A name without dates it ends with, such as "Weekdays, May 12th - 28th": the session's dates show them. */
export function withoutDates(name: string): string {
  return name.replace(new RegExp(`,?\\s*${MONTHS}\\.?\\s+\\d.*$`, "i"), "").trim();
}

/** The name most of the offerings share, the first on a tie, without its trailing dates. */
/** The value most of them share, the first on a tie. */
function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
}

function commonName(names: (string | null)[]): string {
  const counts = new Map<string, number>();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return withoutDates(best?.[0] ?? "");
}

const sameDates = (a: Offering, b: Offering) =>
  a.starts_on !== null && a.starts_on === b.starts_on && a.ends_on === b.ends_on;

export function propose(s: Snapshot, now: string, id: () => string = randomUUID): Proposal {
  const products = new Map(s.products.map((p) => [p.id, p]));
  const formOfCamp = new Map(s.forms.filter((f) => f.clubspot_camp_id).map((f) => [f.clubspot_camp_id!, f.id]));
  const clubspotSessions = new Map(s.sessions.map((c) => [c.id, c]));
  const plansOf = new Map<string, PlanOffering[]>();
  for (const p of s.planOfferings) plansOf.set(p.offering_id, [...(plansOf.get(p.offering_id) ?? []), p]);

  // 1. Merges: a plan-made offering with exactly one Clubspot offering of its product on the same dates.
  const linked = s.offerings.filter((o) => o.clubspot_session_id !== null);
  const merges: Merge[] = [];
  const unmerged: Unmerged[] = [];
  for (const o of s.offerings) {
    if (o.clubspot_session_id !== null || o.archived_at !== null || !plansOf.has(o.id)) continue;
    if (products.get(o.product_id)?.kind !== "program") continue;
    const candidates = linked.filter((c) => c.product_id === o.product_id && c.archived_at === null && sameDates(c, o));
    if (candidates.length === 1) merges.push({ from: o, into: candidates[0]! });
    else if (candidates.length > 1)
      unmerged.push({ offering: o, why: "more than one Clubspot offering on the same dates", candidates });
    else unmerged.push({ offering: o, why: "no Clubspot offering on the same dates", candidates: [] });
  }
  const mergedInto = new Map(merges.map((m) => [m.from.id, m.into]));

  // 2. Sessions: one per Clubspot session an offering links, then one per kind of offering left.
  const fiscalYear = new Map(s.financialPlans.map((f) => [f.id, f.fiscal_year ?? null]));
  // An offering's year: its first day's, else that of a Financial Plan that plans it, else this year.
  const yearOf = (o: Offering): string =>
    o.starts_on?.slice(0, 4) ??
    (plansOf.get(o.id) ?? [])
      .map((p) => fiscalYear.get(p.financial_plan_id))
      .find((y) => y != null)
      ?.toString() ??
    now.slice(0, 4);
  const productName = (o: Offering) => products.get(o.product_id)?.name ?? "Session";
  const sessions: NewSession[] = [];
  const sessionOf = new Map<string, string>();
  const byClubspot = new Map<string, NewSession>();
  for (const o of linked) {
    let session = byClubspot.get(o.clubspot_session_id!);
    if (session === undefined) {
      const c = clubspotSessions.get(o.clubspot_session_id!);
      const inIt = linked.filter((l) => l.clubspot_session_id === o.clubspot_session_id);
      const names = inIt.map((l) => l.name);
      // The catalog's dates, which staff correct, over Clubspot's; the Clubspot audit reports where they differ.
      const starts = mostCommon(inIt.map((l) => l.starts_on).filter((d) => d !== null));
      const ends = mostCommon(inIt.map((l) => l.ends_on).filter((d) => d !== null));
      session = {
        id: id(),
        name: commonName(names) || withoutDates(c?.name ?? "") || productName(o),
        starts_on: starts ?? c?.start_date ?? `${yearOf(o)}-01-01`,
        ends_on: ends ?? c?.end_date ?? starts ?? `${yearOf(o)}-12-31`,
        registration_form_id: (c && formOfCamp.get(c.camp_id)) ?? o.registration_form_id,
        clubspot_session_id: o.clubspot_session_id,
        sort: 0,
      };
      byClubspot.set(o.clubspot_session_id!, session);
      sessions.push(session);
    }
    sessionOf.set(o.id, session.id);
  }
  const byKey = new Map<string, NewSession>();
  const undated: Offering[] = [];
  for (const o of s.offerings) {
    if (sessionOf.has(o.id)) continue;
    const into = mergedInto.get(o.id);
    if (into !== undefined) {
      sessionOf.set(o.id, sessionOf.get(into.id)!);
      continue;
    }
    const year = yearOf(o);
    const dated = products.get(o.product_id)?.kind === "program" && o.starts_on !== null;
    if (!dated && products.get(o.product_id)?.kind === "program") undated.push(o);
    // Merchandise, charters and storage are sold the whole year, as is an undated program offering until someone
    // dates it: a year session (decision 4).
    const start = dated ? o.starts_on! : `${year}-01-01`;
    const end = dated ? (o.ends_on ?? o.starts_on!) : `${year}-12-31`;
    const name = dated ? withoutDates(o.name ?? "") || datedName(start, end) : year;
    const form = dated ? o.registration_form_id : null;
    const key = [name, start, end, form ?? ""].join("|");
    let session = byKey.get(key);
    if (session === undefined) {
      session = {
        id: id(),
        name,
        starts_on: start,
        ends_on: end,
        registration_form_id: form,
        clubspot_session_id: null,
        sort: 0,
      };
      byKey.set(key, session);
      sessions.push(session);
    }
    sessionOf.set(o.id, session.id);
  }
  // Within a form, sessions sort by their first day, then name.
  const byForm = new Map<string, NewSession[]>();
  for (const session of sessions) {
    const key = session.registration_form_id ?? "";
    byForm.set(key, [...(byForm.get(key) ?? []), session]);
  }
  for (const list of byForm.values()) {
    list.sort((a, b) => a.starts_on.localeCompare(b.starts_on) || a.name.localeCompare(b.name));
    list.forEach((session, i) => (session.sort = i + 1));
  }

  // 3. Repoint plan offerings. A Financial Plan that already plans the target keeps its duplicate row, for review.
  const doubled: Proposal["doubled"] = [];
  const repoints: { planOffering: PlanOffering; into: Offering }[] = [];
  for (const merge of merges) {
    for (const planOffering of plansOf.get(merge.from.id) ?? []) {
      const planned = (plansOf.get(merge.into.id) ?? []).some(
        (p) => p.financial_plan_id === planOffering.financial_plan_id,
      );
      if (planned) doubled.push({ planOffering, merge });
      else repoints.push({ planOffering, into: merge.into });
    }
  }
  const stillPlanned = new Set(doubled.map((d) => d.merge.from.id));
  const plans = new Map(s.financialPlans.map((f) => [f.id, f]));
  const frozenIds = [...new Set(repoints.map((r) => r.planOffering.financial_plan_id))].filter(
    (fp) => plans.get(fp)?.status === "frozen",
  );

  const operations: Operation[] = [];
  for (const session of sessions) operations.push({ op: "create", collection: "sessions", row: { ...session } });
  for (const fp of frozenIds) operations.push({ op: "unfreeze", id: fp });
  for (const r of repoints)
    operations.push({
      op: "update",
      collection: "plan_offerings",
      id: r.planOffering.id,
      patch: { offering_id: r.into.id },
    });
  for (const fp of frozenIds) operations.push({ op: "refreeze", id: fp });
  for (const merge of merges)
    if (!stillPlanned.has(merge.from.id))
      operations.push({ op: "update", collection: "offerings", id: merge.from.id, patch: { archived_at: now } });
  // One request per session: every write to offerings recomputes the team groups (group-policies.cjs).
  const moving = new Map<string, string[]>();
  for (const o of s.offerings) {
    const session = sessionOf.get(o.id)!;
    if (o.session_id !== session) moving.set(session, [...(moving.get(session) ?? []), o.id]);
  }
  for (const [session, ids] of moving)
    operations.push({ op: "updateMany", collection: "offerings", ids, patch: { session_id: session } });

  return {
    sessions,
    sessionOf,
    merges,
    unmerged,
    doubled,
    refrozen: frozenIds.map((fp) => plans.get(fp)!),
    undated,
    operations,
  };
}

const short = (id: string) => id.slice(0, 8);
const dates = (a: string | null, b: string | null) => (a === b || b === null ? `${a}` : `${a} to ${b}`);

export function review(p: Proposal, s: Snapshot): string {
  const products = new Map(s.products.map((x) => [x.id, x.name]));
  const forms = new Map(s.forms.map((f) => [f.id, f.name]));
  const plans = new Map(s.financialPlans.map((f) => [f.id, f.name]));
  const plansOf = (offeringId: string) =>
    [
      ...new Set(
        s.planOfferings.filter((x) => x.offering_id === offeringId).map((x) => plans.get(x.financial_plan_id)),
      ),
    ].join(", ");
  const offeringsIn = (sessionId: string) =>
    s.offerings.filter((o) => p.sessionOf.get(o.id) === sessionId && !p.merges.some((m) => m.from.id === o.id));
  const lines = [
    "# Catalog sessions: the proposal",
    "",
    "Made by `scripts/catalog-sessions.ts` from prod, read-only, for cyc-seattle/platform#430 (migration steps 3 to 5).",
    "Nothing is written until the maintainer approves it. Correct any line, and the proposal is made again.",
    "",
    `In all: ${p.sessions.length} sessions, ${p.merges.length} plan-made offerings merged into their Clubspot`,
    `offering, ${p.unmerged.length} left for a decision, and every one of ${s.offerings.length} offerings given a session.`,
    "",
    "## What's left to decide",
    "",
  ];
  if (p.refrozen.length > 0)
    lines.push(
      `- **Turned back into a draft and frozen again:** ${p.refrozen.map((f) => f.name).join(", ")}. Their results`,
      "  are worked out again when they're frozen again.",
    );
  if (p.doubled.length > 0)
    lines.push(
      "- **Planned twice:** these Financial Plans already plan the Clubspot offering, so their row for the duplicate",
      "  stays, and the duplicate isn't archived. Delete the duplicate row, or keep it:",
      ...p.doubled.map(
        (d) =>
          `  - ${plans.get(d.planOffering.financial_plan_id)}: ${products.get(d.merge.from.product_id)} · ${d.merge.from.name} (\`${short(d.merge.from.id)}\`)`,
      ),
    );
  const ambiguous = p.unmerged.filter((u) => u.candidates.length > 1);
  if (ambiguous.length > 0)
    lines.push(
      "- **More than one Clubspot offering on the same dates,** so nothing is merged. Name the one to merge into:",
      ...ambiguous.map(
        (u) =>
          `  - ${products.get(u.offering.product_id)} · ${u.offering.name} (\`${short(u.offering.id)}\`, ${plansOf(u.offering.id)}): ${u.candidates.map((c) => `${c.name} (\`${short(c.id)}\`)`).join(" or ")}`,
      ),
    );
  if (p.undated.length > 0)
    lines.push(
      "- **No dates:** these program offerings go in a year session until someone dates them. Give each its dates,",
      "  or archive it:",
      ...p.undated.map(
        (o) =>
          `  - ${products.get(o.product_id)} · ${o.name ?? "(no name)"} (\`${short(o.id)}\`${plansOf(o.id) ? `, ${plansOf(o.id)}` : ""})`,
      ),
    );
  if (lines.at(-1) === "") lines.push("- Nothing.");
  lines.push(
    "",
    "## (a) Merges",
    "",
    "Each plan-made offering, its plans' rows moved to the Clubspot offering, then archived.",
    "",
  );
  lines.push("| Program | Plan-made | Dates | Plans | Into (Clubspot) |", "| --- | --- | --- | --- | --- |");
  for (const m of p.merges)
    lines.push(
      `| ${products.get(m.from.product_id)} | ${m.from.name} \`${short(m.from.id)}\` | ${dates(m.from.starts_on, m.from.ends_on)} | ${plansOf(m.from.id)} | ${m.into.name} \`${short(m.into.id)}\` |`,
    );
  lines.push(
    "",
    "## (b) Not merged",
    "",
    "No Clubspot offering on the same dates. Each keeps a session of its own.",
    "",
  );
  lines.push("| Program | Offering | Dates | Plans |", "| --- | --- | --- | --- |");
  for (const u of p.unmerged.filter((x) => x.candidates.length === 0))
    lines.push(
      `| ${products.get(u.offering.product_id)} | ${u.offering.name} \`${short(u.offering.id)}\` | ${dates(u.offering.starts_on, u.offering.ends_on)} | ${plansOf(u.offering.id)} |`,
    );
  lines.push("", "## (c) Sessions", "", "By registration form, then first day. Offerings show their program.", "");
  const byForm = new Map<string, NewSession[]>();
  for (const session of p.sessions) {
    const key = session.registration_form_id ? (forms.get(session.registration_form_id) ?? "?") : "No form";
    byForm.set(key, [...(byForm.get(key) ?? []), session]);
  }
  for (const [form, list] of [...byForm.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`### ${form}`, "", "| Session | Dates | From Clubspot | Offerings |", "| --- | --- | --- | --- |");
    for (const session of list.sort((a, b) => a.sort - b.sort))
      lines.push(
        `| ${session.name} | ${dates(session.starts_on, session.ends_on)} | ${session.clubspot_session_id ? "yes" : "no"} | ${offeringsIn(
          session.id,
        )
          .map((o) => products.get(o.product_id))
          .join(", ")} |`,
      );
    lines.push("");
  }
  return lines.join("\n");
}

async function directus(): Promise<{
  get: <T>(collection: string, fields: string[], filter?: object) => Promise<T[]>;
  send: (method: string, path: string, body?: unknown) => Promise<Response>;
}> {
  const base = process.env["DIRECTUS_URL"];
  const token = process.env["DIRECTUS_TOKEN"];
  if (!base || !token) throw new Error("Set DIRECTUS_URL and DIRECTUS_TOKEN.");
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const get = async <T>(collection: string, fields: string[], filter?: object): Promise<T[]> => {
    const query = `limit=-1&fields=${fields.join(",")}${filter ? `&filter=${encodeURIComponent(JSON.stringify(filter))}` : ""}`;
    const response = await send("GET", `/items/${collection}?${query}`);
    if (!response.ok) throw new Error(`GET ${collection}: ${response.status} ${await response.text()}`);
    return ((await response.json()) as { data: T[] }).data;
  };
  return { get, send };
}

async function read(): Promise<Snapshot> {
  const { get } = await directus();
  const [sessions, forms, offerings, products, planOfferings, financialPlans] = await Promise.all([
    get<ClubspotSession>("clubspot_sessions", ["id", "camp_id", "name", "start_date", "end_date"]),
    get<Form>("registration_forms", ["id", "name", "clubspot_camp_id"]),
    get<Offering>("offerings", [
      "id",
      "product_id",
      "name",
      "starts_on",
      "ends_on",
      "registration_form_id",
      "archived_at",
      "clubspot_class_id",
      "clubspot_session_id",
      "session_id",
    ]),
    get<Product>("products", ["id", "name", "kind"]),
    get<{ id: string; offering_id: string; plan_id: { financial_plan_id: string } }>("plan_offerings", [
      "id",
      "offering_id",
      "plan_id.financial_plan_id",
    ]),
    get<FinancialPlan>("financial_plans", ["id", "name", "status", "fiscal_year"]),
  ]);
  return {
    sessions,
    forms,
    offerings,
    products,
    planOfferings: planOfferings.map((p) => ({
      id: p.id,
      offering_id: p.offering_id,
      financial_plan_id: p.plan_id.financial_plan_id,
    })),
    financialPlans,
  };
}

/** Applies a reviewed plan in order. A row that exists is skipped; a Financial Plan already a draft stays one. */
async function apply(file: string): Promise<void> {
  const { operations } = JSON.parse(fs.readFileSync(file, "utf8")) as { operations: Operation[] };
  const { send: raw } = await directus();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  // Directus answers 502 to 504 while it's busy; wait and send it again. A second between writes keeps it calm.
  const send = async (method: string, path: string, body?: unknown) => {
    for (let wait = 2000; ; wait *= 2) {
      const r = await raw(method, path, body);
      if (![502, 503, 504].includes(r.status) || wait > 64000) {
        if (method !== "GET") await sleep(1000);
        return r;
      }
      process.stdout.write(`${method} ${path}: ${r.status}, trying again in ${wait / 1000}s\n`);
      await sleep(wait);
    }
  };
  const must = async (what: string, response: Promise<Response>) => {
    const r = await response;
    if (!r.ok) throw new Error(`${what}: ${r.status} ${await r.text()}`);
    return r;
  };
  for (const o of operations) {
    if (o.op === "create") {
      if ((await send("GET", `/items/${o.collection}/${o.row.id}?fields=id`)).ok) continue;
      await must(`create ${o.collection} ${o.row.id}`, send("POST", `/items/${o.collection}`, o.row));
    } else if (o.op === "updateMany") {
      await must(
        `update ${o.collection} ×${o.ids.length}`,
        send("PATCH", `/items/${o.collection}`, { keys: o.ids, data: o.patch }),
      );
    } else if (o.op === "update") {
      await must(`update ${o.collection} ${o.id}`, send("PATCH", `/items/${o.collection}/${o.id}`, o.patch));
    } else {
      const r = await must(`read ${o.id}`, send("GET", `/items/financial_plans/${o.id}?fields=status`));
      const { status } = ((await r.json()) as { data: { status: string } }).data;
      const want = o.op === "unfreeze" ? "draft" : "frozen";
      if (status !== want)
        await must(`${o.op} ${o.id}`, send("PATCH", `/items/financial_plans/${o.id}`, { status: want }));
    }
  }
  process.stdout.write(`Applied ${operations.length} operations.\n`);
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
      "Usage: node scripts/catalog-sessions.ts --review <file>.md --plan <file>.json | --apply <file>.json",
    );
  const snapshot = await read();
  const now = new Date().toISOString();
  const p = propose(snapshot, now);
  fs.writeFileSync(reviewFile, review(p, snapshot) + "\n");
  fs.writeFileSync(planFile, JSON.stringify({ made: now, operations: p.operations }, null, 2) + "\n");
  process.stdout.write(`Wrote ${reviewFile} and ${planFile}: ${p.operations.length} operations.\n`);
}

if (process.argv[1] === import.meta.filename) await main();
