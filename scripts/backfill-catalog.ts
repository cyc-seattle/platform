// Backfills the catalog from 2024 (cyc-seattle/platform#413): a program for each Clubspot class, an offering for each
// class and session with sailors, the 2026 plan-made offerings merged into their Clubspot match, and the schedules
// that can be known. Run once, by hand.
//
// The dry run only reads (every request is a GET). It writes a review for the maintainer and a plan of the writes:
//
//   DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<a token that reads the catalog, plans and Clubspot> \
//     node scripts/backfill-catalog.ts --review <review>.md --plan <plan>.json
//
// Once the maintainer approves the review, an admin applies the plan as it was reviewed. Each create has its ID, so
// a second run skips the rows the first made:
//
//   DIRECTUS_URL=… DIRECTUS_TOKEN=<an admin's token> node scripts/backfill-catalog.ts --apply <plan>.json
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { scheduleOf } from "../src/planning/index.ts";

export const SINCE = "2024-01-01";
/** The year whose frozen plans give a program's camp-week times. */
export const PLAN_YEAR = 2026;

export interface Camp {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  archived: boolean;
}
export interface Session {
  id: string;
  camp_id: string;
  name: string | null;
  start_date: string | null;
  end_date: string | null;
  archived: boolean;
}
export interface Class {
  id: string;
  camp_id: string;
  name: string;
}
export interface Entry {
  class_id: string;
  session_id: string;
  status: string;
}
export interface Cap {
  class_id: string;
  session_id: string | null;
  cap: number;
}
export interface Offering {
  id: string;
  product_id: string;
  name: string | null;
  starts_on: string | null;
  ends_on: string | null;
  capacity: number | null;
  price_cents: number | null;
  registration_form_id: string | null;
  archived_at: string | null;
  clubspot_class_id: string | null;
  clubspot_session_id: string | null;
}
export interface Product {
  id: string;
  name: string;
  kind: string;
}
export interface Program {
  id: string;
  name: string;
  product_id: string;
  program_group_id: string | null;
}
export interface FinancialPlan {
  id: string;
  name: string;
  fiscal_year: number;
  status: "draft" | "frozen";
  effective_from: string | null;
  archived_at: string | null;
}
export interface PlanOffering {
  id: string;
  plan_id: string;
  offering_id: string;
}
export interface PlanActivity {
  id: string;
  offering_id: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  kind: "practice" | "regatta" | "clinic" | "travel";
}
export interface ScheduleRow {
  id: string;
  offering_id: string;
  weekday: number;
  start_time: string;
  end_time: string;
}
export interface Activity {
  id: string;
  offering_id: string;
}
export interface RegistrationForm {
  id: string;
  name: string;
  clubspot_camp_id: string | null;
  archived_at: string | null;
}

/** Everything the backfill reads from Directus. */
export interface Snapshot {
  camps: Camp[];
  sessions: Session[];
  classes: Class[];
  entries: Entry[];
  caps: Cap[];
  offerings: Offering[];
  products: Product[];
  programs: Program[];
  /** The program groups that are race teams. */
  raceTeamGroups: string[];
  financialPlans: FinancialPlan[];
  /** Each plan's Financial Plan. */
  plans: { id: string; financial_plan_id: string }[];
  planOfferings: PlanOffering[];
  planActivities: PlanActivity[];
  schedule: ScheduleRow[];
  activities: Activity[];
  forms: RegistrationForm[];
}

/** A class's program: one that exists, or a new one named for the class. */
export type Target = { kind: "existing"; program: Program; why: string } | { kind: "new"; key: string; name: string };

export interface ClassMapping {
  cls: Class;
  camp: Camp;
  year: string;
  /** Sailors in the class since 2024: its entries that aren't cancelled. */
  sailors: number;
  target: Target;
}

export interface NewProgram {
  key: string;
  name: string;
  productId: string;
  programId: string;
  /** Its last session ended before today, so it's archived. */
  archived: boolean;
  classes: ClassMapping[];
}

export interface NewOffering {
  id: string;
  cls: Class;
  camp: Camp;
  session: Session;
  sailors: number;
  /** Which program it's in: an existing one's ID, or a new one's key. */
  program: Target;
  row: Omit<Offering, "archived_at"> & { archived_at: null };
  /** Where its form and price came from, if anywhere. */
  copiedFrom: string | null;
}

export type Merge =
  | {
      kind: "merge";
      planMade: Offering;
      clubspot: Offering;
      why: string;
      /** `plan_link` moves each plan's link to the Clubspot offering; `clubspot_link`, which a frozen plan needs, moves
       * the Clubspot link to the plan-made one. */
      direction: "plan_link" | "clubspot_link";
      frozenPlans: string[];
    }
  | { kind: "alone"; planMade: Offering; why: string };

export interface ScheduleProposal {
  offeringId: string;
  /** What the offering is, for the review. */
  label: string;
  starts_on: string | null;
  ends_on: string | null;
  days: { weekday: number; start_time: string; end_time: string }[];
  source: "name" | "camp_week_plan" | "blank";
  why: string;
}

export type Operation =
  | { op: "create"; collection: string; row: Record<string, unknown> & { id: string } }
  | { op: "update"; collection: string; id: string; patch: Record<string, unknown> };

export interface Backfill {
  mappings: ClassMapping[];
  newPrograms: NewProgram[];
  offerings: NewOffering[];
  merges: Merge[];
  schedules: ScheduleProposal[];
  excluded: { what: string; why: string }[];
  operations: Operation[];
}

const key = (classId: string, sessionId: string) => `${classId}:${sessionId}`;

/** A name compared loosely: case, punctuation and "&" don't count. */
export function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A name with its years taken out too, for a weaker match. */
export function withoutYear(name: string): string {
  return normalize(name)
    .replace(/\b20\d\d\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Left out by decision 5 of cyc-seattle/platform#413: the Test Camp and the 2026 info sessions. */
export function exclusion(camp: Camp, cls: Class, session: Session): string | undefined {
  if (/\btest\b/i.test(camp.name)) return "a test camp";
  const info = /\binfo(rmation(al)?)?\b.*\bsession/i;
  if (
    (session.start_date ?? "").startsWith("2026") &&
    [cls.name, session.name ?? "", camp.name].some((n) => info.test(n))
  )
    return "a 2026 info session";
  return undefined;
}

/** Each class's program: the one its offerings have, one of the same name, or a new one with the class's name. */
export function mapClasses(
  classes: { cls: Class; camp: Camp; sailors: number; year: string }[],
  snapshot: Pick<Snapshot, "offerings" | "programs" | "products">,
): ClassMapping[] {
  const programByProduct = new Map(snapshot.programs.map((p) => [p.product_id, p]));
  const linkedProgram = new Map<string, Program>();
  for (const o of snapshot.offerings) {
    const program = programByProduct.get(o.product_id);
    if (o.clubspot_class_id !== null && program !== undefined) linkedProgram.set(o.clubspot_class_id, program);
  }
  const byName = new Map<string, Program>();
  const byNameNoYear = new Map<string, Program>();
  const productName = new Map(snapshot.products.map((p) => [p.id, p.name]));
  for (const p of snapshot.programs) {
    for (const name of [p.name, productName.get(p.product_id) ?? p.name]) {
      byName.set(normalize(name), p);
      byNameNoYear.set(withoutYear(name), p);
    }
  }
  // A class name another camp's class is linked under, such as Guppies in 2025 and 2026.
  const linkedName = new Map<string, { program: Program; camp: string }>();
  for (const { cls, camp } of classes) {
    const program = linkedProgram.get(cls.id);
    if (program !== undefined) linkedName.set(normalize(cls.name), { program, camp: camp.name });
  }
  return classes.map(({ cls, camp, sailors, year }): ClassMapping => {
    const name = normalize(cls.name);
    const linked = linkedProgram.get(cls.id);
    const target: Target =
      linked !== undefined
        ? { kind: "existing", program: linked, why: "Its other offerings are in it." }
        : byName.has(name)
          ? { kind: "existing", program: byName.get(name)!, why: "Same name." }
          : linkedName.has(name)
            ? {
                kind: "existing",
                program: linkedName.get(name)!.program,
                why: `Same name as the class in ${linkedName.get(name)!.camp}, which is in it.`,
              }
            : byNameNoYear.has(withoutYear(cls.name))
              ? { kind: "existing", program: byNameNoYear.get(withoutYear(cls.name))!, why: "Same name but the year." }
              : { kind: "new", key: name, name: cls.name.trim() };
    return { cls, camp, year, sailors, target };
  });
}

const DAY = 86_400_000;
const weekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** Whether a session is one camp week: Monday to Friday of the same week. */
export function isCampWeek(starts: string | null, ends: string | null): boolean {
  if (starts === null || ends === null) return false;
  const days = (Date.parse(ends) - Date.parse(starts)) / DAY;
  return weekday(starts) === 1 && days === 4;
}

const DAY_NAMES: [RegExp, number][] = [
  [/^mon/, 1],
  [/^tue/, 2],
  [/^wed/, 3],
  [/^thu/, 4],
  [/^fri/, 5],
  [/^sat/, 6],
  [/^sun/, 7],
];
const dayOf = (token: string) => DAY_NAMES.find(([re]) => re.test(token.toLowerCase()))?.[1];
const DAY_TOKEN = "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?";

/** The weekdays a name gives, such as "Tue/Thu", "Saturdays" or "Mon-Fri". */
export function daysIn(name: string): number[] {
  const days = new Set<number>();
  const range = new RegExp(`\\b(${DAY_TOKEN})\\s*(?:-|–|—|to|through|thru)\\s*(${DAY_TOKEN})\\b`, "gi");
  let rest = name;
  for (const m of name.matchAll(range)) {
    const from = dayOf(m[1]!);
    const to = dayOf(m[2]!);
    if (from === undefined || to === undefined || to < from) continue;
    for (let d = from; d <= to; d++) days.add(d);
    rest = rest.replace(m[0], " ");
  }
  if (/\bM\s*-\s*F\b/.test(rest)) for (let d = 1; d <= 5; d++) days.add(d);
  for (const m of rest.matchAll(new RegExp(`\\b(${DAY_TOKEN})\\b`, "gi"))) {
    const d = dayOf(m[1]!);
    if (d !== undefined) days.add(d);
  }
  return [...days].sort((a, b) => a - b);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The time range a name gives, such as "4:15-7:30pm" or "9am to 12pm", and whether its am or pm was guessed. */
export function timesIn(name: string): { start_time: string; end_time: string; guessed: boolean } | undefined {
  const m = name.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i,
  );
  if (m === null) return undefined;
  const [, h1, m1 = "00", a1, h2, m2 = "00", a2] = m;
  // "4 - 7" without minutes or a meridiem is too loose to be a time, such as ages 4-7.
  if (a1 === undefined && a2 === undefined && !(name.slice(m.index!).match(/^\d{1,2}:\d{2}/) || m[5] !== undefined))
    return undefined;
  const pm = (a: string | undefined) => (a === undefined ? undefined : a.toLowerCase().startsWith("p"));
  const to24 = (h: number, isPm: boolean) => (h % 12) + (isPm ? 12 : 0);
  const hour1 = Number(h1);
  const hour2 = Number(h2);
  if (hour1 > 12 || hour2 > 12 || Number(m1) > 59 || Number(m2) > 59) return undefined;
  let guessed = false;
  let endPm = pm(a2);
  if (endPm === undefined) {
    endPm = pm(a1) ?? hour2 < 8;
    guessed = pm(a1) === undefined;
  }
  let startPm = pm(a1);
  if (startPm === undefined) {
    // "4:15-7:30pm" is pm to pm, "9-12pm" am to noon.
    startPm = endPm && to24(hour1, true) <= to24(hour2, endPm);
    if (a2 === undefined) guessed = true;
  }
  const start = to24(hour1, startPm);
  const end = to24(hour2, endPm);
  if (end <= start) return undefined;
  return { start_time: `${pad(start)}:${m1}:00`, end_time: `${pad(end)}:${m2}:00`, guessed };
}

/** Each program's weekday times in the plan: the most common schedule among its plan offerings. */
export function planTimes(
  snapshot: Pick<Snapshot, "financialPlans" | "plans" | "planOfferings" | "planActivities" | "offerings" | "programs">,
  year: number,
): Map<string, { days: ScheduleProposal["days"]; plan: string }> {
  const frozen = snapshot.financialPlans
    .filter((f) => f.fiscal_year === year && f.status === "frozen" && f.archived_at === null)
    .sort((a, b) => (b.effective_from ?? "").localeCompare(a.effective_from ?? ""));
  const inForce = frozen[0];
  const found = new Map<string, { days: ScheduleProposal["days"]; plan: string }>();
  if (inForce === undefined) return found;
  const planIds = new Set(snapshot.plans.filter((p) => p.financial_plan_id === inForce.id).map((p) => p.id));
  const offeringById = new Map(snapshot.offerings.map((o) => [o.id, o]));
  const programByProduct = new Map(snapshot.programs.map((p) => [p.product_id, p.id]));
  const counts = new Map<string, Map<string, { days: ScheduleProposal["days"]; n: number }>>();
  for (const po of snapshot.planOfferings) {
    if (!planIds.has(po.plan_id)) continue;
    const program = programByProduct.get(offeringById.get(po.offering_id)?.product_id ?? "");
    if (program === undefined) continue;
    const days = scheduleOf(snapshot.planActivities.filter((a) => a.offering_id === po.id));
    if (days.length === 0) continue;
    const id = JSON.stringify(days);
    const of = counts.get(program) ?? new Map();
    of.set(id, { days, n: (of.get(id)?.n ?? 0) + 1 });
    counts.set(program, of);
  }
  for (const [program, schedules] of counts) {
    const [best] = [...schedules.values()].sort((a, b) => b.n - a.n);
    found.set(program, { days: best!.days, plan: inForce.name });
  }
  return found;
}

const DAY_LABEL = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A schedule for an offering: from its names, or a camp week's from the plan's times for its program. */
export function proposeSchedule(
  names: string[],
  starts: string | null,
  ends: string | null,
  programId: string | undefined,
  fromPlan: ReturnType<typeof planTimes>,
): Pick<ScheduleProposal, "days" | "source" | "why"> {
  for (const name of names) {
    const days = daysIn(name);
    const times = timesIn(name);
    if (days.length > 0 && times !== undefined) {
      const { start_time, end_time, guessed } = times;
      return {
        days: days.map((weekday) => ({ weekday, start_time, end_time })),
        source: "name",
        why: `From "${name}"${guessed ? ", am or pm guessed" : ""}.`,
      };
    }
  }
  const named = names.find((n) => daysIn(n).length > 0 || timesIn(n) !== undefined);
  if (isCampWeek(starts, ends)) {
    const plan = programId === undefined ? undefined : fromPlan.get(programId);
    const weekdays = plan?.days.filter((d) => d.weekday <= 5) ?? [];
    if (plan !== undefined && weekdays.length === 5)
      return {
        days: weekdays,
        source: "camp_week_plan",
        why: `A camp week, with its program's times in "${plan.plan}".`,
      };
    return {
      days: [],
      source: "blank",
      why: `A camp week, Monday to Friday, but ${plan === undefined ? "its program has no times in the plan" : "the plan's times for its program aren't Monday to Friday"}.`,
    };
  }
  return {
    days: [],
    source: "blank",
    why: named === undefined ? "Its names give no days or times." : `"${named}" gives days or times, but not both.`,
  };
}

/** Plan-made offerings of a year, each merged into its Clubspot match, or left alone. */
export function proposeMerges(snapshot: Snapshot, year: number): Merge[] {
  const yearPlans = new Map(snapshot.financialPlans.filter((f) => f.fiscal_year === year).map((f) => [f.id, f]));
  const financialOf = new Map(snapshot.plans.map((p) => [p.id, yearPlans.get(p.financial_plan_id)]));
  const planned = new Map<string, FinancialPlan[]>();
  for (const po of snapshot.planOfferings) {
    const f = financialOf.get(po.plan_id);
    if (f === undefined) continue;
    planned.set(po.offering_id, [...(planned.get(po.offering_id) ?? []), f]);
  }
  const live = snapshot.offerings.filter((o) => o.archived_at === null);
  const linked = live.filter((o) => o.clubspot_class_id !== null);
  return live
    .filter((o) => o.clubspot_class_id === null && planned.has(o.id))
    .sort((a, b) => (a.starts_on ?? "").localeCompare(b.starts_on ?? "") || a.id.localeCompare(b.id))
    .map((planMade): Merge => {
      const sameDates = linked.filter(
        (c) =>
          c.product_id === planMade.product_id && c.starts_on === planMade.starts_on && c.ends_on === planMade.ends_on,
      );
      const sameName = sameDates.filter((c) => normalize(c.name ?? "") === normalize(planMade.name ?? ""));
      const entire = sameDates.filter((c) => /entire program/i.test(c.name ?? ""));
      const [clubspot, why] =
        sameDates.length === 1
          ? [sameDates[0], "Same product and dates."]
          : sameName.length === 1
            ? [sameName[0], "Same product, dates and name."]
            : entire.length === 1
              ? [entire[0], 'Same product and dates, and "Entire Program".']
              : [undefined, ""];
      if (clubspot === undefined)
        return {
          kind: "alone",
          planMade,
          why:
            sameDates.length > 1
              ? `${sameDates.length} Clubspot offerings have the same product and dates, so the maintainer picks.`
              : "No Clubspot offering has the same product and dates.",
        };
      if (planned.has(clubspot.id))
        return { kind: "alone", planMade, why: "Its Clubspot match is in a plan too, so the maintainer picks." };
      const frozenPlans = [
        ...new Set(
          planned
            .get(planMade.id)!
            .filter((f) => f.status === "frozen")
            .map((f) => f.name),
        ),
      ];
      return {
        kind: "merge",
        planMade,
        clubspot,
        why,
        direction: frozenPlans.length > 0 ? "clubspot_link" : "plan_link",
        frozenPlans,
      };
    });
}

/** The backfill, from what Directus has. `now` stamps what it archives. */
export function backfill(snapshot: Snapshot, today: string, now: string, newId: () => string = randomUUID): Backfill {
  const camps = new Map(snapshot.camps.map((c) => [c.id, c]));
  const sessions = new Map(snapshot.sessions.map((s) => [s.id, s]));
  const classes = new Map(snapshot.classes.map((c) => [c.id, c]));
  const linked = new Set(
    snapshot.offerings
      .filter((o) => o.clubspot_class_id !== null)
      .map((o) => key(o.clubspot_class_id!, o.clubspot_session_id!)),
  );
  const excluded: Backfill["excluded"] = [];

  // A pair counts only with sailors: a session with no class list of its own offers every class in its camp.
  const sailors = new Map<string, number>();
  for (const e of snapshot.entries) {
    if (e.status === "cancelled") continue;
    sailors.set(key(e.class_id, e.session_id), (sailors.get(key(e.class_id, e.session_id)) ?? 0) + 1);
  }
  const pairs: { cls: Class; camp: Camp; session: Session; sailors: number }[] = [];
  for (const [pair, n] of sailors) {
    const [classId, sessionId] = pair.split(":") as [string, string];
    const cls = classes.get(classId);
    const session = sessions.get(sessionId);
    const camp = cls && camps.get(cls.camp_id);
    if (cls === undefined || session === undefined || camp === undefined) continue;
    if ((session.start_date ?? camp.start_date ?? "") < SINCE) continue;
    const why = exclusion(camp, cls, session);
    if (why !== undefined) {
      excluded.push({ what: `${camp.name}: ${cls.name}, ${session.name ?? session.start_date} (${n} sailors)`, why });
      continue;
    }
    pairs.push({ cls, camp, session, sailors: n });
  }

  const perClass = new Map<string, { cls: Class; camp: Camp; sailors: number; year: string }>();
  for (const p of pairs) {
    const was = perClass.get(p.cls.id);
    const year = (p.session.start_date ?? p.camp.start_date ?? "").slice(0, 4);
    perClass.set(p.cls.id, { cls: p.cls, camp: p.camp, year, sailors: (was?.sailors ?? 0) + p.sailors });
  }
  const mappings = mapClasses([...perClass.values()], snapshot).sort(
    (a, b) =>
      a.year.localeCompare(b.year) || a.camp.name.localeCompare(b.camp.name) || a.cls.name.localeCompare(b.cls.name),
  );
  const mappingOf = new Map(mappings.map((m) => [m.cls.id, m]));

  const lastDay = new Map<string, string>();
  for (const p of pairs) {
    const m = mappingOf.get(p.cls.id)!;
    if (m.target.kind !== "new") continue;
    const end = p.session.end_date ?? p.camp.end_date ?? "";
    if (end > (lastDay.get(m.target.key) ?? "")) lastDay.set(m.target.key, end);
  }
  const newPrograms = new Map<string, NewProgram>();
  for (const m of mappings) {
    if (m.target.kind !== "new") continue;
    const made = newPrograms.get(m.target.key) ?? {
      key: m.target.key,
      // The latest class's name, since classes keep the names they had.
      name: m.target.name,
      productId: newId(),
      programId: newId(),
      archived: (lastDay.get(m.target.key) ?? "") < today,
      classes: [],
    };
    made.classes.push(m);
    made.name = m.target.name;
    newPrograms.set(m.target.key, made);
  }

  const programOfProduct = new Map(snapshot.programs.map((p) => [p.product_id, p]));
  const productOf = (t: Target) => (t.kind === "existing" ? t.program.product_id : newPrograms.get(t.key)!.productId);
  const formOfCamp = new Map(
    snapshot.forms.filter((f) => f.clubspot_camp_id !== null).map((f) => [f.clubspot_camp_id!, f.id]),
  );
  const offerings: NewOffering[] = [];
  for (const p of pairs.sort(
    (a, b) =>
      (a.session.start_date ?? "").localeCompare(b.session.start_date ?? "") || a.cls.name.localeCompare(b.cls.name),
  )) {
    if (linked.has(key(p.cls.id, p.session.id))) continue;
    const target = mappingOf.get(p.cls.id)!.target;
    // The class's other offerings, if any, give its form and price.
    const sibling = snapshot.offerings.find((o) => o.clubspot_class_id === p.cls.id);
    const caps = snapshot.caps
      .filter((c) => c.class_id === p.cls.id && c.session_id === p.session.id)
      .map((c) => c.cap);
    offerings.push({
      id: newId(),
      cls: p.cls,
      camp: p.camp,
      session: p.session,
      sailors: p.sailors,
      program: target,
      copiedFrom: sibling === undefined ? null : sibling.id,
      row: {
        id: "",
        product_id: productOf(target),
        name: p.session.name,
        starts_on: p.session.start_date,
        ends_on: p.session.end_date,
        capacity: caps.length === 0 ? null : Math.max(...caps),
        price_cents: sibling?.price_cents ?? null,
        registration_form_id: sibling?.registration_form_id ?? formOfCamp.get(p.camp.id) ?? null,
        archived_at: null,
        clubspot_class_id: p.cls.id,
        clubspot_session_id: p.session.id,
      },
    });
  }
  for (const o of offerings) o.row.id = o.id;

  const merges = proposeMerges(snapshot, PLAN_YEAR);
  const fromPlan = planTimes(snapshot, PLAN_YEAR);
  const scheduled = new Set(snapshot.schedule.map((s) => s.offering_id));
  const merged = new Set(merges.flatMap((m) => (m.kind === "merge" ? [m.planMade.id, m.clubspot.id] : [])));
  const schedules: ScheduleProposal[] = [];
  const productName = new Map(snapshot.products.map((p) => [p.id, p.name]));
  for (const o of offerings) {
    const programId = o.program.kind === "existing" ? o.program.program.id : undefined;
    schedules.push({
      offeringId: o.id,
      label: `${o.cls.name}, ${o.session.name ?? ""} (new)`,
      starts_on: o.row.starts_on,
      ends_on: o.row.ends_on,
      ...proposeSchedule(
        [o.cls.name, o.session.name ?? "", o.camp.name],
        o.row.starts_on,
        o.row.ends_on,
        programId,
        fromPlan,
      ),
    });
  }
  // Offerings already in the catalog since 2024 with no schedule, but those a merge gives one.
  for (const o of snapshot.offerings) {
    if (o.archived_at !== null || scheduled.has(o.id) || merged.has(o.id) || (o.starts_on ?? "") < SINCE) continue;
    const cls = o.clubspot_class_id === null ? undefined : classes.get(o.clubspot_class_id);
    const session = o.clubspot_session_id === null ? undefined : sessions.get(o.clubspot_session_id);
    const names = [cls?.name, session?.name, o.name, productName.get(o.product_id)].filter((n) => n != null);
    schedules.push({
      offeringId: o.id,
      label: `${productName.get(o.product_id) ?? o.product_id}, ${o.name ?? ""}`,
      starts_on: o.starts_on,
      ends_on: o.ends_on,
      ...proposeSchedule(names, o.starts_on, o.ends_on, programOfProduct.get(o.product_id)?.id, fromPlan),
    });
  }
  schedules.sort((a, b) => (a.starts_on ?? "").localeCompare(b.starts_on ?? "") || a.label.localeCompare(b.label));

  const operations: Operation[] = [];
  for (const p of newPrograms.values()) {
    operations.push({ op: "create", collection: "products", row: { id: p.productId, name: p.name, kind: "program" } });
    operations.push({
      op: "create",
      collection: "programs",
      row: { id: p.programId, name: p.name, product_id: p.productId, ...(p.archived && { archived_at: now }) },
    });
  }
  for (const o of offerings) operations.push({ op: "create", collection: "offerings", row: { ...o.row } });
  for (const m of merges) {
    if (m.kind !== "merge") continue;
    const [kept, gone] = m.direction === "plan_link" ? [m.clubspot, m.planMade] : [m.planMade, m.clubspot];
    // Whatever the kept one lacks comes from the other.
    const fill = Object.fromEntries(
      (["price_cents", "capacity", "registration_form_id"] as const)
        .filter((f) => kept[f] === null && gone[f] !== null)
        .map((f) => [f, gone[f]]),
    );
    if (m.direction === "plan_link") {
      for (const po of snapshot.planOfferings.filter((po) => po.offering_id === m.planMade.id))
        operations.push({
          op: "update",
          collection: "plan_offerings",
          id: po.id,
          patch: { offering_id: m.clubspot.id },
        });
      operations.push({ op: "update", collection: "offerings", id: gone.id, patch: { archived_at: now } });
      if (Object.keys(fill).length > 0)
        operations.push({ op: "update", collection: "offerings", id: kept.id, patch: fill });
    } else {
      // The unique class and session index lets one offering hold the link at a time.
      operations.push({
        op: "update",
        collection: "offerings",
        id: gone.id,
        patch: { clubspot_class_id: null, clubspot_session_id: null, archived_at: now },
      });
      operations.push({
        op: "update",
        collection: "offerings",
        id: kept.id,
        patch: {
          clubspot_class_id: m.clubspot.clubspot_class_id,
          clubspot_session_id: m.clubspot.clubspot_session_id,
          ...fill,
        },
      });
    }
    if (!scheduled.has(kept.id))
      for (const s of snapshot.schedule.filter((s) => s.offering_id === gone.id))
        operations.push({ op: "update", collection: "offering_schedule", id: s.id, patch: { offering_id: kept.id } });
    for (const a of snapshot.activities.filter((a) => a.offering_id === gone.id))
      operations.push({ op: "update", collection: "activities", id: a.id, patch: { offering_id: kept.id } });
  }
  for (const s of schedules)
    for (const d of s.days)
      operations.push({
        op: "create",
        collection: "offering_schedule",
        row: { id: newId(), offering_id: s.offeringId, ...d },
      });

  return { mappings, newPrograms: [...newPrograms.values()], offerings, merges, schedules, excluded, operations };
}

const cell = (s: string | number | null | undefined) => String(s ?? "").replace(/\|/g, "\\|");
const days = (d: ScheduleProposal["days"]) =>
  d.length === 0
    ? "—"
    : d.map((x) => `${DAY_LABEL[x.weekday]} ${x.start_time.slice(0, 5)}–${x.end_time.slice(0, 5)}`).join(", ");

/** The review the maintainer approves before anything is written. */
export function review(b: Backfill, snapshot: Snapshot, today: string): string {
  const productName = new Map(snapshot.products.map((p) => [p.id, p.name]));
  const teamPrograms = new Set(
    snapshot.programs
      .filter((p) => p.program_group_id !== null && snapshot.raceTeamGroups.includes(p.program_group_id))
      .map((p) => p.id),
  );
  const programName = (t: Target) => (t.kind === "existing" ? t.program.name : `**NEW** ${t.name}`);
  const describe = (o: Offering) =>
    `${productName.get(o.product_id) ?? o.product_id}${o.name ? `, ${o.name}` : ""}; ${o.starts_on ?? "?"} to ${o.ends_on ?? "?"} (\`${o.id}\`)`;
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const lines = [
    "# Catalog backfill from 2024",
    "",
    `Proposed by \`scripts/backfill-catalog.ts\` from prod on ${today}, read-only, for cyc-seattle/platform#413. Nothing`,
    "is written until the maintainer approves it. Correct any line, and the plan is made again from the corrections.",
    "",
    `In all: ${b.mappings.length} classes, ${b.newPrograms.length} new programs, ${b.offerings.length} new offerings,`,
    `${b.merges.filter((m) => m.kind === "merge").length} merges (${b.merges.filter((m) => m.kind === "alone").length} left alone), and ${b.schedules.filter((s) => s.days.length > 0).length} of ${b.schedules.length} schedules filled in.`,
    "",
    "## (a) Each class's program",
    "",
    "A class with sailors since 2024, by year and camp. It goes in the program its other offerings are in, or one",
    "with the same name. Any other becomes a **NEW** program with the class's own name, one for each name. A new",
    "program is archived when its last session is over, and gets no program area or group: fill those in after.",
    "",
    "| Year | Camp | Class | Program | Why | Sailors |",
    "| --- | --- | --- | --- | --- | ---: |",
    ...b.mappings.map(
      (m) =>
        `| ${m.year} | ${cell(m.camp.name)} | ${cell(m.cls.name)} | ${cell(programName(m.target))} | ${m.target.kind === "existing" ? m.target.why : "No program has its name."} | ${m.sailors} |`,
    ),
    "",
    "### New programs",
    "",
    "| Program | Archived | Classes | Sailors |",
    "| --- | --- | ---: | ---: |",
    ...b.newPrograms.map(
      (p) =>
        `| ${cell(p.name)} | ${p.archived ? "yes" : "no"} | ${p.classes.length} | ${p.classes.reduce((n, c) => n + c.sailors, 0)} |`,
    ),
    "",
    "## (b) Offerings to create",
    "",
    "One for each class and session with sailors and no offering: the session's name and dates, and its entry cap as",
    "its capacity. Its form and price come from another offering of the class, if it has one, and otherwise its",
    "form is its camp's. clubspot-sync then fills in its registrations and confirmed count within the hour.",
    "",
    "| Starts | Ends | Camp | Class | Session | Program | Capacity | Form | Sailors |",
    "| --- | --- | --- | --- | --- | --- | ---: | --- | ---: |",
    ...b.offerings.map(
      (o) =>
        `| ${o.row.starts_on ?? ""} | ${o.row.ends_on ?? ""} | ${cell(o.camp.name)} | ${cell(o.cls.name)} | ${cell(o.session.name)}${o.session.archived ? " (archived)" : ""} | ${cell(programName(o.program))} | ${o.row.capacity ?? "none"} | ${cell(snapshot.forms.find((f) => f.id === o.row.registration_form_id)?.name ?? "none")} | ${o.sailors} |`,
    ),
    "",
  ];
  const onTeams = b.offerings.filter(
    (o) => o.program.kind === "existing" && teamPrograms.has(o.program.program.id) && (o.row.ends_on ?? "9") >= yearAgo,
  );
  if (onTeams.length > 0)
    lines.push(
      `**Race teams:** ${onTeams.length} of them are a race team's and ended after ${yearAgo}, so their sailors and`,
      "families join that team's roster and Team role until 12 months after it ends:",
      "",
      ...onTeams.map((o) => `- ${o.cls.name}, ${o.session.name ?? ""} (${o.row.ends_on}): ${o.sailors} sailors`),
      "",
    );
  const forms = new Map(snapshot.forms.map((f) => [f.id, f]));
  const onSale = b.offerings.filter((o) => {
    const form = o.row.registration_form_id === null ? undefined : forms.get(o.row.registration_form_id);
    return form !== undefined && form.archived_at === null;
  });
  if (onSale.length > 0)
    lines.push(
      `**On sale:** ${onSale.length} of them are on a form that isn't archived, so the website lists them as on sale`,
      "until the form is archived.",
      "",
    );
  lines.push(
    `## (c) ${PLAN_YEAR} plan-made offerings`,
    "",
    "A plan-made offering is one a plan made, with no Clubspot class. It merges into the Clubspot offering with the",
    "same product and dates. **Plan link moves**: each plan's link moves to the Clubspot offering, and the plan-made",
    "one is archived. **Clubspot link moves**: a frozen plan can't change, so the plan-made one takes the Clubspot",
    "class and session, the Clubspot one is archived, and clubspot-sync moves its registrations within the hour.",
    "Either way, the one kept gets the schedule, the days it meets, and any price, capacity or form it lacks.",
    "",
  );
  const merges = b.merges.filter((m) => m.kind === "merge");
  lines.push(`### Merged (${merges.length})`, "");
  for (const m of merges) {
    if (m.kind !== "merge") continue;
    lines.push(
      `- ${describe(m.planMade)}`,
      `  - → ${describe(m.clubspot)}. ${m.why}`,
      `  - ${m.direction === "plan_link" ? "Plan link moves." : `Clubspot link moves, since ${m.frozenPlans.map((f) => `"${f}"`).join(", ")} ${m.frozenPlans.length === 1 ? "is" : "are"} frozen.`}`,
    );
  }
  const alone = b.merges.filter((m) => m.kind === "alone");
  lines.push(
    "",
    `### Left alone (${alone.length})`,
    "",
    ...alone.map((m) => `- ${describe(m.planMade)}. ${m.why}`),
    "",
  );
  lines.push(
    "## (d) Schedules",
    "",
    "For each offering since 2024 with no schedule. Days and times come from a name, such as a class's",
    `"Tue/Thu 4:15-7:30pm". A camp week, Monday to Friday, gets its program's times from the frozen ${PLAN_YEAR} plan`,
    "where it has them. The rest are left blank for the maintainer.",
    "",
    "| Starts | Ends | Offering | Schedule | Source | Why |",
    "| --- | --- | --- | --- | --- | --- |",
    ...b.schedules.map(
      (s) =>
        `| ${s.starts_on ?? ""} | ${s.ends_on ?? ""} | ${cell(s.label)} | ${days(s.days)} | ${{ name: "name", camp_week_plan: "camp week, plan", blank: "blank" }[s.source]} | ${cell(s.why)} |`,
    ),
    "",
  );
  if (b.excluded.length > 0) lines.push("## Left out", "", ...b.excluded.map((e) => `- ${e.what}: ${e.why}.`), "");
  return lines.join("\n");
}

async function directus(): Promise<{
  get: <T>(collection: string, fields: string[], filter?: object) => Promise<T[]>;
  send: (method: string, path: string, body?: unknown) => Promise<Response>;
}> {
  const base = process.env["DIRECTUS_URL"];
  const token = process.env["DIRECTUS_TOKEN"];
  if (!base || !token) throw new Error("Set DIRECTUS_URL and DIRECTUS_TOKEN.");
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const get = async <T>(collection: string, fields: string[], filter?: object): Promise<T[]> => {
    const query = `limit=-1&fields=${fields.join(",")}${filter ? `&filter=${encodeURIComponent(JSON.stringify(filter))}` : ""}`;
    const response = await send("GET", `/items/${collection}?${query}`);
    if (!response.ok) throw new Error(`GET ${collection}: ${response.status} ${await response.text()}`);
    return ((await response.json()) as { data: T[] }).data;
  };
  return { get, send };
}

async function read(): Promise<Snapshot> {
  const { get } = await directus();
  const [camps, sessions, classes, entries, caps, offerings, products, programs, raceTeams] = await Promise.all([
    get<Camp>("clubspot_camps", ["id", "name", "start_date", "end_date", "archived"]),
    get<Session>("clubspot_sessions", ["id", "camp_id", "name", "start_date", "end_date", "archived"]),
    get<Class>("clubspot_classes", ["id", "camp_id", "name"]),
    get<Entry>("clubspot_registration_entries", ["class_id", "session_id", "status"]),
    get<Cap>("clubspot_entry_caps", ["class_id", "session_id", "cap"]),
    get<Offering>("offerings", [
      "id",
      "product_id",
      "name",
      "starts_on",
      "ends_on",
      "capacity",
      "price_cents",
      "registration_form_id",
      "archived_at",
      "clubspot_class_id",
      "clubspot_session_id",
    ]),
    get<Product>("products", ["id", "name", "kind"]),
    get<Program>("programs", ["id", "name", "product_id", "program_group_id"]),
    get<{ program_group_id: string }>("race_teams", ["program_group_id"]),
  ]);
  const financialPlans = await get<FinancialPlan>("financial_plans", [
    "id",
    "name",
    "fiscal_year",
    "status",
    "effective_from",
    "archived_at",
  ]);
  const yearIds = financialPlans.filter((f) => f.fiscal_year === PLAN_YEAR).map((f) => f.id);
  const plans = await get<{ id: string; financial_plan_id: string }>("plans", ["id", "financial_plan_id"], {
    financial_plan_id: { _in: yearIds },
  });
  const planIds = plans.map((p) => p.id);
  const [planOfferings, planActivities, schedule, activities, forms] = await Promise.all([
    get<PlanOffering>("plan_offerings", ["id", "plan_id", "offering_id"], { plan_id: { _in: planIds } }),
    get<PlanActivity>("plan_activities", ["id", "offering_id", "date", "start_time", "end_time", "kind"], {
      plan_id: { _in: planIds },
    }),
    get<ScheduleRow>("offering_schedule", ["id", "offering_id", "weekday", "start_time", "end_time"]),
    get<Activity>("activities", ["id", "offering_id"]),
    get<RegistrationForm>("registration_forms", ["id", "name", "clubspot_camp_id", "archived_at"]),
  ]);
  return {
    camps,
    sessions,
    classes,
    entries,
    caps,
    offerings,
    products,
    programs,
    raceTeamGroups: raceTeams.map((r) => r.program_group_id),
    financialPlans,
    plans,
    planOfferings,
    planActivities,
    schedule,
    activities,
    forms,
  };
}

/** Applies a reviewed plan in order. A create whose row exists, from an earlier run, is skipped. */
async function apply(file: string): Promise<void> {
  const { operations } = JSON.parse(fs.readFileSync(file, "utf8")) as { operations: Operation[] };
  const { send } = await directus();
  let done = 0;
  for (const o of operations) {
    if (o.op === "create") {
      const exists = await send("GET", `/items/${o.collection}/${o.row.id}?fields=id`);
      if (exists.ok) continue;
      const response = await send("POST", `/items/${o.collection}`, o.row);
      if (!response.ok)
        throw new Error(`create ${o.collection} ${o.row.id}: ${response.status} ${await response.text()}`);
    } else {
      const response = await send("PATCH", `/items/${o.collection}/${o.id}`, o.patch);
      if (!response.ok) throw new Error(`update ${o.collection} ${o.id}: ${response.status} ${await response.text()}`);
    }
    done++;
  }
  process.stdout.write(`Applied ${done} of ${operations.length} operations.\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const applying = flag("--apply");
  if (applying !== undefined) return apply(applying);
  const reviewFile = flag("--review");
  const planFile = flag("--plan");
  if (reviewFile === undefined || planFile === undefined)
    throw new Error(
      "Usage: node scripts/backfill-catalog.ts --review <file>.md --plan <file>.json | --apply <file>.json",
    );
  const snapshot = await read();
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const b = backfill(snapshot, today, now);
  fs.writeFileSync(reviewFile, review(b, snapshot, today) + "\n");
  fs.writeFileSync(planFile, JSON.stringify({ made: now, operations: b.operations }, null, 2) + "\n");
  process.stdout.write(`Wrote ${reviewFile} and ${planFile}: ${b.operations.length} operations.\n`);
}

if (process.argv[1] === import.meta.filename) await main();
