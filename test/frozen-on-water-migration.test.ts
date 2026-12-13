import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0063-frozen-on-water.cjs";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";
import { database, schemas } from "./planning-database.ts";

// A frozen plan's activities get on-water times from their minutes, and its results the activity hours they were
// frozen without, in a real Postgres (PGlite) with the frozen-plans hook's triggers on, and nothing else of it changes.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [organization, areaA, areaB, p1, p2, frozen, draft] = [id(1), id(2), id(3), id(4), id(5), id(6), id(7)];
const [operations, areaPlan, draftPlan, summer, fall, block] = [id(10), id(11), id(12), id(13), id(14), id(15)];
const [o1, o2, o3, draftOffering] = [id(20), id(21), id(22), id(23)];

/** Each activity: its offering, kind, times, uses_boats, on_water_minutes, and its boats. */
const ACTIVITIES = {
  // 3 hours, an hour off: half after the start, half before the end.
  split: [o1, "practice", "09:00", "12:00", true, 120, 2],
  // 2 hours 1 minute, a minute off, off the end.
  odd: [o1, "regatta", "10:00", "12:01", true, 120, 2],
  noBoatsUsed: [o1, "practice", "14:00", "15:00", false, 60, 2],
  noBoatRows: [o1, "practice", "15:00", "16:00", true, 60, 0],
  // Past midnight, with no minutes: on the water for all of it.
  overnight: [o2, "practice", "18:00", "01:00", true, null, 2],
  noMinutes: [o2, "practice", "09:00", "10:00", true, 0, 2],
  tooMany: [o2, "practice", "10:00", "11:00", true, 90, 2],
  // A setup gets its times, but makes no activity hours.
  setup: [o2, "setup", "08:00", "09:00", true, 30, 2],
  // Shared by the block's offerings: o1, with an activity in it, and o3, whose setup is in it.
  shared: [null, "practice", "13:00", "14:00", true, 30, 2],
  blockSetup: [o3, "setup", "12:00", "13:00", false, null, 0],
  untimed: [o3, "practice", null, null, true, 60, 2],
  inDraft: [draftOffering, "practice", "09:00", "12:00", true, 120, 2],
} as const;
const activityIds = Object.fromEntries(Object.keys(ACTIVITIES).map((name, i) => [name, id(100 + i)])) as Record<
  keyof typeof ACTIVITIES,
  string
>;
const inBlock = new Set(["split", "shared", "blockSetup"]);

/** Each stored P&L row: level, subject, term, enrollment, days, sailor-days, MTDC. */
const PNL = {
  o1: ["offering", o1, null, 10, 5, 50, 1000],
  o2: ["offering", o2, null, 8, 4, 32, 2000],
  o3: ["offering", o3, null, 6, 1, 6, 300],
  p1: ["product", p1, null, 18, 9, 82, 3000],
  p2: ["product", p2, null, 6, 1, 6, 300],
  // Frozen when p2 was in area A, which it no longer is.
  areaA: ["program_area", areaA, null, 24, 10, 88, 3300],
  summer: ["program_area_term", areaA, summer, 18, 9, 82, 3000],
  fall: ["program_area_term", areaA, fall, 6, 1, 6, 300],
  draftO: ["offering", draftOffering, null, 1, 1, 1, 1],
} as const;
const pnlIds = Object.fromEntries(Object.keys(PNL).map((name, i) => [name, id(200 + i)])) as Record<
  keyof typeof PNL,
  string
>;

const literal = (value: unknown) =>
  value === null ? "NULL" : typeof value === "string" ? `'${value}'` : String(value as number | boolean);
const values = (rows: unknown[][]) => rows.map((row) => `(${row.map(literal).join(", ")})`).join(",\n");

async function before() {
  const db = await database(frozenPlansConfig(schemas, false, "1.0.0+engine.abc"));
  await db.exec(`
    ALTER TABLE plan_activities ADD COLUMN on_water_minutes integer;
    ALTER TABLE plan_result_pnl ADD COLUMN on_water_hours numeric(10, 2);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    INSERT INTO directus_fields (collection, field) VALUES ('plan_activities', 'on_water_minutes'),
      ('plan_activities', 'start_time'), ('plan_result_pnl', 'on_water_hours'), ('plan_result_pnl', 'activity_hours');

    INSERT INTO organizations (id, name) VALUES ('${organization}', 'Test club');
    INSERT INTO program_areas (id, name) VALUES ('${areaA}', 'Area A'), ('${areaB}', 'Area B');
    INSERT INTO products (id, name, kind, program_area_id) VALUES
      ('${p1}', 'P1', 'program', '${areaA}'), ('${p2}', 'P2', 'program', '${areaA}');
    INSERT INTO financial_plans (id, organization_id, fiscal_year, name, status) VALUES
      ('${frozen}', '${organization}', 2026, 'Frozen', 'draft'), ('${draft}', '${organization}', 2027, 'Draft', 'draft');
    INSERT INTO plans (id, financial_plan_id, kind, program_area_id) VALUES
      ('${operations}', '${frozen}', 'operations', NULL), ('${areaPlan}', '${frozen}', 'program_area', '${areaA}'),
      ('${draftPlan}', '${draft}', 'operations', NULL);
    INSERT INTO plan_terms (id, plan_id, name, starts_on, ends_on) VALUES
      ('${summer}', '${operations}', 'Summer', '2026-06-01', '2026-08-31'),
      ('${fall}', '${operations}', 'Fall', '2026-09-01', '2026-11-30');
    INSERT INTO plan_offerings (id, plan_id, product_id, term_id) VALUES
      ('${o1}', '${areaPlan}', '${p1}', '${summer}'), ('${o2}', '${areaPlan}', '${p1}', '${summer}'),
      ('${o3}', '${areaPlan}', '${p2}', '${fall}'), ('${draftOffering}', '${draftPlan}', '${p1}', NULL);
    INSERT INTO plan_activity_blocks (id, plan_id, date, name) VALUES ('${block}', '${areaPlan}', '2026-07-01', 'Block');
    INSERT INTO plan_activities
      (id, plan_id, offering_id, kind, date, start_time, end_time, uses_boats, on_water_minutes, block_id)
      VALUES ${values(
        Object.entries(ACTIVITIES).map(([name, [offering, kind, start, end, uses, minutes]]) => [
          activityIds[name as keyof typeof ACTIVITIES],
          name === "inDraft" ? draftPlan : areaPlan,
          offering,
          kind,
          "2026-07-01",
          start,
          end,
          uses,
          minutes,
          inBlock.has(name) ? block : null,
        ]),
      )};
    INSERT INTO plan_activity_boats (id, plan_id, activity_id, count) VALUES ${values(
      Object.entries(ACTIVITIES)
        .filter(([, row]) => row[6] > 0)
        .map(([name, row], i) => [
          id(300 + i),
          name === "inDraft" ? draftPlan : areaPlan,
          activityIds[name as keyof typeof ACTIVITIES],
          row[6],
        ]),
    )};
    UPDATE financial_plans SET status = 'frozen' WHERE id = '${frozen}';
  `);
  await db.transaction(async (tx) => {
    await tx.exec(`
      SET LOCAL cyc.writing_results = 'on';
      INSERT INTO plan_result_pnl (id, financial_plan_id, level, subject_id, term_id, enrollment, days, sailor_days,
        mtdc_cents, revenue_cents, expense_cents, net_cents, name, on_water_hours) VALUES ${values(
          Object.entries(PNL).map(([name, row]) => [
            pnlIds[name as keyof typeof PNL],
            name === "draftO" ? draft : frozen,
            ...row,
            500,
            400,
            100,
            name,
            1.5,
          ]),
        )};
      INSERT INTO plan_results (id, financial_plan_id, net_change_in_cash_cents) VALUES
        ('${id(400)}', '${frozen}', 0), ('${id(401)}', '${draft}', 0);
    `);
  });
  // A product moves to another area after its plan is frozen.
  await db.exec(`UPDATE products SET program_area_id = '${areaB}' WHERE id = '${p2}'`);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;
const times = async (db: PGlite) =>
  Object.fromEntries(
    (
      await rows(
        db,
        "SELECT id, on_water_start_time AS start, on_water_end_time AS end FROM plan_activities ORDER BY id",
      )
    ).map((r) => [
      Object.keys(activityIds).find((name) => activityIds[name as keyof typeof ACTIVITIES] === r["id"]),
      r["start"] === null ? null : `${String(r["start"]).slice(0, 5)}-${String(r["end"]).slice(0, 5)}`,
    ]),
  );
const hours = async (db: PGlite) =>
  Object.fromEntries(
    (await rows(db, "SELECT id, activity_hours FROM plan_result_pnl")).map((r) => [
      Object.keys(pnlIds).find((name) => pnlIds[name as keyof typeof PNL] === r["id"]),
      r["activity_hours"] === null ? null : Number(r["activity_hours"]),
    ]),
  );
// Every column but the ones the migration changes or drops.
const rest = (db: PGlite, table: string, without: string[]) =>
  rows(
    db,
    `SELECT to_jsonb(t) - ARRAY[${without.map((c) => `'${c}'`).join(", ")}]::text[] AS row FROM ${table} t ORDER BY id`,
  );
const kept = async (db: PGlite) => ({
  activities: await rest(db, "plan_activities", ["on_water_start_time", "on_water_end_time", "on_water_minutes"]),
  pnl: await rest(db, "plan_result_pnl", ["activity_hours", "on_water_hours"]),
  results: await rest(db, "plan_results", []),
  sets: await rest(db, "financial_plans", []),
  boats: await rest(db, "plan_activity_boats", []),
});

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the frozen on-water migration", { timeout: 60_000 }, () => {
  it("gives a frozen plan's activities on-water times from their minutes", async () => {
    const db = await before();
    await migrate(db);
    expect(await times(db)).toEqual({
      split: "09:30-11:30",
      odd: "10:00-12:00",
      noBoatsUsed: null,
      noBoatRows: null,
      overnight: "18:00-01:00",
      noMinutes: null,
      tooMany: "10:00-11:00",
      setup: "08:15-08:45",
      shared: "13:15-13:45",
      blockSetup: null,
      untimed: null,
      inDraft: null,
    });
  });

  it("fills in a frozen plan's activity hours, as the engine counts them, where its offerings add up", async () => {
    const db = await before();
    await migrate(db);
    // o1: 3 + 2:01 + 1 + 1, and the 1 its block shares; o2: 7 + 1 + 1; o3: the shared hour.
    expect(await hours(db)).toEqual({
      o1: 8.02,
      o2: 9,
      o3: 1,
      p1: 17.02,
      p2: 1,
      areaA: null,
      summer: 17.02,
      fall: null,
      draftO: null,
    });
  });

  it("changes nothing else, and leaves the frozen-plans triggers on", async () => {
    const db = await before();
    const was = await kept(db);
    await migrate(db);
    expect(await kept(db)).toEqual(was);
    expect(await rows(db, "SELECT DISTINCT tgenabled FROM pg_trigger WHERE tgname = 'cyc_frozen_plans'")).toEqual([
      { tgenabled: "O" },
    ]);
    await expect(
      db.exec(`UPDATE plan_activities SET start_time = '08:00' WHERE id = '${activityIds.split}'`),
    ).rejects.toThrow("A frozen plan can't be changed.");
    await expect(db.exec(`UPDATE plan_result_pnl SET activity_hours = 1 WHERE id = '${pnlIds.o1}'`)).rejects.toThrow(
      "can't be written by hand",
    );
  });

  it("drops on_water_minutes and on_water_hours, and their fields", async () => {
    const db = await before();
    await migrate(db);
    expect(
      await rows(
        db,
        `SELECT column_name FROM information_schema.columns
          WHERE column_name IN ('on_water_minutes', 'on_water_hours')`,
      ),
    ).toEqual([]);
    expect(await rows(db, "SELECT collection, field FROM directus_fields ORDER BY id")).toEqual([
      { collection: "plan_activities", field: "start_time" },
      { collection: "plan_result_pnl", field: "activity_hours" },
    ]);
  });

  it("does nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = { times: await times(db), hours: await hours(db) };
    await migrate(db);
    expect({ times: await times(db), hours: await hours(db) }).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await rows(db, `SELECT to_regclass('plan_activities') AS t`))[0]).toEqual({ t: null });
  });
});
