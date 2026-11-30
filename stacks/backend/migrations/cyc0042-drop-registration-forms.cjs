// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A session is in a Clubspot camp, which replaced its registration form (cyc-seattle/platform#430, step 9), and
// nothing reads the forms any more, so this drops registration_forms, with its opening dates, and
// sessions.registration_form_id. The schema apply never deletes a collection, so this does, with Directus's records
// of them. A session with no Clubspot session, given a form but no camp since cyc0041, first takes its form's camp, as
// the catalog rules gave it until now, so none loses its camp. It drops the rules' session camp trigger, which read the
// form; the catalog-rules hook puts it back without it at start, and the deploy's catalog-rules check fails if it
// doesn't.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once registration_forms is gone, or on
// a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('registration_forms') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'sessions' AND column_name = 'registration_form_id'
  ) THEN
    DROP TRIGGER IF EXISTS cyc_session_camp ON sessions;
    -- Nested, for the same reason as Directus's tables below: a database cyc0041 skipped has no camp column.
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'sessions' AND column_name = 'clubspot_camp_id'
    ) THEN
      UPDATE sessions s SET clubspot_camp_id = f.clubspot_camp_id FROM registration_forms f
        WHERE f.id = s.registration_form_id AND s.clubspot_session_id IS NULL AND s.clubspot_camp_id IS NULL
          AND f.clubspot_camp_id IS NOT NULL;
    END IF;
    ALTER TABLE sessions DROP COLUMN registration_form_id;
  END IF;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_relations') IS NOT NULL THEN
    DELETE FROM directus_relations
      WHERE many_collection = 'registration_forms' OR one_collection = 'registration_forms';
    DELETE FROM directus_fields
      WHERE collection = 'registration_forms' OR (collection = 'sessions' AND field = 'registration_form_id');
    DELETE FROM directus_permissions WHERE collection = 'registration_forms';
    DELETE FROM directus_presets WHERE collection = 'registration_forms';
    DELETE FROM directus_collections WHERE collection = 'registration_forms';
  END IF;
  DROP TABLE registration_forms;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the sessions' camps hold what the forms said.
async function down() {}

module.exports = { up, down, SQL };
