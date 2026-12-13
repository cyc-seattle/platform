import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0064-plan-created.cjs";

// Each Financial Plan gets who added it and when from Directus's record of its create, in a real Postgres (PGlite),
// with a trigger named like the frozen-plans hook's that refuses every change to a frozen one.

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [draft, frozen, unrecorded, alice, bob] = [id(1), id(2), id(3), id(10), id(11)];

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, status varchar(255) NOT NULL, name varchar(255));
    CREATE TABLE directus_activity (id serial PRIMARY KEY, action varchar(45) NOT NULL, "user" uuid,
      "timestamp" timestamp with time zone NOT NULL, collection varchar(64) NOT NULL, item varchar(255) NOT NULL);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    INSERT INTO directus_fields (collection, field) VALUES ('financial_plans', 'name');

    INSERT INTO financial_plans VALUES ('${draft}', 'draft', 'Two coaches'), ('${frozen}', 'frozen', 'Budget'),
      ('${unrecorded}', 'draft', 'Old');
    INSERT INTO directus_activity (action, "user", "timestamp", collection, item) VALUES
      ('create', '${alice}', '2026-01-05T10:00:00Z', 'financial_plans', '${frozen}'),
      ('update', '${bob}', '2026-01-06T10:00:00Z', 'financial_plans', '${frozen}'),
      ('create', '${bob}', '2026-02-01T09:00:00Z', 'financial_plans', '${draft}'),
      ('create', '${alice}', '2026-02-01T09:00:00Z', 'plans', '${unrecorded}');

    CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.status = 'frozen' THEN RAISE EXCEPTION 'refused'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER cyc_frozen_plans BEFORE UPDATE OR DELETE ON financial_plans FOR EACH ROW EXECUTE FUNCTION refuse();
  `);
  return db;
}

const created = async (db: PGlite) =>
  (
    await db.query<{ id: string; user_created: string | null; date_created: Date | null }>(
      "SELECT id, user_created, date_created FROM financial_plans ORDER BY id",
    )
  ).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the plan-created migration", { timeout: 30_000 }, () => {
  it("fills in who added each Financial Plan and when, frozen ones included, from its create", async () => {
    const db = await before();
    await migrate(db);
    expect(await created(db)).toEqual([
      { id: draft, user_created: bob, date_created: new Date("2026-02-01T09:00:00Z") },
      { id: frozen, user_created: alice, date_created: new Date("2026-01-05T10:00:00Z") },
      { id: unrecorded, user_created: null, date_created: null },
    ]);
  });

  // Without them, the schema apply fails making the columns again (cyc0065).
  it("records the columns in directus_fields, once each", async () => {
    const db = await before();
    await migrate(db);
    await migrate(db);
    expect(
      (await db.query("SELECT field FROM directus_fields WHERE collection = 'financial_plans' ORDER BY field")).rows,
    ).toEqual([{ field: "date_created" }, { field: "name" }, { field: "user_created" }]);
  });

  it("leaves the frozen-plans trigger on", async () => {
    const db = await before();
    await migrate(db);
    await expect(db.query(`UPDATE financial_plans SET name = 'Changed' WHERE id = '${frozen}'`)).rejects.toThrow(
      "refused",
    );
  });

  it("changes nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await created(db);
    await db.exec(`UPDATE directus_activity SET "user" = '${alice}'`);
    await migrate(db);
    expect(await created(db)).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await db.query("SELECT to_regclass('financial_plans') AS t")).rows).toEqual([{ t: null }]);
  });
});
