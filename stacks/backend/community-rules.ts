import type { PermissionAction } from "../../src/directus/client.ts";

// Plain data (no `@pulumi/*` import) describing the Community and Team roles' policies
// (cyc-seattle/workplace#6 decisions 26-29). `./index.ts` turns each policy into a `DirectusPolicy`
// plus its `DirectusPermissionRule` rows, and features/crm.feature checks them. They match the
// signed-in user by the login the group-policies hook links to their person, not by email.

type Filter = Record<string, unknown>;

/** A null date of birth fails `_lte`, so an unknown birthdate counts as a minor with no special
 * case. */
export const ADULT: Filter = { date_of_birth: { _lte: "$NOW(-18 years)" } };

/** Guardians usually have a null date of birth, so `ADULT` alone would lock them out; this only
 * rules out a contact who is *known* to be a minor. */
const NOT_KNOWN_MINOR: Filter = { _or: [{ date_of_birth: { _null: true } }, ADULT] };

export interface CommunityRuleFields {
  collection: string;
  action: PermissionAction;
  /** Omit for unrestricted access to the allowed fields, for a row with nothing sensitive in them. */
  permissions?: Filter;
  /** `["*"]` for every field. */
  fields: string[];
}

export interface CommunityPolicyData {
  /** Derives this policy's Pulumi resource names. */
  key: string;
  name: string;
  icon: string;
  description: string;
  rules: CommunityRuleFields[];
  /** Given to Public too: anyone reads it, signed in or not. */
  isPublic?: boolean;
}

/** The signed-in user's own `people` row: the person their login is linked to. A person can have several logins.
 * Directus turns `_eq` on a login with no person into `IS NULL`, which a relation's LEFT JOIN matches on
 * every row with nothing to join, such as everyone with no household, so `_nnull` makes it match no one. */
const MY_LOGIN: Filter = { _and: [{ id: { _eq: "$CURRENT_USER.person_id" } }, { id: { _nnull: true } }] };

/** A `contacts` row naming the signed-in user as a guardian. */
const MY_CHILD_LINK: Filter = { _and: [{ relationship_type: { _eq: "guardian" } }, { contact_id: MY_LOGIN }] };

/** The signed-in user and their children. */
const MY_FAMILY: Filter = { _or: [MY_LOGIN, { my_contacts: MY_CHILD_LINK }] };

/** Everyone in the signed-in user's household. */
const MY_HOUSEHOLD: Filter = { household_id: { members: MY_LOGIN } };

/** The signed-in user, if they're an adult. Parents' dates of birth are seldom on file, so a parent
 * with none counts too; a sailor with none counts as a child. A teen with none who's listed as a
 * sibling's guardian counts as an adult: ruling them out needs `_none`, which Directus refuses in a
 * permission rule. */
const ME_AS_ADULT: Filter = {
  _and: [
    MY_LOGIN,
    {
      _or: [
        ADULT,
        { _and: [{ date_of_birth: { _null: true } }, { contact_for: { relationship_type: { _eq: "guardian" } } }] },
      ],
    },
  ],
};

/** How long after their last team offering ends someone stays on the team. The group-policies hook
 * uses the same window, so the Team role and the rosters agree. */
export const TEAM_MONTHS = 12;

/** A `programs` row on a race team: its group has a row in `race_teams`. */
const TEAM_PROGRAM: Filter = { program_group_id: { race_teams: { id: { _nnull: true } } } };

/** A `registrations` row that puts its person on a team: confirmed, in a team's offering that ended
 * less than `TEAM_MONTHS` ago, or hasn't ended. */
export const TEAM_REGISTRATION: Filter = {
  _and: [
    { status: { _eq: "confirmed" } },
    { offering_id: { product_id: { programs: TEAM_PROGRAM } } },
    { offering_id: { session_id: { ends_on: { _gte: `$NOW(-${TEAM_MONTHS} months)` } } } },
  ],
};

/** Someone signed up for a team. */
const TEAM_SAILOR: Filter = { registrations: TEAM_REGISTRATION };

/** A `contacts` row naming the guardian of someone signed up for a team. */
const TEAM_GUARDIAN_LINK: Filter = { _and: [{ relationship_type: { _eq: "guardian" } }, { subject_id: TEAM_SAILOR }] };

/** Everyone on a team: the sailors, and their parents with them. */
const ON_A_TEAM: Filter = { _or: [TEAM_SAILOR, { contact_for: TEAM_GUARDIAN_LINK }] };

/** An adult on a team whose household chose to share. A minor never shares their own email or phone. */
const SHARES_WITH_TEAMS: Filter = {
  _and: [
    { household_id: { share_contact: { _eq: true } } },
    { _or: [{ _and: [TEAM_SAILOR, ADULT] }, { _and: [{ contact_for: TEAM_GUARDIAN_LINK }, NOT_KNOWN_MINOR] }] },
  ],
};

/** A team's offering, inside the window. */
const TEAM_OFFERING: Filter = {
  _and: [
    { product_id: { programs: TEAM_PROGRAM } },
    { session_id: { ends_on: { _gte: `$NOW(-${TEAM_MONTHS} months)` } } },
  ],
};

/** A calendar that isn't archived. Calendars are public (cyc-seattle/platform#124). */
const KEPT_CALENDAR: Filter = { archived_at: { _null: true } };

/** What anyone, and the website build, reads of an event. Not its feed's ID for it. */
export const EVENT_FIELDS = [
  "id",
  "calendar_id",
  "name",
  "starts_on",
  "ends_on",
  "start_time",
  "end_time",
  "venue_id",
  "event_url",
  "registration_url",
  "notice_of_race_url",
  "note",
  "archived_at",
  "boat_classes",
];

/** Community's rules. Team and Crew have them too. */
export const familyPolicies: CommunityPolicyData[] = [
  {
    key: "own-family",
    name: "Community: own family",
    icon: "family_restroom",
    description:
      "Their own household and family: the people in their household and their details, their children's sign-ups " +
      "and medical information. Anyone in a household changes each person's display name, phone, and school, and " +
      "an adult changes whether it shares its email and phones. See docs/access.md.",
    rules: [
      {
        collection: "people",
        action: "read",
        // One rule, so every field reads the same on every row and the guard has nothing to hide from Community.
        fields: [
          "id",
          "first_name",
          "last_name",
          "display_name",
          "email",
          "phone",
          "school_id",
          "school",
          "date_of_birth",
          "household_id",
          "share_contact",
        ],
        permissions: { _or: [MY_FAMILY, MY_HOUSEHOLD] },
      },
      // Not email: it links a login to a person (docs/access.md), so changing it could hand one to someone else.
      {
        collection: "people",
        action: "update",
        fields: ["display_name", "phone", "school_id", "school"],
        permissions: MY_HOUSEHOLD,
      },
      {
        collection: "households",
        action: "read",
        fields: ["id", "share_contact", "members"],
        permissions: { members: MY_LOGIN },
      },
      { collection: "households", action: "update", fields: ["share_contact"], permissions: { members: ME_AS_ADULT } },
      {
        collection: "contacts",
        action: "read",
        fields: ["id", "subject_id", "contact_id", "relationship_type", "contact_order"],
        permissions: {
          _or: [MY_CHILD_LINK, { _and: [{ relationship_type: { _eq: "guardian" } }, { subject_id: MY_HOUSEHOLD }] }],
        },
      },
      {
        collection: "registrations",
        action: "read",
        fields: ["id", "person_id", "offering_id", "status"],
        permissions: { person_id: MY_FAMILY },
      },
      {
        collection: "offerings",
        action: "read",
        fields: ["id", "product_id", "session_id"],
        permissions: { registrations: { person_id: MY_FAMILY } },
      },
      // Every session's name and dates, which the website shows anyway, so a family's offerings sort by them.
      { collection: "sessions", action: "read", fields: ["id", "name", "starts_on", "ends_on"] },
      // A query filter reads `$CURRENT_USER.person_id` with the user's own access, so a page can find their person.
      {
        collection: "directus_users",
        action: "read",
        fields: ["id", "person_id"],
        permissions: { id: { _eq: "$CURRENT_USER" } },
      },
      // A program's name isn't private, and a page shows it beside each sign-up, found by its offering's product.
      { collection: "programs", action: "read", fields: ["id", "name", "product_id"] },
      // Nor is a product's, which names an offering.
      { collection: "products", action: "read", fields: ["id", "name"] },
      // Anyone who signs in can see the program areas, but not the revenue accounts they book to.
      { collection: "program_areas", action: "read", fields: ["id", "name"] },
      // The list a family picks a school from.
      { collection: "schools", action: "read", fields: ["id", "name"] },
      { collection: "medical_profiles", action: "read", fields: ["*"], permissions: { person_id: MY_FAMILY } },
    ],
  },
  // Public too, so anyone can read it signed in or not. The roles have it as well, in case Directus doesn't give
  // the Public policies to a signed-in user.
  {
    key: "calendars",
    name: "Public: calendars",
    isPublic: true,
    icon: "calendar_month",
    description:
      "Every calendar that isn't archived, such as regional regattas and school days off, and its events. Anyone can read it, signed in or not. See docs/access.md.",
    rules: [
      {
        collection: "calendars",
        action: "read",
        fields: ["id", "name", "color", "organization_id", "program_groups", "events"],
        permissions: KEPT_CALENDAR,
      },
      {
        collection: "calendar_program_groups",
        action: "read",
        fields: ["id", "calendar_id", "program_group_id"],
        permissions: { calendar_id: KEPT_CALENDAR },
      },
      {
        collection: "events",
        action: "read",
        fields: EVENT_FIELDS,
        permissions: { calendar_id: KEPT_CALENDAR },
      },
      {
        collection: "event_boat_classes",
        action: "read",
        fields: ["id", "event_id", "boat_class_id"],
        permissions: { event_id: { calendar_id: KEPT_CALENDAR } },
      },
      { collection: "boat_classes", action: "read", fields: ["id", "name"] },
      { collection: "venues", action: "read", fields: ["id", "name", "address"] },
      { collection: "organizations", action: "read", fields: ["id", "name"] },
    ],
  },
];

/** A Crew term on a race team, such as a coach's or a Parent Coordinator's, that's current today. Directus compares a
 * date with $NOW's date, in UTC, so a term is current all of its last day. */
const CURRENT_TEAM_TERM: Filter = {
  _and: [
    { race_team_id: { _nnull: true } },
    { _or: [{ starts_on: { _null: true } }, { starts_on: { _lte: "$NOW" } }] },
    { _or: [{ ends_on: { _null: true } }, { ends_on: { _gte: "$NOW" } }] },
  ],
};

/** Team's own rules, beside Community's. */
export const teamPolicies: CommunityPolicyData[] = [
  {
    key: "names",
    name: "Team: names",
    icon: "groups",
    description:
      "Everyone on every team by name, which parent belongs to which sailor, and the teams' rosters. See docs/access.md.",
    rules: [
      { collection: "people", action: "read", fields: ["id", "first_name", "last_name"], permissions: ON_A_TEAM },
      {
        collection: "contacts",
        action: "read",
        fields: ["id", "subject_id", "contact_id", "relationship_type", "contact_order"],
        permissions: TEAM_GUARDIAN_LINK,
      },
      {
        collection: "programs",
        action: "read",
        fields: ["id", "name", "product_id", "program_group_id"],
        permissions: TEAM_PROGRAM,
      },
      {
        collection: "program_groups",
        action: "read",
        fields: ["id", "name", "kind", "parent_id", "sort", "archived_at", "race_teams"],
        permissions: { race_teams: { id: { _nnull: true } } },
      },
      { collection: "race_teams", action: "read", fields: ["id", "program_group_id", "google_group_id"] },
      // A team's program area is its product's, and the rosters group teams by it.
      {
        collection: "products",
        action: "read",
        fields: ["id", "program_area_id"],
        permissions: { programs: TEAM_PROGRAM },
      },
      {
        collection: "google_groups",
        action: "read",
        fields: ["id", "name", "email"],
        permissions: { race_teams: { id: { _nnull: true } } },
      },
      {
        collection: "offerings",
        action: "read",
        fields: ["id", "product_id", "session_id"],
        permissions: TEAM_OFFERING,
      },

      {
        collection: "registrations",
        action: "read",
        fields: ["id", "person_id", "offering_id", "status"],
        permissions: TEAM_REGISTRATION,
      },
    ],
  },
  {
    key: "crew",
    name: "Team: crew",
    icon: "sports",
    description:
      "Each race team's current coaches and Parent Coordinators: their position and name, and nothing else of Crew. " +
      "See docs/access.md.",
    rules: [
      {
        collection: "crew_terms",
        action: "read",
        fields: ["id", "crew_member_id", "position_id", "race_team_id", "starts_on", "ends_on"],
        permissions: CURRENT_TEAM_TERM,
      },
      {
        collection: "crew_members",
        action: "read",
        fields: ["id", "person_id"],
        permissions: { terms: CURRENT_TEAM_TERM },
      },
      { collection: "crew_positions", action: "read", fields: ["id", "name"] },
      {
        collection: "people",
        action: "read",
        fields: ["id", "first_name", "last_name"],
        permissions: { crew_members: { terms: CURRENT_TEAM_TERM } },
      },
    ],
  },
  {
    key: "contacts",
    name: "Team: contacts",
    icon: "contact_mail",
    description: "The email and phone of each adult on a team who chose to share. See docs/access.md.",
    rules: [
      {
        collection: "people",
        action: "read",
        fields: ["id", "first_name", "last_name", "email", "phone"],
        permissions: SHARES_WITH_TEAMS,
      },
    ],
  },
  {
    key: "schools",
    name: "Team: schools",
    icon: "school",
    description: "The school of each sailor on a team, but not their parents'. See docs/access.md.",
    rules: [
      // Names too, which the names rule already shows them, so the query guard still lets a filter on a name through.
      {
        collection: "people",
        action: "read",
        fields: ["id", "first_name", "last_name", "school_id", "school"],
        permissions: TEAM_SAILOR,
      },
    ],
  },
];
