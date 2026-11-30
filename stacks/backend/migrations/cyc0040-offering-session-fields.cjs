// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// An offering's name, dates, registration form and Clubspot session are its session's (cyc-seattle/platform#430,
// step 7), and no reader takes the offering's own any more, so this drops offerings.name, starts_on, ends_on,
// registration_form_id and clubspot_session_id, with Directus's records of them and of registration_forms.offerings,
// which the schema apply never deletes, and makes session_id required. It drops the catalog rules that read the
// offering's own Clubspot session first: the trigger that kept it in step with the catalog session, the check that
// a class comes with a Clubspot session, and the unique index on both, and gives the unlink triggers' functions
// bodies that don't read it. The catalog-rules hook installs the rest of the new rules once this has run.
//
// It stops on an offering with no session, or one with a class whose Clubspot session isn't its catalog session's,
// since either would lose how a sign-up finds its offering. It's one statement, so Postgres runs it in one
// transaction. It does nothing once offerings.clubspot_session_id is gone, or on a new database.

const DROPPED = ["name", "starts_on", "ends_on", "registration_form_id", "clubspot_session_id"];
const fields = DROPPED.map((field) => `'${field}'`).join(", ");

const SQL = `
DO $migration$
DECLARE
  stranded integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'offerings' AND column_name = 'clubspot_session_id'
  ) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO stranded FROM offerings WHERE session_id IS NULL;
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0040: % offerings have no session', stranded;
  END IF;
  SELECT count(*) INTO stranded FROM offerings o JOIN sessions s ON s.id = o.session_id
    WHERE o.clubspot_class_id IS NOT NULL AND s.clubspot_session_id IS DISTINCT FROM o.clubspot_session_id;
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0040: % offerings with a Clubspot class have a Clubspot session their session hasn''t', stranded;
  END IF;

  DROP TRIGGER IF EXISTS cyc_offering_session ON offerings;
  DROP FUNCTION IF EXISTS cyc_offering_session();
  ALTER TABLE offerings DROP CONSTRAINT IF EXISTS offerings_class_with_session;
  DROP INDEX IF EXISTS offerings_clubspot_class_session_unique;
  -- The unlink triggers' functions read the dropped column, so they take the hook's new bodies now, in case its
  -- install fails at start.
  CREATE OR REPLACE FUNCTION cyc_unlink_session_offerings() RETURNS trigger LANGUAGE plpgsql AS $unlink$
  BEGIN
    UPDATE offerings SET clubspot_class_id = NULL WHERE clubspot_class_id IS NOT NULL
      AND session_id IN (SELECT id FROM sessions WHERE clubspot_session_id = OLD.id);
    RETURN OLD;
  END
  $unlink$;
  CREATE OR REPLACE FUNCTION cyc_unlink_class_offerings() RETURNS trigger LANGUAGE plpgsql AS $unlink$
  BEGIN
    UPDATE offerings SET clubspot_class_id = NULL WHERE clubspot_class_id IS NOT NULL AND clubspot_class_id = OLD.id;
    RETURN OLD;
  END
  $unlink$;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_relations WHERE many_collection = 'offerings' AND many_field IN (${fields});
    DELETE FROM directus_fields
      WHERE (collection = 'offerings' AND field IN (${fields}))
        OR (collection = 'registration_forms' AND field = 'offerings');
  END IF;
  ALTER TABLE offerings
    ${DROPPED.map((field) => `DROP COLUMN ${field}`).join(",\n    ")},
    ALTER COLUMN session_id SET NOT NULL;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the sessions hold these.
async function down() {}

module.exports = { up, down, SQL };
