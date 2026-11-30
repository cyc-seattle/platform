// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A session is sold in a Clubspot camp, not on a registration form (cyc-seattle/platform#430, step 9's data model).
// This adds sessions.clubspot_camp_id and fills it with the camp of the session's Clubspot session, else its form's.
// registration_forms and sessions.registration_form_id stay until every reader has moved to the camp.
//
// It stops on a session whose Clubspot session is in another camp than its form's, since the catalog rules refuse a
// session whose camp isn't its Clubspot session's, and someone has to pick. The schema apply runs after this and
// refuses a column it didn't make without Directus's record of it, so this adds the records too. It's one
// statement, so Postgres runs it in one transaction. It does nothing once sessions.clubspot_camp_id exists, or on a
// new database.

const SQL = `
DO $migration$
DECLARE
  disagree integer;
BEGIN
  IF to_regclass('sessions') IS NULL OR to_regclass('registration_forms') IS NULL
    OR to_regclass('clubspot_sessions') IS NULL OR to_regclass('clubspot_camps') IS NULL
    OR EXISTS (
      SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'sessions' AND column_name = 'clubspot_camp_id'
    ) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO disagree FROM sessions s
    JOIN clubspot_sessions c ON c.id = s.clubspot_session_id
    JOIN registration_forms f ON f.id = s.registration_form_id
    WHERE f.clubspot_camp_id IS NOT NULL AND f.clubspot_camp_id <> c.camp_id;
  IF disagree > 0 THEN
    RAISE EXCEPTION 'cyc0041: % sessions have a Clubspot session in another camp than their form''s', disagree;
  END IF;

  ALTER TABLE sessions ADD COLUMN clubspot_camp_id varchar(255)
    CONSTRAINT sessions_clubspot_camp_id_foreign REFERENCES clubspot_camps (id) ON DELETE SET NULL;
  UPDATE sessions s SET clubspot_camp_id = coalesce(
    (SELECT camp_id FROM clubspot_sessions WHERE id = s.clubspot_session_id),
    (SELECT clubspot_camp_id FROM registration_forms WHERE id = s.registration_form_id)
  );

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    INSERT INTO directus_fields (collection, field, special) VALUES ('sessions', 'clubspot_camp_id', 'm2o');
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
      ('sessions', 'clubspot_camp_id', 'clubspot_camps', NULL);
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the forms keep their camps until a later migration drops them.
async function down() {}

module.exports = { up, down, SQL };
