// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A salaried position's salary is split over the hours allocated to it, by their own total, and its hours for
// management and general are booked to a pool like any other:
// - plan_salaried_bookings gets pool_id.
// - A position with a ga_share and hours on programs gets a booking to its remainder pool, or its Financial Plan's
//   management pool, of hours on programs × ga_share ÷ (1 − ga_share), to one decimal, so its split stays as it was.
//   Its hours on programs are those its plan's last results give, or its bookings' with none.
// - A position with a salary and no hours on programs gets a booking of its paid hours a year, or 1 with none, to its
//   remainder pool, or its Financial Plan's management pool, so no salary stays on the whole club.
// - plan_salaried_positions.paid_hours_per_year, .ga_share and .remainder_pool_id go.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so both tables' triggers are off for its
// statements. ALTER TABLE locks the tables until the migration commits, so no other write gets in while they're off.
// The results of each draft with a salaried position go, with the triggers on, and the hook works them out again
// when Directus starts. The schema apply runs after this and refuses a column it didn't make without Directus's
// record of it, so this makes pool_id with its records.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once ga_share is gone, or on a new
// database.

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
  IF to_regclass('plan_salaried_positions') IS NULL OR to_regclass('plan_salaried_bookings') IS NULL
    OR to_regclass('plan_pools') IS NULL OR to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'plan_salaried_positions' AND column_name = 'ga_share'
    ) THEN
    RETURN;
  END IF;
  ALTER TABLE plan_salaried_positions DISABLE TRIGGER USER;
  ALTER TABLE plan_salaried_bookings DISABLE TRIGGER USER;
  ALTER TABLE plan_salaried_bookings
    ADD COLUMN pool_id uuid CONSTRAINT plan_salaried_bookings_pool_id_foreign REFERENCES plan_pools (id);

  -- Each position's hours on programs, and the pool its management and general hours go to.
  DROP TABLE IF EXISTS cyc0056_positions;
  CREATE TEMP TABLE cyc0056_positions ON COMMIT DROP AS
    SELECT s.id, s.plan_id, s.annual_salary_cents, s.paid_hours_per_year, coalesce(s.ga_share, 0) AS ga_share, s.remainder_pool_id,
        coalesce(
          s.remainder_pool_id,
          (SELECT m.id FROM plan_pools m JOIN plans mp ON mp.id = m.plan_id
            WHERE mp.financial_plan_id = p.financial_plan_id AND m.function = 'management'
            ORDER BY m.name <> 'Management and general', m.name, m.id LIMIT 1)
        ) AS pool_id,
        coalesce(
          (SELECT r.salaried_coaching_hours + r.booking_hours FROM plan_result_positions r
            WHERE r.financial_plan_id = p.financial_plan_id AND r.position_id = s.id LIMIT 1),
          (SELECT sum(b.hours) FROM plan_salaried_bookings b WHERE b.position_id = s.id),
          0
        ) AS program_hours
      FROM plan_salaried_positions s JOIN plans p ON p.id = s.plan_id;

  INSERT INTO plan_salaried_bookings (id, plan_id, position_id, pool_id, hours)
    SELECT gen_random_uuid(), plan_id, id, pool_id,
        CASE
          WHEN program_hours > 0 AND ga_share < 1 THEN round(program_hours * ga_share / (1 - ga_share), 1)
          ELSE coalesce(nullif(paid_hours_per_year, 0), 1)
        END
      FROM cyc0056_positions
      WHERE pool_id IS NOT NULL AND (
        (program_hours > 0 AND ga_share > 0)
        OR (program_hours <= 0 AND coalesce(annual_salary_cents, 0) <> 0)
      );

  ALTER TABLE plan_salaried_positions DROP COLUMN paid_hours_per_year, DROP COLUMN ga_share,
    DROP COLUMN remainder_pool_id;
  ALTER TABLE plan_salaried_bookings ENABLE TRIGGER USER;
  ALTER TABLE plan_salaried_positions ENABLE TRIGGER USER;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields WHERE collection = 'plan_salaried_positions'
      AND field IN ('paid_hours_per_year', 'ga_share', 'remainder_pool_id');
    DELETE FROM directus_relations WHERE many_collection = 'plan_salaried_positions' AND many_field = 'remainder_pool_id';
    INSERT INTO directus_fields (collection, field, special) VALUES ('plan_salaried_bookings', 'pool_id', 'm2o');
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
      ('plan_salaried_bookings', 'pool_id', 'plan_pools', NULL);
  END IF;

  -- The results trigger lets a draft's results go while the hook's flag is on.
  SELECT array_agg(DISTINCT p.financial_plan_id) INTO drafts
    FROM cyc0056_positions s JOIN plans p ON p.id = s.plan_id
    JOIN financial_plans f ON f.id = p.financial_plan_id AND f.status = 'draft';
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

// One way: the hours for management and general are bookings.
async function down() {}

module.exports = { up, down, SQL, RESULTS };
