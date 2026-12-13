import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0067-bonus-direct-costs.cjs";

// A bonus program's shared costs are a rate of its bonus direct costs, so its bonus MTDC goes, column and record, and
// the rest of its row stays. In a real Postgres (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });
const id = "00000000-0000-4000-8000-000000000001";

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE plan_result_bonus_programs (id uuid PRIMARY KEY, shared_cents integer, bonus_mtdc_cents integer);
    INSERT INTO plan_result_bonus_programs VALUES ('${id}', 250, 1000);
    CREATE TABLE directus_fields (id serial PRIMARY KEY, collection varchar(255), field varchar(255));
    INSERT INTO directus_fields (collection, field) VALUES
      ('plan_result_bonus_programs', 'shared_cents'), ('plan_result_bonus_programs', 'bonus_mtdc_cents');
  `);
  return db;
}

const state = async (db: PGlite) => ({
  rows: (await db.query("SELECT * FROM plan_result_bonus_programs")).rows,
  fields: (await db.query("SELECT field FROM directus_fields ORDER BY field")).rows,
});

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the bonus direct costs migration", { timeout: 30_000 }, () => {
  it("drops bonus MTDC and its record, and keeps the rest of the row", async () => {
    const db = await before();
    await migrate(db);
    expect(await state(db)).toEqual({ rows: [{ id, shared_cents: 250 }], fields: [{ field: "shared_cents" }] });
  });

  it("changes nothing when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await state(db);
    await migrate(db);
    expect(await state(db)).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect((await db.query("SELECT to_regclass('plan_result_bonus_programs') AS t")).rows).toEqual([{ t: null }]);
  });
});
