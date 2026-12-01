import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0045-drop-old-website-crew.cjs";

// What website_crew replaced is dropped (cyc-seattle/platform#464), in a real Postgres (PGlite), with Directus's own
// tables cut down to the columns the migration touches.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

async function before(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64)
    );
    CREATE TABLE directus_permissions (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_presets (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE crew_members (id uuid PRIMARY KEY, on_website boolean NOT NULL DEFAULT false);
    CREATE TABLE website_crew_sections (id uuid PRIMARY KEY);
    CREATE TABLE website_crew_sections_positions (id serial PRIMARY KEY, section_id uuid, position_id uuid);
    CREATE TABLE website_program_group_crew (id uuid PRIMARY KEY, program_group_id uuid, crew_member_id uuid);
    CREATE TABLE website_crew (id uuid PRIMARY KEY, crew_member_id uuid, section_id uuid, program_group_id uuid);
    INSERT INTO directus_collections VALUES
      ('website_crew_sections_positions'), ('website_program_group_crew'), ('website_crew');
    INSERT INTO directus_fields (collection, field) VALUES
      ('crew_members', 'on_website'), ('crew_members', 'website_lists'),
      ('website_crew_sections', 'positions'), ('website_crew_sections', 'crew'),
      ('website_crew_sections_positions', 'section_id'), ('website_program_group_crew', 'crew_member_id'),
      ('website_crew', 'crew_member_id');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('website_crew_sections_positions', 'section_id', 'website_crew_sections'),
      ('website_program_group_crew', 'crew_member_id', 'crew_members'),
      ('website_crew', 'crew_member_id', 'crew_members');
    INSERT INTO directus_permissions (collection) VALUES ('website_program_group_crew'), ('website_crew');
    INSERT INTO directus_presets (collection) VALUES ('website_crew_sections_positions');
  `);
  return db;
}

const tables = async (db: PGlite) =>
  (
    (await rows(
      db,
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name NOT LIKE 'directus_%' ORDER BY 1",
    )) as { table_name: string }[]
  ).map((r) => r.table_name);

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the old website crew migration", { timeout: 30_000 }, () => {
  it("drops the old tables and the switch, with Directus's records of them, and keeps website_crew", async () => {
    const db = await before();
    await migrate(db);
    expect(await tables(db)).toEqual(["crew_members", "website_crew", "website_crew_sections"]);
    expect(
      await rows(db, "SELECT column_name FROM information_schema.columns WHERE table_name = 'crew_members'"),
    ).toEqual([{ column_name: "id" }]);
    expect(await rows(db, "SELECT collection FROM directus_collections")).toEqual([{ collection: "website_crew" }]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY 1, 2")).toEqual([
      { collection: "crew_members", field: "website_lists" },
      { collection: "website_crew", field: "crew_member_id" },
      { collection: "website_crew_sections", field: "crew" },
    ]);
    expect(await rows(db, "SELECT many_collection FROM directus_relations")).toEqual([
      { many_collection: "website_crew" },
    ]);
    expect(await rows(db, "SELECT collection FROM directus_permissions")).toEqual([{ collection: "website_crew" }]);
    expect(await rows(db, "SELECT collection FROM directus_presets")).toEqual([]);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await before();
    await migrate(db);
    await migrate(db);
    expect(await tables(db)).toEqual(["crew_members", "website_crew", "website_crew_sections"]);
    await migrate(await PGlite.create());
  });
});
