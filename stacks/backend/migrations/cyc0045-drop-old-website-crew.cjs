// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Each crew member is on the website's lists in website_crew (cyc-seattle/platform#464, cyc0044), and nothing reads
// what it replaced any more, so this drops crew_members.on_website, the positions each Our Crew list named
// (website_crew_sections_positions), and the crew picked for each group (website_program_group_crew). The schema
// apply never deletes a collection or field, so this does, with Directus's records of them.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once they're gone, or on a new
// database.

const DROPPED = ["website_crew_sections_positions", "website_program_group_crew"];
const names = DROPPED.map((c) => `'${c}'`).join(", ");

const SQL = `
DO $migration$
BEGIN
  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_relations') IS NOT NULL THEN
    DELETE FROM directus_relations WHERE many_collection IN (${names}) OR one_collection IN (${names});
    DELETE FROM directus_fields
      WHERE collection IN (${names})
        OR (collection = 'crew_members' AND field = 'on_website')
        OR (collection = 'website_crew_sections' AND field = 'positions');
    DELETE FROM directus_permissions WHERE collection IN (${names});
    DELETE FROM directus_presets WHERE collection IN (${names});
    DELETE FROM directus_collections WHERE collection IN (${names});
  END IF;
  DROP TABLE IF EXISTS website_crew_sections_positions;
  DROP TABLE IF EXISTS website_program_group_crew;
  ALTER TABLE IF EXISTS crew_members DROP COLUMN IF EXISTS on_website;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: website_crew holds who's on each list.
async function down() {}

module.exports = { up, down, SQL };
