import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { discoverSchemaFiles } from "../src/directus/client.ts";
import { familyPolicies } from "../stacks/backend/community-rules.ts";
import {
  WRITTEN_BACK,
  CREW_PAY_FIELDS,
  crewRules,
  fieldsIn,
  groupPolicies,
  groupPoliciesConfig,
  OPERATIONS_ONLY,
  participantHealthFields,
  queryGuardConfig,
  ADULT_PERSON,
  ADULT_ROWS,
  COMPANIONS,
  CONTACTS_SHOWN,
  ROW_KEYS,
  companionPolicies,
  MINOR_RED_FIELDS,
  sailTeamPolicy,
  frozenPlansConfig,
  WEBSITE_BUILD,
  WEBSITE_FILE_FIELDS,
  websiteBuildRules,
  WEBSITE_CALENDAR_READS,
  WEBSITE_CATALOG_READS,
  WEBSITE_CREW_RULES,
  websitePublishConfig,
} from "../stacks/backend/policies.ts";
import { WEBSITE_FOLDER } from "../stacks/backend/migrations/cyc0007-website-folder.cjs";

const schemas = discoverSchemaFiles(path.join(import.meta.dirname, "../schemas")).map(({ name, path: file }) => ({
  name,
  schema: yaml.load(fs.readFileSync(file, "utf8")),
}));
const policies = groupPolicies(schemas);
const fieldsOf = (collection: string) => fieldsIn(schemas, collection);
const named = (name: string) => policies.find((policy) => policy.name === name)!;
const collections = (name: string, action: string) =>
  new Set(
    named(name)
      .rules.filter((rule) => rule.action === action)
      .map((rule) => rule.collection),
  );

describe("the group-policies hook", () => {
  it("manages users on every role a person signs in with, Staff included", () => {
    expect(groupPoliciesConfig([]).roles).toEqual(["Community", "Team", "Crew", "Staff", "Admin"]);
  });
});

describe("the policies a group can give", () => {
  it("are the CRM, Medical, Calendar, Catalog, Crew, Plan, Website, Sail Team writer, and sign-in policies", () => {
    expect(groupPoliciesConfig(policies).grantable).toEqual([
      "Announcement Writer",
      "CRM Reader",
      "CRM Writer",
      "Calendar Reader",
      "Calendar Writer",
      "Catalog Reader",
      "Catalog Writer",
      "Crew Reader",
      "Crew Writer",
      "FreeScout Agent",
      "Link Writer",
      "Listmonk Send",
      "Listmonk Write",
      "Medical Reader",
      "Medical Writer",
      "Plan Admin",
      "Plan Reader",
      "Plan Writer",
      "Website Reader",
      "Website Writer",
    ]);
  });

  it("are the only ones a group's policy list offers, and the list makes none", () => {
    const access = schemas.find(({ name }) => name === "access")!.schema as {
      fields: {
        collection: string;
        field: string;
        meta: { options: { enableCreate: boolean; filter: { name: { _in: string[] } } } };
      }[];
    };
    const { options } = access.fields.find(
      ({ collection, field }) => collection === "groups" && field === "policies",
    )!.meta;
    expect([...options.filter.name._in].sort()).toEqual(groupPoliciesConfig(policies).grantable);
    expect(options.enableCreate).toBe(false);
  });

  it("are coarse: no row filters but the planners' by kind of plan and the Website folder's files, and no field lists but red fields held back, a person's writable fields, CRM Writer's hand-set one and product names, Crew's, and the catalog fields the sync keeps", () => {
    const planners = ["Plan Writer", "Plan Admin"];
    for (const { name, rules } of policies.filter(({ name }) => !planners.includes(name))) {
      for (const rule of rules) {
        if (/^(Crew Writer|Website)/.test(name) && rule.collection === "directus_files") continue;
        if (name.startsWith("CRM") && rule.collection === "contacts" && rule.action !== "create") continue;
        expect(rule.permissions).toBeUndefined();
      }
    }
    const red = [
      ...Object.keys(MINOR_RED_FIELDS),
      "contacts",
      "clubspot_custom_field_responses",
      "clubspot_registration_billing",
    ];
    const fielded = named("CRM Writer").rules.filter(
      (rule) =>
        rule.fields &&
        rule.collection !== "people" &&
        !rule.collection.startsWith("crew_") &&
        !red.includes(rule.collection),
    );
    expect(fielded.map(({ collection, action }) => `${collection}.${action}`)).toEqual([
      "audit_findings.update",
      "products.read",
    ]);
    // A merge acts on an approved finding, so a writer only reviews one (cyc-seattle/platform#526).
    const findings = named("CRM Writer").rules.filter(({ collection }) => collection === "audit_findings");
    expect(findings.map(({ action, fields }) => [action, fields])).toEqual([
      ["read", undefined],
      ["update", ["status"]],
    ]);
    const participantUpdate = named("CRM Writer").rules.filter(
      ({ collection, action }) => collection === "clubspot_participants" && action === "update",
    );
    expect(participantUpdate.map(({ fields }) => fields)).toEqual([["person_id"]]);
    const catalogFielded = named("Catalog Writer").rules.filter((rule) => rule.fields);
    expect(catalogFielded.map(({ collection, action }) => `${collection}.${action}`)).toEqual([
      "offerings.create",
      "offerings.update",
    ]);
    for (const rule of catalogFielded) expect(rule.fields).not.toContain("confirmed_count");
  });

  it("read no minor's date of birth or contact details and no discount, and only a CRM Writer reads sign-up answers (cyc-seattle/platform#509)", () => {
    for (const name of ["CRM Reader", "CRM Writer"]) {
      for (const rule of named(name).rules.filter(({ action }) => action === "read" || action === "update")) {
        const hidden = [
          ...(MINOR_RED_FIELDS[rule.collection] ?? []),
          ...(rule.collection === "clubspot_custom_field_responses" && name === "CRM Reader" ? ["value"] : []),
          ...(rule.collection === "clubspot_registration_billing" ? ["discount"] : []),
        ];
        if (hidden.length === 0) continue;
        expect(rule.fields, `${name} ${rule.collection}.${rule.action}`).toBeDefined();
        for (const field of hidden) expect(rule.fields, `${name} ${rule.collection}`).not.toContain(field);
      }
    }
    for (const name of ["CRM Reader", "CRM Writer"]) {
      const contacts = named(name).rules.filter(
        ({ collection, action }) => collection === "contacts" && action === "read",
      );
      expect(contacts.length).toBeGreaterThan(0);
      for (const rule of contacts) {
        expect(rule.permissions).toEqual(CONTACTS_SHOWN);
        expect(rule.fields).toBeUndefined();
      }
    }
    // Contacts' writes see what a read does; who's whose parent is the CRM Writer's to change.
    const contactWrites = named("CRM Writer").rules.filter(
      ({ collection, action }) => collection === "contacts" && (action === "update" || action === "delete"),
    );
    expect(contactWrites.map(({ action }) => action).sort()).toEqual(["delete", "update"]);
    for (const rule of contactWrites) expect(rule.permissions).toEqual(CONTACTS_SHOWN);
    const answers = named("CRM Writer").rules.find(
      ({ collection, action }) => collection === "clubspot_custom_field_responses" && action === "read",
    );
    expect(answers?.fields).toBeUndefined();
    expect(CONTACTS_SHOWN).toEqual({ _or: [{ relationship_type: { _eq: "guardian" } }, { subject_id: ADULT_PERSON }] });
    // A CRM Writer can't move a child's row to an adult to read it.
    for (const [collection, keys] of Object.entries(ROW_KEYS)) {
      const update = named("CRM Writer").rules.find(
        (rule) => rule.collection === collection && rule.action === "update",
      );
      for (const key of keys) expect(update!.fields, collection).not.toContain(key);
    }
    expect(MINOR_RED_FIELDS["clubspot_participants"]).toEqual(
      expect.arrayContaining(["date_of_birth", "guardian_1_email", "emergency_2_phone", "postal_code"]),
    );
  });

  it("give an adult's red fields back only through a companion, on the adult's rows", () => {
    const companions = companionPolicies(schemas);
    const companion = (name: string) => companions.find((policy) => policy.name === name)!;
    expect(COMPANIONS).toEqual({
      "CRM Reader": ["CRM Reader: adults"],
      "CRM Writer": ["CRM Writer: adults"],
      "Crew Reader": ["Crew: adults' emails"],
      "Crew Writer": ["Crew: adults' emails"],
    });
    expect(new Set(Object.values(COMPANIONS).flat())).toEqual(new Set(companions.map(({ name }) => name)));
    for (const { name, rules } of companions) {
      expect(groupPoliciesConfig(policies).grantable).not.toContain(name);
      for (const rule of rules) {
        expect(rule.permissions, `${name} ${rule.collection}`).toEqual(ADULT_ROWS[rule.collection]);
        expect(rule.fields).not.toEqual(expect.arrayContaining(["medical_allergies"]));
      }
    }
    const reader = companion("CRM Reader: adults").rules;
    expect(reader.map(({ collection, action }) => `${collection}.${action}`)).toEqual(
      Object.keys(MINOR_RED_FIELDS).map((collection) => `${collection}.read`),
    );
    for (const rule of reader) expect(rule.fields).toEqual(expect.arrayContaining(MINOR_RED_FIELDS[rule.collection]!));
    const writes = companion("CRM Writer: adults").rules.filter(({ action }) => action === "update");
    expect(writes.map(({ collection }) => collection)).toEqual([
      "people",
      "contact_points",
      "google_group_memberships",
    ]);
    expect(writes.find(({ collection }) => collection === "contact_points")!.fields).toContain("person_id");
    expect(writes.find(({ collection }) => collection === "people")!.fields).not.toContain("logins");
    // docs/access.md's adult, plus anyone on Crew with no date of birth.
    expect(JSON.stringify(ADULT_PERSON)).toContain('"$NOW(-18 years)"');
    expect(JSON.stringify(ADULT_PERSON)).toContain("crew_members");
    expect(ADULT_ROWS["contacts"]).toBeUndefined();
  });

  it("keep medical information to the Medical policies", () => {
    for (const name of ["CRM Reader", "CRM Writer"]) {
      expect(collections(name, "read").has("medical_profiles")).toBe(false);
    }
    expect([...collections("Medical Reader", "read")]).toEqual(["medical_profiles"]);
    expect(participantHealthFields(schemas)).toContain("medical_allergies");
    for (const name of ["CRM Reader", "CRM Writer"]) {
      const [participants, ...more] = named(name).rules.filter(
        (rule) => rule.collection === "clubspot_participants" && rule.action === "read",
      );
      expect(more).toEqual([]);
      expect(participants!.fields).toContain("person_id");
      expect(participants!.fields).not.toEqual(expect.arrayContaining(["medical_allergies"]));
      for (const field of participants!.fields!) expect(field, name).not.toMatch(/^medical_/);
    }
    expect([...collections("Medical Writer", "delete")]).toEqual(["medical_profiles"]);
  });

  it("leave groups to admins, and the catalog's money to the Catalog policies", () => {
    for (const policy of policies) {
      const touched = policy.rules.map((rule) => rule.collection);
      for (const collection of ["groups", "group_members", "group_policies"]) {
        expect(touched).not.toContain(collection);
      }
      const changed = policy.rules.filter((rule) => rule.action !== "read").map((rule) => rule.collection);
      if (!policy.name.startsWith("Catalog ")) {
        expect(changed).not.toContain("products");
        expect(changed).not.toContain("accounts");
      }
      if (!policy.name.startsWith("Catalog ") && !policy.name.startsWith("Plan ")) {
        // A CRM policy reads a product's name, which names its offerings, and nothing else of it.
        const products = policy.rules.filter((rule) => rule.collection === "products");
        expect(products.map((rule) => rule.fields)).toEqual(policy.name.startsWith("CRM ") ? [["id", "name"]] : []);
        expect(touched).not.toContain("accounts");
      }
    }
  });

  it("let a CRM Writer change people, but not Clubspot's own records", () => {
    expect(collections("CRM Writer", "update").has("people")).toBe(true);
    expect(collections("CRM Writer", "update").has("clubspot_registrations")).toBe(false);
    expect(collections("CRM Reader", "read")).toEqual(collections("CRM Writer", "read"));
  });

  it("let a CRM Writer see programs, offerings, their sessions and terms, but not change them", () => {
    for (const collection of ["programs", "offerings", "sessions", "terms"]) {
      expect(collections("CRM Writer", "read").has(collection), collection).toBe(true);
      for (const action of ["create", "update", "delete"])
        expect(collections("CRM Writer", action).has(collection), `${action} ${collection}`).toBe(false);
    }
  });
});

describe("the Crew policies", () => {
  const crew = ["crew_members", "crew_positions", "crew_terms", "crew_qualifications", "crew_position_qualifications"];

  it("let a Crew Writer change every Crew collection, pay included", () => {
    for (const action of ["create", "read", "update", "delete"]) {
      expect([...collections("Crew Writer", action)].filter((c) => c.startsWith("crew_")).sort()).toEqual(
        [...crew].sort(),
      );
    }
    expect(named("Crew Writer").rules.filter((rule) => rule.collection === "crew_terms")).toEqual(
      ["create", "read", "update", "delete"].map((action) => ({ collection: "crew_terms", action })),
    );
  });

  it("let a Crew Writer put crew on the website's lists, and change nothing else of a group or list", () => {
    for (const action of ["create", "read", "update", "delete"]) {
      expect(collections("Crew Writer", action).has("website_crew")).toBe(true);
    }
    expect(named("Crew Writer").rules.filter((rule) => rule.collection === "website_crew_sections")).toEqual([
      { collection: "website_crew_sections", action: "read", fields: ["id", "title", "sort"] },
    ]);
    expect(named("Crew Writer").rules.filter((rule) => rule.collection === "program_groups")).toEqual([
      { collection: "program_groups", action: "read", fields: ["id", "name", "website_slug", "website_crew"] },
      { collection: "program_groups", action: "update", fields: ["website_crew"] },
    ]);
  });

  it("let a Crew Reader see Crew but not pay, and change nothing", () => {
    expect(named("Crew Reader").rules.every((rule) => rule.action === "read")).toBe(true);
    const [terms] = named("Crew Reader").rules.filter((rule) => rule.collection === "crew_terms");
    expect(terms!.fields).toEqual(fieldsOf("crew_terms").filter((field) => !CREW_PAY_FIELDS.includes(field)));
  });

  it("show the CRM policies who holds which position, but not pay or qualifications", () => {
    for (const name of ["CRM Reader", "CRM Writer"]) {
      const rules = named(name).rules.filter((rule) => rule.collection.startsWith("crew_"));
      expect(rules.every((rule) => rule.action === "read")).toBe(true);
      expect(rules.map((rule) => rule.collection)).toEqual(["crew_members", "crew_positions", "crew_terms"]);
      expect(rules.find((rule) => rule.collection === "crew_terms")!.fields).not.toEqual(
        expect.arrayContaining(CREW_PAY_FIELDS),
      );
    }
  });

  it("show each Crew policy a person's name, an adult's email through its companion, and nothing else of theirs", () => {
    for (const name of ["Crew Reader", "Crew Writer"]) {
      expect(named(name).rules.filter((rule) => rule.collection === "people")).toEqual([
        { collection: "people", action: "read", fields: ["id", "first_name", "last_name"] },
      ]);
    }
    expect(companionPolicies(schemas).find(({ name }) => name === "Crew: adults' emails")!.rules).toEqual([
      {
        collection: "people",
        action: "read",
        permissions: ADULT_PERSON,
        fields: ["id", "first_name", "last_name", "email"],
      },
    ]);
  });

  it("let a Crew Writer upload only into the Website folder", () => {
    const files = named("Crew Writer").rules.filter((rule) => rule.collection === "directus_files");
    expect(files.map((rule) => rule.action)).toEqual(["create", "read", "update"]);
    for (const rule of files) {
      expect(rule.permissions).toEqual({ folder: { _eq: WEBSITE_FOLDER } });
    }
  });
});

describe("the Website policies", () => {
  const website = [
    "website_settings",
    "website_pages",
    "website_page_sections",
    "website_pages_faq_topics",
    "website_faq_topics",
    "website_faqs",
    "website_policies",
    "website_policy_versions",
    "website_sponsor_levels",
    "website_sponsors",
    "website_crew_sections",
    "website_addresses",
  ];
  const elsewhere = [
    "website_crew",
    "website_program_gallery",
    "website_program_faq_topics",
    "website_program_group_gallery",
    "website_program_group_faq_topics",
  ];

  it("let both see all of the website and its pictures, and a Website Reader change none of it", () => {
    for (const name of ["Website Reader", "Website Writer"]) {
      expect([...collections(name, "read")].sort()).toEqual([...website, ...elsewhere, "directus_files"].sort());
    }
    expect(named("Website Reader").rules.every((rule) => rule.action === "read")).toBe(true);
  });

  it("let a Website Writer change everything but a program's or group's page and who's on a crew list", () => {
    expect([...collections("Website Writer", "create")].sort()).toEqual([...website, "directus_files"].sort());
    expect([...collections("Website Writer", "update")].sort()).toEqual([...website, "directus_files"].sort());
    expect([...collections("Website Writer", "delete")].sort()).toEqual([...website].sort());
  });

  it("reach only the Website folder's files, never a picture's EXIF", () => {
    for (const { rules } of [named("Website Reader"), named("Website Writer")]) {
      for (const rule of rules.filter(({ collection }) => collection === "directus_files")) {
        expect(rule.permissions).toEqual({ folder: { _eq: WEBSITE_FOLDER } });
        if (rule.action === "read") expect(rule.fields).toEqual(WEBSITE_FILE_FIELDS);
      }
    }
  });
});

describe("Sail Team's links and announcements", () => {
  it("are read whole by everyone who signs in", () => {
    expect(sailTeamPolicy.rules).toEqual([
      { collection: "links", action: "read" },
      { collection: "announcements", action: "read" },
    ]);
  });

  it("are changed only by their own writer, who can't set a link's preview", () => {
    for (const [name, collection] of [
      ["Link Writer", "links"],
      ["Announcement Writer", "announcements"],
    ] as const) {
      expect(new Set(named(name).rules.map((rule) => rule.collection))).toEqual(new Set([collection]));
      expect(new Set(named(name).rules.map((rule) => rule.action))).toEqual(
        new Set(["create", "read", "update", "delete"]),
      );
    }
    for (const rule of named("Link Writer").rules.filter(({ action }) => action === "create" || action === "update")) {
      expect(rule.fields).toEqual(["id", "title", "url", "note", "sort"]);
    }
    for (const policy of policies.filter(({ name }) => name !== "Link Writer" && name !== "Announcement Writer")) {
      expect(policy.rules.map((rule) => rule.collection)).not.toContain("links");
      expect(policy.rules.map((rule) => rule.collection)).not.toContain("announcements");
    }
  });
});

describe("the Catalog policies", () => {
  const catalog = [
    "products",
    "program_areas",
    "accounts",
    "form_990_lines",
    "qualifications",
    "qualification_covers",
    "boat_classes",
    "assets",
    "storage_areas",
    "boats",
    "programs",
    "program_boat_classes",
    "program_groups",
    "race_teams",
    "offerings",
    "offering_schedule",
    "activities",
    "activity_blocks",
    "sessions",
    "terms",
    "organization_cost_accounts",
    "staff_roles",
    "staff_levels",
  ];
  const directory = ["organizations", "venues"];

  it("let a Catalog Reader see the whole catalog and the directory, and change none of it", () => {
    expect([...collections("Catalog Reader", "read")].sort()).toEqual([...catalog, ...directory].sort());
    expect(named("Catalog Reader").rules.every((rule) => rule.action === "read")).toBe(true);
  });

  it("let a Catalog Writer change the whole catalog but the Form 990 lines, and only see the directory", () => {
    for (const action of ["create", "update", "delete"]) {
      expect([...collections("Catalog Writer", action)].sort()).toEqual(
        catalog.filter((c) => c !== "form_990_lines").sort(),
      );
    }
    expect([...collections("Catalog Writer", "read")].sort()).toEqual([...catalog, ...directory].sort());
  });

  it("leave the directory to admins: no policy a group gives changes it", () => {
    const writers = policies.filter((policy) =>
      policy.rules.some((rule) => directory.includes(rule.collection) && rule.action !== "read"),
    );
    expect(writers).toEqual([]);
    for (const collection of directory) {
      expect(collections("Plan Reader", "read").has(collection)).toBe(true);
      expect(collections("Plan Writer", "read").has(collection)).toBe(true);
    }
  });

  it("are the only policies that change programs", () => {
    const writers = policies.filter((policy) =>
      policy.rules.some((rule) => rule.collection === "programs" && rule.action !== "read"),
    );
    expect(writers.map(({ name }) => name)).toEqual(["Catalog Writer"]);
    expect(collections("CRM Writer", "read").has("programs")).toBe(true);
  });
});

describe("the Calendar policies", () => {
  const calendar = ["calendars", "events", "event_boat_classes", "calendar_program_groups"];
  const linked = ["organizations", "venues", "boat_classes", "program_groups"];

  it("let a Calendar Reader see the calendars and what they name, and change none of it", () => {
    expect([...collections("Calendar Reader", "read")].sort()).toEqual([...calendar, ...linked].sort());
    expect(named("Calendar Reader").rules.every((rule) => rule.action === "read")).toBe(true);
  });

  it("let a Calendar Writer change the calendars, and only see what they name", () => {
    for (const action of ["create", "update", "delete"]) {
      expect([...collections("Calendar Writer", action)].sort()).toEqual([...calendar].sort());
    }
    expect([...collections("Calendar Writer", "read")].sort()).toEqual([...calendar, ...linked].sort());
  });

  it("read only a program group's name", () => {
    for (const name of ["Calendar Reader", "Calendar Writer"]) {
      const rule = named(name).rules.find(({ collection }) => collection === "program_groups");
      expect(rule?.fields).toEqual(["id", "name"]);
    }
  });
});

const plans = [
  "plans",
  "plan_programs",
  "plan_offerings",
  "plan_sessions",
  "plan_activities",
  "plan_activity_blocks",
  "plan_activity_staff",
  "plan_activity_boats",
  "plan_activity_costs",
  "plan_labor_lines",
  "plan_budget_lines",
  "plan_capital_items",
  "plan_revenue_charges",
  "plan_rates",
  "plan_payroll_taxes",
  "plan_staff_levels",
  "plan_salaried_positions",
  "plan_salaried_bookings",
  "plan_boat_rates",
  "plan_boat_providers",
  "plan_boat_provider_rates",
  "plan_pools",
  "plan_bonus_owners",
  "plan_bonus_owner_products",
  "plan_closed_dates",
  "plan_terms",
  "plan_results",
  "plan_result_lines",
  "plan_result_pnl",
  "plan_result_positions",
  "plan_result_bonuses",
  "plan_result_bonus_programs",
  "plan_result_bonus_lines",
  "plan_result_shared_costs",
  "plan_result_capital",
  "plan_result_warnings",
  "financial_plans",
];
const results = plans.filter((collection) => collection.startsWith("plan_result"));

describe("the Plan policies", () => {
  const catalog = collections("Catalog Reader", "read");

  it("let each see every plan and the catalog, with no field held back", () => {
    const names = new Set(["directus_users", "people", "crew_members", "crew_terms", "crew_positions"]);
    for (const name of ["Plan Reader", "Plan Writer", "Plan Admin"]) {
      const rules = named(name).rules.filter((rule) => !names.has(rule.collection));
      expect(
        [...new Set(rules.filter((rule) => rule.action === "read").map((rule) => rule.collection))].sort(),
      ).toEqual([...plans, ...catalog].sort());
      expect(rules.filter((rule) => rule.action === "read").every((rule) => rule.fields === undefined)).toBe(true);
    }
  });

  it("let each see users' first and last names, and nothing else of theirs", () => {
    for (const name of ["Plan Reader", "Plan Writer", "Plan Admin"]) {
      expect(named(name).rules.filter((rule) => rule.collection === "directus_users")).toEqual([
        { collection: "directus_users", action: "read", fields: ["id", "first_name", "last_name"] },
      ]);
    }
  });

  it("let each see who holds a paid position, and their pay, but nothing of a person but their name", () => {
    for (const name of ["Plan Reader", "Plan Writer", "Plan Admin"]) {
      const crew = named(name).rules.filter(
        (rule) => rule.collection === "people" || rule.collection.startsWith("crew_"),
      );
      expect(crew).toEqual([
        { collection: "crew_terms", action: "read" },
        { collection: "crew_members", action: "read", fields: ["id", "person_id"] },
        { collection: "crew_positions", action: "read", fields: ["id", "name"] },
        { collection: "people", action: "read", fields: ["id", "first_name", "last_name"] },
      ]);
    }
  });

  it("let a Plan Reader change nothing", () => {
    expect(named("Plan Reader").rules.every((rule) => rule.action === "read")).toBe(true);
  });

  const writes = (name: string) => named(name).rules.filter((rule) => rule.action !== "read");
  const rows = plans.filter((collection) => !["plans", "financial_plans", ...results].includes(collection));
  const inPlan = (kind: string) => ({ plan_id: { kind: { _eq: kind } } });

  it("let a Plan Writer change a Program Plan's rows, and none of the Operations Plan's own", () => {
    for (const action of ["create", "update", "delete"]) {
      const rules = writes("Plan Writer").filter((rule) => rule.action === action && rows.includes(rule.collection));
      expect(rules.map((rule) => rule.collection).sort()).toEqual(
        rows.filter((collection) => !OPERATIONS_ONLY.includes(collection)).sort(),
      );
      expect(rules.every((rule) => JSON.stringify(rule.permissions) === JSON.stringify(inPlan("program_area")))).toBe(
        true,
      );
    }
  });

  it("let a Plan Writer start and delete a draft, and name it, but not freeze it, date it, or archive it", () => {
    const sets = writes("Plan Writer").filter((rule) => rule.collection === "financial_plans");
    expect(sets).toEqual([
      {
        collection: "financial_plans",
        action: "create",
        fields: ["id", "organization_id", "fiscal_year", "name", "note", "parent_id", "status"],
      },
      {
        collection: "financial_plans",
        action: "update",
        fields: ["organization_id", "fiscal_year", "name", "note", "parent_id"],
      },
      { collection: "financial_plans", action: "delete", permissions: { status: { _eq: "draft" } } },
    ]);
    expect(writes("Plan Writer").filter((rule) => rule.collection === "plans")).toEqual([
      {
        collection: "plans",
        action: "update",
        fields: ["notes"],
        permissions: { kind: { _eq: "program_area" } },
      },
    ]);
  });

  it("let a Plan Admin change the Operations Plan's rows, which plans a Financial Plan holds, and when it's in force", () => {
    for (const action of ["create", "update", "delete"]) {
      const rules = writes("Plan Admin").filter((rule) => rule.action === action && rows.includes(rule.collection));
      expect(rules.map((rule) => rule.collection).sort()).toEqual([...rows].sort());
      const scoped = rules.filter((rule) => !(action === "update" && rule.collection in WRITTEN_BACK));
      expect(scoped.every((rule) => JSON.stringify(rule.permissions) === JSON.stringify(inPlan("operations")))).toBe(
        true,
      );
      expect(collections("Plan Admin", action).has("plans"), `${action} plans`).toBe(true);
    }
    expect(writes("Plan Admin").filter((rule) => rule.collection === "financial_plans")).toEqual([
      {
        collection: "financial_plans",
        action: "update",
        fields: ["status", "effective_from", "archived_at", "frozen_by", "frozen_at"],
      },
    ]);
  });

  it("let no planner write a Financial Plan's results", () => {
    for (const name of ["Plan Writer", "Plan Admin"]) {
      expect(writes(name).filter((rule) => results.includes(rule.collection))).toEqual([]);
    }
  });

  it("leave none of the Operations Plan's own collections out", () => {
    expect(OPERATIONS_ONLY.every((collection) => rows.includes(collection))).toBe(true);
  });

  it("are the only policies that see plans", () => {
    for (const policy of policies.filter(({ name }) => !name.startsWith("Plan "))) {
      expect(policy.rules.filter((rule) => plans.includes(rule.collection))).toEqual([]);
    }
    expect(crewRules.filter((rule) => plans.includes(rule.collection))).toEqual([]);
  });
});

describe("frozenPlansConfig", () => {
  it("guards every collection whose rows belong to a plan", () => {
    const { rows, results: written, deletable } = frozenPlansConfig(schemas, false, "1.0.0");
    expect(rows.sort()).toEqual(
      plans.filter((collection) => !["plans", "financial_plans", ...results].includes(collection)).sort(),
    );
    expect(written.sort()).toEqual([...results].sort());
    expect(deletable).toBe(false);
  });

  it("lists every link from a plan row to another, which must stay in the row's Financial Plan", () => {
    const { links } = frozenPlansConfig(schemas, false, "1.0.0");
    expect(links).toEqual({
      plan_offerings: { term_id: "plan_terms", plan_session_id: "plan_sessions" },
      plan_bonus_owners: { term_id: "plan_terms", position_id: "plan_salaried_positions" },
      plan_activities: { offering_id: "plan_offerings", block_id: "plan_activity_blocks" },
      plan_activity_staff: { activity_id: "plan_activities", position_id: "plan_salaried_positions" },
      plan_activity_boats: { activity_id: "plan_activities", provider_id: "plan_boat_providers" },
      plan_boat_provider_rates: { provider_id: "plan_boat_providers" },
      plan_activity_costs: { activity_id: "plan_activities", rate_id: "plan_rates" },
      plan_salaried_bookings: { position_id: "plan_salaried_positions", pool_id: "plan_pools" },
      plan_bonus_owner_products: { bonus_owner_id: "plan_bonus_owners" },
    });
  });
});

describe("a person's login", () => {
  it("is linked only by an admin or the group hook, never through a policy a person can hold", () => {
    const held = [
      ...policies.flatMap((policy) => policy.rules),
      ...crewRules,
      ...familyPolicies.flatMap((policy) => policy.rules),
    ];
    const writes = held.filter(
      (rule) => rule.collection === "people" && rule.action !== "read" && rule.action !== "delete",
    );
    expect(writes.length).toBeGreaterThan(0);
    for (const rule of writes) {
      expect(rule.fields, `${rule.action} on people`).toBeDefined();
      expect(rule.fields).not.toContain("*");
      expect(rule.fields).not.toContain("logins");
    }
    expect(held.filter((rule) => rule.collection === "directus_users" && rule.action !== "read")).toEqual([]);
  });

  it("leaves every other field of a person to a CRM Writer: an adult's through its companion", () => {
    const update = named("CRM Writer").rules.find((rule) => rule.collection === "people" && rule.action === "update");
    expect([...(update?.fields ?? []), "logins", ...MINOR_RED_FIELDS["people"]!].sort()).toEqual(
      fieldsOf("people").sort(),
    );
    const adults = companionPolicies(schemas)
      .find(({ name }) => name === "CRM Writer: adults")!
      .rules.find((rule) => rule.collection === "people" && rule.action === "update");
    expect([...(adults?.fields ?? []), "logins"].sort()).toEqual(fieldsOf("people").sort());
  });
});

describe("Crew", () => {
  it("reads every roster, everyone's details and medical information, and the catalog's money, and changes nothing", () => {
    expect(crewRules.every((rule) => rule.action === "read" && rule.permissions === undefined)).toBe(true);
    expect(crewRules.map((rule) => rule.collection)).toEqual(
      expect.arrayContaining([
        "clubspot_registration_entries",
        "people",
        "contacts",
        "contact_points",
        "medical_profiles",
        "offerings",
        "registrations",
        "products",
        "program_areas",
        "accounts",
      ]),
    );
  });

  it("doesn't read Clubspot's sign-up answers or payments", () => {
    for (const collection of [
      "clubspot_custom_field_responses",
      "clubspot_registration_billing",
      "clubspot_participants",
    ]) {
      expect(crewRules.map((rule) => rule.collection)).not.toContain(collection);
    }
  });
});

describe("queryGuardConfig", () => {
  it("records each policy's read rules, their fields, and whether they limit rows", () => {
    const config = queryGuardConfig([...familyPolicies, ...policies, ...companionPolicies(schemas)]);
    expect(config.policies["CRM Reader"]?.["schools"]).toEqual([{ fields: "*", filtered: false }]);
    expect(config.policies["CRM Reader"]?.["people"]?.[0]?.fields).not.toContain("email");
    expect(config.policies["CRM Reader: adults"]?.["people"]?.[0]).toMatchObject({ filtered: true });
    expect(config.policies["Community: own family"]?.["medical_profiles"]).toEqual([{ fields: "*", filtered: true }]);
    expect(config.policies["Community: own family"]?.["programs"]).toEqual([
      { fields: ["id", "name", "product_id"], filtered: false },
    ]);
  });
});

describe("the csc-website build's rules", () => {
  const rules = websiteBuildRules(schemas);

  it("only read", () => {
    expect(new Set(rules.map((rule) => rule.action))).toEqual(new Set(["read"]));
  });

  it("read every website collection whole, and no other collection but Crew's public profiles and names, what's on sale, and the calendars on the website", () => {
    const catalog = new Set([...WEBSITE_CATALOG_READS, ...WEBSITE_CALENDAR_READS].map(({ collection }) => collection));
    const own = rules.filter(
      (rule) =>
        !rule.collection.startsWith("directus_") && !WEBSITE_CREW_RULES.includes(rule) && !catalog.has(rule.collection),
    );
    expect(own.every((rule) => rule.collection.startsWith("website_"))).toBe(true);
    expect(own.every((rule) => rule.permissions === undefined && rule.fields === undefined)).toBe(true);
    expect(own.map((rule) => rule.collection)).toEqual(
      expect.arrayContaining(["website_settings", "website_program_gallery"]),
    );
    // The list of known addresses comes from the build, not the other way around.
    expect(own.map((rule) => rule.collection)).not.toContain("website_addresses");
  });

  it("read a crew member's website fields only while they're on it, and only their current terms", () => {
    expect(rules.filter((rule) => rule.collection.startsWith("crew_") || rule.collection === "people")).toEqual(
      WEBSITE_CREW_RULES,
    );
    const onWebsite = { website_lists: { id: { _nnull: true } } };
    const [members, terms, positions, people] = WEBSITE_CREW_RULES;
    expect(members!.fields).toEqual(["id", "person_id", "show_full_name", "website_bio", "website_photo"]);
    expect(members!.permissions).toEqual(onWebsite);
    expect(terms!.fields).not.toEqual(expect.arrayContaining(CREW_PAY_FIELDS));
    expect(JSON.stringify(terms!.permissions)).toContain("website_lists");
    expect(positions!.fields).toEqual(["id", "name"]);
    expect(people).toEqual({
      collection: "people",
      action: "read",
      permissions: { crew_members: onWebsite },
      fields: ["id", "first_name", "last_name"],
    });
    for (const rule of WEBSITE_CREW_RULES) {
      expect(rule.fields).not.toContain("*");
    }
  });

  it("read only what's on sale of the catalog: no registration, link to Clubspot, archived row, or program's money", () => {
    const read = Object.fromEntries(
      rules
        .filter((rule) => WEBSITE_CATALOG_READS.some(({ collection }) => collection === rule.collection))
        .map((r) => [r.collection, r]),
    );
    expect(Object.keys(read).sort()).toEqual([
      "activities",
      "clubspot_camps",
      "clubspot_classes",
      "offering_schedule",
      "offerings",
      "program_groups",
      "programs",
      "race_teams",
      "sessions",
    ]);
    expect(read["programs"]!.fields).toEqual([
      "id",
      "product_id",
      "name",
      "min_age",
      "max_age",
      "sort",
      "program_group_id",
      "website_slug",
      "website_summary",
      "website_card_image",
      "website_banner",
      "website_body",
      "website_bottom",
      "website_testimonial",
      "website_gallery",
      "website_faq_topics",
    ]);
    expect(read["program_groups"]!.fields).toContain("website_crew");
    expect(read["programs"]!.permissions).toEqual({ archived_at: { _null: true } });
    expect(read["program_groups"]!.permissions).toEqual({ archived_at: { _null: true } });
    expect(read["race_teams"]!.fields).toEqual(["id", "program_group_id"]);
    expect(read["offerings"]!.fields).toEqual([
      "id",
      "product_id",
      "price_cents",
      "capacity",
      "confirmed_count",
      "session_id",
      "clubspot_class_id",
    ]);
    // A class's window, but not its camp's link, its program, or its registrations.
    expect(read["clubspot_classes"]).toMatchObject({
      fields: ["id", "registration_opens_at", "registration_closes_at", "registration_open"],
      permissions: { camp_id: { archived: { _eq: false } } },
    });
    const shown = {
      _and: [
        { archived_at: { _null: true } },
        {
          _or: [
            { product_id: { kind: { _neq: "program" } } },
            { product_id: { programs: { archived_at: { _null: true } } } },
          ],
        },
        { session_id: { archived_at: { _null: true } } },
        { session_id: { clubspot_camp_id: { _nnull: true } } },
        { session_id: { clubspot_camp_id: { archived: { _eq: false } } } },
      ],
    };
    // Its own page, or one of the groups it's in, such as a race team's.
    const pageGroup = { _and: [{ website_slug: { _nnull: true } }, { archived_at: { _null: true } }] };
    const withPage = {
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
                    { program_group_id: pageGroup },
                    { program_group_id: { parent_id: pageGroup } },
                    { program_group_id: { parent_id: { parent_id: pageGroup } } },
                  ],
                },
              ],
            },
          },
        },
      ],
    };
    expect(read["offerings"]!.permissions).toEqual({ _or: [shown, withPage] });
    expect(read["offering_schedule"]!.permissions).toEqual({ offering_id: { _or: [shown, withPage] } });
    expect(read["activities"]!.permissions).toEqual({
      _and: [
        { archived_at: { _null: true } },
        { _or: [{ offering_id: shown }, { _and: [{ offering_id: withPage }, { date: { _gte: "$NOW" } }] }] },
      ],
    });
    expect(read["activities"]!.fields).toEqual(["id", "offering_id", "date", "start_time", "end_time"]);
    expect(read["sessions"]!.permissions).toEqual({ archived_at: { _null: true } });
    expect(read["sessions"]!.fields).not.toContain("clubspot_session_id");
    expect(read["clubspot_camps"]!.permissions).toEqual({ archived: { _eq: false } });
    expect(rules.map((rule) => rule.collection)).not.toEqual(
      expect.arrayContaining(["registrations", "products", "accounts", "clubspot_classes"]),
    );
  });

  it("read only the calendars on the website and theirs, and no event's feed ID", () => {
    const read = Object.fromEntries(
      rules
        .filter((rule) => WEBSITE_CALENDAR_READS.some(({ collection }) => collection === rule.collection))
        .map((r) => [r.collection, r]),
    );
    const shownCalendar = { _and: [{ on_website: { _eq: true } }, { archived_at: { _null: true } }] };
    expect(read["calendars"]!.permissions).toEqual(shownCalendar);
    expect(read["calendars"]!.fields).not.toContain("feed_url");
    expect(read["events"]!.permissions).toEqual({ calendar_id: shownCalendar });
    expect(read["events"]!.fields).not.toContain("feed_uid");
    expect(read["calendar_program_groups"]!.permissions).toEqual({ calendar_id: shownCalendar });
    expect(read["event_boat_classes"]!.permissions).toEqual({ event_id: { calendar_id: shownCalendar } });
    expect(read["boat_classes"]!.fields).toEqual(["id", "name"]);
    expect(read["venues"]!.fields).toEqual(["id", "name", "address"]);
    expect(read["organizations"]!.fields).toEqual(["id", "name"]);
  });

  it("publishes when a calendar on the website or its events change", () => {
    const { watched } = websitePublishConfig(schemas);
    expect(watched["calendars"]).toEqual(expect.arrayContaining(["on_website", "archived_at"]));
    expect(watched["events"]).toEqual(expect.arrayContaining(["name", "starts_on", "archived_at"]));
    expect(watched["event_boat_classes"]).toBeDefined();
    expect(watched["calendar_program_groups"]).toBeDefined();
  });

  it("publishes when what's on sale changes, but not for a camp's sync bookkeeping", () => {
    const { watched } = websitePublishConfig(schemas);
    expect(watched["clubspot_camps"]).toEqual([
      "id",
      "name",
      "public",
      "registration_closed",
      "hide_spots_left",
      "registration_status",
      "registration_opens_at",
      "registration_closes_at",
      "registration_open",
      "archived",
    ]);
    expect(watched["clubspot_classes"]).toEqual([
      "id",
      "registration_opens_at",
      "registration_closes_at",
      "registration_open",
    ]);
    expect(watched["offerings"]).toContain("archived_at");
    expect(watched["offerings"]).toEqual(expect.arrayContaining(["session_id"]));
    expect(watched["sessions"]).toEqual(
      expect.arrayContaining(["name", "starts_on", "ends_on", "clubspot_camp_id", "archived_at"]),
    );
    expect(watched["clubspot_camps"]).not.toContain("synced_through");
  });

  it("read only the files in the Website folder, and that folder", () => {
    expect(rules.filter((rule) => rule.collection.startsWith("directus_"))).toEqual([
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
    ]);
  });

  it("never read who uploaded a picture, its tags, or its metadata", () => {
    for (const field of ["uploaded_by", "modified_by", "tags", "location", "metadata", "*"]) {
      expect(WEBSITE_FILE_FIELDS).not.toContain(field);
    }
  });
});

describe("the query guard", () => {
  it("knows the csc-website build's rules by its role's name", () => {
    expect(queryGuardConfig([{ name: WEBSITE_BUILD, rules: websiteBuildRules(schemas) }]).policies).toHaveProperty(
      "Website Build.directus_files",
    );
  });
});
