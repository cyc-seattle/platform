// Gives every catalog offering a session before step 7 makes `offerings.session_id` required
// (cyc-seattle/platform#430; research/2026-11-30-plan-vs-catalog.md in cyc-seattle/workplace, decision 4). An
// offering with no session is one of:
//
// - merchandise or a boat charter, sold all year: it goes in its year's session, such as "2026", on no form;
// - archived, with no registrations, activities or plan offerings: it's deleted, and its schedule days with it (the
//   foreign key cascades), since a weekly schedule alone records nothing that happened;
// - archived, but referenced: it goes in a session named by its dates, as the catalog names a dated session;
// - anything else, which the maintainer decides: it's listed, and the plan leaves it alone.
//
// A session that exists with the same name and dates is used, not made again. Run once, by hand.
//
// The dry run only reads (every request is a GET). It writes a review for the maintainer and a plan of the writes:
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a token that reads the catalog and every plan> \
//     node scripts/session-less-offerings.ts --review <review>.md --plan <plan>.json
//
// Apply it once the maintainer has approved the review:
//
//   DIRECTUS_URL=… DIRECTUS_TOKEN=<an admin's token> node scripts/session-less-offerings.ts --apply <plan>.json
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { datedName } from "../src/syncs/clubspot/catalog-names.ts";
import { apply, directus, type Operation } from "./directus-rest.ts";

export interface Offering {
  id: string;
  name: string | null;
  product_id: { id: string; name: string; kind: string } | null;
  starts_on: string | null;
  ends_on: string | null;
  archived_at: string | null;
  clubspot_class_id: string | null;
}

export interface Session {
  id: string;
  name: string;
  starts_on: string | null;
  ends_on: string | null;
}

/** How many rows of each kind reference an offering, by its id. */
export type References = Map<string, Record<string, number>>;

/** What keeps an archived offering: something sold, run or planned. Its schedule days alone don't. */
const KEEPS = ["registrations", "activities", "plan offerings"];

/** Sold all year, so in its year's session (decision 4). */
const YEARLY = ["merchandise", "charter"];

export type Outcome =
  | { kind: "year"; session: string; made: boolean }
  | { kind: "dated"; session: string; made: boolean }
  | { kind: "delete" }
  | { kind: "decide"; why: string };

export interface Plan {
  outcomes: { offering: Offering; outcome: Outcome; references: Record<string, number> }[];
  operations: Operation[];
}

/** What happens to each offering with no session, and the writes that do it. */
export function planSessions(offerings: Offering[], sessions: Session[], references: References): Plan {
  const operations: Operation[] = [];
  const known = new Map(sessions.map((s) => [`${s.name}|${s.starts_on}|${s.ends_on}`, s.id]));
  const made = new Set<string>();
  const sessionFor = (name: string, starts_on: string, ends_on: string) => {
    const key = `${name}|${starts_on}|${ends_on}`;
    const found = known.get(key);
    if (found !== undefined) return { id: found, made: made.has(found) };
    const id = randomUUID();
    known.set(key, id);
    made.add(id);
    operations.push({
      op: "create",
      collection: "sessions",
      row: { id, name, starts_on, ends_on, registration_form_id: null },
    });
    return { id, made: true };
  };
  const outcomes: Plan["outcomes"] = [];
  const sorted = [...offerings].sort(
    (a, b) => (a.starts_on ?? "").localeCompare(b.starts_on ?? "") || a.id.localeCompare(b.id),
  );
  for (const offering of sorted) {
    const refs = references.get(offering.id) ?? {};
    const referenced = KEEPS.some((what) => (refs[what] ?? 0) > 0);
    const kind = offering.product_id?.kind ?? null;
    const starts = offering.starts_on;
    const ends = offering.ends_on ?? starts;
    let outcome: Outcome;
    if (kind !== null && YEARLY.includes(kind)) {
      if (starts === null) outcome = { kind: "decide", why: "sold all year, but has no dates to tell its year" };
      else {
        const year = starts.slice(0, 4);
        const session = sessionFor(year, `${year}-01-01`, `${year}-12-31`);
        operations.push({ op: "update", collection: "offerings", id: offering.id, patch: { session_id: session.id } });
        outcome = { kind: "year", session: year, made: session.made };
      }
    } else if (offering.archived_at !== null && !referenced) {
      operations.push({ op: "delete", collection: "offerings", id: offering.id });
      outcome = { kind: "delete" };
    } else if (offering.archived_at !== null && starts !== null && ends !== null) {
      const name = datedName(starts, ends);
      const session = sessionFor(name, starts, ends);
      operations.push({ op: "update", collection: "offerings", id: offering.id, patch: { session_id: session.id } });
      outcome = { kind: "dated", session: name, made: session.made };
    } else {
      outcome = {
        kind: "decide",
        why: offering.archived_at === null ? "live, with no session" : "archived and referenced, with no dates",
      };
    }
    outcomes.push({ offering, outcome, references: refs });
  }
  return { outcomes, operations };
}

const describe = (o: Outcome) =>
  o.kind === "year" || o.kind === "dated"
    ? `In ${o.kind === "year" ? "its year's" : "a dated"} session, ${o.session}${o.made ? " (new)" : ""}`
    : o.kind === "delete"
      ? "Delete: archived, with no registrations, activities or plan offerings"
      : `Decide: ${o.why}`;

/** The review the maintainer reads: a count of each outcome, then every offering. */
export function review(plan: Plan): string {
  const count = (kind: Outcome["kind"]) => plan.outcomes.filter((o) => o.outcome.kind === kind).length;
  const sessions = plan.operations.filter((o) => o.op === "create").length;
  const lines = [
    "# Catalog offerings with no session (step 7 of cyc-seattle/platform#430)",
    "",
    `${plan.outcomes.length} offerings have no session. ${count("year")} go in their year's session, ` +
      `${count("dated")} in a dated session, ${count("delete")} are deleted, and ${count("decide")} need a decision. ` +
      `${sessions} sessions are made.`,
    "",
    "| Offering | Program | Kind | Dates | Archived | References | What happens |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const { offering: o, outcome, references } of plan.outcomes) {
    const refs =
      Object.entries(references)
        .filter(([, n]) => n > 0)
        .map(([what, n]) => `${n} ${what}`)
        .join(", ") || "none";
    const dates = o.starts_on === null ? "none" : `${o.starts_on} to ${o.ends_on ?? "?"}`;
    lines.push(
      `| ${o.name ?? "(no name)"} \`${o.id.slice(0, 8)}\` | ${o.product_id?.name ?? "none"} | ` +
        `${o.product_id?.kind ?? "none"} | ${dates} | ${o.archived_at === null ? "no" : "yes"} | ${refs} | ` +
        `${describe(outcome)} |`,
    );
  }
  return lines.join("\n");
}

const REFERENCES = [
  ["registrations", "registrations"],
  ["offering_schedule", "schedule days"],
  ["activities", "activities"],
  ["plan_offerings", "plan offerings"],
] as const;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const toApply = arg("--apply");
  if (toApply !== undefined) return apply(toApply);
  const reviewFile = arg("--review");
  const planFile = arg("--plan");
  if (reviewFile === undefined || planFile === undefined) throw new Error("Pass --review and --plan, or --apply.");

  const { get } = await directus();
  const offerings = await get<Offering>(
    "offerings",
    [
      "id",
      "name",
      "product_id.id",
      "product_id.name",
      "product_id.kind",
      "starts_on",
      "ends_on",
      "archived_at",
      "clubspot_class_id",
    ],
    { session_id: { _null: true } },
  );
  const sessions = await get<Session>("sessions", ["id", "name", "starts_on", "ends_on"]);
  const references: References = new Map(offerings.map((o) => [o.id, {}]));
  const ids = offerings.map((o) => o.id);
  for (const [collection, what] of REFERENCES) {
    for (let i = 0; i < ids.length; i += 100) {
      const rows = await get<{ offering_id: string }>(collection, ["offering_id"], {
        offering_id: { _in: ids.slice(i, i + 100) },
      });
      for (const row of rows) {
        const refs = references.get(row.offering_id)!;
        refs[what] = (refs[what] ?? 0) + 1;
      }
    }
  }
  const plan = planSessions(offerings, sessions, references);
  fs.writeFileSync(reviewFile, review(plan) + "\n");
  fs.writeFileSync(planFile, JSON.stringify({ operations: plan.operations }, null, 2) + "\n");
  process.stdout.write(`Wrote ${reviewFile} and ${planFile}: ${plan.operations.length} operations.\n`);
}

if (process.argv[1] === import.meta.filename) await main();
