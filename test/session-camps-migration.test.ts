import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0041-session-camps.cjs";

// A session's Clubspot camp replaces its registration form (cyc-seattle/platform#430, step 9), in a real Postgres
// (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SUMMER, WINTER, UNLINKED] = [id(1), id(2), id(3)];
const [WEEK1, WINTER1, PLANNED, NO_FORM, LINKED_NO_FORM] = [id(11), id(12), id(13), id(14), id(15)];

async function before(sessions: string) {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64), special varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64), one_field varchar(64));
    CREATE TABLE clubspot_camps (id varchar(255) PRIMARY KEY);
    CREATE TABLE clubspot_sessions (id varchar(255) PRIMARY KEY,
      camp_id varchar(255) NOT NULL REFERENCES clubspot_camps (id) ON DELETE CASCADE);
    CREATE TABLE registration_forms (id uuid PRIMARY KEY,
      clubspot_camp_id varchar(255) REFERENCES clubspot_camps (id) ON DELETE SET NULL);
    CREATE TABLE sessions (id uuid PRIMARY KEY, registration_form_id uuid REFERENCES registration_forms (id),
      clubspot_session_id varchar(255) UNIQUE REFERENCES clubspot_sessions (id) ON DELETE SET NULL);
    INSERT INTO clubspot_camps VALUES ('summer'), ('winter');
    INSERT INTO clubspot_sessions VALUES ('w1', 'summer'), ('x1', 'winter');
    INSERT INTO registration_forms VALUES ('${SUMMER}', 'summer'), ('${WINTER}', 'winter'), ('${UNLINKED}', NULL);
    ${sessions}
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the session camps migration", { timeout: 30_000 }, () => {
  it("gives each session its Clubspot session's camp, else its form's", async () => {
    const db = await before(`INSERT INTO sessions VALUES
      ('${WEEK1}', '${SUMMER}', 'w1'),
      ('${WINTER1}', '${UNLINKED}', 'x1'),
      ('${PLANNED}', '${WINTER}', NULL),
      ('${NO_FORM}', NULL, NULL),
      ('${LINKED_NO_FORM}', NULL, NULL);`);
    await migrate(db);
    expect(await rows(db, "SELECT id, clubspot_camp_id FROM sessions ORDER BY id")).toEqual([
      { id: WEEK1, clubspot_camp_id: "summer" },
      { id: WINTER1, clubspot_camp_id: "winter" },
      { id: PLANNED, clubspot_camp_id: "winter" },
      { id: NO_FORM, clubspot_camp_id: null },
      { id: LINKED_NO_FORM, clubspot_camp_id: null },
    ]);
    expect(await rows(db, "SELECT collection, field, special FROM directus_fields")).toEqual([
      { collection: "sessions", field: "clubspot_camp_id", special: "m2o" },
    ]);
    expect(
      await rows(db, "SELECT many_collection, many_field, one_collection, one_field FROM directus_relations"),
    ).toEqual([
      {
        many_collection: "sessions",
        many_field: "clubspot_camp_id",
        one_collection: "clubspot_camps",
        one_field: null,
      },
    ]);
    // Again, as at the next start: nothing changes.
    await migrate(db);
    expect(await rows(db, "SELECT count(*)::int AS n FROM directus_fields")).toEqual([{ n: 1 }]);
    await expect(db.exec(`UPDATE sessions SET clubspot_camp_id = 'nowhere' WHERE id = '${NO_FORM}'`)).rejects.toThrow();
    await db.exec("DELETE FROM clubspot_camps WHERE id = 'winter'");
    expect(await rows(db, `SELECT clubspot_camp_id FROM sessions WHERE id = '${PLANNED}'`)).toEqual([
      { clubspot_camp_id: null },
    ]);
  });

  it("takes a linked session's camp when its form has none", async () => {
    const db = await before(`INSERT INTO sessions VALUES ('${LINKED_NO_FORM}', NULL, 'x1');`);
    await migrate(db);
    expect(await rows(db, "SELECT clubspot_camp_id FROM sessions")).toEqual([{ clubspot_camp_id: "winter" }]);
  });

  it("stops on a session whose Clubspot session is in another camp than its form's", async () => {
    const db = await before(`INSERT INTO sessions VALUES ('${WEEK1}', '${WINTER}', 'w1');`);
    await expect(migrate(db)).rejects.toThrow("1 sessions have a Clubspot session in another camp");
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
  });
});
