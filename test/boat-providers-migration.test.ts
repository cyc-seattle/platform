import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { RESULTS, up } from "../stacks/backend/migrations/cyc0060-boat-providers.cjs";

// Each boat row's counts move to providers, in a real Postgres (PGlite), with triggers like the frozen-plans hook's
// that refuse every write to a plan row, and every delete of results while the hook's flag is off.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [org, draft, frozen, bare] = [id(1), id(10), id(11), id(12)];
const [draftOps, draftArea, frozenOps, frozenArea, bareArea] = [id(20), id(21), id(22), id(23), id(24)];
const [fj, rib] = [id(30), id(31)];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE organizations (id uuid PRIMARY KEY, name varchar(255), short_name varchar(255));
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, organization_id uuid, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL, kind varchar(255) NOT NULL,
      program_area_id uuid, notes json);
    CREATE TABLE boat_classes (id uuid PRIMARY KEY);
    CREATE TABLE plan_boat_rates (id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES plans (id),
      boat_class_id uuid NOT NULL, maintenance_per_boat_hour_cents integer NOT NULL, fuel_per_hour_cents integer,
      charter_per_day_cents integer);
    CREATE TABLE plan_activity_boats (id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES plans (id),
      activity_id uuid NOT NULL, boat_class_id uuid NOT NULL, count integer NOT NULL DEFAULT 0,
      sailor_owned integer, chartered integer);
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY, hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64), one_field varchar(64));
    INSERT INTO directus_fields (collection, field) VALUES ('plan_activity_boats', 'count'),
      ('plan_activity_boats', 'chartered'), ('plan_activity_boats', 'sailor_owned'),
      ('plan_boat_rates', 'charter_per_day_cents'), ('plan_boat_rates', 'fuel_per_hour_cents');
    ${RESULTS.map((t) => `CREATE TABLE ${t} (id serial PRIMARY KEY, financial_plan_id uuid NOT NULL);`).join("\n")}

    INSERT INTO organizations VALUES ('${org}', 'A Sailing Club', 'ASC');
    INSERT INTO financial_plans VALUES ('${draft}', '${org}', 'draft'), ('${frozen}', '${org}', 'frozen'),
      ('${bare}', '${org}', 'draft');
    INSERT INTO plans VALUES ('${draftOps}', '${draft}', 'operations', NULL, NULL),
      ('${draftArea}', '${draft}', 'program_area', NULL, NULL), ('${frozenOps}', '${frozen}', 'operations', NULL, NULL),
      ('${frozenArea}', '${frozen}', 'program_area', NULL, NULL), ('${bareArea}', '${bare}', 'program_area', NULL, NULL);
    INSERT INTO boat_classes VALUES ('${fj}'), ('${rib}');
    INSERT INTO plan_boat_rates VALUES ('${id(40)}', '${draftOps}', '${fj}', 100, NULL, 5000),
      ('${id(41)}', '${draftOps}', '${rib}', 200, 300, NULL), ('${id(42)}', '${frozenOps}', '${fj}', 100, NULL, NULL);
    INSERT INTO plan_activity_boats VALUES
      ('${id(50)}', '${draftArea}', '${id(90)}', '${fj}', 6, 2, 1),
      ('${id(51)}', '${draftArea}', '${id(90)}', '${rib}', 0, NULL, 2),
      ('${id(52)}', '${frozenArea}', '${id(91)}', '${fj}', 4, 3, NULL),
      ('${id(53)}', '${bareArea}', '${id(92)}', '${rib}', 1, NULL, NULL);
    ${RESULTS.map((t) => `INSERT INTO ${t} (financial_plan_id) VALUES ('${draft}'), ('${frozen}'), ('${bare}');`).join("\n")}

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plans FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_activity_boats
      FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_boat_rates FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE FUNCTION results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN OLD;
    END $$;
    ${RESULTS.map((t) => `CREATE TRIGGER results BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION results();`).join("\n")}
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

/** Each Financial Plan's boat rows, as its activity, class, provider and count. */
const boats = (db: PGlite, set: string) =>
  rows(
    db,
    `SELECT b.activity_id, b.boat_class_id, v.name AS provider, b.count FROM plan_activity_boats b
      JOIN plans p ON p.id = b.plan_id JOIN plan_boat_providers v ON v.id = b.provider_id
      WHERE p.financial_plan_id = '${set}' ORDER BY b.boat_class_id, v.name`,
  );

const providers = (db: PGlite, set: string) =>
  rows(
    db,
    `SELECT v.name, v.owned_by_organization, p.kind FROM plan_boat_providers v JOIN plans p ON p.id = v.plan_id
      WHERE p.financial_plan_id = '${set}' ORDER BY v.name`,
  );

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the boat providers migration", { timeout: 30_000 }, () => {
  it("moves each boat row's counts to providers in its Operations Plan", async () => {
    const db = await before();
    await migrate(db);
    expect(await providers(db, draft)).toEqual([
      { name: "ASC", owned_by_organization: true, kind: "operations" },
      { name: "Charter", owned_by_organization: false, kind: "operations" },
      { name: "Participants", owned_by_organization: false, kind: "operations" },
    ]);
    expect(await boats(db, draft)).toEqual([
      { activity_id: id(90), boat_class_id: fj, provider: "ASC", count: 6 },
      { activity_id: id(90), boat_class_id: fj, provider: "Charter", count: 1 },
      { activity_id: id(90), boat_class_id: fj, provider: "Participants", count: 2 },
      { activity_id: id(90), boat_class_id: rib, provider: "Charter", count: 2 },
    ]);
    expect(
      await rows(
        db,
        `SELECT v.name, r.boat_class_id, r.per_day_cents, r.plan_id FROM plan_boat_provider_rates r
          JOIN plan_boat_providers v ON v.id = r.provider_id`,
      ),
    ).toEqual([{ name: "Charter", boat_class_id: fj, per_day_cents: 5000, plan_id: draftOps }]);
  });

  it("moves a frozen plan's rows the same way, and keeps its results", async () => {
    const db = await before();
    await migrate(db);
    expect(await providers(db, frozen)).toEqual([
      { name: "ASC", owned_by_organization: true, kind: "operations" },
      { name: "Participants", owned_by_organization: false, kind: "operations" },
    ]);
    expect(await boats(db, frozen)).toEqual([
      { activity_id: id(91), boat_class_id: fj, provider: "ASC", count: 4 },
      { activity_id: id(91), boat_class_id: fj, provider: "Participants", count: 3 },
    ]);
    for (const table of RESULTS) {
      expect(await rows(db, `SELECT financial_plan_id FROM ${table}`), table).toEqual([{ financial_plan_id: frozen }]);
    }
  });

  it("gives a Financial Plan with boats and no Operations Plan one, with the organization's provider", async () => {
    const db = await before();
    await migrate(db);
    expect(await providers(db, bare)).toEqual([{ name: "ASC", owned_by_organization: true, kind: "operations" }]);
    expect(await boats(db, bare)).toEqual([{ activity_id: id(92), boat_class_id: rib, provider: "ASC", count: 1 }]);
  });

  it("drops the old columns and Directus's records of them, and turns the triggers back on", async () => {
    const db = await before();
    await migrate(db);
    const columns = await rows(
      db,
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name IN ('plan_activity_boats', 'plan_boat_rates') ORDER BY table_name, ordinal_position`,
    );
    expect(columns.map((c) => Object.values(c as Record<string, string>).join("."))).toEqual([
      "plan_activity_boats.id",
      "plan_activity_boats.plan_id",
      "plan_activity_boats.activity_id",
      "plan_activity_boats.boat_class_id",
      "plan_activity_boats.count",
      "plan_activity_boats.provider_id",
      "plan_boat_rates.id",
      "plan_boat_rates.plan_id",
      "plan_boat_rates.boat_class_id",
      "plan_boat_rates.maintenance_per_boat_hour_cents",
      "plan_boat_rates.fuel_per_hour_cents",
    ]);
    const fields = await rows(db, `SELECT collection, field FROM directus_fields ORDER BY id`);
    expect(fields.slice(0, 2)).toEqual([
      { collection: "plan_activity_boats", field: "count" },
      { collection: "plan_boat_rates", field: "fuel_per_hour_cents" },
    ]);
    await expect(db.exec(`DELETE FROM plan_activity_boats`)).rejects.toThrow("refused");
    await expect(db.exec(`DELETE FROM plan_results`)).rejects.toThrow("refused");
  });

  it("records the new tables, columns and links for Directus's schema apply to fill in", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, `SELECT collection FROM directus_collections ORDER BY collection`)).toEqual([
      { collection: "plan_boat_provider_rates" },
      { collection: "plan_boat_providers" },
    ]);
    const fields = await rows(db, `SELECT collection || '.' || field AS f FROM directus_fields ORDER BY id`);
    expect(fields.map((r) => (r as { f: string }).f).slice(2)).toEqual([
      "plan_boat_providers.id",
      "plan_boat_providers.plan_id",
      "plan_boat_providers.name",
      "plan_boat_providers.owned_by_organization",
      "plan_boat_provider_rates.id",
      "plan_boat_provider_rates.plan_id",
      "plan_boat_provider_rates.provider_id",
      "plan_boat_provider_rates.boat_class_id",
      "plan_boat_provider_rates.per_day_cents",
      "plan_activity_boats.provider_id",
    ]);
    expect(
      await rows(
        db,
        `SELECT many_collection, many_field, one_collection, one_field FROM directus_relations ORDER BY id`,
      ),
    ).toEqual([
      { many_collection: "plan_boat_providers", many_field: "plan_id", one_collection: "plans", one_field: null },
      { many_collection: "plan_boat_provider_rates", many_field: "plan_id", one_collection: "plans", one_field: null },
      {
        many_collection: "plan_boat_provider_rates",
        many_field: "provider_id",
        one_collection: "plan_boat_providers",
        one_field: "rates",
      },
      {
        many_collection: "plan_boat_provider_rates",
        many_field: "boat_class_id",
        one_collection: "boat_classes",
        one_field: null,
      },
      {
        many_collection: "plan_activity_boats",
        many_field: "provider_id",
        one_collection: "plan_boat_providers",
        one_field: null,
      },
    ]);
  });

  it("does nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const after = await boats(db, draft);
    await migrate(db);
    expect(await boats(db, draft)).toEqual(after);
    expect(await rows(db, `SELECT count(*)::int AS n FROM plan_boat_providers`)).toEqual([{ n: 6 }]);
  });

  it("fails, changing nothing, when a Financial Plan has two Operations Plans", async () => {
    const db = await before();
    await db.exec(`
      ALTER TABLE plans DISABLE TRIGGER refuse;
      INSERT INTO plans VALUES ('${id(25)}', '${draft}', 'operations', NULL, NULL);
      ALTER TABLE plans ENABLE TRIGGER refuse;
    `);
    await expect(migrate(db)).rejects.toThrow("more than one Operations Plan");
    expect(await rows(db, `SELECT to_regclass('plan_boat_providers') AS t`)).toEqual([{ t: null }]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_boat_providers') AS t`)).toEqual([{ t: null }]);
  });
});
