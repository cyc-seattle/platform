import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0049-rates-list.cjs";

// The year's rates as a list of prices (cyc-seattle/platform#477), in a real Postgres (PGlite), with a trigger like
// the frozen-plans hook's that refuses every write to the rates.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, OTHER] = [id(1), id(2)];
const [FROZEN, DRAFT, ELSEWHERE] = [id(3), id(4), id(5)];
const [FROZEN_OPS, DRAFT_OPS, ELSEWHERE_OPS] = [id(10), id(11), id(12)];
const [TRAVEL, WAGES] = [id(30), id(31)];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64), one_field varchar(64));
    CREATE TABLE accounts (id uuid PRIMARY KEY);
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, organization_id uuid, status varchar(255));
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL, kind varchar(255) NOT NULL);
    CREATE TABLE organization_cost_accounts (id uuid PRIMARY KEY, organization_id uuid, cost_type varchar(255),
      account_id uuid);
    CREATE TABLE plan_rates (id uuid PRIMARY KEY, plan_id uuid NOT NULL UNIQUE, lodging_per_night_cents integer,
      mileage_rate_cents integer);
    INSERT INTO accounts VALUES ('${TRAVEL}'), ('${WAGES}');
    INSERT INTO financial_plans VALUES ('${FROZEN}', '${ORG}', 'frozen'), ('${DRAFT}', '${ORG}', 'draft'),
      ('${ELSEWHERE}', '${OTHER}', 'draft');
    INSERT INTO plans VALUES ('${FROZEN_OPS}', '${FROZEN}', 'operations'), ('${DRAFT_OPS}', '${DRAFT}', 'operations'),
      ('${ELSEWHERE_OPS}', '${ELSEWHERE}', 'operations');
    INSERT INTO organization_cost_accounts VALUES ('${id(40)}', '${ORG}', 'travel', '${TRAVEL}'),
      ('${id(41)}', '${ORG}', 'coach_wages', '${WAGES}');
    INSERT INTO plan_rates VALUES ('${id(20)}', '${FROZEN_OPS}', NULL, 66), ('${id(21)}', '${DRAFT_OPS}', 15000, 73),
      ('${id(22)}', '${ELSEWHERE_OPS}', NULL, 70);
    INSERT INTO directus_fields (collection, field) VALUES ('plan_rates', 'id'), ('plan_rates', 'lodging_per_night_cents'),
      ('plan_rates', 'mileage_rate_cents');
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_rates FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const columns = async (db: PGlite, table: string) =>
  (
    await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY column_name`,
    )
  ).rows.map((r) => r.column_name);

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the rates list migration", { timeout: 30_000 }, () => {
  it("makes each plan's rates rows on its travel account, frozen plans' included, and drops the travel cost type", async () => {
    const db = await before();
    await migrate(db);
    await migrate(db);
    const { rows } = await db.query(
      "SELECT plan_id, name, unit, amount_cents, account_id FROM plan_rates ORDER BY plan_id, name",
    );
    expect(rows).toEqual([
      { plan_id: FROZEN_OPS, name: "Mileage, a mile", unit: "miles", amount_cents: 66, account_id: TRAVEL },
      { plan_id: DRAFT_OPS, name: "Lodging, a night", unit: "nights", amount_cents: 15000, account_id: TRAVEL },
      { plan_id: DRAFT_OPS, name: "Mileage, a mile", unit: "miles", amount_cents: 73, account_id: TRAVEL },
    ]);
    expect(await columns(db, "plan_rates")).toEqual(["account_id", "amount_cents", "id", "name", "plan_id", "unit"]);
    const { rows: constraints } = await db.query(
      "SELECT conname, contype FROM pg_constraint WHERE conrelid = 'plan_rates'::regclass AND contype IN ('p', 'f', 'u') ORDER BY conname",
    );
    expect(constraints).toEqual([
      { conname: "plan_rates_account_id_foreign", contype: "f" },
      { conname: "plan_rates_pkey", contype: "p" },
    ]);
    expect((await db.query("SELECT cost_type FROM organization_cost_accounts")).rows).toEqual([
      { cost_type: "coach_wages" },
    ]);
    expect((await db.query("SELECT field, special FROM directus_fields ORDER BY id")).rows).toEqual([
      { field: "id", special: null },
      { field: "name", special: null },
      { field: "amount_cents", special: null },
      { field: "account_id", special: "m2o" },
      { field: "unit", special: null },
    ]);
    expect((await db.query("SELECT many_field, one_collection FROM directus_relations")).rows).toEqual([
      { many_field: "account_id", one_collection: "accounts" },
    ]);
    // The rates' trigger is back on.
    await expect(db.exec("DELETE FROM plan_rates")).rejects.toThrow(/refused/);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await expect(migrate(db)).resolves.toBeUndefined();
  });
});
