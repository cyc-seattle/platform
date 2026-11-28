import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0034-race-teams.cjs";

// Team programs becoming race teams, in a real Postgres (PGlite), with Directus's own tables cut down
// to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const email = (name: string) => `${name}@cyccommunitysailing.org`;

async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64),
      one_field varchar(64)
    );
    CREATE TABLE google_groups (id uuid PRIMARY KEY, email varchar(255) NOT NULL);
    CREATE TABLE programs (
      id uuid PRIMARY KEY, name varchar(255) NOT NULL, team boolean NOT NULL DEFAULT false,
      google_group_id uuid REFERENCES google_groups (id)
    );
    CREATE TABLE crew_terms (id uuid PRIMARY KEY, program_id uuid REFERENCES programs (id));

    INSERT INTO google_groups VALUES
      ('${id(1)}', '${email("optis")}'), ('${id(2)}', '${email("doublehanded")}'), ('${id(3)}', '${email("j-pod")}'),
      ('${id(4)}', '${email("K-Pod")}'), ('${id(5)}', '${email("ilcas")}'), ('${id(6)}', '${email("other")}');
    INSERT INTO programs VALUES
      ('${id(11)}', 'Opti Race Team', true, '${id(1)}'),
      ('${id(12)}', 'Opti Development Race Team', true, '${id(1)}'),
      ('${id(13)}', 'J Pod', true, '${id(3)}'),
      ('${id(14)}', 'K Pod', true, '${id(4)}'),
      ('${id(15)}', 'Youth Beginner', false, NULL),
      ('${id(16)}', 'Moth Team', true, '${id(6)}'),
      ('${id(17)}', 'Kite Team', true, NULL);
    INSERT INTO crew_terms VALUES ('${id(21)}', '${id(13)}'), ('${id(22)}', '${id(14)}'), ('${id(23)}', NULL);
  `);
  return db;
}

const teams = (db: PGlite) =>
  rows(
    db,
    `SELECT g.name, g.kind, g.sort, parent_group.name AS parent, gg.email AS google_group
      FROM race_teams t JOIN program_groups g ON g.id = t.program_group_id
      LEFT JOIN program_groups parent_group ON parent_group.id = g.parent_id
      LEFT JOIN google_groups gg ON gg.id = t.google_group_id
      ORDER BY g.name`,
  );

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the race teams migration", { timeout: 30_000 }, () => {
  it("makes a race team for each team's Google Group, with the pods under Doublehanded", async () => {
    const db = await database();
    await migrate(db);
    expect(await teams(db)).toEqual([
      { name: "Doublehanded Race Team", kind: "race_team", sort: 2, parent: null, google_group: email("doublehanded") },
      { name: "J Pod", kind: "race_team", sort: 1, parent: "Doublehanded Race Team", google_group: email("j-pod") },
      { name: "K Pod", kind: "race_team", sort: 2, parent: "Doublehanded Race Team", google_group: email("K-Pod") },
      { name: "Kite Team", kind: "race_team", sort: null, parent: null, google_group: null },
      { name: "Moth Team", kind: "race_team", sort: null, parent: null, google_group: email("other") },
      { name: "Opti Race Team", kind: "race_team", sort: 1, parent: null, google_group: email("optis") },
    ]);
  });

  it("puts each team program in its team's group, and no other program in one", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT p.name, g.name AS group FROM programs p LEFT JOIN program_groups g ON g.id = p.program_group_id
          ORDER BY p.name`,
      ),
    ).toEqual([
      { name: "J Pod", group: "J Pod" },
      { name: "K Pod", group: "K Pod" },
      { name: "Kite Team", group: "Kite Team" },
      { name: "Moth Team", group: "Moth Team" },
      { name: "Opti Development Race Team", group: "Opti Race Team" },
      { name: "Opti Race Team", group: "Opti Race Team" },
      { name: "Youth Beginner", group: null },
    ]);
  });

  it("moves each crew term on a team program to its team, and keeps the old fields", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT c.id, g.name AS team, c.program_id FROM crew_terms c
          LEFT JOIN race_teams t ON t.id = c.race_team_id LEFT JOIN program_groups g ON g.id = t.program_group_id
          ORDER BY c.id`,
      ),
    ).toEqual([
      { id: id(21), team: "J Pod", program_id: id(13) },
      { id: id(22), team: "K Pod", program_id: id(14) },
      { id: id(23), team: null, program_id: null },
    ]);
    expect(
      await rows(db, "SELECT count(*)::int AS n FROM programs WHERE team AND google_group_id IS NOT NULL"),
    ).toEqual([{ n: 5 }]);
  });

  it("blocks deleting a group that's a race team, or a team with a crew term", async () => {
    const db = await database();
    await migrate(db);
    await expect(db.exec("DELETE FROM program_groups WHERE name = 'J Pod'")).rejects.toThrow(/foreign key/);
    await expect(
      db.exec(`DELETE FROM race_teams WHERE id = (SELECT race_team_id FROM crew_terms WHERE id = '${id(21)}')`),
    ).rejects.toThrow(/foreign key/);
  });

  it("records the collections, fields and links it makes for Directus", async () => {
    const db = await database();
    await migrate(db);
    expect(await rows(db, "SELECT collection FROM directus_collections ORDER BY 1")).toEqual([
      { collection: "program_groups" },
      { collection: "race_teams" },
    ]);
    expect(
      await rows(
        db,
        "SELECT many_collection, many_field, one_collection, one_field FROM directus_relations ORDER BY 1, 2",
      ),
    ).toEqual([
      {
        many_collection: "crew_terms",
        many_field: "race_team_id",
        one_collection: "race_teams",
        one_field: "crew_terms",
      },
      {
        many_collection: "program_groups",
        many_field: "parent_id",
        one_collection: "program_groups",
        one_field: "children",
      },
      {
        many_collection: "programs",
        many_field: "program_group_id",
        one_collection: "program_groups",
        one_field: "programs",
      },
      {
        many_collection: "race_teams",
        many_field: "google_group_id",
        one_collection: "google_groups",
        one_field: "race_teams",
      },
      {
        many_collection: "race_teams",
        many_field: "program_group_id",
        one_collection: "program_groups",
        one_field: "race_teams",
      },
    ]);
  });

  it("stops on a crew term on a program that isn't a team", async () => {
    const db = await database();
    await db.exec(`INSERT INTO crew_terms VALUES ('${id(24)}', '${id(15)}')`);
    await expect(migrate(db)).rejects.toThrow(/1 crew terms are on a program that isn't a team/);
    expect(await rows(db, "SELECT to_regclass('program_groups') AS t")).toEqual([{ t: null }]);
  });

  it("stops on a program that isn't a team with a Google Group", async () => {
    const db = await database();
    await db.exec(`UPDATE programs SET google_group_id = '${id(6)}' WHERE id = '${id(15)}'`);
    await expect(migrate(db)).rejects.toThrow(/1 programs that aren't teams have a Google Group/);
    expect(await rows(db, "SELECT to_regclass('program_groups') AS t")).toEqual([{ t: null }]);
  });

  it("does nothing when run again", async () => {
    const db = await database();
    await migrate(db);
    const before = await teams(db);
    await migrate(db);
    expect(await teams(db)).toEqual(before);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, "SELECT to_regclass('program_groups') AS t")).toEqual([{ t: null }]);
  });
});
