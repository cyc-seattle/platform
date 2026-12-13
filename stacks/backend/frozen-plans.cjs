// A Directus hook extension, mounted into Directus as-is: CommonJS, with no imports, since an
// extension's folder has no node_modules of its own.
//
// Keeps a frozen Financial Plan, and every plan in it, from changing, for every user, admins
// included (docs/planning-schema.md), apart from its name, its note, the date it's active from,
// and whether it's archived. Freezing is one way (cyc-seattle/platform#540). Its filters refuse such a request with a clear 403, and stamp who froze a
// Financial Plan. Directus skips filters on some paths, such as a flow's data steps, so the
// database triggers it installs refuse the same writes on every path.
// The same triggers refuse a budget line on an asset account, which goes in the capital list instead, or an account
// becoming an asset while budget lines are on it, and a cost on the whole club, which goes on a program, a pool or
// Fundraising instead, and rank a capital item added with no rank after its plan's others.
// It also copies a new Financial Plan's parent into it, and works out its results: a draft's again
// after each change to what they're worked out from, the engine included, and a frozen one's once, when it's frozen.
// It saves a checkpoint of a draft, a copy kept like a frozen plan, with its results worked out once
// (cyc-seattle/platform#547).

// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const crypto = require("node:crypto");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const path = require("node:path");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const url = require("node:url");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const workerThreads = require("node:worker_threads");

const PLANS = "plans";
// Written last when a Financial Plan's results go in, so one that has it has them all.
const RESULTS = "plan_results";
const SETS = "financial_plans";
const OFFERINGS = "plan_offerings";
const CATALOG_OFFERINGS = "offerings";
const PLAN_SESSIONS = "plan_sessions";
const PLAN_TERMS = "plan_terms";
const ACCOUNTS = "accounts";
const BUDGET_LINES = "plan_budget_lines";
const LABOR_LINES = "plan_labor_lines";
const CAPITAL_ITEMS = "plan_capital_items";
const REVENUE_CHARGES = "plan_revenue_charges";
const POOLS = "plan_pools";

const REFUSED = "A frozen plan can't be changed. Start a new Financial Plan from the one it's in.";
const NOT_EDITOR = "Only someone who can edit this Financial Plan can do this.";
const NOT_DRAFT = "Only a draft's numbers can be worked out again.";
const PLAN_STAYS = "A plan can't move to another Financial Plan.";
const ROW_STAYS = "A plan row can't move to another plan. Copy it into that plan instead.";
const SAME_PLAN = "A plan row can only link to rows in its own Financial Plan.";
const AREA_NAMED = "A program area's plan names its program area, and an Operations Plan names none.";
const RESULTS_BY_HOOK = "A Financial Plan's results are worked out from its plans, and can't be written by hand.";
const NEW_SET_DRAFT = "A new Financial Plan starts as a draft.";
const SET_STAYS =
  "A frozen Financial Plan can't be changed, apart from its name, its note, the date it's active from, and whether it's archived. Start a new one from it.";
const SET_FIXED = "A Financial Plan's organization, year, and parent can't change.";
const PARENT_SAME_ORGANIZATION = "A Financial Plan can only start from one for the same organization.";
const NEEDS_OPERATIONS = "A Financial Plan needs an Operations Plan before it's frozen.";
const PLANS_FIXED = "A frozen Financial Plan's plans can't change. Start a new Financial Plan from it.";
const ONE_PER_AREA = "A Financial Plan holds one Operations Plan, and at most one Program Plan for each program area.";
const ONE_PER_DATE = "Another Financial Plan for the year is already active from that date.";
const IN_FORCE_NOT_ARCHIVED = "The plan in force can't be archived, and nor can one active from a later date.";
const ARCHIVED_NOT_ACTIVE = "An archived Financial Plan can't be made active. Bring it back from the archive first.";
const ACTIVE_STAYS = "An active Financial Plan can't be deleted. Clear the date it's active from first.";
const BONUS_IN_OPERATIONS = "A bonus goes in the Operations Plan.";
const SHORT_NOTES = "Each note is one line of at most 280 characters.";
const CAPITAL_IN_LIST =
  "A purchase on an asset account goes in the capital list, where it has a rank. Add it there, not as a budget line.";
const ASSET_WITH_LINES =
  "An account with budget lines can't become an asset account. Move its lines to the capital list first.";
const COST_ON_CLUB =
  "A cost goes on a program, a program area, a pool, or Fundraising, not the whole club. Charge it to where it belongs.";
const CLUB_LINES_STAY =
  "An account with budget lines on the whole club can't become an expense account. Move those lines first.";
const ONE_TERM_NAME =
  "An Operations Plan has each term name once, and one term with no name, which covers the whole year.";
const NEEDS_PRODUCT = "A planned offering needs a program or product, or a catalog offering to take one from.";
const WRITE_BACK_ADMIN = "Only a Plan Admin can link a frozen plan to the catalog.";
const NOT_PLAN_WRITER =
  "Only a Plan Writer can change a Program Plan's rows, apart from the catalog row Sync from plan links them to.";
const ACTUAL_PRODUCT = "A planned offering can only link to a catalog offering of its own program.";
const ACTUAL_DATES = "A planned session can only link to a catalog session whose dates overlap its own.";
const ACTUAL_TERM = "A plan's term can only link to the catalog term with its year and name.";
const CHECKPOINT_STAYS =
  "A checkpoint can't be changed, apart from its name, its note, and whether it's archived. Start a new draft from it.";
const HAS_CHECKPOINTS = "A draft with checkpoints can't be deleted. Archive it instead.";
const CHECKPOINT_SAVED = "A checkpoint is saved from a draft. A Financial Plan can't become one.";
const CHECKPOINT_NOTE = 'A checkpoint needs a note of up to 280 characters, such as "Before Summer staffing changes".';
const NOT_DRAFT_CHECKPOINT = "Only a draft can have a checkpoint saved.";

/**
 * The one field each plan row lets change in a frozen Financial Plan: the actual it became, which Sync from plan
 * writes back once it makes it (cyc-seattle/platform#430).
 */
const ACTUAL_LINKS = { [OFFERINGS]: "offering_id", [PLAN_SESSIONS]: "session_id", [PLAN_TERMS]: "term_id" };

/** What a frozen Financial Plan lets change: its name, its note, the date it's active from, and whether it's archived. */
const SET_EDITABLE = ["name", "note", "effective_from", "archived_at"];
/** What a checkpoint lets change. It's never in force, so it has no date. */
const CHECKPOINT_EDITABLE = ["name", "note", "archived_at"];
const CHECKPOINT = "checkpoint";

/** The plan rows only an Operations Plan holds, which the database refuses in a Program Plan. */
const OPERATIONS_ONLY_ROWS = ["plan_bonus_owners", "plan_bonus_owner_products"];

/** Each reason a trigger gives, which the hook answers with its status. */
const REASONS = {
  [REFUSED]: 403,
  [SET_STAYS]: 403,
  [PLANS_FIXED]: 403,
  [ACTIVE_STAYS]: 403,
  [RESULTS_BY_HOOK]: 403,
  [PLAN_STAYS]: 400,
  [ROW_STAYS]: 400,
  [SAME_PLAN]: 400,
  [AREA_NAMED]: 400,
  [NEW_SET_DRAFT]: 400,
  [SET_FIXED]: 400,
  [PARENT_SAME_ORGANIZATION]: 400,
  [NEEDS_OPERATIONS]: 400,
  [ONE_PER_AREA]: 400,
  [ONE_PER_DATE]: 400,
  [IN_FORCE_NOT_ARCHIVED]: 400,
  [ARCHIVED_NOT_ACTIVE]: 400,
  [BONUS_IN_OPERATIONS]: 400,
  [SHORT_NOTES]: 400,
  [CAPITAL_IN_LIST]: 400,
  [ASSET_WITH_LINES]: 400,
  [COST_ON_CLUB]: 400,
  [CLUB_LINES_STAY]: 400,
  [ONE_TERM_NAME]: 400,
  [CHECKPOINT_STAYS]: 403,
  [HAS_CHECKPOINTS]: 403,
  [CHECKPOINT_SAVED]: 400,
};
/** The SQLSTATE every trigger raises, so the hook can tell its refusals from other errors. */
const SQLSTATE = "CY001";

/** Whether a Financial Plan's status is frozen. */
function isFrozen(status) {
  return status === "frozen";
}

/** Whether a Financial Plan never changes: a frozen one, or a checkpoint. */
function isKept(status) {
  return isFrozen(status) || status === CHECKPOINT;
}

/** The reason to refuse a change to these kept Financial Plans: a checkpoint's, or else a frozen one's. */
function keptReason(sets, frozenReason) {
  return sets.some((set) => set.status === CHECKPOINT) ? CHECKPOINT_STAYS : frozenReason;
}

/** A `DirectusError` by duck type, which Directus's error handler answers with its status. */
function refuse(reason, status = 403) {
  const error = new Error(reason);
  error.name = "DirectusError";
  error.code = status === 403 ? "FORBIDDEN" : "INVALID_PAYLOAD";
  error.status = status;
  error.extensions = { reason };
  return error;
}

/** A many-to-one's key, whether the payload gives the key or a nested row. */
function keyOf(value) {
  return value !== null && typeof value === "object" ? value.id : value;
}

/** A payload without the fields only the hook stamps. */
function unstamped(payload, fields) {
  const rest = { ...payload };
  for (const field of fields) delete rest[field];
  return rest;
}

/**
 * Checks one write, and returns the payload to write. `event` is `create`, `update`, or `delete`;
 * `keys` are the rows an update or delete touches. `lookup` reads the database:
 * - `planIds(collection, keys)`: the `plan_id` of each row
 * - `plans(ids)`: each plan's `id`, `financial_plan_id`, `kind`, and `program_area_id`
 * - `sets(ids)`: each Financial Plan's `id`, `status`, `archived_at`, and `fiscal_year`
 * - `checkpointsOf(ids)`: the checkpoints saved from these Financial Plans
 * - `deletesFrozen(user)`: whether this user may delete a frozen Financial Plan, which only dev allows
 * - `holds(user, name)`: whether this user holds the policy named `name`
 * - `rows(collection, keys)`: each planned offering's `product_id`, each planned session's dates, or each plan
 *   term's `name` and its Financial Plan's `fiscal_year`
 * - `actual(collection, id)`: the catalog offering's `product_id`, the catalog session's dates, or the catalog
 *   term's `year` and `name`
 */
async function guard({ collection, event, payload, keys = [], user, admin = false, now }, config, lookup) {
  const keptSets = async (ids) =>
    ids.length === 0 ? [] : (await lookup.sets(ids)).filter((set) => isKept(set.status));
  const keptSetsOf = async (planIds) =>
    planIds.length === 0
      ? []
      : keptSets([...new Set((await lookup.plans(planIds)).map((plan) => plan.financial_plan_id))]);

  if (collection === PLANS) {
    const current = event === "create" ? [] : await lookup.plans(keys);
    const sets = current.map((plan) => plan.financial_plan_id);
    if (event === "create") sets.push(keyOf(payload.financial_plan_id));
    const kept = await keptSets([...new Set(sets.filter(Boolean))]);
    if (kept.length > 0) {
      if (event !== "delete" || !(await lookup.deletesFrozen(user))) throw refuse(keptReason(kept, PLANS_FIXED));
    }
    if (event === "delete") return payload;
    if (event === "update" && "financial_plan_id" in payload) {
      if (current.some((plan) => plan.financial_plan_id !== keyOf(payload.financial_plan_id)))
        throw refuse(PLAN_STAYS, 400);
    }
    for (const plan of event === "create" ? [{}] : current) {
      const kind = "kind" in payload ? payload.kind : plan.kind;
      const area = keyOf("program_area_id" in payload ? payload.program_area_id : plan.program_area_id) ?? null;
      if ((kind === "program_area") !== (area !== null)) throw refuse(AREA_NAMED, 400);
    }
    return payload;
  }

  if (collection === SETS) {
    const stamps = ["frozen_by", "frozen_at"];
    if (event === "create") {
      if ((payload.status ?? "draft") !== "draft") throw refuse(NEW_SET_DRAFT, 400);
      return unstamped(payload, stamps);
    }
    if (event === "delete") {
      const kept = await keptSets(keys);
      if (kept.length > 0 && !(await lookup.deletesFrozen(user))) throw refuse(keptReason(kept, SET_STAYS));
      if (keys.length > 0 && (await lookup.checkpointsOf(keys)).length > 0) throw refuse(HAS_CHECKPOINTS);
      return payload;
    }
    // The triggers check the dates it's active from, and archiving, against the other Financial Plans.
    const sets = await lookup.sets(keys);
    if (sets.some((set) => set.status === CHECKPOINT)) {
      const changed = Object.keys(payload).filter((field) => !(field === "status" && payload.status === CHECKPOINT));
      if (changed.some((field) => !CHECKPOINT_EDITABLE.includes(field))) throw refuse(CHECKPOINT_STAYS);
      if ("status" in payload && sets.some((set) => set.status !== payload.status)) throw refuse(CHECKPOINT_STAYS);
      return payload;
    }
    if (sets.some((set) => isFrozen(set.status))) {
      // Only its name and note change, such as "Reviewed with the board", and when it's active, and whether it's archived.
      const changed = Object.keys(payload).filter((field) => !(field === "status" && payload.status === "frozen"));
      if (changed.some((field) => !SET_EDITABLE.includes(field))) throw refuse(SET_STAYS);
      // A draft changed with a frozen one is refused too, rather than frozen without its stamps.
      if ("status" in payload && sets.some((set) => set.status !== payload.status)) throw refuse(SET_STAYS);
      return payload;
    }
    const rest = unstamped(payload, stamps);
    if (rest.status === CHECKPOINT) throw refuse(CHECKPOINT_SAVED, 400);
    if (rest.status !== "frozen") return rest;
    return { ...rest, frozen_by: user ?? null, frozen_at: now };
  }

  if (config.results.includes(collection)) {
    if (event === "delete" && (await lookup.deletesFrozen(user))) return payload;
    throw refuse(RESULTS_BY_HOOK);
  }
  if (!config.rows.includes(collection)) return payload;
  const ids = event === "create" ? [] : await lookup.planIds(collection, keys);
  if (event !== "delete" && payload.plan_id !== undefined) ids.push(keyOf(payload.plan_id));
  const actual = ACTUAL_LINKS[collection];
  const holds = async (name) => admin || (await lookup.holds(user, name));
  if (actual && event !== "delete") {
    // Plan Admin's update of these covers every plan, for the write-back (cyc-seattle/platform#430), but outside the
    // Operations Plan only a Plan Writer changes the rest.
    const onlyActual = Object.keys(payload).every((field) => field === actual);
    const outsideOperations = (await lookup.plans([...new Set(ids.filter(Boolean))])).some(
      (p) => p.kind !== "operations",
    );
    if (event === "update" && !onlyActual && outsideOperations && !(await holds("Plan Writer")))
      throw refuse(NOT_PLAN_WRITER);
    if (payload[actual] != null) await checkActual(collection, payload, event === "create" ? [] : keys, lookup);
  }
  const kept = await keptSetsOf([...new Set(ids.filter(Boolean))]);
  if (kept.length > 0) {
    // Sync from plan writes back only to a frozen plan, never a checkpoint.
    const writesBack = actual && Object.keys(payload).every((field) => field === actual);
    if (event === "update" && writesBack && kept.every((set) => isFrozen(set.status))) {
      if (!(await holds("Plan Admin"))) throw refuse(WRITE_BACK_ADMIN);
      return payload;
    }
    if (event !== "delete" || !(await lookup.deletesFrozen(user))) throw refuse(keptReason(kept, REFUSED));
  }
  return payload;
}

/**
 * Refuses linking a planned row to a catalog row that can't be what it became: a catalog offering of another
 * program, a catalog session whose dates don't overlap the planned session's, or a catalog term of another year or
 * name.
 */
async function checkActual(collection, payload, keys, lookup) {
  const linked = await lookup.actual(collection, keyOf(payload[ACTUAL_LINKS[collection]]));
  if (!linked) return;
  const planned = [...(await lookup.rows(collection, keys)).map((row) => ({ ...row, ...payload }))];
  if (keys.length === 0) planned.push(payload);
  for (const row of planned) {
    if (collection === OFFERINGS) {
      const product = keyOf(row.product_id);
      if (product != null && linked.product_id !== product) throw refuse(ACTUAL_PRODUCT, 400);
    } else if (collection === PLAN_TERMS) {
      // A new plan term's year is its plan's Financial Plan's.
      let year = row.fiscal_year;
      if (year == null && row.plan_id != null) {
        const [plan] = await lookup.plans([keyOf(row.plan_id)]);
        year = plan ? (await lookup.sets([plan.financial_plan_id]))[0]?.fiscal_year : undefined;
      }
      if (linked.year !== year || (linked.name || null) !== (row.name || null)) throw refuse(ACTUAL_TERM, 400);
    } else if (row.starts_on && row.ends_on && linked.starts_on && linked.ends_on) {
      const [starts, ends] = [dateString(row.starts_on), dateString(row.ends_on)];
      if (dateString(linked.ends_on) < starts || dateString(linked.starts_on) > ends) throw refuse(ACTUAL_DATES, 400);
    }
  }
}

/**
 * A new plan offering with its product and planned session, when it gives only its catalog offering, as Sail Team
 * and the allocate-plan skill did before plan_sessions (cyc-seattle/platform#430). The product is the catalog
 * offering's. The planned session is the plan's one with its catalog session's name and dates, else a new one.
 */
/**
 * A new capital item with no rank, ranked after its plan's others. Directus refuses a required field left empty before
 * the trigger that does the same can fill it. `db` is the create's transaction, which holds the trigger's lock.
 */
async function withRank(payload, db) {
  const planId = keyOf(payload.plan_id);
  if (payload.sort != null || !planId) return payload;
  await db.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`cyc_plan_capital|${planId}`]);
  const ranks = (await db(CAPITAL_ITEMS).select("sort").where("plan_id", planId)).map((row) => row.sort ?? 0);
  return { ...payload, sort: Math.max(0, ...ranks) + 1 };
}

async function withPlanned(payload, db) {
  const has = (field) => payload[field] != null;
  if (has("product_id") && has("plan_session_id")) return payload;
  const offeringId = keyOf(payload.offering_id) ?? null;
  if (offeringId === null) {
    if (!has("product_id")) throw refuse(NEEDS_PRODUCT, 400);
    return payload;
  }
  const offering = await db(CATALOG_OFFERINGS).where("id", offeringId).first();
  // A catalog offering that isn't there is refused by its foreign key.
  if (!offering) return payload;
  const filled = { ...payload };
  if (!has("product_id")) filled.product_id = offering.product_id;
  const planId = keyOf(payload.plan_id);
  if (has("plan_session_id") || !planId) return filled;
  const { name, starts_on, ends_on } = await db("sessions").where("id", offering.session_id).first();
  const found = await db(PLAN_SESSIONS)
    .where("plan_id", planId)
    .where("name", name)
    .where("starts_on", starts_on)
    .where("ends_on", ends_on)
    .first();
  if (found) return { ...filled, plan_session_id: found.id };
  const id = crypto.randomUUID();
  await db(PLAN_SESSIONS).insert({
    id,
    plan_id: planId,
    name,
    starts_on,
    ends_on,
    session_id: offering.session_id,
  });
  return { ...filled, plan_session_id: id };
}

/** Directus's error for a write a trigger refused, with what it found, such as which area. */
function databaseError(error) {
  if (error?.code === SQLSTATE) {
    // knex puts the statement before the trigger's message.
    const reason = Object.keys(REASONS).find((known) => String(error.message).endsWith(known));
    if (!reason) return error;
    return refuse(error.detail ? `${reason} ${error.detail}` : reason, REASONS[reason]);
  }
  return error;
}

const literal = (text) => `'${text.replaceAll("'", "''")}'`;
const raise = (reason) => `RAISE EXCEPTION USING ERRCODE = '${SQLSTATE}', MESSAGE = ${literal(reason)}`;

/** The columns the row trigger reads beyond a row's links, by table. */
const ROW_COLUMNS = {
  [BUDGET_LINES]: ["account_id", "cost_center_type"],
  [LABOR_LINES]: ["cost_center_type"],
  [CAPITAL_ITEMS]: ["sort"],
};

/** The columns each trigger reads, by table. The triggers wait until every one exists. */
function columnsNeeded(config) {
  return {
    [PLANS]: ["id", "financial_plan_id", "kind", "program_area_id", "notes"],
    [SETS]: [
      "id",
      "organization_id",
      "fiscal_year",
      "status",
      "parent_id",
      "frozen_by",
      "frozen_at",
      "archived_at",
      "effective_from",
    ],
    [ACCOUNTS]: ["id", "type"],
    ...Object.fromEntries(config.results.map((table) => [table, ["id", "financial_plan_id"]])),
    ...Object.fromEntries(
      config.rows.map((table) => [
        table,
        ["id", "plan_id", ...Object.keys(config.links[table] ?? {}), ...(ROW_COLUMNS[table] ?? [])],
      ]),
    ),
  };
}

/** SQL that refuses a row whose `notes` aren't a list of short notes, each one line. */
const checkNotes = (row) => `
  -- Not jsonb's key-exists operator, which knex reads as a binding.
  IF coalesce(jsonb_typeof(to_jsonb(${row}) -> 'notes'), 'null') <> 'null' AND (
    jsonb_typeof(to_jsonb(${row}) -> 'notes') <> 'array' OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(to_jsonb(${row}) -> 'notes') note
        WHERE jsonb_typeof(note) <> 'string' OR length(note #>> '{}') > 280 OR strpos(note #>> '{}', E'\\n') > 0
    )
  ) THEN
    ${raise(SHORT_NOTES)};
  END IF;`;

/**
 * The statements that install the triggers' own functions and triggers on the planning tables. Each
 * trigger locks the Financial Plan it checks, so it can't be frozen, or a plan changed, while a write
 * that read it is still open.
 */
function triggerStatements(config) {
  const deletable = config.deletable ? "true" : "false";
  const editable = `ARRAY[${SET_EDITABLE.map(literal).join(", ")}]`;
  const checkpointEditable = `ARRAY[${CHECKPOINT_EDITABLE.map(literal).join(", ")}]`;
  const row = `
CREATE OR REPLACE FUNCTION cyc_frozen_plans_row() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  set_status text;
  linked_id uuid;
  linked_set uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.plan_id IS DISTINCT FROM OLD.plan_id THEN
    ${raise(ROW_STAYS)};
  END IF;
  -- A plan or Financial Plan that's gone is a draft's, whose delete cascades to its rows.
  SELECT s.status INTO set_status FROM ${PLANS} p JOIN ${SETS} s ON s.id = p.financial_plan_id
    WHERE p.id = CASE WHEN TG_OP = 'INSERT' THEN NEW.plan_id ELSE OLD.plan_id END
    FOR SHARE;
  IF set_status = 'frozen' AND TG_OP = 'UPDATE' AND (${Object.entries(ACTUAL_LINKS)
    .map(
      ([table, field]) =>
        `(TG_TABLE_NAME = ${literal(table)} AND to_jsonb(NEW) - ${literal(field)} = to_jsonb(OLD) - ${literal(field)})`,
    )
    .join(" OR ")}) THEN
    RETURN NEW;
  END IF;
  IF set_status = 'checkpoint' AND NOT (TG_OP = 'DELETE' AND ${deletable}) THEN
    ${raise(CHECKPOINT_STAYS)};
  END IF;
  IF set_status = 'frozen' AND NOT (TG_OP = 'DELETE' AND ${deletable}) THEN
    ${raise(REFUSED)};
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME IN (${OPERATIONS_ONLY_ROWS.map(literal).join(", ")}) AND EXISTS (
    SELECT 1 FROM ${PLANS} p WHERE p.id = NEW.plan_id AND p.kind <> 'operations'
  ) THEN
    ${raise(BONUS_IN_OPERATIONS)};
  END IF;
  IF TG_TABLE_NAME = ${literal(BUDGET_LINES)} AND EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = (to_jsonb(NEW) ->> 'account_id')::uuid AND a.type = 'asset'
  ) THEN
    ${raise(CAPITAL_IN_LIST)};
  END IF;
  -- No program bears a cost on the whole club, so it may hold only revenue.
  IF (TG_TABLE_NAME = ${literal(BUDGET_LINES)} AND to_jsonb(NEW) ->> 'cost_center_type' = 'org' AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = (to_jsonb(NEW) ->> 'account_id')::uuid AND a.type <> 'expense'
  )) OR (TG_TABLE_NAME = ${literal(LABOR_LINES)} AND to_jsonb(NEW) ->> 'cost_center_type' = 'org') THEN
    ${raise(COST_ON_CLUB)};
  END IF;
  -- Every capital item has a rank: one left empty goes last.
  IF TG_TABLE_NAME = ${literal(CAPITAL_ITEMS)} AND to_jsonb(NEW) ->> 'sort' IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cyc_plan_capital|' || NEW.plan_id, 0));
    NEW := jsonb_populate_record(NEW, jsonb_build_object('sort', 1 + coalesce(
      (SELECT max(c.sort) FROM ${CAPITAL_ITEMS} c WHERE c.plan_id = NEW.plan_id AND c.id <> NEW.id), 0)));
  END IF;
  IF TG_TABLE_NAME = ${literal(PLAN_TERMS)} THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cyc_plan_terms|' || NEW.plan_id, 0));
    IF EXISTS (
      SELECT 1 FROM ${PLAN_TERMS} t WHERE t.plan_id = NEW.plan_id AND t.id <> NEW.id
        AND coalesce(t.name, '') = coalesce(to_jsonb(NEW) ->> 'name', '')
    ) THEN
      ${raise(ONE_TERM_NAME)};
    END IF;
  END IF;
  -- The trigger's arguments are pairs: a field, then the table it links to.
  FOR i IN 0 .. TG_NARGS - 1 BY 2 LOOP
    linked_id := (to_jsonb(NEW) ->> TG_ARGV[i])::uuid;
    IF linked_id IS NOT NULL THEN
      EXECUTE format('SELECT p.financial_plan_id FROM %I r JOIN ${PLANS} p ON p.id = r.plan_id WHERE r.id = $1',
        TG_ARGV[i + 1]) INTO linked_set USING linked_id;
      -- A row that doesn't exist is the foreign key's to refuse.
      IF linked_set IS NOT NULL AND linked_set IS DISTINCT FROM (
        SELECT financial_plan_id FROM ${PLANS} WHERE id = NEW.plan_id
      ) THEN
        ${raise(SAME_PLAN)};
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END
$fn$`;

  // Only the hook writes results, a set at a time, with no results there yet. A draft's are replaced
  // as its plans change, and cleared when it's frozen; a frozen one's go in once and never change.
  const result = `
CREATE OR REPLACE FUNCTION cyc_frozen_plans_result() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  set_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT s.status INTO set_status FROM ${SETS} s WHERE s.id = OLD.financial_plan_id;
    -- A Financial Plan or plan that's gone is a draft's, whose delete cascades to its results.
    IF ${deletable} OR set_status IS NULL
      OR (to_jsonb(OLD) ->> 'plan_id' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM ${PLANS} p WHERE p.id = (to_jsonb(OLD) ->> 'plan_id')::uuid))
      OR (set_status = 'draft' AND current_setting('cyc.writing_results', true) = 'on') THEN
      RETURN OLD;
    END IF;
    ${raise(RESULTS_BY_HOOK)};
  END IF;
  IF TG_OP = 'UPDATE' OR current_setting('cyc.writing_results', true) IS DISTINCT FROM 'on' THEN
    ${raise(RESULTS_BY_HOOK)};
  END IF;
  SELECT s.status INTO set_status FROM ${SETS} s WHERE s.id = NEW.financial_plan_id FOR SHARE;
  IF set_status IS NULL
    OR EXISTS (SELECT 1 FROM ${RESULTS} r WHERE r.financial_plan_id = NEW.financial_plan_id) THEN
    ${raise(RESULTS_BY_HOOK)};
  END IF;
  RETURN NEW;
END
$fn$`;

  // A Financial Plan's plans change only while it's a draft: one Operations Plan, and at most one
  // Program Plan for each program area.
  const plan = `
CREATE OR REPLACE FUNCTION cyc_frozen_plans_plan() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  set_status text;
  clash text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT s.status INTO set_status FROM ${SETS} s WHERE s.id = OLD.financial_plan_id FOR SHARE;
    IF set_status = 'checkpoint' AND NOT ${deletable} THEN
      ${raise(CHECKPOINT_STAYS)};
    END IF;
    IF set_status = 'frozen' AND NOT ${deletable} THEN
      ${raise(PLANS_FIXED)};
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.financial_plan_id IS DISTINCT FROM OLD.financial_plan_id THEN
    ${raise(PLAN_STAYS)};
  END IF;
  SELECT s.status INTO set_status FROM ${SETS} s WHERE s.id = NEW.financial_plan_id FOR SHARE;
  IF set_status = 'checkpoint' THEN
    ${raise(CHECKPOINT_STAYS)};
  END IF;
  IF set_status = 'frozen' THEN
    ${raise(PLANS_FIXED)};
  END IF;
  IF (NEW.kind = 'program_area') IS DISTINCT FROM (NEW.program_area_id IS NOT NULL) THEN
    ${raise(AREA_NAMED)};
  END IF;
  ${checkNotes("NEW")}
  IF TG_OP = 'INSERT' OR (NEW.kind, NEW.program_area_id) IS DISTINCT FROM (OLD.kind, OLD.program_area_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cyc_set|' || NEW.financial_plan_id, 0));
    SELECT coalesce(area.name, 'the Operations Plan') INTO clash
      FROM ${PLANS} p LEFT JOIN program_areas area ON area.id = p.program_area_id
      WHERE p.financial_plan_id = NEW.financial_plan_id AND p.id <> NEW.id
        AND p.kind = NEW.kind AND p.program_area_id IS NOT DISTINCT FROM NEW.program_area_id
      LIMIT 1;
    IF clash IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '${SQLSTATE}', MESSAGE = ${literal(ONE_PER_AREA)},
        DETAIL = format('It already has %s.', clash);
    END IF;
  END IF;
  RETURN NEW;
END
$fn$`;

  // The plan in force on a day is the one for its year with the latest date on or before it, so no
  // two share a date. Today is the database's date, which is UTC.
  const set = `
CREATE OR REPLACE FUNCTION cyc_frozen_plans_set() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  parent record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'checkpoint' AND NOT ${deletable} THEN
      ${raise(CHECKPOINT_STAYS)};
    END IF;
    IF OLD.status = 'frozen' AND NOT ${deletable} THEN
      ${raise(SET_STAYS)};
    END IF;
    IF EXISTS (SELECT 1 FROM ${SETS} c WHERE c.parent_id = OLD.id AND c.status = 'checkpoint') THEN
      ${raise(HAS_CHECKPOINTS)};
    END IF;
    IF OLD.effective_from IS NOT NULL AND NOT ${deletable} THEN
      ${raise(ACTIVE_STAYS)};
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.effective_from IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.effective_from IS DISTINCT FROM OLD.effective_from) THEN
    IF NEW.archived_at IS NOT NULL THEN
      ${raise(ARCHIVED_NOT_ACTIVE)};
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(
      concat_ws('|', 'cyc_set_activation', NEW.organization_id, NEW.fiscal_year), 0));
    IF EXISTS (
      SELECT 1 FROM ${SETS} o
        WHERE o.organization_id = NEW.organization_id AND o.fiscal_year = NEW.fiscal_year
          AND o.effective_from = NEW.effective_from AND o.id <> NEW.id
    ) THEN
      ${raise(ONE_PER_DATE)};
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft' THEN
      ${raise(NEW_SET_DRAFT)};
    END IF;
    IF NEW.parent_id IS NOT NULL THEN
      SELECT s.organization_id INTO parent FROM ${SETS} s WHERE s.id = NEW.parent_id;
      IF parent.organization_id IS DISTINCT FROM NEW.organization_id THEN
        ${raise(PARENT_SAME_ORGANIZATION)};
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- In force today, or from a later date: no plan for the year dated after it has taken over by today.
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL AND NEW.effective_from IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM ${SETS} o
        WHERE o.organization_id = NEW.organization_id AND o.fiscal_year = NEW.fiscal_year AND o.id <> NEW.id
          AND o.effective_from > NEW.effective_from AND o.effective_from <= current_date
    ) THEN
    ${raise(IN_FORCE_NOT_ARCHIVED)};
  END IF;
  IF OLD.status = 'checkpoint' THEN
    IF (to_jsonb(NEW) - ${checkpointEditable}) IS DISTINCT FROM (to_jsonb(OLD) - ${checkpointEditable}) THEN
      ${raise(CHECKPOINT_STAYS)};
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'frozen' THEN
    IF (to_jsonb(NEW) - ${editable}) IS DISTINCT FROM (to_jsonb(OLD) - ${editable}) THEN
      ${raise(SET_STAYS)};
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.organization_id, NEW.fiscal_year, NEW.parent_id) IS DISTINCT FROM (OLD.organization_id, OLD.fiscal_year, OLD.parent_id) THEN
    ${raise(SET_FIXED)};
  END IF;
  -- Only the hook makes a checkpoint, from a copy of its draft it has just added (saveCheckpoint).
  IF NEW.status = 'checkpoint' AND (current_setting('cyc.saving_checkpoint', true) IS DISTINCT FROM 'on'
    OR NEW.parent_id IS NULL OR NEW.effective_from IS NOT NULL) THEN
    ${raise(CHECKPOINT_SAVED)};
  END IF;
  IF NEW.status = 'frozen' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cyc_set|' || NEW.id, 0));
    IF NOT EXISTS (SELECT 1 FROM ${PLANS} p WHERE p.financial_plan_id = NEW.id AND p.kind = 'operations') THEN
      ${raise(NEEDS_OPERATIONS)};
    END IF;
    -- A draft's results are cleared, for the hook to work out again and stamp with its engine.
    PERFORM set_config('cyc.writing_results', 'on', true);
    ${config.results.map((table) => `DELETE FROM ${table} WHERE financial_plan_id = NEW.id;`).join("\n    ")}
    PERFORM set_config('cyc.writing_results', 'off', true);
    NEW.frozen_at := now();
  END IF;
  RETURN NEW;
END
$fn$`;

  // A budget line is never capital, so an account with lines stays what it is (cyc-seattle/platform#503).
  const account = `
CREATE OR REPLACE FUNCTION cyc_frozen_plans_account() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.type = 'asset' AND OLD.type IS DISTINCT FROM 'asset'
    AND EXISTS (SELECT 1 FROM ${BUDGET_LINES} b WHERE b.account_id = NEW.id) THEN
    ${raise(ASSET_WITH_LINES)};
  END IF;
  IF NEW.type = 'expense' AND OLD.type IS DISTINCT FROM 'expense' AND EXISTS (
    SELECT 1 FROM ${BUDGET_LINES} b WHERE b.account_id = NEW.id AND b.cost_center_type = 'org'
  ) THEN
    ${raise(CLUB_LINES_STAY)};
  END IF;
  RETURN NEW;
END
$fn$`;

  const trigger = (table, fn, events, args = []) => [
    `DROP TRIGGER IF EXISTS cyc_frozen_plans ON ${table}`,
    `CREATE TRIGGER cyc_frozen_plans BEFORE ${events} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}(${args
      .map(literal)
      .join(", ")})`,
  ];
  const all = "INSERT OR UPDATE OR DELETE";
  return [
    row,
    result,
    plan,
    set,
    account,
    ...trigger(ACCOUNTS, "cyc_frozen_plans_account", "UPDATE"),
    ...trigger(PLANS, "cyc_frozen_plans_plan", all),
    ...trigger(SETS, "cyc_frozen_plans_set", all),
    // One Financial Plan for an organization's year active from each date, should two writes race the trigger.
    `CREATE UNIQUE INDEX IF NOT EXISTS cyc_one_set_per_date ON ${SETS} (organization_id, fiscal_year, effective_from) WHERE effective_from IS NOT NULL`,
    ...config.results.flatMap((table) => trigger(table, "cyc_frozen_plans_result", all)),
    ...config.rows.flatMap((table) =>
      trigger(table, "cyc_frozen_plans_row", all, Object.entries(config.links[table] ?? {}).flat()),
    ),
  ];
}

/** The tables that get a trigger. */
const triggered = (config) => [ACCOUNTS, PLANS, SETS, ...config.results, ...config.rows];

/** A hash of the triggers `config` installs, which the install records on a function it makes. */
function fingerprint(config) {
  return crypto.createHash("sha256").update(triggerStatements(config).join(";\n")).digest("hex");
}

/** Which tables have their trigger, and the installed triggers' fingerprint. */
async function triggerStatus(config, db) {
  const tables = triggered(config);
  const [{ fingerprint: installed }] = await db.query(
    "SELECT obj_description(to_regproc('cyc_frozen_plans_row'), 'pg_proc') AS fingerprint",
  );
  const triggers = new Set(
    (
      await db.query(
        `SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE t.tgname = 'cyc_frozen_plans' AND c.relnamespace = current_schema()::regnamespace`,
      )
    ).map((row) => row.relname),
  );
  return {
    fingerprint: installed ?? null,
    tables: Object.fromEntries(tables.map((table) => [table, triggers.has(table)])),
  };
}

// Long enough for a write in flight to commit, short enough not to hold up Directus's start.
const LOCK_TIMEOUT = "5s";

/**
 * Installs the triggers, inside one transaction the caller opens. `db.query(sql)` returns rows;
 * `db.exec(sql)` runs one statement. Returns the tables whose columns don't all exist yet, and
 * installs nothing unless that's none. Skips the install, which locks every planning table, when
 * the same triggers are already on every table.
 */
async function installTriggers(config, db) {
  await db.exec(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
  // Serializes Directus's processes, which each install at startup.
  await db.exec("SELECT pg_advisory_xact_lock(hashtext('cyc_frozen_plans'))");
  const rows = await db.query(
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()",
  );
  const present = new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));
  const missing = Object.entries(columnsNeeded(config))
    .filter(([table, columns]) => columns.some((column) => !present.has(`${table}.${column}`)))
    .map(([table]) => table);
  if (missing.length > 0) return { missing, installed: false };
  const status = await triggerStatus(config, db);
  const hash = fingerprint(config);
  if (status.fingerprint === hash && Object.values(status.tables).every(Boolean)) {
    return { missing: [], installed: false };
  }
  for (const statement of triggerStatements(config)) await db.exec(statement);
  await db.exec(`COMMENT ON FUNCTION cyc_frozen_plans_row() IS ${literal(hash)}`);
  return { missing: [], installed: true };
}

// The catalog the engine reads as it is now.
const CATALOG = [
  "products",
  "program_areas",
  "accounts",
  "form_990_lines",
  "qualifications",
  "qualification_covers",
  "boat_classes",
  "assets",
  "boats",
  "staff_roles",
  "staff_levels",
  "programs",
  "program_boat_classes",
  "offerings",
];

/** A `date` as `YYYY-MM-DD`, whether the driver gives a string, or a `Date` at UTC or local midnight. */
function dateString(value) {
  if (!(value instanceof Date)) return String(value).slice(0, 10);
  if (value.getUTCHours() === 0 && value.getUTCMinutes() === 0) return value.toISOString().slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** Rows as the engine reads them: decimals as numbers, dates as strings, JSON parsed. */
function engineRows(config, table, rows) {
  const decimals = new Set(config.decimals[table] ?? []);
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([field, value]) => {
        if (value === null) return [field, value];
        if (decimals.has(field)) return [field, Number(value)];
        if (value instanceof Date) return [field, dateString(value)];
        return [field, value];
      }),
    ),
  );
}

/**
 * Everything `computePlan` reads, for `plans`, a Financial Plan's. `set` is the Financial Plan: its
 * organization and year are the calculation's.
 */
async function loadPlan(config, db, set, plans) {
  const read = async (table, query = (q) => q) => engineRows(config, table, await query(db(table).select("*")));
  const data = Object.fromEntries(await Promise.all(CATALOG.map(async (table) => [table, await read(table)])));
  // A catalog offering's name is its session's (cyc-seattle/platform#430).
  const sessions = new Map((await read("sessions")).map((s) => [s.id, s.name]));
  data.offerings = data.offerings.map((o) => ({ ...o, name: sessions.get(o.session_id) ?? null }));
  const ids = plans.map((plan) => plan.id);
  for (const table of config.rows) data[table] = await read(table, (q) => q.whereIn("plan_id", ids));
  const [organization] = await read("organizations", (q) => q.where("id", set.organization_id));
  return {
    ...data,
    fiscal_year: set.fiscal_year,
    organization,
    organization_cost_accounts: await read("organization_cost_accounts", (q) =>
      q.where("organization_id", set.organization_id),
    ),
    plans,
  };
}

/**
 * A share's values, with the whole it names as the engine's output names it, by index or position, which `calculate`
 * turns into the row's link (cyc-seattle/platform#554).
 */
function shareFields(how) {
  const whole = how?.calculated_as === "share" ? how.whole : null;
  return {
    whole: whole ?? null,
    share_percent: whole ? how.share_percent : null,
    share_basis: whole ? how.share_basis : null,
    rounding_cents: how && how.rounding_cents !== 0 ? how.rounding_cents : null,
  };
}

/** The values an amount is calculated from, as a line or shared cost stores them. */
function howFields(how) {
  return {
    calculated_as: how?.calculated_as ?? null,
    quantity: how?.quantity ?? null,
    quantity_unit: how?.quantity_unit ?? null,
    unit_rate_cents: how?.unit_rate_cents ?? null,
    percent_rate: how?.percent_rate ?? null,
    percent_of_cents: how?.percent_of_cents ?? null,
    percent_of: how?.percent_of ?? null,
    ...shareFields(how),
  };
}

/**
 * The engine's results for `data`, as rows. Each line and P&L row names `owner`, the plan that
 * holds what it's charged to: an offering's plan, an area's plan for its products and the area,
 * and the Operations Plan for the rest.
 */
function resultRows(data, out, operations) {
  const areaPlan = new Map();
  for (const p of data.plans) if (p.kind === "program_area") areaPlan.set(p.program_area_id, p.id);
  const offerings = new Map(data.plan_offerings.map((o) => [o.id, o]));
  const products = new Map(data.products.map((p) => [p.id, p]));
  // A plan offering's name is its planned session's, else its catalog offering's, after its product's, as the
  // engine names it.
  const catalog = new Map((data.offerings ?? []).map((o) => [o.id, o]));
  const sessions = new Map((data.plan_sessions ?? []).map((s) => [s.id, s]));
  const offeringName = (id) => {
    const planned = offerings.get(id);
    const offering = catalog.get(planned?.offering_id);
    const session = sessions.get(planned?.plan_session_id);
    if (offering === undefined && session === undefined) return undefined;
    const product = products.get(planned?.product_id ?? offering?.product_id)?.name;
    const own = session?.name ?? offering?.name ?? product;
    if (product === undefined || own === product || own.startsWith(`${product} `)) return own;
    return `${product} ${own}`;
  };
  const areas = new Map(data.program_areas.map((a) => [a.id, a]));
  const pools = new Map(data.plan_pools.map((p) => [p.id, p]));
  const owners = new Map(data.plan_bonus_owners.map((o) => [o.id, o.plan_id]));
  const terms = new Map((data.plan_terms ?? []).map((t) => [t.id, t]));
  // A frozen plan keeps its terms' names and first days, so its results read without its rows.
  const termOf = (id) => ({
    term_id: id ?? null,
    term_name: terms.get(id)?.name ?? null,
    term_starts_on: terms.get(id)?.starts_on ?? null,
  });
  const ownerOf = (type, id) => {
    if (type === "offering") return offerings.get(id)?.plan_id;
    if (type === "product") return areaPlan.get(products.get(id)?.program_area_id) ?? operations;
    if (type === "program_area" || type === "program_area_term") return areaPlan.get(id) ?? operations;
    return operations;
  };
  const nameOf = (type, id) =>
    ({
      offering: () => offeringName(id),
      product: () => products.get(id)?.name,
      program_area: () => areas.get(id)?.name,
      program_area_term: () => areas.get(id)?.name,
      pool: () => pools.get(id)?.name,
    })[type]?.() ?? "Organization";
  const totals = out.organization;
  return {
    plan_result_shared_costs: (out.shared_costs ?? []).map((c) => ({
      owner: ownerOf(c.cost_center_type, c.cost_center_id),
      name: c.name,
      amount_cents: c.amount_cents,
      ...howFields(c.how),
      split_by: c.split_by,
      split_total: c.split_total,
    })),
    plan_result_lines: out.lines.map((l) => ({
      owner: ownerOf(l.cost_center_type, l.cost_center_id),
      cost_center_type: l.cost_center_type,
      cost_center_id: l.cost_center_id,
      cost_center_name: nameOf(l.cost_center_type, l.cost_center_id),
      account_id: l.account_id,
      function: l.function,
      amount_cents: l.amount_cents,
      line: l.line_key,
      line_name: l.line_name,
      explanation: l.explanation,
      pool_id: l.pool_id ?? null,
      line_kind: l.line_kind,
      ...howFields(l.how),
    })),
    plan_result_pnl: out.pnl.map((p) => ({
      owner: ownerOf(p.level, p.subject_id),
      level: p.level,
      subject_id: p.subject_id,
      name: nameOf(p.level, p.subject_id),
      revenue_cents: p.revenue_cents,
      expense_cents: p.expense_cents,
      net_cents: p.net_cents,
      mtdc_cents: p.mtdc_cents,
      enrollment: p.enrollment,
      days: p.days,
      sailor_days: p.sailor_days,
      activity_hours: p.activity_hours,
      allocated_capacity: p.allocated_capacity,
      breakeven_enrollment: p.breakeven_enrollment,
      revenue_explanation: p.revenue_explanation ?? null,
      expense_explanation: p.expense_explanation ?? null,
      breakeven_explanation: p.breakeven_explanation ?? null,
      indirect_share_percent: p.indirect_share_percent ?? null,
      breakeven_revenue_cents: p.breakeven_revenue_cents ?? null,
      breakeven_costs_cents: p.breakeven_costs_cents ?? null,
      short_revenue_cents: p.short_revenue_cents ?? null,
      short_costs_cents: p.short_costs_cents ?? null,
      ...termOf(p.term_id),
    })),
    plan_result_positions: out.positions.map((p) => ({
      position_id: p.position_id,
      name: p.name,
      salary_cents: p.salary_cents,
      salaried_coaching_hours: p.salaried_coaching_hours,
      salaried_coaching_cents: p.salaried_coaching_cents,
      hourly_coaching_hours: p.hourly_coaching_hours,
      hourly_coaching_cents: p.hourly_coaching_cents,
      booking_hours: p.booking_hours,
      booking_cents: p.booking_cents,
      bonus_cents: p.bonus_cents,
      total_pay_cents: p.total_pay_cents,
      total_pay_explanation: p.total_pay_explanation ?? null,
      payroll_tax_cents: p.payroll_tax_cents,
      double_booked_hours: p.double_booked_hours,
      double_booked_dates: p.double_booked_dates,
    })),
    plan_result_bonuses: out.bonuses.map((b) => ({
      owner: owners.get(b.bonus_owner_id),
      name: b.role_name,
      ...termOf(b.term_id),
      bonus_rate: b.bonus_rate,
      net_cents: b.net_cents,
      bonus_cents: b.bonus_cents,
      bonus_explanation: b.bonus_explanation ?? null,
      bonus_owner_id: b.bonus_owner_id,
      program_area_id: b.program_area_id,
    })),
    plan_result_bonus_programs: (out.bonus_programs ?? []).map((p) => ({
      owner: owners.get(out.bonuses[p.bonus_index]?.bonus_owner_id),
      bonus_index: p.bonus_index,
      product_id: p.product_id,
      revenue_cents: p.revenue_cents,
      direct_cents: p.direct_cents,
      bonus_mtdc_cents: p.bonus_mtdc_cents,
      shared_cost_rate: p.shared_cost_rate,
      shared_cents: p.shared_cents,
      base_cents: p.base_cents,
      bonus_cents: p.bonus_cents,
      shared_explanation: p.shared_explanation,
      bonus_explanation: p.bonus_explanation,
      owner_pay_cents: p.owner_pay_cents ?? 0,
      share_percent: p.share_percent ?? null,
    })),
    plan_result_bonus_lines: (out.bonus_lines ?? []).map((b) => ({
      owner: owners.get(out.bonuses[b.bonus_index]?.bonus_owner_id),
      bonus_index: b.bonus_index,
      line_index: b.line_index,
      offering_id: b.offering_id ?? null,
      counted_cents: b.counted_cents,
      counted_explanation: b.counted_explanation ?? null,
      left_out_explanation: b.left_out_explanation ?? null,
      left_out_reason: b.left_out_reason ?? null,
      ...shareFields(b.how ?? null),
    })),
    plan_result_capital: out.capital.map((c) => ({
      rank: c.rank,
      item_id: c.item_id,
      name: c.name,
      amount_cents: c.amount_cents,
      running_cents: c.running_cents,
      funded: c.funded,
    })),
    plan_result_warnings: out.warnings.map((w) => ({
      owner: w.plan_id ?? null,
      code: w.code,
      message: w.message,
      subject_id: w.subject_id ?? null,
      date: w.date ?? null,
      category: w.category,
      severity: w.severity,
    })),
    totals: {
      calculated_at: new Date().toISOString(),
      revenue_cents: totals.revenue_cents,
      expenses_cents: totals.expenses_cents,
      change_in_net_assets_cents: totals.change_in_net_assets_cents,
      capital_purchases_cents: totals.capital_purchases_cents,
      net_change_in_cash_cents: totals.net_change_in_cash_cents,
      indirect_cents: totals.indirect.indirect_cents,
      program_mtdc_cents: totals.indirect.program_mtdc_cents,
      indirect_cost_rate: totals.indirect.indirect_cost_rate,
    },
  };
}

// The result tables whose rows the backfill gives values, and the one it adds rows to.
const VALUE_TABLES = [
  "plan_result_lines",
  "plan_result_pnl",
  "plan_result_positions",
  "plan_result_bonuses",
  "plan_result_bonus_programs",
  "plan_result_bonus_lines",
];
const SHARED_COSTS = "plan_result_shared_costs";
// The fields `howFields` writes, but the link to a share's whole.
const HOW_FIELDS = [
  "calculated_as",
  "quantity",
  "quantity_unit",
  "unit_rate_cents",
  "percent_rate",
  "percent_of_cents",
  "percent_of",
  "share_percent",
  "share_basis",
  "rounding_cents",
];

const same = (a, b) => a === b || (a != null && b != null && Number(a) === Number(b));
const sameAll = (a, b, fields) => fields.every((f) => same(a[f], b[f]));
const lineKeyOf = (l) => [l.cost_center_type, l.cost_center_id, l.account_id, l.function, l.line, l.pool_id].join("|");

/**
 * The values a Financial Plan's results from before cyc-seattle/platform#554 gain from `fresh`, the current engine's
 * rows for it, as `resultRows` gives them. A row gains values only where the engine gives its stored amounts exactly,
 * and a share only where its whole is a row whose amounts match too. A whole that's a shared cost goes in only when
 * every share of it matched, and they add up to it. No stored amount changes. Returns each table's updates, by id,
 * the shared costs to insert, and how many of each table's rows gain values.
 */
function valuesFor(stored, fresh, setId) {
  const updates = Object.fromEntries(VALUE_TABLES.map((table) => [table, []]));
  const counts = Object.fromEntries([...VALUE_TABLES, SHARED_COSTS].map((table) => [table, { rows: 0, matched: 0 }]));
  for (const table of VALUE_TABLES) counts[table].rows = stored[table].length;
  counts[SHARED_COSTS].rows = fresh.plan_result_shared_costs.length;
  const index = (rows, key) => new Map(rows.map((r) => [key(r), r]));

  // Each fresh row's stored match, by its index, when its amounts are the same.
  const matchAll = (table, key, fields) => {
    const byKey = index(stored[table], key);
    return fresh[table].map((r) => {
      const was = byKey.get(key(r));
      return was !== undefined && sameAll(was, r, fields) ? was : undefined;
    });
  };
  const lines = matchAll("plan_result_lines", lineKeyOf, ["amount_cents"]);
  const positions = matchAll("plan_result_positions", (p) => p.position_id, [
    "salary_cents",
    "salaried_coaching_hours",
    "booking_hours",
  ]);
  const positionOf = new Map(positions.flatMap((p) => (p === undefined ? [] : [[p.position_id, p]])));
  const bonuses = matchAll("plan_result_bonuses", (b) => `${b.bonus_owner_id}|${b.term_id}`, [
    "bonus_cents",
    "net_cents",
  ]);
  const programs = fresh.plan_result_bonus_programs.map((p) => {
    const bonus = bonuses[p.bonus_index];
    const was =
      bonus && stored.plan_result_bonus_programs.find((s) => s.bonus_id === bonus.id && s.product_id === p.product_id);
    const amounts = [
      "revenue_cents",
      "direct_cents",
      "bonus_mtdc_cents",
      "shared_cost_rate",
      "shared_cents",
      "base_cents",
      "bonus_cents",
    ];
    return was && sameAll(was, p, amounts) ? was : undefined;
  });
  const bonusLines = fresh.plan_result_bonus_lines.map((b) => {
    const bonus = bonuses[b.bonus_index];
    const line = b.line_index === null ? null : lines[b.line_index];
    if (bonus === undefined || line === undefined) return undefined;
    const was = stored.plan_result_bonus_lines.find(
      (s) =>
        s.bonus_id === bonus.id &&
        (line === null ? s.line_id === null && s.offering_id === b.offering_id : s.line_id === line.id),
    );
    return was && same(was.counted_cents, b.counted_cents) ? was : undefined;
  });

  // A shared cost is a whole only once each share of it matched, they add up to it, and its own whole is one too.
  const costs = fresh.plan_result_shared_costs;
  const shares = costs.map(() => []);
  const note = (rows, matched, amount) =>
    rows.forEach((r, i) => {
      if (r.whole != null && "shared_cost_index" in r.whole) {
        shares[r.whole.shared_cost_index].push({ matched: matched(i), cents: r[amount], cost: null });
      }
    });
  note(fresh.plan_result_lines, (i) => lines[i] !== undefined, "amount_cents");
  note(fresh.plan_result_bonus_lines, (i) => bonusLines[i] !== undefined, "counted_cents");
  costs.forEach((c, i) => {
    if (c.whole != null && "shared_cost_index" in c.whole) {
      shares[c.whole.shared_cost_index].push({ matched: null, cents: c.amount_cents, cost: i });
    }
  });
  const whole = (w, sharedCosts) => {
    if (w == null) return { ok: true, link: {} };
    if ("shared_cost_index" in w) return { ok: sharedCosts[w.shared_cost_index], link: {} };
    if ("position_id" in w) {
      const p = positionOf.get(w.position_id);
      return { ok: p !== undefined, link: { position_result_id: p?.id } };
    }
    const p = programs[w.bonus_program_index];
    return { ok: p !== undefined, link: { bonus_program_id: p?.id } };
  };
  let ok = costs.map(() => true);
  for (let changed = true; changed;) {
    changed = false;
    ok = costs.map((c, i) => {
      const own = shares[i];
      const fine =
        ok[i] &&
        own.length > 0 &&
        own.every((s) => (s.cost === null ? s.matched : ok[s.cost])) &&
        own.reduce((t, s) => t + s.cents, 0) === c.amount_cents &&
        whole(c.whole, ok).ok;
      if (fine !== ok[i]) changed = true;
      return fine;
    });
  }
  const costIds = costs.map((c, i) => (ok[i] ? crypto.randomUUID() : null));
  const linkOf = (w) => {
    const found = whole(w, ok);
    if (!found.ok) return null;
    return {
      shared_cost_id: w != null && "shared_cost_index" in w ? costIds[w.shared_cost_index] : null,
      position_result_id: found.link.position_result_id ?? null,
      bonus_program_id: found.link.bonus_program_id ?? null,
    };
  };
  const inserts = costs.flatMap((c, i) => {
    if (!ok[i]) return [];
    const { owner, whole: w, ...fields } = c;
    return [{ ...fields, ...linkOf(w), id: costIds[i], financial_plan_id: setId, plan_id: owner ?? null }];
  });
  counts[SHARED_COSTS].matched = inserts.length;

  fresh.plan_result_lines.forEach((r, i) => {
    const was = lines[i];
    if (was === undefined || was.line_kind != null) return;
    const link = linkOf(r.whole);
    const fields = { line_kind: r.line_kind };
    if (link !== null) {
      for (const f of HOW_FIELDS) fields[f] = r[f];
      Object.assign(fields, link);
      counts.plan_result_lines.matched++;
    }
    updates.plan_result_lines.push({ id: was.id, fields });
  });
  fresh.plan_result_pnl.forEach((r) => {
    const was = stored.plan_result_pnl.find(
      (s) => s.level === r.level && s.subject_id === r.subject_id && (s.term_id ?? null) === (r.term_id ?? null),
    );
    if (was === undefined || was.indirect_share_percent != null || was.breakeven_revenue_cents != null) return;
    if (!sameAll(was, r, ["revenue_cents", "expense_cents", "net_cents", "mtdc_cents", "breakeven_enrollment"])) return;
    updates.plan_result_pnl.push({
      id: was.id,
      fields: {
        indirect_share_percent: r.indirect_share_percent,
        breakeven_revenue_cents: r.breakeven_revenue_cents,
        breakeven_costs_cents: r.breakeven_costs_cents,
        short_revenue_cents: r.short_revenue_cents,
        short_costs_cents: r.short_costs_cents,
      },
    });
    counts.plan_result_pnl.matched++;
  });
  counts.plan_result_positions.matched = positions.filter(Boolean).length;
  counts.plan_result_bonuses.matched = bonuses.filter(Boolean).length;
  fresh.plan_result_bonus_programs.forEach((r, i) => {
    const was = programs[i];
    if (was === undefined || was.owner_pay_cents != null) return;
    updates.plan_result_bonus_programs.push({
      id: was.id,
      fields: { owner_pay_cents: r.owner_pay_cents, share_percent: r.share_percent },
    });
    counts.plan_result_bonus_programs.matched++;
  });
  fresh.plan_result_bonus_lines.forEach((r, i) => {
    const was = bonusLines[i];
    if (was === undefined || was.left_out_reason != null || was.share_percent != null) return;
    const link = linkOf(r.whole);
    if (link === null) return;
    updates.plan_result_bonus_lines.push({
      id: was.id,
      fields: {
        left_out_reason: r.left_out_reason,
        share_percent: r.share_percent,
        share_basis: r.share_basis,
        rounding_cents: r.rounding_cents,
        shared_cost_id: link.shared_cost_id,
        bonus_program_id: link.bonus_program_id,
      },
    });
    counts.plan_result_bonus_lines.matched++;
  });
  return { updates, inserts, counts };
}

/** A Financial Plan's results from the engine, as `resultRows` gives them, before they have ids. */
async function freshRows(config, db, set, engine, timing = {}) {
  let started = performance.now();
  const plans = await db(PLANS).where("financial_plan_id", set.id).select("id", "kind", "program_area_id");
  const operations = plans.find((plan) => plan.kind === "operations")?.id;
  const data = await loadPlan(config, db, set, plans);
  timing.reads = performance.now() - started;
  started = performance.now();
  const rows = resultRows(data, await engine.computePlan(data), operations);
  timing.engine = performance.now() - started;
  return rows;
}

/**
 * Gives the results of one frozen Financial Plan or checkpoint from before cyc-seattle/platform#554 the values the
 * current engine calculates, where it gives their stored amounts exactly (`valuesFor`), once: it marks the plan's
 * `plan_results` row checked, whatever matched. The triggers refuse every change to a frozen plan's results, so each
 * table's is off for just its write, in one transaction. Returns each table's counts, or nothing when there was
 * nothing to do.
 */
async function backfillValues(config, db, setId, engine) {
  const set = await db(SETS).where("id", setId).first();
  if (!isKept(set?.status)) return undefined;
  const totals = await db(RESULTS).where("financial_plan_id", setId).first();
  if (totals === undefined || totals.values_checked_at != null) return undefined;
  const fresh = await freshRows(config, db, set, engine);
  return db.transaction(async (trx) => {
    await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`cyc_set|${setId}`]);
    const again = await trx(RESULTS).where("financial_plan_id", setId).forUpdate().first();
    if (again === undefined || again.values_checked_at != null) return undefined;
    const stored = {};
    for (const table of VALUE_TABLES) stored[table] = await trx(table).where("financial_plan_id", setId);
    const { updates, inserts, counts } = valuesFor(stored, fresh, setId);
    const unguarded = async (table, write) => {
      // `table` is one of this file's own names, never input.
      await trx.raw(`ALTER TABLE ${table} DISABLE TRIGGER cyc_frozen_plans`);
      await write();
      await trx.raw(`ALTER TABLE ${table} ENABLE TRIGGER cyc_frozen_plans`);
    };
    if (inserts.length > 0) {
      await unguarded(SHARED_COSTS, async () => {
        for (let i = 0; i < inserts.length; i += 500) await trx(SHARED_COSTS).insert(inserts.slice(i, i + 500));
      });
    }
    for (const [table, list] of Object.entries(updates)) {
      if (list.length === 0) continue;
      await unguarded(table, async () => {
        for (const { id, fields } of list) await trx(table).where("id", id).update(fields);
      });
    }
    await unguarded(RESULTS, () => trx(RESULTS).where("id", again.id).update({ values_checked_at: new Date() }));
    return counts;
  });
}

/** The frozen Financial Plans and checkpoints whose results the backfill hasn't checked. */
function keptWithoutValues(db) {
  return db(SETS)
    .join(RESULTS, `${RESULTS}.financial_plan_id`, `${SETS}.id`)
    .whereIn(`${SETS}.status`, ["frozen", CHECKPOINT])
    .whereNull(`${RESULTS}.values_checked_at`)
    .select(`${SETS}.id`);
}

/** Writes one set of results, inside the caller's transaction, with `plan_results` last. */
async function insertResults(trx, { rows, totals }) {
  await trx.raw("SET LOCAL cyc.writing_results = 'on'");
  for (const [table, list] of Object.entries(rows)) {
    for (let i = 0; i < list.length; i += 500) await trx(table).insert(list.slice(i, i + 500));
  }
  await trx(RESULTS).insert(totals);
}

function withoutOwner(fields) {
  const row = { ...fields };
  delete row.owner;
  return row;
}

/**
 * A Financial Plan's results, worked out with the engine from the plans it holds. Each line and P&L
 * row names the plan that holds what it's charged to, and each warning the plan it's about.
 */
async function calculate(config, db, set, engine, timing = {}) {
  const { totals, ...all } = await freshRows(config, db, set, engine, timing);
  const row = (fields) => ({ id: crypto.randomUUID(), financial_plan_id: set.id, ...withoutOwner(fields) });
  const owned = (fields) => ({ ...row(fields), plan_id: fields.owner ?? null });
  const positions = all.plan_result_positions.map(row);
  const bonuses = all.plan_result_bonuses.map(owned);
  // A bonus's programs and lines name their bonus and line by index in the engine's output, so they get those rows' ids.
  const bonusOf = ({ bonus_index, ...fields }) => ({ ...owned(fields), bonus_id: bonuses[bonus_index].id });
  const programs = all.plan_result_bonus_programs.map(bonusOf);
  // A share names its whole by index or position, so it gets that row's id. A whole always comes before its shares.
  const sharedIds = all.plan_result_shared_costs.map(() => crypto.randomUUID());
  const positionIds = new Map(positions.map((p) => [p.position_id, p.id]));
  const linked = ({ whole, ...fields }) => ({
    ...fields,
    shared_cost_id: whole != null && "shared_cost_index" in whole ? sharedIds[whole.shared_cost_index] : null,
    position_result_id: whole != null && "position_id" in whole ? (positionIds.get(whole.position_id) ?? null) : null,
    bonus_program_id: whole != null && "bonus_program_index" in whole ? programs[whole.bonus_program_index].id : null,
  });
  const lines = all.plan_result_lines.map((fields) => linked(owned(fields)));
  // In insert order: each row after the rows it names.
  const rows = {
    plan_result_positions: positions,
    plan_result_bonuses: bonuses,
    plan_result_bonus_programs: programs,
    plan_result_shared_costs: all.plan_result_shared_costs.map((fields, i) => ({
      ...linked(owned(fields)),
      id: sharedIds[i],
    })),
    plan_result_lines: lines,
    plan_result_pnl: all.plan_result_pnl.map(owned),
    plan_result_bonus_lines: all.plan_result_bonus_lines.map(({ line_index, ...fields }) => {
      // A bonus base's share is of a shared cost or a bonus program's shared costs, never a salary.
      const share = linked(bonusOf(fields));
      delete share.position_result_id;
      return { ...share, line_id: line_index === null ? null : lines[line_index].id };
    }),
    plan_result_capital: all.plan_result_capital.map(row),
    plan_result_warnings: all.plan_result_warnings.map(owned),
  };
  // Results worked out now have their values, so the backfill never checks them.
  return {
    rows,
    totals: row({ ...totals, platform_version: config.platformVersion, values_checked_at: totals.calculated_at }),
  };
}

// Runs in the worker: loads the engine, and answers each message with its results or its error.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const engine = import(workerData.engineUrl);
parentPort.on("message", async ({ id, data }) => {
  try {
    parentPort.postMessage({ id, out: (await engine).computePlan(data) });
  } catch (error) {
    parentPort.postMessage({ id, error: { name: error?.name, message: String(error?.message ?? error) } });
  }
});
`;

/**
 * The engine at `engineUrl`, run on a worker thread, so a long calculation doesn't hold up Directus's
 * event loop and every request with it (cyc-seattle/platform#426). Starts the worker on first use, and
 * again after it dies.
 */
function engineWorker(engineUrl) {
  let worker;
  let next = 0;
  const pending = new Map();
  const start = () => {
    const started = new workerThreads.Worker(WORKER_SOURCE, { eval: true, workerData: { engineUrl } });
    // So it never keeps Directus from exiting.
    started.unref();
    started.on("message", ({ id, out, error }) => {
      const call = pending.get(id);
      pending.delete(id);
      if (error) call?.reject(Object.assign(new Error(error.message), { name: error.name }));
      else call?.resolve(out);
    });
    const fail = (error) => {
      if (worker === started) worker = undefined;
      for (const call of pending.values()) call.reject(error);
      pending.clear();
    };
    started.on("error", fail);
    started.on("exit", (code) => fail(new Error(`The planning engine's worker stopped with code ${code}.`)));
    return started;
  };
  return {
    computePlan(data) {
      worker ??= start();
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, data });
      });
    },
  };
}

/** Works out a frozen Financial Plan's results and writes them, once. */
async function writeSetResults(config, db, setId, engine) {
  const set = await db(SETS).where("id", setId).first();
  if (!isFrozen(set?.status)) return false;
  if (await db(RESULTS).where("financial_plan_id", setId).first()) return false;
  const results = await calculate(config, db, set, engine);
  await db.transaction((trx) => insertResults(trx, results));
  return true;
}

/**
 * Locks a draft Financial Plan for the rest of `trx`, and clears its results. Returns it, or nothing
 * if it isn't a draft. Locks the row before the save's lock, in the order a save takes them.
 */
async function clearDraft(config, trx, setId) {
  const set = await trx(SETS).where("id", setId).forShare().first();
  if (set?.status !== "draft") return undefined;
  await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`cyc_set|${setId}`]);
  await trx.raw("SET LOCAL cyc.writing_results = 'on'");
  for (const table of config.results) await trx(table).where("financial_plan_id", setId).delete();
  return set;
}

/**
 * Works out a draft Financial Plan's results again, in place of the ones it has. If that fails, it
 * clears them, so no stale numbers look current, and throws. Records in `timing` how long each part
 * took, in ms, and how many rows it wrote.
 */
async function writeDraftResults(config, db, setId, engine, timing = {}) {
  try {
    return await db.transaction(async (trx) => {
      let started = performance.now();
      const set = await clearDraft(config, trx, setId);
      timing.clear = performance.now() - started;
      if (!set) return false;
      const results = await calculate(config, trx, set, engine, timing);
      started = performance.now();
      await insertResults(trx, results);
      timing.writes = performance.now() - started;
      // One more for its totals, in `plan_results`.
      timing.rows = Object.values(results.rows).reduce((sum, list) => sum + list.length, 1);
      return true;
    });
  } catch (error) {
    // The failed transaction rolled back, so clearing them takes one of its own.
    await db.transaction((trx) => clearDraft(config, trx, setId)).catch(() => {});
    throw error;
  }
}

/**
 * Works out a draft's results again now, if `mayEdit` it. Answers with an HTTP status: 403 if not,
 * 409 if it isn't a draft, and 200 once they're written.
 */
async function workOutAgain(config, db, setId, engine, mayEdit) {
  if (!(await mayEdit(setId))) return 403;
  return (await writeDraftResults(config, db, setId, engine)) ? 200 : 409;
}

/**
 * Saves a checkpoint of a draft Financial Plan (cyc-seattle/platform#547): a copy of it, named as it is, with `note`,
 * stamped with `user` and `now`, and with its results worked out once. It's one transaction, holding the draft's row,
 * which every write to the draft's plans and rows reads with a lock, so the copy is the draft at one moment. Returns
 * the checkpoint's id, or nothing if `draftId` isn't a draft.
 */
async function saveCheckpoint(config, db, draftId, { note, user, now }, engine) {
  return db.transaction(async (trx) => {
    const draft = await trx(SETS).where("id", draftId).forUpdate().first();
    if (draft?.status !== "draft") return undefined;
    const id = crypto.randomUUID();
    await trx(SETS).insert({
      id,
      organization_id: draft.organization_id,
      fiscal_year: draft.fiscal_year,
      name: draft.name,
      note,
      status: "draft",
      parent_id: draftId,
      user_created: user ?? null,
      date_created: now,
    });
    await copyParent(config, trx, id);
    await trx.raw("SET LOCAL cyc.saving_checkpoint = 'on'");
    await trx(SETS).where("id", id).update({ status: CHECKPOINT });
    await trx.raw("SET LOCAL cyc.saving_checkpoint = 'off'");
    const checkpoint = await trx(SETS).where("id", id).first();
    await insertResults(trx, await calculate(config, trx, checkpoint, engine));
    return id;
  });
}

/** A checkpoint's note, trimmed, or nothing if it isn't one line of 1 to 280 characters. */
function checkpointNote(note) {
  if (typeof note !== "string") return undefined;
  const trimmed = note.trim();
  return trimmed.length > 0 && trimmed.length <= 280 && !trimmed.includes("\n") ? trimmed : undefined;
}

/** What a draft's results are worked out from apart from its plans' rows, so a change to it changes every draft's. */
// A session names its catalog offerings.
const INPUTS = [...CATALOG, "sessions", "organizations", "organization_cost_accounts"];

/** How long the drafts a write to `collection` changes wait: the queue's own timing, or the catalog's. */
const timingFor = (collection) => (INPUTS.includes(collection) ? CATALOG_TIMING : undefined);

/**
 * The catalog tables a draft reads only through its plan offerings: a catalog offering gives one its
 * product and name, and a session names its offerings. So a write to one changes only the drafts that
 * plan its offerings, and those of their terms' years (cyc-seattle/platform#426).
 */
const BY_OFFERING = { [CATALOG_OFFERINGS]: "id", sessions: "session_id" };

/** The draft Financial Plans whose results a write to these rows of `collection` changes. */
async function draftsChangedBy(config, db, collection, keys) {
  const drafts = () => db(SETS).where("status", "draft");
  const ids = (rows, field) => [...new Set(rows.map((row) => row[field]).filter(Boolean))];
  if (collection in BY_OFFERING) {
    if (keys.length === 0) return [];
    const offerings = await db(CATALOG_OFFERINGS).whereIn(BY_OFFERING[collection], keys).select("id", "term_id");
    if (offerings.length === 0) return [];
    const terms = ids(offerings, "term_id");
    const years = terms.length === 0 ? [] : ids(await db("terms").whereIn("id", terms).select("year"), "year");
    const planned = ids(await db(OFFERINGS).whereIn("offering_id", ids(offerings, "id")).select("plan_id"), "plan_id");
    const sets =
      planned.length === 0
        ? []
        : ids(await db(PLANS).whereIn("id", planned).select("financial_plan_id"), "financial_plan_id");
    const found = [
      ...(years.length === 0 ? [] : await drafts().whereIn("fiscal_year", years).select("id")),
      ...(sets.length === 0 ? [] : await drafts().whereIn("id", sets).select("id")),
    ];
    return ids(found, "id");
  }
  if (INPUTS.includes(collection)) return ids(await drafts().select("id"), "id");
  if (keys.length === 0) return [];
  let plans;
  if (collection === PLANS) plans = keys;
  else if (config.rows.includes(collection))
    plans = ids(await db(collection).whereIn("id", keys).select("plan_id"), "plan_id");
  else return [];
  const sets =
    plans.length === 0
      ? []
      : ids(await db(PLANS).whereIn("id", plans).select("financial_plan_id"), "financial_plan_id");
  return sets.length === 0 ? [] : ids(await drafts().whereIn("id", sets).select("id"), "id");
}

/**
 * Runs `run` for each Financial Plan marked, once writes to it have stopped for `delayMs`, or
 * `maxWaitMs` after the first, so many rows changed at once cost one run. A mark may wait by its own
 * `timing`; a draft waits by the shortest delay any of its marks asked for. Runs one at a time, and
 * one marked again while it runs runs once more.
 */
function draftQueue(run, delayMs, maxWaitMs) {
  const standard = { delayMs, maxWaitMs };
  const waiting = new Map();
  const ready = new Set();
  let draining;
  const drain = async () => {
    while (ready.size > 0) {
      const [id] = ready;
      ready.delete(id);
      await run(id).catch(() => {});
    }
    draining = undefined;
  };
  const due = (id) => {
    waiting.delete(id);
    ready.add(id);
    draining ??= drain();
  };
  return {
    mark(ids, timing = standard) {
      for (const id of ids) {
        const before = waiting.get(id);
        const since = before?.since ?? Date.now();
        const kept = before && before.timing.delayMs < timing.delayMs ? before.timing : timing;
        clearTimeout(before?.timer);
        const wait = Math.max(0, Math.min(kept.delayMs, since + kept.maxWaitMs - Date.now()));
        waiting.set(id, { since, timing: kept, timer: setTimeout(() => due(id), wait) });
      }
    },
  };
}

/**
 * Marks for `drafts` every draft with no results, such as those from before drafts had any, or a migration cleared, and
 * every draft whose results another engine worked out, such as before a deploy. Answers how many.
 */
async function markStale(config, db, drafts) {
  const { rows } = await db.raw(
    `SELECT id FROM ${SETS} WHERE status = 'draft' AND NOT EXISTS (SELECT 1 FROM ${RESULTS}` +
      ` WHERE ${RESULTS}.financial_plan_id = ${SETS}.id AND ${RESULTS}.platform_version = ?)`,
    [config.platformVersion],
  );
  drafts.mark(rows.map((set) => set.id));
  return rows.length;
}

/**
 * Runs `settle` when Directus starts, and again once each schema apply's burst of events stops. A migration runs before
 * the start, but the apply that adds the columns it makes room for comes after, from the deploy, so a draft's results
 * worked out at the start can fail until then.
 */
function onSchema({ action, init }, settle, debounceMs = DEBOUNCE_MS) {
  let pending;
  init("app.after", settle);
  for (const event of SCHEMA_EVENTS)
    action(event, () => {
      clearTimeout(pending);
      pending = setTimeout(settle, debounceMs);
    });
}

/**
 * The plans' row tables in an order that copies a row only after every row it links to, such as an
 * offering before its activities.
 */
function copyOrder(config) {
  const order = [];
  const visit = (table, path) => {
    if (order.includes(table)) return;
    if (path.includes(table))
      throw new Error(`frozen-plans: plan rows link in a loop: ${[...path, table].join(" → ")}`);
    for (const linked of Object.values(config.links[table] ?? {}))
      if (linked !== table) visit(linked, [...path, table]);
    order.push(table);
  };
  for (const table of config.rows) visit(table, []);
  return order;
}

/**
 * A row as it reads, ready to write back: JSON as text, since the driver would send an array as a
 * Postgres array, which a `json` column refuses.
 */
function asWritten(row) {
  return Object.fromEntries(
    Object.entries(row).map(([field, value]) => [
      field,
      value !== null && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value)
        ? JSON.stringify(value)
        : value,
    ]),
  );
}

/**
 * Whether `user` holds the policy named `name`, given to them or to their role. `query(sql, bindings)` runs SQL
 * with `?` for each binding, and returns its rows.
 */
async function holdsPolicy(query, user, name) {
  if (!user) return false;
  const rows = await query(
    `SELECT 1 FROM directus_access a JOIN directus_policies p ON p.id = a.policy
      WHERE p.name = ? AND (a."user" = ? OR a.role = (SELECT u.role FROM directus_users u WHERE u.id = ?))
      LIMIT 1`,
    [name, user, user],
  );
  return rows.length > 0;
}

const DAY_MS = 86_400_000;
const pad2 = (n) => String(n).padStart(2, "0");
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** `date` `years` later, on the same day of the month, or the month's last day for February 29. */
function addYears(date, years) {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${pad2(m)}-${pad2(Math.min(d, last))}`;
}

/** Whether a planned session is a camp week: it starts on a Monday and ends that week. */
function isCampWeek(starts, ends) {
  const days = (Date.parse(`${ends}T00:00:00Z`) - Date.parse(`${starts}T00:00:00Z`)) / DAY_MS;
  return new Date(`${starts}T00:00:00Z`).getUTCDay() === 1 && days >= 0 && days <= 6;
}

/**
 * Moves a copied row's dates `years` on, for a copy from another year (cyc-seattle/platform#430, decision 7). A camp
 * week, and every activity and block, moves 52 weeks a year, so it keeps its weekday; until camp weeks follow the
 * school calendar, that's the nearest week. Everything else moves by whole years.
 */
function moveDates(table, copy, years) {
  const byYears = (date) => addYears(date, years);
  const byWeeks = (date) => addDays(date, 364 * years);
  const move = (field, by) => {
    if (copy[field] != null) copy[field] = by(dateString(copy[field]));
  };
  if (table === PLAN_SESSIONS) {
    const by = isCampWeek(dateString(copy.starts_on), dateString(copy.ends_on)) ? byWeeks : byYears;
    move("starts_on", by);
    move("ends_on", by);
  } else if (table === "plan_activities" || table === "plan_activity_blocks") move("date", byWeeks);
  else if (table === "plan_terms") {
    move("starts_on", byYears);
    move("ends_on", byYears);
  } else if (table === "plan_closed_dates") move("date", byYears);
  else if (table === "plan_budget_lines" && copy.fiscal_year != null) copy.fiscal_year += years;
}

/**
 * Copies a new Financial Plan's parent into it: a draft copy of each of the parent's plans, with
 * every row, each link pointing at the copy of the row it linked to. A copy from another year's
 * makes no catalog rows: its planned sessions and offerings have no actuals until Sync from plan makes
 * them (cyc-seattle/platform#430). Its dates move to its year (`moveDates`).
 * Does nothing if the Financial Plan has no parent, or already has plans.
 */
async function copyParent(config, db, setId) {
  return db.transaction(async (trx) => {
    const set = await trx(SETS).where("id", setId).first();
    if (!set?.parent_id) return false;
    if (await trx(PLANS).where("financial_plan_id", setId).first()) return false;
    const copyOf = new Map();
    for (const source of await trx(PLANS).where("financial_plan_id", set.parent_id).select("*")) {
      const copy = { ...asWritten(source), id: crypto.randomUUID(), financial_plan_id: setId };
      await trx(PLANS).insert(copy);
      copyOf.set(source.id, copy.id);
    }
    const ids = [...copyOf.keys()];
    const copied = [];
    const offTheClub = await clubCosts(trx, set.parent_id, ids);
    const scholarships = new Set();
    const parent = await trx(SETS).where("id", set.parent_id).first();
    const years = set.fiscal_year - parent.fiscal_year;
    for (const table of copyOrder(config)) {
      const links = Object.entries(config.links[table] ?? {});
      const rows = ids.length === 0 ? [] : await trx(table).whereIn("plan_id", ids).select("*");
      const self = links.filter(([, linked]) => linked === table);
      const kept = rows.filter((row) => {
        const where = offTheClub(table, row);
        if (where?.scholarship) scholarships.add(row.account_id);
        return !where?.scholarship;
      });
      const copies = kept.map((row) => {
        const copy = { ...asWritten(row), id: crypto.randomUUID(), plan_id: copyOf.get(row.plan_id) };
        // So Sync from plan finds the same planned row in each of a year's Financial Plans (cyc-seattle/platform#430).
        if ("copied_from_id" in row) copy.copied_from_id = row.id;
        // Next year's planned session and term aren't this year's catalog session and term.
        if (table === PLAN_SESSIONS && parent.fiscal_year !== set.fiscal_year) copy.session_id = null;
        if (table === PLAN_TERMS && parent.fiscal_year !== set.fiscal_year) copy.term_id = null;
        // A cost on the whole club, from before the triggers refused one, goes where cyc0057 moved a draft's.
        const where = offTheClub(table, row);
        if (where) Object.assign(copy, { cost_center_type: where.type, cost_center_id: where.id });
        copyOf.set(row.id, copy.id);
        return copy;
      });
      if (table === OFFERINGS && parent.fiscal_year !== set.fiscal_year) {
        // Next year's planned offering has no actual yet: Sync from plan makes it once the plan is frozen
        // (cyc-seattle/platform#430). It keeps the product its actual gave it, if it had none of its own.
        for (const copy of copies) {
          if (copy.product_id == null && copy.offering_id != null) {
            const was = await trx(CATALOG_OFFERINGS).where("id", copy.offering_id).first();
            copy.product_id = was?.product_id ?? null;
          }
          copy.offering_id = null;
        }
      }
      if (years !== 0) {
        for (const copy of copies) moveDates(table, copy, years);
      }
      for (const copy of copies) {
        for (const [field, linked] of links) {
          if (copy[field] == null) continue;
          // A link to a row in the same table is set once every copy has its id.
          copy[field] = linked === table ? null : copyOf.get(copy[field]);
        }
      }
      for (let i = 0; i < copies.length; i += 500) await trx(table).insert(copies.slice(i, i + 500));
      for (const [field] of self) {
        for (const row of kept.filter((r) => r[field] != null)) {
          await trx(table)
            .where("id", copyOf.get(row.id))
            .update({ [field]: copyOf.get(row[field]) });
        }
      }
      copied.push(
        ...kept
          .map((row) => ({ ...row, cost_center_id: offTheClub(table, row)?.id ?? row.cost_center_id }))
          .filter((r) => r.cost_center_id != null)
          .map((row) => ({ table, row })),
      );
    }
    // Scholarships are a share of programs' revenue, as cyc0057 made a draft's.
    const plan = copyOf.get(offTheClub.operations);
    for (const account of plan === undefined ? [] : scholarships) {
      const charge = { rate: 0.02, product_kinds: JSON.stringify(["program"]) };
      const found = await trx(REVENUE_CHARGES).where("plan_id", plan).where("account_id", account).first();
      if (found) await trx(REVENUE_CHARGES).where("id", found.id).update(charge);
      else {
        await trx(REVENUE_CHARGES).insert({
          id: crypto.randomUUID(),
          plan_id: plan,
          name: "Scholarships",
          account_id: account,
          ...charge,
        });
      }
    }
    // A cost center names an offering or a pool by its row's id, or a catalog row, whose id stays.
    for (const { table, row } of copied) {
      const center = copyOf.get(row.cost_center_id);
      if (center !== undefined) await trx(table).where("id", copyOf.get(row.id)).update({ cost_center_id: center });
    }
    return true;
  });
}

/**
 * Where a parent's cost on the whole club goes in its copy, since the triggers refuse one there: a scholarship to its
 * Operations Plan's charge, fundraising to Fundraising, anything else to its management pool. Null for any other row.
 */
async function clubCosts(trx, parentId, planIds) {
  const plans = await trx(PLANS).where("financial_plan_id", parentId).select("id", "kind");
  const none = Object.assign(() => null, { operations: plans.find((p) => p.kind === "operations")?.id });
  const lines = [];
  for (const table of [BUDGET_LINES, LABOR_LINES]) {
    const rows = await trx(table).whereIn("plan_id", planIds).where("cost_center_type", "org").select("*");
    lines.push(...rows.map((row) => ({ ...row, labor: table === LABOR_LINES })));
  }
  if (lines.length === 0) return none;
  const accountIds = [...new Set(lines.map((l) => l.account_id).filter((id) => id != null))];
  const accounts = new Map(
    (accountIds.length === 0 ? [] : await trx(ACCOUNTS).whereIn("id", accountIds).select("*")).map((a) => [a.id, a]),
  );
  const scholarshipLines = new Set(
    (await trx("form_990_lines").where("part", "IX").where("line", "2").select("id")).map((l) => l.id),
  );
  const pools = (await trx(POOLS).whereIn("plan_id", planIds).select("*"))
    .filter((p) => p.function === "management")
    .sort((a, b) => Number(a.name !== "Management and general") - Number(b.name !== "Management and general"));
  const pool = pools[0]?.id ?? null;
  const where = new Map();
  for (const line of lines) {
    const account = accounts.get(line.account_id);
    const { labor } = line;
    if (!labor && account !== undefined && account.type !== "expense") continue;
    if (!labor && scholarshipLines.has(account?.form_990_line_id)) where.set(line.id, { scholarship: true });
    else if ((line.function ?? account?.default_function) === "fundraising") {
      where.set(line.id, { type: "fundraising", id: null });
    } else if (pool !== null) where.set(line.id, { type: "pool", id: pool });
  }
  return Object.assign(
    (table, row) => ((table === BUDGET_LINES || table === LABOR_LINES) && where.get(row.id)) || null,
    {
      operations: none.operations,
    },
  );
}

// Applying a schema emits these once it commits. A changed table may need its trigger again, and a draft its results.
const SCHEMA_EVENTS = ["collections", "fields", "relations"].flatMap((scope) =>
  ["create", "update", "delete"].map((event) => `${scope}.${event}`),
);
// Coalesces the burst of events one schema apply emits into one install, and one look for drafts to work out again.
const DEBOUNCE_MS = 1000;
// Coalesces a burst of writes to a draft, such as an agent's over MCP, into one run of the engine.
const DRAFT_DELAY_MS = 1000;
// So a steady stream of writes to a draft still updates its results.
const DRAFT_MAX_WAIT_MS = 10_000;
// A catalog write changes every draft, and comes in bulk from a backfill or a sync, so it waits longer.
const CATALOG_TIMING = { delayMs: 30_000, maxWaitMs: 120_000 };
// How long a write's drafts wait for its action, which never comes if the write fails.
const BEFORE_TTL_MS = 60_000;

function register({ filter, action, init }, { services, env, database, getSchema, logger }) {
  // Written beside this file by `backend`, from ./policies.ts.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
  const config = require("./config.json");
  const bootstrapAdmin = String(env["ADMIN_EMAIL"] ?? "").toLowerCase();
  const watched = new Set([PLANS, SETS, ...config.results, ...config.rows]);

  const connect = (trx) => ({
    query: async (sql) => (await trx.raw(sql)).rows,
    exec: (sql) => trx.raw(sql),
  });
  const install = async () => {
    try {
      const { missing, installed } = await database.transaction((trx) => installTriggers(config, connect(trx)));
      if (missing.length > 0) {
        logger.warn(`frozen-plans: no triggers yet, since these tables lack columns: ${missing.join(", ")}`);
        return;
      }
      if (installed) logger.info(`frozen-plans: installed the triggers on ${triggered(config).length} planning tables`);
    } catch (error) {
      logger.error(error, "frozen-plans: couldn't install the triggers. Writes that skip this hook aren't checked.");
    }
  };
  filter("database.error", (error) => databaseError(error));

  // The engine, bundled beside this file by `backend` (./engine-files.ts).
  const engine = engineWorker(url.pathToFileURL(path.join(__dirname, "planning-index.mjs")).href);
  const results = async (id) => {
    try {
      return await writeSetResults(config, database, id, engine);
    } catch (error) {
      logger.error(error, `frozen-plans: couldn't write the results of ${id}`);
      throw error;
    }
  };
  // One at a time, so two schema applies close together don't check the same plan twice at once.
  let backfilling = Promise.resolve();
  const backfill = () =>
    (backfilling = backfilling.then(async () => {
      try {
        for (const { id } of await keptWithoutValues(database)) {
          const counts = await backfillValues(config, database, id, engine);
          if (counts === undefined) continue;
          const text = Object.entries(counts).map(([table, c]) => `${table} ${c.matched}/${c.rows}`);
          logger.info(`frozen-plans: gave the results of ${id} the values that match: ${text.join(", ")}`);
        }
      } catch (error) {
        logger.error(error, "frozen-plans: couldn't give the frozen plans' results their values");
      }
    }));
  const drafts = draftQueue(
    async (id) => {
      try {
        const started = performance.now();
        const timing = {};
        if (await writeDraftResults(config, database, id, engine, timing)) {
          const ms = (n) => `${Math.round(n)} ms`;
          logger.info(
            `frozen-plans: worked out the draft results of ${id} in ${ms(performance.now() - started)}` +
              ` (clear ${ms(timing.clear)}, reads ${ms(timing.reads)}, engine ${ms(timing.engine)},` +
              ` writes ${ms(timing.writes)}, ${timing.rows} rows)`,
          );
        }
      } catch (error) {
        logger.error(error, `frozen-plans: couldn't work out the draft results of ${id}`);
      }
    },
    DRAFT_DELAY_MS,
    DRAFT_MAX_WAIT_MS,
  );
  onSchema({ action, init }, async () => {
    await install();
    try {
      const count = await markStale(config, database, drafts);
      if (count > 0) {
        logger.info(`frozen-plans: working out the results of ${count} drafts that have none from this engine`);
      }
    } catch (error) {
      logger.error(error, "frozen-plans: couldn't list the drafts to work out their results");
    }
    await backfill();
  });
  const changed = async (collection, keys) => {
    try {
      drafts.mark(await draftsChangedBy(config, database, collection, keys), timingFor(collection));
    } catch (error) {
      logger.error(error, `frozen-plans: couldn't tell which drafts a change to ${collection} changes`);
    }
  };
  const copy = async (id) => {
    try {
      return await copyParent(config, database, id);
    } catch (error) {
      logger.error(error, `frozen-plans: couldn't copy the parent of ${id}`);
      throw error;
    }
  };
  // Directus checks access, and commits the write, before its actions run.
  action("items.update", async ({ collection, keys, payload }) => {
    if (collection !== SETS || payload?.status !== "frozen") return;
    for (const key of keys ?? []) await results(key).catch(() => {});
  });
  action("items.create", async ({ collection, key }) => {
    if (collection === SETS) {
      await copy(key).catch(() => {});
      drafts.mark([key]);
    } else await changed(collection, [key]);
  });
  action("items.update", ({ collection, keys }) => changed(collection, keys ?? []));
  // A deleted row can't be traced to the draft it was in once the write commits, so the write's
  // filter finds it first, for its action.
  const before = new Map();
  filter("items.delete", async (keys, { collection }, { database }) => {
    const found = await draftsChangedBy(config, database, collection, keys).catch(() => []);
    if (found.length > 0) {
      const id = `${collection}|${JSON.stringify(keys)}`;
      before.set(id, found);
      setTimeout(() => before.delete(id), BEFORE_TTL_MS).unref?.();
    }
    return keys;
  });
  action("items.delete", ({ collection, keys }) => {
    const id = `${collection}|${JSON.stringify(keys)}`;
    drafts.mark(before.get(id) ?? [], timingFor(collection));
    before.delete(id);
  });

  // The deploy asks this whether every trigger is in place (`FrozenPlansCheck`). It answers with
  // names and yes or no, never data.
  init("routes.custom.before", ({ app }) => {
    const adminOnly = (handler) => async (req, res) => {
      if (req.accountability?.admin !== true) {
        res.status(403).json({ errors: [{ message: "Only an admin can do this." }] });
        return;
      }
      await handler(req, res);
    };
    // The engine this Directus works numbers out with, so an app can tell a draft's results are older.
    app.get("/frozen-plans/engine", (req, res) => {
      if (!req.accountability?.user) {
        res.status(401).json({ errors: [{ message: "Sign in to do this." }] });
        return;
      }
      res.json({ platform_version: config.platformVersion });
    });
    // Whether the request's user may edit a Financial Plan.
    const mayEditFor = async (req) => {
      const permissions = new services.PermissionsService({
        accountability: req.accountability,
        schema: req.schema ?? (await getSchema()),
        knex: database,
      });
      return async (setId) =>
        (await permissions.getItemPermissions(SETS, setId).catch(() => undefined))?.update.access === true;
    };
    // Works out a draft's results again now, for anyone who may edit it, such as after a new engine.
    app.post("/frozen-plans/drafts/:id/results", async (req, res) => {
      const id = req.params.id;
      try {
        const mayEdit = await mayEditFor(req);
        const status = await workOutAgain(config, database, id, engine, mayEdit);
        if (status === 200) res.json({ written: true });
        else res.status(status).json({ errors: [{ message: status === 403 ? NOT_EDITOR : NOT_DRAFT }] });
      } catch (error) {
        logger.error(error, `frozen-plans: couldn't work out the draft results of ${id}`);
        res.status(500).json({ errors: [{ message: "Couldn't work out the draft's results." }] });
      }
    });
    // Saves a checkpoint of a draft, for anyone who may edit it, with a note such as "Before Summer staffing changes".
    app.post("/frozen-plans/drafts/:id/checkpoints", async (req, res) => {
      const id = req.params.id;
      const fail = (status, message) => res.status(status).json({ errors: [{ message }] });
      try {
        if (!(await (await mayEditFor(req))(id))) return fail(403, NOT_EDITOR);
        const note = checkpointNote(req.body?.note);
        if (note === undefined) return fail(400, CHECKPOINT_NOTE);
        const saved = await saveCheckpoint(
          config,
          database,
          id,
          { note, user: req.accountability?.user, now: new Date().toISOString() },
          engine,
        );
        if (saved === undefined) return fail(409, NOT_DRAFT_CHECKPOINT);
        res.json({ id: saved });
      } catch (error) {
        logger.error(error, `frozen-plans: couldn't save a checkpoint of ${id}`);
        fail(500, "Couldn't save the checkpoint.");
      }
    });
    // Fills in a frozen Financial Plan's results, if writing them failed when it was frozen.
    app.post(
      "/frozen-plans/results/:id",
      adminOnly(async (req, res) => {
        try {
          res.json({ written: await results(req.params.id) });
        } catch {
          res.status(500).json({ errors: [{ message: "Couldn't work out the frozen results." }] });
        }
      }),
    );
    // Copies a new Financial Plan's parent into it, if that failed when it was added.
    app.post(
      "/frozen-plans/copy/:id",
      adminOnly(async (req, res) => {
        try {
          res.json({ copied: await copy(req.params.id) });
        } catch {
          res.status(500).json({ errors: [{ message: "Couldn't copy the Financial Plan's parent." }] });
        }
      }),
    );
    app.get(
      "/frozen-plans/status",
      adminOnly(async (_req, res) => {
        try {
          res.json(await database.transaction((trx) => triggerStatus(config, connect(trx))));
        } catch (error) {
          logger.error(error, "frozen-plans: couldn't read the triggers");
          res.status(500).json({ errors: [{ message: "Couldn't read the frozen-plans triggers." }] });
        }
      }),
    );
  });

  const lookupIn = (database) => ({
    planIds: async (collection, keys) =>
      keys.length === 0
        ? []
        : (await database(collection).select("plan_id").whereIn("id", keys)).map((row) => row.plan_id),
    plans: async (ids) =>
      ids.length === 0
        ? []
        : database(PLANS).select("id", "financial_plan_id", "kind", "program_area_id").whereIn("id", ids),
    sets: async (ids) =>
      ids.length === 0 ? [] : database(SETS).select("id", "status", "archived_at", "fiscal_year").whereIn("id", ids),
    checkpointsOf: async (ids) =>
      ids.length === 0 ? [] : database(SETS).select("id").whereIn("parent_id", ids).where("status", CHECKPOINT),
    holds: (user, name) => holdsPolicy(async (sql, bindings) => (await database.raw(sql, bindings)).rows, user, name),
    rows: async (collection, keys) => {
      if (keys.length === 0) return [];
      if (collection === PLAN_TERMS) {
        return database(`${PLAN_TERMS} as t`)
          .join(`${PLANS} as p`, "p.id", "t.plan_id")
          .join(`${SETS} as s`, "s.id", "p.financial_plan_id")
          .select("t.name", "s.fiscal_year")
          .whereIn("t.id", keys);
      }
      return database(collection)
        .select(collection === OFFERINGS ? ["product_id"] : ["starts_on", "ends_on"])
        .whereIn("id", keys);
    },
    actual: async (collection, id) => {
      if (collection === OFFERINGS) return database(CATALOG_OFFERINGS).select("product_id").where("id", id).first();
      if (collection === PLAN_TERMS) return database("terms").select("year", "name").where("id", id).first();
      return database("sessions").select("starts_on", "ends_on").where("id", id).first();
    },
    // Only so the tests can clean up after themselves (`backend:frozenPlansDeletable`).
    deletesFrozen: async (user) => {
      if (!config.deletable || !user || !bootstrapAdmin) return false;
      const found = await database("directus_users").select("email").where("id", user).first();
      return (found?.email ?? "").toLowerCase() === bootstrapAdmin;
    },
  });

  for (const event of ["create", "update", "delete"]) {
    filter(`items.${event}`, async (payload, meta, { database, accountability }) => {
      if (!watched.has(meta.collection)) return payload;
      const keys = event === "delete" ? payload : (meta.keys ?? []);
      const checked = await guard(
        {
          collection: meta.collection,
          event,
          payload,
          keys,
          user: accountability?.user,
          admin: accountability?.admin === true,
          now: new Date().toISOString(),
        },
        config,
        lookupIn(database),
      );
      if (event === "create" && meta.collection === OFFERINGS) return withPlanned(checked, database);
      if (event === "create" && meta.collection === CAPITAL_ITEMS) return withRank(checked, database);
      return checked;
    });
  }
}

module.exports = register;
module.exports.guard = guard;
module.exports.databaseError = databaseError;
module.exports.installTriggers = installTriggers;
module.exports.triggerStatus = triggerStatus;
module.exports.fingerprint = fingerprint;
module.exports.triggerStatements = triggerStatements;
module.exports.writeSetResults = writeSetResults;
module.exports.writeDraftResults = writeDraftResults;
module.exports.workOutAgain = workOutAgain;
module.exports.draftsChangedBy = draftsChangedBy;
module.exports.draftQueue = draftQueue;
module.exports.markStale = markStale;
module.exports.onSchema = onSchema;
module.exports.engineWorker = engineWorker;
module.exports.copyParent = copyParent;
module.exports.saveCheckpoint = saveCheckpoint;
module.exports.valuesFor = valuesFor;
module.exports.backfillValues = backfillValues;
module.exports.resultRows = resultRows;
module.exports.checkpointNote = checkpointNote;
module.exports.CHECKPOINT_STAYS = CHECKPOINT_STAYS;
module.exports.HAS_CHECKPOINTS = HAS_CHECKPOINTS;
module.exports.CHECKPOINT_SAVED = CHECKPOINT_SAVED;
module.exports.withPlanned = withPlanned;
module.exports.withRank = withRank;
module.exports.NEEDS_PRODUCT = NEEDS_PRODUCT;
module.exports.WRITE_BACK_ADMIN = WRITE_BACK_ADMIN;
module.exports.NOT_PLAN_WRITER = NOT_PLAN_WRITER;
module.exports.ACTUAL_PRODUCT = ACTUAL_PRODUCT;
module.exports.ACTUAL_DATES = ACTUAL_DATES;
module.exports.ACTUAL_TERM = ACTUAL_TERM;
module.exports.ONE_TERM_NAME = ONE_TERM_NAME;
module.exports.copyOrder = copyOrder;
module.exports.REFUSED = REFUSED;
module.exports.RESULTS_BY_HOOK = RESULTS_BY_HOOK;
module.exports.SET_STAYS = SET_STAYS;
module.exports.PLANS_FIXED = PLANS_FIXED;
module.exports.PLAN_STAYS = PLAN_STAYS;
module.exports.NEEDS_OPERATIONS = NEEDS_OPERATIONS;
module.exports.ONE_PER_AREA = ONE_PER_AREA;
module.exports.ONE_PER_DATE = ONE_PER_DATE;
module.exports.IN_FORCE_NOT_ARCHIVED = IN_FORCE_NOT_ARCHIVED;
module.exports.ARCHIVED_NOT_ACTIVE = ARCHIVED_NOT_ACTIVE;
module.exports.ACTIVE_STAYS = ACTIVE_STAYS;
module.exports.BONUS_IN_OPERATIONS = BONUS_IN_OPERATIONS;
module.exports.SHORT_NOTES = SHORT_NOTES;
module.exports.CAPITAL_IN_LIST = CAPITAL_IN_LIST;
module.exports.ASSET_WITH_LINES = ASSET_WITH_LINES;
module.exports.COST_ON_CLUB = COST_ON_CLUB;
module.exports.CLUB_LINES_STAY = CLUB_LINES_STAY;
module.exports.holdsPolicy = holdsPolicy;
