import type { FrozenPlansConfig } from "./policies.ts";

export interface Write {
  collection: string;
  event: "create" | "update" | "delete";
  payload: Record<string, unknown> | string[];
  /** The rows an update or delete touches. */
  keys?: string[];
  user?: string | null;
  /** Whether the writer is an admin, who may do anything a policy allows. */
  admin?: boolean;
  now: string;
}

export interface Plan {
  id: string;
  financial_plan_id: string;
  kind: "program_area" | "operations";
  program_area_id: string | null;
}

export interface FinancialPlan {
  id: string;
  status: "draft" | "frozen" | "checkpoint";
  /** When it was archived, or none. */
  archived_at?: string | null;
  fiscal_year?: number;
}

export interface Lookup {
  planIds(collection: string, keys: string[]): Promise<string[]>;
  plans(ids: string[]): Promise<Plan[]>;
  sets(ids: string[]): Promise<FinancialPlan[]>;
  /** The checkpoints saved from these Financial Plans. */
  checkpointsOf(ids: string[]): Promise<{ id: string }[]>;
  deletesFrozen(user: string | null | undefined): Promise<boolean>;
  holds(user: string | null | undefined, name: string): Promise<boolean>;
  rows(collection: string, keys: string[]): Promise<Record<string, unknown>[]>;
  actual(collection: string, id: string): Promise<Record<string, unknown> | undefined>;
}

/** Runs SQL inside the transaction the caller opened. */
export interface Database {
  query(sql: string): Promise<Record<string, unknown>[]>;
  exec(sql: string): Promise<unknown>;
}

/** Throws a 403 for a write that would change a frozen Financial Plan; otherwise the payload to write. */
export function guard(write: Write, config: FrozenPlansConfig, lookup: Lookup): Promise<unknown>;

/** Directus's error for a database error: a trigger's refusal as a 403 or 400, otherwise as it is. */
export function databaseError(error: unknown): unknown;

/**
 * Installs the triggers, unless the same ones are on every table. `missing` lists the tables that
 * lack a column they need, and then it installs none.
 */
export function installTriggers(
  config: FrozenPlansConfig,
  db: Database,
): Promise<{ missing: string[]; installed: boolean }>;

export interface TriggerStatus {
  /** The installed triggers' {@link fingerprint}, or null when there are none. */
  fingerprint: string | null;
  /** Whether each table has its trigger. */
  tables: Record<string, boolean>;
}

/** What the hook's `/frozen-plans/status` endpoint answers. */
export function triggerStatus(config: FrozenPlansConfig, db: Database): Promise<TriggerStatus>;

/** A hash of the triggers `config` installs. */
export function fingerprint(config: FrozenPlansConfig): string;

/** The statements that install the triggers. */
export function triggerStatements(config: FrozenPlansConfig): string[];

/** The engine's `computePlan`, as the hook loads it, or on a worker thread. */
export interface Engine {
  computePlan(data: unknown): unknown;
}

/** The engine module at `engineUrl`, whose `computePlan` runs on a worker thread. */
export function engineWorker(engineUrl: string): { computePlan(data: unknown): Promise<unknown> };

export const REFUSED: string;
export const RESULTS_BY_HOOK: string;
export const SET_STAYS: string;
export const PLANS_FIXED: string;
export const PLAN_STAYS: string;
export const NEEDS_OPERATIONS: string;
export const ONE_PER_AREA: string;
export const ONE_PER_DATE: string;
export const IN_FORCE_NOT_ARCHIVED: string;
export const ARCHIVED_NOT_ACTIVE: string;
export const ACTIVE_STAYS: string;
export const BONUS_IN_OPERATIONS: string;
export const SHORT_NOTES: string;
export const CAPITAL_IN_LIST: string;
export const ASSET_WITH_LINES: string;
export const COST_ON_CLUB: string;
export const CLUB_LINES_STAY: string;
/** Whether `user` holds the policy named `name`, given to them or to their role. */
export function holdsPolicy(
  query: (sql: string, bindings: unknown[]) => Promise<Record<string, unknown>[]>,
  user: string | null | undefined,
  name: string,
): Promise<boolean>;

/**
 * Copies a new Financial Plan's parent into it: a draft copy of each plan, with every row and its
 * key. `db` is Directus's knex. Returns whether it copied anything.
 */
export function copyParent(config: FrozenPlansConfig, db: unknown, setId: string): Promise<boolean>;

/**
 * Saves a checkpoint of a draft: a copy of it at one moment, with `note`, and its results worked out once. Returns the
 * checkpoint's id, or undefined if `draftId` isn't a draft.
 */
export function saveCheckpoint(
  config: FrozenPlansConfig,
  db: unknown,
  draftId: string,
  stamp: { note: string; user?: string | null; now: string },
  engine: Engine,
): Promise<string | undefined>;

/** A checkpoint's note, trimmed, or undefined if it isn't one line of 1 to 280 characters. */
export function checkpointNote(note: unknown): string | undefined;
export const CHECKPOINT_STAYS: string;
export const HAS_CHECKPOINTS: string;
export const CHECKPOINT_SAVED: string;

/**
 * A new plan offering's payload with its product and planned session, taken from its catalog offering when it gives
 * neither. `db` is Directus's knex. Refuses one with no product and no catalog offering.
 */
export function withPlanned<T extends Record<string, unknown>>(
  payload: T,
  db: unknown,
): Promise<T & { product_id?: string; plan_session_id?: string }>;
/** A new capital item's payload, ranked after its plan's others when it gives no rank. `db` is Directus's knex. */
export function withRank<T extends Record<string, unknown>>(payload: T, db: unknown): Promise<T & { sort?: number }>;
export const NEEDS_PRODUCT: string;
export const WRITE_BACK_ADMIN: string;
export const NOT_PLAN_WRITER: string;
export const ACTUAL_PRODUCT: string;
export const ACTUAL_DATES: string;
export const ACTUAL_TERM: string;
export const ONE_TERM_NAME: string;

/** The plans' row tables, each after every table it links to. */
export function copyOrder(config: FrozenPlansConfig): string[];

/**
 * Works out a frozen Financial Plan's results with the engine, from the plans it holds, and writes
 * them, unless it already has them. `db` is Directus's knex. Returns whether it wrote them.
 */
export function writeSetResults(
  config: FrozenPlansConfig,
  db: unknown,
  setId: string,
  engine: Engine,
): Promise<boolean>;

/** How many of a result table's rows the backfill found, and gave values. */
export interface ValueCounts {
  rows: number;
  matched: number;
}

/**
 * Gives a frozen Financial Plan's or checkpoint's results from before they stored values the ones the engine gives
 * where their amounts match (cyc-seattle/platform#554), once. Returns each table's counts, or undefined when it has
 * already been checked, or isn't kept.
 */
export function backfillValues(
  config: FrozenPlansConfig,
  db: unknown,
  setId: string,
  engine: Engine,
): Promise<Record<string, ValueCounts> | undefined>;

/** A Financial Plan's result rows, as the engine's output gives them, before they have ids. */
export function resultRows(
  data: unknown,
  out: unknown,
  operations: string | undefined,
): Record<string, Record<string, unknown>[]> & { totals: Record<string, unknown> };

/**
 * The values stored results gain from the engine's fresh rows, where their amounts match: each table's updates by id,
 * the shared costs to insert, and each table's counts.
 */
export function valuesFor(
  stored: Record<string, Record<string, unknown>[]>,
  fresh: Record<string, Record<string, unknown>[]>,
  setId: string,
): {
  updates: Record<string, { id: string; fields: Record<string, unknown> }[]>;
  inserts: Record<string, unknown>[];
  counts: Record<string, ValueCounts>;
};

/**
 * Works out a draft Financial Plan's results again, in place of the ones it has, and returns whether
 * it wrote them. If the engine fails, it clears them and throws. `db` is Directus's knex.
 */
export function writeDraftResults(
  config: FrozenPlansConfig,
  db: unknown,
  setId: string,
  engine: Engine,
  timing?: DraftTiming,
): Promise<boolean>;

/** How long each part of a draft's run took, in ms, and how many result rows it wrote. */
export interface DraftTiming {
  clear?: number;
  reads?: number;
  engine?: number;
  writes?: number;
  rows?: number;
}

/**
 * Works out a draft's results again now, for a user who `mayEdit` it. Answers with an HTTP status:
 * 403 if they may not, 409 if it isn't a draft, and 200 once they're written.
 */
export function workOutAgain(
  config: FrozenPlansConfig,
  db: unknown,
  setId: string,
  engine: Engine,
  mayEdit: (setId: string) => Promise<boolean>,
): Promise<200 | 403 | 409>;

/** The draft Financial Plans whose results a write to these rows of `collection` changes. */
export function draftsChangedBy(
  config: FrozenPlansConfig,
  db: unknown,
  collection: string,
  keys: string[],
): Promise<string[]>;

/**
 * Runs `run` once for each Financial Plan marked, after writes to it stop for `delayMs`, or
 * `maxWaitMs` after the first, one at a time. A mark may pass its own `timing`; a draft waits by the
 * shortest delay its marks asked for.
 */
export function draftQueue(
  run: (id: string) => Promise<unknown>,
  delayMs: number,
  maxWaitMs: number,
): { mark(ids: string[], timing?: { delayMs: number; maxWaitMs: number }): void };

/** Marks for `drafts` every draft with no results from this engine, and answers how many. */
export function markStale(
  config: { platformVersion: string },
  db: unknown,
  drafts: { mark(ids: string[]): void },
): Promise<number>;

/** Runs `settle` when Directus starts, and again once each schema apply's burst of events stops. */
export function onSchema(
  hooks: {
    action(event: string, handler: () => void): void;
    init(event: string, handler: () => Promise<void>): void;
  },
  settle: () => Promise<void>,
  debounceMs?: number,
): void;
