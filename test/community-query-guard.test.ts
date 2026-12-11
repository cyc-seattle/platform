import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { describe, it, expect } from "vitest";
import { discoverSchemaFiles, mergeSchemas } from "../src/directus/client.ts";
import { effectiveAccess, violation } from "../stacks/backend/community-query-guard.cjs";
import { familyPolicies, teamPolicies } from "../stacks/backend/community-rules.ts";
import { companionPolicies, crewRules, groupPolicies, queryGuardConfig } from "../stacks/backend/policies.ts";

interface Snapshot {
  fields: { collection: string; field: string; type: string }[];
  relations: {
    collection: string;
    field: string;
    related_collection: string | null;
    meta?: { one_field?: string | null };
  }[];
}

const schemas = discoverSchemaFiles(path.join(import.meta.dirname, "../schemas")).map(({ name, path: file }) => ({
  name,
  schema: yaml.load(fs.readFileSync(file, "utf8")),
}));
const schema = mergeSchemas(schemas) as Snapshot;
const fieldsOf = (collection: string) =>
  schema.fields.filter((field) => field.collection === collection && field.type !== "alias").map(({ field }) => field);

const config = queryGuardConfig([
  ...familyPolicies,
  ...teamPolicies,
  { name: "Crew", rules: crewRules },
  ...groupPolicies(schemas),
  ...companionPolicies(schemas),
]);
const COMMUNITY = ["Community", ...familyPolicies.map(({ name }) => name)];
const CREW = ["Crew", ...familyPolicies.map(({ name }) => name)];
const TEAM = ["Team", ...[...familyPolicies, ...teamPolicies].map(({ name }) => name)];

function accessOf(names: string[]) {
  const access = effectiveAccess(config, names, fieldsOf);
  if (access === undefined) throw new Error(`${names.join(", ")} has no row-filtered rule.`);
  return access;
}

const team = accessOf(TEAM);
const check = (collection: string, query: Record<string, unknown>, access = team) =>
  violation(access, schema.relations, collection, query);

describe("effectiveAccess", () => {
  it("restricts nothing for Community, whose one rule per collection gives the same fields on every row", () => {
    expect(accessOf(COMMUNITY)).toEqual({
      restricted: {},
      open: ["boat_classes", "organizations", "products", "program_areas", "programs", "schools", "sessions", "venues"],
    });
  });

  it("restricts the fields some Team read rule withholds", () => {
    expect(team.restricted).toEqual({
      people: [
        "date_of_birth",
        "display_name",
        "email",
        "household_id",
        "phone",
        "school",
        "school_id",
        "share_contact",
      ],
      products: ["program_area_id"],
      programs: ["program_group_id"],
    });
    // Community reads every product and program, if not every field of them.
    expect(team.open).toEqual([
      "boat_classes",
      "crew_positions",
      "organizations",
      "products",
      "program_areas",
      "programs",
      "race_teams",
      "schools",
      "sessions",
      "venues",
    ]);
  });

  it("checks nothing for a user whose rules never limit rows", () => {
    expect(effectiveAccess(config, ["Medical Writer", "Calendar Reader"], fieldsOf)).toBeUndefined();
  });

  it("restricts a child's private details for a CRM user, but still opens the collections it reads every row of", () => {
    const crm = accessOf([...COMMUNITY, "CRM Reader", "CRM Reader: adults"]);
    expect(crm.restricted["people"]).toEqual([
      "city",
      "date_of_birth",
      "email",
      "phone",
      "postal_code",
      "state",
      "street",
    ]);
    expect(crm.restricted["contact_points"]).toEqual(["normalized", "value"]);
    expect(crm.open).toEqual(expect.arrayContaining(["people", "contact_points", "google_group_memberships"]));
    // Its contacts it reads only in part, so a filter can't join through them.
    expect(crm.open).not.toContain("contacts");
    // Every rule shows a link's id and order, so a lookup by id and the default view's sort pass.
    expect(crm.restricted["contacts"]).toEqual(["relationship_detail"]);
    expect(check("contacts", { filter: { id: { _eq: "x" } }, sort: ["contact_order"] }, crm)).toBeUndefined();
    expect(check("contact_points", { sort: ["person_id.last_name", "kind"] }, crm)).toBeUndefined();
    expect(check("google_group_memberships", { sort: ["group_id.email", "person_id.last_name"] }, crm)).toBeUndefined();
    expect(check("people", { filter: { contact_point_links: { value: { _eq: "x" } } } }, crm)).toBe(
      "contact_points.value",
    );
    expect(check("people", { group: ["date_of_birth"], aggregate: { count: ["*"] } }, crm)).toBe(
      "people.date_of_birth",
    );
    expect(check("people", { filter: { my_contacts: { relationship_type: { _eq: "x" } } } }, crm)).toBe(
      "the relation people.my_contacts",
    );
  });

  it("opens a collection someone reads whole, whatever else they hold", () => {
    const crew = accessOf(CREW);
    expect(crew.open).toEqual(expect.arrayContaining(["people", "clubspot_registration_entries"]));
    expect(crew.restricted["people"]).toBeUndefined();
  });
});

describe("the query guard", () => {
  // sail-team's roster page filters only on ids, statuses, and dates.
  it("passes the roster page's requests", () => {
    const ids = { _in: ["a", "b"] };
    expect(check("offerings", { filter: { session_id: { ends_on: { _gte: "2026-01-01" } } } })).toBeUndefined();
    expect(check("programs", { filter: { _and: [{ id: ids }, {}] } })).toBeUndefined();
    expect(
      check("registrations", { filter: { _and: [{ offering_id: ids }, { status: { _eq: "confirmed" } }] } }),
    ).toBeUndefined();
    expect(
      check("contacts", { filter: { _and: [{ subject_id: ids }, { relationship_type: { _eq: "guardian" } }] } }),
    ).toBeUndefined();
    expect(check("people", { filter: { _and: [{ id: ids }, {}] } })).toBeUndefined();
  });

  it("passes a search, which Directus checks against permissions itself", () => {
    expect(check("people", { search: "bart" })).toBeUndefined();
  });

  it.each([
    [{ filter: { email: { _starts_with: "b" } } }, "people.email"],
    [{ filter: { _or: [{ first_name: { _eq: "x" } }, { phone: { _nnull: true } }] } }, "people.phone"],
    [{ sort: ["-email"] }, "people.email"],
    [{ group: ["email"] }, "people.email"],
    [{ aggregate: { countDistinct: ["phone"] } }, "people.phone"],
    [{ filter: { my_contacts: { contact_id: { first_name: { _eq: "Marge" } } } } }, "the relation people.my_contacts"],
    [
      { filter: { my_contacts: { _some: { relationship_type: { _eq: "guardian" } } } } },
      "the relation people.my_contacts",
    ],
    [
      { filter: { "$FOLLOW(contacts,subject_id)": { contact_id: { _null: false } } } },
      "the relation $FOLLOW(contacts,subject_id)",
    ],
    [
      { deep: { my_contacts: { _filter: { contact_id: { email: { _eq: "x" } } } } } },
      "the relation contacts.contact_id",
    ],
    [{ deep: { participant_links: { _sort: ["-person_id.phone"] } } }, "the relation clubspot_participants.person_id"],
  ])("rejects %j on people", (query: Record<string, unknown>, reason: string) => {
    expect(check("people", query)).toBe(reason);
  });

  it("passes a deep filter on a field the viewer reads on every related row they see", () => {
    expect(check("people", { deep: { my_contacts: { _filter: { relationship_type: { _eq: "guardian" } } } } })).toBe(
      undefined,
    );
  });

  it("follows `_some` the way Directus does, wherever it sits among the keys", () => {
    const access = { restricted: {}, open: ["programs", "clubspot_classes", "clubspot_camps"] };
    const probe = { participant_id: { person_id: { email: { _starts_with: "b" } } } };
    expect(
      check(
        "programs",
        { filter: { classes: { name: { _eq: "x" }, _some: { registration_entries: { registration_id: probe } } } } },
        access,
      ),
    ).toBe("the relation clubspot_classes.registration_entries");
    expect(
      check("programs", { filter: { classes: { _none: { camp_id: { name: { _eq: "x" } } } } } }, access),
    ).toBeUndefined();
  });

  it("rejects a filter through an open collection back into a partial one", () => {
    const access = { restricted: { people: ["email"] }, open: ["contacts"] };
    expect(check("contacts", { filter: { subject_id: { email: { _eq: "x" } } } }, access)).toBe(
      "the relation contacts.subject_id",
    );
  });

  it("rejects a relation through a field the viewer can't read on every row", () => {
    const access = { restricted: { clubspot_registrations: ["camp_id"] }, open: ["clubspot_camps"] };
    expect(
      check("clubspot_registrations", { filter: { camp_id: { name: { _eq: "Summer Session 2" } } } }, access),
    ).toBe("clubspot_registrations.camp_id");
  });
});

// Staff's own policy has no rules yet; it gets Crew's and the Community policies.
it("gives Staff what Crew reads", () => {
  expect(effectiveAccess(config, ["Staff", ...CREW], fieldsOf)).toEqual(accessOf(CREW));
});

describe("the query guard for Crew", () => {
  const crew = accessOf(CREW);
  const allergies = { participant_links: { medical_allergies: { _contains: "peanut" } } };

  it("passes a filter on the people Crew reads whole", () => {
    expect(check("people", { filter: { email: { _starts_with: "b" } } }, crew)).toBeUndefined();
  });

  it("rejects probing Clubspot's sign-up answers, which Crew doesn't read", () => {
    expect(check("people", { filter: allergies }, crew)).toBe("the relation people.participant_links");
  });

  it("passes a filter on medical information, which Crew reads whole", () => {
    expect(
      check("people", { filter: { "$FOLLOW(medical_profiles,person_id)": { allergies: { _nnull: true } } } }, crew),
    ).toBeUndefined();
  });

  it("passes the same filter for a Crew member with CRM Writer and Medical Reader, who reads every participant", () => {
    expect(check("people", { filter: allergies }, accessOf([...CREW, "CRM Writer", "Medical Reader"]))).toBeUndefined();
  });

  it("rejects a deep filter that probes other sailors' medical answers", () => {
    expect(check("people", { deep: { my_contacts: { _filter: { subject_id: allergies } } } }, crew)).toBe(
      "the relation people.participant_links",
    );
  });
});

// A Staff user moved to Crew, who has the Staff group's CRM Writer and Medical Writer.
describe("the query guard for migrated staff", () => {
  const staff = accessOf([...CREW, "CRM Writer", "Medical Writer"]);

  it.each([
    ["people", { deep: { participant_links: { _filter: { medical_allergies: { _nnull: true } }, _sort: ["-id"] } } }],
    ["people", { deep: { my_contacts: { contact_id: { _filter: { email: { _nnull: true } } } } } }],
    ["people", { filter: { "$FOLLOW(medical_profiles,person_id)": { allergies: { _nnull: true } } } }],
    ["people", { filter: { my_contacts: { contact_id: { last_name: { _eq: "Simpson" } } } }, sort: ["-email"] }],
    ["contacts", { filter: { subject_id: { email: { _eq: "x" } } }, sort: ["contact_id.last_name"] }],
    [
      "clubspot_registrations",
      {
        filter: { participant_id: { person_id: { last_name: { _eq: "Simpson" } } } },
        sort: ["participant_id.person_id.last_name"],
        deep: { registration_entries: { _filter: { class_id: { camp_id: { name: { _eq: "Summer" } } } } } },
      },
    ],
  ])("passes the Data Studio's relational queries on %s: %j", (collection: string, query: Record<string, unknown>) => {
    expect(check(collection, query, staff)).toBeUndefined();
  });

  it("still rejects a filter into the accounts, whose other rows Directus hides", () => {
    expect(check("people", { filter: { logins: { email: { _starts_with: "a" } } } }, staff)).toBe(
      "the relation people.logins",
    );
  });
});

describe("the query guard for Team", () => {
  const team = accessOf(TEAM);

  it("hides the email and phone the Team rules show only for adults who chose to share", () => {
    expect(team.restricted["people"]).toEqual(expect.arrayContaining(["email", "phone", "share_contact"]));
    expect(team.restricted["people"]).not.toContain("first_name");
  });

  it("rejects a filter, sort, or search on a teammate's hidden email or phone", () => {
    expect(check("people", { filter: { email: { _starts_with: "b" } } }, team)).toBe("people.email");
    expect(check("people", { sort: ["phone"] }, team)).toBe("people.phone");
    expect(check("people", { filter: { my_contacts: { contact_id: { email: { _eq: "x" } } } } }, team)).toBe(
      "the relation people.my_contacts",
    );
  });

  it("passes a filter on a teammate's name", () => {
    expect(check("people", { filter: { last_name: { _eq: "Test" } } }, team)).toBeUndefined();
  });

  it("passes a filter for the viewer's own person by its id, which every rule shows", () => {
    // What Directus puts in place of `$CURRENT_USER.person_id`.
    expect(check("people", { filter: { id: { _eq: "p-me" } } }, team)).toBeUndefined();
  });

  it("rejects any filter on a person's logins", () => {
    expect(check("people", { filter: { logins: { id: { _eq: "u-me" } } } }, team)).toBe("the relation people.logins");
    expect(check("people", { filter: { logins: { email: { _starts_with: "a" } } } }, team)).toBe(
      "the relation people.logins",
    );
  });
});
