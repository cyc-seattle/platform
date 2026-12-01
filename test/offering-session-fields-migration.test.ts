import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { installCatalogRules } from "../stacks/backend/catalog-rules.cjs";
import { up } from "../stacks/backend/migrations/cyc0040-offering-session-fields.cjs";

// An offering's name, dates, form and Clubspot session are its session's (cyc-seattle/platform#430, step 7), in a
// real Postgres (PGlite), with the catalog rules the migration replaces.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const WEEK1 = "00000000-0000-0000-0000-000000000001";
const WEEK2 = "00000000-0000-0000-0000-000000000002";
const FORM = "00000000-0000-0000-0000-00000000000f";

async function before(offerings: string) {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64));
    CREATE TABLE registration_forms (id uuid PRIMARY KEY);
    CREATE TABLE sessions (id uuid PRIMARY KEY, clubspot_session_id varchar);
    CREATE TABLE offerings (id integer PRIMARY KEY, name varchar, starts_on date, ends_on date,
      registration_form_id uuid REFERENCES registration_forms (id), clubspot_class_id varchar,
      clubspot_session_id varchar, session_id uuid REFERENCES sessions (id),
      CONSTRAINT offerings_class_with_session CHECK ((clubspot_class_id IS NULL) = (clubspot_session_id IS NULL)));
    CREATE UNIQUE INDEX offerings_clubspot_class_session_unique ON offerings (clubspot_class_id, clubspot_session_id)
      WHERE clubspot_class_id IS NOT NULL;
    CREATE FUNCTION cyc_offering_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER cyc_offering_session BEFORE INSERT OR UPDATE OF clubspot_session_id, session_id ON offerings
      FOR EACH ROW EXECUTE FUNCTION cyc_offering_session();
    INSERT INTO directus_fields (collection, field) VALUES ('offerings', 'name'), ('offerings', 'clubspot_session_id'),
      ('offerings', 'session_id'), ('registration_forms', 'offerings'), ('registration_forms', 'sessions');
    INSERT INTO directus_relations (many_collection, many_field) VALUES ('offerings', 'registration_form_id'),
      ('offerings', 'clubspot_session_id'), ('offerings', 'session_id');
    INSERT INTO registration_forms VALUES ('${FORM}');
    INSERT INTO sessions VALUES ('${WEEK1}', 'w1');
    ${offerings}
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const columns = (db: PGlite) =>
  rows(db, "SELECT column_name FROM information_schema.columns WHERE table_name = 'offerings' ORDER BY 1");

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the offering session fields migration", { timeout: 30_000 }, () => {
  const linked = `INSERT INTO offerings VALUES
    (1, 'Week 1', '2026-06-22', '2026-06-26', '${FORM}', 'guppies', 'w1', '${WEEK1}'),
    (2, NULL, NULL, NULL, NULL, NULL, NULL, '${WEEK1}');`;

  it("drops the offering's own name, dates, form and Clubspot session, and requires its session", async () => {
    const db = await before(linked);
    await migrate(db);
    expect(await columns(db)).toEqual([
      { column_name: "clubspot_class_id" },
      { column_name: "id" },
      { column_name: "session_id" },
    ]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY id")).toEqual([
      { collection: "offerings", field: "session_id" },
      { collection: "registration_forms", field: "sessions" },
    ]);
    expect(await rows(db, "SELECT many_field FROM directus_relations")).toEqual([{ many_field: "session_id" }]);
    await expect(db.exec("INSERT INTO offerings (id) VALUES (3)")).rejects.toThrow();
    expect(await rows(db, "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal")).toEqual([]);
    await migrate(db);
  });

  it("stops on an offering with no session", async () => {
    const db = await before(`INSERT INTO offerings (id) VALUES (1);`);
    await expect(migrate(db)).rejects.toThrow("1 offerings have no session");
  });

  it("stops on an offering whose Clubspot session isn't its session's", async () => {
    const db = await before(
      `INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id, session_id) VALUES (1, 'opti', 'w2', '${WEEK1}');`,
    );
    await expect(migrate(db)).rejects.toThrow("Clubspot session their session hasn't");
  });

  it("leaves Clubspot deletes working before the new rules install, and the rules install after it", async () => {
    // Prod's tables and the catalog rules main installed before this (cyc-seattle/platform#442).
    const db = await PGlite.create();
    await db.exec(`
      CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
      CREATE TABLE directus_relations (id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64));
      CREATE TABLE registration_forms (id uuid PRIMARY KEY);
      CREATE TABLE clubspot_classes (id varchar PRIMARY KEY);
      -- With the camps a later migration links sessions to, which the hook now reads too.
      CREATE TABLE clubspot_sessions (id varchar PRIMARY KEY, camp_id varchar);
      CREATE TABLE clubspot_camps (id varchar PRIMARY KEY);
      CREATE TABLE sessions (id uuid PRIMARY KEY,
        clubspot_session_id varchar UNIQUE REFERENCES clubspot_sessions (id) ON DELETE SET NULL,
        clubspot_camp_id varchar);
      CREATE TABLE offerings (id integer PRIMARY KEY, name varchar, starts_on date, ends_on date,
        registration_form_id uuid REFERENCES registration_forms (id),
        clubspot_class_id varchar REFERENCES clubspot_classes (id) ON DELETE SET NULL,
        clubspot_session_id varchar REFERENCES clubspot_sessions (id) ON DELETE SET NULL,
        session_id uuid REFERENCES sessions (id),
        CONSTRAINT offerings_class_with_session CHECK ((clubspot_class_id IS NULL) = (clubspot_session_id IS NULL)));
      CREATE UNIQUE INDEX offerings_clubspot_class_session_unique ON offerings (clubspot_class_id, clubspot_session_id)
        WHERE clubspot_class_id IS NOT NULL;
      CREATE FUNCTION cyc_offering_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER cyc_offering_session BEFORE INSERT OR UPDATE OF clubspot_session_id, session_id ON offerings
        FOR EACH ROW EXECUTE FUNCTION cyc_offering_session();
      CREATE FUNCTION cyc_unlink_session_offerings() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        UPDATE offerings SET clubspot_class_id = NULL, clubspot_session_id = NULL WHERE clubspot_session_id = OLD.id;
        RETURN OLD; END $$;
      CREATE TRIGGER cyc_unlink_session_offerings BEFORE DELETE ON clubspot_sessions
        FOR EACH ROW EXECUTE FUNCTION cyc_unlink_session_offerings();
      CREATE FUNCTION cyc_unlink_class_offerings() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        UPDATE offerings SET clubspot_class_id = NULL, clubspot_session_id = NULL WHERE clubspot_class_id = OLD.id;
        RETURN OLD; END $$;
      CREATE TRIGGER cyc_unlink_class_offerings BEFORE DELETE ON clubspot_classes
        FOR EACH ROW EXECUTE FUNCTION cyc_unlink_class_offerings();
      -- A later schema apply's table, which the rules installed today read too.
      CREATE TABLE terms (id uuid PRIMARY KEY, year integer NOT NULL, name varchar);
      INSERT INTO clubspot_classes VALUES ('guppies'), ('opti');
      INSERT INTO clubspot_sessions VALUES ('w1'), ('w2');
      INSERT INTO sessions VALUES ('${WEEK1}', 'w1'), ('${WEEK2}', 'w2');
      INSERT INTO offerings (id, clubspot_class_id, clubspot_session_id, session_id) VALUES
        (1, 'guppies', 'w1', '${WEEK1}'), (2, 'opti', 'w1', '${WEEK1}'), (3, 'guppies', 'w2', '${WEEK2}');
    `);
    await migrate(db);
    // Before the hook installs, as if its install failed.
    await db.exec("DELETE FROM clubspot_sessions WHERE id = 'w1'");
    expect(await rows(db, "SELECT id, clubspot_class_id FROM offerings ORDER BY id")).toEqual([
      { id: 1, clubspot_class_id: null },
      { id: 2, clubspot_class_id: null },
      { id: 3, clubspot_class_id: "guppies" },
    ]);
    const installed = await db.transaction((tx) =>
      installCatalogRules({
        query: async (sql) => (await tx.query<Record<string, unknown>>(sql)).rows,
        exec: (sql) => tx.exec(sql),
      }),
    );
    expect(installed).toEqual({
      missing: [],
      installed: [
        "cyc_unlink_relinked_session",
        "cyc_offering_class",
        "cyc_session_camp",
        "cyc_one_term",
        "cyc_follow_clubspot_camp",
        "offerings_clubspot_class_in_session_unique",
      ],
    });
    await db.exec("DELETE FROM clubspot_classes WHERE id = 'guppies'");
    expect(await rows(db, "SELECT clubspot_class_id FROM offerings WHERE id = 3")).toEqual([
      { clubspot_class_id: null },
    ]);
    await expect(db.exec(`UPDATE offerings SET clubspot_class_id = 'opti' WHERE id = 1`)).rejects.toMatchObject({
      code: "CY002",
    });
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
  });
});
