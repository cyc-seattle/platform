import { PLAN_ROWS, type Row } from "./rows.ts";

// The records a step names, in the features' own words, and the collections each covers. They're
// the tests' own lists, not the stack's, so a mistake in a policy isn't copied into the test that
// should catch it.

/** One collection a step works on, and the keys in `row` of the run's rows it checks there. */
export interface Target {
  collection: string;
  rows: string[];
  /** Fields a new row takes, so it lands where the step means, such as in a frozen plan. */
  fixed?: () => Row;
  /** The fields a read asks for, where the step means only some of them. */
  fields?: string;
}

const plain = (...collections: string[]): Target[] =>
  collections.map((collection) => ({ collection, rows: [collection] }));

// A plan, and docs/planning-schema.md's collections that hold rows in one.
const IN_PLANS = ["plans", ...PLAN_ROWS];

const inFinancialPlans = (...names: string[]): Target[] =>
  IN_PLANS.map((collection) => ({ collection, rows: names.map((name) => `${collection}@${name}`) }));

// Clubspot's events and registrations, as clubspot.feature defines them. Camps are Clubspot's
// container for a program's sessions.
const SESSIONS_CLASSES_AND_REGISTRATIONS = plain(
  "clubspot_camps",
  "clubspot_sessions",
  "clubspot_classes",
  "clubspot_session_classes",
  "clubspot_entry_caps",
  "clubspot_custom_field_definitions",
  "clubspot_custom_field_responses",
  "clubspot_participants",
  "clubspot_registrations",
  "clubspot_registration_entries",
  "clubspot_registration_billing",
);

const CREW_AND_GROUPS = plain("crew_members", "google_group_memberships");

const sets: Record<string, Target[]> = {
  // A person's details, as crm.feature defines them. Medical information is granted apart.
  // A new parent link, which a CRM policy sees whoever the sailor is, unlike a child's emergency contact.
  "people and their details": [
    ...plain("people"),
    { collection: "contacts", rows: ["contacts"], fixed: () => ({ relationship_type: "guardian" }) },
    ...plain("contact_points"),
  ],
  "medical information": plain("medical_profiles"),
  "the medical answers on sailors' Clubspot sign-up forms": [
    {
      collection: "clubspot_participants",
      rows: ["clubspot_participants"],
      fields:
        "id,medical_conditions,medical_allergies,medical_medications,medical_last_tetanus,medical_physician_name,medical_physician_phone,medical_weight",
    },
  ],
  "sailors' answers to the sign-up questions": [
    { collection: "clubspot_custom_field_responses", rows: ["clubspot_custom_field_responses"], fields: "id,value" },
  ],
  "registrations' discounts": [
    { collection: "clubspot_registration_billing", rows: ["clubspot_registration_billing"], fields: "id,discount" },
  ],
  "the list of schools": plain("schools"),
  "the rosters": plain(
    "programs",
    "clubspot_camps",
    "clubspot_sessions",
    "clubspot_classes",
    "clubspot_registration_entries",
    "people",
  ),
  "sailors' parents and emergency contacts": plain("contacts"),
  "extra emails or phone numbers": plain("contact_points"),
  registrations: plain("clubspot_participants", "clubspot_registrations", "clubspot_registration_billing"),
  payments: plain("clubspot_registration_billing"),
  "sign-up answers": plain("clubspot_custom_field_responses"),
  "Clubspot's events and registrations": SESSIONS_CLASSES_AND_REGISTRATIONS,
  "sessions, classes, and registrations": SESSIONS_CLASSES_AND_REGISTRATIONS,
  "offerings and the registrations in them": plain("offerings", "registrations"),
  "the registrations in offerings": plain("registrations"),
  offerings: plain("offerings"),
  "sessions, classes, or registrations": plain(
    "clubspot_camps",
    "clubspot_sessions",
    "clubspot_classes",
    "clubspot_participants",
    "clubspot_registrations",
    "clubspot_registration_entries",
  ),
  "which classes a session offers": plain("clubspot_session_classes"),
  "a registration's payments": plain("clubspot_registration_billing"),
  "people, their details, and their medical information": plain(
    "people",
    "contacts",
    "contact_points",
    "medical_profiles",
  ),
  "people's places on Crew and which Google groups they're in": CREW_AND_GROUPS,
  "people's places on Crew or which Google groups they're in": CREW_AND_GROUPS,
  "its notes": plain("sync_tasks", "audit_findings"),
  "its run logs": plain("sync_runs"),
  "which sign-up answers get copied": plain("clubspot_promoted_fields"),
  "what it uses to fill groups": plain(
    "programs",
    "clubspot_camps",
    "clubspot_classes",
    "people",
    "contacts",
    "clubspot_registrations",
    "clubspot_registration_entries",
  ),
  "the Google groups": plain("google_groups"),
  "whom it added to each Google group": plain("google_group_memberships"),
  "what each group gives": plain("group_policies"),
  programs: plain("programs"),
  "programs' details": plain("programs"),
  "the catalog": plain(
    "products",
    "program_areas",
    "accounts",
    "qualifications",
    "qualification_covers",
    "boat_classes",
    "programs",
    "offerings",
    "offering_schedule",
    "activities",
    "activity_blocks",
    "sessions",
    "staff_roles",
    "staff_levels",
  ),
  // The catalog but what's on sale and the boat classes' names, which the website build sees.
  "the rest of the catalog": [
    ...plain(
      "products",
      "program_areas",
      "accounts",
      "qualifications",
      "qualification_covers",
      "staff_roles",
      "staff_levels",
    ),
    { collection: "boat_classes", rows: ["boat_classes"], fields: "id,max_capacity" },
  ],
  products: plain("products"),
  "products' names": [{ collection: "products", rows: ["products"], fields: "id,name" }],
  "the rest of the products": [
    { collection: "products", rows: ["products"], fields: "id,kind,program_area_id,revenue_account_id" },
  ],
  "program areas": plain("program_areas"),
  "revenue accounts": plain("accounts"),
  // The directory, as directory.feature defines it.
  "the directory": plain("organizations", "venues"),
  // Everything calendar.feature calls the calendars, with the lists that link them.
  "the calendars": plain("calendars", "events", "event_boat_classes", "calendar_program_groups"),
  "boat classes": plain("boat_classes"),
  "program groups": plain("program_groups"),
  "program groups' names": [{ collection: "program_groups", rows: ["program_groups"], fields: "id,name" }],
  // CSC's boats and equipment, as assets.feature defines them.
  "the asset list": plain("assets", "boats"),
  // As sail-team.feature defines them.
  "Sail Team's links": plain("links"),
  "Sail Team's announcements": plain("announcements"),
  plans: [...plain("financial_plans"), ...inFinancialPlans("draft", "frozen")],
  groups: plain("groups", "group_members", "group_policies"),
  // As crew.feature defines it.
  Crew: plain("crew_members", "crew_positions", "crew_terms", "crew_qualifications", "crew_position_qualifications"),
  "crew members": plain("crew_members"),
  "who holds which position": plain("crew_members", "crew_positions", "crew_terms"),
  "qualifications held": plain("crew_qualifications"),
  // As crew.feature defines it: who's on each list on Our Crew and each group's page.
  "where crew show on the website": plain("website_crew"),
  // What a Website Writer changes, but for the settings, one row that every scenario shares.
  "the website's pages, policies and sponsors": plain("website_pages", "website_policies", "website_sponsors"),
  // Everything website.feature calls the website, with the lists that link its parts.
  "the website": plain(
    "website_settings",
    "website_pages",
    "website_page_sections",
    "website_pages_faq_topics",
    "website_crew_sections",
    "website_crew",
    "website_program_gallery",
    "website_program_faq_topics",
    "website_program_group_gallery",
    "website_program_group_faq_topics",
    "website_faq_topics",
    "website_faqs",
    "website_policies",
    "website_policy_versions",
    "website_sponsor_levels",
    "website_sponsors",
  ),
};

/** The names a step's `{records}` may take. */
export const recordNames = Object.keys(sets);

export function targets(records: string): Target[] {
  const found = sets[records];
  if (!found) {
    throw new Error(`No records named "${records}".`);
  }
  return found;
}
