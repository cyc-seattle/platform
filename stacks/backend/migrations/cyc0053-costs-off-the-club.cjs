// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// No program bears a cost on the whole club, so a cost goes on a program, a program area, a pool, or Fundraising, a
// cost center of its own that's never spread to programs. The frozen-plans triggers refuse a new one on the whole
// club. This moves each draft's:
// - budget line on a scholarship account (Form 990 Part IX line 2) into its Operations Plan's charge on that
//   account, at 2% of programs' revenue, made if there's none. The line goes.
// - other cost on the whole club, budget or labor line, to Fundraising if it's fundraising, by its own function or
//   its account's, else to its Financial Plan's management pool. One with no such pool stays, and the engine warns.
// Frozen plans keep their lines, and the results worked out from them.
//
// Each table's triggers are off for its statements, so the hook's checks don't see a half-moved plan. ALTER TABLE
// locks the tables until the migration commits, so no other write gets in while they're off. The results of each
// draft it changed go, with the triggers on, and the hook works them out again when Directus starts.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once no draft has a cost on the whole
// club, or on a new database.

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
  IF to_regclass('plan_budget_lines') IS NULL OR to_regclass('plan_labor_lines') IS NULL
    OR to_regclass('plan_revenue_charges') IS NULL OR to_regclass('plan_pools') IS NULL
    OR to_regclass('accounts') IS NULL OR to_regclass('form_990_lines') IS NULL
    OR to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL THEN
    RETURN;
  END IF;
  -- Each draft's cost on the whole club, what it is, and where it goes.
  DROP TABLE IF EXISTS cyc0053_moves;
  CREATE TEMP TABLE cyc0053_moves ON COMMIT DROP AS
    SELECT l.id, l.kind, l.account_id, p.financial_plan_id,
        (SELECT o.id FROM plans o WHERE o.financial_plan_id = p.financial_plan_id AND o.kind = 'operations'
          ORDER BY o.id LIMIT 1) AS operations_id,
        l.kind = 'budget' AND EXISTS (
          SELECT 1 FROM form_990_lines f WHERE f.id = a.form_990_line_id AND f.part = 'IX' AND f.line = '2'
        ) AS scholarship,
        coalesce(l.function, a.default_function) = 'fundraising' AS fundraising,
        (SELECT m.id FROM plan_pools m JOIN plans mp ON mp.id = m.plan_id
          WHERE mp.financial_plan_id = p.financial_plan_id AND m.function = 'management'
          ORDER BY m.name <> 'Management and general', m.name, m.id LIMIT 1) AS pool_id
      FROM (
        SELECT b.id, 'budget' AS kind, b.plan_id, b.account_id, b.function FROM plan_budget_lines b
          WHERE b.cost_center_type = 'org'
            AND EXISTS (SELECT 1 FROM accounts x WHERE x.id = b.account_id AND x.type = 'expense')
        UNION ALL
        SELECT b.id, 'labor', b.plan_id, b.account_id, b.function FROM plan_labor_lines b
          WHERE b.cost_center_type = 'org'
      ) l
      JOIN plans p ON p.id = l.plan_id
      JOIN financial_plans s ON s.id = p.financial_plan_id AND s.status = 'draft'
      LEFT JOIN accounts a ON a.id = l.account_id;
  IF NOT EXISTS (SELECT 1 FROM cyc0053_moves) THEN
    RETURN;
  END IF;
  ALTER TABLE plan_budget_lines DISABLE TRIGGER USER;
  ALTER TABLE plan_labor_lines DISABLE TRIGGER USER;
  ALTER TABLE plan_revenue_charges DISABLE TRIGGER USER;

  -- Scholarships are a share of programs' revenue, on each offering that earns it.
  INSERT INTO plan_revenue_charges (id, plan_id, name, rate, product_kinds, account_id)
    SELECT DISTINCT ON (m.operations_id, m.account_id) gen_random_uuid(), m.operations_id, 'Scholarships', 0.02,
        '["program"]', m.account_id
      FROM cyc0053_moves m
      WHERE m.scholarship AND m.operations_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM plan_revenue_charges c WHERE c.plan_id = m.operations_id AND c.account_id = m.account_id
      );
  UPDATE plan_revenue_charges c SET rate = 0.02, product_kinds = '["program"]'
    FROM cyc0053_moves m
    WHERE m.scholarship AND c.plan_id = m.operations_id AND c.account_id = m.account_id;
  DELETE FROM plan_budget_lines b USING cyc0053_moves m
    WHERE m.id = b.id AND m.scholarship AND m.operations_id IS NOT NULL;

  UPDATE plan_budget_lines b SET cost_center_type = 'fundraising', cost_center_id = NULL
    FROM cyc0053_moves m WHERE m.id = b.id AND m.kind = 'budget' AND NOT m.scholarship AND m.fundraising;
  UPDATE plan_budget_lines b SET cost_center_type = 'pool', cost_center_id = m.pool_id
    FROM cyc0053_moves m
    WHERE m.id = b.id AND m.kind = 'budget' AND NOT m.scholarship AND NOT m.fundraising AND m.pool_id IS NOT NULL;
  UPDATE plan_labor_lines b SET cost_center_type = 'fundraising', cost_center_id = NULL
    FROM cyc0053_moves m WHERE m.id = b.id AND m.kind = 'labor' AND m.fundraising;
  UPDATE plan_labor_lines b SET cost_center_type = 'pool', cost_center_id = m.pool_id
    FROM cyc0053_moves m WHERE m.id = b.id AND m.kind = 'labor' AND NOT m.fundraising AND m.pool_id IS NOT NULL;

  ALTER TABLE plan_revenue_charges ENABLE TRIGGER USER;
  ALTER TABLE plan_labor_lines ENABLE TRIGGER USER;
  ALTER TABLE plan_budget_lines ENABLE TRIGGER USER;

  -- The results trigger lets a draft's results go while the hook's flag is on.
  SELECT array_agg(DISTINCT financial_plan_id) INTO drafts FROM cyc0053_moves;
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

// One way: the costs are where a program, a pool or Fundraising bears them.
async function down() {}

module.exports = { up, down, SQL, RESULTS };
