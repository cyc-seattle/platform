// A Directus hook. Installs the catalog's rules a schema can't declare: an offering links its Clubspot
// class and session together, or neither, and one class and session have one offering
// (cyc-seattle/platform#395). Until the offering's own Clubspot session goes (cyc-seattle/platform#430), it and
// the offering's catalog session are kept in step, since clubspot-sync matches sign-ups through the latter. The migrations that first made them return early on a new database,
// before the schema apply makes the tables, so this installs them at start, and again after each
// schema change, once the tables are there. CommonJS, with no imports.

// Long enough for a write in flight to commit, short enough not to hold up Directus's start.
const LOCK_TIMEOUT = "5s";

// The trigger's refusal, which databaseError turns into an error staff read.
const SQLSTATE = "CY002";
const NO_CLUBSPOT_SESSION =
  "This session isn't linked to Clubspot, so the offering can't have a Clubspot class. Link the session to its " +
  "Clubspot session first, or leave the class empty.";

/** The columns the rules read, by table. */
const NEEDED = {
  offerings: ["id", "clubspot_class_id", "clubspot_session_id", "session_id"],
  clubspot_sessions: ["id"],
  clubspot_classes: ["id"],
  sessions: ["id", "clubspot_session_id"],
};

/** Deleting a Clubspot class or session unlinks its offerings from both, so none keeps half a link. */
const unlink = (name, column) => `
CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $unlink$
BEGIN
  UPDATE offerings SET clubspot_class_id = NULL, clubspot_session_id = NULL WHERE ${column} = OLD.id;
  RETURN OLD;
END
$unlink$`;

/**
 * An offering linked to a Clubspot session the old way goes in that session's catalog session, once there is one:
 * clubspot-sync makes a missing one, named by the catalog's rules. One given a catalog session takes the session's
 * Clubspot session if it's linked to a class, and is unlinked from Clubspot if the session has none. Step 7 of
 * cyc-seattle/platform#430 drops this before it drops the offering's own Clubspot session.
 */
const SESSION = `
CREATE OR REPLACE FUNCTION cyc_offering_session() RETURNS trigger LANGUAGE plpgsql AS $session$
DECLARE
  linked varchar;
  target uuid;
BEGIN
  SELECT clubspot_session_id INTO linked FROM sessions WHERE id = NEW.session_id;
  IF (TG_OP = 'INSERT' AND NEW.clubspot_session_id IS NULL) OR (TG_OP = 'UPDATE'
      AND NEW.session_id IS DISTINCT FROM OLD.session_id
      AND NEW.clubspot_session_id IS NOT DISTINCT FROM OLD.clubspot_session_id) THEN
    IF NEW.clubspot_class_id IS NULL THEN
      NEW.clubspot_session_id := NULL;
    ELSIF linked IS NULL AND TG_OP = 'INSERT' AND NEW.session_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '${SQLSTATE}', MESSAGE = '${NO_CLUBSPOT_SESSION.replaceAll("'", "''")}';
    ELSIF linked IS NULL THEN
      NEW.clubspot_class_id := NULL;
      NEW.clubspot_session_id := NULL;
    ELSE
      NEW.clubspot_session_id := linked;
    END IF;
    RETURN NEW;
  END IF;
  -- Unlinking from Clubspot leaves the offering in its catalog session.
  IF NEW.clubspot_session_id IS NULL OR linked IS NOT DISTINCT FROM NEW.clubspot_session_id THEN
    RETURN NEW;
  END IF;
  SELECT id INTO target FROM sessions WHERE clubspot_session_id = NEW.clubspot_session_id;
  IF target IS NOT NULL THEN
    NEW.session_id := target;
  END IF;
  RETURN NEW;
END
$session$`;

const TRIGGERS = [
  { name: "cyc_unlink_session_offerings", table: "clubspot_sessions", column: "clubspot_session_id" },
  { name: "cyc_unlink_class_offerings", table: "clubspot_classes", column: "clubspot_class_id" },
];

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
  for (const { name, column } of TRIGGERS) await db.exec(unlink(name, column));
  const triggers = new Set(
    (await db.query("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal")).map((row) => row.tgname),
  );
  for (const { name, table } of TRIGGERS) {
    if (triggers.has(name)) continue;
    await db.exec(`CREATE TRIGGER ${name} BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    installed.push(name);
  }
  await db.exec(SESSION);
  if (!triggers.has("cyc_offering_session")) {
    await db.exec(`CREATE TRIGGER cyc_offering_session BEFORE INSERT OR UPDATE OF clubspot_session_id, session_id
      ON offerings FOR EACH ROW EXECUTE FUNCTION cyc_offering_session()`);
    installed.push("cyc_offering_session");
  }
  const constraints = new Set(
    (await db.query("SELECT conname FROM pg_constraint WHERE conrelid = 'offerings'::regclass")).map(
      (row) => row.conname,
    ),
  );
  if (!constraints.has("offerings_class_with_session")) {
    await db.exec(`ALTER TABLE offerings ADD CONSTRAINT offerings_class_with_session
      CHECK ((clubspot_class_id IS NULL) = (clubspot_session_id IS NULL))`);
    installed.push("offerings_class_with_session");
  }
  const indexes = new Set(
    (await db.query("SELECT indexname FROM pg_indexes WHERE tablename = 'offerings'")).map((row) => row.indexname),
  );
  if (!indexes.has("offerings_clubspot_class_session_unique")) {
    // A Clubspot registration entry finds one offering by its class and session.
    await db.exec(`CREATE UNIQUE INDEX offerings_clubspot_class_session_unique
      ON offerings (clubspot_class_id, clubspot_session_id) WHERE clubspot_class_id IS NOT NULL`);
    installed.push("offerings_clubspot_class_session_unique");
  }
  return { missing: [], installed };
}

// Applying a schema emits these once it commits. A table it made may need the rules.
const SCHEMA_EVENTS = ["collections", "fields", "relations"].flatMap((scope) =>
  ["create", "update", "delete"].map((event) => `${scope}.${event}`),
);
// Coalesces the burst of events one schema apply emits into one install.
const DEBOUNCE_MS = 1000;

/** Directus's error for a write the trigger refused, with its message. */
function databaseError(error) {
  if (error?.code !== SQLSTATE) return error;
  const refused = new Error(NO_CLUBSPOT_SESSION);
  refused.name = "DirectusError";
  refused.code = "INVALID_PAYLOAD";
  refused.status = 400;
  refused.extensions = { reason: NO_CLUBSPOT_SESSION };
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
