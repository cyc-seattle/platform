import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0055-retired-guard.cjs";

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

async function directus(versions: string[], collections: string[]) {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE directus_migrations (version varchar(255) PRIMARY KEY, name varchar(255));
    CREATE TABLE directus_collections (collection varchar(64) PRIMARY KEY);
  `);
  for (const version of versions) await db.query("INSERT INTO directus_migrations VALUES ($1, 'Made up')", [version]);
  for (const collection of collections) await db.query("INSERT INTO directus_collections VALUES ($1)", [collection]);
  return db;
}

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the retired migrations guard", { timeout: 30_000 }, () => {
  it("passes a new database, before the schema apply makes its collections", async () => {
    await expect(migrate(await directus([], []))).resolves.toBeUndefined();
  });

  it("passes a database that ran cyc0051", async () => {
    const db = await directus(["cyc0007", "cyc0051"], ["financial_plans"]);
    await expect(migrate(db)).resolves.toBeUndefined();
  });

  it("stops a database restored from before cyc0051", async () => {
    const db = await directus(["cyc0007", "cyc0050"], ["financial_plans"]);
    await expect(migrate(db)).rejects.toThrow(/before migration cyc0051/);
  });

  it("does nothing before Directus has a collections table", async () => {
    const db = await PGlite.create();
    await db.exec("CREATE TABLE directus_migrations (version varchar(255) PRIMARY KEY)");
    await expect(migrate(db)).resolves.toBeUndefined();
  });
});
