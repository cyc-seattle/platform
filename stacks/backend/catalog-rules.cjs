// A Directus hook. Installs the catalog's rules a schema can't declare: an offering has a Clubspot class only in a
// catalog session linked to a Clubspot session, one class in one catalog session has one offering, which a Clubspot
// registration entry finds by them, a catalog session linked to a Clubspot session is in that session's camp,
// deleting or changing a Clubspot link unlinks the offerings that hung on it, and a year has each term name once
// (cyc-seattle/platform#395, #430, #457), and a Form 990 line's part and line are unique. It also adds the Form 990
// lines its config lists, and links the accounts the glossary names migration listed to them (cyc-seattle/platform#478). The migrations that first made them return early on a new database, before the
// schema apply makes the tables, so this installs them at start, and again after each schema change, once the
// tables are there. The deploy fails unless every rule is in place (`CatalogRulesCheck`). CommonJS, with only Node's
// own modules.

// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const crypto = require("node:crypto");

// Long enough for a write in flight to commit, short enough not to hold up Directus's start.
const LOCK_TIMEOUT = "5s";

// The triggers' refusals, which databaseError turns into errors staff read.
const SQLSTATE = "CY002";
const NO_CLUBSPOT_SESSION =
  "This session isn't linked to Clubspot, so the offering can't have a Clubspot class. Link the session to its " +
  "Clubspot session first, or leave the class empty.";
const CAMP_SQLSTATE = "CY003";
const OTHER_CAMP =
  "This session's Clubspot session is in a different Clubspot camp. Pick that camp, or unlink the Clubspot " +
  "session first.";
const TERM_SQLSTATE = "CY004";
const SAME_TERM =
  "There's already a term with this year and name. A year has each term name once, and one term with no name.";
const REFUSALS = { [SQLSTATE]: NO_CLUBSPOT_SESSION, [CAMP_SQLSTATE]: OTHER_CAMP, [TERM_SQLSTATE]: SAME_TERM };
const quoted = (text) => `'${text.replaceAll("'", "''")}'`;

/** The columns the rules read, by table. */
const NEEDED = {
  offerings: ["id", "clubspot_class_id", "session_id"],
  clubspot_sessions: ["id", "camp_id"],
  clubspot_classes: ["id"],
  sessions: ["id", "clubspot_session_id", "clubspot_camp_id"],
  clubspot_camps: ["id"],
  terms: ["id", "year", "name"],
};

/** Where the glossary names migration (cyc0047) lists each account's Form 990 part and line. */
const FORM_990_SEED = "cyc_seed_form_990_accounts";
/** One Form 990 line for each part and line. */
const FORM_990_INDEX = "form_990_lines_part_line_unique";

/** Unlinks from their class the offerings `offerings` picks out of the row `row` (OLD or NEW). */
const unlink = (name, offerings, row) => `
CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $unlink$
BEGIN
  UPDATE offerings SET clubspot_class_id = NULL WHERE clubspot_class_id IS NOT NULL AND ${offerings};
  RETURN ${row};
END
$unlink$`;

const TRIGGERS = [
  // Deleting a Clubspot session, or a class.
  {
    name: "cyc_unlink_session_offerings",
    table: "clubspot_sessions",
    when: "BEFORE DELETE",
    offerings: "session_id IN (SELECT id FROM sessions WHERE clubspot_session_id = OLD.id)",
    row: "OLD",
  },
  {
    name: "cyc_unlink_class_offerings",
    table: "clubspot_classes",
    when: "BEFORE DELETE",
    offerings: "clubspot_class_id = OLD.id",
    row: "OLD",
  },
  // A catalog session moved to another Clubspot session, or off Clubspot: its classes were the old session's.
  {
    name: "cyc_unlink_relinked_session",
    table: "sessions",
    when: "AFTER UPDATE OF clubspot_session_id",
    condition: "OLD.clubspot_session_id IS DISTINCT FROM NEW.clubspot_session_id",
    offerings: "session_id = NEW.id",
    row: "NEW",
  },
];

/** Refuses an offering with a Clubspot class in a catalog session with no Clubspot session. */
const OFFERING_CLASS = `
CREATE OR REPLACE FUNCTION cyc_offering_class() RETURNS trigger LANGUAGE plpgsql AS $class$
BEGIN
  IF NEW.clubspot_class_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sessions WHERE id = NEW.session_id AND clubspot_session_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '${SQLSTATE}', MESSAGE = ${quoted(NO_CLUBSPOT_SESSION)};
  END IF;
  RETURN NEW;
END
$class$`;

/**
 * Gives a catalog session linked to a Clubspot session that session's camp when it has none, and refuses another. A
 * camp is read only while it exists, so a camp's delete, which empties its sessions' camps, can't put it back.
 */
const SESSION_CAMP = `
CREATE OR REPLACE FUNCTION cyc_session_camp() RETURNS trigger LANGUAGE plpgsql AS $camp$
DECLARE
  camp varchar;
BEGIN
  IF NEW.clubspot_session_id IS NOT NULL THEN
    SELECT c.id INTO camp FROM clubspot_sessions s JOIN clubspot_camps c ON c.id = s.camp_id
      WHERE s.id = NEW.clubspot_session_id;
    IF NEW.clubspot_camp_id IS NULL THEN
      NEW.clubspot_camp_id := camp;
    ELSIF camp IS NOT NULL AND NEW.clubspot_camp_id <> camp THEN
      RAISE EXCEPTION USING ERRCODE = '${CAMP_SQLSTATE}', MESSAGE = ${quoted(OTHER_CAMP)};
    END IF;
  END IF;
  RETURN NEW;
END
$camp$`;

/** Moves the catalog sessions linked to a Clubspot session that moves to another camp along with it. */
const FOLLOW_CAMP = `
CREATE OR REPLACE FUNCTION cyc_follow_clubspot_camp() RETURNS trigger LANGUAGE plpgsql AS $follow$
BEGIN
  UPDATE sessions SET clubspot_camp_id = NEW.camp_id WHERE clubspot_session_id = NEW.id;
  RETURN NEW;
END
$follow$`;

/**
 * Refuses a second term with a year and name, archived ones included, where no name is a name too. Directus can't
 * make two fields unique together.
 */
const ONE_TERM = `
CREATE OR REPLACE FUNCTION cyc_one_term() RETURNS trigger LANGUAGE plpgsql AS $term$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('cyc_terms|' || NEW.year, 0));
  IF EXISTS (
    SELECT 1 FROM terms WHERE id <> NEW.id AND year = NEW.year AND coalesce(name, '') = coalesce(NEW.name, '')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '${TERM_SQLSTATE}', MESSAGE = ${quoted(SAME_TERM)};
  END IF;
  RETURN NEW;
END
$term$`;

/**
 * Installs the rules, inside one transaction the caller opens. `db.query(sql)` returns rows;
 * `db.exec(sql)` runs one statement. Returns the tables whose columns don't all exist yet, and installs
 * nothing unless that's none. Adds only what's missing, so a start with every rule in place locks no table.
 */
async function installCatalogRules(db) {
  await db.exec(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
  // Serializes Directus's processes, which each install at startup.
  await db.exec("SELECT pg_advisory_xact_lock(hashtext('cyc_catalog_rules'))");
  const rows = await db.query(
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()",
  );
  const present = new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));
  const missing = Object.entries(NEEDED)
    .filter(([table, columns]) => columns.some((column) => !present.has(`${table}.${column}`)))
    .map(([table]) => table);
  if (missing.length > 0) return { missing, installed: [] };

  const installed = [];
  for (const sql of FUNCTIONS) await db.exec(sql);
  // Marks which rules these are, so the deploy can tell an older install from this one.
  await db.exec(`COMMENT ON FUNCTION cyc_session_camp() IS '${fingerprint()}'`);
  const triggers = new Set(
    (await db.query("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal")).map((row) => row.tgname),
  );
  for (const { name, table, when, condition } of TRIGGERS) {
    if (triggers.has(name)) continue;
    await db.exec(`CREATE TRIGGER ${name} ${when} ON ${table} FOR EACH ROW
      ${condition ? `WHEN (${condition})` : ""} EXECUTE FUNCTION ${name}()`);
    installed.push(name);
  }
  if (!triggers.has("cyc_offering_class")) {
    await db.exec(`CREATE TRIGGER cyc_offering_class BEFORE INSERT OR UPDATE OF clubspot_class_id, session_id
      ON offerings FOR EACH ROW EXECUTE FUNCTION cyc_offering_class()`);
    installed.push("cyc_offering_class");
  }
  if (!triggers.has("cyc_session_camp")) {
    await db.exec(`CREATE TRIGGER cyc_session_camp
      BEFORE INSERT OR UPDATE OF clubspot_session_id, clubspot_camp_id
      ON sessions FOR EACH ROW EXECUTE FUNCTION cyc_session_camp()`);
    installed.push("cyc_session_camp");
  }
  if (!triggers.has("cyc_one_term")) {
    await db.exec(`CREATE TRIGGER cyc_one_term BEFORE INSERT OR UPDATE OF year, name
      ON terms FOR EACH ROW EXECUTE FUNCTION cyc_one_term()`);
    installed.push("cyc_one_term");
  }
  if (!triggers.has("cyc_follow_clubspot_camp")) {
    await db.exec(`CREATE TRIGGER cyc_follow_clubspot_camp AFTER UPDATE OF camp_id ON clubspot_sessions FOR EACH ROW
      WHEN (OLD.camp_id IS DISTINCT FROM NEW.camp_id) EXECUTE FUNCTION cyc_follow_clubspot_camp()`);
    installed.push("cyc_follow_clubspot_camp");
  }
  const indexes = new Set(
    (await db.query("SELECT indexname FROM pg_indexes WHERE tablename = 'offerings'")).map((row) => row.indexname),
  );
  if (!indexes.has("offerings_clubspot_class_in_session_unique")) {
    // A Clubspot registration entry finds one offering by its class and its session's Clubspot session.
    await db.exec(`CREATE UNIQUE INDEX offerings_clubspot_class_in_session_unique
      ON offerings (clubspot_class_id, session_id) WHERE clubspot_class_id IS NOT NULL`);
    installed.push("offerings_clubspot_class_in_session_unique");
  }
  const lineIndexes = new Set(
    (await db.query("SELECT indexname FROM pg_indexes WHERE tablename = 'form_990_lines'")).map((row) => row.indexname),
  );
  // Its own, since the list came later than the rest.
  if (present.has("form_990_lines.part") && present.has("form_990_lines.line") && !lineIndexes.has(FORM_990_INDEX)) {
    await db.exec(`CREATE UNIQUE INDEX ${FORM_990_INDEX} ON form_990_lines (part, line)`);
    installed.push(FORM_990_INDEX);
  }
  return { missing: [], installed };
}

/**
 * Adds each of `lines` that form_990_lines lacks, links each lettered line to the line it's part of, then links each account the glossary names migration listed to the
 * line with its part and line, and drops the list, inside one transaction the caller opens, once the rules are in.
 * Returns how many lines it added, and the accounts it couldn't link, by number and name.
 */
async function seedForm990Lines(db, lines) {
  const [{ index }] = await db.query(`SELECT to_regclass('${FORM_990_INDEX}') IS NOT NULL AS index`);
  if (!index) return { added: 0, unlinked: [] };
  const values = lines.map((l) => `(${quoted(l.part)}, ${quoted(l.line)}, ${quoted(l.name)})`).join(", ");
  const added = await db.query(
    `INSERT INTO form_990_lines (id, part, line, name)
      SELECT gen_random_uuid(), v.part, v.line, v.name FROM (VALUES ${values}) AS v (part, line, name)
      ON CONFLICT (part, line) DO NOTHING RETURNING id`,
  );
  const parents = lines.filter((l) => l.parent !== undefined);
  if (parents.length > 0) {
    // A lettered line is part of its line, as on the form, so a report groups by that line without reading its number.
    await db.exec(
      `UPDATE form_990_lines c SET parent_id = p.id
        FROM (VALUES ${parents.map((l) => `(${quoted(l.part)}, ${quoted(l.line)}, ${quoted(l.parent)})`).join(", ")})
          AS v (part, line, parent)
        JOIN form_990_lines p ON p.part = v.part AND p.line = v.parent
        WHERE c.part = v.part AND c.line = v.line AND c.parent_id IS DISTINCT FROM p.id`,
    );
  }
  const [{ ready }] = await db.query(
    `SELECT to_regclass('${FORM_990_SEED}') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'accounts' AND column_name = 'form_990_line_id') AS ready`,
  );
  if (!ready) return { added: added.length, unlinked: [] };
  await db.exec(
    `UPDATE accounts a SET form_990_line_id = l.id FROM ${FORM_990_SEED} s
      JOIN form_990_lines l ON l.part = s.part AND l.line = s.line WHERE s.account_id = a.id`,
  );
  const unlinked = await db.query(
    `SELECT a.number, a.name, s.part, s.line FROM ${FORM_990_SEED} s JOIN accounts a ON a.id = s.account_id
      WHERE a.form_990_line_id IS NULL ORDER BY a.number`,
  );
  await db.exec(`DROP TABLE ${FORM_990_SEED}`);
  return { added: added.length, unlinked };
}

const FUNCTIONS = [
  ...TRIGGERS.map(({ name, offerings, row }) => unlink(name, offerings, row)),
  OFFERING_CLASS,
  SESSION_CAMP,
  FOLLOW_CAMP,
  ONE_TERM,
];
const INDEX = "offerings_clubspot_class_in_session_unique";
const RULES = [
  ...TRIGGERS.map(({ name }) => name),
  "cyc_offering_class",
  "cyc_session_camp",
  "cyc_follow_clubspot_camp",
  "cyc_one_term",
  INDEX,
  FORM_990_INDEX,
];

/** A hash of the rules' functions, which an install records, so the deploy knows they're this version's. */
function fingerprint() {
  return crypto.createHash("sha256").update(FUNCTIONS.join(";\n")).digest("hex");
}

/** Which rules are in place, by name, and the installed functions' fingerprint. */
async function catalogRulesStatus(db) {
  const [{ fingerprint: installed }] = await db.query(
    "SELECT obj_description(to_regproc('cyc_session_camp'), 'pg_proc') AS fingerprint",
  );
  const present = new Set([
    ...(await db.query("SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal")).map((row) => row.name),
    ...(await db.query("SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema()")).map(
      (row) => row.name,
    ),
  ]);
  return { fingerprint: installed ?? null, rules: Object.fromEntries(RULES.map((name) => [name, present.has(name)])) };
}

// Applying a schema emits these once it commits. A table it made may need the rules.
const SCHEMA_EVENTS = ["collections", "fields", "relations"].flatMap((scope) =>
  ["create", "update", "delete"].map((event) => `${scope}.${event}`),
);
// Coalesces the burst of events one schema apply emits into one install.
const DEBOUNCE_MS = 1000;

/** Directus's error for a write a trigger refused, with its message. */
function databaseError(error) {
  const message = REFUSALS[error?.code];
  if (message === undefined) return error;
  const refused = new Error(message);
  refused.name = "DirectusError";
  refused.code = "INVALID_PAYLOAD";
  refused.status = 400;
  refused.extensions = { reason: message };
  return refused;
}

function register({ action, filter, init }, { database, logger }) {
  // Written beside this file by `backend`, from ./form-990-lines.ts.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
  const { form990Lines } = require("./config.json");
  const connect = (trx) => ({
    query: async (sql) => (await trx.raw(sql)).rows,
    exec: (sql) => trx.raw(sql),
  });
  const install = async () => {
    try {
      const { missing, installed } = await database.transaction((trx) => installCatalogRules(connect(trx)));
      if (missing.length > 0) {
        logger.warn(`catalog-rules: not yet, since these tables lack columns: ${missing.join(", ")}`);
        return;
      } else if (installed.length > 0) {
        logger.info(`catalog-rules: installed ${installed.join(", ")}`);
      }
    } catch (error) {
      logger.error(error, "catalog-rules: couldn't install the catalog's rules");
      return;
    }
    try {
      const { added, unlinked } = await database.transaction((trx) => seedForm990Lines(connect(trx), form990Lines));
      if (added > 0) logger.info(`catalog-rules: added ${added} Form 990 lines`);
      for (const a of unlinked) {
        logger.warn(
          `catalog-rules: account ${a.number} ${a.name} is on Form 990 ${a.part} ${a.line}, which isn't a line`,
        );
      }
    } catch (error) {
      logger.error(error, "catalog-rules: couldn't add the Form 990 lines");
    }
  };
  let pending;
  const reinstall = () => {
    clearTimeout(pending);
    pending = setTimeout(install, DEBOUNCE_MS);
  };
  for (const event of SCHEMA_EVENTS) action(event, reinstall);
  init("app.after", install);
  filter("database.error", (error) => databaseError(error));
  // The deploy asks this whether every rule is in place. It answers with names and yes or no, never data.
  init("routes.custom.before", ({ app }) => {
    app.get("/catalog-rules/status", async (req, res) => {
      if (req.accountability?.admin !== true) {
        res.status(403).json({ errors: [{ message: "Only an admin can do this." }] });
        return;
      }
      try {
        res.json(await database.transaction((trx) => catalogRulesStatus(connect(trx))));
      } catch (error) {
        logger.error(error, "catalog-rules: couldn't read the catalog's rules");
        res.status(500).json({ errors: [{ message: "Couldn't read the catalog's rules." }] });
      }
    });
  });
}

module.exports = register;
module.exports.installCatalogRules = installCatalogRules;
module.exports.seedForm990Lines = seedForm990Lines;
module.exports.databaseError = databaseError;
module.exports.catalogRulesStatus = catalogRulesStatus;
module.exports.fingerprint = fingerprint;
