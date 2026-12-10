import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { RESULTS, up } from "../stacks/backend/migrations/cyc0053-costs-off-the-club.cjs";

// Each draft's costs on the whole club move to where a program, a pool or Fundraising bears them, in a real Postgres
// (PGlite), with triggers like the frozen-plans hook's that refuse every write to a plan's rows, and to results while
// the hook's flag is off.

// Twice, since it must do nothing the second time.
const migrate = async (db: PGlite) => {
  for (let i = 0; i < 2; i++) await up({ raw: (sql: string) => db.exec(sql) });
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [STORAGE, SCHOLARSHIPS, GALA, DONATIONS, PART_IX_2] = [id(1), id(2), id(3), id(4), id(5)];
const [GA, ADMIN, FROZEN_GA] = [id(30), id(31), id(32)];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE form_990_lines (id uuid PRIMARY KEY, part varchar(255), line varchar(255));
    CREATE TABLE accounts (id uuid PRIMARY KEY, type varchar(255), default_function varchar(255),
      form_990_line_id uuid);
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL, kind varchar(255) NOT NULL);
    CREATE TABLE plan_pools (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255), function varchar(255));
    CREATE TABLE plan_budget_lines (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255),
      account_id uuid NOT NULL, function varchar(255), cost_center_type varchar(255) NOT NULL, cost_center_id uuid,
      amount_cents integer);
    CREATE TABLE plan_labor_lines (id uuid PRIMARY KEY, plan_id uuid NOT NULL, account_id uuid, function varchar(255),
      cost_center_type varchar(255) NOT NULL, cost_center_id uuid);
    CREATE TABLE plan_revenue_charges (id uuid PRIMARY KEY, plan_id uuid NOT NULL, name varchar(255),
      rate numeric(12, 4), product_kinds json, account_id uuid);
    ${RESULTS.map((t) => `CREATE TABLE ${t} (id serial PRIMARY KEY, financial_plan_id uuid NOT NULL);`).join("\n")}
    INSERT INTO form_990_lines VALUES ('${PART_IX_2}', 'IX', '2');
    INSERT INTO accounts VALUES ('${STORAGE}', 'expense', 'management', NULL),
      ('${SCHOLARSHIPS}', 'expense', 'program', '${PART_IX_2}'), ('${GALA}', 'expense', 'fundraising', NULL),
      ('${DONATIONS}', 'revenue', 'fundraising', NULL);
    -- Financial Plan 100 is a draft, with Operations Plan 10 and Program Plan 12. 101 is frozen, with Operations
    -- Plan 11. 102 is a draft with nothing on the whole club.
    INSERT INTO financial_plans VALUES ('${id(100)}', 'draft'), ('${id(101)}', 'frozen'), ('${id(102)}', 'draft');
    INSERT INTO plans VALUES ('${id(10)}', '${id(100)}', 'operations'), ('${id(11)}', '${id(101)}', 'operations'),
      ('${id(12)}', '${id(100)}', 'program_area');
    INSERT INTO plan_pools VALUES ('${ADMIN}', '${id(10)}', 'Program admin', 'program'),
      ('${GA}', '${id(10)}', 'Management and general', 'management'),
      ('${FROZEN_GA}', '${id(11)}', 'Management and general', 'management');
    INSERT INTO plan_revenue_charges VALUES
      ('${id(40)}', '${id(10)}', 'Scholarships', 0, '["program", "charter"]', '${SCHOLARSHIPS}');
    INSERT INTO plan_budget_lines VALUES
      ('${id(20)}', '${id(10)}', 'Storage no program uses', '${STORAGE}', NULL, 'org', NULL, 1358000),
      ('${id(21)}', '${id(10)}', 'Scholarships', '${SCHOLARSHIPS}', NULL, 'org', NULL, 989075),
      ('${id(22)}', '${id(12)}', 'Gala', '${STORAGE}', 'fundraising', 'org', NULL, 5000),
      ('${id(23)}', '${id(10)}', 'Donations', '${DONATIONS}', NULL, 'org', NULL, 10000000),
      ('${id(24)}', '${id(11)}', 'Storage no program uses', '${STORAGE}', NULL, 'org', NULL, 1307044),
      ('${id(25)}', '${id(10)}', 'Office', '${STORAGE}', NULL, 'pool', '${GA}', 1000);
    INSERT INTO plan_labor_lines VALUES ('${id(26)}', '${id(10)}', '${GALA}', NULL, 'org', NULL);
    ${RESULTS.map((t) => `INSERT INTO ${t} (financial_plan_id) VALUES ('${id(100)}'), ('${id(101)}'), ('${id(102)}');`).join("\n")}
    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE FUNCTION results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN OLD;
    END $$;
    ${RESULTS.map((t) => `CREATE TRIGGER results BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION results();`).join("\n")}
    ${["plan_budget_lines", "plan_labor_lines", "plan_revenue_charges"]
      .map(
        (t) =>
          `CREATE TRIGGER refuse BEFORE INSERT OR UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION refuse();`,
      )
      .join("\n")}
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the costs off the club migration", { timeout: 30_000 }, () => {
  it("moves each draft's costs on the whole club to a pool or Fundraising, and leaves revenue and frozen plans", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, `SELECT id, cost_center_type, cost_center_id FROM plan_budget_lines ORDER BY id`)).toEqual([
      { id: id(20), cost_center_type: "pool", cost_center_id: GA },
      { id: id(22), cost_center_type: "fundraising", cost_center_id: null },
      { id: id(23), cost_center_type: "org", cost_center_id: null },
      { id: id(24), cost_center_type: "org", cost_center_id: null },
      { id: id(25), cost_center_type: "pool", cost_center_id: GA },
    ]);
    expect(await rows(db, `SELECT cost_center_type, cost_center_id FROM plan_labor_lines`)).toEqual([
      { cost_center_type: "fundraising", cost_center_id: null },
    ]);
  });

  it("turns scholarships on the whole club into 2% of programs' revenue", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, `SELECT id, rate::float AS rate, product_kinds FROM plan_revenue_charges`)).toEqual([
      { id: id(40), rate: 0.02, product_kinds: ["program"] },
    ]);
  });

  it("makes a Scholarships charge for a plan with none", async () => {
    const db = await before();
    await db.exec(`ALTER TABLE plan_revenue_charges DISABLE TRIGGER refuse; DELETE FROM plan_revenue_charges;
      ALTER TABLE plan_revenue_charges ENABLE TRIGGER refuse;`);
    await migrate(db);
    expect(
      await rows(db, `SELECT plan_id, name, rate::float AS rate, product_kinds, account_id FROM plan_revenue_charges`),
    ).toEqual([
      { plan_id: id(10), name: "Scholarships", rate: 0.02, product_kinds: ["program"], account_id: SCHOLARSHIPS },
    ]);
  });

  it("clears the results of each draft it changed, and turns the triggers back on", async () => {
    const db = await before();
    await migrate(db);
    for (const table of RESULTS) {
      expect(await rows(db, `SELECT financial_plan_id FROM ${table} ORDER BY 1`), table).toEqual([
        { financial_plan_id: id(101) },
        { financial_plan_id: id(102) },
      ]);
    }
    await expect(db.exec(`DELETE FROM plan_budget_lines`)).rejects.toThrow("refused");
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_budget_lines') AS t`)).toEqual([{ t: null }]);
  });
});
