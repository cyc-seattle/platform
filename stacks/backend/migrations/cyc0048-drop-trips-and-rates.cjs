// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Costs are on activities, each its whole amount, and the engine no longer reads trips or the year's rates
// (cyc-seattle/platform#477), so they go:
// - plan_rates, whose lodging and mileage rates priced only trips.
// - The travel cost type's account, which only trips were booked to.
// - plan_trips and plan_activities.trip_id, when no trip is left. Prod had none. A database that has some keeps
//   them for a person to move into costs, since the apply never deletes a table or a field.
// The schema apply never deletes a collection, so this drops them, with Directus's records of them.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once they're gone, or on a new
// database.

const SQL = `
DO $migration$
DECLARE
  used boolean;
BEGIN
  IF to_regclass('plan_rates') IS NOT NULL THEN
    -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
    -- Directus has none of its tables.
    IF to_regclass('directus_relations') IS NOT NULL THEN
      DELETE FROM directus_relations WHERE many_collection = 'plan_rates' OR one_collection = 'plan_rates';
      DELETE FROM directus_fields WHERE collection = 'plan_rates';
      DELETE FROM directus_permissions WHERE collection = 'plan_rates';
      DELETE FROM directus_presets WHERE collection = 'plan_rates';
      DELETE FROM directus_collections WHERE collection = 'plan_rates';
    END IF;
    DROP TABLE plan_rates;
  END IF;

  IF to_regclass('organization_cost_accounts') IS NOT NULL THEN
    DELETE FROM organization_cost_accounts WHERE cost_type = 'travel';
  END IF;

  IF to_regclass('plan_trips') IS NULL THEN
    RETURN;
  END IF;
  -- Dynamic, because PL/pgSQL prepares a statement only when it reaches it.
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM plan_trips)' INTO used;
  IF NOT used THEN
    IF to_regclass('directus_relations') IS NOT NULL THEN
      DELETE FROM directus_relations
        WHERE many_collection = 'plan_trips' OR one_collection = 'plan_trips'
          OR (many_collection = 'plan_activities' AND many_field = 'trip_id');
      DELETE FROM directus_fields
        WHERE collection = 'plan_trips' OR (collection = 'plan_activities' AND field = 'trip_id');
      DELETE FROM directus_permissions WHERE collection = 'plan_trips';
      DELETE FROM directus_presets WHERE collection = 'plan_trips';
      DELETE FROM directus_collections WHERE collection = 'plan_trips';
    END IF;
    ALTER TABLE plan_activities DROP COLUMN IF EXISTS trip_id;
    DROP TABLE plan_trips;
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: trips are costs on activities.
async function down() {}

module.exports = { up, down, SQL };
