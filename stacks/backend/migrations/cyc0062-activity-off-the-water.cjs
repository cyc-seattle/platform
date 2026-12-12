// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Empty on-water times now mean an activity's boats aren't on the water, where they meant its whole time
// (cyc-seattle/platform#544). So a draft's activity keeps what it meant:
// - With boats and neither time, it gets its own start and end.
// - With one time, it gets the other from its start or end, and loses the one it has when it has no times, since the
//   catalog-rules hook then refuses only one.
// Frozen plans stay as they were, and the frozen-plans triggers stay on (cyc-seattle/platform#540). Drafts' results
// are worked out again when Directus starts with the new engine.
//
// It's one statement, so Postgres runs it in one transaction. Run again, it finds nothing to change. On a new
// database it does nothing.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_activity_boats') IS NULL OR to_regclass('plans') IS NULL
    OR to_regclass('financial_plans') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_activities' AND column_name = 'on_water_start_time'
  ) THEN
    RETURN;
  END IF;

  UPDATE plan_activities a
    SET on_water_start_time = CASE
        WHEN a.start_time IS NULL OR a.end_time IS NULL THEN NULL
        ELSE coalesce(a.on_water_start_time, a.start_time)
      END,
      on_water_end_time = CASE
        WHEN a.start_time IS NULL OR a.end_time IS NULL THEN NULL
        ELSE coalesce(a.on_water_end_time, a.end_time)
      END
    FROM plans p, financial_plans f
    WHERE p.id = a.plan_id AND f.id = p.financial_plan_id AND f.status = 'draft'
      AND (
        (a.on_water_start_time IS NULL) <> (a.on_water_end_time IS NULL)
        OR (
          a.on_water_start_time IS NULL AND a.on_water_end_time IS NULL
          AND a.start_time IS NOT NULL AND a.end_time IS NOT NULL
          AND EXISTS (SELECT 1 FROM plan_activity_boats b WHERE b.activity_id = a.id AND b.count > 0)
        )
      );
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: which activities' times were empty is gone.
async function down() {}

module.exports = { up, down, SQL };
