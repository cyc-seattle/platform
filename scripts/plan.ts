// Loads a Financial Plan from a Directus as the frozen-plans hook does, and calculates it with this checkout's engine,
// for a dry run of a change to prod data or to the engine. Read-only. With --out, it also writes what it loaded as
// JSON: give it a path in the git-ignored .scratch/, since it holds prod rows (docs/ops.md).
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a Plan Reader's token> mise run plan -- <Financial Plan id> [--out <file>]
import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { discoverSchemaFiles } from "../src/directus/client.ts";
import { computePlan, loadPlan, type Plan, type EngineOutput, type ReadRows } from "../src/planning/index.ts";
import { DirectusClient } from "../src/syncs/runtime/client.ts";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";

type Row = Record<string, unknown>;

interface SchemaField {
  collection: string;
  field: string;
  type: string;
}

/** Each collection's fields in the schemas, without aliases, which aren't columns, and its timestamp fields. */
function columnsOf(schemas: { schema: unknown }[]): Map<string, { fields: string[]; timestamps: Set<string> }> {
  const columns = new Map<string, { fields: string[]; timestamps: Set<string> }>();
  for (const { schema } of schemas)
    for (const { collection, field, type } of (schema as { fields?: SchemaField[] }).fields ?? []) {
      if (type === "alias") continue;
      const of = columns.get(collection) ?? { fields: [], timestamps: new Set<string>() };
      of.fields.push(field);
      if (type === "timestamp") of.timestamps.add(field);
      columns.set(collection, of);
    }
  return columns;
}

/**
 * Reads every matching row's columns over the Directus API, as the hook reads them from the database. A timestamp is
 * the date alone, as the hook's driver gives the engine one.
 */
function apiReader(client: DirectusClient, columns: ReturnType<typeof columnsOf>): ReadRows {
  return async (table, where) => {
    const of = columns.get(table);
    if (of === undefined) throw new Error(`No collection ${table} in the schemas.`);
    const filter =
      where === undefined
        ? undefined
        : { [where.field]: "in" in where ? { _in: where.in.join(",") } : { _eq: where.eq } };
    const rows = await client.readItems<Row>(table, { limit: -1, fields: of.fields, ...(filter && { filter }) });
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([field, value]) => [
          field,
          of.timestamps.has(field) && typeof value === "string" ? value.slice(0, 10) : value,
        ]),
      ),
    );
  };
}

const dollars = (cents: number | null | undefined) =>
  cents == null ? "—" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The organization's totals, each program area's net, and the count of errors and warnings. */
function summary(out: EngineOutput, areaNames: Map<unknown, unknown>): [string, string][] {
  const { organization: o } = out;
  return [
    ["revenue", dollars(o.revenue_cents)],
    ["expenses", dollars(o.expenses_cents)],
    ["change in net assets", dollars(o.change_in_net_assets_cents)],
    ["net change in cash", dollars(o.net_change_in_cash_cents)],
    ...out.pnl
      .filter((p) => p.level === "program_area")
      .map((p): [string, string] => [
        `net: ${String(areaNames.get(p.subject_id) ?? p.subject_id)}`,
        dollars(p.net_cents),
      ]),
    ["errors / warnings", `${out.warnings.filter((w) => w.severity === "error").length} / ${out.warnings.length}`],
  ];
}

async function main() {
  const [id, flag, out] = process.argv.slice(2);
  const baseUrl = process.env["DIRECTUS_URL"];
  const token = process.env["DIRECTUS_TOKEN"];
  if (id === undefined || (flag !== undefined && (flag !== "--out" || out === undefined)))
    throw new Error("usage: mise run plan -- <Financial Plan id> [--out <file>]");
  if (!baseUrl || !token) throw new Error("Set DIRECTUS_URL and DIRECTUS_TOKEN.");

  const schemas = discoverSchemaFiles(path.resolve(import.meta.dirname, "../schemas")).map(({ name, path: file }) => ({
    name,
    schema: yaml.load(fs.readFileSync(file, "utf8")),
  }));
  const tables = frozenPlansConfig(schemas, false, "");
  const client = new DirectusClient(baseUrl, token);
  const read = apiReader(client, columnsOf(schemas));

  const [set] = await read("financial_plans", { field: "id", eq: id });
  if (set === undefined) throw new Error(`No Financial Plan ${id}.`);
  const plans = (await read("plans", { field: "financial_plan_id", eq: id })).map(
    ({ id, kind, program_area_id }) => ({ id, kind, program_area_id }) as Plan,
  );
  const data = await loadPlan(read, set as { organization_id: string; fiscal_year: number }, plans, tables);
  if (out !== undefined) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(data));
    console.log(`Wrote what it loaded to ${out}.`);
  }

  const areaNames = new Map(data.program_areas.map((a) => [a.id, a.name]));
  console.log(`${String(set["name"])} (${String(set["status"])}, ${String(set["fiscal_year"])})`);
  for (const [label, value] of summary(computePlan(data), areaNames)) console.log(`  ${label.padEnd(28)}${value}`);
}

if (import.meta.main) await main();
