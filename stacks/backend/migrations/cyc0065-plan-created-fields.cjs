// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// cyc0064 added financial_plans.user_created and date_created with no record in directus_fields, so the schema apply
// failed making them again ("Field already exists"). This gives each a bare record, which the apply fills in.
//
// It does nothing once both have a record, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('directus_fields') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'financial_plans' AND column_name = 'user_created'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO directus_fields (collection, field)
    SELECT 'financial_plans', f FROM unnest(ARRAY['user_created', 'date_created']) f
      WHERE NOT EXISTS (SELECT 1 FROM directus_fields WHERE collection = 'financial_plans' AND field = f);
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the apply has filled the records in.
async function down() {}

module.exports = { up, down, SQL };
