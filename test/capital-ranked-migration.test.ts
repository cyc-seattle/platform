import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { RESULTS, up } from "../stacks/backend/migrations/cyc0051-capital-ranked.cjs";

// Every capital item gets a rank, and each budget line on an asset account becomes one, in a real Postgres (PGlite),
// with triggers like the frozen-plans hook's that refuse every write to a frozen plan's rows, and to results while the
// hook's flag is off.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const EQUIPMENT = id(1);
const INSURANCE = id(2);

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE accounts (id uuid PRIMARY KEY, type varchar(255));
    CREATE TABLE plan_capital_items (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255) NOT NULL,
      amount_cents integer NOT NULL, account_id uuid NOT NULL, sort integer, note varchar(280), link varchar(255));
    CREATE TABLE plan_budget_lines (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255) NOT NULL,
      account_id uuid NOT NULL, function varchar(255), cost_center_type varchar(255) NOT NULL,
      cost_center_id uuid, amount_cents integer NOT NULL, fiscal_year integer NOT NULL, note varchar(280));
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL, kind varchar(255) NOT NULL);
    ${RESULTS.map((t) => `CREATE TABLE ${t} (id serial PRIMARY KEY, financial_plan_id uuid NOT NULL);`).join("\n")}
    INSERT INTO accounts VALUES ('${EQUIPMENT}', 'asset'), ('${INSURANCE}', 'expense');
    -- Financial Plan 100 has Operations Plan 10 and Program Plan 11. Financial Plan 101 has only Program Plan 12.
    INSERT INTO financial_plans VALUES ('${id(100)}', 'draft'), ('${id(101)}', 'draft'), ('${id(102)}', 'draft');
    INSERT INTO plans VALUES ('${id(10)}', '${id(100)}', 'operations'), ('${id(11)}', '${id(100)}', 'program_area'),
      ('${id(12)}', '${id(101)}', 'program_area');
    ${RESULTS.map((t) => `INSERT INTO ${t} (financial_plan_id) VALUES ('${id(100)}'), ('${id(102)}');`).join("\n")}
    -- Plan 10 has two ranked items and one with no rank.
    INSERT INTO plan_capital_items (id, plan_id, name, amount_cents, account_id, sort) VALUES
      ('${id(20)}', '${id(10)}', 'Sails', 300000, '${EQUIPMENT}', 1),
      ('${id(21)}', '${id(10)}', 'Trailer', 500000, '${EQUIPMENT}', 2),
      ('${id(22)}', '${id(10)}', 'Dolly', 10000, '${EQUIPMENT}', NULL);
    INSERT INTO plan_budget_lines VALUES
      ('${id(30)}', '${id(10)}', 'Capital spend', '${EQUIPMENT}', NULL, 'org', NULL, 12800000, 2026, 'Lump sum'),
      ('${id(31)}', '${id(11)}', 'RIB', '${EQUIPMENT}', NULL, 'program_area', '${id(40)}', 2000000, 2026, NULL),
      ('${id(32)}', '${id(11)}', 'Anchor', '${EQUIPMENT}', NULL, 'org', NULL, 50000, 2026, NULL),
      ('${id(33)}', '${id(10)}', 'Insurance', '${INSURANCE}', NULL, 'org', NULL, 90000, 2026, NULL),
      ('${id(34)}', '${id(12)}', 'Mast', '${EQUIPMENT}', NULL, 'org', NULL, 70000, 2026, NULL);
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE FUNCTION results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN OLD;
    END $$;
    ${RESULTS.map((t) => `CREATE TRIGGER results BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION results();`).join("\n")}
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_capital_items
      FOR EACH ROW EXECUTE FUNCTION refuse();
    CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON plan_budget_lines
      FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the capital ranked migration", { timeout: 30_000 }, () => {
  it("ranks every item, and moves each budget line on an asset account into its Operations Plan's capital list", async () => {
    const db = await before();
    await migrate(db);
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT id, plan_id, name, amount_cents, sort, note FROM plan_capital_items ORDER BY plan_id, sort`,
      ),
    ).toEqual([
      { id: id(20), plan_id: id(10), name: "Sails", amount_cents: 300000, sort: 1, note: null },
      { id: id(21), plan_id: id(10), name: "Trailer", amount_cents: 500000, sort: 2, note: null },
      { id: id(22), plan_id: id(10), name: "Dolly", amount_cents: 10000, sort: 3, note: null },
      { id: id(32), plan_id: id(10), name: "Anchor", amount_cents: 50000, sort: 4, note: null },
      { id: id(30), plan_id: id(10), name: "Capital spend", amount_cents: 12800000, sort: 5, note: "Lump sum" },
      { id: id(31), plan_id: id(10), name: "RIB", amount_cents: 2000000, sort: 6, note: null },
    ]);
    // A Financial Plan with no Operations Plan keeps its line, for the engine to warn about.
    expect(await rows(db, `SELECT id FROM plan_budget_lines ORDER BY id`)).toEqual([{ id: id(33) }, { id: id(34) }]);
  });

  it("clears the results of each draft it moved a line in, for the hook to work out again", async () => {
    const db = await before();
    await migrate(db);
    for (const table of RESULTS) {
      expect(await rows(db, `SELECT financial_plan_id FROM ${table}`), table).toEqual([{ financial_plan_id: id(102) }]);
    }
  });

  it("makes a rank required, and turns the triggers back on", async () => {
    const db = await before();
    await migrate(db);
    await expect(
      db.exec(`ALTER TABLE plan_capital_items DISABLE TRIGGER refuse;
        INSERT INTO plan_capital_items (id, plan_id, name, amount_cents, account_id)
          VALUES ('${id(50)}', '${id(10)}', 'Oars', 1, '${EQUIPMENT}')`),
    ).rejects.toThrow(/sort/);
    await expect(db.exec(`DELETE FROM plan_budget_lines`)).rejects.toThrow("refused");
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_capital_items') AS t`)).toEqual([{ t: null }]);
  });
});
