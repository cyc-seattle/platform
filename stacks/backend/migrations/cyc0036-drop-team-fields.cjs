// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Race teams hold what programs held for teams (cyc-seattle/platform#404), and Sail Team no longer reads
// the old fields, so this drops programs.team, programs.google_group_id and crew_terms.program_id, with
// Directus's records of them, which the schema apply never deletes. It stops on a term on a program but
// on no race team, a team program in no race team's group, or a program whose Google Group its race team
// hasn't, since each would lose who's on a team or in a Google Group.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once programs.team is
// gone, or on a new database.

const DROPPED = [
  ["programs", "team"],
  ["programs", "google_group_id"],
  ["crew_terms", "program_id"],
];
const pairs = DROPPED.map(([table, field]) => `('${table}', '${field}')`).join(", ");

const SQL = `
DO $migration$
DECLARE
  stranded integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'programs' AND column_name = 'team'
  ) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO stranded FROM crew_terms WHERE program_id IS NOT NULL AND race_team_id IS NULL;
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0036: % crew terms are on a program but on no race team', stranded;
  END IF;
  SELECT count(*) INTO stranded FROM programs p
    WHERE p.team AND NOT EXISTS (SELECT 1 FROM race_teams t WHERE t.program_group_id = p.program_group_id);
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0036: % team programs are in no race team''s group', stranded;
  END IF;
  SELECT count(*) INTO stranded FROM programs p
    WHERE p.google_group_id IS NOT NULL AND p.google_group_id IS DISTINCT FROM (
      SELECT t.google_group_id FROM race_teams t WHERE t.program_group_id = p.program_group_id
    );
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0036: % programs have a Google Group their race team hasn''t', stranded;
  END IF;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_relations WHERE (many_collection, many_field) IN (${pairs});
    DELETE FROM directus_fields WHERE (collection, field) IN (${pairs}, ('google_groups', 'programs'));
  END IF;
  ALTER TABLE programs DROP COLUMN team, DROP COLUMN google_group_id;
  ALTER TABLE crew_terms DROP COLUMN program_id;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: race teams hold what these held.
async function down() {}

module.exports = { up, down, SQL };
