import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0062-activity-off-the-water.cjs";

// A draft's activities keep what their empty on-water times meant, the whole activity, in a real Postgres (PGlite),
// with a trigger like the frozen-plans hook's that refuses every write to a frozen plan's activity.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [draft, frozen, draftPlan, frozenPlan] = [id(1), id(2), id(10), id(11)];
const [empty, set, onlyStart, onlyEnd, noBoats, noneGiven, untimed, frozenActivity] = [
  id(20),
  id(21),
  id(22),
  id(23),
  id(24),
  id(25),
  id(26),
  id(27),
];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL);
    CREATE TABLE plans (id uuid PRIMARY KEY, financial_plan_id uuid NOT NULL);
    CREATE TABLE plan_activities (id uuid PRIMARY KEY, plan_id uuid NOT NULL, start_time time, end_time time,
      on_water_start_time time, on_water_end_time time);
    CREATE TABLE plan_activity_boats (id serial PRIMARY KEY, plan_id uuid NOT NULL, activity_id uuid NOT NULL,
      count integer NOT NULL DEFAULT 0);

    INSERT INTO financial_plans VALUES ('${draft}', 'draft'), ('${frozen}', 'frozen');
    INSERT INTO plans VALUES ('${draftPlan}', '${draft}'), ('${frozenPlan}', '${frozen}');
    INSERT INTO plan_activities VALUES
      ('${empty}', '${draftPlan}', '09:00', '12:00', NULL, NULL),
      ('${set}', '${draftPlan}', '09:00', '12:00', '09:30', '11:30'),
      ('${onlyStart}', '${draftPlan}', '09:00', '12:00', '10:00', NULL),
      ('${onlyEnd}', '${draftPlan}', '09:00', '12:00', NULL, '11:00'),
      ('${noBoats}', '${draftPlan}', '09:00', '12:00', NULL, NULL),
      ('${noneGiven}', '${draftPlan}', '09:00', '12:00', NULL, NULL),
      ('${untimed}', '${draftPlan}', NULL, NULL, '10:00', NULL),
      ('${frozenActivity}', '${frozenPlan}', '09:00', '12:00', NULL, NULL);
    INSERT INTO plan_activity_boats (plan_id, activity_id, count) VALUES
      ('${draftPlan}', '${empty}', 2), ('${draftPlan}', '${set}', 2), ('${draftPlan}', '${noneGiven}', 0),
      ('${frozenPlan}', '${frozenActivity}', 2);

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM plans p JOIN financial_plans f ON f.id = p.financial_plan_id
        WHERE p.id = OLD.plan_id AND f.status = 'frozen') THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER refuse BEFORE UPDATE OR DELETE ON plan_activities FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const times = async (db: PGlite) =>
  (await db.query("SELECT id, on_water_start_time AS start, on_water_end_time AS end FROM plan_activities ORDER BY id"))
    .rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the activity off-the-water migration", { timeout: 30_000 }, () => {
  it("gives a draft's activities with boats their own times, and leaves none with only one", async () => {
    const db = await before();
    await migrate(db);
    expect(await times(db)).toEqual([
      { id: empty, start: "09:00:00", end: "12:00:00" },
      { id: set, start: "09:30:00", end: "11:30:00" },
      { id: onlyStart, start: "10:00:00", end: "12:00:00" },
      { id: onlyEnd, start: "09:00:00", end: "11:00:00" },
      { id: noBoats, start: null, end: null },
      { id: noneGiven, start: null, end: null },
      { id: untimed, start: null, end: null },
      { id: frozenActivity, start: null, end: null },
    ]);
  });

  it("changes nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await times(db);
    await migrate(db);
    expect(await times(db)).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await db.query(`SELECT to_regclass('plan_activities') AS t`)).rows).toEqual([{ t: null }]);
  });
});
