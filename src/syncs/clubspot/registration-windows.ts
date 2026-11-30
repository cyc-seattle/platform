import winston from "winston";
import { type DirectusClient } from "../runtime/index.ts";

/**
 * Clubspot's scheduled registration (cyc-seattle/platform#430): a camp whose `registration_status` is `scheduled`
 * takes registrations only between a rule's open and close times. Its default rule is the camp's window, and a rule
 * that lists classes is theirs. This works out, for each camp and class, its window and whether it takes
 * registrations now, so Sail Team and the website read one field instead of the rules. The pass runs every hour, on
 * every camp, whatever the camp's backoff, so a window opening or shutting shows within the hour.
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

/** What the pass reads from Clubspot: the camps discovery finds, and their live rules. */
export interface ClubspotWindows {
  camps: WindowCamp[];
  rules: RegistrationRule[];
}

/** Writes every camp's and class's registration fields that changed, and returns how many rows it wrote. */
export async function syncRegistrationWindows(
  directus: DirectusClient,
  windows: ClubspotWindows,
  now: Date,
): Promise<number> {
  const fields = ["registration_opens_at", "registration_closes_at", "registration_open"];
  const [existingCamps, existingClasses] = await Promise.all([
    directus.readItems<CampWindowRow>("clubspot_camps", {
      limit: -1,
      fields: ["id", "registration_status", ...fields],
    }),
    directus.readItems<ClassWindowRow>("clubspot_classes", { limit: -1, fields: ["id", "camp_id", ...fields] }),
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
  return plan.camps.length + plan.classes.length;
}
