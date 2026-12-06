// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Staff and boats go on activities, not blocks, and setup and clean up are activities of their own
// (cyc-seattle/platform#471). Every plan's results stay the same:
// - A block's setup becomes a `setup` activity from its longest setup before its first start, and its put-away
//   a `clean_up` activity for its longest put-away after its last end, each with a copy of its staff.
// - A block's staff and boats move to its activity, if it has one. Otherwise they move to a new activity with
//   no offering, which its block's offerings share, over the block's span and its time on the water. The
//   setup and clean up take the block's one activity's offering, or none.
// - An activity in no block gets its own setup and clean up, with its offering. It has no staff to copy.
// - A travel day stops using boats, as the engine treated it.
// plan_block_staff and plan_block_boats become plan_activity_staff and plan_activity_boats, linked by
// `activity_id`, with Directus's records of them, and plan_activities.setup_minutes and putaway_minutes go.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so their triggers are off
// for these statements. ALTER TABLE locks each table until the migration commits, so no other write
// gets in while they're off.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_block_staff is
// gone, or on a new database.

const SQL = `
DO $migration$
DECLARE
  t text;
  c record;
BEGIN
  IF to_regclass('plan_block_staff') IS NULL OR to_regclass('plan_block_boats') IS NULL
    OR to_regclass('plan_activities') IS NULL THEN
    RETURN;
  END IF;

  FOREACH t IN ARRAY ARRAY['plan_activities', 'plan_block_staff', 'plan_block_boats'] LOOP
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER USER', t);
  END LOOP;

  ALTER TABLE plan_activities ALTER COLUMN offering_id DROP NOT NULL;
  UPDATE plan_activities SET uses_boats = false WHERE kind = 'travel' AND uses_boats;

  -- Each block with its activities' times, and the activity its staff and boats go on.
  CREATE TEMP TABLE cyc_blocks ON COMMIT DROP AS
    SELECT b.id AS block_id, b.plan_id, b.date,
      count(a.id) AS n,
      (array_agg(a.id ORDER BY a.id) FILTER (WHERE a.id IS NOT NULL))[1] AS only_id,
      (array_agg(a.offering_id ORDER BY a.id) FILTER (WHERE a.id IS NOT NULL))[1] AS only_offering,
      count(a.id) > 0 AND bool_and(a.start_time IS NOT NULL AND a.end_time IS NOT NULL) AS timed,
      min(a.start_time) AS starts,
      max(a.end_time) AS ends,
      coalesce(max(a.setup_minutes), 0) AS setup,
      coalesce(max(a.putaway_minutes), 0) AS clean_up,
      coalesce(bool_or(a.uses_boats), false) AS sails,
      max(a.on_water_minutes) FILTER (WHERE a.uses_boats) AS water_set,
      bool_and(a.start_time IS NOT NULL AND a.end_time IS NOT NULL) FILTER (WHERE a.uses_boats) AS sailing_timed,
      min(a.start_time) FILTER (WHERE a.uses_boats) AS sailing_starts,
      max(a.end_time) FILTER (WHERE a.uses_boats) AS sailing_ends,
      (array_agg(a.kind ORDER BY a.kind = 'travel', a.id) FILTER (WHERE a.id IS NOT NULL))[1] AS kind,
      EXISTS (SELECT 1 FROM plan_block_staff s WHERE s.block_id = b.id)
        OR EXISTS (SELECT 1 FROM plan_block_boats x WHERE x.block_id = b.id) AS given,
      NULL::uuid AS holder
    FROM plan_activity_blocks b LEFT JOIN plan_activities a ON a.block_id = b.id
    GROUP BY b.id, b.plan_id, b.date;
  UPDATE cyc_blocks SET holder = CASE WHEN n = 1 THEN only_id WHEN given THEN gen_random_uuid() END;

  INSERT INTO plan_activities (id, plan_id, offering_id, trip_id, date, start_time, end_time, on_water_minutes, kind,
      uses_boats, block_id)
    SELECT holder, plan_id, NULL::uuid, NULL::uuid, date,
      CASE WHEN timed THEN starts END,
      CASE WHEN timed THEN ends END,
      CASE WHEN sails THEN coalesce(water_set,
        CASE WHEN sailing_timed THEN (extract(epoch FROM sailing_ends - sailing_starts) / 60)::integer ELSE 0 END) END,
      coalesce(kind, 'practice'), sails, block_id
    FROM cyc_blocks WHERE n <> 1 AND holder IS NOT NULL;

  CREATE TEMP TABLE cyc_around ON COMMIT DROP AS
    SELECT gen_random_uuid() AS id, block_id, plan_id, date, 'setup'::text AS kind,
      starts - make_interval(mins => setup) AS starts, starts AS ends, CASE WHEN n = 1 THEN only_offering END AS offering_id
    FROM cyc_blocks WHERE timed AND setup > 0
    UNION ALL
    SELECT gen_random_uuid(), block_id, plan_id, date, 'clean_up',
      ends, ends + make_interval(mins => clean_up), CASE WHEN n = 1 THEN only_offering END
    FROM cyc_blocks WHERE timed AND clean_up > 0;
  INSERT INTO plan_activities (id, plan_id, offering_id, trip_id, date, start_time, end_time, on_water_minutes, kind,
      uses_boats, block_id)
    SELECT id, plan_id, offering_id, NULL::uuid, date, starts, ends, NULL::integer, kind, false, block_id FROM cyc_around;
  INSERT INTO plan_activities (id, plan_id, offering_id, trip_id, date, start_time, end_time, on_water_minutes, kind,
      uses_boats, block_id)
    SELECT gen_random_uuid(), plan_id, offering_id, NULL::uuid, date, start_time - make_interval(mins => setup_minutes),
      start_time, NULL::integer, 'setup', false, NULL::uuid
    FROM plan_activities
    WHERE block_id IS NULL AND start_time IS NOT NULL AND end_time IS NOT NULL AND setup_minutes > 0
    UNION ALL
    SELECT gen_random_uuid(), plan_id, offering_id, NULL, date, end_time, end_time + make_interval(mins => putaway_minutes),
      NULL, 'clean_up', false, NULL
    FROM plan_activities
    WHERE block_id IS NULL AND start_time IS NOT NULL AND end_time IS NOT NULL AND putaway_minutes > 0;

  ALTER TABLE plan_block_staff ADD COLUMN activity_id uuid;
  ALTER TABLE plan_block_boats ADD COLUMN activity_id uuid;
  UPDATE plan_block_staff s SET activity_id = b.holder FROM cyc_blocks b WHERE b.block_id = s.block_id;
  UPDATE plan_block_boats x SET activity_id = b.holder FROM cyc_blocks b WHERE b.block_id = x.block_id;
  INSERT INTO plan_block_staff (id, plan_id, block_id, staff_level_id, position_id, count, pay, activity_id)
    SELECT gen_random_uuid(), s.plan_id, s.block_id, s.staff_level_id, s.position_id, s.count, s.pay, a.id
    FROM cyc_around a JOIN plan_block_staff s ON s.block_id = a.block_id AND s.activity_id IS NOT NULL;

  ALTER TABLE plan_block_staff DROP COLUMN block_id;
  ALTER TABLE plan_block_boats DROP COLUMN block_id;
  ALTER TABLE plan_activities DROP COLUMN setup_minutes, DROP COLUMN putaway_minutes;
  ALTER TABLE plan_block_staff ALTER COLUMN activity_id SET NOT NULL;
  ALTER TABLE plan_block_boats ALTER COLUMN activity_id SET NOT NULL;
  ALTER TABLE plan_block_staff RENAME TO plan_activity_staff;
  ALTER TABLE plan_block_boats RENAME TO plan_activity_boats;
  ALTER TABLE plan_activity_staff ADD CONSTRAINT plan_activity_staff_activity_id_foreign
    FOREIGN KEY (activity_id) REFERENCES plan_activities (id);
  ALTER TABLE plan_activity_boats ADD CONSTRAINT plan_activity_boats_activity_id_foreign
    FOREIGN KEY (activity_id) REFERENCES plan_activities (id);
  -- The schema apply names each constraint after its table.
  FOR c IN SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint
    WHERE conname LIKE 'plan\\_block\\_staff\\_%' OR conname LIKE 'plan\\_block\\_boats\\_%' LOOP
    EXECUTE format('ALTER TABLE %I RENAME CONSTRAINT %I TO %I', c.tbl, c.conname,
      replace(replace(c.conname, 'plan_block_staff_', 'plan_activity_staff_'), 'plan_block_boats_', 'plan_activity_boats_'));
  END LOOP;

  FOREACH t IN ARRAY ARRAY['plan_activities', 'plan_activity_staff', 'plan_activity_boats'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER USER', t);
  END LOOP;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables. Their permissions and default views are the backend stack's.
  IF to_regclass('directus_relations') IS NOT NULL THEN
    UPDATE directus_relations SET many_field = 'activity_id', one_collection = 'plan_activities'
      WHERE many_collection IN ('plan_block_staff', 'plan_block_boats') AND many_field = 'block_id';
    UPDATE directus_relations SET many_collection = replace(many_collection, 'plan_block_', 'plan_activity_')
      WHERE many_collection IN ('plan_block_staff', 'plan_block_boats');
    UPDATE directus_fields SET field = 'activity_id'
      WHERE collection IN ('plan_block_staff', 'plan_block_boats') AND field = 'block_id';
    UPDATE directus_fields SET collection = replace(collection, 'plan_block_', 'plan_activity_')
      WHERE collection IN ('plan_block_staff', 'plan_block_boats');
    DELETE FROM directus_fields WHERE collection = 'plan_activities' AND field IN ('setup_minutes', 'putaway_minutes');
    UPDATE directus_collections SET collection = replace(collection, 'plan_block_', 'plan_activity_')
      WHERE collection IN ('plan_block_staff', 'plan_block_boats');
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the blocks' staff and boats are on their activities.
async function down() {}

module.exports = { up, down, SQL };
