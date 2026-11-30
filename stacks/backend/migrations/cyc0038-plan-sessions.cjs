// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// The plan holds its own sessions and dates, and the catalog holds actuals (cyc-seattle/platform#430,
// research/2026-11-30-plan-vs-catalog.md in cyc-seattle/workplace). This makes plan_sessions, and gives each plan
// offering its product and its planned session, so a planned offering no longer needs a catalog offering:
// offering_id, now the actual it became, may be empty.
//
// Each plan's offerings that share a name and dates, and the catalog session their catalog offerings are in, share
// one planned session, whatever their programs. Its name is the catalog session's, else the catalog offering's
// without a leading program name, else the product's. Step 4's move script renames planned sessions by the
// catalog's naming rules, in a reviewed dry run. Its
// dates are the plan offering's, else the catalog session's, else the catalog offering's. A plan offering with no
// dates anywhere gets no planned session. A planned session links to the catalog session of an actual: one in a
// catalog session, which only Clubspot-linked offerings are.
//
// product_id and plan_session_id stay optional until every writer of plan offerings sets them (steps 4 and 5 of
// #430), since today they give only the catalog offering: a plan offering made after this has neither until then.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so plan_offerings' triggers are off for
// these statements, and plan_sessions has none yet. ALTER TABLE locks the table until the migration commits, so no
// other write gets in while they're off. The schema apply runs after this and refuses a column it didn't make
// without Directus's record of it, so this makes only the table and columns it fills, with their records, and the
// apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_sessions exists, or on a
// new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_sessions') IS NOT NULL OR to_regclass('plan_offerings') IS NULL
    OR to_regclass('sessions') IS NULL THEN
    RETURN;
  END IF;

  CREATE TABLE plan_sessions (
    id uuid PRIMARY KEY,
    plan_id uuid NOT NULL CONSTRAINT plan_sessions_plan_id_foreign REFERENCES plans (id) ON DELETE CASCADE,
    name varchar(255) NOT NULL,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    sort integer,
    session_id uuid CONSTRAINT plan_sessions_session_id_foreign REFERENCES sessions (id) ON DELETE RESTRICT,
    copied_from_id uuid
  );
  ALTER TABLE plan_offerings DISABLE TRIGGER USER;
  ALTER TABLE plan_offerings
    ADD COLUMN product_id uuid CONSTRAINT plan_offerings_product_id_foreign REFERENCES products (id) ON DELETE RESTRICT,
    ADD COLUMN plan_session_id uuid
      CONSTRAINT plan_offerings_plan_session_id_foreign REFERENCES plan_sessions (id) ON DELETE RESTRICT,
    ADD COLUMN copied_from_id uuid,
    ALTER COLUMN offering_id DROP NOT NULL;

  CREATE TEMPORARY TABLE cyc_planned ON COMMIT DROP AS
    SELECT p.id AS plan_offering_id, p.plan_id, o.product_id, s.id AS session_id,
        coalesce(
          nullif(s.name, ''),
          -- "Guppies Week 3" is Week 3, so every program's Week 3 in a plan is one planned session.
          CASE WHEN o.name ILIKE pr.name || ' %' THEN nullif(btrim(substr(o.name, length(pr.name) + 2)), '') END,
          nullif(o.name, ''),
          pr.name
        ) AS name,
        coalesce(p.starts_on, s.starts_on, o.starts_on) AS starts_on,
        coalesce(p.ends_on, s.ends_on, o.ends_on, p.starts_on, s.starts_on, o.starts_on) AS ends_on
      FROM plan_offerings p
      JOIN offerings o ON o.id = p.offering_id
      JOIN products pr ON pr.id = o.product_id
      LEFT JOIN sessions s ON s.id = o.session_id;
  CREATE TEMPORARY TABLE cyc_plan_sessions ON COMMIT DROP AS
    SELECT gen_random_uuid() AS id, plan_id, name, starts_on, ends_on, session_id,
        row_number() OVER (PARTITION BY plan_id ORDER BY starts_on, name) AS sort
      FROM (SELECT DISTINCT plan_id, name, starts_on, ends_on, session_id FROM cyc_planned WHERE starts_on IS NOT NULL) d;
  INSERT INTO plan_sessions (id, plan_id, name, starts_on, ends_on, sort, session_id)
    SELECT id, plan_id, name, starts_on, ends_on, sort, session_id FROM cyc_plan_sessions;

  UPDATE plan_offerings p SET product_id = x.product_id FROM cyc_planned x WHERE x.plan_offering_id = p.id;
  UPDATE plan_offerings p SET plan_session_id = ps.id
    FROM cyc_planned x, cyc_plan_sessions ps
    WHERE x.plan_offering_id = p.id AND ps.plan_id = x.plan_id AND ps.name = x.name
      AND ps.starts_on = x.starts_on AND ps.ends_on = x.ends_on
      AND ps.session_id IS NOT DISTINCT FROM x.session_id;
  ALTER TABLE plan_offerings ENABLE TRIGGER USER;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    INSERT INTO directus_collections (collection) VALUES ('plan_sessions');
    INSERT INTO directus_fields (collection, field, special) VALUES
      ('plan_sessions', 'id', 'uuid'),
      ('plan_sessions', 'plan_id', 'm2o'),
      ('plan_sessions', 'name', NULL),
      ('plan_sessions', 'starts_on', NULL),
      ('plan_sessions', 'ends_on', NULL),
      ('plan_sessions', 'sort', NULL),
      ('plan_sessions', 'session_id', 'm2o'),
      ('plan_sessions', 'copied_from_id', NULL),
      ('plan_offerings', 'product_id', 'm2o'),
      ('plan_offerings', 'plan_session_id', 'm2o'),
      ('plan_offerings', 'copied_from_id', NULL);
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
      ('plan_sessions', 'plan_id', 'plans', NULL),
      ('plan_sessions', 'session_id', 'sessions', NULL),
      ('plan_offerings', 'product_id', 'products', NULL),
      ('plan_offerings', 'plan_session_id', 'plan_sessions', NULL);
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the planned sessions hold what the plan offerings' catalog offerings named.
async function down() {}

module.exports = { up, down, SQL };
