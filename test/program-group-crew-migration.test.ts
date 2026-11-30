import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0037-program-group-crew.cjs";

// Each program group's crew list becoming the crew picked on it, in a real Postgres (PGlite), with
// Directus's own tables, and Crew's, cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const columns = async (db: PGlite, table: string) =>
  (
    (await rows(db, `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY 1`)) as {
      column_name: string;
    }[]
  ).map((row) => row.column_name);
const picked = (db: PGlite) =>
  rows(db, "SELECT program_group_id, crew_member_id FROM website_program_group_crew ORDER BY 1, 2");

// Sections 1-2, positions 11-13, groups 21-23, members 31-35.
async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64),
      one_field varchar(64)
    );
    CREATE TABLE website_crew_sections (id uuid PRIMARY KEY);
    CREATE TABLE crew_positions (id uuid PRIMARY KEY);
    CREATE TABLE website_crew_sections_positions (id serial PRIMARY KEY, section_id uuid, position_id uuid);
    CREATE TABLE crew_members (id uuid PRIMARY KEY, on_website boolean NOT NULL DEFAULT false);
    CREATE TABLE crew_terms (
      id serial PRIMARY KEY, crew_member_id uuid REFERENCES crew_members (id), position_id uuid, starts_on date,
      ends_on date
    );
    CREATE TABLE program_groups (
      id uuid PRIMARY KEY,
      website_crew_section_id uuid CONSTRAINT program_groups_website_crew_section_id_foreign
        REFERENCES website_crew_sections (id) ON DELETE SET NULL
    );
    CREATE TABLE programs (
      id uuid PRIMARY KEY,
      website_crew_section_id uuid CONSTRAINT programs_website_crew_section_id_foreign
        REFERENCES website_crew_sections (id) ON DELETE SET NULL
    );
    INSERT INTO directus_fields (collection, field) VALUES
      ('program_groups', 'website_crew_section_id'), ('programs', 'website_crew_section_id'),
      ('program_groups', 'website_slug');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('program_groups', 'website_crew_section_id', 'website_crew_sections'),
      ('programs', 'website_crew_section_id', 'website_crew_sections'),
      ('website_crew_sections_positions', 'section_id', 'website_crew_sections');

    INSERT INTO website_crew_sections VALUES ('${id(1)}'), ('${id(2)}');
    INSERT INTO crew_positions VALUES ('${id(11)}'), ('${id(12)}'), ('${id(13)}');
    INSERT INTO website_crew_sections_positions (section_id, position_id) VALUES
      ('${id(1)}', '${id(11)}'), ('${id(1)}', '${id(12)}'), ('${id(2)}', '${id(13)}');
    INSERT INTO program_groups VALUES ('${id(21)}', '${id(1)}'), ('${id(22)}', '${id(2)}'), ('${id(23)}', NULL);
    INSERT INTO programs VALUES ('${id(41)}', NULL);
    INSERT INTO crew_members VALUES
      ('${id(31)}', true), ('${id(32)}', true), ('${id(33)}', false), ('${id(34)}', true), ('${id(35)}', true);
    INSERT INTO crew_terms (crew_member_id, position_id, starts_on, ends_on) VALUES
      -- In both of section 1's positions.
      ('${id(31)}', '${id(11)}', NULL, NULL),
      ('${id(31)}', '${id(12)}', current_date - 30, current_date + 30),
      ('${id(32)}', '${id(12)}', current_date - 30, NULL),
      -- Off the website.
      ('${id(33)}', '${id(11)}', NULL, NULL),
      -- Ended, and not started.
      ('${id(34)}', '${id(11)}', current_date - 60, current_date - 1),
      ('${id(34)}', '${id(13)}', current_date + 1, NULL),
      ('${id(35)}', '${id(13)}', NULL, current_date + 1);
  `);
  return db;
}

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the program group crew migration", { timeout: 30_000 }, () => {
  it("picks, once each, the crew on the website who hold one of a group's list's positions today", async () => {
    const db = await database();
    await migrate(db);
    expect(await picked(db)).toEqual([
      { program_group_id: id(21), crew_member_id: id(31) },
      { program_group_id: id(21), crew_member_id: id(32) },
      { program_group_id: id(22), crew_member_id: id(35) },
    ]);
  });

  it("drops the crew list fields, and Directus's records of them, and records the new junction", async () => {
    const db = await database();
    await migrate(db);
    expect(await columns(db, "program_groups")).toEqual(["id"]);
    expect(await columns(db, "programs")).toEqual(["id"]);
    expect(await columns(db, "website_program_group_crew")).toEqual(["crew_member_id", "id", "program_group_id"]);
    expect(await rows(db, "SELECT collection, field, special FROM directus_fields ORDER BY 1, 2")).toEqual([
      { collection: "program_groups", field: "website_slug", special: null },
      { collection: "website_program_group_crew", field: "crew_member_id", special: "m2o" },
      { collection: "website_program_group_crew", field: "id", special: "uuid" },
      { collection: "website_program_group_crew", field: "program_group_id", special: "m2o" },
    ]);
    expect(
      await rows(
        db,
        "SELECT many_collection, many_field, one_collection, one_field FROM directus_relations ORDER BY 1, 2",
      ),
    ).toEqual([
      {
        many_collection: "website_crew_sections_positions",
        many_field: "section_id",
        one_collection: "website_crew_sections",
        one_field: null,
      },
      {
        many_collection: "website_program_group_crew",
        many_field: "crew_member_id",
        one_collection: "crew_members",
        one_field: null,
      },
      {
        many_collection: "website_program_group_crew",
        many_field: "program_group_id",
        one_collection: "program_groups",
        one_field: "website_crew",
      },
    ]);
  });

  it("copies into the junction when the schema apply has already made it", async () => {
    const db = await database();
    await db.exec(`
      CREATE TABLE website_program_group_crew (id uuid PRIMARY KEY, program_group_id uuid, crew_member_id uuid);
      INSERT INTO website_program_group_crew VALUES ('${id(51)}', '${id(21)}', '${id(31)}');
    `);
    await migrate(db);
    expect(await picked(db)).toEqual([
      { program_group_id: id(21), crew_member_id: id(31) },
      { program_group_id: id(21), crew_member_id: id(32) },
      { program_group_id: id(22), crew_member_id: id(35) },
    ]);
    expect(await rows(db, "SELECT collection FROM directus_collections")).toEqual([]);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await database();
    await migrate(db);
    await migrate(db);
    expect(await picked(db)).toHaveLength(3);
    await migrate(await PGlite.create());
  });
});
