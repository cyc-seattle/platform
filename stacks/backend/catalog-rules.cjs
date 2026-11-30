// A Directus hook. Installs the catalog's rules a schema can't declare: an offering has a Clubspot class only in a
// catalog session linked to a Clubspot session, one class in one catalog session has one offering, which a Clubspot
// registration entry finds by them, a catalog session linked to a Clubspot session is in that session's camp, and
// deleting or changing a Clubspot link unlinks the offerings that hung on it (cyc-seattle/platform#395, #430). The migrations that first made them return early on a new database, before the
// schema apply makes the tables, so this installs them at start, and again after each schema change, once the
// tables are there. CommonJS, with no imports.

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
const REFUSALS = { [SQLSTATE]: NO_CLUBSPOT_SESSION, [CAMP_SQLSTATE]: OTHER_CAMP };
const quoted = (text) => `'${text.replaceAll("'", "''")}'`;

/** The columns the rules read, by table. */
const NEEDED = {
  offerings: ["id", "clubspot_class_id", "session_id"],
  clubspot_sessions: ["id", "camp_id"],
  clubspot_classes: ["id"],
  sessions: ["id", "clubspot_session_id", "clubspot_camp_id", "registration_form_id"],
  clubspot_camps: ["id"],
  registration_forms: ["id", "clubspot_camp_id"],
};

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
  ELSIF NEW.clubspot_camp_id IS NULL AND NEW.registration_form_id IS NOT NULL THEN
    -- Until the forms are dropped, a session a form-only writer makes, such as Sail Team's Sync from plan, takes its
    -- form's camp, so its offerings stay on sale (cyc-seattle/platform#430).
    SELECT c.id INTO camp FROM registration_forms f JOIN clubspot_camps c ON c.id = f.clubspot_camp_id
      WHERE f.id = NEW.registration_form_id;
    NEW.clubspot_camp_id := camp;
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
  for (const { name, offerings, row } of TRIGGERS) await db.exec(unlink(name, offerings, row));
  await db.exec(OFFERING_CLASS);
  await db.exec(SESSION_CAMP);
  await db.exec(FOLLOW_CAMP);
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
      BEFORE INSERT OR UPDATE OF clubspot_session_id, clubspot_camp_id, registration_form_id
      ON sessions FOR EACH ROW EXECUTE FUNCTION cyc_session_camp()`);
    installed.push("cyc_session_camp");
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
  return { missing: [], installed };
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
  const connect = (trx) => ({
    query: async (sql) => (await trx.raw(sql)).rows,
    exec: (sql) => trx.raw(sql),
  });
  const install = async () => {
    try {
      const { missing, installed } = await database.transaction((trx) => installCatalogRules(connect(trx)));
      if (missing.length > 0) {
        logger.warn(`catalog-rules: not yet, since these tables lack columns: ${missing.join(", ")}`);
      } else if (installed.length > 0) {
        logger.info(`catalog-rules: installed ${installed.join(", ")}`);
      }
    } catch (error) {
      logger.error(error, "catalog-rules: couldn't install the catalog's rules");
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
}

module.exports = register;
module.exports.installCatalogRules = installCatalogRules;
module.exports.databaseError = databaseError;
