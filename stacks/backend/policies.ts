import type { PermissionRuleInput } from "../../src/directus/client.ts";
import { collectionsInSchema } from "../../src/directus/client.ts";
import { ADULT, EVENT_FIELDS, TEAM_MONTHS } from "./community-rules.ts";
import { WEBSITE_FOLDER } from "./migrations/cyc0007-website-folder.cjs";

// Plain data (no `@pulumi/*` import): the policies `./index.ts` declares, and what the two hook
// extensions need to know about them. docs/access.md describes the model.

/** A named set of permissions. `./index.ts` declares each one once, then attaches it to roles. */
export interface PolicyData {
  /** Derives the policy's Pulumi resource names. */
  key: string;
  name: string;
  icon: string;
  description: string;
  rules: PermissionRuleInput[];
}

/** The roles every person who signs in has one of. The hook manages only these roles' users. */
export const ROLES = ["Community", "Team", "Crew", "Staff", "Admin"] as const;

/** The domains whose collections the CRM policies cover. Newer domains have policies of their own. */
const CRM_DOMAINS = new Set(["clubspot", "crm", "gsuite", "sync"]);

export interface LoadedSchema {
  name: string;
  schema: unknown;
}

/** The CRM's collections, from the schemas, so a new collection can't be left out. */
export function crmCollections(schemas: LoadedSchema[]): string[] {
  return [
    ...schemas.filter(({ name }) => CRM_DOMAINS.has(name)).flatMap(({ schema }) => collectionsInSchema(schema)),
    // `programs` and `offerings` moved from crm to core, and keep the access they had. An offering's session and term
    // go with it.
    "programs",
    "offerings",
    "sessions",
    "terms",
  ];
}

/** The collections Clubspot owns, which are edited in Clubspot, not here. */
export function clubspotCollections(schemas: LoadedSchema[]): string[] {
  const clubspot = schemas.find(({ name }) => name === "clubspot")?.schema;
  if (clubspot === undefined) {
    throw new Error("backend: expected a schemas/clubspot.yaml to find the collections Clubspot owns");
  }
  return collectionsInSchema(clubspot);
}

/** The CRM's collections the Clubspot sync makes from Clubspot's records, so they're edited in Clubspot. */
export const DERIVED_FROM_CLUBSPOT = ["registrations"];

/** Catalog fields clubspot-sync keeps, which no one else writes. */
export const SYNC_ONLY: Record<string, string[]> = { offerings: ["confirmed_count"] };

/** A collection's fields in the schemas, aliases included, since a write can set those too. */
export function fieldsIn(schemas: LoadedSchema[], collection: string): string[] {
  return schemas.flatMap(({ schema }) =>
    ((schema as { fields?: { collection: string; field: string }[] }).fields ?? [])
      .filter((field) => field.collection === collection)
      .map(({ field }) => field),
  );
}

/**
 * Fields only an admin writes. A person's login decides whose groups' policies a user gets
 * (docs/access.md), so a writer who could set it could take someone else's.
 */
const ADMIN_ONLY: Record<string, string[]> = { people: ["logins"] };

/** Catalog collections only an admin changes: the IRS's Form 990 lines, which the catalog-rules hook fills. */
export const ADMIN_CATALOG = ["form_990_lines"];

/** The catalog's collections: every one in the core and HR schemas. */
export function catalogCollections(schemas: LoadedSchema[]): string[] {
  return ["core", "hr"].flatMap((name) => {
    const schema = schemas.find((loaded) => loaded.name === name)?.schema;
    if (schema === undefined) {
      throw new Error(`backend: expected a schemas/${name}.yaml to find the catalog's collections`);
    }
    return collectionsInSchema(schema);
  });
}

/** The directory's collections: every one in the directory schema. Only an admin changes them. */
export function directoryCollections(schemas: LoadedSchema[]): string[] {
  const directory = schemas.find(({ name }) => name === "directory")?.schema;
  if (directory === undefined) {
    throw new Error("backend: expected a schemas/directory.yaml to find the directory's collections");
  }
  return collectionsInSchema(directory);
}

/** The calendar's collections: every one in the calendar schema. */
export function calendarCollections(schemas: LoadedSchema[]): string[] {
  const calendar = schemas.find(({ name }) => name === "calendar")?.schema;
  if (calendar === undefined) {
    throw new Error("backend: expected a schemas/calendar.yaml to find the calendar's collections");
  }
  return collectionsInSchema(calendar);
}

/** The public website's collections: every one in the website schema. */
export function websiteCollections(schemas: LoadedSchema[]): string[] {
  const website = schemas.find(({ name }) => name === "website")?.schema;
  if (website === undefined) {
    throw new Error("backend: expected a schemas/website.yaml to find the website's collections");
  }
  return collectionsInSchema(website);
}

/** The website's collections a Website Writer only reads: the lists on a program's or group's page, and who's crew. */
export const WEBSITE_ELSEWHERE = [
  "website_program_gallery",
  "website_program_faq_topics",
  "website_program_group_gallery",
  "website_program_group_faq_topics",
  "website_crew",
];

/**
 * Every address the website is known by (./website-addresses.cjs). It comes from the site's build, so the build
 * doesn't read it, and a write to it never publishes the site.
 */
export const WEBSITE_ADDRESSES = "website_addresses";

/** Crew's collections: every one in the crew schema. */
export function crewCollections(schemas: LoadedSchema[]): string[] {
  const crew = schemas.find(({ name }) => name === "crew")?.schema;
  if (crew === undefined) {
    throw new Error("backend: expected a schemas/crew.yaml to find Crew's collections");
  }
  return collectionsInSchema(crew);
}

/** A term's pay, which only Crew Writers and the planners read (cyc-seattle/platform#125). */
export const CREW_PAY_FIELDS = ["staff_level_id", "hourly_rate_cents", "profit_share"];

/** A crew member on at least one of the website's lists (cyc-seattle/platform#464). */
const ON_WEBSITE = { website_lists: { id: { _nnull: true } } };

/**
 * What the website reads of Crew: a profile only while it's on one of the website's lists, only current terms,
 * and only the first and last name of a person on the website.
 */
export const WEBSITE_CREW_RULES: PermissionRuleInput[] = [
  {
    collection: "crew_members",
    action: "read",
    permissions: ON_WEBSITE,
    fields: ["id", "person_id", "show_full_name", "website_bio", "website_photo"],
  },
  {
    collection: "crew_terms",
    action: "read",
    // Directus compares a date with $NOW's date, in UTC, so a term is current all of its last day.
    permissions: {
      _and: [
        { crew_member_id: ON_WEBSITE },
        { _or: [{ starts_on: { _null: true } }, { starts_on: { _lte: "$NOW" } }] },
        { _or: [{ ends_on: { _null: true } }, { ends_on: { _gte: "$NOW" } }] },
      ],
    },
    fields: ["id", "crew_member_id", "position_id", "starts_on", "ends_on"],
  },
  { collection: "crew_positions", action: "read", fields: ["id", "name"] },
  // The site applies show_full_name itself. A person's other fields stay out of reach.
  {
    collection: "people",
    action: "read",
    permissions: { crew_members: ON_WEBSITE },
    fields: ["id", "first_name", "last_name"],
  },
];

/** The Crew collections whose writes change what the website shows. */
export const WEBSITE_CREW_COLLECTIONS = ["crew_members", "crew_terms", "crew_positions"];

export { WEBSITE_BUILD } from "../../src/directus/names.ts";

/**
 * What the site reads of a picture. Never who uploaded it, its tags, or its metadata, which holds a
 * photo's EXIF, GPS included, and the website shows children.
 */
export const WEBSITE_FILE_FIELDS = [
  "id",
  "filename_download",
  "title",
  "description",
  "type",
  "width",
  "height",
  "filesize",
  "focal_point_x",
  "focal_point_y",
  "modified_on",
];

/**
 * An offering the website shows: not archived, of no archived program, and in a Clubspot camp that
 * isn't. The camp's filter alone would pass an offering with no camp, since Directus left-joins it.
 */
const SHOWN_OFFERING = {
  _and: [
    { archived_at: { _null: true } },
    // Directus takes `_none` only on a top-level alias, so: not a program, or a program that isn't archived.
    {
      _or: [
        { product_id: { kind: { _neq: "program" } } },
        { product_id: { programs: { archived_at: { _null: true } } } },
      ],
    },
    // On sale while its session is in a Clubspot camp that isn't archived (cyc-seattle/platform#430).
    { session_id: { archived_at: { _null: true } } },
    { session_id: { clubspot_camp_id: { _nnull: true } } },
    { session_id: { clubspot_camp_id: { archived: { _eq: false } } } },
  ],
};

/** A program group with its own page, that isn't archived. */
const PAGE_GROUP = { _and: [{ website_slug: { _nnull: true } }, { archived_at: { _null: true } }] };

/**
 * An offering of a program that shows on a page, its own or one of a group it's in, such as a race team's:
 * the website's calendar shows its days whether or not it's on sale, and its page a season planned before
 * its Clubspot camp exists. Only `SHOWN_OFFERING` is on sale. A filter can't climb the whole tree, so this
 * goes as deep as groups do: a program in J Pod, in Doublehanded Race Team, in Junior Race Teams.
 */
const PAGE_OFFERING = {
  _and: [
    { archived_at: { _null: true } },
    {
      product_id: {
        programs: {
          _and: [
            { archived_at: { _null: true } },
            {
              _or: [
                { website_slug: { _nnull: true } },
                { program_group_id: PAGE_GROUP },
                { program_group_id: { parent_id: PAGE_GROUP } },
                { program_group_id: { parent_id: { parent_id: PAGE_GROUP } } },
              ],
            },
          ],
        },
      },
    },
  ],
};

/** A program's or group's page, declared on each in `schemas/website.yaml`. */
const WEBSITE_PAGE_FIELDS = [
  "website_slug",
  "website_summary",
  "website_card_image",
  "website_banner",
  "website_body",
  "website_bottom",
  "website_testimonial",
  "website_gallery",
  "website_faq_topics",
];

/**
 * What the site reads outside the website's own collections (cyc-seattle/platform#332): what's on sale, so a
 * program page shows its dates, days and times, price, ages, and whether it takes registrations,
 * and the programs and groups that have pages. Only these fields, and
 * only the rows the filters let through: never a registration, a session's link to Clubspot, or a program's money.
 * An offering's Clubspot class, and the class's registration window, say whether it takes registrations now. Each row filter's field is watched too, so a change that adds or drops a row publishes.
 */
export const WEBSITE_CATALOG_READS: {
  collection: string;
  fields: string[];
  permissions?: Record<string, unknown>;
  watch: string[];
}[] = [
  {
    collection: "programs",
    fields: ["id", "product_id", "name", "min_age", "max_age", "sort", "program_group_id", ...WEBSITE_PAGE_FIELDS],
    permissions: { archived_at: { _null: true } },
    watch: ["archived_at"],
  },
  {
    collection: "program_groups",
    fields: ["id", "name", "kind", "parent_id", "children", "programs", "sort", ...WEBSITE_PAGE_FIELDS, "website_crew"],
    permissions: { archived_at: { _null: true } },
    watch: ["archived_at"],
  },
  // Which groups are race teams, but not their Google Groups.
  { collection: "race_teams", fields: ["id", "program_group_id"], watch: [] },
  {
    collection: "offerings",
    // Its Clubspot class says whether it takes registrations now (cyc-seattle/platform#430).
    fields: ["id", "product_id", "price_cents", "capacity", "confirmed_count", "session_id", "clubspot_class_id"],
    permissions: { _or: [SHOWN_OFFERING, PAGE_OFFERING] },
    watch: ["archived_at"],
  },
  {
    collection: "offering_schedule",
    fields: ["id", "offering_id", "weekday", "start_time", "end_time"],
    // A program page shows the days and times of a season planned before its Clubspot camp exists.
    permissions: { offering_id: { _or: [SHOWN_OFFERING, PAGE_OFFERING] } },
    watch: [],
  },
  {
    collection: "activities",
    fields: ["id", "offering_id", "date", "start_time", "end_time"],
    // Directus compares a date with $NOW's date, in UTC, so a day is upcoming all of that day.
    permissions: {
      _and: [
        { archived_at: { _null: true } },
        {
          _or: [
            { offering_id: SHOWN_OFFERING },
            { _and: [{ offering_id: PAGE_OFFERING }, { date: { _gte: "$NOW" } }] },
          ],
        },
      ],
    },
    watch: ["archived_at"],
  },
  {
    collection: "sessions",
    fields: ["id", "name", "starts_on", "ends_on", "clubspot_camp_id", "sort"],
    permissions: { archived_at: { _null: true } },
    watch: ["archived_at"],
  },
  {
    collection: "clubspot_camps",
    // Every camp a session on sale can be in. Its name heads its dates; the site offers to register only in a public one.
    fields: [
      "id",
      "name",
      "public",
      "registration_closed",
      "hide_spots_left",
      "registration_status",
      "registration_opens_at",
      "registration_closes_at",
      "registration_open",
    ],
    permissions: { archived: { _eq: false } },
    watch: ["archived"],
  },
  {
    collection: "clubspot_classes",
    fields: ["id", "registration_opens_at", "registration_closes_at", "registration_open"],
    permissions: { camp_id: { archived: { _eq: false } } },
    watch: [],
  },
];

/** A calendar the website shows: marked on the website, and not archived. */
const SHOWN_CALENDAR = { _and: [{ on_website: { _eq: true } }, { archived_at: { _null: true } }] };

/**
 * What the site reads of the calendars (cyc-seattle/platform#124): the calendars marked on the website, all
 * their events, cancelled ones included so the site can mark them, the groups that follow each, and the
 * names of the venues, organizations and boat classes they name. Watched as `WEBSITE_CATALOG_READS` is.
 */
export const WEBSITE_CALENDAR_READS: typeof WEBSITE_CATALOG_READS = [
  {
    collection: "calendars",
    fields: ["id", "name", "color", "organization_id", "program_groups", "events"],
    permissions: SHOWN_CALENDAR,
    watch: ["on_website", "archived_at"],
  },
  { collection: "events", fields: EVENT_FIELDS, permissions: { calendar_id: SHOWN_CALENDAR }, watch: [] },
  {
    collection: "calendar_program_groups",
    fields: ["id", "calendar_id", "program_group_id"],
    permissions: { calendar_id: SHOWN_CALENDAR },
    watch: [],
  },
  {
    collection: "event_boat_classes",
    fields: ["id", "event_id", "boat_class_id"],
    permissions: { event_id: { calendar_id: SHOWN_CALENDAR } },
    watch: [],
  },
  { collection: "boat_classes", fields: ["id", "name"], watch: [] },
  { collection: "venues", fields: ["id", "name", "address"], watch: [] },
  { collection: "organizations", fields: ["id", "name"], watch: [] },
];

/**
 * The csc-website build's rules (cyc-seattle/platform#150): the website's collections, Crew's public
 * profiles, what's on sale (`WEBSITE_CATALOG_READS`), the calendars on the website (`WEBSITE_CALENDAR_READS`), and the files in the Website folder, which its images
 * are. Nothing else, so the public site can't show CRM data.
 */
export function websiteBuildRules(schemas: LoadedSchema[]): PermissionRuleInput[] {
  return [
    ...websiteCollections(schemas)
      .filter((collection) => !WEBSITE_CREW_RULES.some((rule) => rule.collection === collection))
      .filter((collection) => collection !== WEBSITE_ADDRESSES)
      .map((collection) => ({ collection, action: "read" as const })),
    ...WEBSITE_CREW_RULES,
    ...[...WEBSITE_CATALOG_READS, ...WEBSITE_CALENDAR_READS].map(({ collection, fields, permissions }) => ({
      collection,
      action: "read" as const,
      fields,
      ...(permissions && { permissions }),
    })),
    {
      collection: "directus_files",
      action: "read",
      permissions: { folder: { _eq: WEBSITE_FOLDER } },
      fields: WEBSITE_FILE_FIELDS,
    },
    {
      collection: "directus_folders",
      action: "read",
      permissions: { id: { _eq: WEBSITE_FOLDER } },
      fields: ["id", "name"],
    },
  ];
}

/** What Sail Team shows everyone who signs in: its links and its announcements. */
export const SAIL_TEAM = ["links", "announcements"];

/** Fields only the link-preview hook writes, which it reads from the linked page. */
export const LINK_PREVIEW_FIELDS = ["preview_title", "preview_description", "preview_image", "previewed_at"];

/** Sail Team's links and announcements, which everyone who signs in reads (docs/access.md). */
export const sailTeamPolicy: PolicyData = {
  key: "sail-team",
  name: "Sail Team: read",
  icon: "campaign",
  description: "The links and announcements Sail Team shows everyone who signs in.",
  rules: SAIL_TEAM.map((collection) => ({ collection, action: "read" })),
};

/** The plans' collections: every one in the planning schema. */
export function planCollections(schemas: LoadedSchema[]): string[] {
  const planning = schemas.find(({ name }) => name === "planning")?.schema;
  if (planning === undefined) {
    throw new Error("backend: expected a schemas/planning.yaml to find the plans' collections");
  }
  return collectionsInSchema(planning);
}

/** Financial Plans, and the plans each holds, which change only while it's a draft. */
const SETS = "financial_plans";
const PLANS = "plans";

/** What a Plan Writer sets on a Financial Plan: not its status, or the date it's active from. */
const SET_FIELDS = ["id", "organization_id", "fiscal_year", "name", "note", "parent_id"];

/** The plans' collections whose rows belong to one plan. */
function rowsIn(plans: string[], schemas: LoadedSchema[]): string[] {
  return plans.filter(
    (collection) => !isResultCollection(collection) && fieldsIn(schemas, collection).includes("plan_id"),
  );
}

/**
 * The collections only an Operations Plan uses: the rules every program area plans within, which only
 * a Plan Admin changes (cyc-seattle/platform#251). Every other plan row is in a Program Plan, or
 * in either kind.
 */
export const OPERATIONS_ONLY = [
  "plan_rates",
  "plan_payroll_taxes",
  "plan_staff_levels",
  "plan_salaried_positions",
  "plan_salaried_bookings",
  "plan_boat_rates",
  "plan_boat_providers",
  "plan_boat_provider_rates",
  "plan_pools",
  "plan_revenue_charges",
  "plan_bonus_owners",
  "plan_bonus_owner_products",
  "plan_closed_dates",
  "plan_capital_items",
  "plan_terms",
];

/** Each plan row's actual, which Sync from plan writes back in every plan, frozen ones included. */
export const WRITTEN_BACK: Record<string, string> = {
  plan_offerings: "offering_id",
  plan_sessions: "session_id",
  plan_terms: "term_id",
};

/** A plan's rows, of one kind of plan. */
const inPlan = (kind: "program_area" | "operations") => ({ plan_id: { kind: { _eq: kind } } });

/** A Financial Plan's results, which only the frozen-plans hook writes. */
export function isResultCollection(collection: string): boolean {
  return collection === "plan_results" || collection.startsWith("plan_result_");
}

/**
 * Full CRUD on every collection, except each one in `readOnlyCollections`, and `clubspot_promoted_fields`, which is
 * staff-authored config despite living in the clubspot schema. A sync's findings are only reviewed: the merge acts on
 * an approved one, so a writer who could write its members could merge a child's row into an adult's
 * (cyc-seattle/platform#526). `participants.person_id` is set by hand, a participant's match to a person. `fieldsOf`
 * lists a collection's fields, so a rule can leave out the ones only an admin writes.
 */
export function writerRules(
  collections: string[],
  readOnlyCollections: string[],
  fieldsOf: (collection: string) => string[],
): PermissionRuleInput[] {
  const readOnly = new Set(readOnlyCollections.filter((collection) => collection !== "clubspot_promoted_fields"));
  const rules: PermissionRuleInput[] = [];
  for (const collection of collections) {
    if (readOnly.has(collection)) {
      rules.push({ collection, action: "read" });
      continue;
    }
    if (collection === "audit_findings") {
      rules.push({ collection, action: "read" }, { collection, action: "update", fields: ["status"] });
      continue;
    }
    const withheld = ADMIN_ONLY[collection];
    for (const action of ["create", "read", "update", "delete"] as const) {
      if (withheld !== undefined && (action === "create" || action === "update")) {
        const fields = fieldsOf(collection).filter((field) => !withheld.includes(field));
        rules.push({ collection, action, fields });
      } else {
        rules.push({ collection, action });
      }
    }
  }
  rules.push({ collection: "clubspot_participants", action: "update", fields: ["person_id"] });
  return rules;
}

const MEDICAL = "medical_profiles";

/** Clubspot's raw registration form, which holds a sailor's medical answers beside who they are. */
const PARTICIPANTS = "clubspot_participants";

/** The participant fields that hold a medical answer, which no CRM policy reads. */
export function participantHealthFields(schemas: LoadedSchema[]): string[] {
  return fieldsIn(schemas, PARTICIPANTS).filter((field) => field.startsWith("medical_"));
}

/** Fields no CRM policy reads on any row: red whoever they're about (cyc-seattle/platform#509). */
function alwaysRed(schemas: LoadedSchema[], collection: string): string[] {
  const red: Record<string, string[]> = {
    [PARTICIPANTS]: participantHealthFields(schemas),
    // Free-form answers, which can be anything, health included.
    clubspot_custom_field_responses: ["value"],
    // Financial aid.
    clubspot_registration_billing: ["discount"],
  };
  return red[collection] ?? [];
}

const ADDRESS = ["street", "city", "state", "postal_code"];
const SLOTS = ["guardian_1", "guardian_2"].flatMap((slot) => ["name", "email", "mobile"].map((f) => `${slot}_${f}`));
const EMERGENCY = ["emergency_1", "emergency_2"].flatMap((slot) =>
  ["name", "phone", "email", "relationship"].map((f) => `${slot}_${f}`),
);

/**
 * Fields red on a minor's row, which a CRM or Crew policy reads only on an adult's (cyc-seattle/platform#509):
 * a minor's date of birth and contact information.
 */
export const MINOR_RED_FIELDS: Record<string, string[]> = {
  people: ["date_of_birth", "email", "phone", ...ADDRESS],
  [PARTICIPANTS]: ["date_of_birth", "email", "phone", ...ADDRESS, ...SLOTS, ...EMERGENCY],
  contact_points: ["value", "normalized"],
  google_group_memberships: ["email"],
};

/**
 * The links that decide whose a row is, which only the companion changes, on an adult's row. Moving a minor's
 * row to an adult would otherwise show its red fields.
 */
export const ROW_KEYS: Record<string, string[]> = {
  contact_points: ["person_id"],
  google_group_memberships: ["person_id"],
};

/**
 * An adult as docs/access.md defines one: 18 or over, or with no date of birth and someone's guardian. Someone on
 * Crew with no date of birth counts too, since staff add them by hand without one.
 */
export const ADULT_PERSON = {
  _or: [
    ADULT,
    {
      _and: [
        { date_of_birth: { _null: true } },
        {
          _or: [
            { contact_for: { relationship_type: { _eq: "guardian" } } },
            { crew_members: { id: { _nnull: true } } },
          ],
        },
      ],
    },
  ],
};

/** The rows of each collection in `MINOR_RED_FIELDS` that are an adult's, whose red fields show. */
export const ADULT_ROWS: Record<string, Record<string, unknown>> = {
  people: ADULT_PERSON,
  // A form names no guardian links, so it goes by its own date of birth, and one without counts as a minor's.
  [PARTICIPANTS]: ADULT,
  contact_points: { person_id: ADULT_PERSON },
  google_group_memberships: { person_id: ADULT_PERSON },
};

/**
 * The guardian and emergency links a CRM policy reads, changes and deletes: every one but a minor's emergency
 * contact. Which parent is whose isn't red: families on a team see it. The row is held back whole, not its
 * `contact_id`, since Directus joins a relation on the raw column whatever the field rules say.
 */
export const CONTACTS_SHOWN = { _or: [{ relationship_type: { _eq: "guardian" } }, { subject_id: ADULT_PERSON }] };

/**
 * Narrows each read and update of a collection with red fields to the fields that aren't red on any row, but those in
 * `shown`, and a CRM policy's contacts to `CONTACTS_SHOWN`. The policy's companion (`companionPolicies`) gives back a minor-red
 * field on an adult's row: Directus shows a field on a row only through a rule that allows both.
 */
function withoutRed(
  rules: PermissionRuleInput[],
  schemas: LoadedSchema[],
  shown: Record<string, string[]> = {},
): PermissionRuleInput[] {
  return rules.map((rule) => {
    if (rule.collection === "contacts" && rule.action !== "create") return { ...rule, permissions: CONTACTS_SHOWN };
    const hidden = [
      ...(MINOR_RED_FIELDS[rule.collection] ?? []),
      ...alwaysRed(schemas, rule.collection).filter((field) => !(shown[rule.collection] ?? []).includes(field)),
      ...(rule.action === "update" ? (ROW_KEYS[rule.collection] ?? []) : []),
    ];
    if (hidden.length === 0 || (rule.action !== "read" && rule.action !== "update")) return rule;
    const fields = rule.fields ?? fieldsIn(schemas, rule.collection);
    return { ...rule, fields: fields.filter((field) => !hidden.includes(field)) };
  });
}

/** A CRM policy's adult rows: each collection of `MINOR_RED_FIELDS`, whole but for what's red on every row. */
function adultRules(schemas: LoadedSchema[], actions: readonly ("read" | "update")[]): PermissionRuleInput[] {
  return Object.keys(MINOR_RED_FIELDS).flatMap((collection) =>
    actions.map((action) => ({
      collection,
      action,
      permissions: ADULT_ROWS[collection]!,
      fields: fieldsIn(schemas, collection).filter(
        (field) =>
          !alwaysRed(schemas, collection).includes(field) &&
          !(action === "update" && (ADMIN_ONLY[collection] ?? []).includes(field)),
      ),
    })),
  );
}

/**
 * Each group policy's companions, which the group-policies hook gives with it. A policy holds one rule per
 * collection and action, so an adult's red fields need a policy of their own beside the one that reads every row.
 */
export const COMPANIONS: Record<string, string[]> = {
  "CRM Reader": ["CRM Reader: adults"],
  "CRM Writer": ["CRM Writer: adults"],
  "Crew Reader": ["Crew: adults' emails"],
  "Crew Writer": ["Crew: adults' emails"],
};

/** The companion policies `COMPANIONS` names. No group gives one by itself, and no role has one. */
export function companionPolicies(schemas: LoadedSchema[]): PolicyData[] {
  return [
    {
      key: "crm-reader-adults",
      name: "CRM Reader: adults",
      icon: "person_search",
      description: "Given with CRM Reader: an adult's date of birth and contact details.",
      rules: adultRules(schemas, ["read"]),
    },
    {
      key: "crm-writer-adults",
      name: "CRM Writer: adults",
      icon: "person_edit",
      description: "Given with CRM Writer: sees and changes an adult's date of birth and contact details.",
      // Clubspot's forms stay read-only.
      rules: adultRules(schemas, ["read", "update"]).filter(
        (rule) => rule.action === "read" || rule.collection !== PARTICIPANTS,
      ),
    },
    {
      key: "crew-adults",
      name: "Crew: adults' emails",
      icon: "diversity_3",
      description: "Given with Crew Reader and Crew Writer: an adult's email.",
      rules: [
        {
          collection: "people",
          action: "read",
          permissions: ADULT_PERSON,
          fields: ["id", "first_name", "last_name", "email"],
        },
      ],
    },
  ];
}

/**
 * The policies a group can give. Each is coarse: whole collections, with no row filter, but the
 * planners', which split a Financial Plan's rows by the kind of plan they're in. A child's private
 * details are held back, and `companionPolicies` gives an adult's.
 */
export function groupPolicies(schemas: LoadedSchema[]): PolicyData[] {
  const collections = crmCollections(schemas).filter((collection) => collection !== MEDICAL);
  const catalog = catalogCollections(schemas);
  const plans = planCollections(schemas);
  const readDirectory = directoryCollections(schemas).map((collection) => ({ collection, action: "read" as const }));
  const readCatalog = [...catalog.map((collection) => ({ collection, action: "read" as const })), ...readDirectory];
  const calendar = calendarCollections(schemas);
  // What a calendar and its events name: an organization, a venue, boat classes and program groups.
  const calendarLinks: PermissionRuleInput[] = [
    ...readDirectory,
    { collection: "boat_classes", action: "read" },
    { collection: "program_groups", action: "read", fields: ["id", "name"] },
  ];
  // So a frozen Financial Plan can name who froze it (cyc-seattle/platform#138).
  const readUserNames = {
    collection: "directus_users",
    action: "read" as const,
    fields: ["id", "first_name", "last_name"],
  };
  const crew = crewCollections(schemas);
  const termFields = fieldsIn(schemas, "crew_terms");
  const readTermsWithoutPay = {
    collection: "crew_terms",
    action: "read" as const,
    fields: termFields.filter((field) => !CREW_PAY_FIELDS.includes(field)),
  };
  // Who holds which position, as the CRM showed program roles; not their pay or qualifications.
  const readPositionHolders: PermissionRuleInput[] = [
    { collection: "crew_members", action: "read", fields: ["id", "person_id"] },
    { collection: "crew_positions", action: "read" },
    readTermsWithoutPay,
  ];
  // An offering is named by its product, but the CRM has no need for a product's revenue account.
  const readProductNames: PermissionRuleInput = { collection: "products", action: "read", fields: ["id", "name"] };
  // A planner sees who holds a paid position, and the person in a salaried one, by name.
  const readCrewPay = [
    { collection: "crew_terms", action: "read" as const },
    { collection: "crew_members", action: "read" as const, fields: ["id", "person_id"] },
    { collection: "crew_positions", action: "read" as const, fields: ["id", "name"] },
    { collection: "people", action: "read" as const, fields: ["id", "first_name", "last_name"] },
  ];
  // Picking someone for Crew: never more of a person than their name, and an adult's email from `COMPANIONS`.
  const crewReads: PermissionRuleInput[] = [
    { collection: "people", action: "read", fields: ["id", "first_name", "last_name"] },
    { collection: "programs", action: "read", fields: ["id", "name"] },
    { collection: "program_areas", action: "read", fields: ["id", "name"] },
    { collection: "program_groups", action: "read", fields: ["id", "name", "website_slug"] },
    { collection: "race_teams", action: "read", fields: ["id", "program_group_id"] },
    // Where each crew member shows on the website.
    { collection: "website_crew", action: "read" },
    { collection: "website_crew_sections", action: "read", fields: ["id", "title", "sort"] },
    { collection: "qualifications", action: "read" },
    { collection: "qualification_covers", action: "read" },
    { collection: "staff_levels", action: "read", fields: ["id", "name", "archived_at"] },
  ];
  const websiteFolder = { folder: { _eq: WEBSITE_FOLDER } };
  const website = websiteCollections(schemas);
  const readWebsite = website.map((collection) => ({ collection, action: "read" as const }));
  const readWebsiteFiles: PermissionRuleInput = {
    collection: "directus_files",
    action: "read",
    permissions: websiteFolder,
    fields: WEBSITE_FILE_FIELDS,
  };
  return [
    {
      key: "crm-reader",
      name: "CRM Reader",
      icon: "person_search",
      description: "Sees people, their details, and Clubspot's events and registrations. No medical information.",
      rules: [
        ...withoutRed(
          collections.map((collection) => ({ collection, action: "read" as const })),
          schemas,
        ),
        ...readPositionHolders,
        readProductNames,
      ],
    },
    {
      key: "crm-writer",
      name: "CRM Writer",
      icon: "person_edit",
      description: "Changes people and their details. Clubspot's own records stay read-only. No medical information.",
      // Programs, offerings, their sessions and terms belong to the catalog, so only a Catalog Writer changes them.
      rules: [
        ...withoutRed(
          writerRules(
            collections,
            [...clubspotCollections(schemas), ...DERIVED_FROM_CLUBSPOT, "programs", "offerings", "sessions", "terms"],
            (collection) => fieldsIn(schemas, collection),
          ),
          schemas,
          // A trusted role, which an admin gives (cyc-seattle/platform#509): it reads sign-up answers, though not a discount.
          { clubspot_custom_field_responses: ["value"] },
        ),
        ...readPositionHolders,
        readProductNames,
      ],
    },
    {
      key: "medical-reader",
      name: "Medical Reader",
      icon: "medical_information",
      description: "Sees every sailor's medical information. Given with a CRM policy.",
      rules: [{ collection: MEDICAL, action: "read" }],
    },
    {
      key: "medical-writer",
      name: "Medical Writer",
      icon: "medical_services",
      description: "Changes every sailor's medical information. Given with a CRM policy.",
      rules: (["create", "read", "update", "delete"] as const).map((action) => ({ collection: MEDICAL, action })),
    },
    {
      key: "calendar-reader",
      name: "Calendar Reader",
      icon: "calendar_month",
      description:
        "Sees the calendars of regattas, holidays and school days off, and their events. Also the organizations, venues, boat classes and program groups they name.",
      rules: [...calendar.map((collection) => ({ collection, action: "read" as const })), ...calendarLinks],
    },
    {
      key: "calendar-writer",
      name: "Calendar Writer",
      icon: "event_available",
      description:
        "Changes the calendars of regattas, holidays and school days off, and their events. Sees the organizations, venues, boat classes and program groups they name.",
      rules: [
        ...calendar.flatMap((collection) =>
          (["create", "read", "update", "delete"] as const).map((action) => ({ collection, action })),
        ),
        ...calendarLinks,
      ],
    },
    {
      key: "catalog-reader",
      name: "Catalog Reader",
      icon: "menu_book",
      description:
        "Sees the catalog: products, program areas, revenue accounts, programs, and the rest. Also the organizations and venues.",
      rules: readCatalog,
    },
    {
      key: "catalog-writer",
      name: "Catalog Writer",
      icon: "edit_note",
      description:
        "Changes the catalog: products, program areas, revenue accounts, programs, and the rest. Sees the organizations and venues.",
      rules: [
        ...catalog.flatMap((collection) =>
          (ADMIN_CATALOG.includes(collection)
            ? (["read"] as const)
            : (["create", "read", "update", "delete"] as const)
          ).map((action) => {
            const syncOnly = SYNC_ONLY[collection];
            return syncOnly && (action === "create" || action === "update")
              ? { collection, action, fields: fieldsIn(schemas, collection).filter((f) => !syncOnly.includes(f)) }
              : { collection, action };
          }),
        ),
        ...readDirectory,
      ],
    },
    // Planners read wages and bonus rates with the rest of a plan: no field is hidden.
    {
      key: "plan-reader",
      name: "Plan Reader",
      icon: "event_note",
      description: "Sees every plan, wages and bonus rates included, the catalog, and users' names.",
      rules: [
        ...readCatalog,
        readUserNames,
        ...readCrewPay,
        ...plans.map((collection) => ({ collection, action: "read" as const })),
      ],
    },
    // The frozen-plans hook keeps a frozen Financial Plan from changing, for every user (docs/planning-schema.md).
    // Programs, within the Operations Plan's rules.
    {
      key: "plan-writer",
      name: "Plan Writer",
      icon: "edit_calendar",
      description:
        "Starts a draft Financial Plan, and changes any Program Plan in a draft. Sees every plan, the catalog, and users' names.",
      rules: [
        ...readCatalog,
        readUserNames,
        ...readCrewPay,
        ...plans.map((collection) => ({ collection, action: "read" as const })),
        // The hook copies a new draft's plans from its parent, and refuses a status other than draft.
        { collection: SETS, action: "create", fields: [...SET_FIELDS, "status"] },
        { collection: SETS, action: "update", fields: SET_FIELDS.filter((f) => f !== "id") },
        { collection: SETS, action: "delete", permissions: { status: { _eq: "draft" } } },
        { collection: PLANS, action: "update", fields: ["notes"], permissions: { kind: { _eq: "program_area" } } },
        ...rowsIn(plans, schemas)
          .filter((collection) => !OPERATIONS_ONLY.includes(collection))
          .flatMap((collection) =>
            (["create", "update", "delete"] as const).map((action) => ({
              collection,
              action,
              permissions: inPlan("program_area"),
            })),
          ),
      ],
    },
    // Given with Plan Writer: the rules, and which Financial Plan is in force.
    {
      key: "plan-admin",
      name: "Plan Admin",
      icon: "approval",
      description:
        "Changes the Operations Plan in a draft, freezes a Financial Plan, makes one active from a date, and archives one. Sees every plan, the catalog, and users' names.",
      rules: [
        ...readCatalog,
        readUserNames,
        ...readCrewPay,
        ...plans.map((collection) => ({ collection, action: "read" as const })),
        // Freezing writes the hook's stamps, which Directus checks after the hook adds them. The hook drops any sent.
        {
          collection: SETS,
          action: "update",
          fields: ["status", "effective_from", "archived_at", "frozen_by", "frozen_at"],
        },
        ...(["create", "update", "delete"] as const).map((action) => ({ collection: PLANS, action })),
        // And the actual Sync from plan writes back to a planned row, which whoever applies it, with Catalog Writer
        // too, writes (cyc-seattle/platform#430). Directus keeps one rule per collection and action, so such a
        // collection's update covers every plan, and the frozen-plans hook lets a Plan Admin who isn't a Plan Writer
        // change only the actual outside the Operations Plan.
        ...rowsIn(plans, schemas).flatMap((collection) =>
          (["create", "update", "delete"] as const).map((action) =>
            action === "update" && collection in WRITTEN_BACK
              ? { collection, action }
              : { collection, action, permissions: inPlan("operations") },
          ),
        ),
      ],
    },
    {
      key: "crew-reader",
      name: "Crew Reader",
      icon: "diversity_3",
      description: "Sees Crew: who holds which position, and their qualifications. Not their pay.",
      rules: [
        ...crew
          .filter((collection) => collection !== "crew_terms")
          .map((collection) => ({ collection, action: "read" as const })),
        readTermsWithoutPay,
        ...crewReads,
      ],
    },
    // A photo for the website goes in the Website folder, where anyone can see it.
    {
      key: "crew-writer",
      name: "Crew Writer",
      icon: "manage_accounts",
      description:
        "Changes Crew: crew members, positions, terms and pay, qualifications held, and what the website shows of each.",
      rules: [
        ...[...crew, "website_crew"].flatMap((collection) =>
          (["create", "read", "update", "delete"] as const).map((action) => ({ collection, action })),
        ),
        // A group's crew are picked on the group, so its Crew list is the one field of it they change.
        ...crewReads
          .filter((rule) => rule.collection !== "website_crew")
          .map((rule) =>
            rule.collection === "program_groups"
              ? { ...rule, fields: ["id", "name", "website_slug", "website_crew"] }
              : rule,
          ),
        { collection: "program_groups", action: "update", fields: ["website_crew"] },
        { collection: "directus_files", action: "create", permissions: websiteFolder },
        { collection: "directus_files", action: "read", permissions: websiteFolder, fields: WEBSITE_FILE_FIELDS },
        { collection: "directus_files", action: "update", permissions: websiteFolder },
      ],
    },
    {
      key: "website-reader",
      name: "Website Reader",
      icon: "language",
      description: "Sees the public website's content and pictures, and its visitors and problems on Sail Team.",
      rules: [...readWebsite, readWebsiteFiles],
    },
    // A program's or group's page is the catalog's, so a Catalog Writer changes it, and who's on a crew list is Crew's.
    {
      key: "website-writer",
      name: "Website Writer",
      icon: "edit_document",
      description:
        "Changes the public website's pages, questions, policies, sponsors, menu and pictures, but not a program's or program group's page. Sees its visitors and problems on Sail Team.",
      rules: [
        ...readWebsite,
        ...website
          .filter((collection) => !WEBSITE_ELSEWHERE.includes(collection))
          .flatMap((collection) => (["create", "update", "delete"] as const).map((action) => ({ collection, action }))),
        readWebsiteFiles,
        { collection: "directus_files", action: "create", permissions: websiteFolder },
        { collection: "directus_files", action: "update", permissions: websiteFolder },
      ],
    },
    {
      key: "link-writer",
      name: "Link Writer",
      icon: "add_link",
      description: "Changes the links on Sail Team's Links page.",
      rules: (["create", "read", "update", "delete"] as const).map((action) =>
        action === "create" || action === "update"
          ? {
              collection: "links",
              action,
              fields: fieldsIn(schemas, "links").filter((field) => !LINK_PREVIEW_FIELDS.includes(field)),
            }
          : { collection: "links", action },
      ),
    },
    {
      key: "announcement-writer",
      name: "Announcement Writer",
      icon: "campaign",
      description: "Changes the announcements on Sail Team's home page.",
      rules: (["create", "read", "update", "delete"] as const).map((action) => ({
        collection: "announcements",
        action,
      })),
    },
    ...SIGN_IN_POLICIES,
  ];
}

/** The Secret the `authentik` stack writes for the group-policies hook, and where Directus mounts it. */
export const AUTHENTIK_ACCESS_SECRET = "directus-authentik-access";
export const AUTHENTIK_ACCESS_DIR = "/directus/authentik-access";

/**
 * The policies that let their holders sign in to another app, and allow nothing in Directus. The
 * group-policies hook keeps an Authentik group of each one's name equal to its holders, and the app
 * lets in only that group.
 */
export const SIGN_IN_POLICIES: PolicyData[] = [
  {
    key: "freescout-agent",
    name: "FreeScout Agent",
    icon: "support_agent",
    description: "Signs in to FreeScout, the shared inbox, to answer the mailboxes they're put on there.",
    rules: [],
  },
  {
    key: "listmonk-write",
    name: "Listmonk Write",
    icon: "edit_note",
    description: "Signs in to Listmonk to write and test newsletters, and manage its subscribers. Can't send.",
    rules: [],
  },
  {
    key: "listmonk-send",
    name: "Listmonk Send",
    icon: "send",
    description: "Signs in to Listmonk to write, test and send newsletters, and manage its subscribers.",
    rules: [],
  },
];

/**
 * Crew's own rules, beside the Community policies it also has: every roster, everyone's contact
 * details and medical information, and the catalog's money. Not Clubspot's sign-up answers or payments.
 */
export const crewRules: PermissionRuleInput[] = [
  ...[
    "clubspot_sessions",
    "clubspot_registration_entries",
    "people",
    "contacts",
    "contact_points",
    "households",
    MEDICAL,
    "programs",
    "clubspot_camps",
    "clubspot_classes",
    "offerings",
    "sessions",
    "terms",
    ...DERIVED_FROM_CLUBSPOT,
  ].map((collection) => ({
    collection,
    action: "read" as const,
  })),
  { collection: "products", action: "read" },
  { collection: "program_areas", action: "read" },
  { collection: "program_groups", action: "read" },
  { collection: "race_teams", action: "read" },
  { collection: "accounts", action: "read" },
  { collection: "form_990_lines", action: "read" },
  { collection: "google_groups", action: "read" },
];

/** One read rule as the query guard sees it: which fields, and whether it limits rows. */
export interface GuardRule {
  fields: string[] | "*";
  filtered: boolean;
}

export interface QueryGuardConfig {
  /** Per policy name, per collection, its read rules. */
  policies: Record<string, Record<string, GuardRule[]>>;
}

/** What ./community-query-guard.cjs needs to reject a query that probes a hidden field. */
export function queryGuardConfig(policies: Pick<PolicyData, "name" | "rules">[]): QueryGuardConfig {
  const config: QueryGuardConfig = { policies: {} };
  for (const { name, rules } of policies) {
    const reads: Record<string, GuardRule[]> = {};
    for (const rule of rules.filter(({ action }) => action === "read")) {
      const fields = rule.fields === undefined || rule.fields.includes("*") ? "*" : [...rule.fields].sort();
      const filtered = rule.permissions !== undefined && Object.keys(rule.permissions).length > 0;
      (reads[rule.collection] ??= []).push({ fields, filtered });
    }
    config.policies[name] = reads;
  }
  return config;
}

export interface GroupPoliciesConfig {
  /** The policies a group may give, by name. */
  grantable: string[];
  /** The policies the hook gives with each of those, by name. */
  companions: Record<string, string[]>;
  /** The roles whose users the hook manages, by name. */
  roles: string[];
  /** The roles the hook moves a user between, as they join and leave a team. */
  community: string;
  team: string;
  /** How many months after their last team offering ends someone stays on the team. */
  teamMonths: number;
  /** The sign-in policies, by name, each also the name of the Authentik group it fills. */
  signIn: string[];
  /** Where Directus mounts the `url` and `token` the hook reaches Authentik with. */
  authentikDir: string;
}

/** What ./group-policies.cjs needs. */
export function groupPoliciesConfig(policies: PolicyData[]): GroupPoliciesConfig {
  return {
    grantable: policies.map(({ name }) => name).sort(),
    companions: COMPANIONS,
    roles: [...ROLES],
    community: "Community",
    team: "Team",
    teamMonths: TEAM_MONTHS,
    signIn: SIGN_IN_POLICIES.map(({ name }) => name).sort(),
    authentikDir: AUTHENTIK_ACCESS_DIR,
  };
}

export interface FrozenPlansConfig {
  /** The collections whose rows belong to one plan. */
  rows: string[];
  /** The collections that hold a Financial Plan's results, which only the hook writes. */
  results: string[];
  /** The engine version the hook calculates results with, which it records with each Financial Plan's results. */
  platformVersion: string;
  /** Each table's decimal fields, which the database returns as strings and the engine needs as numbers. */
  decimals: Record<string, string[]>;
  /** Each of those collections' links to another one's rows, by field, which must be in the same plan. */
  links: Record<string, Record<string, string>>;
  /** Whether the first admin account may delete a frozen Financial Plan, so the CI stack's tests can clean up. */
  deletable: boolean;
}

/** What ./frozen-plans.cjs needs. */
export function frozenPlansConfig(
  schemas: LoadedSchema[],
  deletable: boolean,
  platformVersion: string,
): FrozenPlansConfig {
  const rows = rowsIn(planCollections(schemas), schemas);
  const relations = schemas.flatMap(
    ({ schema }) =>
      (schema as { relations?: { collection: string; field: string; related_collection: string | null }[] })
        .relations ?? [],
  );
  const links: Record<string, Record<string, string>> = {};
  for (const { collection, field, related_collection: related } of relations) {
    if (rows.includes(collection) && related !== null && rows.includes(related)) {
      (links[collection] ??= {})[field] = related;
    }
  }
  const decimals: Record<string, string[]> = {};
  for (const { schema } of schemas) {
    for (const { collection, field, type } of (
      schema as { fields?: { collection: string; field: string; type: string }[] }
    ).fields ?? []) {
      if (type === "decimal") (decimals[collection] ??= []).push(field);
    }
  }
  return {
    rows,
    results: planCollections(schemas).filter(isResultCollection),
    links,
    deletable,
    platformVersion,
    decimals,
  };
}

export interface WebsitePublishConfig {
  /** The collections whose writes publish the site. */
  collections: string[];
  /** Collections the site reads only some fields of, which publish it when a row comes or goes, or one of these fields changes. */
  watched: Record<string, string[]>;
  /** The files folder whose writes publish it too. */
  folder: string;
  /** The workflow to start: its repository, file, and branch. */
  repository: string;
  workflow: string;
  ref: string;
  /** The GitHub App the hook signs in as, by App ID or client ID. Without it, the hook does nothing. */
  appId?: string;
}

/** What ./website-publish.cjs needs. */
export function websitePublishConfig(schemas: LoadedSchema[], appId?: string): WebsitePublishConfig {
  return {
    collections: [
      ...websiteCollections(schemas).filter((collection) => collection !== WEBSITE_ADDRESSES),
      ...WEBSITE_CREW_COLLECTIONS,
    ],
    watched: Object.fromEntries(
      [...WEBSITE_CATALOG_READS, ...WEBSITE_CALENDAR_READS].map(({ collection, fields, watch }) => [
        collection,
        [...fields, ...watch],
      ]),
    ),
    folder: WEBSITE_FOLDER,
    repository: "cyc-seattle/csc-website",
    workflow: "publish.yml",
    ref: "main",
    ...(appId !== undefined && { appId }),
  };
}
