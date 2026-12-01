import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0043-required-terms.cjs";

// Every offering is in a term (cyc-seattle/platform#457), in a real Postgres (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

async function before(rows: string) {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE plan_terms (id integer PRIMARY KEY);
    CREATE TABLE terms (id integer PRIMARY KEY);
    CREATE TABLE plan_offerings (id integer PRIMARY KEY, term_id integer REFERENCES plan_terms (id));
    CREATE TABLE offerings (id integer PRIMARY KEY, term_id integer REFERENCES terms (id) ON DELETE RESTRICT);
    INSERT INTO plan_terms VALUES (1);
    INSERT INTO terms VALUES (1);
    ${rows}
  `);
  return db;
}

const nullable = async (db: PGlite) =>
  (
    await db.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable FROM information_schema.columns
        WHERE column_name = 'term_id' ORDER BY table_name`,
    )
  ).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the required terms migration", { timeout: 30_000 }, () => {
  it("makes every offering's term required, once each is in one", async () => {
    const db = await before("INSERT INTO plan_offerings VALUES (1, 1); INSERT INTO offerings VALUES (1, 1);");
    await migrate(db);
    expect(await nullable(db)).toEqual([
      { table_name: "offerings", is_nullable: "NO" },
      { table_name: "plan_offerings", is_nullable: "NO" },
    ]);
    await expect(db.exec("INSERT INTO offerings VALUES (2, NULL)")).rejects.toThrow();
    await expect(db.exec("INSERT INTO plan_offerings VALUES (2, NULL)")).rejects.toThrow();
    // Again, as at the next start: nothing changes.
    await migrate(db);
  });

  it("stops on an offering in no term, and changes nothing", async () => {
    const db = await before(
      "INSERT INTO plan_offerings VALUES (1, NULL), (2, 1); INSERT INTO offerings VALUES (1, NULL), (2, NULL);",
    );
    await expect(migrate(db)).rejects.toThrow(
      "1 plan offerings and 2 catalog offerings are in no term (cyc-seattle/platform#457)",
    );
    expect(await nullable(db)).toEqual([
      { table_name: "offerings", is_nullable: "YES" },
      { table_name: "plan_offerings", is_nullable: "YES" },
    ]);
  });

  it("stops on offerings with no term_id yet, so it runs again once they have one", async () => {
    const db = await PGlite.create();
    await db.exec(
      "CREATE TABLE plan_offerings (id integer PRIMARY KEY); CREATE TABLE offerings (id integer PRIMARY KEY);",
    );
    await expect(migrate(db)).rejects.toThrow("offerings have no term yet");
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
  });
});
