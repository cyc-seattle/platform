// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Every offering is in a term, planned and catalog alike (cyc-seattle/platform#457). scripts/terms.ts put each one in
// a term, so this makes plan_offerings.term_id and offerings.term_id required. It stops on any offering still in none.
// It changes no rows, so a frozen plan's triggers have nothing to refuse.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once both are required, or on a new
// database, whose schema apply makes them required. It stops on a database whose offerings have no term_id at all, so
// it runs again once they do. It waits at most 5 seconds for the tables' locks.

const SQL = `
DO $migration$
DECLARE
  present integer;
  required integer;
  planned integer;
  catalog integer;
BEGIN
  IF to_regclass('plan_offerings') IS NULL AND to_regclass('offerings') IS NULL THEN
    RETURN;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE is_nullable = 'NO') INTO present, required
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'term_id' AND table_name IN ('plan_offerings', 'offerings');
  IF required = 2 THEN
    RETURN;
  END IF;
  -- Without the columns, as in a restore from before them, Directus mustn't record this as done.
  IF present < 2 THEN
    RAISE EXCEPTION 'cyc0043: offerings have no term yet. Deploy the terms of cyc-seattle/platform#457 first.';
  END IF;
  PERFORM set_config('lock_timeout', '5s', true);

  SELECT count(*) INTO planned FROM plan_offerings WHERE term_id IS NULL;
  SELECT count(*) INTO catalog FROM offerings WHERE term_id IS NULL;
  IF planned + catalog > 0 THEN
    RAISE EXCEPTION 'cyc0043: % plan offerings and % catalog offerings are in no term (cyc-seattle/platform#457).',
      planned, catalog;
  END IF;

  ALTER TABLE plan_offerings ALTER COLUMN term_id SET NOT NULL;
  ALTER TABLE offerings ALTER COLUMN term_id SET NOT NULL;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: an offering in no term is what this ended.
async function down() {}

module.exports = { up, down, SQL };
