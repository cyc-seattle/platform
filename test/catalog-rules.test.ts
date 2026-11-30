import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { databaseError, installCatalogRules } from "../stacks/backend/catalog-rules.cjs";

// The catalog's rules, which the catalog-rules hook installs once the schema apply has made the tables
// (cyc-seattle/platform#395), in a real Postgres (PGlite).

const install = (db: PGlite) =>
  db.transaction((tx) =>
    installCatalogRules({
      query: async (sql) => (await tx.query<Record<string, unknown>>(sql)).rows,
      exec: (sql) => tx.exec(sql),
    }),
  );

const FORM = "00000000-0000-0000-0000-00000000000f";
const WEEK1 = "00000000-0000-0000-0000-000000000001";
const PLANNED = "00000000-0000-0000-0000-000000000002";

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE clubspot_classes (id varchar PRIMARY KEY);
    CREATE TABLE clubspot_sessions (id varchar PRIMARY KEY, camp_id varchar, name varchar, start_date date,
      end_date date);
    CREATE TABLE registration_forms (id uuid PRIMARY KEY, clubspot_camp_id varchar);
    CREATE TABLE sessions (id uuid PRIMARY KEY, name varchar NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL,
      registration_form_id uuid REFERENCES registration_forms (id),
      clubspot_session_id varchar UNIQUE REFERENCES clubspot_sessions (id) ON DELETE SET NULL);
    CREATE TABLE offerings (id integer PRIMARY KEY, name varchar, starts_on date, ends_on date,
      clubspot_class_id varchar REFERENCES clubspot_classes (id) ON DELETE SET NULL,
      clubspot_session_id varchar REFERENCES clubspot_sessions (id) ON DELETE SET NULL,
      session_id uuid REFERENCES sessions (id));
    INSERT INTO clubspot_classes VALUES ('guppies'), ('k-pod'), ('teen'), ('opti');
    INSERT INTO clubspot_sessions VALUES ('w1', 'camp', 'June 22 - June 26', '2026-06-22', '2026-06-26'),
      ('w2', 'camp', 'June 29 - July 3', '2026-06-29', '2026-07-03'), ('w3', 'camp', NULL, NULL, NULL);
    INSERT INTO registration_forms VALUES ('${FORM}', 'camp');
    INSERT INTO sessions VALUES ('${WEEK1}', 'Week 1', '2026-06-22', '2026-06-26', '${FORM}', 'w1');
    INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id, session_id) VALUES
      (1, 'guppies', 'w1', '${WEEK1}'), (2, 'k-pod', 'w2', NULL), (3, NULL, NULL, NULL);
  `);
  return db;
}

const links = async (db: PGlite) =>
  (await db.query("SELECT id, clubspot_class_id, clubspot_session_id FROM offerings ORDER BY id")).rows;

describe("the catalog's rules", { timeout: 30_000 }, () => {
  it("wait for the tables, then install once", async () => {
    const empty = await PGlite.create();
    expect(await install(empty)).toEqual({
      missing: ["offerings", "clubspot_sessions", "clubspot_classes", "sessions"],
      installed: [],
    });
    const db = await before();
    expect((await install(db)).installed).toEqual([
      "cyc_unlink_session_offerings",
      "cyc_unlink_class_offerings",
      "cyc_offering_session",
      "offerings_class_with_session",
      "offerings_clubspot_class_session_unique",
    ]);
    expect(await install(db)).toEqual({ missing: [], installed: [] });
  });

  it("keep an offering's class and session together, and one offering to each", async () => {
    const db = await before();
    await install(db);
    await expect(db.exec("UPDATE offerings SET clubspot_session_id = NULL WHERE id = 1")).rejects.toThrow(
      "offerings_class_with_session",
    );
    await expect(
      db.exec("INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id) VALUES (4, 'guppies', 'w1')"),
    ).rejects.toThrow("offerings_clubspot_class_session_unique");
  });

  it("unlink an offering from both when Clubspot deletes its class or its session", async () => {
    const db = await before();
    await install(db);
    await db.exec("DELETE FROM clubspot_classes WHERE id = 'guppies'");
    await db.exec("DELETE FROM clubspot_sessions WHERE id = 'w2'");
    expect(await links(db)).toEqual([
      { id: 1, clubspot_class_id: null, clubspot_session_id: null },
      { id: 2, clubspot_class_id: null, clubspot_session_id: null },
      { id: 3, clubspot_class_id: null, clubspot_session_id: null },
    ]);
  });

  it("keep an offering's Clubspot session and its catalog session in step", async () => {
    const db = await before();
    await install(db);
    const linksOf = async (id: number) =>
      (await db.query(`SELECT session_id, clubspot_class_id, clubspot_session_id FROM offerings WHERE id = ${id}`))
        .rows[0];
    // Linked the old way, to a Clubspot session that has a catalog session.
    await db.exec("INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id) VALUES (4, 'teen', 'w1')");
    expect(await linksOf(4)).toEqual({ session_id: WEEK1, clubspot_class_id: "teen", clubspot_session_id: "w1" });
    // To one that has none yet: it waits for clubspot-sync to make it, and makes nothing itself.
    await db.exec("UPDATE offerings SET clubspot_session_id = 'w2' WHERE id = 4");
    expect(await linksOf(4)).toEqual({ session_id: WEEK1, clubspot_class_id: "teen", clubspot_session_id: "w2" });
    expect(await db.query("SELECT id FROM sessions")).toMatchObject({ rows: [{ id: WEEK1 }] });
    // Given a catalog session the new way, one with a class takes the session's Clubspot session.
    await db.exec(`UPDATE offerings SET session_id = '${WEEK1}' WHERE id = 2`);
    expect(await linksOf(2)).toEqual({ session_id: WEEK1, clubspot_class_id: "k-pod", clubspot_session_id: "w1" });
    await db.exec(`INSERT INTO offerings (id, clubspot_class_id, session_id) VALUES (5, 'opti', '${WEEK1}')`);
    expect(await linksOf(5)).toEqual({ session_id: WEEK1, clubspot_class_id: "opti", clubspot_session_id: "w1" });
    // One with no class, such as a plan's, stays unlinked from Clubspot.
    await db.exec(`INSERT INTO offerings (id, session_id) VALUES (6, '${WEEK1}')`);
    await db.exec(`UPDATE offerings SET session_id = '${WEEK1}' WHERE id = 3`);
    for (const id of [3, 6])
      expect(await linksOf(id)).toEqual({ session_id: WEEK1, clubspot_class_id: null, clubspot_session_id: null });
    // Moved to a session with no Clubspot session, it's unlinked from Clubspot, freeing its class and session.
    await db.exec(
      `INSERT INTO sessions VALUES ('${PLANNED}', 'Weekends, May', '2026-05-01', '2026-05-31', NULL, NULL)`,
    );
    await db.exec(`UPDATE offerings SET session_id = '${PLANNED}' WHERE id = 5`);
    expect(await linksOf(5)).toEqual({ session_id: PLANNED, clubspot_class_id: null, clubspot_session_id: null });
    // Made with a class in a session with no Clubspot session, it's refused, so staff don't lose the class unseen.
    await expect(
      db.exec(`INSERT INTO offerings (id, clubspot_class_id, session_id) VALUES (8, 'teen', '${PLANNED}')`),
    ).rejects.toThrow("isn't linked to Clubspot");
    await db.exec(`INSERT INTO offerings (id, clubspot_class_id, session_id) VALUES (7, 'opti', '${WEEK1}')`);
    // Unlinked from Clubspot, it stays in its catalog session.
    await db.exec("UPDATE offerings SET clubspot_class_id = NULL, clubspot_session_id = NULL WHERE id = 7");
    expect(await linksOf(7)).toEqual({ session_id: WEEK1, clubspot_class_id: null, clubspot_session_id: null });
  });
});

describe("databaseError", () => {
  it("answers the trigger's refusal with its message, and leaves other errors alone", () => {
    expect(databaseError({ code: "CY002" })).toMatchObject({
      status: 400,
      message: expect.stringContaining("isn't linked to Clubspot"),
    });
    const other = { code: "23505" };
    expect(databaseError(other)).toBe(other);
  });
});
