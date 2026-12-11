// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// plan_result_pnl gains on_water_hours (cyc-seattle/platform#506). The schema apply adds the column after this runs,
// so every draft's results go here, and the hook works them out again, with their hours, when Directus starts, as it
// does for every draft with none. A frozen plan's results stay as they were, with no hours.
//
// It does nothing once the column exists, or on a new database.

/** The tables of a Financial Plan's results, as schemas/planning.yaml has them. */
const RESULTS = [
  "plan_results",
  "plan_result_lines",
  "plan_result_pnl",
  "plan_result_bonuses",
  "plan_result_positions",
  "plan_result_capital",
  "plan_result_warnings",
];

const literal = (value) => `'${value.replaceAll("'", "''")}'`;

const SQL = `
DO $migration$
DECLARE
  t text;
  drafts uuid[];
BEGIN
  IF to_regclass('plan_result_pnl') IS NULL OR to_regclass('financial_plans') IS NULL OR EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_result_pnl' AND column_name = 'on_water_hours'
  ) THEN
    RETURN;
  END IF;
  SELECT array_agg(id) INTO drafts FROM financial_plans WHERE status = 'draft';
  -- The results trigger lets a draft's results go while the hook's flag is on.
  PERFORM set_config('cyc.writing_results', 'on', true);
  FOREACH t IN ARRAY ARRAY[${RESULTS.map(literal).join(", ")}] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('DELETE FROM %I WHERE financial_plan_id = ANY($1)', t) USING coalesce(drafts, '{}');
    END IF;
  END LOOP;
  PERFORM set_config('cyc.writing_results', 'off', true);
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the hook works the drafts' results out again.
async function down() {}

module.exports = { up, down, SQL, RESULTS };
