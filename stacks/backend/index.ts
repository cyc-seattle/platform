import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as pulumi from "@pulumi/pulumi";
import * as yaml from "js-yaml";
import { discoverSchemaFiles, mergeSchemas } from "../../src/directus/client.ts";
import {
  CatalogRulesCheck,
  DirectusAccess,
  DirectusSchema,
  DirectusPermissionRule,
  type DirectusPermissionRuleArgs,
  DirectusPolicy,
  DirectusPreset,
  DirectusSettings,
  FrozenPlansCheck,
} from "../../src/directus/resources.ts";
import * as random from "@pulumi/random";
import { crmIdentities, type CrmIdentities } from "../../src/directus/roles.ts";
import { prodDirectus } from "./prod-state.ts";
import { projectId, requireStringList } from "../../src/config.ts";
import { familyPolicies, teamPolicies } from "./community-rules.ts";
import { crewRules, sailTeamPolicy, type PolicyData } from "./policies.ts";
import { loadCluster } from "../../src/app/cluster.ts";
import { deployDirectus } from "./cluster.ts";
import { localDirectus } from "./local.ts";
import { backendPolicies } from "./extensions.ts";
import { deployClubspotSync } from "./clubspot-sync.ts";
import { deployGsuiteSync } from "./gsuite-sync.ts";
import { deployCalendarImport } from "./calendar-import.ts";
import { fingerprint } from "./frozen-plans.cjs";
import { fingerprint as catalogRulesFingerprint } from "./catalog-rules.cjs";
import { defaultViews, familyViews } from "./default-views.ts";

// The CRM app's Directus schema and permission rules, matching docs/crm-schema.md, and the roles and
// users they attach to (src/directus/roles.ts). A second Directus-backed app would define its own
// schema/rules in its own project, reusing the Directus* resources (src/directus/).

const config = new pulumi.Config();

// Directus creates this account on its first boot.
const directusAdminEmail = config.require("directusAdminEmail");

// Directus's unlicensed Core tier refuses every permission row ("custom_permission_rules_enabled is a
// restricted resource") and any user whose provider isn't `default`, so without a license this
// project declares neither. Its roles, policies, sync users, and schema all still apply.
const licensed = config.getBoolean("licensed") ?? true;
function permissionRule(
  name: string,
  args: DirectusPermissionRuleArgs,
  opts?: pulumi.CustomResourceOptions,
): DirectusPermissionRule | undefined {
  return licensed ? new DirectusPermissionRule(name, args, opts) : undefined;
}

// Every schemas/<domain>.yaml, merged into one snapshot and applied once: a domain's own apply would
// drop the extension fields another domain declares on its collections.
const schemaFiles = discoverSchemaFiles(path.resolve(import.meta.dirname, "../../schemas"));
const loadedSchemas = schemaFiles.map(({ name, path: file }) => ({
  name,
  schema: yaml.load(fs.readFileSync(file, "utf8")),
}));
const schema = mergeSchemas(loadedSchemas);

// A Directus the CI job runs in containers (scripts/ci-stack), not one on the cluster: no GCP, no Kubernetes.
const local = config.getBoolean("local") ?? false;

const { extensions, frozenPlans, grantable, companions, websiteBuild } = backendPolicies(loadedSchemas, {
  contactTo: config.require("contactTo"),
  formsOrigins: config.requireObject<string[]>("formsOrigins"),
  externalDomain: config.require("externalDomain"),
  formsPerIp: config.getNumber("formsPerIp") ?? 10,
  formsHostname: config.require("formsHostname"),
  websitePublishAppId: config.get("websitePublishAppId"),
  frozenPlansDeletable: config.getBoolean("frozenPlansDeletable") ?? false,
  monitoring: local
    ? undefined
    : { project: projectId, redirectDomains: config.getObject<string[]>("redirectDomains") ?? [] },
});

// Core has no SSO, and refuses a user whose provider isn't `default`, so unlicensed there are none.
const admins = local
  ? licensed
    ? (config.getObject<string[]>("directusAdmins") ?? [])
    : []
  : requireStringList("directusAdmins");

// Prod keeps what its Directus had on the VM (./prod-state.ts).
const prod = local
  ? undefined
  : prodDirectus({
      adminEmail: directusAdminEmail,
      admins,
      externalDomain: config.require("externalDomain"),
      // deployDirectus needs prod's values first, so its own baseUrl comes too late.
      baseUrl: pulumi.output(loadCluster().then(({ platform }) => `https://directus.${platform.domain}`)),
    });

const app = prod ? deployDirectus(directusAdminEmail, licensed, extensions, prod.values) : localDirectus();

function roleIds(roles: CrmIdentities) {
  return {
    crewPolicyId: roles.crewRole.policyId,
    clubspotSyncPolicyId: roles.clubspotSyncRole.policyId,
    gsuiteSyncPolicyId: roles.gsuiteSyncRole.policyId,
    calendarImportPolicyId: roles.calendarImportRole.policyId,
    websiteBuildPolicyId: roles.websiteBuildRole.policyId,
    communityRoleId: roles.communityRole.roleId,
    teamRoleId: roles.teamRole.roleId,
    crewRoleId: roles.crewRole.roleId,
    staffRoleId: roles.staffRole.roleId,
  };
}

function prodIdentities({
  auth,
  roles,
  clubspotSyncToken,
  gsuiteSyncToken,
  calendarImportToken,
}: NonNullable<typeof prod>) {
  return {
    auth,
    clubspotSyncToken,
    gsuiteSyncToken,
    calendarImportToken,
    ...roleIds(roles),
  };
}

function localIdentities(directus: typeof app) {
  const auth = {
    baseUrl: directus.then(({ baseUrl }) => baseUrl),
    adminEmail: directusAdminEmail,
    adminPassword: pulumi.secret(directus.then(({ adminPassword }) => adminPassword)),
  };
  const token = (name: string) => pulumi.secret(new random.RandomPassword(name, { length: 64, special: false }).result);
  const clubspotSyncToken = token("clubspot-sync-directus-token");
  const gsuiteSyncToken = token("gsuite-sync-directus-token");
  const calendarImportToken = token("calendar-import-directus-token");
  const roles = crmIdentities({
    auth,
    readyForApiCalls: [directus.then(({ ready }) => ready)],
    // Whoever signs in through this environment's Authentik with one of these emails gets admin.
    admins,
    externalDomain: config.require("externalDomain"),
    clubspotSyncToken,
    gsuiteSyncToken,
    calendarImportToken,
    websiteBuildToken: token("website-build-directus-token"),
    communityRoleId: pulumi.output(directus.then(({ communityRoleId }) => communityRoleId)),
  });
  return {
    auth,
    clubspotSyncToken,
    gsuiteSyncToken,
    calendarImportToken,
    ...roleIds(roles),
  };
}

const identities = prod ? prodIdentities(prod) : localIdentities(app);
const {
  auth,
  crewPolicyId,
  clubspotSyncPolicyId,
  gsuiteSyncPolicyId,
  calendarImportPolicyId,
  websiteBuildPolicyId,
  communityRoleId,
  teamRoleId,
  crewRoleId,
  staffRoleId,
} = identities;

// The syncs' CronJobs take their machine users' tokens straight into their Secrets.
const { clubspotSyncToken, gsuiteSyncToken, calendarImportToken } = identities;
if (!local) {
  void loadCluster().then((cluster) =>
    Promise.all([
      deployClubspotSync(cluster, clubspotSyncToken),
      deployGsuiteSync(cluster, gsuiteSyncToken),
      deployCalendarImport(cluster, calendarImportToken),
    ]),
  );
}
// CI runs the syncs itself, with these tokens. Undefined, and so no output, on the cluster.
export const syncTokens = local
  ? pulumi.secret({ clubspot: clubspotSyncToken, gsuite: gsuiteSyncToken, calendarImport: calendarImportToken })
  : undefined;

// Authentik registers Directus's client from these (cyc-seattle/workplace#6).
export const directusOidcClientId = pulumi.output(app.then(({ oidcClientId }) => oidcClientId));
export const directusOidcClientSecret = pulumi.secret(app.then(({ oidcClientSecret }) => oidcClientSecret));

// Authentik makes them superusers, so they can impersonate someone (docs/access.md).
export const directusAdmins = admins;

// Settings -> AI. MCP acts as the signed-in user and adds no access of its own, so it's on for every
// signed-in user, in prod too (cyc-seattle/workplace#6 decision 16, docs/backend.md).
const mcp = config.getBoolean("mcp") ?? false;
new DirectusSettings(
  "directus-settings",
  {
    ...auth,
    settings: {
      mcp_enabled: mcp,
      mcp_oauth_enabled: mcp,
      mcp_oauth_cimd_enabled: mcp,
      mcp_oauth_dcr_enabled: false,
      mcp_allow_deletes: true,
    },
  },
  { dependsOn: [app.then(({ ready }) => ready)] },
);

const crmSchema = new DirectusSchema(
  "crm-schema",
  { ...auth, schema },
  { dependsOn: [app.then(({ ready }) => ready)] },
);

for (const view of defaultViews) {
  new DirectusPreset(`default-view-${view.collection}`, { ...auth, ...view }, { dependsOn: crmSchema });
}
for (const [role, roleId] of [
  ["community", communityRoleId],
  ["team", teamRoleId],
] as const) {
  for (const view of familyViews) {
    new DirectusPreset(
      `default-view-${role}-${view.collection}`,
      { ...auth, ...view, role: roleId },
      { dependsOn: crmSchema },
    );
  }
}

// The hook installs the triggers that keep a frozen Financial Plan from changing; this fails the
// deploy if any planning table lacks one.
new FrozenPlansCheck(
  "frozen-plans-check",
  {
    ...auth,
    fingerprint: fingerprint(frozenPlans),
    schemaHash: createHash("sha256").update(JSON.stringify(schema)).digest("hex"),
  },
  { dependsOn: crmSchema },
);

// The hook installs the catalog's rules, such as a session's Clubspot camp; this fails the deploy if one is missing.
new CatalogRulesCheck(
  "catalog-rules-check",
  {
    ...auth,
    fingerprint: catalogRulesFingerprint(),
    schemaHash: createHash("sha256").update(JSON.stringify(schema)).digest("hex"),
  },
  { dependsOn: crmSchema },
);

for (const rule of crewRules) {
  const name = `${rule.collection}-${rule.action}`;
  permissionRule(
    `crm-crew-${name}`,
    { ...auth, policyId: crewPolicyId, ...rule },
    { dependsOn: crmSchema, aliases: [{ name: `crm-coach-${name}` }] },
  );
}

// Staff has everything Crew has: Crew's own rules, shared rather than copied.
new DirectusAccess("crm-staff-crew", { ...auth, roleId: staffRoleId, policyId: crewPolicyId });

/**
 * Declares a policy once, attached to each of `roleIds`, or to none for one that groups give. Its
 * rules are named by collection and action, and by their fields where a policy has two of a pair.
 */
function declarePolicy(
  prefix: string,
  policy: PolicyData,
  roleIds: pulumi.Input<string>[] = [],
  { isPublic = false } = {},
): void {
  const [roleId, ...others] = roleIds;
  const resource = new DirectusPolicy(
    prefix,
    {
      ...auth,
      ...(roleId !== undefined && { roleId }),
      name: policy.name,
      icon: policy.icon,
      description: policy.description,
    },
    { dependsOn: crmSchema },
  );
  others.forEach((other, index) => {
    new DirectusAccess(`${prefix}-role-${index + 1}`, { ...auth, roleId: other, policyId: resource.policyId });
  });
  if (isPublic) {
    new DirectusAccess(`${prefix}-public`, { ...auth, policyId: resource.policyId });
  }
  const named = new Set<string>();
  for (const rule of policy.rules) {
    let name = `${prefix}-${rule.collection}-${rule.action}`;
    if (named.has(name)) {
      name = `${name}-${(rule.fields ?? []).join("-")}`;
    }
    named.add(name);
    permissionRule(name, { ...auth, policyId: resource.policyId, ...rule }, { dependsOn: crmSchema });
  }
}

// Least privilege for the clubspot-sync machine user (crm-clubspot-sync in
// src/directus/roles.ts): create/read/update on every collection it writes.
// `programs` is deliberately absent, but for the read below: a program is durable and staff-created, and Clubspot has no
// durable program id to derive one from. Withholding the grant makes that a rule the permission
// system enforces, not just one the mapping code happens to follow.
const clubspotSyncCollections = [
  "clubspot_camps",
  "clubspot_sessions",
  "clubspot_classes",
  "clubspot_entry_caps",
  "people",
  "contacts",
  "medical_profiles",
  "clubspot_registrations",
  "clubspot_registration_entries",
  "clubspot_registration_billing",
  "clubspot_custom_field_definitions",
  "clubspot_custom_field_responses",
  "clubspot_participants",
  "contact_points",
  "sync_tasks",
  "sync_runs",
  "audit_findings",
];

for (const collection of clubspotSyncCollections) {
  for (const action of ["create", "read", "update"] as const) {
    permissionRule(
      `crm-clubspot-sync-${collection}-${action}`,
      { ...auth, policyId: clubspotSyncPolicyId, collection, action },
      { dependsOn: crmSchema },
    );
  }
}

// session_classes is a pure join with no status field, so a class a session no longer offers is
// deleted outright instead of cancelled - the one collection that needs the delete action.
for (const action of ["create", "read", "update", "delete"] as const) {
  permissionRule(
    `crm-clubspot-sync-session_classes-${action}`,
    { ...auth, policyId: clubspotSyncPolicyId, collection: "clubspot_session_classes", action },
    { dependsOn: crmSchema },
  );
}

// The calendar-import machine user (src/directus/roles.ts) reads the calendars with a feed, and adds and
// updates their events. It never deletes one: an event the feed drops is marked cancelled.
permissionRule(
  "calendar-import-calendars-read",
  {
    ...auth,
    policyId: calendarImportPolicyId,
    collection: "calendars",
    action: "read",
    fields: ["id", "name", "feed_url", "archived_at"],
  },
  { dependsOn: crmSchema },
);
const calendarImportFields = [
  "id",
  "calendar_id",
  "feed_uid",
  "name",
  "starts_on",
  "ends_on",
  "start_time",
  "end_time",
  "event_url",
  "archived_at",
];
// Only the events a feed owns, on a calendar with a feed that isn't archived. An update changes only what
// the feed sets, never the calendar, the feed ID, or staff's link.
const feedEvents = {
  _and: [
    { feed_uid: { _nnull: true } },
    { calendar_id: { feed_url: { _nnull: true } } },
    { calendar_id: { archived_at: { _null: true } } },
  ],
};
for (const [action, fields] of [
  ["create", calendarImportFields],
  ["read", calendarImportFields],
  ["update", ["name", "starts_on", "ends_on", "start_time", "end_time", "archived_at"]],
] as const) {
  permissionRule(
    `calendar-import-events-${action}`,
    {
      ...auth,
      policyId: calendarImportPolicyId,
      collection: "events",
      action,
      fields: [...fields],
      permissions: feedEvents,
    },
    { dependsOn: crmSchema },
  );
}

// Each sync holds its queues' leases while it runs, and deletes one that has expired or that it's done
// with (cyc-seattle/platform#160).
for (const [name, policyId] of [
  ["clubspot-sync", clubspotSyncPolicyId],
  ["gsuite-sync", gsuiteSyncPolicyId],
] as const) {
  for (const action of ["create", "read", "update", "delete"] as const) {
    permissionRule(
      `crm-${name}-sync_leases-${action}`,
      { ...auth, policyId, collection: "sync_leases", action },
      { dependsOn: crmSchema },
    );
  }
}

// The sync derives registrations and households from the mirrors and guardian links, and deletes one
// whose source is gone.
for (const collection of ["registrations", "households"]) {
  for (const action of ["create", "read", "update", "delete"] as const) {
    permissionRule(
      `crm-clubspot-sync-${collection}-${action}`,
      { ...auth, policyId: clubspotSyncPolicyId, collection, action },
      { dependsOn: crmSchema },
    );
  }
}

// Offerings are the catalog's. The sync reads their links to Clubspot, and keeps their confirmed counts.
permissionRule(
  "crm-clubspot-sync-offerings-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "offerings", action: "read" },
  { dependsOn: crmSchema },
);
// Their sessions give their dates and their link to a Clubspot session (cyc-seattle/platform#430), and the sync
// reports one the naming rules can't name, so it reads what they read.
permissionRule(
  "crm-clubspot-sync-sessions-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "sessions", action: "read" },
  { dependsOn: crmSchema },
);
for (const [collection, fields] of [
  ["products", ["id", "name"]],
  ["race_teams", ["id", "program_group_id"]],
  // It audits that a catalog block's activities are on its date (cyc-seattle/platform#430).
  ["activity_blocks", ["id", "date", "name", "archived_at"]],
  ["activities", ["id", "date", "block_id", "archived_at"]],
] as const) {
  permissionRule(
    `crm-clubspot-sync-${collection}-read`,
    { ...auth, policyId: clubspotSyncPolicyId, collection, action: "read", fields: [...fields] },
    { dependsOn: crmSchema },
  );
}
permissionRule(
  "crm-clubspot-sync-offerings-update",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "offerings",
    action: "update",
    fields: ["confirmed_count"],
  },
  { dependsOn: crmSchema },
);

// A class's program is its offerings' product's, so the sync reads programs, and still never writes one.
permissionRule(
  "crm-clubspot-sync-programs-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "programs", action: "read" },
  { dependsOn: crmSchema },
);

// registration_billing keys on the billing objectId, so a replaced billing object is a delete of
// the old row followed by a create, not an update - see planRegistrationBilling.
permissionRule(
  "crm-clubspot-sync-registration_billing-delete",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "clubspot_registration_billing", action: "delete" },
  { dependsOn: crmSchema },
);

// promoted_fields is staff-maintained configuration, not synced data - the sync only reads it to
// know which custom-field labels feed which people column.
permissionRule(
  "crm-clubspot-sync-promoted_fields-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "clubspot_promoted_fields", action: "read" },
  { dependsOn: crmSchema },
);

// The list of schools is staff's. The sync only matches a form's answer against it.
permissionRule(
  "crm-clubspot-sync-schools-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "schools", action: "read" },
  { dependsOn: crmSchema },
);

// Between staff and Clubspot the latest edit wins (cyc-seattle/platform#157), so the sync reads when
// someone last edited a field it's about to overwrite, and tells its own edits apart by its user's id.
const editHistoryCollections = ["people", "medical_profiles"];
permissionRule(
  "crm-clubspot-sync-revisions-read",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "directus_revisions",
    action: "read",
    fields: ["id", "collection", "item", "delta", "activity"],
    permissions: { collection: { _in: editHistoryCollections } },
  },
  { dependsOn: crmSchema },
);
permissionRule(
  "crm-clubspot-sync-activity-read",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "directus_activity",
    action: "read",
    fields: ["id", "collection", "user", "timestamp"],
    permissions: { collection: { _in: editHistoryCollections } },
  },
  { dependsOn: crmSchema },
);
permissionRule(
  "crm-clubspot-sync-users-read",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "directus_users",
    action: "read",
    fields: ["id", "person_id"],
    permissions: { _or: [{ id: { _eq: "$CURRENT_USER" } }, { person_id: { _nnull: true } }] },
  },
  { dependsOn: crmSchema },
);
// Merging duplicate people moves each duplicate's logins to the person it keeps.
permissionRule(
  "crm-clubspot-sync-users-update",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "directus_users",
    action: "update",
    fields: ["person_id"],
    permissions: { person_id: { _nnull: true } },
  },
  { dependsOn: crmSchema },
);

// google_group_memberships is owned elsewhere - the merge executor only repoints person_id off a
// duplicate onto its keeper (cyc-seattle/isthmia#133).
for (const collection of ["google_group_memberships"]) {
  for (const action of ["read", "update"] as const) {
    permissionRule(
      `crm-clubspot-sync-${collection}-${action}`,
      { ...auth, policyId: clubspotSyncPolicyId, collection, action },
      { dependsOn: crmSchema },
    );
  }
}

// A person merge moves a duplicate's crew member to the person kept, when it's the group's only one.
for (const action of ["read", "update"] as const) {
  permissionRule(
    `crm-clubspot-sync-crew_members-${action}`,
    {
      ...auth,
      policyId: clubspotSyncPolicyId,
      collection: "crew_members",
      action,
      fields: action === "read" ? ["id", "person_id"] : ["person_id"],
    },
    { dependsOn: crmSchema },
  );
}

// A person merge stops while a duplicate is still in a group (src/syncs/clubspot/merge.ts), so
// it reads who is in each one, and changes none of them.
permissionRule(
  "crm-clubspot-sync-group_members-read",
  { ...auth, policyId: clubspotSyncPolicyId, collection: "group_members", action: "read", fields: ["id", "person_id"] },
  { dependsOn: crmSchema },
);

// A person merge stops while a duplicate is named in a Financial Plan's salaried positions, which never
// change once frozen (src/syncs/clubspot/merge.ts), so it reads who each one names, and nothing else.
permissionRule(
  "crm-clubspot-sync-plan_salaried_positions-read",
  {
    ...auth,
    policyId: clubspotSyncPolicyId,
    collection: "plan_salaried_positions",
    action: "read",
    fields: ["id", "person_id"],
  },
  { dependsOn: crmSchema },
);

// A person merge folds a duplicate's own rows onto its keeper, then deletes the duplicate - the
// only deletes clubspot-sync's policy grants (cyc-seattle/isthmia#133).
for (const collection of ["people", "contacts", "contact_points", "medical_profiles"]) {
  permissionRule(
    `crm-clubspot-sync-${collection}-delete`,
    { ...auth, policyId: clubspotSyncPolicyId, collection, action: "delete" },
    { dependsOn: crmSchema },
  );
}

// Least privilege for the gsuite-sync machine user (crm-gsuite-sync in
// src/directus/roles.ts): read on every collection it maps from into Google Groups.
const gsuiteSyncReadCollections = [
  "people",
  "contacts",
  "clubspot_registrations",
  "clubspot_registration_entries",
  "clubspot_classes",
  "clubspot_camps",
  "programs",
];

for (const collection of gsuiteSyncReadCollections) {
  permissionRule(
    `crm-gsuite-sync-${collection}-read`,
    { ...auth, policyId: gsuiteSyncPolicyId, collection, action: "read" },
    { dependsOn: crmSchema },
  );
}

// participants holds guardian and medical answers gsuite-sync has no reason to see - only the
// link back to a person, to find its planned group membership.
permissionRule(
  "crm-gsuite-sync-participants-read",
  {
    ...auth,
    policyId: gsuiteSyncPolicyId,
    collection: "clubspot_participants",
    action: "read",
    fields: ["id", "person_id"],
  },
  { dependsOn: crmSchema },
);

// contact_points holds every email and phone, not only the primary - gsuite-sync reads it to spot
// a live group member whose address is a person's known secondary, not an unexpected one.
permissionRule(
  "crm-gsuite-sync-contact_points-read",
  {
    ...auth,
    policyId: gsuiteSyncPolicyId,
    collection: "contact_points",
    action: "read",
    fields: ["id", "person_id", "kind", "normalized"],
  },
  { dependsOn: crmSchema },
);

// The audit checks each program's product is a program, and that a camp's classes book to one
// revenue account, so it reads only the fields that link a program to its account. A group that
// fills a Google Group needs only its name, its Google Group, and who's in it, never its policies.
for (const [collection, fields] of [
  ["groups", ["id", "name", "google_group_id"]],
  // A race team's group links a class's program to the team, whose Google Group it fills. A group's
  // name only names a team in a finding.
  ["race_teams", ["id", "program_group_id", "google_group_id"]],
  ["program_groups", ["id", "name"]],
  // A term's race team and dates put its holder in the team's group. Never a term's pay.
  ["crew_terms", ["id", "crew_member_id", "race_team_id", "starts_on", "ends_on"]],
  ["crew_members", ["id", "person_id"]],
  ["group_members", ["id", "group_id", "person_id"]],
  ["products", ["id", "name", "kind", "revenue_account_id", "program_area_id"]],
  ["program_areas", ["id", "name", "revenue_account_id"]],
  ["accounts", ["id", "number"]],
] as const) {
  permissionRule(
    `crm-gsuite-sync-${collection}-read`,
    { ...auth, policyId: gsuiteSyncPolicyId, collection, action: "read", fields: [...fields] },
    { dependsOn: crmSchema },
  );
}

// The only collections gsuite-sync writes: its own run queue, the audit findings it raises, the
// groups discovery mirrors out of Workspace, and the memberships it records (cyc-seattle/isthmia#265). No delete: a
// group that vanishes from Workspace is archived. It deletes only the membership row of someone it
// took out when their Crew term ended, so a new term adds them again.
for (const collection of ["sync_tasks", "audit_findings", "google_groups", "google_group_memberships"]) {
  for (const action of ["create", "read", "update"] as const) {
    permissionRule(
      `crm-gsuite-sync-${collection}-${action}`,
      { ...auth, policyId: gsuiteSyncPolicyId, collection, action },
      { dependsOn: crmSchema },
    );
  }
}
permissionRule(
  "crm-gsuite-sync-google_group_memberships-delete",
  { ...auth, policyId: gsuiteSyncPolicyId, collection: "google_group_memberships", action: "delete" },
  { dependsOn: crmSchema },
);

for (const rule of websiteBuild) {
  permissionRule(
    `website-build-${rule.collection}-${rule.action}`,
    { ...auth, policyId: websiteBuildPolicyId, ...rule },
    { dependsOn: crmSchema },
  );
}

// The Community role's policies (./community-rules.ts), which Team, Crew, and Staff have too, so a
// Crew member who is a parent sees what any parent sees.
for (const policy of familyPolicies) {
  declarePolicy(`crm-community-${policy.key}`, policy, [communityRoleId, teamRoleId, crewRoleId, staffRoleId], {
    isPublic: policy.isPublic ?? false,
  });
}

// Everyone who signs in reads Sail Team's links and announcements.
declarePolicy("sail-team-read", sailTeamPolicy, [communityRoleId, teamRoleId, crewRoleId, staffRoleId]);

// Team's own policies. Crew reads every row these do.
for (const policy of teamPolicies) {
  declarePolicy(`crm-team-${policy.key}`, policy, [teamRoleId]);
}

// The policies a group can give, and their companions, attached to no role. The group-policies hook gives them to users.
for (const policy of [...grantable, ...companions]) {
  declarePolicy(`crm-${policy.key}`, policy);
}
