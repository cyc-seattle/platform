import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0036-drop-team-fields.cjs";

// Programs' and Crew terms' old team fields going, in a real Postgres (PGlite), with Directus's own
// tables cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const columns = async (db: PGlite, table: string) =>
  (
    (await rows(db, `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY 1`)) as {
      column_name: string;
    }[]
  ).map((row) => row.column_name);

async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64));
    CREATE TABLE google_groups (id uuid PRIMARY KEY);
    CREATE TABLE program_groups (id uuid PRIMARY KEY);
    CREATE TABLE race_teams (
      id uuid PRIMARY KEY, program_group_id uuid NOT NULL REFERENCES program_groups (id),
      google_group_id uuid REFERENCES google_groups (id)
    );
    CREATE TABLE programs (
      id uuid PRIMARY KEY, team boolean NOT NULL DEFAULT false, google_group_id uuid REFERENCES google_groups (id),
      program_group_id uuid REFERENCES program_groups (id)
    );
    CREATE TABLE crew_terms (
      id uuid PRIMARY KEY, program_id uuid REFERENCES programs (id), race_team_id uuid REFERENCES race_teams (id)
    );
    INSERT INTO directus_fields (collection, field) VALUES
      ('programs', 'team'), ('programs', 'google_group_id'), ('programs', 'name'), ('crew_terms', 'program_id'),
      ('google_groups', 'programs'), ('google_groups', 'race_teams');
    INSERT INTO directus_relations (many_collection, many_field) VALUES
      ('programs', 'google_group_id'), ('crew_terms', 'program_id'), ('crew_terms', 'race_team_id');

    INSERT INTO google_groups VALUES ('${id(1)}');
    INSERT INTO program_groups VALUES ('${id(2)}');
    INSERT INTO race_teams VALUES ('${id(3)}', '${id(2)}', '${id(1)}');
    INSERT INTO programs VALUES ('${id(4)}', true, '${id(1)}', '${id(2)}'), ('${id(5)}', false, NULL, NULL);
    INSERT INTO crew_terms VALUES ('${id(6)}', '${id(4)}', '${id(3)}');
  `);
  return db;
}

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the drop team fields migration", { timeout: 30_000 }, () => {
  it("drops the old team fields, and Directus's records of them", async () => {
    const db = await database();
    await migrate(db);
    expect(await columns(db, "programs")).toEqual(["id", "program_group_id"]);
    expect(await columns(db, "crew_terms")).toEqual(["id", "race_team_id"]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY 1, 2")).toEqual([
      { collection: "google_groups", field: "race_teams" },
      { collection: "programs", field: "name" },
    ]);
    expect(await rows(db, "SELECT many_collection, many_field FROM directus_relations")).toEqual([
      { many_collection: "crew_terms", many_field: "race_team_id" },
    ]);
  });

  it("stops on a term on a program but on no race team", async () => {
    const db = await database();
    await db.exec(`INSERT INTO crew_terms VALUES ('${id(7)}', '${id(5)}', NULL)`);
    await expect(migrate(db)).rejects.toThrow(/1 crew terms are on a program but on no race team/);
    expect(await columns(db, "programs")).toContain("team");
  });

  it("stops on a team program in no race team's group", async () => {
    const db = await database();
    await db.exec(`UPDATE programs SET team = true WHERE id = '${id(5)}'`);
    await expect(migrate(db)).rejects.toThrow(/1 team programs are in no race team's group/);
  });

  it("stops on a program whose Google Group its race team hasn't", async () => {
    const db = await database();
    await db.exec(`UPDATE race_teams SET google_group_id = NULL`);
    await expect(migrate(db)).rejects.toThrow(/1 programs have a Google Group their race team hasn't/);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await database();
    await migrate(db);
    await migrate(db);
    expect(await columns(db, "programs")).toEqual(["id", "program_group_id"]);
    await migrate(await PGlite.create());
  });
});
