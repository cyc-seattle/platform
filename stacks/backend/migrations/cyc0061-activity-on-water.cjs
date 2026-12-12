// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// When an activity's boats are on the water is set on the activity, not on each boat and staff row
// (cyc-seattle/platform#538):
// - plan_activities gets on_water_start_time and on_water_end_time.
// - A draft's activity takes them from its boat rows: their earliest start and latest end, each left empty when a row
//   has none or it's the activity's own.
// - plan_activity_boats and plan_activity_staff lose start_time and end_time.
// A frozen plan's rows have no times, so its activities stay as they were, and the frozen-plans triggers stay on.
// Drafts' results are worked out again when Directus starts with the new engine.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_activity_boats has no
// start_time, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_activities') IS NULL OR to_regclass('plan_activity_staff') IS NULL
    OR to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_activity_boats' AND column_name = 'start_time'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE plan_activities ADD COLUMN on_water_start_time time without time zone,
    ADD COLUMN on_water_end_time time without time zone;

  UPDATE plan_activities a
    SET on_water_start_time = nullif(w.start_time, a.start_time), on_water_end_time = nullif(w.end_time, a.end_time)
    FROM (
      SELECT activity_id,
          CASE WHEN bool_or(start_time IS NULL) THEN NULL ELSE min(start_time) END AS start_time,
          CASE WHEN bool_or(end_time IS NULL) THEN NULL ELSE max(end_time) END AS end_time
        FROM plan_activity_boats GROUP BY activity_id
    ) w, plans p, financial_plans f
    WHERE w.activity_id = a.id AND p.id = a.plan_id AND f.id = p.financial_plan_id AND f.status = 'draft'
      AND (nullif(w.start_time, a.start_time) IS NOT NULL OR nullif(w.end_time, a.end_time) IS NOT NULL);

  ALTER TABLE plan_activity_boats DROP COLUMN start_time, DROP COLUMN end_time;
  ALTER TABLE plan_activity_staff DROP COLUMN IF EXISTS start_time, DROP COLUMN IF EXISTS end_time;

  -- Directus's apply fails making a column again that it has no record of, so each gets a bare record, which the
  -- apply fills in. Nested, because PL/pgSQL prepares a statement only when it reaches it.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields
      WHERE collection IN ('plan_activity_boats', 'plan_activity_staff') AND field IN ('start_time', 'end_time');
    INSERT INTO directus_fields (collection, field) VALUES
      ('plan_activities', 'on_water_start_time'), ('plan_activities', 'on_water_end_time');
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the rows' times are gone.
async function down() {}

module.exports = { up, down, SQL };
