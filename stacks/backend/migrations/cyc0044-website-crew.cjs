// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// Staff put each crew member on the website lists that show them, in website_crew: an Our Crew list or a
// program group's page (cyc-seattle/platform#464). It copies today's site over: each group's picks, and on each
// Our Crew list everyone on the website with a term in one of its positions that hasn't ended. Only crew on the
// website, so the site shows the same people. A group's Crew list moves from website_program_group_crew to
// website_crew, and a check keeps each row on one list.
//
// The schema apply runs after this and refuses a table it didn't make without Directus's record of it, so
// this makes the table with only the records the apply can't, and the apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once the check is there,
// or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('crew_members') IS NULL OR to_regclass('website_crew_sections') IS NULL
    OR to_regclass('program_groups') IS NULL
    OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'website_crew_one_list') THEN
    RETURN;
  END IF;

  IF to_regclass('directus_relations') IS NOT NULL THEN
    UPDATE directus_relations SET one_field = NULL, junction_field = NULL
      WHERE many_collection = 'website_program_group_crew';
  END IF;

  IF to_regclass('website_crew') IS NULL THEN
    CREATE TABLE website_crew (
      id uuid PRIMARY KEY,
      crew_member_id uuid NOT NULL CONSTRAINT website_crew_crew_member_id_foreign
        REFERENCES crew_members (id) ON DELETE CASCADE,
      section_id uuid CONSTRAINT website_crew_section_id_foreign
        REFERENCES website_crew_sections (id) ON DELETE CASCADE,
      program_group_id uuid CONSTRAINT website_crew_program_group_id_foreign
        REFERENCES program_groups (id) ON DELETE CASCADE
    );
    -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
    -- Directus has none of its tables.
    IF to_regclass('directus_fields') IS NOT NULL THEN
      INSERT INTO directus_collections (collection) VALUES ('website_crew');
      INSERT INTO directus_fields (collection, field, special) VALUES
        ('website_crew', 'id', 'uuid'),
        ('website_crew', 'crew_member_id', 'm2o'),
        ('website_crew', 'section_id', 'm2o'),
        ('website_crew', 'program_group_id', 'm2o');
      INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
        ('website_crew', 'crew_member_id', 'crew_members', 'website_lists'),
        ('website_crew', 'section_id', 'website_crew_sections', 'crew'),
        ('website_crew', 'program_group_id', 'program_groups', 'website_crew');
    END IF;
  END IF;

  IF to_regclass('website_program_group_crew') IS NOT NULL THEN
    INSERT INTO website_crew (id, crew_member_id, program_group_id)
      SELECT gen_random_uuid(), picked.crew_member_id, picked.program_group_id FROM (
        SELECT DISTINCT c.crew_member_id, c.program_group_id
          FROM website_program_group_crew c
          JOIN crew_members m ON m.id = c.crew_member_id
          WHERE m.on_website AND c.program_group_id IS NOT NULL
      ) picked
      WHERE NOT EXISTS (
        SELECT 1 FROM website_crew w
          WHERE w.crew_member_id = picked.crew_member_id AND w.program_group_id = picked.program_group_id
      );
  END IF;

  -- A term that starts later counts too, so no one drops off the list when it starts. Directus compares a
  -- term's dates with $NOW's date, in UTC.
  IF to_regclass('website_crew_sections_positions') IS NOT NULL AND to_regclass('crew_terms') IS NOT NULL THEN
    INSERT INTO website_crew (id, crew_member_id, section_id)
      SELECT gen_random_uuid(), listed.crew_member_id, listed.section_id FROM (
        SELECT DISTINCT m.id AS crew_member_id, sp.section_id
          FROM website_crew_sections_positions sp
          JOIN crew_terms t ON t.position_id = sp.position_id
          JOIN crew_members m ON m.id = t.crew_member_id
          WHERE m.on_website AND sp.section_id IS NOT NULL
            AND (t.ends_on IS NULL OR t.ends_on >= (now() AT TIME ZONE 'UTC')::date)
      ) listed
      WHERE NOT EXISTS (
        SELECT 1 FROM website_crew w
          WHERE w.crew_member_id = listed.crew_member_id AND w.section_id = listed.section_id
      );
  END IF;

  ALTER TABLE website_crew ADD CONSTRAINT website_crew_one_list
    CHECK ((section_id IS NULL) <> (program_group_id IS NULL));
  CREATE UNIQUE INDEX website_crew_section_unique ON website_crew (crew_member_id, section_id);
  CREATE UNIQUE INDEX website_crew_program_group_unique ON website_crew (crew_member_id, program_group_id);
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: staff put crew on the website's lists from here on.
async function down() {}

module.exports = { up, down, SQL };
