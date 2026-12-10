import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { RESULTS, up } from "../stacks/backend/migrations/cyc0054-on-water-hours.cjs";

// Every draft's results go, for the hook to work out again with their hours on the water, in a real Postgres
// (PGlite), with a trigger like the frozen-plans hook's that refuses to delete results while the hook's flag is off.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    ${RESULTS.map((t) => `CREATE TABLE ${t} (id serial PRIMARY KEY, financial_plan_id uuid NOT NULL);`).join("\n")}
    INSERT INTO financial_plans VALUES ('${id(100)}', 'draft'), ('${id(101)}', 'frozen'), ('${id(102)}', 'draft');
    ${RESULTS.map((t) => `INSERT INTO ${t} (financial_plan_id) VALUES ('${id(100)}'), ('${id(101)}'), ('${id(102)}');`).join("\n")}
    CREATE FUNCTION results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN OLD;
    END $$;
    ${RESULTS.map((t) => `CREATE TRIGGER results BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION results();`).join("\n")}
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the on-water hours migration", { timeout: 30_000 }, () => {
  it("clears every draft's results, for the hook to work out again, and keeps a frozen plan's", async () => {
    const db = await before();
    await migrate(db);
    for (const table of RESULTS) {
      expect(await rows(db, `SELECT financial_plan_id FROM ${table}`), table).toEqual([{ financial_plan_id: id(101) }]);
    }
    await expect(db.exec(`DELETE FROM plan_results`)).rejects.toThrow("refused");
  });

  it("does nothing once the column exists", async () => {
    const db = await before();
    await db.exec(`ALTER TABLE plan_result_pnl ADD COLUMN on_water_hours numeric(10, 2)`);
    await migrate(db);
    expect(await rows(db, `SELECT count(*)::int AS n FROM plan_results`)).toEqual([{ n: 3 }]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_result_pnl') AS t`)).toEqual([{ t: null }]);
  });
});
