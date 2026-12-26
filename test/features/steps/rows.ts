import { randomUUID } from "node:crypto";
import { newRunId, oneAtATime } from "../cluster.ts";
import { directusAdmin, type DirectusSession } from "../directus.ts";

// The rows every access feature works on: a row in each of the catalog's collections, a camp with one session and class, and a child
// registered in it, with one guardian and a medical profile. A second child, in another family, is
// registered in the same class. Every row is this run's own, and is deleted afterwards.

export type Row = Record<string, unknown>;
/** A row Directus returned, which always has its key. */
export type Item = Row & { id: string };

// The seed (scripts/ci-seed.ts) names its rows "Sample", in place of a run id, for screenshots.
export const runId = process.env["SEED_RUN_ID"] ?? newRunId();
let serial = 0;
export const key = (prefix: string) => `${prefix}-${runId}-${++serial}`;
// Directus checks a user's email against the real TLDs, so not `.test`.
// Lowercase too: Directus refuses capitals, and the seed's run id has one.
export const email = (name: string) => `${name}.${runId}-${++serial}@example.com`.toLowerCase();
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

let adminSession: Promise<DirectusSession> | undefined;
export const admin = () => (adminSession ??= directusAdmin());

/** Every row this run created, in order, so cleanup can delete them in reverse. */
export const created: { collection: string; id: unknown }[] = [];
/**
 * The run's row in each collection, keyed by its collection, or `<collection>@<frozen|draft>` where
 * a collection has a row in the run's frozen and draft Financial Plans. The child's, where the row belongs to a person.
 */
export const row: Record<string, string> = {};
/** Each of those rows as the admin created it, with every field. */
export const fixture: Record<string, Row> = {};
/** The run's child's guardian, whom the Community login signs in as. */
export let guardianPersonId: string;

/**
 * An offering in a session, made from the name and dates a step gives the offering, which are its session's
 * (cyc-seattle/platform#430), so the steps that predate sessions still describe one offering.
 */
async function withSession(collection: string, data: Row): Promise<Row> {
  if (collection !== "offerings") return data;
  const { name, starts_on, ends_on, clubspot_session_id, ...offering } = data;
  if (offering["session_id"] !== undefined) return offering;
  const session = await catalogSession({
    name: (name as string | undefined) ?? "Session",
    starts_on: starts_on as string | null | undefined,
    ends_on: ends_on as string | null | undefined,
    clubspot: (clubspot_session_id as string | null | undefined) ?? null,
  });
  return { ...offering, session_id: session };
}

/** The catalog session linked to `clubspot`, which offerings of several classes in it share, else a new one. */
async function catalogSession(s: {
  name: string;
  starts_on?: string | null | undefined;
  ends_on?: string | null | undefined;
  clubspot: string | null;
}): Promise<string> {
  if (s.clubspot !== null) {
    const filter = encodeURIComponent(JSON.stringify({ clubspot_session_id: { _eq: s.clubspot } }));
    const [found]: Item[] = await (await admin()).ok("GET", `/items/sessions?fields=id&filter=${filter}`);
    if (found !== undefined) return found.id;
  }
  const starts = s.starts_on ?? new Date().toISOString().slice(0, 10);
  const session = await adminCreate("sessions", {
    name: s.name,
    starts_on: starts,
    ends_on: s.ends_on ?? starts,
    clubspot_session_id: s.clubspot,
  });
  return session.id;
}

let runTerm: Promise<string> | undefined;
/** The run's catalog term, which every offering a step makes is in unless the step names one (cyc-seattle/platform#457). */
export const catalogTerm = () =>
  (runTerm ??= adminCreate("terms", {
    id: randomUUID(),
    year: PLAN_YEAR,
    name: `Term ${key("term")}`,
    starts_on: `${PLAN_YEAR}-01-01`,
    ends_on: `${PLAN_YEAR}-12-31`,
  }).then((term) => term.id));

/** Each plan's term, which a plan offering a step makes is in unless the step names one. */
const planTerms = new Map<string, Promise<string>>();
const planTerm = (plan: string) => {
  let term = planTerms.get(plan);
  if (term === undefined) {
    term = adminCreate("plan_terms", {
      id: randomUUID(),
      plan_id: plan,
      name: `Term ${key("term")}`,
      starts_on: `${PLAN_YEAR}-01-01`,
      ends_on: `${PLAN_YEAR}-12-31`,
    }).then((t) => t.id);
    planTerms.set(plan, term);
  }
  return term;
};

/** An offering, or a plan offering, in a term, since each is in one: the step's, else the run's or its plan's. */
async function withTerm(collection: string, data: Row): Promise<Row> {
  if (data["term_id"] !== undefined) return data;
  if (collection === "offerings") return { ...data, term_id: await catalogTerm() };
  if (collection === "plan_offerings") return { ...data, term_id: await planTerm(data["plan_id"] as string) };
  return data;
}

export async function adminCreate(collection: string, data: Row): Promise<Item> {
  data = await withTerm(collection, await withSession(collection, data));
  const item = await (await admin()).ok("POST", `/items/${collection}`, data);
  created.push({ collection, id: item.id });
  return item;
}

/** Creates rows as the admin in one request, in order. */
export async function adminCreateMany(collection: string, data: Row[]): Promise<Item[]> {
  data = await Promise.all(data.map(async (row) => withTerm(collection, await withSession(collection, row))));
  const items: Item[] = await (await admin()).ok("POST", `/items/${collection}`, data);
  created.push(...items.map((item) => ({ collection, id: item.id })));
  return items;
}

/** Creates a fresh row as the admin, for a collection whose foreign key must be unique. */
export async function fresh(collection: string): Promise<string> {
  return (await adminCreate(collection, await newRow(collection))).id;
}

/**
 * A valid new row for each collection, pointing at the run's rows. Every row gets a client-made id,
 * whatever its key type, so a create that ought to fail and didn't is still cleaned up. A step that
 * builds a collection adds its builder here.
 */
export const builders: Record<string, (fixed: Row) => Promise<Row>> = {
  accounts: async () => ({
    id: randomUUID(),
    number: key("account"),
    name: `Account ${runId}`,
    type: "revenue",
    retired: false,
  }),
  products: async () => ({
    id: randomUUID(),
    name: `Product ${runId}`,
    kind: "other",
    revenue_account_id: row["accounts"],
  }),
  program_areas: async () => ({
    id: randomUUID(),
    name: `Program area ${key("area")}`,
    revenue_account_id: row["accounts"],
  }),
  qualifications: async () => ({ id: randomUUID(), name: `Qualification ${key("qualification")}` }),
  qualification_covers: async () => ({
    id: randomUUID(),
    qualification_id: row["qualifications"],
    covers_id: await fresh("qualifications"),
  }),
  boat_classes: async () => ({ id: randomUUID(), name: `Boat ${key("boat")}`, max_capacity: 1 }),
  staff_roles: async () => ({ id: randomUUID(), name: `Role ${key("role")}`, sort: 1 }),
  staff_levels: async () => ({
    id: randomUUID(),
    name: `Level ${key("level")}`,
    role_id: row["staff_roles"],
    grade: "standard",
  }),
  // A boat is the subtype of an asset of kind `sailboat` or `powerboat`, and each has its own.
  assets: async () => ({ id: randomUUID(), kind: "other", name: `Trailer ${key("asset")}` }),
  boats: async () => ({
    id: randomUUID(),
    asset_id: (await adminCreate("assets", await newRow("assets", { kind: "sailboat" }))).id,
    boat_class_id: row["boat_classes"],
    sail_number: key("sail"),
  }),
  links: async () => ({ id: randomUUID(), title: `Link ${runId}`, url: "https://csc-website.web.app/" }),
  announcements: async () => ({
    id: randomUUID(),
    title: `Announcement ${runId}`,
    body: "Something **new** in Sail Team.",
    published_on: daysFromNow(0),
  }),
  program_groups: async () => ({ id: randomUUID(), name: `Group ${key("group")}`, kind: "group" }),
  // A race team is the subtype of a program group of kind `race_team`, and each has its own.
  race_teams: async () => ({
    id: randomUUID(),
    program_group_id: (await adminCreate("program_groups", await newRow("program_groups", { kind: "race_team" }))).id,
  }),
  // A program is the subtype of a product of kind `program`, and each has its own.
  programs: async () => ({
    id: randomUUID(),
    name: `Program ${runId}`,
    program_group_id: row["program_groups"],
    product_id: (
      await adminCreate(
        "products",
        await newRow("products", { kind: "program", program_area_id: row["program_areas"] }),
      )
    ).id,
  }),
  organizations: async () => ({
    id: randomUUID(),
    name: `Organization ${key("organization")}`,
    kind: "own",
    fiscal_year_start_month: 10,
  }),
  venues: async () => ({ id: randomUUID(), name: `Venue ${key("venue")}`, organization_id: row["organizations"] }),
  calendars: async () => ({
    id: randomUUID(),
    name: `Calendar ${key("calendar")}`,
    organization_id: row["organizations"],
  }),
  events: async () => ({
    id: randomUUID(),
    calendar_id: row["calendars"],
    name: `Regatta ${key("regatta")}`,
    starts_on: daysFromNow(30),
    venue_id: row["venues"],
  }),
  event_boat_classes: async () => ({ id: randomUUID(), event_id: row["events"], boat_class_id: row["boat_classes"] }),
  calendar_program_groups: async () => ({
    id: randomUUID(),
    calendar_id: row["calendars"],
    program_group_id: row["program_groups"],
  }),
  schools: async () => ({ id: randomUUID(), name: `School ${key("school")}`, aliases: [`school ${runId}`] }),
  clubspot_camps: async () => ({
    id: key("camp"),
    name: `Camp ${runId}`,
    start_date: daysFromNow(-7),
    end_date: daysFromNow(7),
    archived: false,
    quiet_runs: 0,
  }),
  clubspot_sessions: async () => ({ id: key("session"), camp_id: row["clubspot_camps"], archived: false }),
  clubspot_classes: async () => ({
    id: key("class"),
    camp_id: row["clubspot_camps"],
    name: `Class ${runId}`,
    program_id: row["programs"],
  }),
  clubspot_session_classes: async () => ({
    id: key("session-class"),
    session_id: row["clubspot_sessions"],
    class_id: row["clubspot_classes"],
  }),
  clubspot_entry_caps: async () => ({
    id: key("entry-cap"),
    class_id: row["clubspot_classes"],
    session_id: row["clubspot_sessions"],
    cap: 10,
  }),
  clubspot_custom_field_definitions: async () => ({
    id: key("field"),
    camp_id: row["clubspot_camps"],
    label: "Shirt size",
    field_type: "text",
    required: false,
  }),
  clubspot_custom_field_responses: async () => ({
    id: key("response"),
    registration_id: row["clubspot_registrations"],
    definition_id: row["clubspot_custom_field_definitions"],
    value: "M",
  }),
  people: async () => ({ id: randomUUID(), first_name: "Pat", last_name: `Test ${runId}`, email: email("pat") }),
  contacts: async () => ({
    id: randomUUID(),
    subject_id: row["people"],
    contact_id: guardianPersonId,
    relationship_type: "emergency",
  }),
  contact_points: async () => {
    const value = email("point");
    return { id: randomUUID(), person_id: row["people"], kind: "email", value, normalized: value, source: "test" };
  },
  // person_id, participant_id, and registration_id are unique, so each new row needs its own. A new
  // participant, registration, or entry hangs off a fresh one, too, so the guardian sees only the
  // run's own.
  medical_profiles: async (fixed) => ({
    id: randomUUID(),
    person_id: fixed["person_id"] ?? (await fresh("people")),
    allergies: "none",
  }),
  clubspot_participants: async (fixed) => ({
    id: key("participant"),
    person_id: fixed["person_id"] ?? (await fresh("people")),
    first_name: "Pat",
  }),
  clubspot_registrations: async (fixed) => ({
    id: key("registration"),
    camp_id: row["clubspot_camps"],
    registered_at: new Date().toISOString(),
    status: "confirmed",
    archived: false,
    participant_id: fixed["participant_id"] ?? (await fresh("clubspot_participants")),
  }),
  clubspot_registration_entries: async (fixed) => ({
    id: key("entry"),
    registration_id: fixed["registration_id"] ?? (await fresh("clubspot_registrations")),
    session_id: row["clubspot_sessions"],
    class_id: row["clubspot_classes"],
    status: "confirmed",
  }),
  clubspot_registration_billing: async (fixed) => ({
    id: key("billing"),
    registration_id: fixed["registration_id"] ?? (await fresh("clubspot_registrations")),
    ...Object.fromEntries(
      [
        "amount",
        "amount_pending",
        "amount_received",
        "amount_refunded",
        "amount_capturable",
        "amount_deferred",
        "deferred_amount_billed",
        "discount",
        "processing_fee",
        "processing_passed_on",
        "application_fee_amount",
        "tax",
      ].map((field) => [field, 0]),
    ),
    currency: "usd",
  }),
  // Linked to the run's class and session, as staff link them. A class and session have one offering,
  // so another offering takes a session of its own.
  offerings: async () => ({
    id: randomUUID(),
    term_id: await catalogTerm(),
    product_id: fixture["programs"]!["product_id"],
    capacity: 10,
    clubspot_class_id: row["clubspot_classes"],
    session_id: await catalogSession({
      name: `Offering ${key("offering")}`,
      clubspot:
        row["offerings"] === undefined
          ? row["clubspot_sessions"]!
          : (
              await adminCreate("clubspot_sessions", {
                id: key("session"),
                camp_id: row["clubspot_camps"],
                archived: false,
              })
            ).id,
    }),
  }),
  offering_schedule: async () => ({
    id: randomUUID(),
    offering_id: row["offerings"],
    weekday: 2,
    start_time: "16:15:00",
    end_time: "19:30:00",
  }),
  activities: async () => ({
    id: randomUUID(),
    offering_id: row["offerings"],
    date: daysFromNow(7),
    start_time: "16:15:00",
    end_time: "19:30:00",
  }),
  activity_blocks: async () => ({ id: randomUUID(), date: daysFromNow(7), name: `Block ${key("block")}` }),
  sessions: async () => ({
    id: randomUUID(),
    name: `Session ${key("session")}`,
    starts_on: daysFromNow(7),
    ends_on: daysFromNow(14),
  }),
  registrations: async (fixed) => ({
    id: randomUUID(),
    person_id: row["people"],
    offering_id: row["offerings"],
    status: "confirmed",
    clubspot_entry_id: fixed["clubspot_entry_id"] ?? (await fresh("clubspot_registration_entries")),
  }),
  // A person is on Crew once, so each crew member gets a person of its own.
  crew_members: async () => ({
    id: randomUUID(),
    person_id: (
      await adminCreate("people", await newRow("people", { first_name: "Casey", date_of_birth: "1980-01-01" }))
    ).id,
  }),
  crew_positions: async () => ({ id: randomUUID(), name: `Position ${key("position")}` }),
  crew_terms: async () => ({
    id: randomUUID(),
    crew_member_id: row["crew_members"],
    position_id: row["crew_positions"],
    race_team_id: row["race_teams"],
    starts_on: daysFromNow(-30),
    staff_level_id: row["staff_levels"],
    hourly_rate_cents: 2_500,
  }),
  crew_qualifications: async () => ({
    id: randomUUID(),
    crew_member_id: row["crew_members"],
    qualification_id: row["qualifications"],
    earned_on: daysFromNow(-30),
    expires_on: daysFromNow(335),
  }),
  crew_position_qualifications: async () => ({
    id: randomUUID(),
    position_id: row["crew_positions"],
    qualification_id: row["qualifications"],
  }),
  website_crew: async () => ({
    id: randomUUID(),
    crew_member_id: row["crew_members"],
    section_id: (await adminCreate("website_crew_sections", await newRow("website_crew_sections"))).id,
  }),
  website_pages: async () => ({ id: randomUUID(), slug: `page-${key("page")}`.toLowerCase(), title: `Page ${runId}` }),
  website_policies: async () => ({
    id: randomUUID(),
    slug: `policy-${key("policy")}`.toLowerCase(),
    title: `Policy ${runId}`,
  }),
  website_sponsors: async () => ({ id: randomUUID(), name: `Sponsor ${runId}` }),
  website_crew_sections: async () => ({ id: randomUUID(), title: `Crew list ${key("section")}` }),
  // A queue no worker reads, so no sync picks the task up.
  sync_tasks: async () => {
    const queue = `test-${runId}`;
    return {
      id: randomUUID(),
      queue,
      kind: "test",
      key: key(`${queue}:test`),
      status: "done",
      attempts: 0,
      max_attempts: 1,
      needs_attention: false,
    };
  },
  sync_runs: async () => ({
    id: randomUUID(),
    source: `test-${runId}`,
    started_at: new Date().toISOString(),
    status: "succeeded",
  }),
  audit_findings: async () => ({
    id: randomUUID(),
    source: `test-${runId}`,
    kind: "test",
    subject: key("subject"),
    detail: "A test finding.",
    status: "resolved",
    fingerprint: key("fingerprint"),
  }),
  // Archived, so gsuite-sync's discovery leaves it alone.
  google_groups: async () => ({ id: randomUUID(), email: email("group"), archived: true }),
  google_group_memberships: async () => ({
    id: randomUUID(),
    group_id: row["google_groups"],
    person_id: guardianPersonId,
    email: email("member"),
    added_at: new Date().toISOString(),
  }),
  clubspot_promoted_fields: async () => ({ id: randomUUID(), target_field: `test_${runId}`, labels: [] }),
  groups: async () => ({ id: randomUUID(), name: `Group ${key("group")}` }),
  // The child, who has no login, so the group gives no one in the run anything.
  group_members: async () => ({ id: randomUUID(), group_id: row["groups"], person_id: row["people"] }),
  group_policies: async () => ({ id: randomUUID(), group_id: row["groups"], policy_id: await crmReaderId() }),
  // A Financial Plan holds one Program Plan for each area, so each new plan gets an area of its own.
  plans: async (fixed) => ({
    id: randomUUID(),
    financial_plan_id: row["financial_plans@draft"],
    kind: "program_area",
    program_area_id: fixed["kind"] === "operations" ? null : await fresh("program_areas"),
    notes: ["Practice on Wednesdays."],
  }),
  financial_plans: async () => ({
    id: randomUUID(),
    organization_id: row["organizations"],
    fiscal_year: PLAN_YEAR,
    name: `Financial Plan ${key("set")}`,
    status: "draft",
  }),
  plan_pools: async (fixed) => inPlan(fixed, { name: `Pool ${key("pool")}` }),
  plan_terms: async (fixed) =>
    inPlan(fixed, { name: `Term ${key("term")}`, starts_on: `${PLAN_YEAR}-06-01`, ends_on: `${PLAN_YEAR}-08-31` }),
  plan_staff_levels: async (fixed) => inPlan(fixed, { staff_level_id: row["staff_levels"], hourly_rate_cents: 2_500 }),
  // Planning the run's catalog offering.
  plan_offerings: async (fixed) =>
    inPlan(fixed, {
      offering_id: row["offerings"],
      term_id: samePlanId("plan_terms", fixed),
      capacity: 12,
      price_cents: 50_000,
    }),
  plan_programs: async (fixed) =>
    inPlan(fixed, {
      product_id: row["products"],
      staff_level_id: row["staff_levels"],
      sailors_per_coach: 6,
      note: "Add a Junior Instructor when there are more than 12 sailors.",
    }),
  plan_activity_blocks: async (fixed) => inPlan(fixed, { date: "2027-06-02", name: `Block ${key("block")}` }),
  plan_activities: async (fixed) =>
    inPlan(fixed, {
      offering_id: samePlanId("plan_offerings", fixed),
      date: "2027-06-02",
      start_time: "09:00:00",
      end_time: "12:00:00",
      kind: "practice",
      uses_boats: true,
      block_id: samePlanId("plan_activity_blocks", fixed),
    }),
  plan_activity_staff: async (fixed) =>
    inPlan(fixed, {
      activity_id: samePlanId("plan_activities", fixed),
      staff_level_id: row["staff_levels"],
      count: 2,
    }),
  plan_activity_boats: async (fixed) =>
    inPlan(fixed, {
      activity_id: samePlanId("plan_activities", fixed),
      boat_class_id: row["boat_classes"],
      provider_id: samePlanId("plan_boat_providers", fixed),
      count: 4,
    }),
  plan_activity_costs: async (fixed) =>
    inPlan(fixed, {
      activity_id: samePlanId("plan_activities", fixed),
      name: `Food ${key("cost")}`,
      account_id: row["accounts"],
      amount_cents: 45_000,
    }),
  plan_labor_lines: async (fixed) =>
    inPlan(fixed, {
      name: `Training ${key("labor")}`,
      cost_center_type: "fundraising",
      staff_level_id: row["staff_levels"],
      hours: 10,
      account_id: row["accounts"],
    }),
  plan_budget_lines: async (fixed) =>
    inPlan(fixed, {
      name: `Insurance ${key("budget")}`,
      account_id: row["accounts"],
      cost_center_type: "fundraising",
      amount_cents: 10_000,
      fiscal_year: 2027,
    }),
  plan_capital_items: async (fixed) =>
    inPlan(fixed, {
      name: `Powerboat ${key("capital")}`,
      account_id: row["accounts"],
      amount_cents: 2_000_000,
      sort: 1,
    }),
  plan_rates: async (fixed) =>
    inPlan(fixed, {
      name: `Lodging, a night ${key("rate")}`,
      amount_cents: 15_000,
      account_id: row["accounts"],
      unit: "nights",
    }),
  plan_payroll_taxes: async (fixed) => inPlan(fixed, { name: `Payroll tax ${key("tax")}`, wage_share: 0.062 }),
  plan_revenue_charges: async (fixed) =>
    inPlan(fixed, {
      name: `Scholarships ${key("charge")}`,
      rate: 0.02,
      product_kinds: ["program"],
      account_id: row["accounts"],
    }),
  plan_salaried_positions: async (fixed) =>
    inPlan(fixed, {
      name: `Position ${key("position")}`,
      annual_salary_cents: 5_000_000,
    }),
  plan_salaried_bookings: async (fixed) =>
    inPlan(fixed, {
      position_id: samePlanId("plan_salaried_positions", fixed),
      pool_id: samePlanId("plan_pools", fixed),
      hours: 40,
    }),
  plan_boat_rates: async (fixed) =>
    inPlan(fixed, { boat_class_id: row["boat_classes"], maintenance_per_boat_hour_cents: 100 }),
  plan_boat_providers: async (fixed) =>
    inPlan(fixed, { name: `Provider ${key("provider")}`, owned_by_organization: true }),
  plan_boat_provider_rates: async (fixed) =>
    inPlan(fixed, {
      provider_id: samePlanId("plan_boat_providers", fixed),
      boat_class_id: row["boat_classes"],
      per_day_cents: 15_000,
    }),
  plan_bonus_owners: async (fixed) =>
    inPlan(fixed, { role_name: `Director ${key("bonus")}`, account_id: row["accounts"] }),
  plan_bonus_owner_products: async (fixed) =>
    inPlan(fixed, {
      bonus_owner_id: samePlanId("plan_bonus_owners", fixed),
      product_id: row["products"],
      bonus_rate: 0.1,
      shared_cost_rate: 0.35,
    }),
};

/** The plan a new plan row goes in: the one `fixed` names, or the run's draft Program Plan. */
function planOf(fixed: Row): string {
  return (fixed["plan_id"] as string | undefined) ?? row["plans@draft"]!;
}

function inPlan(fixed: Row, data: Row): Row {
  return { id: randomUUID(), plan_id: planOf(fixed), ...data };
}

/** Whether each of the run's plans is in the frozen Financial Plan or the draft. */
const planStates = new Map<string, "frozen" | "draft">();

/** The run's row in `collection` in the same Financial Plan as a new row, which it may point at by id. */
function samePlanRow(collection: string, fixed: Row): Row | undefined {
  return fixture[`${collection}@${planStates.get(planOf(fixed)) ?? "draft"}`];
}

function samePlanId(collection: string, fixed: Row): unknown {
  return samePlanRow(collection, fixed)?.["id"];
}

/** A policy a group may give, for the run's group. */
async function crmReaderId(): Promise<string> {
  const filter = encodeURIComponent(JSON.stringify({ name: { _eq: "CRM Reader" } }));
  const [policy] = await (await admin()).ok("GET", `/policies?filter=${filter}&fields=id`);
  return policy.id;
}

/** A harmless change to an existing row of each collection. */
export const changes: Record<string, () => Row> = {
  accounts: () => ({ name: `Account ${runId} (renamed)` }),
  products: () => ({ name: `Product ${runId} (renamed)` }),
  program_areas: () => ({ name: `Program area ${key("area")}` }),
  qualifications: () => ({ name: `Qualification ${key("qualification")}` }),
  qualification_covers: () => ({ covers_id: row["qualifications"] }),
  boat_classes: () => ({ max_capacity: 2 }),
  staff_roles: () => ({ name: `Role ${key("role")}` }),
  staff_levels: () => ({ grade: "senior" }),
  assets: () => ({ name: `Asset ${runId}` }),
  boats: () => ({ sail_number: key("sail") }),
  links: () => ({ note: `Changed ${runId}` }),
  announcements: () => ({ title: `Announcement ${runId} (renamed)` }),
  programs: () => ({ name: `Program ${runId} (renamed)` }),
  program_groups: () => ({ name: `Group ${key("group")} (renamed)` }),
  race_teams: () => ({ google_group_id: null }),
  organizations: () => ({ short_name: "Changed" }),
  venues: () => ({ name: `Venue ${key("venue")} (renamed)` }),
  calendars: () => ({ color: "#2266aa" }),
  events: () => ({ note: "Changed." }),
  event_boat_classes: () => ({ boat_class_id: row["boat_classes"] }),
  calendar_program_groups: () => ({ program_group_id: row["program_groups"] }),
  schools: () => ({ aliases: [`changed ${runId}`] }),
  clubspot_camps: () => ({ name: `Camp ${runId} (renamed)` }),
  clubspot_sessions: () => ({ name: `Session ${runId}` }),
  clubspot_classes: () => ({ name: `Class ${runId} (renamed)` }),
  clubspot_session_classes: () => ({ class_id: row["clubspot_classes"] }),
  clubspot_entry_caps: () => ({ cap: 11 }),
  clubspot_custom_field_definitions: () => ({ label: "T-shirt size" }),
  clubspot_custom_field_responses: () => ({ value: "L" }),
  people: () => ({ last_name: `Test ${runId} (renamed)` }),
  contacts: () => ({ contact_order: 2 }),
  contact_points: () => ({ last_seen_at: new Date().toISOString() }),
  medical_profiles: () => ({ medications: "none" }),
  clubspot_participants: () => ({ last_name: `Test ${runId}` }),
  clubspot_registrations: () => ({ waiver_status: "signed" }),
  clubspot_registration_entries: () => ({ priority: 1 }),
  clubspot_registration_billing: () => ({ tax: 1 }),
  offerings: () => ({ capacity: 11 }),
  offering_schedule: () => ({ end_time: "19:45:00" }),
  activities: () => ({ end_time: "19:45:00" }),
  activity_blocks: () => ({ name: `Block ${key("block")} (renamed)` }),
  sessions: () => ({ name: `Session ${key("session")} (renamed)` }),
  registrations: () => ({ status: "waitlist" }),
  crew_members: () => ({ website_bio: "Changed." }),
  crew_positions: () => ({ description: "Changed." }),
  crew_terms: () => ({ ends_on: daysFromNow(30) }),
  crew_qualifications: () => ({ expires_on: daysFromNow(300) }),
  crew_position_qualifications: () => ({ qualification_id: row["qualifications"] }),
  website_crew: () => ({ crew_member_id: row["crew_members"] }),
  website_pages: () => ({ body: "Changed." }),
  website_policies: () => ({ title: `Policy ${runId} (renamed)` }),
  website_sponsors: () => ({ url: "https://example.org" }),
  website_crew_sections: () => ({ title: `Crew list ${key("section")}` }),
  sync_tasks: () => ({ last_error: "Changed." }),
  sync_runs: () => ({ error: "Changed." }),
  audit_findings: () => ({ detail: "A changed test finding." }),
  google_groups: () => ({ description: "Changed." }),
  google_group_memberships: () => ({ added_at: new Date().toISOString() }),
  clubspot_promoted_fields: () => ({ labels: ["Changed"] }),
  groups: () => ({ description: "Changed." }),
  group_members: () => ({ person_id: row["people"] }),
  group_policies: () => ({ group_id: row["groups"] }),
  plans: () => ({ notes: ["Practice on Mondays."] }),
  financial_plans: () => ({ note: "A changed test note." }),
  plan_pools: () => ({ name: `Pool ${key("pool")}` }),
  plan_staff_levels: () => ({ hourly_rate_cents: 2_600 }),
  plan_offerings: () => ({ price_cents: 52_000 }),
  plan_terms: () => ({ ends_on: `${PLAN_YEAR}-09-07` }),
  plan_programs: () => ({ sailors_per_coach: 8 }),
  plan_activity_blocks: () => ({ name: `Block ${key("block")}` }),
  plan_activity_staff: () => ({ count: 3 }),
  plan_activity_boats: () => ({ count: 5 }),
  plan_activity_costs: () => ({ amount_cents: 50_000 }),
  plan_activities: () => ({ end_time: "13:00:00" }),
  plan_labor_lines: () => ({ hours: 12 }),
  plan_budget_lines: () => ({ amount_cents: 11_000 }),
  plan_capital_items: () => ({ amount_cents: 2_100_000 }),
  plan_rates: () => ({ amount_cents: 16_000 }),
  plan_payroll_taxes: () => ({ wage_share: 0.0145 }),
  plan_revenue_charges: () => ({ rate: 0.03 }),
  plan_salaried_positions: () => ({ annual_salary_cents: 5_100_000 }),
  plan_salaried_bookings: () => ({ hours: 45 }),
  plan_boat_rates: () => ({ maintenance_per_boat_hour_cents: 110 }),
  plan_boat_providers: () => ({ name: `Provider ${key("provider")}` }),
  plan_boat_provider_rates: () => ({ per_day_cents: 16_000 }),
  plan_bonus_owners: () => ({ role_name: `Director ${key("bonus")}` }),
  plan_bonus_owner_products: () => ({ product_id: row["products"] }),
};

/** A new row for `collection`, with `fixed`'s fields in place of the builder's. */
export async function newRow(collection: string, fixed: Row = {}): Promise<Row> {
  const build = builders[collection];
  if (!build) {
    throw new Error(`No builder for ${collection}.`);
  }
  return { ...(await build(fixed)), ...fixed };
}

export function change(collection: string): Row {
  const make = changes[collection];
  if (!make) {
    throw new Error(`No change for ${collection}.`);
  }
  return make();
}

async function createRows(): Promise<void> {
  guardianPersonId = (await adminCreate("people", await newRow("people", { first_name: "Gale" }))).id;

  // In dependency order. people is the child, and each later row hangs off it where it can. Each
  // entry's fields are read at its turn, once the rows before it exist.
  const order: [string, () => Row][] = [
    ["accounts", () => ({})],
    ["program_areas", () => ({})],
    ["products", () => ({})],
    ["qualifications", () => ({})],
    ["qualification_covers", () => ({})],
    ["boat_classes", () => ({})],
    ["staff_roles", () => ({})],
    ["staff_levels", () => ({})],
    ["assets", () => ({})],
    ["boats", () => ({})],
    ["organizations", () => ({})],
    ["venues", () => ({})],
    ["program_groups", () => ({})],
    ["race_teams", () => ({})],
    ["programs", () => ({})],
    ["calendars", () => ({})],
    ["events", () => ({})],
    ["event_boat_classes", () => ({})],
    ["calendar_program_groups", () => ({})],
    ["clubspot_camps", () => ({})],
    ["clubspot_sessions", () => ({})],
    ["clubspot_classes", () => ({})],
    ["clubspot_session_classes", () => ({})],
    ["clubspot_entry_caps", () => ({})],
    ["clubspot_custom_field_definitions", () => ({})],
    ["clubspot_promoted_fields", () => ({})],
    ["people", () => ({})],
    ["contacts", () => ({ relationship_type: "guardian" })],
    ["contact_points", () => ({})],
    ["medical_profiles", () => ({ person_id: row["people"] })],
    ["clubspot_participants", () => ({ person_id: row["people"] })],
    ["clubspot_registrations", () => ({ participant_id: row["clubspot_participants"] })],
    ["clubspot_custom_field_responses", () => ({})],
    ["clubspot_registration_entries", () => ({ registration_id: row["clubspot_registrations"] })],
    ["clubspot_registration_billing", () => ({ registration_id: row["clubspot_registrations"] })],
    ["offerings", () => ({})],
    ["offering_schedule", () => ({})],
    ["activities", () => ({})],
    ["activity_blocks", () => ({})],
    ["sessions", () => ({})],
    ["registrations", () => ({ clubspot_entry_id: row["clubspot_registration_entries"] })],
    ["crew_members", () => ({})],
    ["crew_positions", () => ({})],
    ["crew_terms", () => ({})],
    ["crew_qualifications", () => ({})],
    ["crew_position_qualifications", () => ({})],
    ["sync_tasks", () => ({})],
    ["sync_runs", () => ({})],
    ["audit_findings", () => ({})],
    ["google_groups", () => ({})],
    ["google_group_memberships", () => ({})],
    ["groups", () => ({})],
    ["group_members", () => ({})],
    ["group_policies", () => ({})],
    ["links", () => ({})],
    ["announcements", () => ({})],
    ["website_pages", () => ({})],
    ["website_policies", () => ({})],
    ["website_sponsors", () => ({})],
  ];
  for (const [collection, fixed] of order) {
    const item = await adminCreate(collection, await newRow(collection, fixed()));
    row[collection] = item.id;
    fixture[collection] = item;
  }

  // Another family's child, in the same class, whose rows no one but staff may read.
  const other = await adminCreate("people", await newRow("people", { first_name: "Robin" }));
  const otherGuardian = await adminCreate("people", await newRow("people", { first_name: "Sam" }));
  await adminCreate(
    "contacts",
    await newRow("contacts", { subject_id: other.id, contact_id: otherGuardian.id, relationship_type: "guardian" }),
  );
  await adminCreate("medical_profiles", await newRow("medical_profiles", { person_id: other.id }));
  const participant = await adminCreate(
    "clubspot_participants",
    await newRow("clubspot_participants", { person_id: other.id }),
  );
  const registration = await adminCreate(
    "clubspot_registrations",
    await newRow("clubspot_registrations", { participant_id: participant.id }),
  );
  await adminCreate(
    "clubspot_registration_entries",
    await newRow("clubspot_registration_entries", { registration_id: registration.id }),
  );
}

let rows: Promise<void> | undefined;
export const runRows = () => (rows ??= createRows());

/** The rows in each plan, in the order they can be made. */
export const PLAN_ROWS = [
  "plan_pools",
  "plan_staff_levels",
  "plan_terms",
  "plan_boat_providers",
  "plan_offerings",
  "plan_programs",
  "plan_activity_blocks",
  "plan_activities",
  "plan_activity_staff",
  "plan_activity_boats",
  "plan_activity_costs",
  "plan_labor_lines",
  "plan_budget_lines",
  "plan_capital_items",
  "plan_rates",
  "plan_payroll_taxes",
  "plan_revenue_charges",
  "plan_salaried_positions",
  "plan_salaried_bookings",
  "plan_boat_rates",
  "plan_boat_provider_rates",
  "plan_bonus_owners",
  "plan_bonus_owner_products",
];

/**
 * The rows only an Operations Plan holds, which only a Plan Admin changes. The tests' own list, so
 * a mistake in the stack's isn't copied into the test that should catch it.
 */
export const OPERATIONS_PLAN_ROWS = [
  "plan_pools",
  "plan_staff_levels",
  "plan_terms",
  "plan_boat_providers",
  "plan_capital_items",
  "plan_rates",
  "plan_payroll_taxes",
  "plan_revenue_charges",
  "plan_salaried_positions",
  "plan_salaried_bookings",
  "plan_boat_rates",
  "plan_boat_provider_rates",
  "plan_bonus_owners",
  "plan_bonus_owner_products",
];

/** The year of every plan a test makes, for the run's own organization. */
export const PLAN_YEAR = 2027;

/**
 * The run's year: a frozen Financial Plan holding an Operations Plan and a program area's plan, and a
 * draft Financial Plan started from it, holding a copy of each. Between them, each of the two plans
 * holds a row in every collection a plan has: the Operations Plan's own rows in the Operations Plan,
 * and the rest in the program area's. Only the planning steps need them.
 */
async function createPlanRows(): Promise<void> {
  await runRows();
  const make = async (name: string, collection: string, fixed: Row = {}) => {
    const item = await adminCreate(collection, await newRow(collection, fixed));
    row[name] = item.id;
    fixture[name] = item;
  };
  await make("financial_plans@frozen", "financial_plans", { name: `Budget ${runId}` });
  const inFrozen = { financial_plan_id: row["financial_plans@frozen"] };
  await make("plans@frozen-operations", "plans", { ...inFrozen, kind: "operations", program_area_id: null });
  await make("plans@frozen", "plans", inFrozen);
  planStates.set(row["plans@frozen-operations"]!, "frozen");
  planStates.set(row["plans@frozen"]!, "frozen");
  for (const collection of PLAN_ROWS) {
    const plan = OPERATIONS_PLAN_ROWS.includes(collection) ? "plans@frozen-operations" : "plans@frozen";
    await make(`${collection}@frozen`, collection, { plan_id: row[plan] });
  }
  await (
    await admin()
  ).ok("PATCH", itemPath("financial_plans", row["financial_plans@frozen"]), {
    status: "frozen",
    note: "Frozen by a test.",
  });
  await withResults(row["financial_plans@frozen"]!);
  await make("financial_plans@draft", "financial_plans", {
    name: `Next ${runId}`,
    parent_id: row["financial_plans@frozen"],
  });
  // The draft started from the frozen one gets a copy of each of its plans, with every row, a moment after.
  const plans = await copied(row["financial_plans@draft"]!);
  const draftOf = (kind: string) => plans.find((plan) => plan["kind"] === kind)!["id"] as string;
  row["plans@draft"] = draftOf("program_area");
  row["plans@draft-operations"] = draftOf("operations");
  planStates.set(row["plans@draft"], "draft");
  planStates.set(row["plans@draft-operations"], "draft");
  for (const collection of PLAN_ROWS) {
    const plan = OPERATIONS_PLAN_ROWS.includes(collection) ? "plans@draft-operations" : "plans@draft";
    // The frozen plan holds one row of each, so its copy is the draft's one. A staff level's rate is the one for its level.
    const same =
      collection === "plan_staff_levels"
        ? { staff_level_id: { _eq: fixture[`${collection}@frozen`]!["staff_level_id"] } }
        : {};
    const filter = encodeURIComponent(JSON.stringify({ plan_id: { _eq: row[plan] }, ...same }));
    const [copy] = await (await admin()).ok("GET", `/items/${collection}?filter=${filter}`);
    row[`${collection}@draft`] = copy.id;
    fixture[`${collection}@draft`] = copy;
  }
  // Read again for what changed after they were made: freezing, results, and copies.
  for (const [name, collection] of [
    ["financial_plans@frozen", "financial_plans"],
    ["plans@frozen", "plans"],
    ["plans@draft", "plans"],
  ] as const) {
    fixture[name] = await (await admin()).ok("GET", itemPath(collection, row[name]));
  }
  row["financial_plans"] = row["financial_plans@frozen"]!;
  fixture["financial_plans"] = fixture["financial_plans@frozen"]!;
}

/** A frozen Financial Plan, once the frozen-plans hook has written its results. */
export async function withResults(set: string): Promise<void> {
  const filter = encodeURIComponent(JSON.stringify({ financial_plan_id: { _eq: set } }));
  for (let tries = 0; tries < 60; tries++) {
    const [results] = await (await admin()).ok("GET", `/items/plan_results?filter=${filter}&fields=id`);
    if (results !== undefined) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Financial Plan ${set} has no results after a minute.`);
}

/**
 * A Financial Plan's plans, once the frozen-plans hook has copied its parent's plans in. Deleting the
 * Financial Plan deletes them, with their rows, so cleanup needn't know them.
 */
export async function copied(set: string): Promise<Row[]> {
  const filter = encodeURIComponent(JSON.stringify({ financial_plan_id: { _eq: set } }));
  for (let tries = 0; tries < 60; tries++) {
    const plans: Row[] = await (
      await admin()
    ).ok("GET", `/items/plans?filter=${filter}&fields=id,kind,program_area_id`);
    if (plans.length > 0) return plans;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Financial Plan ${set} has no plans after a minute.`);
}

let planRowsMade: Promise<void> | undefined;
export const planRows = () => (planRowsMade ??= createPlanRows());

export const itemPath = (collection: string, id: unknown) => `/items/${collection}/${encodeURIComponent(String(id))}`;

/** Deletes every row this run created, newest first. Returns what it couldn't delete. */
/** Rows a sync made from the run's own, which it can't list in `created`: the registrations in its offerings. */
async function syncedRows(session: DirectusSession): Promise<{ collection: string; id: unknown }[]> {
  const offerings = created.filter((row) => row.collection === "offerings").map((row) => row.id);
  if (offerings.length === 0) {
    return [];
  }
  const filter = encodeURIComponent(JSON.stringify({ offering_id: { _in: offerings } }));
  const made: Item[] = await session.ok("GET", `/items/registrations?fields=id&limit=-1&filter=${filter}`);
  const known = new Set(created.filter((row) => row.collection === "registrations").map((row) => row.id));
  return made.filter((row) => !known.has(row.id)).map((row) => ({ collection: "registrations", id: row.id }));
}

export async function deleteRows(): Promise<string[]> {
  if (adminSession === undefined) {
    return [];
  }
  const session = await adminSession;
  // Another file's Clubspot sync can register a sailor in this run's offerings at any time, so their
  // rows go while no sync runs.
  if (created.some((row) => row.collection === "offerings")) {
    return oneAtATime("clubspot-sync", () => deleteAll(session));
  }
  return deleteAll(session);
}

async function deleteAll(session: DirectusSession): Promise<string[]> {
  // Last made, so they're deleted first.
  created.push(...(await syncedRows(session)));
  let remaining = created.reverse();
  // One request per collection, most recently made first. A batch that fails because another row
  // still points at it is retried on a later pass, once that row is gone.
  for (let pass = 0; pass < 5 && remaining.length > 0; pass++) {
    const before = remaining.length;
    for (const collection of new Set(remaining.map((row) => row.collection))) {
      const ids = remaining.filter((row) => row.collection === collection).map((row) => row.id);
      const { status } = await session.request("DELETE", `/items/${collection}`, ids);
      if (status === 204) remaining = remaining.filter((row) => row.collection !== collection);
    }
    if (remaining.length === before) break;
  }
  const failures: string[] = [];
  for (const { collection, id } of remaining) {
    const { status, body } = await session.request("DELETE", itemPath(collection, id));
    // Directus answers 403 for a row that's gone, as when a scenario deleted it, or a cascade did.
    if (status !== 204 && status !== 403) {
      failures.push(`${collection} ${id}: ${status} ${JSON.stringify(body)}`);
    }
  }
  return failures;
}
