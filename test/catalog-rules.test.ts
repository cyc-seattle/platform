import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { databaseError, installCatalogRules } from "../stacks/backend/catalog-rules.cjs";

// The catalog's rules, which the catalog-rules hook installs once the schema apply has made the tables
// (cyc-seattle/platform#395, #430), in a real Postgres (PGlite).

const install = (db: PGlite) =>
  db.transaction((tx) =>
    installCatalogRules({
      query: async (sql) => (await tx.query<Record<string, unknown>>(sql)).rows,
      exec: (sql) => tx.exec(sql),
    }),
  );

const WEEK1 = "00000000-0000-0000-0000-000000000001";
const WEEK2 = "00000000-0000-0000-0000-000000000002";
const PLANNED = "00000000-0000-0000-0000-000000000003";
const id10 = "00000000-0000-0000-0000-000000000010";

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE clubspot_classes (id varchar PRIMARY KEY);
    CREATE TABLE clubspot_camps (id varchar PRIMARY KEY);
    CREATE TABLE clubspot_sessions (id varchar PRIMARY KEY,
      camp_id varchar NOT NULL REFERENCES clubspot_camps (id) ON DELETE CASCADE);
    CREATE TABLE registration_forms (id varchar PRIMARY KEY,
      clubspot_camp_id varchar REFERENCES clubspot_camps (id) ON DELETE SET NULL);
    CREATE TABLE sessions (id uuid PRIMARY KEY, name varchar NOT NULL,
      clubspot_session_id varchar UNIQUE REFERENCES clubspot_sessions (id) ON DELETE SET NULL,
      clubspot_camp_id varchar REFERENCES clubspot_camps (id) ON DELETE SET NULL,
      registration_form_id varchar REFERENCES registration_forms (id));
    CREATE TABLE offerings (id integer PRIMARY KEY,
      clubspot_class_id varchar REFERENCES clubspot_classes (id) ON DELETE SET NULL,
      session_id uuid NOT NULL REFERENCES sessions (id));
    INSERT INTO clubspot_classes VALUES ('guppies'), ('opti');
    INSERT INTO clubspot_camps VALUES ('summer'), ('winter');
    INSERT INTO clubspot_sessions VALUES ('w1', 'summer'), ('w2', 'summer');
    INSERT INTO registration_forms VALUES ('summer-form', 'summer'), ('no-camp-form', NULL);
    INSERT INTO sessions VALUES ('${WEEK1}', 'Week 1', 'w1', 'summer'), ('${WEEK2}', 'Week 2', 'w2', 'summer'),
      ('${PLANNED}', 'Week 3', NULL, NULL);
    INSERT INTO offerings VALUES (1, 'guppies', '${WEEK1}'), (2, 'opti', '${WEEK1}'), (3, 'guppies', '${WEEK2}');
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the catalog's rules", { timeout: 30_000 }, () => {
  it("wait until the tables have the columns they read", async () => {
    const db = await PGlite.create();
    await db.exec("CREATE TABLE offerings (id integer PRIMARY KEY)");
    expect(await install(db)).toEqual({
      missing: [
        "offerings",
        "clubspot_sessions",
        "clubspot_classes",
        "sessions",
        "clubspot_camps",
        "registration_forms",
      ],
      installed: [],
    });
  });

  it("give one Clubspot class in one session one offering", async () => {
    const db = await before();
    expect((await install(db)).installed).toContain("offerings_clubspot_class_in_session_unique");
    await expect(db.exec(`INSERT INTO offerings VALUES (4, 'guppies', '${WEEK1}')`)).rejects.toThrow();
    // Offerings with no class don't clash.
    await db.exec(`INSERT INTO offerings VALUES (5, NULL, '${WEEK1}'), (6, NULL, '${WEEK1}')`);
  });

  it("unlink an offering from its class when the class, or its session's Clubspot session, is deleted", async () => {
    const db = await before();
    await install(db);
    await db.exec("DELETE FROM clubspot_sessions WHERE id = 'w1'");
    await db.exec("DELETE FROM clubspot_classes WHERE id = 'guppies'");
    expect(await rows(db, "SELECT id, clubspot_class_id, session_id FROM offerings ORDER BY id")).toEqual([
      { id: 1, clubspot_class_id: null, session_id: WEEK1 },
      { id: 2, clubspot_class_id: null, session_id: WEEK1 },
      { id: 3, clubspot_class_id: null, session_id: WEEK2 },
    ]);
  });

  it("refuse a Clubspot class on an offering whose session isn't linked to Clubspot", async () => {
    const db = await before();
    await install(db);
    const refused = db.exec(`INSERT INTO offerings VALUES (4, 'opti', '${PLANNED}')`);
    await expect(refused).rejects.toMatchObject({ code: "CY002" });
    await expect(db.exec(`UPDATE offerings SET session_id = '${PLANNED}' WHERE id = 1`)).rejects.toMatchObject({
      code: "CY002",
    });
    // With no class, it can be in any session.
    await db.exec(`INSERT INTO offerings VALUES (4, NULL, '${PLANNED}')`);
    await db.exec(`UPDATE offerings SET clubspot_class_id = NULL, session_id = '${PLANNED}' WHERE id = 1`);
  });

  it("keep a session linked to a Clubspot session in that session's camp", async () => {
    const db = await before();
    await db.exec("INSERT INTO clubspot_sessions VALUES ('x1', 'winter')");
    await install(db);
    // Linking a session with no camp gives it the Clubspot session's.
    await db.exec(`UPDATE sessions SET clubspot_session_id = 'x1' WHERE id = '${PLANNED}'`);
    expect(await rows(db, `SELECT clubspot_camp_id FROM sessions WHERE id = '${PLANNED}'`)).toEqual([
      { clubspot_camp_id: "winter" },
    ]);
    await expect(
      db.exec(`UPDATE sessions SET clubspot_camp_id = 'summer' WHERE id = '${PLANNED}'`),
    ).rejects.toMatchObject({ code: "CY003" });
    await expect(
      db.exec(`UPDATE sessions SET clubspot_session_id = 'w1', clubspot_camp_id = 'winter' WHERE id = '${WEEK1}'`),
    ).rejects.toMatchObject({ code: "CY003" });
    // Unlinked, a session can be in any camp, or none.
    await db.exec(
      `UPDATE sessions SET clubspot_session_id = NULL, clubspot_camp_id = 'summer' WHERE id = '${PLANNED}'`,
    );
    await db.exec(`UPDATE sessions SET clubspot_camp_id = NULL WHERE id = '${PLANNED}'`);
    // A Clubspot session moved to another camp takes its catalog session along.
    await db.exec("UPDATE clubspot_sessions SET camp_id = 'winter' WHERE id = 'w1'");
    expect(await rows(db, "SELECT name, clubspot_camp_id FROM sessions ORDER BY name")).toEqual([
      { name: "Week 1", clubspot_camp_id: "winter" },
      { name: "Week 2", clubspot_camp_id: "summer" },
      { name: "Week 3", clubspot_camp_id: null },
    ]);
  });

  it("give a session made with only a form its form's camp, until the forms are dropped", async () => {
    const db = await before();
    await install(db);
    const made = "00000000-0000-0000-0000-000000000009";
    await db.exec(`INSERT INTO sessions (id, name, registration_form_id) VALUES ('${made}', 'Week 9', 'summer-form')`);
    await db.exec(`UPDATE sessions SET registration_form_id = 'summer-form' WHERE id = '${PLANNED}'`);
    // A form with no camp gives none.
    await db.exec(
      `INSERT INTO sessions (id, name, registration_form_id) VALUES ('${id10}', 'Week 10', 'no-camp-form')`,
    );
    expect(
      await rows(db, "SELECT name, clubspot_camp_id FROM sessions WHERE clubspot_session_id IS NULL ORDER BY name"),
    ).toEqual([
      { name: "Week 10", clubspot_camp_id: null },
      { name: "Week 3", clubspot_camp_id: "summer" },
      { name: "Week 9", clubspot_camp_id: "summer" },
    ]);
  });

  it("empty the camp of its sessions, and unlink them, when a camp and its Clubspot sessions are deleted", async () => {
    const db = await before();
    await install(db);
    await db.exec(`UPDATE sessions SET registration_form_id = 'summer-form' WHERE id = '${PLANNED}'`);
    await db.exec("DELETE FROM clubspot_camps WHERE id = 'summer'");
    expect(await rows(db, "SELECT clubspot_camp_id FROM sessions")).toEqual([
      { clubspot_camp_id: null },
      { clubspot_camp_id: null },
      { clubspot_camp_id: null },
    ]);
  });

  it("say why it refused, in words staff read", async () => {
    const error = databaseError(Object.assign(new Error("raw"), { code: "CY002" }));
    expect(error).toMatchObject({ code: "INVALID_PAYLOAD", status: 400, message: expect.stringContaining("Clubspot") });
    expect(databaseError(Object.assign(new Error("raw"), { code: "CY003" }))).toMatchObject({
      status: 400,
      message: expect.stringContaining("different Clubspot camp"),
    });
    const other = new Error("other");
    expect(databaseError(other)).toBe(other);
  });

  it("unlink a session's offerings from their classes when its Clubspot session changes or is cleared", async () => {
    const db = await before();
    await db.exec("INSERT INTO clubspot_sessions VALUES ('w3', 'summer')");
    await install(db);
    await db.exec(`UPDATE sessions SET clubspot_session_id = 'w3' WHERE id = '${WEEK1}'`);
    await db.exec(`UPDATE sessions SET clubspot_session_id = NULL WHERE id = '${WEEK2}'`);
    // A change to anything else leaves the classes.
    await db.exec(`UPDATE sessions SET name = 'Week 3 (renamed)' WHERE id = '${PLANNED}'`);
    expect(await rows(db, "SELECT id, clubspot_class_id FROM offerings ORDER BY id")).toEqual([
      { id: 1, clubspot_class_id: null },
      { id: 2, clubspot_class_id: null },
      { id: 3, clubspot_class_id: null },
    ]);
    await db.exec(`UPDATE offerings SET clubspot_class_id = 'guppies' WHERE id = 1`);
    await db.exec(`UPDATE sessions SET name = 'Week 1 (renamed)' WHERE id = '${WEEK1}'`);
    expect(await rows(db, "SELECT clubspot_class_id FROM offerings WHERE id = 1")).toEqual([
      { clubspot_class_id: "guppies" },
    ]);
  });

  it("install once, adding nothing the second time", async () => {
    const db = await before();
    await install(db);
    expect(await install(db)).toEqual({ missing: [], installed: [] });
  });
});
