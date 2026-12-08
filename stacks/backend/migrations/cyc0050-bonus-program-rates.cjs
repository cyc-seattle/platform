// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Indirect costs are allocated by MTDC share, and each bonus is set for each owner and program, with its own bonus
// rate and shared cost rate (cyc-seattle/platform#498):
// - plan_bonus_owner_products gets bonus_rate, its owner's, and shared_cost_rate: the program's indirect cost rate when
//   its owner's net was after indirect costs, else 0. Frozen plans' rows are filled too, so their results stay
//   explained.
// - plan_bonus_owners.bonus_rate and .basis go.
// - plan_indirect_cost_rates goes, with Directus's records of it, since the schema apply never deletes a collection.
//
// It changes frozen Financial Plans, which the frozen-plans rules forbid, so plan_bonus_owner_products' triggers are
// off for its statements. ALTER TABLE locks the table until the migration commits, so no other write gets in while
// they're off. The schema apply runs after this and refuses a column it didn't make without Directus's record of it,
// so this makes the columns it fills, with their records.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once the columns are moved and the rates
// are gone, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_bonus_owner_products') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'plan_bonus_owner_products'
        AND column_name = 'bonus_rate'
  ) THEN
    ALTER TABLE plan_bonus_owner_products DISABLE TRIGGER USER;
    ALTER TABLE plan_bonus_owner_products ADD COLUMN bonus_rate numeric(12, 4),
      ADD COLUMN shared_cost_rate numeric(12, 4) NOT NULL DEFAULT 0;
    -- Dynamic, because PL/pgSQL prepares a statement only when it reaches it, and the rates may be gone.
    EXECUTE format(
      'UPDATE plan_bonus_owner_products bp SET bonus_rate = o.bonus_rate, shared_cost_rate = %s
         FROM plan_bonus_owners o WHERE o.id = bp.bonus_owner_id',
      CASE WHEN to_regclass('plan_indirect_cost_rates') IS NULL THEN '0' ELSE
        'CASE WHEN coalesce(o.basis, ''after_indirect_costs'') = ''after_indirect_costs'' THEN coalesce((
           SELECT r.indirect_cost_rate FROM plan_indirect_cost_rates r
             WHERE r.plan_id = bp.plan_id AND r.product_id = bp.product_id ORDER BY r.id LIMIT 1), 0) ELSE 0 END'
      END
    );
    UPDATE plan_bonus_owner_products SET bonus_rate = 0 WHERE bonus_rate IS NULL;
    ALTER TABLE plan_bonus_owner_products ALTER COLUMN bonus_rate SET NOT NULL;
    ALTER TABLE plan_bonus_owner_products ENABLE TRIGGER USER;
    ALTER TABLE plan_bonus_owners DROP COLUMN IF EXISTS bonus_rate, DROP COLUMN IF EXISTS basis;

    IF to_regclass('directus_fields') IS NOT NULL THEN
      DELETE FROM directus_fields WHERE collection = 'plan_bonus_owners' AND field IN ('bonus_rate', 'basis');
      INSERT INTO directus_fields (collection, field) VALUES
        ('plan_bonus_owner_products', 'bonus_rate'),
        ('plan_bonus_owner_products', 'shared_cost_rate');
    END IF;
  END IF;

  IF to_regclass('plan_indirect_cost_rates') IS NOT NULL THEN
    IF to_regclass('directus_relations') IS NOT NULL THEN
      DELETE FROM directus_relations
        WHERE many_collection = 'plan_indirect_cost_rates' OR one_collection = 'plan_indirect_cost_rates';
      DELETE FROM directus_fields WHERE collection = 'plan_indirect_cost_rates';
      DELETE FROM directus_permissions WHERE collection = 'plan_indirect_cost_rates';
      DELETE FROM directus_presets WHERE collection = 'plan_indirect_cost_rates';
      DELETE FROM directus_collections WHERE collection = 'plan_indirect_cost_rates';
    END IF;
    DROP TABLE plan_indirect_cost_rates;
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the rates are on each owner's programs.
async function down() {}

module.exports = { up, down, SQL };
