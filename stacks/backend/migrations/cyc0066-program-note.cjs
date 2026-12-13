// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A program in a Program Plan has one note in place of its list of notes (cyc-seattle/platform#549):
// - plan_programs gets note, each program's notes joined with "; ", in order. A joined note over 280 characters fails
//   the migration, so a person shortens it, rather than losing its end.
// - plan_programs loses notes.
// Frozen plans' programs get their note too, which keeps what they say (cyc-seattle/platform#540), so the frozen-plans
// trigger on plan_programs is off only around that UPDATE, and back on in the same transaction.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_programs has no notes, or on a
// new database.

// A program's notes, or none when they aren't a list.
const LIST = "(CASE WHEN jsonb_typeof(p.notes::jsonb) = 'array' THEN p.notes::jsonb ELSE '[]' END)";

const SQL = `
DO $migration$
DECLARE
  guarded boolean;
BEGIN
  IF to_regclass('plan_programs') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_programs' AND column_name = 'notes'
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM plan_programs p, jsonb_array_elements_text(${LIST}) n
      WHERE btrim(n.value) <> ''
      GROUP BY p.id
      HAVING length(string_agg(btrim(n.value), '; ')) > 280
  ) THEN
    RAISE EXCEPTION 'A program''s notes, joined, are over 280 characters. Shorten them, then start Directus again.';
  END IF;

  ALTER TABLE plan_programs ADD COLUMN IF NOT EXISTS note varchar(280);

  guarded := EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'plan_programs'::regclass AND tgname = 'cyc_frozen_plans');
  IF guarded THEN
    ALTER TABLE plan_programs DISABLE TRIGGER cyc_frozen_plans;
  END IF;
  UPDATE plan_programs p
    SET note = j.note
    FROM (
      SELECT p.id, string_agg(btrim(n.value), '; ' ORDER BY n.ordinality) AS note
        FROM plan_programs p, jsonb_array_elements_text(${LIST}) WITH ORDINALITY n
        WHERE btrim(n.value) <> ''
        GROUP BY p.id
    ) j
    WHERE j.id = p.id AND p.note IS NULL;
  IF guarded THEN
    ALTER TABLE plan_programs ENABLE TRIGGER cyc_frozen_plans;
  END IF;

  ALTER TABLE plan_programs DROP COLUMN notes;

  -- Directus's apply fails making a column again that it has no record of, so it gets a bare record, which the apply
  -- fills in.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields WHERE collection = 'plan_programs' AND field = 'notes';
    INSERT INTO directus_fields (collection, field)
      SELECT 'plan_programs', 'note'
      WHERE NOT EXISTS (SELECT 1 FROM directus_fields WHERE collection = 'plan_programs' AND field = 'note');
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the list is gone.
async function down() {}

module.exports = { up, down, SQL };
