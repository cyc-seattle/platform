import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0044-website-crew.cjs";

// Today's group picks and Our Crew lists becoming rows of website_crew, in a real Postgres (PGlite), with
// Directus's own tables, and Crew's, cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const listed = (db: PGlite) =>
  rows(db, "SELECT crew_member_id, section_id, program_group_id FROM website_crew ORDER BY 1, 2, 3");

// Sections 1-2, positions 11-13, groups 21-22, members 31-36.
async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64),
      one_field varchar(64), junction_field varchar(64)
    );
    CREATE TABLE website_crew_sections (id uuid PRIMARY KEY);
    CREATE TABLE crew_positions (id uuid PRIMARY KEY);
    CREATE TABLE website_crew_sections_positions (id serial PRIMARY KEY, section_id uuid, position_id uuid);
    CREATE TABLE crew_members (id uuid PRIMARY KEY, on_website boolean NOT NULL DEFAULT false);
    CREATE TABLE crew_terms (
      id serial PRIMARY KEY, crew_member_id uuid REFERENCES crew_members (id), position_id uuid, starts_on date,
      ends_on date
    );
    CREATE TABLE program_groups (id uuid PRIMARY KEY);
    CREATE TABLE website_program_group_crew (id uuid PRIMARY KEY, program_group_id uuid, crew_member_id uuid);
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field, junction_field) VALUES
      ('website_program_group_crew', 'program_group_id', 'program_groups', 'website_crew', 'crew_member_id'),
      ('website_program_group_crew', 'crew_member_id', 'crew_members', NULL, 'program_group_id');

    INSERT INTO website_crew_sections VALUES ('${id(1)}'), ('${id(2)}');
    INSERT INTO crew_positions VALUES ('${id(11)}'), ('${id(12)}'), ('${id(13)}');
    INSERT INTO website_crew_sections_positions (section_id, position_id) VALUES
      ('${id(1)}', '${id(11)}'), ('${id(1)}', '${id(12)}'), ('${id(2)}', '${id(13)}');
    INSERT INTO program_groups VALUES ('${id(21)}'), ('${id(22)}');
    INSERT INTO crew_members VALUES
      ('${id(31)}', true), ('${id(32)}', true), ('${id(33)}', false), ('${id(34)}', true), ('${id(35)}', true),
      ('${id(36)}', true);
    INSERT INTO crew_terms (crew_member_id, position_id, starts_on, ends_on) VALUES
      -- In both of list 1's positions, and in list 2's.
      ('${id(31)}', '${id(11)}', NULL, NULL),
      ('${id(31)}', '${id(12)}', current_date - 30, current_date + 30),
      ('${id(31)}', '${id(13)}', NULL, NULL),
      -- Starts later.
      ('${id(32)}', '${id(12)}', current_date + 30, NULL),
      -- Off the website.
      ('${id(33)}', '${id(11)}', NULL, NULL),
      -- Ended.
      ('${id(34)}', '${id(11)}', current_date - 60, current_date - 1),
      -- Ends today.
      ('${id(35)}', '${id(13)}', NULL, current_date);
    INSERT INTO website_program_group_crew VALUES
      ('${id(51)}', '${id(21)}', '${id(31)}'),
      ('${id(52)}', '${id(21)}', '${id(33)}'),
      ('${id(53)}', '${id(22)}', '${id(36)}'),
      ('${id(54)}', '${id(22)}', '${id(36)}');
  `);
  return db;
}

const expected = [
  { crew_member_id: id(31), section_id: id(1), program_group_id: null },
  { crew_member_id: id(31), section_id: id(2), program_group_id: null },
  { crew_member_id: id(31), section_id: null, program_group_id: id(21) },
  { crew_member_id: id(32), section_id: id(1), program_group_id: null },
  { crew_member_id: id(35), section_id: id(2), program_group_id: null },
  { crew_member_id: id(36), section_id: null, program_group_id: id(22) },
];

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the website crew migration", { timeout: 30_000 }, () => {
  it("puts the crew on the website, once each, on their groups and on the lists of the positions they hold or will", async () => {
    const db = await database();
    await migrate(db);
    expect(await listed(db)).toEqual(expected);
  });

  it("records the table, and moves a group's Crew list to it", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT collection FROM directus_collections")).toEqual([{ collection: "website_crew" }]);
    expect(await rows(db, "SELECT collection, field, special FROM directus_fields ORDER BY 1, 2")).toEqual([
      { collection: "website_crew", field: "crew_member_id", special: "m2o" },
      { collection: "website_crew", field: "id", special: "uuid" },
      { collection: "website_crew", field: "program_group_id", special: "m2o" },
      { collection: "website_crew", field: "section_id", special: "m2o" },
    ]);
    expect(
      await rows(
        db,
        "SELECT many_collection, many_field, one_collection, one_field, junction_field FROM directus_relations ORDER BY 1, 2",
      ),
    ).toEqual([
      {
        many_collection: "website_crew",
        many_field: "crew_member_id",
        one_collection: "crew_members",
        one_field: "website_lists",
        junction_field: null,
      },
      {
        many_collection: "website_crew",
        many_field: "program_group_id",
        one_collection: "program_groups",
        one_field: "website_crew",
        junction_field: null,
      },
      {
        many_collection: "website_crew",
        many_field: "section_id",
        one_collection: "website_crew_sections",
        one_field: "crew",
        junction_field: null,
      },
      {
        many_collection: "website_program_group_crew",
        many_field: "crew_member_id",
        one_collection: "crew_members",
        one_field: null,
        junction_field: null,
      },
      {
        many_collection: "website_program_group_crew",
        many_field: "program_group_id",
        one_collection: "program_groups",
        one_field: null,
        junction_field: null,
      },
    ]);
  });

  it("keeps each row on one list, and a crew member on a list once", async () => {
    const db = await database();
    await migrate(db);
    await expect(
      db.exec(`INSERT INTO website_crew (id, crew_member_id) VALUES ('${id(61)}', '${id(32)}')`),
    ).rejects.toThrow(/website_crew_one_list/);
    await expect(
      db.exec(
        `INSERT INTO website_crew (id, crew_member_id, section_id, program_group_id)
          VALUES ('${id(62)}', '${id(32)}', '${id(2)}', '${id(22)}')`,
      ),
    ).rejects.toThrow(/website_crew_one_list/);
    await expect(
      db.exec(
        `INSERT INTO website_crew (id, crew_member_id, section_id) VALUES ('${id(63)}', '${id(31)}', '${id(1)}')`,
      ),
    ).rejects.toThrow(/website_crew_section_unique/);
    await expect(
      db.exec(
        `INSERT INTO website_crew (id, crew_member_id, program_group_id) VALUES ('${id(64)}', '${id(31)}', '${id(21)}')`,
      ),
    ).rejects.toThrow(/website_crew_program_group_unique/);
  });

  it("copies into the table when the schema apply has already made it", async () => {
    const db = await database();
    await db.exec(`
      CREATE TABLE website_crew (id uuid PRIMARY KEY, crew_member_id uuid NOT NULL, section_id uuid, program_group_id uuid);
      INSERT INTO website_crew VALUES ('${id(71)}', '${id(31)}', '${id(1)}', NULL);
    `);
    await migrate(db);
    expect(await listed(db)).toEqual(expected);
    expect(await rows(db, "SELECT collection FROM directus_collections")).toEqual([]);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await database();
    await migrate(db);
    await db.exec(`DELETE FROM website_crew WHERE crew_member_id = '${id(36)}'`);
    await migrate(db);
    expect(await listed(db)).toHaveLength(5);
    await migrate(await PGlite.create());
  });
});
