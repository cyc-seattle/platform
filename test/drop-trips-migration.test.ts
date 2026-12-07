import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0048-drop-trips.cjs";

// Trips and the travel cost type gone, for costs on activities, and the rates kept (cyc-seattle/platform#477), in a real Postgres (PGlite), with
// a trigger like the frozen-plans hook's that refuses every write to the activities.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function before(trips: boolean) {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64));
    CREATE TABLE directus_permissions (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_presets (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE plan_rates (id uuid PRIMARY KEY, plan_id uuid NOT NULL UNIQUE, lodging_per_night_cents integer,
      mileage_rate_cents integer);
    CREATE TABLE plan_trips (id uuid PRIMARY KEY, plan_id uuid, name varchar(255));
    CREATE TABLE organization_cost_accounts (id uuid PRIMARY KEY, cost_type varchar(255));
    INSERT INTO organization_cost_accounts VALUES ('${id(60)}', 'travel'), ('${id(61)}', 'coach_wages');
    CREATE TABLE plan_activities (id uuid PRIMARY KEY, plan_id uuid, trip_id uuid REFERENCES plan_trips (id));
    INSERT INTO plan_rates VALUES ('${id(20)}', '${id(10)}', NULL, 66);
    INSERT INTO plan_activities VALUES ('${id(40)}', '${id(11)}', NULL);
    ${trips ? `INSERT INTO plan_trips VALUES ('${id(50)}', '${id(11)}', 'Fall regatta');` : ""}
    INSERT INTO directus_collections VALUES ('plan_rates'), ('plan_trips'), ('plan_activities');
    INSERT INTO directus_fields (collection, field) VALUES ('plan_rates', 'id'), ('plan_rates', 'mileage_rate_cents'),
      ('plan_trips', 'name'), ('plan_activities', 'trip_id'), ('plan_activities', 'id');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('plan_rates', 'plan_id', 'plans'), ('plan_trips', 'plan_id', 'plans'),
      ('plan_activities', 'trip_id', 'plan_trips'), ('plan_activities', 'plan_id', 'plans');
    INSERT INTO directus_permissions (collection) VALUES ('plan_trips'), ('plan_rates'), ('plan_activities');
    INSERT INTO directus_presets (collection) VALUES ('plan_rates');
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_activities FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const columns = async (db: PGlite, table: string) =>
  (
    await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY column_name`,
    )
  ).rows.map((r) => r.column_name);
const exists = async (db: PGlite, table: string) =>
  (await db.query<{ t: string | null }>(`SELECT to_regclass('${table}')::text AS t`)).rows[0]!.t !== null;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the drop trips migration", { timeout: 30_000 }, () => {
  it("drops trips once there are none, with Directus's records of them, and keeps the rates", async () => {
    const db = await before(false);
    await migrate(db);
    await migrate(db);
    expect(await exists(db, "plan_rates")).toBe(true);
    expect((await db.query("SELECT mileage_rate_cents FROM plan_rates")).rows).toEqual([{ mileage_rate_cents: 66 }]);
    expect(await exists(db, "plan_trips")).toBe(false);
    expect((await db.query("SELECT cost_type FROM organization_cost_accounts")).rows).toEqual([
      { cost_type: "coach_wages" },
    ]);
    expect(await columns(db, "plan_activities")).toEqual(["id", "plan_id"]);
    expect((await db.query("SELECT collection, field FROM directus_fields ORDER BY id")).rows).toEqual([
      { collection: "plan_rates", field: "id" },
      { collection: "plan_rates", field: "mileage_rate_cents" },
      { collection: "plan_activities", field: "id" },
    ]);
    expect((await db.query("SELECT many_collection, many_field FROM directus_relations ORDER BY id")).rows).toEqual([
      { many_collection: "plan_rates", many_field: "plan_id" },
      { many_collection: "plan_activities", many_field: "plan_id" },
    ]);
    expect((await db.query("SELECT collection FROM directus_collections ORDER BY 1")).rows).toEqual([
      { collection: "plan_activities" },
      { collection: "plan_rates" },
    ]);
    expect((await db.query("SELECT collection FROM directus_permissions ORDER BY id")).rows).toEqual([
      { collection: "plan_rates" },
      { collection: "plan_activities" },
    ]);
    expect((await db.query("SELECT collection FROM directus_presets")).rows).toEqual([{ collection: "plan_rates" }]);
    // The activities' trigger is still on.
    await expect(db.exec("DELETE FROM plan_activities")).rejects.toThrow(/refused/);
  });

  it("keeps trips that are left, for a person to move", async () => {
    const db = await before(true);
    await migrate(db);
    expect((await db.query("SELECT name FROM plan_trips")).rows).toEqual([{ name: "Fall regatta" }]);
    expect(await columns(db, "plan_activities")).toEqual(["id", "plan_id", "trip_id"]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await expect(migrate(db)).resolves.toBeUndefined();
  });
});
