// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A plan offering's dates are its planned session's (cyc-seattle/platform#430, decision 1), and no reader takes
// the offering's own any more, so this drops plan_offerings.starts_on and ends_on, with Directus's records of
// them, which the schema apply never deletes. First, a plan offering whose planned session has other dates, or
// that has none, goes in the plan's planned session with its name and the offering's dates, made if there's none
// and sorted after the plan's others, so no date is lost. Its name is its planned session's, else its catalog
// session's, else its catalog offering's without a leading program name, else its program's, as cyc0038 names
// them. A planned session the move empties is deleted.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so the plan rows' triggers are off for
// these statements. ALTER TABLE locks the tables until the migration commits, so no other write gets in while
// they're off. It's one statement, so Postgres runs it in one transaction. It does nothing once
// plan_offerings.starts_on is gone, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_offerings' AND column_name = 'starts_on'
  ) OR to_regclass('plan_sessions') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE plan_offerings DISABLE TRIGGER USER;
  ALTER TABLE plan_sessions DISABLE TRIGGER USER;

  CREATE TEMPORARY TABLE cyc_moved ON COMMIT DROP AS
    SELECT p.id, p.plan_id, p.plan_session_id AS was, p.starts_on, coalesce(p.ends_on, p.starts_on) AS ends_on,
        coalesce(
          nullif(s.name, ''),
          nullif(cs.name, ''),
          CASE WHEN o.name ILIKE pr.name || ' %' THEN nullif(btrim(substr(o.name, length(pr.name) + 2)), '') END,
          nullif(o.name, ''),
          pr.name
        ) AS name,
        -- The old planned session's catalog session has its dates, not these, so only one with none takes its
        -- catalog offering's.
        CASE WHEN s.id IS NULL THEN o.session_id END AS session_id
      FROM plan_offerings p
      LEFT JOIN plan_sessions s ON s.id = p.plan_session_id
      LEFT JOIN offerings o ON o.id = p.offering_id
      LEFT JOIN sessions cs ON cs.id = o.session_id
      LEFT JOIN products pr ON pr.id = coalesce(p.product_id, o.product_id)
      WHERE p.starts_on IS NOT NULL
        AND (s.id IS NULL OR s.starts_on <> p.starts_on OR s.ends_on <> coalesce(p.ends_on, p.starts_on));
  INSERT INTO plan_sessions (id, plan_id, name, starts_on, ends_on, session_id, sort)
    SELECT gen_random_uuid(), n.plan_id, n.name, n.starts_on, n.ends_on, n.session_id,
        coalesce((SELECT max(ps.sort) FROM plan_sessions ps WHERE ps.plan_id = n.plan_id), 0)
          + row_number() OVER (PARTITION BY n.plan_id ORDER BY n.starts_on, n.name)
      FROM (
        SELECT plan_id, name, starts_on, ends_on, min(session_id::text)::uuid AS session_id
          FROM cyc_moved m
          WHERE m.name IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM plan_sessions ps WHERE ps.plan_id = m.plan_id AND ps.name = m.name
              AND ps.starts_on = m.starts_on AND ps.ends_on = m.ends_on)
          GROUP BY plan_id, name, starts_on, ends_on
      ) n;
  UPDATE plan_offerings p SET plan_session_id = (
      SELECT ps.id FROM plan_sessions ps
        WHERE ps.plan_id = m.plan_id AND ps.name = m.name AND ps.starts_on = m.starts_on AND ps.ends_on = m.ends_on
        ORDER BY ps.session_id IS NOT DISTINCT FROM m.session_id DESC, ps.id LIMIT 1)
    FROM cyc_moved m WHERE m.id = p.id AND m.name IS NOT NULL;
  -- A planned session the move emptied would still name, date and link nothing.
  DELETE FROM plan_sessions ps
    WHERE ps.id IN (SELECT was FROM cyc_moved)
      AND NOT EXISTS (SELECT 1 FROM plan_offerings p WHERE p.plan_session_id = ps.id);

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields
      WHERE collection = 'plan_offerings' AND field IN ('starts_on', 'ends_on');
  END IF;
  ALTER TABLE plan_offerings DROP COLUMN starts_on, DROP COLUMN ends_on;
  ALTER TABLE plan_offerings ENABLE TRIGGER USER;
  ALTER TABLE plan_sessions ENABLE TRIGGER USER;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the planned sessions hold the dates.
async function down() {}

module.exports = { up, down, SQL };
