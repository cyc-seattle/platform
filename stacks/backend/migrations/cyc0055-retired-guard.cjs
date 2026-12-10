// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// cyc0001 to cyc0051, except cyc0007, were deleted once prod had run them (cyc-seattle/platform#509).
// A database restored from before cyc0051 would skip them and break, so this stops the start there.
// A new database has no collections yet, because the schema apply runs after the migrations, so it
// passes. Directus doesn't record a migration that fails, so it checks again at every start.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('directus_collections') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM directus_collections)
      AND NOT EXISTS (SELECT 1 FROM directus_migrations WHERE version = 'cyc0051')
    THEN
      RAISE EXCEPTION 'This database is from before migration cyc0051, which this image no longer has. '
        'Start it with an image from before cyc-seattle/platform#509 first, so it runs the old migrations, then upgrade.';
    END IF;
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

async function down() {}

module.exports = { up, down, SQL };
