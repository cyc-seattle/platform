// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Staff pick each program group's crew for its page, in website_program_group_crew, in place of a crew list
// from Our Crew. Each group that pointed at a list gets, once each, every crew member on the website who holds
// one of the list's positions today. Then it drops programs' and program groups' website_crew_section_id, with
// Directus's records of them, which the schema apply never deletes.
//
// The schema apply runs after this and refuses a table it didn't make without Directus's record of it, so
// this makes the junction with only the records the apply can't, and the apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once
// program_groups.website_crew_section_id is gone, or on a new database.

const DROPPED = [
  ["programs", "website_crew_section_id"],
  ["program_groups", "website_crew_section_id"],
];
const pairs = DROPPED.map(([table, field]) => `('${table}', '${field}')`).join(", ");

const SQL = `
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'program_groups' AND column_name = 'website_crew_section_id'
  ) THEN
    RETURN;
  END IF;

  IF to_regclass('website_program_group_crew') IS NULL THEN
    CREATE TABLE website_program_group_crew (
      id uuid PRIMARY KEY,
      program_group_id uuid CONSTRAINT website_program_group_crew_program_group_id_foreign
        REFERENCES program_groups (id) ON DELETE CASCADE,
      crew_member_id uuid CONSTRAINT website_program_group_crew_crew_member_id_foreign
        REFERENCES crew_members (id) ON DELETE CASCADE
    );
    -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
    -- Directus has none of its tables.
    IF to_regclass('directus_fields') IS NOT NULL THEN
      INSERT INTO directus_collections (collection) VALUES ('website_program_group_crew');
      INSERT INTO directus_fields (collection, field, special) VALUES
        ('website_program_group_crew', 'id', 'uuid'),
        ('website_program_group_crew', 'program_group_id', 'm2o'),
        ('website_program_group_crew', 'crew_member_id', 'm2o');
      INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
        ('website_program_group_crew', 'program_group_id', 'program_groups', 'website_crew'),
        ('website_program_group_crew', 'crew_member_id', 'crew_members', NULL);
    END IF;
  END IF;

  -- Today as the website saw it: Directus compares a term's dates with $NOW's date, in UTC.
  INSERT INTO website_program_group_crew (id, program_group_id, crew_member_id)
    SELECT gen_random_uuid(), picked.program_group_id, picked.crew_member_id FROM (
      SELECT DISTINCT g.id AS program_group_id, m.id AS crew_member_id
        FROM program_groups g
        JOIN website_crew_sections_positions sp ON sp.section_id = g.website_crew_section_id
        JOIN crew_terms t ON t.position_id = sp.position_id
        JOIN crew_members m ON m.id = t.crew_member_id
        WHERE m.on_website
          AND (t.starts_on IS NULL OR t.starts_on <= (now() AT TIME ZONE 'UTC')::date)
          AND (t.ends_on IS NULL OR t.ends_on >= (now() AT TIME ZONE 'UTC')::date)
    ) picked
    WHERE NOT EXISTS (
      SELECT 1 FROM website_program_group_crew c
        WHERE c.program_group_id = picked.program_group_id AND c.crew_member_id = picked.crew_member_id
    );

  IF to_regclass('directus_fields') IS NOT NULL THEN
    DELETE FROM directus_relations WHERE (many_collection, many_field) IN (${pairs});
    DELETE FROM directus_fields WHERE (collection, field) IN (${pairs});
  END IF;
  ALTER TABLE program_groups DROP COLUMN website_crew_section_id;
  ALTER TABLE IF EXISTS programs DROP COLUMN IF EXISTS website_crew_section_id;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: each group's crew are picked on it from here on.
async function down() {}

module.exports = { up, down, SQL };
