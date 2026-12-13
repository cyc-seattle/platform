import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0065-program-note.cjs";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";
import { database, schemas } from "./planning-database.ts";

// Each program's notes are joined into its one note, frozen plans' included, in a real Postgres (PGlite) with the
// frozen-plans hook's triggers on, and nothing else of it changes.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [organization, area, frozen, draft, frozenPlan, draftPlan, operations] = [
  id(1),
  id(2),
  id(3),
  id(4),
  id(5),
  id(6),
  id(7),
];

/** Each program's notes, as written. */
const NOTES = {
  several: ["1 Coach.", "1 RIB.", "2 club Sailqubes."],
  one: ["Up to 8 sailors."],
  long: ["x".repeat(140), "y".repeat(138)],
  blanks: ["", "  Summer only.  ", " "],
  empty: [],
  none: null,
  inDraft: ["Practice on Mondays.", "No practice on school holidays."],
} as const;
const programIds = Object.fromEntries(Object.keys(NOTES).map((name, i) => [name, id(100 + i)])) as Record<
  keyof typeof NOTES,
  string
>;

async function before() {
  const db = await database(frozenPlansConfig(schemas, false, "1.0.0+engine.abc"));
  await db.exec(`
    ALTER TABLE plan_programs DROP COLUMN note, ADD COLUMN notes json;
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    INSERT INTO directus_fields (collection, field) VALUES ('plan_programs', 'notes'), ('plan_programs', 'product_id');

    INSERT INTO organizations (id, name) VALUES ('${organization}', 'Test club');
    INSERT INTO program_areas (id, name) VALUES ('${area}', 'Area');
    INSERT INTO financial_plans (id, organization_id, fiscal_year, name, status) VALUES
      ('${frozen}', '${organization}', 2026, 'Frozen', 'draft'), ('${draft}', '${organization}', 2027, 'Draft', 'draft');
    INSERT INTO plans (id, financial_plan_id, kind, program_area_id) VALUES
      ('${operations}', '${frozen}', 'operations', NULL), ('${frozenPlan}', '${frozen}', 'program_area', '${area}'), ('${draftPlan}', '${draft}', 'program_area', '${area}');
  `);
  for (const [name, notes] of Object.entries(NOTES)) {
    const product = id(200 + Object.keys(NOTES).indexOf(name));
    await db.query("INSERT INTO products (id, name, kind, program_area_id) VALUES ($1, $2, 'program', $3)", [
      product,
      name,
      area,
    ]);
    await db.query(
      "INSERT INTO plan_programs (id, plan_id, product_id, sailors_per_coach, notes) VALUES ($1, $2, $3, 6, $4)",
      [
        programIds[name as keyof typeof NOTES],
        name === "inDraft" ? draftPlan : frozenPlan,
        product,
        notes === null ? null : JSON.stringify(notes),
      ],
    );
  }
  await db.exec(`UPDATE financial_plans SET status = 'frozen' WHERE id = '${frozen}'`);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;
const notes = async (db: PGlite) =>
  Object.fromEntries(
    (await rows(db, "SELECT id, note FROM plan_programs")).map((r) => [
      Object.keys(programIds).find((name) => programIds[name as keyof typeof NOTES] === r["id"]),
      r["note"],
    ]),
  );
const kept = (db: PGlite) =>
  rows(db, "SELECT to_jsonb(p) - ARRAY['note', 'notes'] AS row FROM plan_programs p ORDER BY id");
const columns = async (db: PGlite) =>
  (
    await rows(
      db,
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'plan_programs' AND column_name IN ('note', 'notes')`,
    )
  ).map((r) => r["column_name"]);

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the program-note migration", { timeout: 60_000 }, () => {
  it("joins each program's notes with semicolons, frozen plans' included", async () => {
    const db = await before();
    await migrate(db);
    expect(await notes(db)).toEqual({
      several: "1 Coach.; 1 RIB.; 2 club Sailqubes.",
      one: "Up to 8 sailors.",
      long: `${"x".repeat(140)}; ${"y".repeat(138)}`,
      blanks: "Summer only.",
      empty: null,
      none: null,
      inDraft: "Practice on Mondays.; No practice on school holidays.",
    });
  });

  it("drops the list of notes, and changes nothing else", async () => {
    const db = await before();
    const before_ = await kept(db);
    await migrate(db);
    expect(await kept(db)).toEqual(before_);
    expect(await columns(db)).toEqual(["note"]);
    expect((await rows(db, "SELECT field FROM directus_fields ORDER BY field")).map((r) => r["field"])).toEqual([
      "note",
      "product_id",
    ]);
  });

  it("leaves the frozen-plans triggers on", async () => {
    const db = await before();
    await migrate(db);
    await expect(
      db.query(`UPDATE plan_programs SET note = 'Changed' WHERE id = '${programIds.several}'`),
    ).rejects.toThrow();
    await db.query(`UPDATE plan_programs SET note = 'Changed' WHERE id = '${programIds.inDraft}'`);
  });

  it("fails, changing nothing, when a program's joined notes are over 280 characters", async () => {
    const db = await before();
    await db.query("UPDATE plan_programs SET notes = $1 WHERE id = $2", [
      JSON.stringify(["x".repeat(140), "y".repeat(139)]),
      programIds.inDraft,
    ]);
    await expect(migrate(db)).rejects.toThrow("over 280 characters");
    expect(await columns(db)).toEqual(["notes"]);
  });

  it("changes nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await notes(db);
    await migrate(db);
    expect(await notes(db)).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await db.query("SELECT to_regclass('plan_programs') AS t")).rows).toEqual([{ t: null }]);
  });
});
