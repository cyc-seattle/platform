import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { up } from "../stacks/backend/migrations/cyc0059-findings-without-dob.cjs";
import { parseDuplicatePersonFindingMemberIds } from "../src/syncs/clubspot/audit.ts";

// A duplicate_person finding's dates of birth go, and the finding keeps its members, status and fingerprint, in a real
// Postgres (PGlite).

const migrate = (db: PGlite) => up({ raw: (sql: string) => db.exec(sql) });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function before() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE audit_findings (
      id uuid PRIMARY KEY, kind varchar(255), detail text, status varchar(255), fingerprint varchar(255) UNIQUE
    );
    INSERT INTO audit_findings VALUES
      ('${id(1)}', 'duplicate_person', 'Pat Example: ${id(11)} (dob 2015-05-01), ${id(12)} (dob unknown)', 'approved', 'a'),
      ('${id(2)}', 'duplicate_person', '2 people: ${id(13)}, ${id(14)}', 'open', 'b'),
      ('${id(3)}', 'unlinked_participant', '${id(15)} (dob 2015-05-01)', 'open', 'c');
  `);
  return db;
}

const rows = async (db: PGlite, sql: string) => (await db.query(sql)).rows;

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the findings without dates of birth migration", { timeout: 30_000 }, () => {
  it("rewrites an old duplicate_person finding as the sync writes it now, and keeps its status and fingerprint", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, `SELECT detail, status, fingerprint FROM audit_findings WHERE id = '${id(1)}'`)).toEqual([
      { detail: `2 people: ${id(11)}, ${id(12)}`, status: "approved", fingerprint: "a" },
    ]);
    const [row] = (await rows(db, `SELECT detail FROM audit_findings WHERE id = '${id(1)}'`)) as { detail: string }[];
    expect(parseDuplicatePersonFindingMemberIds(row!.detail)).toEqual([id(11), id(12)]);
  });

  it("leaves a finding in the new format, or of another kind, as it was", async () => {
    const db = await before();
    await migrate(db);
    expect(await rows(db, `SELECT detail FROM audit_findings WHERE id <> '${id(1)}' ORDER BY id`)).toEqual([
      { detail: `2 people: ${id(13)}, ${id(14)}` },
      { detail: `${id(15)} (dob 2015-05-01)` },
    ]);
  });

  it("does the same when run again", async () => {
    const db = await before();
    await migrate(db);
    const once = await rows(db, `SELECT * FROM audit_findings ORDER BY id`);
    await migrate(db);
    expect(await rows(db, `SELECT * FROM audit_findings ORDER BY id`)).toEqual(once);
  });

  it("does nothing on a new database", async () => {
    const db = await PGlite.create();
    await migrate(db);
    expect(await rows(db, `SELECT to_regclass('audit_findings') AS t`)).toEqual([{ t: null }]);
  });
});
