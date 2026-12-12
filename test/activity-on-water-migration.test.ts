import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0061-activity-on-water.cjs";

// A draft's activities take their on-water times from their boat rows, and the rows' times go, in a real Postgres
// (PGlite), with a trigger like the frozen-plans hook's that refuses every write to a frozen plan's activity.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [draft, frozen, draftPlan, frozenPlan] = [id(1), id(2), id(10), id(11)];
// Each 9 to noon, but the untimed one.
const [inside, fromStart, openStart, whole, noBoats, frozenActivity, untimed] = [
  id(20),
  id(21),
  id(22),
  id(23),
  id(24),
  id(25),
  id(26),
];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL);
    CREATE TABLE plan_activities (id uuid PRIMARY KEY, plan_id uuid NOT NULL, start_time time, end_time time);
    CREATE TABLE plan_activity_boats (id serial PRIMARY KEY, plan_id uuid NOT NULL, activity_id uuid NOT NULL,
      count integer NOT NULL DEFAULT 0, start_time time, end_time time);
    CREATE TABLE plan_activity_staff (id serial PRIMARY KEY, plan_id uuid NOT NULL, activity_id uuid NOT NULL,
      count integer NOT NULL DEFAULT 1, start_time time, end_time time);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    INSERT INTO directus_fields (collection, field) VALUES ('plan_activity_boats', 'count'),
      ('plan_activity_boats', 'start_time'), ('plan_activity_boats', 'end_time'),
      ('plan_activity_staff', 'start_time'), ('plan_activity_staff', 'end_time'), ('plan_activities', 'start_time');

    INSERT INTO financial_plans VALUES ('${draft}', 'draft'), ('${frozen}', 'frozen');
    INSERT INTO plans VALUES ('${draftPlan}', '${draft}'), ('${frozenPlan}', '${frozen}');
    INSERT INTO plan_activities VALUES
      ('${inside}', '${draftPlan}', '09:00', '12:00'), ('${fromStart}', '${draftPlan}', '09:00', '12:00'),
      ('${openStart}', '${draftPlan}', '09:00', '12:00'), ('${whole}', '${draftPlan}', '09:00', '12:00'),
      ('${noBoats}', '${draftPlan}', '09:00', '12:00'), ('${frozenActivity}', '${frozenPlan}', '09:00', '12:00'),
      ('${untimed}', '${draftPlan}', NULL, NULL);
    INSERT INTO plan_activity_boats (plan_id, activity_id, start_time, end_time) VALUES
      ('${draftPlan}', '${inside}', '09:30', '11:30'), ('${draftPlan}', '${inside}', '09:45', '11:00'),
      ('${draftPlan}', '${fromStart}', '09:00', '11:00'),
      ('${draftPlan}', '${openStart}', NULL, '11:00'), ('${draftPlan}', '${openStart}', '10:00', '11:30'),
      ('${draftPlan}', '${whole}', '09:00', '12:00'),
      ('${frozenPlan}', '${frozenActivity}', '10:00', '11:00'),
      ('${draftPlan}', '${untimed}', '10:00', '11:00');
    INSERT INTO plan_activity_staff (plan_id, activity_id, start_time, end_time) VALUES
      ('${draftPlan}', '${noBoats}', '10:00', '11:00');

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM plans p JOIN financial_plans f ON f.id = p.financial_plan_id
        WHERE p.id = OLD.plan_id AND f.status = 'frozen') THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER refuse BEFORE UPDATE OR DELETE ON plan_activities FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;
const columns = async (db: PGlite, table: string) =>
  (
    await rows(
      db,
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY ordinal_position`,
    )
  ).map((r) => (r as { column_name: string }).column_name);

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the activity on-water migration", { timeout: 30_000 }, () => {
  it("gives a draft's activities their boat rows' times, empty where they're the activity's own", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT id, on_water_start_time AS start, on_water_end_time AS end FROM plan_activities ORDER BY id`,
      ),
    ).toEqual([
      { id: inside, start: "09:30:00", end: "11:30:00" },
      { id: fromStart, start: null, end: "11:00:00" },
      { id: openStart, start: null, end: "11:30:00" },
      { id: whole, start: null, end: null },
      { id: noBoats, start: null, end: null },
      { id: frozenActivity, start: null, end: null },
      { id: untimed, start: "10:00:00", end: "11:00:00" },
    ]);
  });

  it("drops the rows' times and Directus's records of them", async () => {
    const db = await before();
    await migrate(db);
    expect(await columns(db, "plan_activity_boats")).toEqual(["id", "plan_id", "activity_id", "count"]);
    expect(await columns(db, "plan_activity_staff")).toEqual(["id", "plan_id", "activity_id", "count"]);
    expect(await rows(db, `SELECT collection, field FROM directus_fields ORDER BY id`)).toEqual([
      { collection: "plan_activity_boats", field: "count" },
      { collection: "plan_activities", field: "start_time" },
      { collection: "plan_activities", field: "on_water_start_time" },
      { collection: "plan_activities", field: "on_water_end_time" },
    ]);
  });

  it("does nothing once the rows' times are gone", async () => {
    const db = await before();
    await migrate(db);
    await db.exec(`UPDATE plan_activities SET on_water_start_time = NULL WHERE id = '${inside}'`);
    await migrate(db);
    expect(await rows(db, `SELECT on_water_start_time AS start FROM plan_activities WHERE id = '${inside}'`)).toEqual([
      { start: null },
    ]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('plan_activities') AS t`)).toEqual([{ t: null }]);
  });
});
