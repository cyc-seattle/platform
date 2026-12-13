// The plan-to-catalog sync's difference (cyc-seattle/platform#395): what the frozen Financial Plan in force for
// a year plans that the catalog doesn't have yet, including the actuals it hasn't made (cyc-seattle/platform#430).
// A person reviews it and applies what they choose, so it shows every difference every time, with no stored base.
import type {
  DateString,
  Id,
  PlanActivity,
  PlanActivityBlock,
  PlanOffering,
  PlanSession,
  PlanTerm,
  TimeString,
} from "./types.ts";

/** A catalog term, as the sync reads it (cyc-seattle/platform#457). */
export interface SyncTerm {
  id: Id;
  year: number;
  /** None for the year term. */
  name: string | null;
  starts_on: DateString;
  ends_on: DateString;
  archived_at: string | null;
}

/** A catalog session, as the sync reads it. */
export interface SyncSession {
  id: Id;
  name: string;
  starts_on: DateString | null;
  ends_on: DateString | null;
  /** Its Clubspot camp, which the sync passes through. */
  clubspot_camp_id: Id | null;
  archived_at: string | null;
}

/** A catalog offering, as the sync reads it, with its session's name, Clubspot camp and dates as its own. */
export interface SyncOffering {
  id: Id;
  product_id: Id;
  session_id: Id | null;
  name: string | null;
  /** Its session's Clubspot camp. */
  clubspot_camp_id: Id | null;
  starts_on: DateString | null;
  ends_on: DateString | null;
  capacity: number | null;
  price_cents: number | null;
  archived_at: string | null;
  confirmed_count: number;
  /** Its catalog term. */
  term_id: Id;
}

/** One day of the week a catalog offering meets: 1 is Monday, 7 Sunday. */
export interface ScheduleDay {
  weekday: number;
  start_time: TimeString;
  end_time: TimeString;
}

/** A catalog offering's row in its schedule. */
export interface SyncScheduleRow extends ScheduleDay {
  id: Id;
  offering_id: Id;
}

/** A catalog activity: one day an offering meets, with its times. */
export interface SyncActivity {
  id: Id;
  offering_id: Id;
  date: DateString;
  start_time: TimeString;
  end_time: TimeString;
  archived_at: string | null;
  /** The catalog block it's in, if any. */
  block_id?: Id | null;
}

/** A catalog activity block: catalog activities on one day that share their coaches and boats. */
export interface SyncBlock {
  id: Id;
  date: DateString;
  name: string | null;
  archived_at: string | null;
}

export interface SyncInput {
  /** The Financial Plan in force for the year, whose plans hold `planOfferings` and `planActivities`. */
  financialPlan: { id: Id; status: "draft" | "frozen" | "checkpoint"; fiscal_year: number };
  /** Its Operations Plan's terms, which Sync from plan makes first. */
  planTerms: (Pick<PlanTerm, "id" | "name" | "starts_on" | "ends_on"> & { term_id: Id | null })[];
  /** The catalog's terms for the year, archived ones included. */
  terms: SyncTerm[];
  planSessions: (Pick<PlanSession, "id" | "name" | "starts_on" | "ends_on"> & { session_id: Id | null })[];
  planOfferings: (Pick<PlanOffering, "id" | "offering_id" | "capacity" | "price_cents"> & {
    product_id: Id | null;
    plan_session_id: Id | null;
    term_id: Id;
  })[];
  planActivities: (Pick<PlanActivity, "id" | "offering_id" | "date" | "start_time" | "end_time" | "kind"> & {
    block_id?: Id | null;
  })[];
  /** The activity blocks of the plan in force. */
  planBlocks?: Pick<PlanActivityBlock, "id" | "date" | "name">[];
  /**
   * The catalog sessions `planSessions` link to, and the year's others, which a planned session with no actual
   * links to when one has its name and dates.
   */
  sessions: SyncSession[];
  /** Every catalog offering any of the year's Financial Plans plans, archived ones' included. */
  offerings: SyncOffering[];
  /**
   * The other live catalog offerings in `sessions`, such as one clubspot-sync made, which a planned offering with
   * no actual links to when it's the only one of its product in its session.
   */
  sessionOfferings?: SyncOffering[];
  /** Those offerings' schedules. */
  schedule: SyncScheduleRow[];
  /** Those offerings' activities. */
  activities: SyncActivity[];
  /** The catalog blocks those activities are in, archived ones' included. */
  blocks?: SyncBlock[];
}

/** A plan term, as the year's catalog term it's to be. */
export interface PlannedTerm {
  plan_term_id: Id;
  year: number;
  name: string | null;
  starts_on: DateString;
  ends_on: DateString;
}

/** A catalog term's date its plan term gives another value. */
export interface TermFieldChange {
  field: "starts_on" | "ends_on";
  plan: DateString;
  catalog: DateString;
}

/**
 * What the catalog lacks of the plan's terms: a catalog term to make; one with the plan term's year and name to link
 * the plan term to; or one already linked whose dates the plan changes. A link shows the dates it changes too.
 */
export type TermDifference =
  | { kind: "make"; planned: PlannedTerm }
  | { kind: "link"; planned: PlannedTerm; term: SyncTerm; fields: TermFieldChange[] }
  | { kind: "change"; planned: PlannedTerm; term: SyncTerm; fields: TermFieldChange[] };

/** A catalog term, or the plan term whose make makes it. */
export type TermRef = { term_id: Id } | { make: Id };

/** A catalog offering's field the plan gives another value. Its dates are its session's (`SessionChange`). */
export interface FieldChange {
  field: "capacity" | "price_cents";
  plan: number | null;
  catalog: number | null;
}

/** A catalog session's name or date its planned sessions give another value. */
export interface SessionFieldChange {
  field: "name" | "starts_on" | "ends_on";
  plan: string;
  catalog: string | null;
}

/** A planned session's name and dates, with the planned sessions in the plan in force that share them. */
export interface PlannedSession {
  /** Names the make, for the offering makes in it. */
  key: string;
  plan_session_ids: Id[];
  name: string;
  starts_on: DateString;
  ends_on: DateString;
}

/**
 * What the catalog lacks of the plan's sessions: a catalog session to make, in the Clubspot camp the person applying
 * picks, or none; one to link, which already has the planned name and dates; one whose name or dates the plan
 * changes; or one whose planned sessions disagree, which can't be applied until the plans agree.
 */
export type SessionDifference =
  | { kind: "make"; planned: PlannedSession }
  | { kind: "link"; planned: PlannedSession; session: SyncSession }
  | { kind: "change"; session: SyncSession; plan_session_ids: Id[]; fields: SessionFieldChange[] }
  | { kind: "conflict"; session: SyncSession; planned: PlannedSession[] };

/**
 * A planned offering with no actual: a catalog offering to make, in its session's actual or the one a session
 * make makes, with the plan's capacity, price, schedule and activities; or one to link, the only live catalog
 * offering of its product in its session's actual.
 */
export type OfferingMake =
  | {
      kind: "make";
      plan_offering_id: Id;
      product_id: Id;
      /** Its catalog session, or the `key` of the session make that makes it. */
      session: { session_id: Id } | { make: string };
      capacity: number | null;
      price_cents: number | null;
      /** Its plan offering's term's catalog term, or the plan term whose make makes it. */
      term: TermRef;
      schedule: ScheduleDay[];
      adds: ActivityAdd[];
      skipped: { plan_activity_id: Id; date: DateString }[];
    }
  | { kind: "link"; plan_offering_id: Id; offering: SyncOffering };

/** A planned offering with no actual that the sync can't make, and why. */
export interface OfferingBlocked {
  plan_offering_id: Id;
  reason: "no product" | "no session" | "no term";
}

export interface ActivityAdd {
  plan_activity_id: Id;
  date: DateString;
  start_time: TimeString;
  end_time: TimeString;
}

export interface ActivityChange {
  activity_id: Id;
  date: DateString;
  start_time: TimeString;
  /** Its end time in the catalog, and in the plan. */
  end_time: { catalog: TimeString; plan: TimeString };
  /** Whether it's archived in the catalog, so applying it brings it back. */
  restore: boolean;
}

export interface ActivityArchive {
  activity_id: Id;
  date: DateString;
  start_time: TimeString;
}

/** What one catalog offering lacks of the plan, and the plan's activities the sync leaves out. */
export interface OfferingDifference {
  offering: SyncOffering;
  plan_offering_id: Id;
  fields: FieldChange[];
  /**
   * Its plan offering's term's catalog term, and its own, when they differ; otherwise null, as for a plan offering
   * whose term isn't in the plan in force's Operations Plan.
   */
  term: { plan: TermRef; catalog: Id | null } | null;
  /** The plan's schedule, and the catalog's, when they differ; otherwise null. */
  schedule: { plan: ScheduleDay[]; catalog: ScheduleDay[] } | null;
  adds: ActivityAdd[];
  changes: ActivityChange[];
  archives: ActivityArchive[];
  /** Plan activities with no start or end time, which a catalog activity can't be made from. */
  skipped: { plan_activity_id: Id; date: DateString }[];
}

/** A catalog activity a block difference moves in or out of a block. */
export interface BlockActivity {
  activity_id: Id;
  offering_id: Id;
  date: DateString;
  start_time: TimeString;
}

/**
 * A plan block's catalog block to make, with the catalog activities its plan activities have; one to change, the
 * catalog block on its date that holds the most of them, whose name, archive or activities differ; or a catalog block
 * that holds activities of the year's planned offerings and that no plan block matches, to archive.
 */
export type BlockDifference =
  | { kind: "make"; plan_block_id: Id; date: DateString; name: string; activities: BlockActivity[] }
  | {
      kind: "change";
      plan_block_id: Id;
      block: SyncBlock;
      /** Its name in the plan, when the catalog's differs; otherwise null. */
      name: string | null;
      /** Whether it's archived in the catalog, so applying it brings it back. */
      restore: boolean;
      /** Its activities that go in it, from another block or none. */
      joins: BlockActivity[];
      /** The activities in it that its plan block doesn't have, which go in no block. */
      leaves: BlockActivity[];
    }
  | { kind: "archive"; block: SyncBlock };

/** A plan block with activities on another day, which its catalog block would hold too. */
export interface BlockWarning {
  plan_block_id: Id;
  date: DateString;
  name: string;
  activities: { plan_activity_id: Id; date: DateString }[];
}

export type CatalogDifference =
  | { refused: "draft" }
  | {
      refused?: undefined;
      /** Each catalog term to make, link or change, which come first. */
      terms: TermDifference[];
      /** Each catalog session to make, link or change, or whose planned sessions disagree. */
      sessions: SessionDifference[];
      /** Each planned offering's actual to make or link. */
      makes: OfferingMake[];
      /** Planned offerings with no actual that can't be made yet. */
      blocked: OfferingBlocked[];
      /** Each planned catalog offering with a difference, or a plan activity skipped. */
      offerings: OfferingDifference[];
      /** Catalog offerings a Financial Plan for the year plans, but the plan in force doesn't. */
      archives: SyncOffering[];
      /**
       * Each catalog block to make, change or archive. A plan activity whose catalog activity isn't made yet is left
       * out, and shows once it is.
       */
      blocks: BlockDifference[];
      /** Plan blocks with activities on another day. */
      blockWarnings: BlockWarning[];
    };

const time = (t: TimeString): TimeString => (t.length === 5 ? `${t}:00` : t);
const sameTime = (a: TimeString | null, b: TimeString | null) =>
  a === null ? b === null : b !== null && time(a) === time(b);

/** ISO weekday, 1 for Monday to 7 for Sunday, of a `YYYY-MM-DD`. */
function weekdayOf(date: DateString): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The Monday of a date's week, which names the week. */
function weekOf(date: DateString): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (weekdayOf(date) - 1));
  return d.toISOString().slice(0, 10);
}

/** Whether a plan activity is one the catalog has: not a setup or clean up, which are only the plan's. */
const inCatalog = (a: Pick<SyncInput["planActivities"][number], "kind">) => a.kind !== "setup" && a.kind !== "clean_up";

/**
 * An offering's schedule from its plan activities with both times, but travel, setup and clean up: each weekday with an activity
 * in at least half the weeks that have any, at the start and end most of them share there, the earlier on a tie.
 */
export function scheduleOf(activities: SyncInput["planActivities"]): ScheduleDay[] {
  const timed = activities.filter(
    (a) => a.kind !== "travel" && inCatalog(a) && a.start_time !== null && a.end_time !== null,
  );
  const weeks = new Set(timed.map((a) => weekOf(a.date))).size;
  const days: ScheduleDay[] = [];
  for (let weekday = 1; weekday <= 7; weekday++) {
    const on = timed.filter((a) => weekdayOf(a.date) === weekday);
    if (new Set(on.map((a) => weekOf(a.date))).size * 2 < weeks || on.length === 0) continue;
    const counts = new Map<string, number>();
    for (const a of on) {
      const pair = `${time(a.start_time!)}|${time(a.end_time!)}`;
      counts.set(pair, (counts.get(pair) ?? 0) + 1);
    }
    const [best] = [...counts].sort(([a, m], [b, n]) => n - m || a.localeCompare(b));
    const [start_time, end_time] = best![0].split("|") as [TimeString, TimeString];
    days.push({ weekday, start_time, end_time });
  }
  return days;
}

const scheduleKey = (days: ScheduleDay[]) =>
  days
    .map((d) => `${d.weekday}|${time(d.start_time)}|${time(d.end_time)}`)
    .sort()
    .join(",");

const FIELDS = ["capacity", "price_cents"] as const;
const SESSION_FIELDS = ["name", "starts_on", "ends_on"] as const;

const sessionKey = (s: { name: string; starts_on: DateString | null; ends_on: DateString | null }) =>
  `${s.name}|${s.starts_on}|${s.ends_on}`;

/** Each group of `rows` that share a key, in the order its first row comes. */
function groupBy<T>(rows: T[], key: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups.values()];
}

const plannedOf = (rows: SyncInput["planSessions"]): PlannedSession => ({
  key: sessionKey(rows[0]!),
  plan_session_ids: rows.map((r) => r.id),
  name: rows[0]!.name,
  starts_on: rows[0]!.starts_on,
  ends_on: rows[0]!.ends_on,
});

/**
 * The plan's sessions against the catalog's: planned sessions with no actual, grouped by name and dates across the
 * plan's Program Plans, link to the one live catalog session with those, else make one; each catalog session the
 * plan links to takes its planned name and dates. Returns them, and each planned session's catalog session or make.
 */
function sessionDifference(input: SyncInput) {
  const sessions = new Map(input.sessions.map((s) => [s.id, s]));
  const result: SessionDifference[] = [];
  const actualOf = new Map<Id, { session_id: Id } | { make: string }>();
  for (const group of groupBy(
    input.planSessions.filter((s) => s.session_id === null),
    sessionKey,
  )) {
    const planned = plannedOf(group);
    const same = input.sessions.filter((s) => s.archived_at === null && sessionKey(s) === planned.key);
    if (same.length === 1) {
      result.push({ kind: "link", planned, session: same[0]! });
      for (const id of planned.plan_session_ids) actualOf.set(id, { session_id: same[0]!.id });
    } else {
      result.push({ kind: "make", planned });
      for (const id of planned.plan_session_ids) actualOf.set(id, { make: planned.key });
    }
  }
  for (const group of groupBy(
    input.planSessions.filter((s) => s.session_id !== null),
    (s) => s.session_id!,
  )) {
    for (const s of group) actualOf.set(s.id, { session_id: s.session_id! });
    const session = sessions.get(group[0]!.session_id!);
    if (session === undefined) continue;
    const plans = groupBy(group, sessionKey);
    if (plans.length > 1) {
      result.push({ kind: "conflict", session, planned: plans.map(plannedOf) });
      continue;
    }
    const fields = SESSION_FIELDS.filter((f) => group[0]![f] !== session[f]).map((field) => ({
      field,
      plan: group[0]![field],
      catalog: session[field],
    }));
    if (fields.length > 0) result.push({ kind: "change", session, plan_session_ids: group.map((s) => s.id), fields });
  }
  return { sessions: result, actualOf };
}

const TERM_FIELDS = ["starts_on", "ends_on"] as const;

/**
 * The plan's terms against the catalog's: a plan term finds its catalog term by its link, else by its year and name
 * (cyc-seattle/platform#457), and takes the plan's dates. A link to a term of another year or name, such as one
 * renamed since, counts as none, so the term links again. Returns them, and each plan term's catalog term or make.
 */
function termDifference(input: SyncInput) {
  const result: TermDifference[] = [];
  const actualOf = new Map<Id, TermRef>();
  const year = input.financialPlan.fiscal_year;
  const terms = input.terms;
  const byName = (name: string | null) => terms.find((t) => t.year === year && (t.name || null) === (name || null));
  for (const pt of input.planTerms) {
    const planned = { plan_term_id: pt.id, year, name: pt.name || null, starts_on: pt.starts_on, ends_on: pt.ends_on };
    const linked = terms.find((t) => t.id === pt.term_id && t.year === year && (t.name || null) === planned.name);
    const term = linked ?? byName(planned.name);
    if (term === undefined) {
      result.push({ kind: "make", planned });
      actualOf.set(pt.id, { make: pt.id });
      continue;
    }
    actualOf.set(pt.id, { term_id: term.id });
    const fields = TERM_FIELDS.filter((f) => planned[f] !== term[f]).map((field) => ({
      field,
      plan: planned[field],
      catalog: term[field],
    }));
    if (linked === undefined) result.push({ kind: "link", planned, term, fields });
    else if (fields.length > 0) result.push({ kind: "change", planned, term, fields });
  }
  return { terms: result, actualOf };
}

const sameTerm = (a: TermRef, b: Id | null) => "term_id" in a && a.term_id === b;

/** Each plan activity of `own` with both times, as a catalog activity to add, and those it skips. */
function addsOf(own: SyncInput["planActivities"]) {
  const adds: ActivityAdd[] = [];
  const skipped: { plan_activity_id: Id; date: DateString }[] = [];
  for (const a of own) {
    if (a.start_time === null || a.end_time === null) skipped.push({ plan_activity_id: a.id, date: a.date });
    else
      adds.push({ plan_activity_id: a.id, date: a.date, start_time: time(a.start_time), end_time: time(a.end_time) });
  }
  return { adds, skipped };
}

const sortByDay = <T extends { date: DateString; start_time?: TimeString }>(rows: T[]) =>
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? ""));

/**
 * What the frozen Financial Plan in force lacks in the catalog: its terms, first; the catalog sessions and offerings
 * it plans with no actual yet, to make or link, each offering in its term; each linked catalog session's name and dates; each linked catalog offering's capacity
 * and price, its schedule, and its activities; and the catalog offerings the year's other Financial Plans plan but
 * this one doesn't. A draft is refused, so the catalog never takes numbers the board didn't approve.
 */
export function catalogDifference(input: SyncInput): CatalogDifference {
  if (input.financialPlan.status !== "frozen") return { refused: "draft" };
  const offerings = new Map(input.offerings.map((o) => [o.id, o]));
  const planned = new Set(input.planOfferings.map((o) => o.offering_id));
  const { terms, actualOf: termOf } = termDifference(input);
  const planTerm = (po: SyncInput["planOfferings"][number]) => termOf.get(po.term_id) ?? null;
  const { sessions, actualOf } = sessionDifference(input);
  const makes: OfferingMake[] = [];
  const blocked: OfferingBlocked[] = [];
  const linked = new Set<Id>();
  for (const po of input.planOfferings) {
    if (po.offering_id !== null) continue;
    const session = po.plan_session_id === null ? undefined : actualOf.get(po.plan_session_id);
    // A term that isn't in the Operations Plan has no catalog term to make the offering in.
    const term = planTerm(po);
    if (po.product_id === null || session === undefined || term === null) {
      const reason = po.product_id === null ? "no product" : session === undefined ? "no session" : "no term";
      blocked.push({ plan_offering_id: po.id, reason });
      continue;
    }
    if ("session_id" in session) {
      const live = [...input.offerings, ...(input.sessionOfferings ?? [])].filter(
        (o) =>
          o.session_id === session.session_id &&
          o.product_id === po.product_id &&
          o.archived_at === null &&
          !planned.has(o.id),
      );
      if (live.length === 1 && !linked.has(live[0]!.id)) {
        linked.add(live[0]!.id);
        makes.push({ kind: "link", plan_offering_id: po.id, offering: live[0]! });
        continue;
      }
    }
    const own = input.planActivities.filter((a) => a.offering_id === po.id && inCatalog(a));
    const { adds, skipped } = addsOf(own);
    makes.push({
      kind: "make",
      plan_offering_id: po.id,
      product_id: po.product_id,
      session,
      capacity: po.capacity ?? null,
      price_cents: po.price_cents ?? null,
      term,
      schedule: scheduleOf(own),
      adds: sortByDay(adds),
      skipped: sortByDay(skipped),
    });
  }
  const result: OfferingDifference[] = [];
  /** Each plan activity's catalog activity, which block differences move. */
  const actualActivity = new Map<Id, SyncActivity>();
  for (const po of input.planOfferings) {
    const offering = po.offering_id === null ? undefined : offerings.get(po.offering_id);
    if (offering === undefined) continue;
    const fields = FIELDS.filter((f) => (po[f] ?? null) !== (offering[f] ?? null)).map((field) => ({
      field,
      plan: po[field] ?? null,
      catalog: offering[field] ?? null,
    }));
    const planned = planTerm(po);
    const term =
      planned === null || sameTerm(planned, offering.term_id) ? null : { plan: planned, catalog: offering.term_id };
    const own = input.planActivities.filter((a) => a.offering_id === po.id && inCatalog(a));
    const plan = scheduleOf(own);
    const catalog = input.schedule
      .filter((s) => s.offering_id === offering.id)
      .map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time }))
      .sort((a, b) => a.weekday - b.weekday);
    const schedule = scheduleKey(plan) === scheduleKey(catalog) ? null : { plan, catalog };

    const theirs = input.activities.filter((a) => a.offering_id === offering.id);
    const matched = new Set<Id>();
    const adds: ActivityAdd[] = [];
    const changes: ActivityChange[] = [];
    const skipped: OfferingDifference["skipped"] = [];
    for (const a of own) {
      if (a.start_time === null || a.end_time === null) {
        skipped.push({ plan_activity_id: a.id, date: a.date });
        continue;
      }
      const match = theirs.find((c) => !matched.has(c.id) && c.date === a.date && sameTime(c.start_time, a.start_time));
      if (match === undefined) {
        adds.push({ plan_activity_id: a.id, date: a.date, start_time: time(a.start_time), end_time: time(a.end_time) });
        continue;
      }
      matched.add(match.id);
      actualActivity.set(a.id, match);
      const restore = match.archived_at !== null;
      if (restore || !sameTime(match.end_time, a.end_time)) {
        changes.push({
          activity_id: match.id,
          date: a.date,
          start_time: time(a.start_time),
          end_time: { catalog: time(match.end_time), plan: time(a.end_time) },
          restore,
        });
      }
    }
    const archives = theirs
      .filter((c) => !matched.has(c.id) && c.archived_at === null)
      .map((c) => ({ activity_id: c.id, date: c.date, start_time: time(c.start_time) }));
    if (
      fields.length + adds.length + changes.length + archives.length + skipped.length > 0 ||
      schedule !== null ||
      term !== null
    ) {
      result.push({
        offering,
        plan_offering_id: po.id,
        fields,
        term,
        schedule,
        adds: sortByDay(adds),
        changes: sortByDay(changes),
        archives: sortByDay(archives),
        skipped: sortByDay(skipped),
      });
    }
  }
  const archives = input.offerings.filter((o) => !planned.has(o.id) && o.archived_at === null);
  return {
    terms,
    sessions,
    makes,
    blocked,
    offerings: result,
    archives,
    ...blockDifference(input, actualActivity),
  };
}

const blockActivity = (a: SyncActivity): BlockActivity => ({
  activity_id: a.id,
  offering_id: a.offering_id,
  date: a.date,
  start_time: time(a.start_time),
});

/**
 * The plan's blocks against the catalog's (cyc-seattle/platform#430), matched by date and the catalog activities they
 * hold: each plan block takes the catalog block on its date that holds the most of its activities, one each.
 */
function blockDifference(input: SyncInput, actualActivity: Map<Id, SyncActivity>) {
  const planBlocks = [...(input.planBlocks ?? [])].sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const blocks = input.blocks ?? [];
  const activitiesOf = new Map<Id, SyncActivity[]>();
  const blockWarnings: BlockWarning[] = [];
  for (const pb of planBlocks) {
    const own = input.planActivities.filter((a) => a.block_id === pb.id && a.offering_id !== null && inCatalog(a));
    const away = own.filter((a) => a.date !== pb.date);
    if (away.length > 0)
      blockWarnings.push({
        plan_block_id: pb.id,
        date: pb.date,
        name: pb.name,
        activities: sortByDay(away.map((a) => ({ plan_activity_id: a.id, date: a.date }))),
      });
    activitiesOf.set(
      pb.id,
      own.flatMap((a) => actualActivity.get(a.id) ?? []),
    );
  }
  const joined = new Set([...activitiesOf.values()].flat().map((a) => a.id));
  const taken = new Set<Id>();
  const result: BlockDifference[] = [];
  for (const pb of planBlocks) {
    const theirs = activitiesOf.get(pb.id)!;
    if (theirs.length === 0) continue;
    const held = (b: SyncBlock) => theirs.filter((a) => a.block_id === b.id).length;
    const [block] = blocks
      .filter((b) => b.date === pb.date && !taken.has(b.id) && held(b) > 0)
      .sort((a, b) => held(b) - held(a) || (a.archived_at === null ? -1 : 1) - (b.archived_at === null ? -1 : 1));
    if (block === undefined) {
      result.push({
        kind: "make",
        plan_block_id: pb.id,
        date: pb.date,
        name: pb.name,
        activities: sortByDay(theirs.map(blockActivity)),
      });
      continue;
    }
    taken.add(block.id);
    const joins = theirs.filter((a) => a.block_id !== block.id).map(blockActivity);
    const leaves = input.activities
      .filter((a) => a.block_id === block.id && a.archived_at === null && !joined.has(a.id))
      .map(blockActivity);
    const name = block.name === pb.name ? null : pb.name;
    const restore = block.archived_at !== null;
    if (name !== null || restore || joins.length + leaves.length > 0)
      result.push({
        kind: "change",
        plan_block_id: pb.id,
        block,
        name,
        restore,
        joins: sortByDay(joins),
        leaves: sortByDay(leaves),
      });
  }
  for (const block of blocks) {
    if (taken.has(block.id) || block.archived_at !== null) continue;
    if (input.activities.some((a) => a.block_id === block.id)) result.push({ kind: "archive", block });
  }
  return { blocks: result, blockWarnings };
}

/**
 * The ids of the planned row `id` and every row that's the same planned row in another Financial Plan: copied from
 * it, or it from them, through any number of copies. Pass every year's rows, so two plans copied from last year's
 * match; Sync from plan writes an actual's id back to those in its year's plans.
 */
export function samePlannedRows(rows: { id: Id; copied_from_id: Id | null }[], id: Id): Id[] {
  const next = new Map<Id, Id[]>();
  const link = (a: Id, b: Id) => next.set(a, [...(next.get(a) ?? []), b]);
  for (const r of rows) {
    if (r.copied_from_id === null) continue;
    link(r.id, r.copied_from_id);
    link(r.copied_from_id, r.id);
  }
  const seen = new Set([id]);
  const queue = [id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const n of next.get(at) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return [...seen];
}
