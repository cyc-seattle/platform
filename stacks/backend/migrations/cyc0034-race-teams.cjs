// A Directus custom migration, mounted into Directus's migrations folder. Directus runs it once, at
// start, before it serves, and records it in directus_migrations. CommonJS, with no imports.
//
// A race team is a program group of kind Race team, with a row in race_teams (cyc-seattle/platform#404).
// Each team program joins the team in TEAMS whose Google Group it has, and a team program no team
// takes becomes a team of its own, by its name, so no one leaves a roster. A team in TEAMS is made
// only if a program joins it, or a team it holds is made. Each crew term on a team program moves to
// its team. It stops on a crew term or a Google Group on a program that isn't a team, which would
// have no team to move to.
//
// programs.team, programs.google_group_id and crew_terms.program_id stay until Sail Team stops
// reading them, so this leaves them as they are.
//
// The schema apply runs after this and refuses a column it didn't make without Directus's record of
// it, so this makes only the columns it fills, with their records, and the apply adds the rest.
//
// It's one statement, so Postgres runs it in one transaction. It does nothing once program_groups
// exists, or on a new database.

/** Each team: its name, its Google Group, the group it's part of, and its sort. */
const TEAMS = [
  ["Opti Race Team", "optis@cyccommunitysailing.org", null, 1],
  ["Doublehanded Race Team", "doublehanded@cyccommunitysailing.org", null, 2],
  ["J Pod", "j-pod@cyccommunitysailing.org", "Doublehanded Race Team", 1],
  ["K Pod", "k-pod@cyccommunitysailing.org", "Doublehanded Race Team", 2],
  ["L Pod", "l-pod@cyccommunitysailing.org", "Doublehanded Race Team", 3],
  ["420 Race Team", "420s@cyccommunitysailing.org", null, 3],
  ["ILCA Race Team", "ilcas@cyccommunitysailing.org", null, 4],
];

const literal = (value) => (value == null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`);
const teams = TEAMS.map(
  ([name, email, parent, sort]) => `(${literal(name)}, ${literal(email)}, ${literal(parent)}, ${sort})`,
);

const SQL = `
DO $migration$
DECLARE
  stranded integer;
BEGIN
  IF to_regclass('program_groups') IS NOT NULL OR to_regclass('google_groups') IS NULL
    OR to_regclass('crew_terms') IS NULL OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'programs' AND column_name = 'team'
    ) THEN
    RETURN;
  END IF;

  -- Only a team program's term or Google Group has a team to move to. Anything else would stop
  -- filling its Google Group without a word, so it stops the migration instead.
  SELECT count(*) INTO stranded FROM crew_terms term JOIN programs program ON program.id = term.program_id
    WHERE NOT program.team;
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0034: % crew terms are on a program that isn''t a team', stranded;
  END IF;
  SELECT count(*) INTO stranded FROM programs WHERE NOT team AND google_group_id IS NOT NULL;
  IF stranded > 0 THEN
    RAISE EXCEPTION 'cyc0034: % programs that aren''t teams have a Google Group', stranded;
  END IF;

  CREATE TABLE program_groups (
    id uuid PRIMARY KEY,
    name varchar(255) NOT NULL,
    kind varchar(255) NOT NULL,
    parent_id uuid CONSTRAINT program_groups_parent_id_foreign REFERENCES program_groups (id) ON DELETE RESTRICT,
    sort integer
  );
  CREATE TABLE race_teams (
    id uuid PRIMARY KEY,
    program_group_id uuid NOT NULL
      CONSTRAINT race_teams_program_group_id_unique UNIQUE
      CONSTRAINT race_teams_program_group_id_foreign REFERENCES program_groups (id) ON DELETE RESTRICT,
    google_group_id uuid CONSTRAINT race_teams_google_group_id_foreign REFERENCES google_groups (id) ON DELETE SET NULL
  );
  ALTER TABLE programs ADD COLUMN program_group_id uuid
    CONSTRAINT programs_program_group_id_foreign REFERENCES program_groups (id) ON DELETE SET NULL;
  ALTER TABLE crew_terms ADD COLUMN race_team_id uuid
    CONSTRAINT crew_terms_race_team_id_foreign REFERENCES race_teams (id) ON DELETE RESTRICT;

  CREATE TEMPORARY TABLE cyc_teams (name text PRIMARY KEY, email text, parent text, sort integer) ON COMMIT DROP;
  INSERT INTO cyc_teams VALUES ${teams.join(", ")};

  -- Each team program's team: the one with its Google Group, or its own.
  CREATE TEMPORARY TABLE cyc_team_programs ON COMMIT DROP AS
    SELECT program.id AS program_id, coalesce(team.name, program.name) AS team, program.google_group_id
      FROM programs program
      LEFT JOIN google_groups g ON g.id = program.google_group_id
      LEFT JOIN cyc_teams team ON team.email = lower(g.email)
      WHERE program.team;

  -- The teams programs join, and the teams those are part of.
  CREATE TEMPORARY TABLE cyc_made ON COMMIT DROP AS
    SELECT made.name, gen_random_uuid() AS group_id, gen_random_uuid() AS team_id, team.parent, team.sort,
      coalesce(
        (SELECT g.id FROM google_groups g WHERE lower(g.email) = team.email),
        (SELECT p.google_group_id FROM cyc_team_programs p WHERE p.team = made.name AND p.google_group_id IS NOT NULL LIMIT 1)
      ) AS google_group_id
      FROM (
        SELECT DISTINCT team AS name FROM cyc_team_programs
        UNION
        SELECT team.parent FROM cyc_teams team JOIN cyc_team_programs p ON p.team = team.name WHERE team.parent IS NOT NULL
      ) made
      LEFT JOIN cyc_teams team ON team.name = made.name;

  INSERT INTO program_groups (id, name, kind, sort) SELECT group_id, name, 'race_team', sort FROM cyc_made;
  INSERT INTO race_teams (id, program_group_id, google_group_id) SELECT team_id, group_id, google_group_id FROM cyc_made;
  UPDATE program_groups SET parent_id = parent.group_id
    FROM cyc_made child JOIN cyc_made parent ON parent.name = child.parent
    WHERE program_groups.id = child.group_id;
  UPDATE programs SET program_group_id = made.group_id
    FROM cyc_team_programs p JOIN cyc_made made ON made.name = p.team
    WHERE programs.id = p.program_id;
  UPDATE crew_terms SET race_team_id = made.team_id
    FROM cyc_team_programs p JOIN cyc_made made ON made.name = p.team
    WHERE crew_terms.program_id = p.program_id;

  -- Nested, because PL/pgSQL prepares a statement only when it reaches it, and a database without
  -- Directus has none of its tables.
  IF to_regclass('directus_fields') IS NOT NULL THEN
    INSERT INTO directus_collections (collection) VALUES ('program_groups'), ('race_teams');
    INSERT INTO directus_fields (collection, field, special) VALUES
      ('program_groups', 'id', 'uuid'),
      ('program_groups', 'name', NULL),
      ('program_groups', 'kind', NULL),
      ('program_groups', 'parent_id', 'm2o'),
      ('program_groups', 'sort', NULL),
      ('race_teams', 'id', 'uuid'),
      ('race_teams', 'program_group_id', 'm2o'),
      ('race_teams', 'google_group_id', 'm2o'),
      ('programs', 'program_group_id', 'm2o'),
      ('crew_terms', 'race_team_id', 'm2o');
    INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field) VALUES
      ('race_teams', 'program_group_id', 'program_groups', 'race_teams'),
      ('program_groups', 'parent_id', 'program_groups', 'children'),
      ('race_teams', 'google_group_id', 'google_groups', 'race_teams'),
      ('programs', 'program_group_id', 'program_groups', 'programs'),
      ('crew_terms', 'race_team_id', 'race_teams', 'crew_terms');
  END IF;
END
$migration$;
`;

async function up(knex) {
  await knex.raw(SQL);
}

// Nothing to undo: the old fields are left as they were.
async function down() {}

module.exports = { up, down, SQL, TEAMS };
