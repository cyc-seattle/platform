import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { installCatalogRules } from "../stacks/backend/catalog-rules.cjs";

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
    INSERT INTO clubspot_classes VALUES ('guppies'), ('k-pod'), ('teen');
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
      missing: ["offerings", "clubspot_sessions", "clubspot_classes", "sessions", "registration_forms"],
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
    const sessionOf = async (id: number) =>
      (
        await db.query<{ session_id: string | null; clubspot_session_id: string | null }>(
          `SELECT session_id, clubspot_session_id FROM offerings WHERE id = ${id}`,
        )
      ).rows[0];
    // Linked the old way, to a Clubspot session that has a catalog session.
    await db.exec("INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id) VALUES (4, 'teen', 'w1')");
    expect(await sessionOf(4)).toEqual({ session_id: WEEK1, clubspot_session_id: "w1" });
    // To one that has none: it's made from Clubspot's, on the camp's form.
    await db.exec("UPDATE offerings SET clubspot_session_id = 'w2' WHERE id = 4");
    const made = await sessionOf(4);
    expect(made!.clubspot_session_id).toBe("w2");
    expect(
      (
        await db.query(
          `SELECT name, starts_on::text, ends_on::text, registration_form_id FROM sessions WHERE id = '${made!.session_id}'`,
        )
      ).rows,
    ).toEqual([
      { name: "June 29 - July 3", starts_on: "2026-06-29", ends_on: "2026-07-03", registration_form_id: FORM },
    ]);
    // Given a catalog session the new way, it takes the session's Clubspot session.
    await db.exec(`UPDATE offerings SET session_id = '${WEEK1}' WHERE id = 4`);
    expect(await sessionOf(4)).toEqual({ session_id: WEEK1, clubspot_session_id: "w1" });
    await db.exec(`INSERT INTO offerings (id, clubspot_class_id, session_id) VALUES (5, 'k-pod', '${WEEK1}')`);
    expect(await sessionOf(5)).toEqual({ session_id: WEEK1, clubspot_session_id: "w1" });
    // A Clubspot session with no dates, and an offering with none, makes no catalog session.
    await db.exec("UPDATE offerings SET clubspot_session_id = 'w3' WHERE id = 4");
    expect(await sessionOf(4)).toEqual({ session_id: WEEK1, clubspot_session_id: "w3" });
  });
});
