import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { FROZEN_DIRECTORS, RESULTS, up } from "../stacks/backend/migrations/cyc0052-salaried-hours.cjs";

// Each position's management and general share becomes hours booked to a pool, and its three fields go, in a real
// Postgres (PGlite), with triggers like the frozen-plans hook's that refuse every write to a frozen plan's rows, and to
// results while the hook's flag is off.

// Twice, since it must do nothing the second time.
const migrate = async (db: PGlite) => {
  for (let i = 0; i < 2; i++) await up({ raw: (sql: string) => db.exec(sql) });
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ADMIN, GA, OTHER_GA] = [id(30), id(31), id(32)];
const [DIRECTOR, FACILITIES, COACH, NOBODY, LISTED] = [id(40), id(41), id(42), id(43), id(44)];
// The frozen 2026 plan whose Junior program director is the later Sailing Director, and its areas.
const JUNIOR = FROZEN_DIRECTORS[1]![0];
// Doublehanded, Summer and Learn to Sail.
const AREAS = [...new Set(FROZEN_DIRECTORS.map(([, area]) => area))];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL, kind varchar(255) NOT NULL);
    CREATE TABLE plan_pools (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255), function varchar(255));
    CREATE TABLE plan_salaried_positions (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255),
      annual_salary_cents integer, paid_hours_per_year integer, ga_share numeric(12, 4),
      remainder_pool_id uuid REFERENCES plan_pools (id));
    CREATE TABLE program_areas (id uuid PRIMARY KEY, name varchar(255));
    INSERT INTO program_areas (id) VALUES ${AREAS.map((a) => `('${a}')`).join(", ")};
    CREATE TABLE plan_salaried_bookings (id uuid PRIMARY KEY, plan_id uuid NOT NULL, position_id uuid NOT NULL,
      product_id uuid, program_area_id uuid, hours numeric(12, 4) NOT NULL);
    ${RESULTS.map((t) => `CREATE TABLE ${t} (id serial PRIMARY KEY, financial_plan_id uuid NOT NULL);`).join("\n")}
    ALTER TABLE plan_result_positions ADD COLUMN position_id uuid, ADD COLUMN salaried_coaching_hours numeric,
      ADD COLUMN booking_hours numeric;
    -- Financial Plan 100 is a draft, with Operations Plan 10. Financial Plan 101 is frozen, with Operations Plan 11.
    INSERT INTO financial_plans VALUES ('${id(100)}', 'draft'), ('${id(101)}', 'frozen'), ('${id(102)}', 'draft');
    INSERT INTO plans VALUES ('${id(10)}', '${id(100)}', 'operations'), ('${id(11)}', '${id(101)}', 'operations');
    INSERT INTO plan_pools VALUES ('${ADMIN}', '${id(10)}', 'Program admin', 'program'),
      ('${GA}', '${id(10)}', 'Management and general', 'management'),
      ('${OTHER_GA}', '${id(11)}', 'Management and general', 'management');
    INSERT INTO plan_salaried_positions VALUES
      -- 1,644 hours on programs in its results, 20% to management and general, with no pool of its own.
      ('${DIRECTOR}', '${id(10)}', 'Sailing Director', 8297640, 2080, 0.2, NULL),
      -- No hours on programs, all to its pool.
      ('${FACILITIES}', '${id(10)}', 'Facilities', 5200000, 2080, NULL, '${ADMIN}'),
      -- 25% to its pool, with no results, so its bookings' hours.
      ('${COACH}', '${id(11)}', 'Coach', 1000000, 1000, 0.25, '${OTHER_GA}'),
      -- No hours and no pool: its paid hours go to its Financial Plan's management pool.
      ('${NOBODY}', '${id(10)}', 'Performance Director', 2000000, 100, 0, NULL),
      -- No hours, no pool and no paid hours: 1 hour, so its salary goes there too.
      ('${LISTED}', '${id(10)}', 'Listed', 100, NULL, 0.5, NULL),
      -- No salary: nothing to book.
      ('${id(45)}', '${id(10)}', 'Volunteer', 0, NULL, NULL, NULL),
      ('${JUNIOR}', '${id(11)}', 'Junior program director', 8100000, 2080, 0.25, '${OTHER_GA}');
    INSERT INTO plan_salaried_bookings VALUES
      ('${id(50)}', '${id(10)}', '${DIRECTOR}', NULL, '${id(60)}', 1098),
      ('${id(51)}', '${id(11)}', '${COACH}', '${id(61)}', NULL, 300);
    INSERT INTO plan_result_positions (financial_plan_id, position_id, salaried_coaching_hours, booking_hours)
      VALUES ('${id(100)}', '${DIRECTOR}', 546, 1098), ('${id(101)}', '${JUNIOR}', 462, 0);
    ${RESULTS.filter((t) => t !== "plan_result_positions")
      .map((t) => `INSERT INTO ${t} (financial_plan_id) VALUES ('${id(100)}'), ('${id(101)}'), ('${id(102)}');`)
      .join("\n")}
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE FUNCTION results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN OLD;
    END $$;
    ${RESULTS.map((t) => `CREATE TRIGGER results BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION results();`).join("\n")}
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_salaried_positions
      FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_salaried_bookings
      FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the salaried hours migration", { timeout: 30_000 }, () => {
  it("books each position's management and general share as hours to its pool, so its split stays the same", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT plan_id, position_id, pool_id, hours::float AS hours FROM plan_salaried_bookings
          WHERE pool_id IS NOT NULL ORDER BY position_id`,
      ),
    ).toEqual([
      // 1,644 × 0.2 ÷ 0.8, to its Financial Plan's management pool.
      { plan_id: id(10), position_id: DIRECTOR, pool_id: GA, hours: 411 },
      { plan_id: id(10), position_id: FACILITIES, pool_id: ADMIN, hours: 2080 },
      // 300 × 0.25 ÷ 0.75.
      { plan_id: id(11), position_id: COACH, pool_id: OTHER_GA, hours: 100 },
      { plan_id: id(10), position_id: NOBODY, pool_id: GA, hours: 100 },
      { plan_id: id(10), position_id: LISTED, pool_id: GA, hours: 1 },
      { plan_id: id(11), position_id: JUNIOR, pool_id: OTHER_GA, hours: 520 },
    ]);
  });

  it("books the rest of a frozen 2026 Junior program director's year to its areas, to 2,080 hours", async () => {
    const db = await before();
    await migrate(db);
    const booked = await rows(
      db,
      `SELECT program_area_id, pool_id, hours::float AS hours FROM plan_salaried_bookings WHERE position_id = '${JUNIOR}'
        ORDER BY hours DESC`,
    );
    expect(booked).toEqual([
      { program_area_id: AREAS[1], pool_id: null, hours: 843.3 },
      { program_area_id: null, pool_id: OTHER_GA, hours: 520 },
      { program_area_id: AREAS[0], pool_id: null, hours: 184.2 },
      { program_area_id: AREAS[2], pool_id: null, hours: 70.5 },
    ]);
    // With its 462 hours coaching.
    expect(462 + (booked as { hours: number }[]).reduce((t, b) => t + b.hours, 0)).toBeCloseTo(2080);
  });

  it("removes the three fields, and turns the triggers back on", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'plan_salaried_positions'
          AND column_name IN ('paid_hours_per_year', 'ga_share', 'remainder_pool_id')`,
      ),
    ).toEqual([]);
    await expect(db.exec(`DELETE FROM plan_salaried_bookings`)).rejects.toThrow("refused");
  });

  it("clears the results of each draft with a salaried position, for the hook to work out again", async () => {
    const db = await before();
    await migrate(db);
    for (const table of RESULTS.filter((t) => t !== "plan_result_positions")) {
      expect(await rows(db, `SELECT financial_plan_id FROM ${table} ORDER BY 1`), table).toEqual([
        { financial_plan_id: id(101) },
        { financial_plan_id: id(102) },
      ]);
    }
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_salaried_positions') AS t`)).toEqual([{ t: null }]);
  });
});
