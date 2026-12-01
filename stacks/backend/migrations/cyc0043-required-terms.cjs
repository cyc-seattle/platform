// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Every offering is in a term, planned and catalog alike (cyc-seattle/platform#457). scripts/terms.ts put each one in
// a term, so this makes plan_offerings.term_id and offerings.term_id required. It stops on any offering still in none,
// for someone to run the script again. It changes no rows, so a frozen plan's triggers have nothing to refuse.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once both are required, or on a new
// database, whose schema apply makes them required.

const SQL = `
DO $migration$
DECLARE
  planned integer;
  catalog integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = 'term_id' AND is_nullable = 'YES'
        AND table_name IN ('plan_offerings', 'offerings')
  ) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO planned FROM plan_offerings WHERE term_id IS NULL;
  SELECT count(*) INTO catalog FROM offerings WHERE term_id IS NULL;
  IF planned + catalog > 0 THEN
    RAISE EXCEPTION 'cyc0043: % plan offerings and % catalog offerings are in no term. Run scripts/terms.ts first.',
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
