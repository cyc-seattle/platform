// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A duplicate_person finding raised before cyc-seattle/platform#509 lists each member as "<id> (dob <date>)", after the
// keeper's name, and every CRM user reads it. This rewrites it as the sync now writes it, "<n> people: <id>, <id>". It
// leaves the fingerprint, so it can't collide with a finding the sync raised since.
//
// It does nothing to a finding in the new format, or on a new database.

const SQL = `
DO $migration$
BEGIN
  IF to_regclass('audit_findings') IS NULL THEN
    RETURN;
  END IF;
  UPDATE audit_findings AS f
    SET detail = m.n || ' people: ' || m.ids
    FROM (
      SELECT id, count(*) AS n, string_agg(member[1], ', ' ORDER BY ordinality) AS ids
        FROM audit_findings,
          LATERAL regexp_matches(detail, '(\\S+) \\(dob [^)]*\\)', 'g') WITH ORDINALITY AS member
        WHERE kind = 'duplicate_person'
        GROUP BY id
    ) AS m
    WHERE f.id = m.id;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// One way: the dates of birth aren't kept.
async function down() {}

module.exports = { up, down, SQL };
