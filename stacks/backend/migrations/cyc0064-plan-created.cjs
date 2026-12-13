// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A Financial Plan records who added it and when, in user_created and date_created, so a checkpoint shows who saved
// it (cyc-seattle/platform#547). Directus fills them in for a new one. This adds the columns, which the schema apply
// then describes, and fills them in for each Financial Plan from Directus's record of its create, where it has one.
// Frozen plans get them too, which changes nothing they hold, so the frozen-plans trigger on financial_plans is off
// only around that UPDATE, and back on in the same transaction.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once financial_plans has user_created,
// or on a new database.

const SQL = `
DO $migration$
DECLARE
  guarded boolean;
BEGIN
  IF to_regclass('financial_plans') IS NULL OR EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'financial_plans' AND column_name = 'user_created'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE financial_plans ADD COLUMN user_created uuid, ADD COLUMN date_created timestamp with time zone;

  -- Directus's apply fails making a column again that it has no record of, so each gets a bare record, which the
  -- apply fills in (cyc0065). Nested, because PL/pgSQL prepares a statement only when it reaches it.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    INSERT INTO directus_fields (collection, field)
      SELECT 'financial_plans', f FROM unnest(ARRAY['user_created', 'date_created']) f
        WHERE NOT EXISTS (SELECT 1 FROM directus_fields WHERE collection = 'financial_plans' AND field = f);
  END IF;

  IF to_regclass('directus_activity') IS NULL THEN
    RETURN;
  END IF;

  guarded := EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'cyc_frozen_plans' AND tgrelid = 'financial_plans'::regclass
  );
  IF guarded THEN
    ALTER TABLE financial_plans DISABLE TRIGGER cyc_frozen_plans;
  END IF;

  UPDATE financial_plans f
    SET user_created = a."user", date_created = a."timestamp"
    FROM (
      SELECT DISTINCT ON (item) item, "user", "timestamp" FROM directus_activity
        WHERE collection = 'financial_plans' AND action = 'create'
        ORDER BY item, "timestamp"
    ) a
    WHERE a.item = f.id::text;

  IF guarded THEN
    ALTER TABLE financial_plans ENABLE TRIGGER cyc_frozen_plans;
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the columns are the schema's from now on.
async function down() {}

module.exports = { up, down, SQL };
