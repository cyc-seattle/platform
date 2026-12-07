import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { SQL, up } from "../stacks/backend/migrations/cyc0047-glossary-names.cjs";

// The planning glossary's names and rules, in a real Postgres (PGlite), with Directus's own tables and the plan tables
// cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Financial Plans 1 (draft) and 2 (frozen); plans 11 (operations) and 12 (an area) in 1, 21 and 22 in 2;
// accounts 31-36; products 41 (a program) and 42 (merchandise).
async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special text);
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64),
      one_field varchar(64)
    );
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255), organization_id uuid);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid, kind varchar(255));
    CREATE TABLE accounts (
      id uuid PRIMARY KEY, number varchar(255), name varchar(255), form_990_part varchar(255), form_990_line varchar(255)
    );
    CREATE TABLE products (id uuid PRIMARY KEY, kind varchar(255));
    CREATE TABLE offerings (id uuid PRIMARY KEY, product_id uuid);
    CREATE TABLE organization_cost_accounts (
      id uuid PRIMARY KEY, cost_type varchar(255), account_id uuid, organization_id uuid
    );
    CREATE TABLE plan_budget_lines (id uuid PRIMARY KEY, plan_id uuid, account_id uuid, in_mtdc boolean);
    CREATE TABLE plan_revenue_charges (id uuid PRIMARY KEY, plan_id uuid, account_id uuid, in_mtdc boolean);
    CREATE TABLE plan_programs (
      id uuid PRIMARY KEY, plan_id uuid, product_id uuid, sailboats_per_coach_boat numeric, indirect_cost_rate numeric
    );
    CREATE TABLE plan_pools (id uuid PRIMARY KEY, plan_id uuid, name varchar(255));
    CREATE TABLE plan_offerings (id uuid PRIMARY KEY, plan_id uuid, product_id uuid, offering_id uuid);
    CREATE TABLE plan_bonus_owners (id uuid PRIMARY KEY, basis varchar(255) DEFAULT 'after_shared_costs');
    CREATE TABLE plan_result_pnl (id uuid PRIMARY KEY, allocation_holds integer);
    CREATE TABLE plan_result_warnings (id uuid PRIMARY KEY, code varchar(255));
    CREATE TABLE plan_result_lines (
      id uuid PRIMARY KEY, financial_plan_id uuid, account_id uuid, amount_cents integer, line text, line_name text
    );
    CREATE TABLE plan_results (
      id uuid PRIMARY KEY, financial_plan_id uuid, operating_revenue_cents integer NOT NULL, operating_expense_cents integer NOT NULL,
      operating_net_cents integer NOT NULL, fundraising_revenue_cents integer NOT NULL,
      fundraising_expense_cents integer NOT NULL, fundraising_net_cents integer NOT NULL, capital_cents integer NOT NULL,
      total_cents integer NOT NULL
    );
    INSERT INTO directus_fields (collection, field) VALUES
      ('accounts', 'form_990_part'), ('accounts', 'form_990_line'), ('plan_budget_lines', 'in_mtdc'), ('plan_revenue_charges', 'in_mtdc'), ('plan_programs', 'indirect_cost_rate'),
      ('plan_programs', 'sailboats_per_coach_boat'), ('plan_result_pnl', 'allocation_holds'),
      ('plan_results', 'operating_net_cents'), ('plan_results', 'capital_cents'), ('plan_results', 'total_cents');

    INSERT INTO financial_plans VALUES ('${id(1)}', 'draft', '${id(99)}'), ('${id(2)}', 'frozen', '${id(99)}');
    INSERT INTO plans VALUES
      ('${id(11)}', '${id(1)}', 'operations'), ('${id(12)}', '${id(1)}', 'program_area'),
      ('${id(21)}', '${id(2)}', 'operations'), ('${id(22)}', '${id(2)}', 'program_area');
    INSERT INTO accounts VALUES
      ('${id(31)}', '6100', 'Rent', 'IX', '16'), ('${id(32)}', '6200', 'Supplies', 'IX', '24e'),
      ('${id(33)}', '6300', 'Scholarships', 'IX', '24'), ('${id(34)}', '6400', 'Mixed', NULL, NULL),
      ('${id(35)}', '6500', 'Charters', 'IX', '24e'), ('${id(36)}', '6600', 'Coach wages', 'IX', '7');
    INSERT INTO organization_cost_accounts VALUES
      ('${id(91)}', 'resources', '${id(35)}', '${id(99)}'), ('${id(92)}', 'coach_wages', '${id(36)}', '${id(99)}'),
      ('${id(93)}', 'ribs', '${id(32)}', '${id(99)}'), ('${id(94)}', 'cogs', '${id(37)}', '${id(99)}');
    INSERT INTO plan_budget_lines VALUES
      -- Rent: every draft line out of MTDC.
      ('${id(51)}', '${id(11)}', '${id(31)}', false),
      -- Supplies: in. A frozen plan's line out of MTDC doesn't count.
      ('${id(52)}', '${id(12)}', '${id(32)}', true),
      ('${id(53)}', '${id(22)}', '${id(32)}', false),
      -- Mixed: one in, one out.
      ('${id(54)}', '${id(11)}', '${id(34)}', true),
      ('${id(55)}', '${id(12)}', '${id(34)}', false),
      -- A calculated cost's account stays in, whatever its lines say: coach wages, and charters, which share prod's
      -- account with travel.
      ('${id(58)}', '${id(11)}', '${id(35)}', false),
      ('${id(56)}', '${id(12)}', '${id(36)}', false);
    INSERT INTO plan_revenue_charges VALUES ('${id(57)}', '${id(11)}', '${id(33)}', false);
    INSERT INTO plan_pools VALUES
      ('${id(161)}', '${id(11)}', 'G&A'), ('${id(162)}', '${id(11)}', 'Program admin'),
      ('${id(163)}', '${id(21)}', 'Program admin');
    INSERT INTO products VALUES ('${id(41)}', 'program'), ('${id(42)}', 'merchandise');
    INSERT INTO offerings VALUES ('${id(81)}', '${id(42)}');
    INSERT INTO plan_programs VALUES
      ('${id(61)}', '${id(12)}', '${id(41)}', 4, 0.37), ('${id(62)}', '${id(22)}', '${id(41)}', NULL, 0.3);
    INSERT INTO plan_offerings VALUES
      ('${id(71)}', '${id(12)}', '${id(41)}', NULL), ('${id(72)}', '${id(11)}', NULL, '${id(81)}'),
      ('${id(73)}', '${id(21)}', '${id(42)}', NULL);
    INSERT INTO plan_bonus_owners VALUES ('${id(101)}', 'before_shared_costs'), ('${id(102)}', 'after_shared_costs');
    INSERT INTO plan_result_pnl VALUES ('${id(111)}', 12);
    INSERT INTO plan_result_warnings VALUES
      ('${id(121)}', 'short_of_coach_boats'), ('${id(122)}', 'no_shared_costs'), ('${id(123)}', 'short_of_staff');
    -- The frozen plan's results: 100 of cost of goods sold, an offering's share of a pool's line, and what's left of it.
    INSERT INTO plan_results VALUES ('${id(131)}', '${id(2)}', 1000, 800, 200, 300, 100, 200, 150, 250);
    INSERT INTO plan_result_lines VALUES
      ('${id(141)}', '${id(2)}', '${id(37)}', 100, 'cogs:${id(73)}', 'Cost of goods sold'),
      ('${id(142)}', '${id(2)}', '${id(32)}', 40, 'pool:${id(151)}:budget:${id(152)}', 'G&A share: Office'),
      ('${id(143)}', '${id(2)}', '${id(32)}', 60, 'unrecovered:${id(151)}:budget:${id(152)}', 'G&A unallocated: Office'),
      ('${id(144)}', '${id(2)}', '${id(32)}', 10, 'budget:${id(152)}', 'Office');
  `);
  return db;
}

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the glossary names migration", { timeout: 30_000 }, () => {
  it("sets MTDC on the accounts whose draft lines were all out of it, but no calculated cost's", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT name, included_in_mtdc FROM accounts ORDER BY number")).toEqual([
      { name: "Rent", included_in_mtdc: false },
      { name: "Supplies", included_in_mtdc: true },
      { name: "Scholarships", included_in_mtdc: false },
      { name: "Mixed", included_in_mtdc: true },
      { name: "Charters", included_in_mtdc: true },
      { name: "Coach wages", included_in_mtdc: true },
    ]);
    for (const table of ["plan_budget_lines", "plan_revenue_charges"]) {
      expect(
        await rows(
          db,
          `SELECT 1 FROM information_schema.columns WHERE table_name = '${table}' AND column_name = 'in_mtdc'`,
        ),
      ).toEqual([]);
    }
  });

  it("moves each program's rate to its Operations Plan, with 0 for each other product offered", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        "SELECT plan_id, product_id, indirect_cost_rate::float AS rate FROM plan_indirect_cost_rates ORDER BY plan_id, product_id",
      ),
    ).toEqual([
      { plan_id: id(11), product_id: id(41), rate: 0.37 },
      { plan_id: id(11), product_id: id(42), rate: 0 },
      { plan_id: id(21), product_id: id(41), rate: 0.3 },
      { plan_id: id(21), product_id: id(42), rate: 0 },
    ]);
  });

  it("renames the fields, values and warning codes", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT sailboats_per_powerboat::float AS n FROM plan_programs ORDER BY id")).toEqual([
      { n: 4 },
      { n: null },
    ]);
    expect(await rows(db, "SELECT allocated_capacity FROM plan_result_pnl")).toEqual([{ allocated_capacity: 12 }]);
    expect(await rows(db, "SELECT cost_type FROM organization_cost_accounts ORDER BY id")).toEqual([
      { cost_type: "resources" },
      { cost_type: "coach_wages" },
      { cost_type: "powerboats" },
      { cost_type: "cogs" },
    ]);
    expect(await rows(db, "SELECT basis FROM plan_bonus_owners ORDER BY id")).toEqual([
      { basis: "before_indirect_costs" },
      { basis: "after_indirect_costs" },
    ]);
    expect(await rows(db, "SELECT code FROM plan_result_warnings ORDER BY id")).toEqual([
      { code: "short_of_powerboats" },
      { code: "no_indirect_costs" },
      { code: "short_of_staff" },
    ]);
  });

  it("keeps the organization's totals with no dimension in their names, with cost of goods sold off revenue", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT * FROM plan_results")).toEqual([
      {
        id: id(131),
        financial_plan_id: id(2),
        capital_purchases_cents: 150,
        net_change_in_cash_cents: 250,
        revenue_cents: 1200,
        expenses_cents: 800,
        change_in_net_assets_cents: 400,
      },
    ]);
  });

  it("lists each account's Form 990 part and line for the catalog-rules hook, and drops them", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        "SELECT a.number, s.part, s.line FROM cyc_seed_form_990_accounts s JOIN accounts a ON a.id = s.account_id ORDER BY a.number",
      ),
    ).toEqual([
      { number: "6100", part: "IX", line: "16" },
      { number: "6200", part: "IX", line: "24e" },
      { number: "6300", part: "IX", line: "24" },
      { number: "6500", part: "IX", line: "24e" },
      { number: "6600", part: "IX", line: "7" },
    ]);
    expect(
      await rows(
        db,
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'accounts' AND column_name LIKE 'form_990%'",
      ),
    ).toEqual([]);
  });

  it("gives Program admin pools the program function, and every other pool management", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT name, function FROM plan_pools ORDER BY id")).toEqual([
      { name: "G&A", function: "management" },
      { name: "Program admin", function: "program" },
      { name: "Program admin", function: "program" },
    ]);
  });

  it("gives each indirect cost line its pool from its key, and leaves its name", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT line_name, pool_id FROM plan_result_lines ORDER BY id")).toEqual([
      { line_name: "Cost of goods sold", pool_id: null },
      { line_name: "G&A share: Office", pool_id: id(151) },
      { line_name: "G&A unallocated: Office", pool_id: id(151) },
      { line_name: "Office", pool_id: null },
    ]);
  });

  it("keeps the first of a program's two different rates in one Financial Plan by id, and names them", async () => {
    const db = await database();
    // Before the program's 0.37 by id.
    await db.exec(`INSERT INTO plan_programs VALUES ('${id(60)}', '${id(12)}', '${id(41)}', NULL, 0.5)`);
    const notices: string[] = [];
    await db.query(SQL, [], { onNotice: (n) => notices.push(n.message ?? "") });
    expect(
      await rows(
        db,
        `SELECT indirect_cost_rate::float AS rate FROM plan_indirect_cost_rates
          WHERE plan_id = '${id(11)}' AND product_id = '${id(41)}'`,
      ),
    ).toEqual([{ rate: 0.5 }]);
    expect(notices.join("\n")).toContain(`program ${id(41)} in Financial Plan ${id(1)}`);
  });

  it("takes one of a program's two rates that are the same", async () => {
    const db = await database();
    await db.exec(`INSERT INTO plan_programs VALUES ('${id(63)}', '${id(12)}', '${id(41)}', NULL, 0.37)`);
    await migrate(db);
    expect(
      await rows(db, `SELECT 1 FROM plan_indirect_cost_rates WHERE plan_id = '${id(11)}' AND product_id = '${id(41)}'`),
    ).toHaveLength(1);
  });

  it("updates Directus's records of the fields", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY collection, field")).toEqual([
      { collection: "accounts", field: "included_in_mtdc" },
      { collection: "plan_indirect_cost_rates", field: "id" },
      { collection: "plan_indirect_cost_rates", field: "indirect_cost_rate" },
      { collection: "plan_indirect_cost_rates", field: "plan_id" },
      { collection: "plan_indirect_cost_rates", field: "product_id" },
      { collection: "plan_pools", field: "function" },
      { collection: "plan_programs", field: "sailboats_per_powerboat" },
      { collection: "plan_result_lines", field: "pool_id" },
      { collection: "plan_result_pnl", field: "allocated_capacity" },
      { collection: "plan_results", field: "capital_purchases_cents" },
      { collection: "plan_results", field: "change_in_net_assets_cents" },
      { collection: "plan_results", field: "expenses_cents" },
      { collection: "plan_results", field: "net_change_in_cash_cents" },
      { collection: "plan_results", field: "revenue_cents" },
    ]);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await database();
    await migrate(db);
    const before = await rows(db, "SELECT * FROM plan_indirect_cost_rates ORDER BY id");
    await migrate(db);
    expect(await rows(db, "SELECT * FROM plan_indirect_cost_rates ORDER BY id")).toEqual(before);
    await expect(migrate(await PGlite.create())).resolves.not.toThrow();
  });
});
