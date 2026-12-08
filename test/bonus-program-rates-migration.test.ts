import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0050-bonus-program-rates.cjs";

// Each owner's programs take its bonus rate, and a shared cost rate from the indirect cost rates, which go
// (cyc-seattle/platform#498), in a real Postgres (PGlite), with a trigger like the frozen-plans hook's that refuses
// every write to a frozen plan's rows.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64));
    CREATE TABLE directus_permissions (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_presets (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE plan_bonus_owners (id uuid PRIMARY KEY, plan_id uuid, role_name varchar(255),
      bonus_rate numeric(12, 4) NOT NULL, basis varchar(255) DEFAULT 'after_indirect_costs');
    CREATE TABLE plan_bonus_owner_products (id uuid PRIMARY KEY, plan_id uuid,
      bonus_owner_id uuid REFERENCES plan_bonus_owners (id), product_id uuid);
    CREATE TABLE plan_indirect_cost_rates (id uuid PRIMARY KEY, plan_id uuid, product_id uuid,
      indirect_cost_rate numeric(12, 4) NOT NULL);
    -- In plan 10, after indirect costs, by default and by name; in plan 11, before them.
    INSERT INTO plan_bonus_owners VALUES
      ('${id(20)}', '${id(10)}', 'Director', 0.9, NULL),
      ('${id(21)}', '${id(10)}', 'Coach', 0.05, 'after_indirect_costs'),
      ('${id(22)}', '${id(11)}', 'Director', 0.1, 'before_indirect_costs');
    INSERT INTO plan_bonus_owner_products VALUES
      ('${id(30)}', '${id(10)}', '${id(20)}', '${id(40)}'),
      ('${id(31)}', '${id(10)}', '${id(20)}', '${id(41)}'),
      ('${id(32)}', '${id(10)}', '${id(21)}', '${id(40)}'),
      ('${id(33)}', '${id(11)}', '${id(22)}', '${id(40)}');
    INSERT INTO plan_indirect_cost_rates VALUES
      ('${id(50)}', '${id(10)}', '${id(40)}', 0.3737),
      ('${id(51)}', '${id(11)}', '${id(40)}', 0.25);
    INSERT INTO directus_collections VALUES ('plan_bonus_owners'), ('plan_bonus_owner_products'),
      ('plan_indirect_cost_rates');
    INSERT INTO directus_fields (collection, field) VALUES ('plan_bonus_owners', 'bonus_rate'),
      ('plan_bonus_owners', 'basis'), ('plan_bonus_owners', 'role_name'), ('plan_indirect_cost_rates', 'id'),
      ('plan_indirect_cost_rates', 'indirect_cost_rate'), ('plan_bonus_owner_products', 'product_id');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('plan_indirect_cost_rates', 'plan_id', 'plans'), ('plan_bonus_owner_products', 'plan_id', 'plans');
    INSERT INTO directus_permissions (collection) VALUES ('plan_indirect_cost_rates'), ('plan_bonus_owners');
    INSERT INTO directus_presets (collection) VALUES ('plan_indirect_cost_rates'), ('plan_bonus_owners');
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_bonus_owner_products
      FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const columns = async (db: PGlite, table: string) =>
  (
    await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY column_name`,
    )
  ).rows.map((r) => r.column_name);

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the bonus program rates migration", { timeout: 30_000 }, () => {
  it("gives each owner's programs its bonus rate, and a shared cost rate from the indirect cost rates", async () => {
    const db = await before();
    await migrate(db);
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT id, bonus_rate::float AS bonus, shared_cost_rate::float AS shared
           FROM plan_bonus_owner_products ORDER BY id`,
      ),
    ).toEqual([
      // After indirect costs: the program's rate, or 0 with none.
      { id: id(30), bonus: 0.9, shared: 0.3737 },
      { id: id(31), bonus: 0.9, shared: 0 },
      { id: id(32), bonus: 0.05, shared: 0.3737 },
      // Before them: 0.
      { id: id(33), bonus: 0.1, shared: 0 },
    ]);
    expect(await columns(db, "plan_bonus_owners")).toEqual(["id", "plan_id", "role_name"]);
    // The products' trigger is on again.
    await expect(db.exec("DELETE FROM plan_bonus_owner_products")).rejects.toThrow(/refused/);
  });

  it("drops the indirect cost rates, with Directus's records of them", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, "SELECT to_regclass('plan_indirect_cost_rates')::text AS t")).toEqual([{ t: null }]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY id")).toEqual([
      { collection: "plan_bonus_owners", field: "role_name" },
      { collection: "plan_bonus_owner_products", field: "product_id" },
      { collection: "plan_bonus_owner_products", field: "bonus_rate" },
      { collection: "plan_bonus_owner_products", field: "shared_cost_rate" },
    ]);
    expect(await rows(db, "SELECT collection FROM directus_collections ORDER BY 1")).toEqual([
      { collection: "plan_bonus_owner_products" },
      { collection: "plan_bonus_owners" },
    ]);
    expect(await rows(db, "SELECT many_collection FROM directus_relations")).toEqual([
      { many_collection: "plan_bonus_owner_products" },
    ]);
    expect(await rows(db, "SELECT collection FROM directus_permissions")).toEqual([
      { collection: "plan_bonus_owners" },
    ]);
    expect(await rows(db, "SELECT collection FROM directus_presets")).toEqual([{ collection: "plan_bonus_owners" }]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await expect(migrate(db)).resolves.toBeUndefined();
  });
});
