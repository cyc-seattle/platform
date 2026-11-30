import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0039-plan-offering-dates.cjs";

// A plan offering's dates are its planned session's (cyc-seattle/platform#430), in a real Postgres (PGlite), with a
// trigger like the frozen-plans hook's that refuses every write to a plan row.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PLAN = id(1);
const [GUPPIES, OPTI] = [id(11), id(12)];
const [WEEK1, FALL, WEEK2] = [id(21), id(22), id(23)];
const [CATALOG_WEEK1, CATALOG_WEEK2] = [id(31), id(32)];
const OPTI_WEEK1 = id(41);

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE plans (id uuid PRIMARY KEY);
    CREATE TABLE products (id uuid PRIMARY KEY, name varchar NOT NULL);
    CREATE TABLE sessions (id uuid PRIMARY KEY, name varchar NOT NULL);
    CREATE TABLE offerings (id uuid PRIMARY KEY, product_id uuid NOT NULL, name varchar, session_id uuid);
    CREATE TABLE plan_sessions (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar NOT NULL,
      starts_on date NOT NULL, ends_on date NOT NULL, sort integer, session_id uuid);
    CREATE TABLE plan_offerings (id uuid PRIMARY KEY, plan_id uuid NOT NULL, offering_id uuid, product_id uuid,
      plan_session_id uuid REFERENCES plan_sessions (id), starts_on date, ends_on date);

    INSERT INTO directus_fields (collection, field) VALUES
      ('plan_offerings', 'starts_on'), ('plan_offerings', 'ends_on'), ('plan_offerings', 'capacity');
    INSERT INTO plans VALUES ('${PLAN}');
    INSERT INTO products VALUES ('${GUPPIES}', 'Guppies'), ('${OPTI}', 'Opti Camp');
    INSERT INTO sessions VALUES ('${CATALOG_WEEK1}', 'Week 1'), ('${CATALOG_WEEK2}', 'Week 2');
    INSERT INTO offerings VALUES ('${OPTI_WEEK1}', '${OPTI}', 'Opti Camp Week 1', '${CATALOG_WEEK1}');
    INSERT INTO plan_sessions VALUES
      ('${WEEK1}', '${PLAN}', 'Week 1', '2027-06-21', '2027-06-25', 1, '${CATALOG_WEEK1}'),
      ('${FALL}', '${PLAN}', 'Fall', '2027-09-07', '2027-11-09', 2, NULL),
      ('${WEEK2}', '${PLAN}', 'Week 2', '2027-06-28', '2027-07-02', 3, '${CATALOG_WEEK2}');
    INSERT INTO plan_offerings VALUES
      -- In its planned session, on its dates.
      ('${id(51)}', '${PLAN}', NULL, '${GUPPIES}', '${WEEK1}', '2027-06-21', '2027-06-25'),
      -- In Fall, but starting a week later.
      ('${id(52)}', '${PLAN}', NULL, '${GUPPIES}', '${FALL}', '2027-09-14', '2027-11-09'),
      -- With no planned session, made before every writer gave one.
      ('${id(53)}', '${PLAN}', '${OPTI_WEEK1}', NULL, NULL, '2027-06-21', '2027-06-25'),
      ('${id(54)}', '${PLAN}', NULL, '${GUPPIES}', NULL, '2027-07-12', NULL),
      -- The only offering in Week 2, a day shorter than Week 2's catalog session.
      ('${id(56)}', '${PLAN}', NULL, '${GUPPIES}', '${WEEK2}', '2027-06-28', '2027-07-01'),
      -- No dates and no planned session.
      ('${id(55)}', '${PLAN}', NULL, '${GUPPIES}', NULL, NULL, NULL);

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'frozen'; END $$;
    CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE ON plan_offerings FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE ON plan_sessions FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the plan offering dates migration", { timeout: 30_000 }, () => {
  it("puts each plan offering in a planned session with its dates, then drops its own", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT p.id, s.name, s.starts_on::text, s.ends_on::text, s.session_id FROM plan_offerings p
          LEFT JOIN plan_sessions s ON s.id = p.plan_session_id ORDER BY p.id`,
      ),
    ).toEqual([
      { id: id(51), name: "Week 1", starts_on: "2027-06-21", ends_on: "2027-06-25", session_id: CATALOG_WEEK1 },
      { id: id(52), name: "Fall", starts_on: "2027-09-14", ends_on: "2027-11-09", session_id: null },
      // Its catalog session's name, and the same planned session as Guppies'.
      { id: id(53), name: "Week 1", starts_on: "2027-06-21", ends_on: "2027-06-25", session_id: CATALOG_WEEK1 },
      { id: id(54), name: "Guppies", starts_on: "2027-07-12", ends_on: "2027-07-12", session_id: null },
      { id: id(55), name: null, starts_on: null, ends_on: null, session_id: null },
      // Not linked to Week 2's catalog session, whose dates differ.
      { id: id(56), name: "Week 2", starts_on: "2027-06-28", ends_on: "2027-07-01", session_id: null },
    ]);
    // The planned Fall and Week 2 the move emptied are gone, and the new ones sort after the plan's others.
    expect(await rows(db, `SELECT name, starts_on::text, sort FROM plan_sessions ORDER BY sort`)).toEqual([
      { name: "Week 1", starts_on: "2027-06-21", sort: 1 },
      { name: "Week 2", starts_on: "2027-06-28", sort: 4 },
      { name: "Guppies", starts_on: "2027-07-12", sort: 5 },
      { name: "Fall", starts_on: "2027-09-14", sort: 6 },
    ]);
    const [week1] = await rows(db, `SELECT plan_session_id FROM plan_offerings WHERE id = '${id(51)}'`);
    expect(await rows(db, `SELECT plan_session_id FROM plan_offerings WHERE id = '${id(53)}'`)).toEqual([week1]);
    expect(
      await rows(
        db,
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'plan_offerings' AND column_name IN ('starts_on', 'ends_on')`,
      ),
    ).toEqual([]);
    expect(await rows(db, "SELECT field FROM directus_fields")).toEqual([{ field: "capacity" }]);
  });

  it("turns the triggers back on, and does nothing again", async () => {
    const db = await before();
    await migrate(db);
    await expect(db.exec(`UPDATE plan_offerings SET product_id = NULL`)).rejects.toThrow("frozen");
    await expect(db.exec(`UPDATE plan_sessions SET sort = NULL`)).rejects.toThrow("frozen");
    await migrate(db);
    expect(await rows(db, "SELECT count(*)::int AS n FROM plan_sessions")).toEqual([{ n: 4 }]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
  });
});
