// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Every capital purchase has a rank, and a budget line can't be on an asset account:
// - a capital item with no rank goes after its plan's ranked ones, by name.
// - a budget line on an asset account becomes a capital item in its Financial Plan's Operations Plan, the only plan
//   with capital, with its id, name, amount, account and note, ranked after that plan's items, by name. Its year,
//   cost center and function go. Its id stays, so a frozen plan's results still name it. A line whose Financial Plan
//   has no Operations Plan stays, and the engine warns about it.
// - plan_capital_items.sort is then required.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so both tables' triggers are off for its
// statements. ALTER TABLE locks the tables until the migration commits, so no other write gets in while they're off.
// The results of each draft it moved a line in go, with the triggers on, and the hook works them out again when
// Directus starts, as it does for every draft with none.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once every item is ranked and no
// budget line it can move is left, or on a new database.

/** The tables of a Financial Plan's results, as schemas/planning.yaml has them. */
const RESULTS = [
  "plan_results",
  "plan_result_lines",
  "plan_result_pnl",
  "plan_result_bonuses",
  "plan_result_positions",
  "plan_result_capital",
  "plan_result_warnings",
];

const literal = (value) => `'${value.replaceAll("'", "''")}'`;

const SQL = `
DO $migration$
DECLARE
  t text;
  drafts uuid[];
BEGIN
  IF to_regclass('plan_capital_items') IS NULL OR to_regclass('plan_budget_lines') IS NULL
    OR to_regclass('accounts') IS NULL OR to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL THEN
    RETURN;
  END IF;
  -- Each budget line on an asset account, and the Operations Plan it moves to.
  DROP TABLE IF EXISTS cyc0051_moves;
  CREATE TEMP TABLE cyc0051_moves ON COMMIT DROP AS
    SELECT b.id, o.id AS plan_id, s.id AS financial_plan_id, s.status
      FROM plan_budget_lines b
      JOIN accounts a ON a.id = b.account_id AND a.type = 'asset'
      JOIN plans p ON p.id = b.plan_id
      JOIN financial_plans s ON s.id = p.financial_plan_id
      JOIN plans o ON o.financial_plan_id = p.financial_plan_id AND o.kind = 'operations';
  IF NOT EXISTS (SELECT 1 FROM plan_capital_items WHERE sort IS NULL) AND NOT EXISTS (SELECT 1 FROM cyc0051_moves)
    AND EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_capital_items' AND column_name = 'sort'
        AND is_nullable = 'NO'
  ) THEN
    RETURN;
  END IF;
  ALTER TABLE plan_capital_items DISABLE TRIGGER USER;
  ALTER TABLE plan_budget_lines DISABLE TRIGGER USER;

  UPDATE plan_capital_items c SET sort = r.sort FROM (
    SELECT u.id, coalesce((SELECT max(m.sort) FROM plan_capital_items m WHERE m.plan_id = u.plan_id), 0)
        + row_number() OVER (PARTITION BY u.plan_id ORDER BY u.name, u.id) AS sort
      FROM plan_capital_items u WHERE u.sort IS NULL
  ) r WHERE r.id = c.id;

  INSERT INTO plan_capital_items (id, plan_id, name, amount_cents, account_id, note, sort)
    SELECT b.id, m.plan_id, b.name, b.amount_cents, b.account_id, b.note,
        coalesce((SELECT max(c.sort) FROM plan_capital_items c WHERE c.plan_id = m.plan_id), 0)
        + row_number() OVER (PARTITION BY m.plan_id ORDER BY b.name, b.id)
      FROM plan_budget_lines b JOIN cyc0051_moves m ON m.id = b.id;
  DELETE FROM plan_budget_lines b USING cyc0051_moves m WHERE m.id = b.id;

  ALTER TABLE plan_capital_items ALTER COLUMN sort SET NOT NULL;
  ALTER TABLE plan_budget_lines ENABLE TRIGGER USER;
  ALTER TABLE plan_capital_items ENABLE TRIGGER USER;

  -- The results trigger lets a draft's results go while the hook's flag is on.
  SELECT array_agg(DISTINCT financial_plan_id) INTO drafts FROM cyc0051_moves WHERE status = 'draft';
  PERFORM set_config('cyc.writing_results', 'on', true);
  FOREACH t IN ARRAY ARRAY[${RESULTS.map(literal).join(", ")}] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('DELETE FROM %I WHERE financial_plan_id = ANY($1)', t) USING coalesce(drafts, '{}');
    END IF;
  END LOOP;
  PERFORM set_config('cyc.writing_results', 'off', true);
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the moved lines are capital items.
async function down() {}

module.exports = { up, down, SQL, RESULTS };
