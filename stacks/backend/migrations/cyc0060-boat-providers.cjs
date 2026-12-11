// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A boat row says who provides its boats (cyc-seattle/platform#532). The Operations Plan lists the providers, each
// with a cost a day by boat class, and a boat row is a class, a provider and a count. This makes the two tables and
// plan_activity_boats.provider_id, and moves the rows, in every Financial Plan, frozen ones included, so every plan's
// numbers stay the same:
// - A Financial Plan with boats and no Operations Plan gets one.
// - Every Operations Plan gets a provider of the organization's own boats, named for the organization. One whose
//   Financial Plan charters boats, or has a charter rate, gets "Charter", with each class's charter rate. One whose
//   Financial Plan has boats participants bring gets "Participants".
// - A boat row's count becomes the organization's, and its chartered and sailor-owned boats rows of their own. A row
//   left with none of the organization's goes.
// - plan_activity_boats.chartered and sailor_owned, and plan_boat_rates.charter_per_day_cents, go.
// Each draft's results go too, for the hook to work out again when Directus starts. A frozen plan's stay.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so their triggers are off for these
// statements. ALTER TABLE locks each table until the migration commits, so no other write gets in while they're off.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once plan_activity_boats has a
// provider_id, or on a new database.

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
  IF to_regclass('plan_activity_boats') IS NULL OR to_regclass('plan_boat_rates') IS NULL
    OR to_regclass('plans') IS NULL OR to_regclass('financial_plans') IS NULL
    OR to_regclass('organizations') IS NULL OR to_regclass('boat_classes') IS NULL OR EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_activity_boats' AND column_name = 'provider_id'
  ) THEN
    RETURN;
  END IF;

  CREATE TABLE plan_boat_providers (
    id uuid PRIMARY KEY,
    plan_id uuid NOT NULL,
    name varchar(255) NOT NULL,
    owned_by_organization boolean NOT NULL DEFAULT false,
    CONSTRAINT plan_boat_providers_plan_id_foreign FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE CASCADE
  );
  CREATE TABLE plan_boat_provider_rates (
    id uuid PRIMARY KEY,
    plan_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    boat_class_id uuid NOT NULL,
    per_day_cents integer NOT NULL,
    CONSTRAINT plan_boat_provider_rates_plan_id_foreign FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE CASCADE,
    CONSTRAINT plan_boat_provider_rates_provider_id_foreign FOREIGN KEY (provider_id)
      REFERENCES plan_boat_providers (id) ON DELETE RESTRICT,
    CONSTRAINT plan_boat_provider_rates_boat_class_id_foreign FOREIGN KEY (boat_class_id)
      REFERENCES boat_classes (id) ON DELETE RESTRICT
  );
  ALTER TABLE plan_activity_boats ADD COLUMN provider_id uuid,
    ADD CONSTRAINT plan_activity_boats_provider_id_foreign FOREIGN KEY (provider_id)
      REFERENCES plan_boat_providers (id) ON DELETE RESTRICT;

  ALTER TABLE plans DISABLE TRIGGER USER;
  ALTER TABLE plan_activity_boats DISABLE TRIGGER USER;
  ALTER TABLE plan_boat_rates DISABLE TRIGGER USER;

  INSERT INTO plans (id, financial_plan_id, kind, program_area_id)
    SELECT gen_random_uuid(), s.id, 'operations', NULL
      FROM financial_plans s
      WHERE EXISTS (SELECT 1 FROM plan_activity_boats b JOIN plans p ON p.id = b.plan_id WHERE p.financial_plan_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM plans o WHERE o.financial_plan_id = s.id AND o.kind = 'operations');

  -- The plans trigger allows one Operations Plan to a Financial Plan; with two, a plan's providers would be ambiguous.
  IF EXISTS (SELECT 1 FROM plans WHERE kind = 'operations' GROUP BY financial_plan_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'cyc0060: a Financial Plan has more than one Operations Plan';
  END IF;

  -- Each Operations Plan's providers, with whether it needs a charter and a participants' one.
  DROP TABLE IF EXISTS cyc0060_providers;
  CREATE TEMP TABLE cyc0060_providers ON COMMIT DROP AS
    SELECT o.id AS plan_id, o.financial_plan_id,
        coalesce(nullif(g.short_name, ''), nullif(g.name, ''), 'Our boats') AS name,
        gen_random_uuid() AS ours, gen_random_uuid() AS charter, gen_random_uuid() AS participants,
        EXISTS (
          SELECT 1 FROM plan_activity_boats b JOIN plans p ON p.id = b.plan_id
            WHERE p.financial_plan_id = o.financial_plan_id AND b.chartered > 0
        ) OR EXISTS (
          SELECT 1 FROM plan_boat_rates r WHERE r.plan_id = o.id AND r.charter_per_day_cents IS NOT NULL
        ) AS charters,
        EXISTS (
          SELECT 1 FROM plan_activity_boats b JOIN plans p ON p.id = b.plan_id
            WHERE p.financial_plan_id = o.financial_plan_id AND b.sailor_owned > 0
        ) AS brought
      FROM plans o
      JOIN financial_plans s ON s.id = o.financial_plan_id
      LEFT JOIN organizations g ON g.id = s.organization_id
      WHERE o.kind = 'operations';

  INSERT INTO plan_boat_providers (id, plan_id, name, owned_by_organization)
    SELECT ours, plan_id, name, true FROM cyc0060_providers
    UNION ALL
    SELECT charter, plan_id, 'Charter', false FROM cyc0060_providers WHERE charters
    UNION ALL
    SELECT participants, plan_id, 'Participants', false FROM cyc0060_providers WHERE brought;
  INSERT INTO plan_boat_provider_rates (id, plan_id, provider_id, boat_class_id, per_day_cents)
    SELECT gen_random_uuid(), r.plan_id, m.charter, r.boat_class_id, r.charter_per_day_cents
      FROM plan_boat_rates r JOIN cyc0060_providers m ON m.plan_id = r.plan_id
      WHERE r.charter_per_day_cents IS NOT NULL;

  INSERT INTO plan_activity_boats (id, plan_id, activity_id, boat_class_id, count, provider_id)
    SELECT gen_random_uuid(), b.plan_id, b.activity_id, b.boat_class_id, b.chartered, m.charter
      FROM plan_activity_boats b JOIN plans p ON p.id = b.plan_id
      JOIN cyc0060_providers m ON m.financial_plan_id = p.financial_plan_id
      WHERE b.chartered > 0
    UNION ALL
    SELECT gen_random_uuid(), b.plan_id, b.activity_id, b.boat_class_id, b.sailor_owned, m.participants
      FROM plan_activity_boats b JOIN plans p ON p.id = b.plan_id
      JOIN cyc0060_providers m ON m.financial_plan_id = p.financial_plan_id
      WHERE b.sailor_owned > 0;
  DELETE FROM plan_activity_boats
    WHERE provider_id IS NULL AND count = 0 AND (chartered > 0 OR sailor_owned > 0);
  UPDATE plan_activity_boats b SET provider_id = m.ours
    FROM plans p, cyc0060_providers m
    WHERE b.provider_id IS NULL AND p.id = b.plan_id AND m.financial_plan_id = p.financial_plan_id;

  ALTER TABLE plan_activity_boats DROP COLUMN chartered, DROP COLUMN sailor_owned;
  ALTER TABLE plan_boat_rates DROP COLUMN charter_per_day_cents;

  ALTER TABLE plan_boat_rates ENABLE TRIGGER USER;
  ALTER TABLE plan_activity_boats ENABLE TRIGGER USER;
  ALTER TABLE plans ENABLE TRIGGER USER;

  -- Directus's apply leaves out a table, column or foreign key it has no record of, then fails making it again, so
  -- each gets a bare record, which the apply fills in.
  IF to_regclass('directus_collections') IS NOT NULL THEN
    INSERT INTO directus_collections (collection) VALUES ('plan_boat_providers'), ('plan_boat_provider_rates');
    DELETE FROM directus_fields
      WHERE (collection = 'plan_activity_boats' AND field IN ('chartered', 'sailor_owned'))
        OR (collection = 'plan_boat_rates' AND field = 'charter_per_day_cents');
    INSERT INTO directus_fields (collection, field) VALUES
      ('plan_boat_providers', 'id'), ('plan_boat_providers', 'plan_id'), ('plan_boat_providers', 'name'),
      ('plan_boat_providers', 'owned_by_organization'), ('plan_boat_provider_rates', 'id'),
      ('plan_boat_provider_rates', 'plan_id'), ('plan_boat_provider_rates', 'provider_id'),
      ('plan_boat_provider_rates', 'boat_class_id'), ('plan_boat_provider_rates', 'per_day_cents'),
      ('plan_activity_boats', 'provider_id');
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
      ('plan_boat_providers', 'plan_id', 'plans', NULL),
      ('plan_boat_provider_rates', 'plan_id', 'plans', NULL),
      ('plan_boat_provider_rates', 'provider_id', 'plan_boat_providers', 'rates'),
      ('plan_boat_provider_rates', 'boat_class_id', 'boat_classes', NULL),
      ('plan_activity_boats', 'provider_id', 'plan_boat_providers', NULL);
  END IF;

  -- The results trigger lets a draft's results go while the hook's flag is on.
  SELECT array_agg(id) INTO drafts FROM financial_plans WHERE status = 'draft';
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

// One way: the old counts are rows of their own, and their columns are gone.
async function down() {}

module.exports = { up, down, SQL, RESULTS };
