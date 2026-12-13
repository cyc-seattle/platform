import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0065-plan-created-fields.cjs";

// A database cyc0064 ran on has financial_plans.user_created and date_created but no record of them in
// directus_fields, so the schema apply failed making them again. In a real Postgres (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE financial_plans (id uuid PRIMARY KEY, name varchar(255), user_created uuid,
      date_created timestamp with time zone);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255),
      special varchar(64));
    INSERT INTO directus_fields (collection, field) VALUES ('financial_plans', 'name');
  `);
  return db;
}

const fields = async (db: PGlite) =>
  (
    await db.query<{ field: string; special: string | null }>(
      "SELECT field, special FROM directus_fields WHERE collection = 'financial_plans' ORDER BY field",
    )
  ).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the plan-created fields migration", { timeout: 30_000 }, () => {
  it("gives each column a bare record, for the schema apply to fill in", async () => {
    const db = await before();
    await migrate(db);
    expect(await fields(db)).toEqual([
      { field: "date_created", special: null },
      { field: "name", special: null },
      { field: "user_created", special: null },
    ]);
  });

  it("leaves a column's record alone when it has one", async () => {
    const db = await before();
    await db.exec(
      "INSERT INTO directus_fields (collection, field, special) VALUES ('financial_plans', 'user_created', 'user-created')",
    );
    await migrate(db);
    expect(await fields(db)).toEqual([
      { field: "date_created", special: null },
      { field: "name", special: null },
      { field: "user_created", special: "user-created" },
    ]);
  });

  it("changes nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await fields(db);
    await migrate(db);
    expect(await fields(db)).toEqual(once);
  });

  it("does nothing before cyc0064 has run", async () => {
    const db = await PGlite.create();
    await db.exec(`
      CREATE TABLE financial_plans (id uuid PRIMARY KEY);
      CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    `);
    await migrate(db);
    expect((await db.query("SELECT * FROM directus_fields")).rows).toEqual([]);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await db.query("SELECT to_regclass('directus_fields') AS t")).rows).toEqual([{ t: null }]);
  });
});
