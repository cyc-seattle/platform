import winston from "winston";
import { type DirectusClient } from "../runtime/index.ts";

/**
 * Clubspot's scheduled registration (cyc-seattle/platform#430): a camp whose `registration_status` is `scheduled`
 * takes registrations only between a rule's open and close times. Its default rule is the camp's window, and a rule
 * that lists classes is theirs. This works out, for each camp and class, its window and whether it takes
 * registrations now, so Sail Team and the website read one field instead of the rules. The pass runs every hour, on
 * every camp, whatever the camp's backoff, so a window opening or shutting shows within the hour. It writes each class's
 * price in each session too, which Clubspot's entry fees hold, for the same reason: a quiet camp's schedule pass can be
 * days away.
 */

/** A Clubspot camp as the pass reads it. Discovery finds only camps that aren't archived. */
export interface WindowCamp {
  id: string;
  /** `open`, `closed` or `scheduled`, or null on a camp from before Clubspot had it. */
  registration_status: string | null;
  registration_closed: boolean;
}

/** One of Clubspot's `camp_registration_scheduled` rules that isn't archived. */
export interface RegistrationRule {
  id: string;
  campId: string;
  /** The camp's own window, which a class without a rule of its own follows. */
  isDefault: boolean;
  classIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

/** The registration fields the pass writes on `clubspot_camps` and `clubspot_classes`. */
export interface WindowFields {
  registration_opens_at: string | null;
  registration_closes_at: string | null;
  registration_open: boolean;
}

export interface CampWindowRow extends WindowFields {
  id: string;
  registration_status: string | null;
}

export interface ClassWindowRow extends WindowFields {
  id: string;
  camp_id: string;
}

export interface WindowPlan {
  camps: { id: string; patch: Partial<CampWindowRow> }[];
  classes: { id: string; patch: Partial<ClassWindowRow> }[];
  /** Classes in more than one live rule, which take the newest. */
  conflicts: { classId: string; ruleIds: string[] }[];
}

type Window = { startsAt: string | null; endsAt: string | null };

const newest = (rules: RegistrationRule[]) => rules.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

const iso = (at: string | null | undefined) => (at == null ? null : new Date(at).toISOString());

/** Whether `window` holds `now`. An open or close time left out doesn't limit it. */
function within(window: Window | undefined, now: Date): boolean {
  if (window === undefined) return false;
  if (window.startsAt !== null && now < new Date(window.startsAt)) return false;
  if (window.endsAt !== null && now >= new Date(window.endsAt)) return false;
  return true;
}

/** Whether a camp, or a class in it with `window`, takes registrations at `now`. */
function takes(camp: WindowCamp, window: Window | undefined, now: Date): boolean {
  switch (camp.registration_status) {
    case "open":
      return true;
    case "closed":
      return false;
    case "scheduled":
      return within(window, now);
    default:
      return !camp.registration_closed;
  }
}

/** The patch that brings `existing` to `desired`, comparing times as instants. */
function patchOf<Row extends WindowFields>(existing: Row, desired: Partial<Row>): Partial<Row> {
  const patch: Partial<Row> = {};
  for (const [key, value] of Object.entries(desired) as [keyof Row, Row[keyof Row]][]) {
    const was = existing[key];
    const same =
      key === "registration_opens_at" || key === "registration_closes_at"
        ? iso(was as string | null) === value
        : was === value;
    if (!same) patch[key] = value;
  }
  return patch;
}

/**
 * Plans the registration fields of every camp and class in the CRM. A camp discovery no longer finds, such as one
 * archived in Clubspot, and its classes, take no registrations; their windows stay as they were.
 */
export function planRegistrationWindows(input: {
  camps: WindowCamp[];
  rules: RegistrationRule[];
  existingCamps: CampWindowRow[];
  existingClasses: ClassWindowRow[];
  now: Date;
}): WindowPlan {
  const { now } = input;
  const camps = new Map(input.camps.map((c) => [c.id, c]));
  const plan: WindowPlan = { camps: [], classes: [], conflicts: [] };

  const defaults = new Map<string, RegistrationRule>();
  const byClass = new Map<string, RegistrationRule[]>();
  for (const rule of input.rules) {
    if (rule.isDefault) {
      const kept = defaults.get(rule.campId);
      if (kept === undefined || rule.createdAt > kept.createdAt) defaults.set(rule.campId, rule);
    }
    for (const classId of rule.classIds) byClass.set(classId, [...(byClass.get(classId) ?? []), rule]);
  }

  const openCamps = new Set<string>();
  for (const row of input.existingClasses) {
    const camp = camps.get(row.camp_id);
    const rules = byClass.get(row.id) ?? [];
    if (rules.length > 1) plan.conflicts.push({ classId: row.id, ruleIds: rules.map((r) => r.id) });
    const own = newest(rules);
    const desired: Partial<ClassWindowRow> =
      camp === undefined
        ? { registration_open: false }
        : {
            registration_opens_at: iso(own?.startsAt ?? null),
            registration_closes_at: iso(own?.endsAt ?? null),
            registration_open: takes(camp, own ?? defaults.get(camp.id), now),
          };
    if (desired.registration_open) openCamps.add(row.camp_id);
    const patch = patchOf(row, desired);
    if (Object.keys(patch).length > 0) plan.classes.push({ id: row.id, patch });
  }

  for (const row of input.existingCamps) {
    const camp = camps.get(row.id);
    const rule = camp && defaults.get(camp.id);
    const desired: Partial<CampWindowRow> =
      camp === undefined
        ? { registration_open: false }
        : {
            registration_status: camp.registration_status,
            registration_opens_at: iso(rule?.startsAt ?? null),
            registration_closes_at: iso(rule?.endsAt ?? null),
            registration_open: openCamps.has(camp.id) || takes(camp, rule, now),
          };
    const patch = patchOf(row, desired);
    if (Object.keys(patch).length > 0) plan.camps.push({ id: row.id, patch });
  }
  return plan;
}

/** One of a class's live entry fees: its price in one session, or in every session with none of its own. */
export interface EntryFee {
  classId: string;
  sessionId: string | null;
  feeCents: number | null;
  createdAt: string;
}

export interface SessionClassFeeRow {
  id: string;
  session_id: string;
  class_id: string;
  fee_cents: number | null;
}

/** What the pass reads from Clubspot: the camps discovery finds, their live rules, their classes and live fees. */
export interface ClubspotWindows {
  camps: WindowCamp[];
  rules: RegistrationRule[];
  /** Every class in those camps, so a class whose fees are all gone loses its price. */
  classIds: string[];
  fees: EntryFee[];
}

/**
 * Plans each class's price in each session (cyc-seattle/platform#430): its live entry fee for that session, else its
 * live entry fee with no session, the class's default. Edited prices leave the old fee archived, so a class with two
 * live fees for one session takes the newer, and is reported. A class discovery didn't find keeps its price.
 */
export function planSessionClassFees(
  classIds: readonly string[],
  fees: readonly EntryFee[],
  existing: readonly SessionClassFeeRow[],
): { updates: { id: string; fee_cents: number | null }[]; conflicts: { classId: string; sessionId: string | null }[] } {
  const chosen = new Map<string, EntryFee>();
  const conflicts: { classId: string; sessionId: string | null }[] = [];
  for (const fee of fees) {
    const key = `${fee.classId}:${fee.sessionId ?? ""}`;
    const kept = chosen.get(key);
    if (kept !== undefined) conflicts.push({ classId: fee.classId, sessionId: fee.sessionId });
    if (kept === undefined || fee.createdAt > kept.createdAt) chosen.set(key, fee);
  }
  const found = new Set(classIds);
  const updates = existing.flatMap((row) => {
    if (!found.has(row.class_id)) return [];
    const fee = (chosen.get(`${row.class_id}:${row.session_id}`) ?? chosen.get(`${row.class_id}:`))?.feeCents ?? null;
    return (row.fee_cents ?? null) === fee ? [] : [{ id: row.id, fee_cents: fee }];
  });
  return { updates, conflicts };
}

/** Writes every camp's and class's registration fields that changed, and returns how many rows it wrote. */
export async function syncRegistrationWindows(
  directus: DirectusClient,
  windows: ClubspotWindows,
  now: Date,
): Promise<number> {
  const fields = ["registration_opens_at", "registration_closes_at", "registration_open"];
  const [existingCamps, existingClasses, existingSessionClasses] = await Promise.all([
    directus.readItems<CampWindowRow>("clubspot_camps", {
      limit: -1,
      fields: ["id", "registration_status", ...fields],
    }),
    directus.readItems<ClassWindowRow>("clubspot_classes", { limit: -1, fields: ["id", "camp_id", ...fields] }),
    directus.readItems<SessionClassFeeRow>("clubspot_session_classes", {
      limit: -1,
      fields: ["id", "session_id", "class_id", "fee_cents"],
    }),
  ]);
  const plan = planRegistrationWindows({ ...windows, existingCamps, existingClasses, now });
  for (const { classId, ruleIds } of plan.conflicts)
    winston.warn("A Clubspot class is in more than one registration window; it takes the newest", { classId, ruleIds });
  if (plan.camps.length > 0)
    await directus.updateItems<CampWindowRow>(
      "clubspot_camps",
      plan.camps.map(({ id, patch }) => ({ id, ...patch })),
    );
  if (plan.classes.length > 0)
    await directus.updateItems<ClassWindowRow>(
      "clubspot_classes",
      plan.classes.map(({ id, patch }) => ({ id, ...patch })),
    );
  const prices = planSessionClassFees(windows.classIds, windows.fees, existingSessionClasses);
  for (const conflict of prices.conflicts)
    winston.warn("A Clubspot class has more than one live entry fee for one session; it takes the newest", conflict);
  if (prices.updates.length > 0)
    await directus.updateItems<SessionClassFeeRow>("clubspot_session_classes", prices.updates);
  return plan.camps.length + plan.classes.length + prices.updates.length;
}
