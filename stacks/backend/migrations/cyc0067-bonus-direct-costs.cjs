// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A program's bonus shared costs are its shared cost rate × its bonus direct costs, no longer × its bonus MTDC
// (cyc-seattle/platform#554), so plan_result_bonus_programs loses bonus_mtdc_cents, and Directus its record of it. A
// frozen plan's or checkpoint's row keeps its shared costs, and its shared_explanation still says the MTDC they were a
// rate of, so it keeps what it says (cyc-seattle/platform#540).
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once the column is gone, or on a new
// database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('plan_result_bonus_programs') IS NOT NULL THEN
    ALTER TABLE plan_result_bonus_programs DROP COLUMN IF EXISTS bonus_mtdc_cents;
  END IF;
  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_fields WHERE collection = 'plan_result_bonus_programs' AND field = 'bonus_mtdc_cents';
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the MTDC figures are gone.
async function down() {}

module.exports = { up, down, SQL };
