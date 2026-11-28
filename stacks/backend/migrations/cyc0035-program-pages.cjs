// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// The website's pages move onto the catalog's programs and program groups, and program categories
// become top-level groups (cyc-seattle/platform#404). Each category in CATEGORIES becomes a group, with
// the same ID, and its page; the ones in DROPPED_CATEGORIES go. Each of the website's program groups
// becomes a group in its category's, with the same ID. Each race team with no parent goes in Junior
// Race Teams. Each website program's page moves:
//
// - onto its race team, when all its catalog programs are in one race team, or in teams with one parent;
// - onto its catalog program, when it has one that isn't on a team;
// - to a fixed page, when it has none.
//
// A program with no group joins the website group its page was in, or else the group of the category
// that listed it. It stops on anything else, such as a category it doesn't know, rather than lose it.
//
// Then it drops the website-only collections, which the schema apply never deletes. The schema apply
// runs after this and refuses a column it didn't make without Directus's record of it, so this makes
// only the columns it fills, with their records, and the apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once website_programs is
// gone, or on a new database.

/** Each category that becomes a group: its slug, its group's name, the group's address, its parent category, and sort. */
const CATEGORIES = [
  ["summer-camp", "Summer Camps", "summer-camps", null, 1],
  ["junior-race-teams", "Junior Race Teams", "race-teams", null, 2],
  ["adult-sailing-classes", "Adult Sailing Classes", "adult-sailing", null, 3],
  ["community-boating", "Community Boating", "community-boating", null, 4],
  ["adventure-sailing", "Adventure Sailing", "adventure-sailing", null, 5],
  ["clinics", "Performance Clinics", "performance-clinics", "junior-race-teams", 5],
];

/** The race team categories, whose pages are now the race teams' own, and the address each sends to. */
const DROPPED_CATEGORIES = [
  ["doublehanded-race-team", "/doublehanded-race-team"],
  ["opti-race-team", "/opti-race-team"],
  ["ilca-race-team", "/ilca-race-team"],
];

/** Where the website's text and menu can link to a page, which this points at its new address. */
const TEXT = [
  ["website_settings", "menu"],
  ["website_settings", "announcement"],
  ["website_pages", "body"],
  ["website_pages", "action_url"],
  ["website_page_sections", "body"],
  ["website_page_sections", "action_url"],
  ["website_faqs", "answer"],
  ["website_policy_versions", "body"],
  ["programs", "website_summary"],
  ["programs", "website_body"],
  ["program_groups", "website_summary"],
  ["program_groups", "website_body"],
  ["program_groups", "website_bottom"],
];

/** The category race teams with no parent go in. */
const TEAMS_CATEGORY = "junior-race-teams";

/** Pages whose address changes: the old slug and the new. */
const SLUGS = [
  ["laser-race-team", "ilca-race-team"],
  ["sailfest", "summer-sailfest"],
];

/** Programs renamed so their names read as the page titles they now are. */
const RENAMES = [
  ["Guppies Sailing", "Guppies"],
  ["ILCA Clinics", "ILCA Performance Clinics"],
  ["Opti Clinics", "Opti Performance Clinics"],
];

const literal = (value) =>
  value == null ? "NULL" : typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
const rows = (list) => list.map((row) => `(${row.map(literal).join(", ")})`).join(", ");

const TARGETS = [
  ["programs", "program"],
  ["program_groups", "program_group"],
];
const JUNCTIONS = TARGETS.flatMap(([table, key]) => [
  [`website_${key}_gallery`, table, `${key}_id`, "file_id", "directus_files"],
  [`website_${key}_faq_topics`, table, `${key}_id`, "topic_id", "website_faq_topics"],
]);
const DROPPED = [
  "website_categories_programs",
  "website_categories_faq_topics",
  "website_categories_files",
  "website_programs_files",
  "website_programs_catalog_programs",
  "website_programs",
  "website_program_groups",
  "website_categories",
];

const pageColumns = (table) => `
  ALTER TABLE ${table}
    ADD COLUMN website_slug varchar(255) CONSTRAINT ${table}_website_slug_unique UNIQUE,
    ADD COLUMN website_summary text,
    ADD COLUMN website_card_image uuid
      CONSTRAINT ${table}_website_card_image_foreign REFERENCES directus_files (id) ON DELETE SET NULL,
    ADD COLUMN website_banner uuid
      CONSTRAINT ${table}_website_banner_foreign REFERENCES directus_files (id) ON DELETE SET NULL,
    ADD COLUMN website_body text,
    ADD COLUMN website_bottom text,
    ADD COLUMN website_testimonial text,
    ADD COLUMN website_crew_section_id uuid
      CONSTRAINT ${table}_website_crew_section_id_foreign REFERENCES website_crew_sections (id) ON DELETE SET NULL;`;

const junction = ([name, table, key, other, otherTable]) => `
  CREATE TABLE ${name} (
    id uuid PRIMARY KEY,
    ${key} uuid CONSTRAINT ${name}_${key}_foreign REFERENCES ${table} (id) ON DELETE CASCADE,
    ${other} uuid CONSTRAINT ${name}_${other}_foreign REFERENCES ${otherTable} (id) ON DELETE CASCADE,
    sort integer
  );`;

const pageFields = [
  "website_slug",
  "website_summary",
  "website_card_image",
  "website_banner",
  "website_body",
  "website_bottom",
  "website_testimonial",
  "website_crew_section_id",
];
const special = { website_card_image: "file", website_banner: "file", website_crew_section_id: "m2o" };
const fieldRecords = [
  ...TARGETS.flatMap(([table]) => pageFields.map((field) => [table, field, special[field] ?? null])),
  ...JUNCTIONS.flatMap(([name, , key, other]) => [
    [name, "id", "uuid"],
    [name, key, "m2o"],
    [name, other, "m2o"],
    [name, "sort", null],
  ]),
];
const relationRecords = [
  ...TARGETS.flatMap(([table]) => [
    [table, "website_card_image", "directus_files", null],
    [table, "website_banner", "directus_files", null],
    [table, "website_crew_section_id", "website_crew_sections", null],
  ]),
  ...JUNCTIONS.flatMap(([name, table, key, other, otherTable]) => [
    [name, key, table, other === "file_id" ? "website_gallery" : "website_faq_topics"],
    [name, other, otherTable, null],
  ]),
];

const SQL = `
DO $migration$
DECLARE
  page record;
  target record;
  address record;
  unknown text;
  target_group uuid;
  target_program uuid;
  programs_count integer;
  groups_count integer;
  parents_count integer;
  all_on_teams boolean;
BEGIN
  IF to_regclass('website_programs') IS NULL OR to_regclass('website_categories') IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass('program_groups') IS NULL THEN
    RAISE EXCEPTION 'cyc0035: program_groups is missing, so cyc0034 hasn''t run';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM website_categories WHERE slug = ${literal(TEAMS_CATEGORY)}) THEN
    RAISE EXCEPTION 'cyc0035: there''s no ${TEAMS_CATEGORY} category for the race teams to go in';
  END IF;

  CREATE TEMPORARY TABLE cyc_categories (slug text PRIMARY KEY, name text, new_slug text, parent text, sort integer)
    ON COMMIT DROP;
  INSERT INTO cyc_categories VALUES ${rows(CATEGORIES)};
  CREATE TEMPORARY TABLE cyc_slugs (slug text PRIMARY KEY, new_slug text) ON COMMIT DROP;
  INSERT INTO cyc_slugs VALUES ${rows(SLUGS)};
  -- Each old address, and the new one the website's links go to instead.
  CREATE TEMPORARY TABLE cyc_addresses (old text PRIMARY KEY, new text) ON COMMIT DROP;
  INSERT INTO cyc_addresses SELECT '/program-category/' || slug, '/' || new_slug FROM cyc_categories;
  INSERT INTO cyc_addresses VALUES ${rows(DROPPED_CATEGORIES.map(([slug, address]) => [`/program-category/${slug}`, address]))};

  SELECT string_agg(slug, ', ') INTO unknown FROM website_categories
    WHERE slug NOT IN (SELECT slug FROM cyc_categories) AND slug <> ALL (ARRAY[${DROPPED_CATEGORIES.map(([slug]) => literal(slug)).join(", ")}]);
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'cyc0035: categories it has no place for: %', unknown;
  END IF;

  ${pageColumns("programs")}
  ${pageColumns("program_groups")}
  ${JUNCTIONS.map(junction).join("\n")}

  -- Each category becomes a group with its page, keeping its ID.
  INSERT INTO program_groups (id, name, kind, sort, website_slug, website_summary, website_card_image, website_banner,
      website_body, website_bottom, website_testimonial, website_crew_section_id)
    SELECT c.id, k.name, 'group', k.sort, k.new_slug, c.summary, c.image, c.banner, c.top, c.bottom, c.testimonial,
        c.crew_section_id
      FROM website_categories c JOIN cyc_categories k ON k.slug = c.slug;
  UPDATE program_groups g SET parent_id = parent.id
    FROM cyc_categories k JOIN website_categories self ON self.slug = k.slug
      JOIN website_categories parent ON parent.slug = k.parent
    WHERE g.id = self.id;
  INSERT INTO website_program_group_gallery (id, program_group_id, file_id, sort)
    SELECT gen_random_uuid(), f.category_id, f.file_id, f.sort FROM website_categories_files f
      WHERE f.category_id IN (SELECT id FROM program_groups);
  INSERT INTO website_program_group_faq_topics (id, program_group_id, topic_id, sort)
    SELECT gen_random_uuid(), f.category_id, f.topic_id, f.sort FROM website_categories_faq_topics f
      WHERE f.category_id IN (SELECT id FROM program_groups);

  -- Each of the website's groups goes in its category's group, keeping its ID.
  INSERT INTO program_groups (id, name, kind, sort, parent_id)
    SELECT w.id, w.title, 'group', w.sort, w.category_id FROM website_program_groups w
      WHERE w.category_id IN (SELECT id FROM program_groups);
  IF EXISTS (SELECT 1 FROM website_program_groups WHERE id NOT IN (SELECT id FROM program_groups)) THEN
    RAISE EXCEPTION 'cyc0035: a website program group is in a category that goes';
  END IF;

  UPDATE program_groups SET parent_id = (SELECT id FROM website_categories WHERE slug = ${literal(TEAMS_CATEGORY)})
    WHERE kind = 'race_team' AND parent_id IS NULL;

  -- Each page moves onto its race team, its program, or a fixed page.
  FOR page IN
    SELECT w.*, coalesce(s.new_slug, w.slug) AS new_slug FROM website_programs w LEFT JOIN cyc_slugs s ON s.slug = w.slug
  LOOP
    SELECT count(*), count(DISTINCT p.program_group_id), count(DISTINCT g.parent_id),
        coalesce(bool_and(g.kind IS NOT DISTINCT FROM 'race_team'), false)
      INTO programs_count, groups_count, parents_count, all_on_teams
      FROM website_programs_catalog_programs l JOIN programs p ON p.id = l.catalog_program_id
      LEFT JOIN program_groups g ON g.id = p.program_group_id
      WHERE l.website_program_id = page.id;
    target_group := NULL;
    target_program := NULL;

    IF programs_count = 0 THEN
      -- A page's summary, meant for its card, is longer than a fixed page's description, so it's the body
      -- when the page has none.
      INSERT INTO website_pages (id, slug, title, banner, image, body, action_label, action_url)
        VALUES (page.id, page.new_slug, page.title, page.banner, page.card_image,
          coalesce(nullif(page.body, ''), page.summary), coalesce(page.registration_label, page.card_button_label),
          coalesce(page.registration_url, page.card_link));
      INSERT INTO cyc_addresses VALUES ('/program/' || page.slug, '/' || page.new_slug);
      CONTINUE;
    ELSIF all_on_teams AND groups_count = 1 THEN
      SELECT p.program_group_id INTO target_group FROM website_programs_catalog_programs l
        JOIN programs p ON p.id = l.catalog_program_id WHERE l.website_program_id = page.id LIMIT 1;
    ELSIF all_on_teams AND parents_count = 1 THEN
      SELECT g.parent_id INTO target_group FROM website_programs_catalog_programs l
        JOIN programs p ON p.id = l.catalog_program_id JOIN program_groups g ON g.id = p.program_group_id
        WHERE l.website_program_id = page.id LIMIT 1;
    ELSIF programs_count = 1 AND NOT all_on_teams THEN
      SELECT l.catalog_program_id INTO target_program FROM website_programs_catalog_programs l
        WHERE l.website_program_id = page.id;
    ELSE
      RAISE EXCEPTION 'cyc0035: the page % has no one program or team to move onto', page.slug;
    END IF;

    IF EXISTS (SELECT 1 FROM program_groups WHERE id = target_group AND website_slug IS NOT NULL)
      OR EXISTS (SELECT 1 FROM programs WHERE id = target_program AND website_slug IS NOT NULL) THEN
      RAISE EXCEPTION 'cyc0035: the page % would replace another page', page.slug;
    END IF;

    IF target_group IS NOT NULL THEN
      -- A team keeps the order its category listed it in.
      UPDATE program_groups g SET website_slug = page.new_slug, website_summary = page.summary,
          website_card_image = page.card_image, website_banner = page.banner, website_body = page.body,
          sort = coalesce(
            (SELECT l.sort FROM website_categories_programs l WHERE l.program_id = page.id AND l.category_id = g.parent_id),
            g.sort
          )
        WHERE id = target_group;
      INSERT INTO cyc_addresses VALUES ('/program/' || page.slug, '/' || page.new_slug);
      INSERT INTO website_program_group_gallery (id, program_group_id, file_id, sort)
        SELECT gen_random_uuid(), target_group, f.file_id, f.sort FROM website_programs_files f WHERE f.program_id = page.id;
    ELSE
      UPDATE programs SET website_slug = page.new_slug, website_summary = page.summary,
          website_card_image = page.card_image, website_banner = page.banner, website_body = page.body,
          program_group_id = coalesce(program_group_id, page.group_id, (
            SELECT g.id FROM website_categories_programs l JOIN program_groups g ON g.id = l.category_id
              WHERE l.program_id = page.id ORDER BY l.sort NULLS LAST LIMIT 1
          ))
        WHERE id = target_program;
      -- Prod's programs have no sort, so each takes the order its category listed it in, or its page's.
      UPDATE programs p SET sort = coalesce(p.sort, (
          SELECT l.sort FROM website_categories_programs l JOIN program_groups g ON g.id = p.program_group_id
            WHERE l.program_id = page.id AND l.category_id IN (g.id, g.parent_id) LIMIT 1
        ), page.sort)
        WHERE id = target_program;
      INSERT INTO cyc_addresses VALUES ('/program/' || page.slug, '/program/' || page.new_slug);
      INSERT INTO website_program_gallery (id, program_id, file_id, sort)
        SELECT gen_random_uuid(), target_program, f.file_id, f.sort FROM website_programs_files f WHERE f.program_id = page.id;
    END IF;
  END LOOP;

  -- An address ends where a path can't go on, so /program/youth doesn't match /program/youth-advanced.
  FOR target IN
    SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
      JOIN (VALUES ${rows(TEXT)}) AS t (table_name, column_name)
        ON t.table_name = c.table_name AND t.column_name = c.column_name
      WHERE c.table_schema = current_schema()
  LOOP
    FOR address IN SELECT * FROM cyc_addresses WHERE old <> new LOOP
      EXECUTE format(
        'UPDATE %I SET %I = regexp_replace(%I::text, $1, $2, ''g'')::%s WHERE %I::text ~ $1',
        target.table_name, target.column_name, target.column_name, target.data_type, target.column_name
      ) USING address.old || '(?![A-Za-z0-9_-])', address.new;
    END LOOP;
  END LOOP;

  UPDATE programs p SET name = r.new_name FROM (VALUES ${rows(RENAMES)}) AS r (old_name, new_name) WHERE p.name = r.old_name;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    INSERT INTO directus_collections (collection) VALUES ${JUNCTIONS.map(([name]) => `(${literal(name)})`).join(", ")};
    INSERT INTO directus_fields (collection, field, special) VALUES ${rows(fieldRecords)};
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES ${rows(relationRecords)};
    DELETE FROM directus_relations
      WHERE many_collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]) OR one_collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]);
    DELETE FROM directus_fields WHERE collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]);
    DELETE FROM directus_permissions WHERE collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]);
    DELETE FROM directus_presets WHERE collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]);
    DELETE FROM directus_collections WHERE collection = ANY (ARRAY[${DROPPED.map(literal).join(", ")}]);
  END IF;
  ${DROPPED.map((table) => `DROP TABLE ${table};`).join("\n  ")}
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the website-only collections are gone.
async function down() {}

module.exports = { up, down, SQL, CATEGORIES, DROPPED_CATEGORIES, SLUGS, RENAMES, TEXT };
