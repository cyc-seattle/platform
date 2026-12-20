import type { Id, Plan, PlanData } from "./types.ts";

/** The catalog the engine reads as it is now. The frozen-plans hook watches the same tables. */
export const CATALOG = [
  "products",
  "program_areas",
  "accounts",
  "form_990_lines",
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
] as const;

/** Which rows of a table to read: those whose `field` is one of `in`, or is `eq`. */
export type Where = { field: string; in: readonly Id[] } | { field: string; eq: Id };

/** Reads a table's rows as the source gives them, such as Postgres through knex, or the Directus API. */
export type ReadRows = (table: string, where?: Where) => Promise<Record<string, unknown>[]>;

/** The tables that hold a plan's rows, and each table's decimal fields, which a source gives as strings. */
export interface PlanTables {
  rows: readonly string[];
  decimals: Readonly<Record<string, readonly string[]>>;
}

/** A `date` as `YYYY-MM-DD`, whether the source gives a string, or a `Date` at UTC or local midnight. */
function dateString(value: unknown): string {
  if (!(value instanceof Date)) return String(value).slice(0, 10);
  if (value.getUTCHours() === 0 && value.getUTCMinutes() === 0) return value.toISOString().slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** Rows as the engine reads them: decimals as numbers, and dates as strings. */
export function engineRows(
  decimals: PlanTables["decimals"],
  table: string,
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  const numbers = new Set(decimals[table] ?? []);
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([field, value]) => {
        if (value === null) return [field, value];
        if (numbers.has(field)) return [field, Number(value)];
        if (value instanceof Date) return [field, dateString(value)];
        return [field, value];
      }),
    ),
  );
}

/**
 * Everything `computePlan` reads for `plans`, a Financial Plan's. `set` is the Financial Plan: its organization and
 * year are the calculation's. The frozen-plans hook and the `plan` task both load a plan with it.
 */
export async function loadPlan(
  read: ReadRows,
  set: { organization_id: Id; fiscal_year: number },
  plans: Plan[],
  tables: PlanTables,
): Promise<PlanData> {
  const rows = async (table: string, where?: Where) => engineRows(tables.decimals, table, await read(table, where));
  const data: Record<string, unknown[]> = Object.fromEntries(
    await Promise.all(CATALOG.map(async (table) => [table, await rows(table)])),
  );
  // A catalog offering's name is its session's (cyc-seattle/platform#430).
  const sessions = new Map((await rows("sessions")).map((s) => [s["id"], s["name"]]));
  data["offerings"] = (data["offerings"] as Record<string, unknown>[]).map((o) => ({
    ...o,
    name: sessions.get(o["session_id"]) ?? null,
  }));
  const ids = plans.map((plan) => plan.id);
  for (const table of tables.rows) data[table] = await rows(table, { field: "plan_id", in: ids });
  const [organization] = await rows("organizations", { field: "id", eq: set.organization_id });
  return {
    ...data,
    fiscal_year: set.fiscal_year,
    organization,
    organization_cost_accounts: await rows("organization_cost_accounts", {
      field: "organization_id",
      eq: set.organization_id,
    }),
    plans,
  } as unknown as PlanData;
}
