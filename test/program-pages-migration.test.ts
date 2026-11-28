import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0035-program-pages.cjs";

// The website's pages and categories moving onto the catalog, in a real Postgres (PGlite), with
// Directus's own tables, and the catalog's, cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Categories 1-5, race team groups 11-14, the website's group 21, programs 31-38, pages 41-46, files 51-52.
async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64),
      one_field varchar(64)
    );
    CREATE TABLE directus_permissions (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_presets (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_files (id uuid PRIMARY KEY);
    CREATE TABLE website_crew_sections (id uuid PRIMARY KEY);
    CREATE TABLE website_faq_topics (id uuid PRIMARY KEY);
    CREATE TABLE website_pages (
      id uuid PRIMARY KEY, slug varchar(255) NOT NULL, title varchar(255) NOT NULL, description text, banner uuid,
      image uuid, body text
    );
    CREATE TABLE program_groups (
      id uuid PRIMARY KEY, name varchar(255) NOT NULL, kind varchar(255) NOT NULL,
      parent_id uuid REFERENCES program_groups (id), sort integer
    );
    CREATE TABLE programs (id uuid PRIMARY KEY, name varchar(255) NOT NULL, program_group_id uuid REFERENCES program_groups (id));
    CREATE TABLE website_categories (
      id uuid PRIMARY KEY, slug varchar(255), title varchar(255), status varchar(255), summary text, image uuid,
      banner uuid, top text, bottom text, testimonial text, crew_section_id uuid
    );
    CREATE TABLE website_program_groups (id uuid PRIMARY KEY, title varchar(255), category_id uuid, sort integer);
    CREATE TABLE website_programs (
      id uuid PRIMARY KEY, slug varchar(255), title varchar(255), summary text, card_image uuid, banner uuid, body text,
      group_id uuid
    );
    CREATE TABLE website_categories_programs (id uuid PRIMARY KEY, category_id uuid, program_id uuid, sort integer);
    CREATE TABLE website_categories_files (id uuid PRIMARY KEY, category_id uuid, file_id uuid, sort integer);
    CREATE TABLE website_categories_faq_topics (id uuid PRIMARY KEY, category_id uuid, topic_id uuid, sort integer);
    CREATE TABLE website_programs_files (id uuid PRIMARY KEY, program_id uuid, file_id uuid, sort integer);
    CREATE TABLE website_programs_catalog_programs (
      id uuid PRIMARY KEY, website_program_id uuid, catalog_program_id uuid, sort integer
    );
    INSERT INTO directus_collections VALUES ('website_programs'), ('website_categories');
    INSERT INTO directus_fields (collection, field) VALUES ('website_programs', 'slug'), ('website_pages', 'slug');
    INSERT INTO directus_permissions (collection) VALUES ('website_programs'), ('website_pages');

    INSERT INTO directus_files VALUES ('${id(51)}'), ('${id(52)}');
    INSERT INTO website_crew_sections VALUES ('${id(61)}');
    INSERT INTO website_faq_topics VALUES ('${id(62)}');
    INSERT INTO website_categories (id, slug, title, summary, image, top, bottom, crew_section_id) VALUES
      ('${id(1)}', 'summer-camp', 'Summer Sailing Camps', 'Camps', '${id(51)}', 'Top', 'Bottom', '${id(61)}'),
      ('${id(2)}', 'junior-race-teams', 'Junior Race Teams', 'Teams', NULL, NULL, NULL, NULL),
      ('${id(3)}', 'adult-sailing-classes', 'Adult Sailing Classes', NULL, NULL, NULL, NULL, NULL),
      ('${id(4)}', 'opti-race-team', 'Opti Race Team', 'Optis', NULL, NULL, NULL, NULL),
      ('${id(5)}', 'clinics', 'Performance Clinics', 'Clinics', NULL, 'Clinic text', NULL, NULL);
    INSERT INTO website_categories_files VALUES ('${id(71)}', '${id(1)}', '${id(51)}', 1);
    INSERT INTO website_categories_faq_topics VALUES ('${id(72)}', '${id(1)}', '${id(62)}', 1);

    INSERT INTO program_groups (id, name, kind, sort) VALUES
      ('${id(11)}', 'Opti Race Team', 'race_team', 1), ('${id(12)}', 'Doublehanded Race Team', 'race_team', 2);
    INSERT INTO program_groups (id, name, kind, parent_id, sort) VALUES
      ('${id(13)}', 'J Pod', 'race_team', '${id(12)}', 1), ('${id(14)}', 'K Pod', 'race_team', '${id(12)}', 2);
    INSERT INTO website_program_groups VALUES ('${id(21)}', 'Youth Sailing', '${id(1)}', 2);

    INSERT INTO programs VALUES
      ('${id(31)}', 'Youth Beginner', NULL), ('${id(32)}', 'Opti Race Team', '${id(11)}'),
      ('${id(33)}', 'Opti Regional Race Team', '${id(11)}'), ('${id(34)}', 'J Pod', '${id(13)}'),
      ('${id(35)}', 'Adult Learn to Sail', NULL), ('${id(36)}', 'Opti Clinics', NULL), ('${id(37)}', 'Open Boating', NULL),
      ('${id(38)}', 'K Pod', '${id(14)}');
    INSERT INTO website_programs (id, slug, title, summary, card_image, body, group_id) VALUES
      ('${id(41)}', 'youth-sailing-camp', 'Youth Beginner', 'Beginners', NULL, 'Youth body', '${id(21)}'),
      ('${id(42)}', 'opti-race-team', 'Opti Race Team', 'Opti page', '${id(52)}', 'Opti body', NULL),
      ('${id(43)}', 'doublehanded-race-team', 'Doublehanded Race Team', 'Pods', NULL, NULL, NULL),
      ('${id(44)}', 'adult-sailing-101', 'Adult Learn to Sail', NULL, NULL, NULL, NULL),
      ('${id(45)}', 'opti-clinics', 'Opti Performance Clinics', NULL, NULL, NULL, NULL),
      ('${id(46)}', 'sailfest', 'Summer Sailfest', 'A day of sailing', NULL, 'Come sail', NULL);
    INSERT INTO website_programs_catalog_programs VALUES
      ('${id(81)}', '${id(41)}', '${id(31)}', 1), ('${id(82)}', '${id(42)}', '${id(32)}', 1),
      ('${id(83)}', '${id(42)}', '${id(33)}', 2), ('${id(84)}', '${id(43)}', '${id(34)}', 1),
      ('${id(88)}', '${id(43)}', '${id(38)}', 2),
      ('${id(85)}', '${id(44)}', '${id(35)}', 1), ('${id(86)}', '${id(45)}', '${id(36)}', 1);
    INSERT INTO website_programs_files VALUES ('${id(87)}', '${id(42)}', '${id(52)}', 1);
    INSERT INTO website_categories_programs VALUES
      ('${id(91)}', '${id(1)}', '${id(41)}', 1), ('${id(92)}', '${id(2)}', '${id(42)}', 1),
      ('${id(93)}', '${id(2)}', '${id(43)}', 2), ('${id(94)}', '${id(3)}', '${id(44)}', 1),
      ('${id(95)}', '${id(4)}', '${id(42)}', 1), ('${id(96)}', '${id(5)}', '${id(45)}', 1);
  `);
  return db;
}

const groups = (db: PGlite) =>
  rows(
    db,
    `SELECT g.name, g.kind, parent.name AS parent, g.website_slug AS slug, g.website_summary AS summary
      FROM program_groups g LEFT JOIN program_groups parent ON parent.id = g.parent_id ORDER BY g.name`,
  );

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the program pages migration", { timeout: 30_000 }, () => {
  it("makes each kept category a group, puts the website's groups and the race teams in theirs, and drops the rest", async () => {
    const db = await database();
    await migrate(db);
    expect(await groups(db)).toEqual([
      { name: "Adult Sailing Classes", kind: "group", parent: null, slug: "adult-sailing", summary: null },
      {
        name: "Doublehanded Race Team",
        kind: "race_team",
        parent: "Junior Race Teams",
        slug: "doublehanded-race-team",
        summary: "Pods",
      },
      { name: "J Pod", kind: "race_team", parent: "Doublehanded Race Team", slug: null, summary: null },
      { name: "Junior Race Teams", kind: "group", parent: null, slug: "race-teams", summary: "Teams" },
      { name: "K Pod", kind: "race_team", parent: "Doublehanded Race Team", slug: null, summary: null },
      {
        name: "Opti Race Team",
        kind: "race_team",
        parent: "Junior Race Teams",
        slug: "opti-race-team",
        summary: "Opti page",
      },
      {
        name: "Performance Clinics",
        kind: "group",
        parent: "Junior Race Teams",
        slug: "performance-clinics",
        summary: "Clinics",
      },
      { name: "Summer Camps", kind: "group", parent: null, slug: "summer-camps", summary: "Camps" },
      { name: "Youth Sailing", kind: "group", parent: "Summer Camps", slug: null, summary: null },
    ]);
  });

  it("keeps a category's page on its group: its text, crew list, gallery and questions", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT website_card_image, website_body, website_bottom, website_crew_section_id FROM program_groups
          WHERE id = '${id(1)}'`,
      ),
    ).toEqual([
      { website_card_image: id(51), website_body: "Top", website_bottom: "Bottom", website_crew_section_id: id(61) },
    ]);
    expect(
      await rows(db, "SELECT program_group_id, file_id FROM website_program_group_gallery ORDER BY file_id"),
    ).toEqual([
      { program_group_id: id(1), file_id: id(51) },
      { program_group_id: id(11), file_id: id(52) },
    ]);
    expect(await rows(db, "SELECT program_group_id, topic_id FROM website_program_group_faq_topics")).toEqual([
      { program_group_id: id(1), topic_id: id(62) },
    ]);
  });

  it("moves each one-program page onto its program, in its website group or its category's group", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT p.name, p.website_slug AS slug, p.website_body AS body, g.name AS group FROM programs p
          LEFT JOIN program_groups g ON g.id = p.program_group_id ORDER BY p.name`,
      ),
    ).toEqual([
      { name: "Adult Learn to Sail", slug: "adult-sailing-101", body: null, group: "Adult Sailing Classes" },
      { name: "J Pod", slug: null, body: null, group: "J Pod" },
      { name: "K Pod", slug: null, body: null, group: "K Pod" },
      { name: "Open Boating", slug: null, body: null, group: null },
      { name: "Opti Performance Clinics", slug: "opti-clinics", body: null, group: "Performance Clinics" },
      { name: "Opti Race Team", slug: null, body: null, group: "Opti Race Team" },
      { name: "Opti Regional Race Team", slug: null, body: null, group: "Opti Race Team" },
      { name: "Youth Beginner", slug: "youth-sailing-camp", body: "Youth body", group: "Youth Sailing" },
    ]);
  });

  it("makes a page with no program a fixed page, at its new address", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT slug, title, description, body FROM website_pages")).toEqual([
      { slug: "summer-sailfest", title: "Summer Sailfest", description: "A day of sailing", body: "Come sail" },
    ]);
  });

  it("drops the website-only collections and Directus's records of them, and records what it makes", async () => {
    const db = await database();
    await migrate(db);
    const left = await rows(
      db,
      "SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'website_%' ORDER BY 1",
    );
    expect((left as { table_name: string }[]).map((row) => row.table_name)).toEqual([
      "website_crew_sections",
      "website_faq_topics",
      "website_pages",
      "website_program_faq_topics",
      "website_program_gallery",
      "website_program_group_faq_topics",
      "website_program_group_gallery",
    ]);
    expect(await rows(db, "SELECT collection FROM directus_permissions")).toEqual([{ collection: "website_pages" }]);
    expect(await rows(db, "SELECT collection FROM directus_collections ORDER BY 1")).toEqual([
      { collection: "website_program_faq_topics" },
      { collection: "website_program_gallery" },
      { collection: "website_program_group_faq_topics" },
      { collection: "website_program_group_gallery" },
    ]);
    expect(
      await rows(
        db,
        "SELECT one_field FROM directus_relations WHERE many_collection = 'website_program_gallery' ORDER BY 1",
      ),
    ).toEqual([{ one_field: "website_gallery" }, { one_field: null }]);
  });

  it("refuses a second page with one address", async () => {
    const db = await database();
    await migrate(db);
    await expect(
      db.exec(`UPDATE programs SET website_slug = 'adult-sailing-101' WHERE id = '${id(31)}'`),
    ).rejects.toThrow(/unique/);
  });

  it("stops on a category it has no place for", async () => {
    const db = await database();
    await db.exec(`INSERT INTO website_categories (id, slug) VALUES ('${id(6)}', 'kiting')`);
    await expect(migrate(db)).rejects.toThrow(/categories it has no place for: kiting/);
    expect(await rows(db, "SELECT to_regclass('website_programs') IS NOT NULL AS kept")).toEqual([{ kept: true }]);
  });

  it("stops on a page with programs on no one team or of no one program", async () => {
    const db = await database();
    await db.exec(`INSERT INTO website_programs_catalog_programs VALUES ('${id(97)}', '${id(44)}', '${id(37)}', 2)`);
    await expect(migrate(db)).rejects.toThrow(/the page adult-sailing-101 has no one program or team/);
  });

  it("does nothing when run again", async () => {
    const db = await database();
    await migrate(db);
    const before = await groups(db);
    await migrate(db);
    expect(await groups(db)).toEqual(before);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, "SELECT to_regclass('website_program_gallery') AS t")).toEqual([{ t: null }]);
  });
});
