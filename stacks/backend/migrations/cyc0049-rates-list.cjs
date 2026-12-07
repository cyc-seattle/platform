// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// The year's rates become a list of prices, one row each, which an activity's cost can be at
// (cyc-seattle/platform#477):
// - Each plan's lodging_per_night_cents and mileage_rate_cents become "Lodging, a night" rows in nights and "Mileage,
//   a mile" rows in miles, frozen plans' included, with the same amounts, booked to the account of the organization's travel cost type,
//   which only trips used. A rate with no such account to book to is left out, with a notice naming its plan.
// - The two columns go, and so does the one-row-a-plan rule.
// - The travel cost type goes, now that its account is the rates'.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so plan_rates' triggers are off for its
// statements. ALTER TABLE locks the table until the migration commits, so no other write gets in while they're off.
// The schema apply runs after this and refuses a column it didn't make without Directus's record of it, so this makes
// the columns it fills, with their records.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once the columns are gone, or on a new
// database.

const SQL = `
DO $migration$
DECLARE
  c record;
  lost text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_rates' AND column_name = 'mileage_rate_cents'
  ) THEN
    ALTER TABLE plan_rates DISABLE TRIGGER USER;
    FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'plan_rates'::regclass AND contype = 'u' LOOP
      EXECUTE format('ALTER TABLE plan_rates DROP CONSTRAINT %I', c.conname);
    END LOOP;
    ALTER TABLE plan_rates ADD COLUMN name varchar(255), ADD COLUMN amount_cents integer, ADD COLUMN account_id uuid,
      ADD COLUMN unit varchar(255);

    CREATE TEMPORARY TABLE cyc_rates ON COMMIT DROP AS
      SELECT r.plan_id, t.name, t.unit, t.cents, (
          SELECT a.account_id FROM organization_cost_accounts a
            WHERE a.organization_id = f.organization_id AND a.cost_type = 'travel'
            ORDER BY a.id LIMIT 1
        ) AS account_id
        FROM plan_rates r
        JOIN plans p ON p.id = r.plan_id
        JOIN financial_plans f ON f.id = p.financial_plan_id
        CROSS JOIN LATERAL (VALUES ('Lodging, a night', 'nights', r.lodging_per_night_cents),
          ('Mileage, a mile', 'miles', r.mileage_rate_cents)) AS t (name, unit, cents)
        WHERE t.cents IS NOT NULL;
    SELECT string_agg(DISTINCT plan_id::text, ', ') INTO lost FROM cyc_rates WHERE account_id IS NULL;
    IF lost IS NOT NULL THEN
      RAISE NOTICE 'Rates left out, with no travel account to book them to, in plans: %', lost;
    END IF;
    DELETE FROM plan_rates;
    INSERT INTO plan_rates (id, plan_id, name, amount_cents, account_id, unit)
      SELECT gen_random_uuid(), plan_id, name, cents, account_id, unit FROM cyc_rates WHERE account_id IS NOT NULL;

    ALTER TABLE plan_rates DROP COLUMN lodging_per_night_cents, DROP COLUMN mileage_rate_cents;
    ALTER TABLE plan_rates ALTER COLUMN name SET NOT NULL, ALTER COLUMN amount_cents SET NOT NULL,
      ALTER COLUMN account_id SET NOT NULL, ALTER COLUMN unit SET NOT NULL;
    ALTER TABLE plan_rates ADD CONSTRAINT plan_rates_account_id_foreign
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE RESTRICT;
    ALTER TABLE plan_rates ENABLE TRIGGER USER;

    -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
    -- Directus has none of its tables.
    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields
        WHERE collection = 'plan_rates' AND field IN ('lodging_per_night_cents', 'mileage_rate_cents');
      INSERT INTO directus_fields (collection, field, special) VALUES
        ('plan_rates', 'name', NULL),
        ('plan_rates', 'amount_cents', NULL),
        ('plan_rates', 'account_id', 'm2o'),
        ('plan_rates', 'unit', NULL);
      INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
        ('plan_rates', 'account_id', 'accounts', NULL);
    END IF;
  END IF;

  IF to_regclass('organization_cost_accounts') IS NOT NULL THEN
    DELETE FROM organization_cost_accounts WHERE cost_type = 'travel';
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the rates are a list.
async function down() {}

module.exports = { up, down, SQL };
