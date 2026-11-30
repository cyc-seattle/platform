import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0042-drop-registration-forms.cjs";

// Registration forms are dropped once every session reads its Clubspot camp (cyc-seattle/platform#430, step 9), in a
// real Postgres (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SUMMER, WINTER] = [id(1), id(2)];
const [WEEK1, LATE, MOVED, NONE, LINKED] = [id(11), id(12), id(13), id(14), id(16)];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64),
      one_collection varchar(64));
    CREATE TABLE directus_permissions (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE directus_presets (id serial PRIMARY KEY, collection varchar(64));
    CREATE TABLE clubspot_camps (id varchar(255) PRIMARY KEY);
    CREATE TABLE registration_forms (id uuid PRIMARY KEY, opens_on date,
      clubspot_camp_id varchar(255) REFERENCES clubspot_camps (id) ON DELETE SET NULL);
    CREATE TABLE sessions (id uuid PRIMARY KEY, registration_form_id uuid REFERENCES registration_forms (id),
      clubspot_camp_id varchar(255) REFERENCES clubspot_camps (id) ON DELETE SET NULL, clubspot_session_id varchar);
    INSERT INTO clubspot_camps VALUES ('summer'), ('winter');
    INSERT INTO registration_forms VALUES ('${SUMMER}', NULL, 'summer'), ('${WINTER}', NULL, 'winter');
    INSERT INTO sessions VALUES
      ('${WEEK1}', '${SUMMER}', 'summer', 'w1'),
      -- Given a form after cyc0041, by a reader that didn't know the camp yet.
      ('${LATE}', '${WINTER}', NULL, NULL),
      -- Moved to another camp by staff: its camp stands.
      ('${MOVED}', '${SUMMER}', 'winter', NULL),
      -- Linked to a Clubspot session, whose camp the catalog rules give it, not its form's.
      ('${LINKED}', '${SUMMER}', NULL, 'x1'),
      ('${NONE}', NULL, NULL, NULL);
    -- The catalog rules' trigger as cyc0041's release installs it, which reads the form.
    CREATE FUNCTION cyc_session_camp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.registration_form_id IS NOT NULL THEN NULL; END IF; RETURN NEW; END $$;
    CREATE TRIGGER cyc_session_camp BEFORE INSERT OR UPDATE OF clubspot_camp_id, registration_form_id ON sessions
      FOR EACH ROW EXECUTE FUNCTION cyc_session_camp();
    INSERT INTO directus_collections VALUES ('registration_forms'), ('sessions');
    INSERT INTO directus_fields (collection, field) VALUES ('registration_forms', 'id'), ('registration_forms', 'name'),
      ('registration_forms', 'sessions'), ('sessions', 'registration_form_id'), ('sessions', 'clubspot_camp_id');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('sessions', 'registration_form_id', 'registration_forms'),
      ('registration_forms', 'clubspot_camp_id', 'clubspot_camps'),
      ('sessions', 'clubspot_camp_id', 'clubspot_camps');
    INSERT INTO directus_permissions (collection) VALUES ('registration_forms'), ('sessions');
    INSERT INTO directus_presets (collection) VALUES ('registration_forms'), ('sessions');
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the drop registration forms migration", { timeout: 30_000 }, () => {
  it("drops the forms and the sessions' links to them, and keeps every session's camp", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, "SELECT id, clubspot_camp_id FROM sessions ORDER BY id")).toEqual([
      { id: WEEK1, clubspot_camp_id: "summer" },
      { id: LATE, clubspot_camp_id: "winter" },
      { id: MOVED, clubspot_camp_id: "winter" },
      { id: NONE, clubspot_camp_id: null },
      { id: LINKED, clubspot_camp_id: null },
    ]);
    expect(await rows(db, "SELECT to_regclass('registration_forms') AS t")).toEqual([{ t: null }]);
    expect(
      await rows(db, "SELECT column_name FROM information_schema.columns WHERE table_name = 'sessions' ORDER BY 1"),
    ).toEqual([{ column_name: "clubspot_camp_id" }, { column_name: "clubspot_session_id" }, { column_name: "id" }]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields")).toEqual([
      { collection: "sessions", field: "clubspot_camp_id" },
    ]);
    expect(await rows(db, "SELECT many_field FROM directus_relations")).toEqual([{ many_field: "clubspot_camp_id" }]);
    for (const table of ["directus_collections", "directus_permissions", "directus_presets"])
      expect(await rows(db, `SELECT collection FROM ${table}`)).toEqual([{ collection: "sessions" }]);
    expect(await rows(db, "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal")).toEqual([]);
    await db.exec(`INSERT INTO sessions (id, clubspot_camp_id) VALUES ('${id(15)}', 'summer')`);
    // Again, as at the next start.
    await migrate(db);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
  });
});
