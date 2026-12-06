import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0046-activity-staff.cjs";

// Blocks' staff and boats moving onto activities, with setup and put-away becoming activities, in a real
// Postgres (PGlite), with Directus's own tables and the plan tables cut down to the columns the migration touches.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Plan 1; blocks 11-13; activities 21-25; offerings 31-32.
async function database(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(64), field varchar(64));
    CREATE TABLE directus_relations (
      id serial PRIMARY KEY, many_collection varchar(64), many_field varchar(64), one_collection varchar(64)
    );
    CREATE TABLE plan_activity_blocks (id uuid PRIMARY KEY, plan_id uuid, date date, name text);
    CREATE TABLE plan_activities (
      id uuid PRIMARY KEY, plan_id uuid, offering_id uuid NOT NULL, trip_id uuid, date date, start_time time,
      end_time time, on_water_minutes integer, setup_minutes integer, putaway_minutes integer, kind varchar(255),
      uses_boats boolean NOT NULL DEFAULT true,
      block_id uuid CONSTRAINT plan_activities_block_id_foreign REFERENCES plan_activity_blocks (id)
    );
    CREATE TABLE plan_block_staff (
      id uuid CONSTRAINT plan_block_staff_pkey PRIMARY KEY, plan_id uuid,
      block_id uuid NOT NULL CONSTRAINT plan_block_staff_block_id_foreign REFERENCES plan_activity_blocks (id),
      staff_level_id uuid, position_id uuid, count integer, pay varchar(255)
    );
    CREATE TABLE plan_block_boats (
      id uuid CONSTRAINT plan_block_boats_pkey PRIMARY KEY, plan_id uuid,
      block_id uuid NOT NULL CONSTRAINT plan_block_boats_block_id_foreign REFERENCES plan_activity_blocks (id),
      boat_class_id varchar(64), count integer, sailor_owned integer, chartered integer
    );
    INSERT INTO directus_collections VALUES ('plan_block_staff'), ('plan_block_boats'), ('plan_activities');
    INSERT INTO directus_fields (collection, field) VALUES
      ('plan_block_staff', 'block_id'), ('plan_block_staff', 'count'), ('plan_block_boats', 'block_id'),
      ('plan_activities', 'setup_minutes'), ('plan_activities', 'putaway_minutes'), ('plan_activities', 'kind');
    INSERT INTO directus_relations (many_collection, many_field, one_collection) VALUES
      ('plan_block_staff', 'block_id', 'plan_activity_blocks'),
      ('plan_block_staff', 'position_id', 'plan_salaried_positions'),
      ('plan_block_boats', 'block_id', 'plan_activity_blocks');

    INSERT INTO plan_activity_blocks VALUES
      ('${id(11)}', '${id(1)}', '2027-07-13', 'Summer Camp'),
      ('${id(12)}', '${id(1)}', '2027-07-14', 'Guppies'),
      ('${id(13)}', '${id(1)}', '2027-07-15', 'Empty');
    INSERT INTO plan_activities VALUES
      -- Two camps sharing block 11: the longest setup and put-away count.
      ('${id(21)}', '${id(1)}', '${id(31)}', NULL, '2027-07-13', '09:00', '16:00', 294, 30, 12, 'practice', true, '${id(11)}'),
      ('${id(22)}', '${id(1)}', '${id(32)}', NULL, '2027-07-13', '10:00', '15:00', NULL, NULL, 15, 'practice', true, '${id(11)}'),
      -- Block 12's one activity.
      ('${id(23)}', '${id(1)}', '${id(31)}', NULL, '2027-07-14', '09:00', '12:00', NULL, 15, NULL, 'practice', true, '${id(12)}'),
      -- In no block.
      ('${id(24)}', '${id(1)}', '${id(32)}', NULL, '2027-07-16', '16:00', '18:00', NULL, 20, NULL, 'practice', true, NULL),
      -- A travel day the engine never put on the water.
      ('${id(25)}', '${id(1)}', '${id(32)}', NULL, '2027-07-17', '08:00', '12:00', NULL, NULL, NULL, 'travel', true, NULL);
    INSERT INTO plan_block_staff VALUES
      ('${id(41)}', '${id(1)}', '${id(11)}', '${id(51)}', NULL, 4, NULL),
      ('${id(42)}', '${id(1)}', '${id(12)}', '${id(51)}', NULL, 2, NULL),
      ('${id(43)}', '${id(1)}', '${id(13)}', '${id(51)}', NULL, 1, NULL);
    INSERT INTO plan_block_boats VALUES
      ('${id(61)}', '${id(1)}', '${id(11)}', 'rib', 6, NULL, NULL),
      ('${id(62)}', '${id(1)}', '${id(12)}', 'opti', 8, NULL, NULL);
  `);
  return db;
}

const activities = (db: PGlite) =>
  rows(
    db,
    `SELECT offering_id, date::text, start_time::text, end_time::text, on_water_minutes, kind, uses_boats, block_id
      FROM plan_activities ORDER BY date, start_time NULLS FIRST, kind, offering_id NULLS FIRST`,
  );
const given = (db: PGlite) =>
  rows(
    db,
    `SELECT a.date::text, a.kind, a.offering_id, s.count FROM plan_activity_staff s
      JOIN plan_activities a ON a.id = s.activity_id ORDER BY a.date, a.start_time NULLS FIRST, a.kind`,
  );

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the activity staff migration", { timeout: 30_000 }, () => {
  it("puts each block's setup, clean up, staff and boats on activities, so its costs stay the same", async () => {
    const db = await database();
    await migrate(db);
    const a = (o: number | null, date: string, start: string | null, end: string | null, rest: object) => ({
      offering_id: o === null ? null : id(o),
      date,
      start_time: start,
      end_time: end,
      on_water_minutes: null,
      uses_boats: true,
      ...rest,
    });
    expect(await activities(db)).toEqual([
      a(null, "2027-07-13", "08:30:00", "09:00:00", { kind: "setup", uses_boats: false, block_id: id(11) }),
      // The shared activity holding block 11's staff and boats.
      a(null, "2027-07-13", "09:00:00", "16:00:00", { kind: "practice", on_water_minutes: 294, block_id: id(11) }),
      a(31, "2027-07-13", "09:00:00", "16:00:00", { kind: "practice", on_water_minutes: 294, block_id: id(11) }),
      a(32, "2027-07-13", "10:00:00", "15:00:00", { kind: "practice", block_id: id(11) }),
      a(null, "2027-07-13", "16:00:00", "16:15:00", { kind: "clean_up", uses_boats: false, block_id: id(11) }),
      a(31, "2027-07-14", "08:45:00", "09:00:00", { kind: "setup", uses_boats: false, block_id: id(12) }),
      a(31, "2027-07-14", "09:00:00", "12:00:00", { kind: "practice", block_id: id(12) }),
      // Block 13 had staff but no activity, so they cost nothing then, and now.
      a(null, "2027-07-15", null, null, { kind: "practice", uses_boats: false, block_id: id(13) }),
      a(32, "2027-07-16", "15:40:00", "16:00:00", { kind: "setup", uses_boats: false, block_id: null }),
      a(32, "2027-07-16", "16:00:00", "18:00:00", { kind: "practice", block_id: null }),
      a(32, "2027-07-17", "08:00:00", "12:00:00", { kind: "travel", uses_boats: false, block_id: null }),
    ]);
    expect(await given(db)).toEqual([
      { date: "2027-07-13", kind: "setup", offering_id: null, count: 4 },
      { date: "2027-07-13", kind: "practice", offering_id: null, count: 4 },
      { date: "2027-07-13", kind: "clean_up", offering_id: null, count: 4 },
      { date: "2027-07-14", kind: "setup", offering_id: id(31), count: 2 },
      { date: "2027-07-14", kind: "practice", offering_id: id(31), count: 2 },
      { date: "2027-07-15", kind: "practice", offering_id: null, count: 1 },
    ]);
    expect(
      await rows(
        db,
        `SELECT a.date::text, a.offering_id, b.boat_class_id FROM plan_activity_boats b
          JOIN plan_activities a ON a.id = b.activity_id ORDER BY a.date`,
      ),
    ).toEqual([
      { date: "2027-07-13", offering_id: null, boat_class_id: "rib" },
      { date: "2027-07-14", offering_id: id(31), boat_class_id: "opti" },
    ]);
  });

  it("renames the tables, their constraints, and Directus's records of them", async () => {
    const db = await database();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT conname FROM pg_constraint WHERE contype IN ('p', 'f') AND conrelid IN
          ('plan_activity_staff'::regclass, 'plan_activity_boats'::regclass) ORDER BY 1`,
      ),
    ).toEqual(
      [
        "plan_activity_boats_activity_id_foreign",
        "plan_activity_boats_pkey",
        "plan_activity_staff_activity_id_foreign",
        "plan_activity_staff_pkey",
      ].map((conname) => ({ conname })),
    );
    expect(await rows(db, "SELECT collection FROM directus_collections ORDER BY 1")).toEqual(
      ["plan_activities", "plan_activity_boats", "plan_activity_staff"].map((collection) => ({ collection })),
    );
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY 1, 2")).toEqual([
      { collection: "plan_activities", field: "kind" },
      { collection: "plan_activity_boats", field: "activity_id" },
      { collection: "plan_activity_staff", field: "activity_id" },
      { collection: "plan_activity_staff", field: "count" },
    ]);
    expect(
      await rows(db, "SELECT many_collection, many_field, one_collection FROM directus_relations ORDER BY 1, 2"),
    ).toEqual([
      { many_collection: "plan_activity_boats", many_field: "activity_id", one_collection: "plan_activities" },
      { many_collection: "plan_activity_staff", many_field: "activity_id", one_collection: "plan_activities" },
      { many_collection: "plan_activity_staff", many_field: "position_id", one_collection: "plan_salaried_positions" },
    ]);
  });

  it("does nothing when run again, or on a new database", async () => {
    const db = await database();
    await migrate(db);
    const before = [await activities(db), await given(db)];
    await migrate(db);
    expect([await activities(db), await given(db)]).toEqual(before);
    await migrate(await PGlite.create());
  });
});
