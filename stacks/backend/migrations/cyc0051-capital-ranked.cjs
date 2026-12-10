// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Every capital purchase has a rank, and a budget line can't be on an asset account:
// - a capital item with no rank goes after its plan's ranked ones, by name.
// - a budget line on an asset account becomes a capital item in its plan, with its id, name, amount, account and
//   note, ranked after the plan's items, by name. Its year, cost center and function go. Its id stays, so a frozen
//   plan's results still name it.
// - plan_capital_items.sort is then required.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so both tables' triggers are off for its
// statements. ALTER TABLE locks the tables until the migration commits, so no other write gets in while they're off.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once every item is ranked and no
// budget line is on an asset account, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_capital_items') IS NULL OR to_regclass('plan_budget_lines') IS NULL
    OR to_regclass('accounts') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plan_capital_items WHERE sort IS NULL) AND NOT EXISTS (
    SELECT 1 FROM plan_budget_lines b JOIN accounts a ON a.id = b.account_id WHERE a.type = 'asset'
  ) AND EXISTS (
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
    SELECT b.id, b.plan_id, b.name, b.amount_cents, b.account_id, b.note,
        coalesce((SELECT max(m.sort) FROM plan_capital_items m WHERE m.plan_id = b.plan_id), 0)
        + row_number() OVER (PARTITION BY b.plan_id ORDER BY b.name, b.id)
      FROM plan_budget_lines b JOIN accounts a ON a.id = b.account_id WHERE a.type = 'asset';
  DELETE FROM plan_budget_lines b USING accounts a WHERE a.id = b.account_id AND a.type = 'asset';

  ALTER TABLE plan_capital_items ALTER COLUMN sort SET NOT NULL;
  ALTER TABLE plan_budget_lines ENABLE TRIGGER USER;
  ALTER TABLE plan_capital_items ENABLE TRIGGER USER;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the moved lines are capital items.
async function down() {}

module.exports = { up, down, SQL };
