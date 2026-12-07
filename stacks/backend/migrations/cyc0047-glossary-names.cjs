// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// The planning glossary's names and rules (cyc-seattle/platform#478, docs/glossary.md):
// - Whether a cost counts in MTDC is set on its account (accounts.included_in_mtdc), not on each line. An account is
//   excluded when every draft budget line and charge on revenue on it had in_mtdc cleared, and it isn't an account the
//   engine books a calculated cost to, since a calculated cost on it, such as travel, counts. Boat charters stay out
//   of MTDC by their cost type, in the engine, until the treasurer gives them an account of their own: prod books
//   them, travel and the program buffer to one account. Any other account with a cleared line is listed in a notice,
//   for a Plan Admin to settle. in_mtdc goes.
// - Each product's indirect cost rate moves from plan_programs to plan_indirect_cost_rates, in its Financial Plan's
//   Operations Plan, with a rate of 0 for each product other than a program that a plan offers. A program with two
//   different rates in one Financial Plan keeps the first by id, which the engine used, with a notice naming them.
// - sailboats_per_coach_boat becomes sailboats_per_powerboat, allocation_holds allocated_capacity, cost type ribs
//   powerboats, the bonus basis *_shared_costs *_indirect_costs, and three warning codes follow.
// - plan_results keeps totals with no dimension in their names: capital_cents becomes capital_purchases_cents,
//   total_cents net_change_in_cash_cents, and revenue_cents, expenses_cents and change_in_net_assets_cents are the
//   operating and fundraising totals added together, which go, with cost of goods sold taken off revenue and
//   expenses, as the engine now nets it from sales.
// - An account's Form 990 line becomes a link to form_990_lines, a list the schema apply makes and the catalog-rules
//   hook fills. So this lists each account's part and line in cyc_seed_form_990_accounts, for the hook to link once
//   the list is there, and drops form_990_part and form_990_line.
// - Each pool gets a function, which every line in it takes: program for one named Program admin, which is program
//   services (ASC 958-720-45), and management for the rest. Frozen plans' pools get it too, but their results keep
//   the functions they were calculated with.
// - Each result line of indirect costs, or of what the rates under- or over-recover, gets its pool in pool_id, from
//   its key. Its name stays as it was calculated.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so each table's triggers are off for its
// statements. ALTER TABLE locks each table until the migration commits, so no other write gets in while they're off.
// The schema apply runs after this and refuses a column it didn't make without Directus's record of it, so this makes
// only the table and columns it fills, with their records, and the apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. Each step does nothing once done, or on a new database.

/** Whether `table` has `column`. */
const has = (table, column) =>
  `EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'
    AND column_name = '${column}')`;

/** Renames a column, and Directus's record of it, when it's still there. */
const rename = (table, from, to) => `
  IF ${has(table, from)} THEN
    ALTER TABLE ${table} DISABLE TRIGGER USER;
    ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to};
    ALTER TABLE ${table} ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      UPDATE directus_fields SET field = '${to}' WHERE collection = '${table}' AND field = '${from}';
    END IF;
  END IF;`;

/** Where it lists each account's Form 990 part and line, for the catalog-rules hook. */
const SEED = "cyc_seed_form_990_accounts";

/** Each warning code renamed. */
const CODES = {
  no_shared_costs: "no_indirect_costs",
  no_sailboats_per_coach_boat: "no_sailboats_per_powerboat",
  short_of_coach_boats: "short_of_powerboats",
};

/** The plan_results totals that go, operating's and fundraising's. */
const OLD_TOTALS = ["revenue", "expense", "net"].flatMap((t) => [`operating_${t}_cents`, `fundraising_${t}_cents`]);

const SQL = `
DO $migration$
DECLARE
  mixed text;
  clash text;
BEGIN
  -- MTDC on the account.
  IF to_regclass('accounts') IS NOT NULL AND NOT ${has("accounts", "included_in_mtdc")} THEN
    ALTER TABLE accounts ADD COLUMN included_in_mtdc boolean NOT NULL DEFAULT true;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      INSERT INTO directus_fields (collection, field) VALUES ('accounts', 'included_in_mtdc');
    END IF;
  END IF;
  IF ${has("plan_budget_lines", "in_mtdc")} AND ${has("plan_revenue_charges", "in_mtdc")} THEN
    CREATE TEMPORARY TABLE cyc_mtdc_lines ON COMMIT DROP AS
      SELECT l.account_id, l.in_mtdc FROM (
        SELECT plan_id, account_id, in_mtdc FROM plan_budget_lines
        UNION ALL SELECT plan_id, account_id, in_mtdc FROM plan_revenue_charges
      ) l
      JOIN plans p ON p.id = l.plan_id
      JOIN financial_plans f ON f.id = p.financial_plan_id
      WHERE f.status = 'draft';
    UPDATE accounts SET included_in_mtdc = false WHERE id IN (
      SELECT account_id FROM cyc_mtdc_lines GROUP BY account_id HAVING bool_and(NOT in_mtdc)
      EXCEPT SELECT account_id FROM organization_cost_accounts
    );
    SELECT string_agg(a.number || ' ' || a.name, ', ' ORDER BY a.number) INTO mixed
      FROM accounts a
      WHERE a.included_in_mtdc AND a.id IN (SELECT account_id FROM cyc_mtdc_lines WHERE NOT in_mtdc);
    IF mixed IS NOT NULL THEN
      RAISE NOTICE 'Accounts with lines both in and out of MTDC, still included: %', mixed;
    END IF;
    ALTER TABLE plan_budget_lines DISABLE TRIGGER USER;
    ALTER TABLE plan_revenue_charges DISABLE TRIGGER USER;
    ALTER TABLE plan_budget_lines DROP COLUMN in_mtdc;
    ALTER TABLE plan_revenue_charges DROP COLUMN in_mtdc;
    ALTER TABLE plan_budget_lines ENABLE TRIGGER USER;
    ALTER TABLE plan_revenue_charges ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields
        WHERE collection IN ('plan_budget_lines', 'plan_revenue_charges') AND field = 'in_mtdc';
    END IF;
  END IF;

  -- An indirect cost rate for each product, in the Operations Plan.
  IF ${has("plan_programs", "indirect_cost_rate")} AND to_regclass('plan_indirect_cost_rates') IS NULL THEN
    CREATE TABLE plan_indirect_cost_rates (
      id uuid PRIMARY KEY,
      plan_id uuid NOT NULL
        CONSTRAINT plan_indirect_cost_rates_plan_id_foreign REFERENCES plans (id) ON DELETE CASCADE,
      product_id uuid NOT NULL
        CONSTRAINT plan_indirect_cost_rates_product_id_foreign REFERENCES products (id) ON DELETE RESTRICT,
      indirect_cost_rate numeric(12, 4) NOT NULL DEFAULT 0
    );
    SELECT string_agg(DISTINCT 'program ' || r.product_id || ' in Financial Plan ' || p.financial_plan_id, ', ')
      INTO clash
      FROM plan_programs r JOIN plans p ON p.id = r.plan_id
      WHERE r.indirect_cost_rate IS NOT NULL AND EXISTS (
        SELECT 1 FROM plan_programs x JOIN plans q ON q.id = x.plan_id
        WHERE q.financial_plan_id = p.financial_plan_id AND x.product_id = r.product_id
          AND x.indirect_cost_rate IS NOT NULL AND x.indirect_cost_rate <> r.indirect_cost_rate);
    IF clash IS NOT NULL THEN
      RAISE NOTICE 'Programs with two indirect cost rates in one Financial Plan, which keep the first: %', clash;
    END IF;
    CREATE TEMPORARY TABLE cyc_rates ON COMMIT DROP AS
      SELECT DISTINCT ON (o.id, r.product_id) o.id AS plan_id, r.product_id, r.indirect_cost_rate
        FROM plan_programs r
        JOIN plans p ON p.id = r.plan_id
        JOIN plans o ON o.financial_plan_id = p.financial_plan_id AND o.kind = 'operations'
        WHERE r.indirect_cost_rate IS NOT NULL
        ORDER BY o.id, r.product_id, r.id;
    INSERT INTO cyc_rates
      SELECT DISTINCT o.id, pr.id, 0::numeric
        FROM plan_offerings po
        LEFT JOIN offerings c ON c.id = po.offering_id
        JOIN products pr ON pr.id = coalesce(po.product_id, c.product_id)
        JOIN plans p ON p.id = po.plan_id
        JOIN plans o ON o.financial_plan_id = p.financial_plan_id AND o.kind = 'operations'
        WHERE pr.kind <> 'program'
          AND NOT EXISTS (SELECT 1 FROM cyc_rates x WHERE x.plan_id = o.id AND x.product_id = pr.id);
    INSERT INTO plan_indirect_cost_rates (id, plan_id, product_id, indirect_cost_rate)
      SELECT gen_random_uuid(), plan_id, product_id, indirect_cost_rate FROM cyc_rates;
    ALTER TABLE plan_programs DISABLE TRIGGER USER;
    ALTER TABLE plan_programs DROP COLUMN indirect_cost_rate;
    ALTER TABLE plan_programs ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields WHERE collection = 'plan_programs' AND field = 'indirect_cost_rate';
      INSERT INTO directus_collections (collection) VALUES ('plan_indirect_cost_rates');
      INSERT INTO directus_fields (collection, field, special) VALUES
        ('plan_indirect_cost_rates', 'id', 'uuid'),
        ('plan_indirect_cost_rates', 'plan_id', 'm2o'),
        ('plan_indirect_cost_rates', 'product_id', 'm2o'),
        ('plan_indirect_cost_rates', 'indirect_cost_rate', NULL);
      INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
        ('plan_indirect_cost_rates', 'plan_id', 'plans', NULL),
        ('plan_indirect_cost_rates', 'product_id', 'products', NULL);
    END IF;
  END IF;

  -- Powerboats, capacity and indirect costs.
  ${rename("plan_programs", "sailboats_per_coach_boat", "sailboats_per_powerboat")}
  ${rename("plan_result_pnl", "allocation_holds", "allocated_capacity")}
  IF to_regclass('organization_cost_accounts') IS NOT NULL THEN
    UPDATE organization_cost_accounts SET cost_type = 'powerboats' WHERE cost_type = 'ribs';
  END IF;
  IF ${has("plan_bonus_owners", "basis")} THEN
    ALTER TABLE plan_bonus_owners DISABLE TRIGGER USER;
    UPDATE plan_bonus_owners SET basis = replace(basis, '_shared_costs', '_indirect_costs')
      WHERE basis IN ('after_shared_costs', 'before_shared_costs');
    ALTER TABLE plan_bonus_owners ALTER COLUMN basis SET DEFAULT 'after_indirect_costs';
    ALTER TABLE plan_bonus_owners ENABLE TRIGGER USER;
  END IF;
  IF to_regclass('plan_result_warnings') IS NOT NULL THEN
    ALTER TABLE plan_result_warnings DISABLE TRIGGER USER;
    UPDATE plan_result_warnings w SET code = c.code FROM (VALUES
      ${Object.entries(CODES)
        .map(([from, to]) => `('${from}', '${to}')`)
        .join(",\n      ")}
    ) AS c (old, code) WHERE w.code = c.old;
    ALTER TABLE plan_result_warnings ENABLE TRIGGER USER;
  END IF;

  -- The organization's totals.
  ${rename("plan_results", "capital_cents", "capital_purchases_cents")}
  ${rename("plan_results", "total_cents", "net_change_in_cash_cents")}
  IF ${has("plan_results", "operating_net_cents")} THEN
    ALTER TABLE plan_results DISABLE TRIGGER USER;
    ALTER TABLE plan_results
      ADD COLUMN revenue_cents integer NOT NULL DEFAULT 0,
      ADD COLUMN expenses_cents integer NOT NULL DEFAULT 0,
      ADD COLUMN change_in_net_assets_cents integer NOT NULL DEFAULT 0;
    -- Each Financial Plan's cost of goods sold, which the old totals counted as an expense.
    CREATE TEMPORARY TABLE cyc_cogs ON COMMIT DROP AS
      SELECT l.financial_plan_id, sum(l.amount_cents)::integer AS cents
        FROM plan_result_lines l
        JOIN financial_plans f ON f.id = l.financial_plan_id
        JOIN organization_cost_accounts a
          ON a.organization_id = f.organization_id AND a.cost_type = 'cogs' AND a.account_id = l.account_id
        GROUP BY l.financial_plan_id;
    UPDATE plan_results r SET
      revenue_cents = operating_revenue_cents + fundraising_revenue_cents
        - coalesce((SELECT cents FROM cyc_cogs c WHERE c.financial_plan_id = r.financial_plan_id), 0),
      expenses_cents = operating_expense_cents + fundraising_expense_cents
        - coalesce((SELECT cents FROM cyc_cogs c WHERE c.financial_plan_id = r.financial_plan_id), 0),
      change_in_net_assets_cents = operating_net_cents + fundraising_net_cents;
    ALTER TABLE plan_results
      ALTER COLUMN revenue_cents DROP DEFAULT,
      ALTER COLUMN expenses_cents DROP DEFAULT,
      ALTER COLUMN change_in_net_assets_cents DROP DEFAULT,
      ${OLD_TOTALS.map((c) => `DROP COLUMN ${c}`).join(",\n      ")};
    ALTER TABLE plan_results ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields WHERE collection = 'plan_results'
        AND field IN (${OLD_TOTALS.map((c) => `'${c}'`).join(", ")});
      INSERT INTO directus_fields (collection, field) VALUES
        ('plan_results', 'revenue_cents'),
        ('plan_results', 'expenses_cents'),
        ('plan_results', 'change_in_net_assets_cents');
    END IF;
  END IF;

  -- Each account's Form 990 part and line, for the catalog-rules hook to link.
  IF ${has("accounts", "form_990_part")} AND ${has("accounts", "form_990_line")} THEN
    CREATE TABLE IF NOT EXISTS ${SEED} (account_id uuid PRIMARY KEY, part text, line text);
    INSERT INTO ${SEED} SELECT id, form_990_part, form_990_line FROM accounts
      WHERE form_990_part IS NOT NULL OR form_990_line IS NOT NULL
      ON CONFLICT DO NOTHING;
    ALTER TABLE accounts DROP COLUMN form_990_part, DROP COLUMN form_990_line;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields WHERE collection = 'accounts' AND field IN ('form_990_part', 'form_990_line');
    END IF;
  END IF;

  -- Each pool's function.
  IF to_regclass('plan_pools') IS NOT NULL AND NOT ${has("plan_pools", "function")} THEN
    ALTER TABLE plan_pools DISABLE TRIGGER USER;
    ALTER TABLE plan_pools ADD COLUMN function varchar(255) NOT NULL DEFAULT 'management';
    UPDATE plan_pools SET function = 'program' WHERE lower(btrim(name)) = 'program admin';
    ALTER TABLE plan_pools ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      INSERT INTO directus_fields (collection, field) VALUES ('plan_pools', 'function');
    END IF;
  END IF;

  -- The pool of each indirect cost line, from its key.
  IF to_regclass('plan_result_lines') IS NOT NULL AND NOT ${has("plan_result_lines", "pool_id")} THEN
    ALTER TABLE plan_result_lines DISABLE TRIGGER USER;
    ALTER TABLE plan_result_lines ADD COLUMN pool_id uuid;
    UPDATE plan_result_lines SET pool_id = substring(line FROM '^(?:pool|unrecovered):([0-9a-f-]{36}):')::uuid
      WHERE line ~ '^(pool|unrecovered):[0-9a-f-]{36}:';
    ALTER TABLE plan_result_lines ENABLE TRIGGER USER;
    IF to_regclass('directus_fields') IS NOT NULL THEN
      INSERT INTO directus_fields (collection, field) VALUES ('plan_result_lines', 'pool_id');
    END IF;
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: in_mtdc's lines and the operating and fundraising totals are gone.
async function down() {}

module.exports = { up, down, SQL, CODES, SEED };
