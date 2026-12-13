// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// The frozen plans' activities still have on_water_minutes, which cyc0061 and cyc0062 left them (cyc-seattle/platform#540).
// It's the same fact in a new shape, so they follow the schema:
// - A frozen plan's activity gets on-water times from its minutes, its time off split evenly, half after its start and
//   half before its end, the odd minute off the end. With no minutes its boats were out for its whole time, so it gets
//   its own times. It gets none with no times of its own, no boats, or no minutes on the water.
// - A frozen plan's results gain the activity hours they were frozen without, counted as the engine counts them, so
//   money per hour works on them. A product's, program area's or term's add up its offerings'. A program area's
//   offerings are found through today's catalog, so a row whose offerings no longer add up to its stored enrollment,
//   days, sailor-days and MTDC is left empty. No other stored figure changes.
// - plan_activities loses on_water_minutes, and plan_result_pnl on_water_hours.
// The frozen-plans triggers are off for just those writes. Drafts have the times already, and their results are worked
// out again when Directus starts.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_activities has no
// on_water_minutes, or on a new database.

const AROUND = "('travel', 'setup', 'clean_up')";

// An activity's minutes, start to end, past midnight when it ends before it starts, as the engine counts them.
const SPAN = `(CASE WHEN a.start_time IS NULL OR a.end_time IS NULL THEN 0 ELSE
  (extract(epoch FROM a.end_time - a.start_time) / 60)::integer
    + CASE WHEN a.end_time < a.start_time THEN 1440 ELSE 0 END END)`;

const SQL = `
DO $migration$
DECLARE
  guarded boolean;
BEGIN
  IF to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_activities' AND column_name = 'on_water_minutes'
  ) THEN
    RETURN;
  END IF;

  guarded := EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'plan_activities'::regclass AND tgname = 'cyc_frozen_plans');
  IF guarded THEN
    ALTER TABLE plan_activities DISABLE TRIGGER cyc_frozen_plans;
  END IF;
  UPDATE plan_activities a
    SET on_water_start_time = a.start_time + make_interval(mins => w.off / 2),
      on_water_end_time = a.end_time - make_interval(mins => w.off - w.off / 2)
    FROM (
      SELECT a.id, ${SPAN} - least(coalesce(a.on_water_minutes, ${SPAN}), ${SPAN}) AS off
        FROM plan_activities a
        JOIN plans p ON p.id = a.plan_id
        JOIN financial_plans f ON f.id = p.financial_plan_id AND f.status = 'frozen'
        WHERE a.on_water_start_time IS NULL AND a.on_water_end_time IS NULL
          AND a.uses_boats AND ${SPAN} > 0 AND coalesce(a.on_water_minutes, 1) > 0
          AND EXISTS (SELECT 1 FROM plan_activity_boats b WHERE b.activity_id = a.id AND b.count > 0)
    ) w
    WHERE w.id = a.id;
  IF guarded THEN
    ALTER TABLE plan_activities ENABLE TRIGGER cyc_frozen_plans;
  END IF;

  IF to_regclass('plan_result_pnl') IS NOT NULL AND EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_result_pnl' AND column_name = 'activity_hours'
  ) THEN
    guarded := EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = 'plan_result_pnl'::regclass AND tgname = 'cyc_frozen_plans'
    );
    IF guarded THEN
      ALTER TABLE plan_result_pnl DISABLE TRIGGER cyc_frozen_plans;
    END IF;

    -- An offering's hours are its activities' and those its blocks share, but travel, setup and clean up. An activity
    -- with no offering is shared by every offering with an activity in its block.
    WITH activities AS (
      SELECT a.*, ${SPAN} AS span, p.financial_plan_id
        FROM plan_activities a
        JOIN plans p ON p.id = a.plan_id
        JOIN financial_plans f ON f.id = p.financial_plan_id AND f.status = 'frozen'
    ), offerings AS (
      SELECT o.id, p.financial_plan_id
        FROM plan_offerings o
        JOIN plans p ON p.id = o.plan_id
        JOIN financial_plans f ON f.id = p.financial_plan_id AND f.status = 'frozen'
    ), members AS (
      SELECT DISTINCT a.block_id, a.offering_id
        FROM activities a
        JOIN offerings o ON o.id = a.offering_id
        JOIN plan_activity_blocks b ON b.id = a.block_id
    ), counted AS (
      SELECT a.offering_id, a.span FROM activities a JOIN offerings o ON o.id = a.offering_id
        WHERE a.kind NOT IN ${AROUND}
      UNION ALL
      SELECT m.offering_id, a.span FROM activities a JOIN members m ON m.block_id = a.block_id
        WHERE a.offering_id IS NULL AND a.kind NOT IN ${AROUND}
    ), minutes AS (
      SELECT offering_id, sum(span) AS minutes FROM counted GROUP BY offering_id
    )
    UPDATE plan_result_pnl r
      SET activity_hours = round(coalesce(m.minutes, 0)::numeric / 60, 2)
      FROM offerings o LEFT JOIN minutes m ON m.offering_id = o.id
      WHERE r.level = 'offering' AND r.subject_id = o.id AND r.financial_plan_id = o.financial_plan_id
        AND r.activity_hours IS NULL;

    -- A product's, program area's or term's add up its offerings'. The null term is its offerings in none, or in a
    -- term not in the plan.
    UPDATE plan_result_pnl r
      SET activity_hours = t.hours
      FROM (
        SELECT r.id, coalesce(sum(s.activity_hours), 0) AS hours, bool_and(s.id IS NULL OR s.activity_hours IS NOT NULL) AS complete,
            coalesce(sum(s.enrollment), 0) AS enrollment, coalesce(sum(s.days), 0) AS days,
            coalesce(sum(s.sailor_days), 0) AS sailor_days, coalesce(sum(s.mtdc_cents), 0) AS mtdc_cents
          FROM plan_result_pnl r
          JOIN financial_plans f ON f.id = r.financial_plan_id AND f.status = 'frozen'
          LEFT JOIN (
            SELECT s.*, o.product_id, pr.program_area_id, (
                SELECT t.id FROM plan_terms t JOIN plans tp ON tp.id = t.plan_id
                  WHERE t.id = o.term_id AND tp.financial_plan_id = s.financial_plan_id
              ) AS term_id_in_plan
              FROM plan_result_pnl s
              JOIN plan_offerings o ON o.id = s.subject_id
              LEFT JOIN products pr ON pr.id = o.product_id
              WHERE s.level = 'offering'
          ) s ON s.financial_plan_id = r.financial_plan_id AND CASE r.level
            WHEN 'product' THEN s.product_id = r.subject_id
            WHEN 'program_area' THEN s.program_area_id = r.subject_id
            ELSE s.program_area_id = r.subject_id AND s.term_id_in_plan IS NOT DISTINCT FROM r.term_id
          END
          WHERE r.level IN ('product', 'program_area', 'program_area_term') AND r.activity_hours IS NULL
          GROUP BY r.id
      ) t
      WHERE t.id = r.id AND t.complete IS NOT FALSE
        AND (t.enrollment, t.days, t.sailor_days, t.mtdc_cents) = (r.enrollment, r.days, r.sailor_days, r.mtdc_cents);

    IF guarded THEN
      ALTER TABLE plan_result_pnl ENABLE TRIGGER cyc_frozen_plans;
    END IF;
  END IF;

  ALTER TABLE plan_activities DROP COLUMN on_water_minutes;
  IF to_regclass('plan_result_pnl') IS NOT NULL THEN
    ALTER TABLE plan_result_pnl DROP COLUMN IF EXISTS on_water_hours;
  END IF;
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields
      WHERE (collection, field) IN (('plan_activities', 'on_water_minutes'), ('plan_result_pnl', 'on_water_hours'));
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the minutes are gone.
async function down() {}

module.exports = { up, down, SQL };
