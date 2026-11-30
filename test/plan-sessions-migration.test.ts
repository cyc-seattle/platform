import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0038-plan-sessions.cjs";

// The plan's own sessions (cyc-seattle/platform#430), in a real Postgres (PGlite), with a trigger like the
// frozen-plans hook's that refuses every write to a plan offering.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [FROZEN, DRAFT] = [id(1), id(2)];
const [GUPPIES, TEEN, CHARTERS] = [id(11), id(12), id(13)];
const [WEEK1, WEEK1_TEEN, MAY, CHARTER, UNDATED] = [id(21), id(22), id(23), id(24), id(25)];
const CATALOG_WEEK1 = id(31);
const GUPPIES_MAY = id(26);

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64), one_field varchar(64));
    CREATE TABLE plans (id uuid PRIMARY KEY);
    CREATE TABLE products (id uuid PRIMARY KEY, name varchar NOT NULL);
    CREATE TABLE sessions (id uuid PRIMARY KEY, name varchar NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL);
    CREATE TABLE offerings (id uuid PRIMARY KEY, product_id uuid NOT NULL REFERENCES products (id), name varchar,
      starts_on date, ends_on date, session_id uuid REFERENCES sessions (id));
    CREATE TABLE plan_offerings (id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES plans (id),
      offering_id uuid NOT NULL REFERENCES offerings (id), starts_on date, ends_on date);

    INSERT INTO plans VALUES ('${FROZEN}'), ('${DRAFT}');
    INSERT INTO products VALUES ('${GUPPIES}', 'Guppies'), ('${TEEN}', 'Teen Sailing'), ('${CHARTERS}', 'Charters');
    INSERT INTO sessions VALUES ('${CATALOG_WEEK1}', 'Week 1', '2026-06-22', '2026-06-26');
    INSERT INTO offerings VALUES
      -- Two actuals in one catalog session, and a plan-made offering, a nameless one, and an undated one.
      ('${WEEK1}', '${GUPPIES}', 'June 22 - June 26', '2026-06-22', '2026-06-26', '${CATALOG_WEEK1}'),
      ('${WEEK1_TEEN}', '${TEEN}', 'June 22 - June 26', '2026-06-22', '2026-06-26', '${CATALOG_WEEK1}'),
      ('${MAY}', '${TEEN}', 'May', '2027-05-01', '2027-05-31', NULL),
      ('${GUPPIES_MAY}', '${GUPPIES}', 'Guppies May', '2027-05-01', '2027-05-31', NULL),
      ('${CHARTER}', '${CHARTERS}', NULL, '2026-01-01', '2026-12-31', NULL),
      ('${UNDATED}', '${GUPPIES}', 'Someday', NULL, NULL, NULL);
    INSERT INTO plan_offerings VALUES
      ('${id(41)}', '${FROZEN}', '${WEEK1}', '2026-06-22', '2026-06-26'),
      ('${id(42)}', '${FROZEN}', '${WEEK1_TEEN}', '2026-06-22', '2026-06-26'),
      ('${id(43)}', '${DRAFT}', '${WEEK1}', '2026-06-22', '2026-06-26'),
      ('${id(44)}', '${DRAFT}', '${MAY}', NULL, NULL),
      ('${id(49)}', '${DRAFT}', '${GUPPIES_MAY}', NULL, NULL),
      ('${id(45)}', '${DRAFT}', '${CHARTER}', '2026-01-01', '2026-12-31'),
      ('${id(46)}', '${DRAFT}', '${UNDATED}', NULL, NULL);

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'frozen'; END $$;
    CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE ON plan_offerings FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the plan sessions migration", { timeout: 30_000 }, () => {
  it("gives each plan's offerings that share a name and dates one planned session", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT plan_id, name, starts_on::text, ends_on::text, sort, session_id FROM plan_sessions
          ORDER BY plan_id, sort`,
      ),
    ).toEqual([
      {
        plan_id: FROZEN,
        name: "Week 1",
        starts_on: "2026-06-22",
        ends_on: "2026-06-26",
        sort: 1,
        session_id: CATALOG_WEEK1,
      },
      { plan_id: DRAFT, name: "Charters", starts_on: "2026-01-01", ends_on: "2026-12-31", sort: 1, session_id: null },
      {
        plan_id: DRAFT,
        name: "Week 1",
        starts_on: "2026-06-22",
        ends_on: "2026-06-26",
        sort: 2,
        session_id: CATALOG_WEEK1,
      },
      { plan_id: DRAFT, name: "May", starts_on: "2027-05-01", ends_on: "2027-05-31", sort: 3, session_id: null },
    ]);
  });

  it("gives each plan offering its product and planned session, and lets its catalog offering go", async () => {
    const db = await before();
    await migrate(db);
    const planned = await rows(
      db,
      `SELECT p.id, p.product_id, s.name AS session FROM plan_offerings p
        LEFT JOIN plan_sessions s ON s.id = p.plan_session_id ORDER BY p.id`,
    );
    expect(planned).toEqual([
      { id: id(41), product_id: GUPPIES, session: "Week 1" },
      { id: id(42), product_id: TEEN, session: "Week 1" },
      { id: id(43), product_id: GUPPIES, session: "Week 1" },
      { id: id(44), product_id: TEEN, session: "May" },
      { id: id(45), product_id: CHARTERS, session: "Charters" },
      // No dates anywhere, so no planned session.
      { id: id(46), product_id: GUPPIES, session: null },
      // A plan-made offering named for its program shares the planned session.
      { id: id(49), product_id: GUPPIES, session: "May" },
    ]);
    const [week1] = await rows(db, `SELECT plan_session_id FROM plan_offerings WHERE id = '${id(41)}'`);
    expect(await rows(db, `SELECT plan_session_id FROM plan_offerings WHERE id = '${id(42)}'`)).toEqual([week1]);
    await db.exec(`DROP TRIGGER frozen ON plan_offerings`);
    // A planned offering needs no catalog offering.
    await db.exec(`INSERT INTO plan_offerings (id, plan_id) VALUES ('${id(47)}', '${DRAFT}')`);
  });

  it("records the table and the fields it makes, turns the triggers back on, and does nothing again", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, "SELECT collection FROM directus_collections")).toEqual([{ collection: "plan_sessions" }]);
    expect(
      await rows(db, "SELECT many_collection, many_field, one_collection FROM directus_relations ORDER BY id"),
    ).toEqual([
      { many_collection: "plan_sessions", many_field: "plan_id", one_collection: "plans" },
      { many_collection: "plan_sessions", many_field: "session_id", one_collection: "sessions" },
      { many_collection: "plan_offerings", many_field: "product_id", one_collection: "products" },
      { many_collection: "plan_offerings", many_field: "plan_session_id", one_collection: "plan_sessions" },
    ]);
    await expect(db.exec(`UPDATE plan_offerings SET copied_from_id = NULL`)).rejects.toThrow("frozen");
    await migrate(db);
    expect(await rows(db, "SELECT count(*)::int AS n FROM plan_sessions")).toEqual([{ n: 4 }]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, "SELECT to_regclass('plan_sessions') AS t")).toEqual([{ t: null }]);
  });
});
