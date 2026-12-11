import { type CampRow, type ClassRow } from "../../model/clubspot/index.ts";
import {
  type AccountRow,
  type ContactPointRow,
  isValidEmail,
  normalizeEmail,
  type PersonRow,
  type ProductRow,
  type ProgramAreaRow,
  type ProgramRow,
} from "../../model/crm/index.ts";
import { type AuditFindingInput } from "../runtime/index.ts";
import { type GroupMember } from "@cyc-seattle/gsuite-sdk";
import { type AccessGroupRow, contestedGoogleGroups, googleGroupLabel, type GroupSource } from "./access-groups.ts";
import { removedPersonIds } from "./group-memberships.ts";
import { type MembershipTables, planTeamMemberPeople, planTeamMembers } from "./membership.ts";
import { planGroupNesting } from "./nesting.ts";
import { planGroupOwners } from "./owners.ts";
import {
  type GoogleGroupMembershipRow,
  type GoogleGroupRow,
  type ProgramGroupRow,
  type ProgramInGroup,
  type RaceTeamRow,
  raceTeamName,
} from "./schema.ts";

/** Which sync raised a finding. `class_without_program` tags `clubspot-sync` even though this
 * pass computes it - see `findClassesWithoutProgram`. */
export const GSUITE_SYNC_SOURCE = "gsuite-sync";
export const CLUBSPOT_SYNC_SOURCE = "clubspot-sync";

export type AuditFindingKind =
  | "unexpected_member"
  | "secondary_email_member"
  | "stale_member"
  | "settings_drift"
  | "missing_group"
  | "race_team_without_group"
  | "program_without_group"
  | "class_without_program"
  | "mismatched_revenue_account"
  | "program_without_product"
  | "program_product_wrong_kind"
  | "revenue_account_differs_from_area"
  | "invalid_email"
  | "google_group_filled_twice"
  | "google_group_mass_removal";

/** Every kind this pass can raise. Scopes `planAuditFindingWrites` to the rows it owns, so it
 * never resolves a finding some other sync raised. */
export const AUDIT_FINDING_KINDS: readonly AuditFindingKind[] = [
  "unexpected_member",
  "secondary_email_member",
  "stale_member",
  "settings_drift",
  "missing_group",
  "race_team_without_group",
  // No longer raised, now that a race team holds the Google Group, not a program. Listed so the next
  // run resolves any finding still open.
  "program_without_group",
  "class_without_program",
  "mismatched_revenue_account",
  // No longer raised, now that a program requires a product. Listed so the next run resolves any
  // finding still open.
  "program_without_product",
  "program_product_wrong_kind",
  "revenue_account_differs_from_area",
  "invalid_email",
  "google_group_filled_twice",
  "google_group_mass_removal",
];

/** An `audit_findings` input narrowed to the kinds this pass raises - `AuditFindingInput` itself
 * only knows `kind` as a plain string, since `directus` has no knowledge of any sync's kinds. */
export type GsuiteAuditFinding = AuditFindingInput & { kind: AuditFindingKind };

// Group managers are managed by hand until roles have one model (cyc-seattle/isthmia#156), so neither membership
// check audits them. Owners still are: config owners are in the plan, and a stray one is worth a look.
function isAudited(member: GroupMember): boolean {
  return member.role !== "MANAGER";
}

/**
 * Every non-primary email address `contact_points` (kind `email`) knows for a planned person, and
 * whose it is - a person's primary (`people.email`) has its own `contact_points` row too (see
 * `seedContactPoints`), so only a row whose normalized value differs from that primary counts.
 * `people` is narrowed to id and email since that's all this needs.
 */
export function findSecondaryEmailAddresses(
  people: readonly Pick<PersonRow, "id" | "email">[],
  contactPoints: readonly Pick<ContactPointRow, "person_id" | "kind" | "normalized">[],
): Map<string, string> {
  const primaryByPersonId = new Map(
    people.filter((person) => person.id).map((person) => [person.id as string, normalizeEmail(person.email ?? "")]),
  );
  const secondary = new Map<string, string>();
  for (const contactPoint of contactPoints) {
    if (contactPoint.kind !== "email") {
      continue;
    }
    const primary = primaryByPersonId.get(contactPoint.person_id);
    if (primary !== undefined && primary !== contactPoint.normalized) {
      secondary.set(contactPoint.normalized, contactPoint.person_id);
    }
  }
  return secondary;
}

/** Each email address the CRM has, a person's primary or another, and whose it is. */
export function personIdsByEmail(
  people: readonly Pick<PersonRow, "id" | "email">[],
  contactPoints: readonly Pick<ContactPointRow, "person_id" | "kind" | "normalized">[],
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const person of people) {
    if (person.id && person.email) ids.set(normalizeEmail(person.email), person.id);
  }
  for (const contactPoint of contactPoints) {
    if (contactPoint.kind === "email" && !ids.has(contactPoint.normalized)) {
      ids.set(contactPoint.normalized, contactPoint.person_id);
    }
  }
  return ids;
}

/**
 * Names each member the CRM knows by their person's id, and counts the rest, since a finding never
 * holds a person's address or name (cyc-seattle/platform#509).
 */
function membersByPerson(
  emails: readonly string[],
  known: ReadonlyMap<string, string>,
): { personIds: string[]; unknown: number } {
  const personIds = new Set<string>();
  let unknown = 0;
  for (const email of emails) {
    const personId = known.get(email);
    if (personId === undefined) unknown += 1;
    else personIds.add(personId);
  }
  return { personIds: [...personIds].sort(), unknown };
}

function members(count: number): string {
  return count === 1 ? "1 member" : `${count} members`;
}

/**
 * `unexpected_member` findings: a live member of `group` whose email isn't in `plannedEmails` -
 * the union every write pass would ever add there, counting inactive camps too (see
 * `plannedGroupMembers`'s `all` plan). Add-only means nobody already in a group is ever
 * compared against the plan until now; this is where a person who left the team, or was added
 * by hand for reasons the CRM doesn't know about, becomes visible for a human to decide about, not
 * flagged as an error. A member whose only registration is for an inactive camp is `stale_member`
 * instead - see `findStaleMembers`.
 *
 * A member whose address is in `secondaryEmails` - a known non-primary email of some planned
 * person, from `findSecondaryEmailAddresses` - raises `secondary_email_member` instead: what a
 * primary-email change leaves behind in a group, not an unexplained addition.
 *
 * `known` is `personIdsByEmail`: a member the CRM knows gets a finding of their own, by person id,
 * and the rest share one that counts them.
 */
export function findUnexpectedMembers(
  group: Pick<GoogleGroupRow, "email">,
  plannedEmails: readonly string[],
  liveMembers: readonly GroupMember[],
  secondaryEmails: ReadonlyMap<string, string>,
  known: ReadonlyMap<string, string>,
): GsuiteAuditFinding[] {
  const planned = new Set(plannedEmails.map(normalizeEmail));
  const unplanned = liveMembers
    .filter((member) => isAudited(member) && !planned.has(normalizeEmail(member.email)))
    .map((member) => normalizeEmail(member.email));
  const secondary = membersByPerson(
    unplanned.filter((email) => secondaryEmails.has(email)),
    secondaryEmails,
  );
  const { personIds, unknown } = membersByPerson(
    unplanned.filter((email) => !secondaryEmails.has(email)),
    known,
  );
  return [
    ...secondary.personIds.map((personId) => ({
      source: GSUITE_SYNC_SOURCE,
      kind: "secondary_email_member" as const,
      subject: group.email,
      detail: `Person ${personId} is a member of ${group.email} by a secondary address, not their primary one`,
    })),
    ...personIds.map((personId) => ({
      source: GSUITE_SYNC_SOURCE,
      kind: "unexpected_member" as const,
      subject: group.email,
      detail: `Person ${personId} is a member of ${group.email} but isn't in the plan for it`,
    })),
    ...(unknown > 0
      ? [
          {
            source: GSUITE_SYNC_SOURCE,
            kind: "unexpected_member" as const,
            subject: group.email,
            detail: `${members(unknown)} of ${group.email} at an address no one in the CRM has, so not in the plan for it`,
          },
        ]
      : []),
  ];
}

/**
 * `stale_member` findings: a live member of `group` who is in the `all` plan but not the `current`
 * one - a real registration, but only for a camp that has ended or been archived (cyc-seattle/isthmia#265). Add-only
 * means they were added legitimately and are never removed automatically; this is what keeps them
 * from being misreported as `unexpected_member`. Like `findUnexpectedMembers`, it names a member by
 * person id from `known`, and counts the rest.
 */
export function findStaleMembers(
  group: Pick<GoogleGroupRow, "email">,
  currentEmails: readonly string[],
  allEmails: readonly string[],
  liveMembers: readonly GroupMember[],
  known: ReadonlyMap<string, string>,
): GsuiteAuditFinding[] {
  const current = new Set(currentEmails.map(normalizeEmail));
  const all = new Set(allEmails.map(normalizeEmail));
  const stale = liveMembers
    .map((member) => ({ member, email: normalizeEmail(member.email) }))
    .filter(({ member, email }) => isAudited(member) && all.has(email) && !current.has(email))
    .map(({ email }) => email);
  const { personIds, unknown } = membersByPerson(stale, known);
  return [
    ...personIds.map((personId) => ({
      source: GSUITE_SYNC_SOURCE,
      kind: "stale_member" as const,
      subject: group.email,
      detail: `Person ${personId} is a member of ${group.email} from a past season, with no current or upcoming camp`,
    })),
    ...(unknown > 0
      ? [
          {
            source: GSUITE_SYNC_SOURCE,
            kind: "stale_member" as const,
            subject: group.email,
            detail: `${members(unknown)} of ${group.email} at an address no one in the CRM has ${unknown === 1 ? "is" : "are"} from a past season, with no current or upcoming camp`,
          },
        ]
      : []),
  ];
}

/** `missing_group` finding for a `google_groups` row whose address Workspace has no group for. */
export function findMissingGroup(group: Pick<GoogleGroupRow, "id" | "email">, exists: boolean): GsuiteAuditFinding[] {
  if (exists) {
    return [];
  }
  return [
    {
      source: GSUITE_SYNC_SOURCE,
      kind: "missing_group",
      subject: group.email,
      detail: `google_groups row ${group.id ?? "?"} references ${group.email}, which doesn't exist in Workspace`,
    },
  ];
}

/**
 * `missing_group` finding for an archived `google_groups` row a race team still points at.
 * Archiving skips every other check for the row - see `runAudit` - so this is the one thing about
 * an archived row that still needs a human's attention: a team pointing at a group Workspace no
 * longer has.
 */
export function findMissingGroupForArchivedTeamGroup(
  group: Pick<GoogleGroupRow, "id" | "email">,
  isTeamGroup: boolean,
): GsuiteAuditFinding[] {
  if (!isTeamGroup) {
    return [];
  }
  return [
    {
      source: GSUITE_SYNC_SOURCE,
      kind: "missing_group",
      subject: group.email,
      detail: `google_groups row ${group.id ?? "?"} for ${group.email} is archived, but a race team still references it`,
    },
  ];
}

/**
 * `race_team_without_group` findings: a race team with no Google Group. Every race team has one,
 * so its families and coaches get its email, and this makes an omission visible instead of silent.
 */
export function findRaceTeamsWithoutGroup(
  raceTeams: readonly RaceTeamRow[],
  programGroups: readonly ProgramGroupRow[],
): GsuiteAuditFinding[] {
  return raceTeams
    .filter((team) => team.id && !team.google_group_id)
    .map((team) => ({
      source: GSUITE_SYNC_SOURCE,
      kind: "race_team_without_group" as const,
      subject: team.id as string,
      detail: `Race team "${raceTeamName(team.id as string, raceTeams, programGroups)}" (${team.id}) has no Google Group`,
    }));
}

/**
 * `class_without_program` findings: a `clubspot_classes` row with no `program_id`. clubspot-sync sets it
 * from the catalog offerings staff link to the class (cyc-seattle/platform#332), so a class without one has
 * no offering, or offerings of two programs. This is a Clubspot-side gap with nothing to do with a Google
 * Group, so it's tagged `clubspot-sync` rather than `gsuite-sync`, even though this pass is the one
 * computing it today.
 */
export function findClassesWithoutProgram(classes: readonly ClassRow[]): GsuiteAuditFinding[] {
  return classes
    .filter((cls) => cls.id && !cls.program_id)
    .map((cls) => ({
      source: CLUBSPOT_SYNC_SOURCE,
      kind: "class_without_program" as const,
      subject: cls.id as string,
      detail: `Class "${cls.name}" (${cls.id}) has no offering in the catalog, or offerings of two programs`,
    }));
}

/**
 * Everyone the membership pass would try to add right now, across every race team whose group is
 * live: active camps only, so an old registration's bad address isn't reported, and not removed
 * from that group (`google_group_memberships.removed_at`), since the sync won't add them back.
 */
export function candidateMemberPeople(tables: AuditTables, now: Date): PersonRow[] {
  const liveGroupIds = new Set(tables.groups.filter((group) => group.id && !group.archived).map((group) => group.id));
  const people = new Map<string, PersonRow>();
  for (const team of tables.raceTeams) {
    if (!team.id || !team.google_group_id || !liveGroupIds.has(team.google_group_id)) {
      continue;
    }
    const removed = removedPersonIds(team.google_group_id, tables.groupMemberships);
    for (const person of planTeamMemberPeople(team.id, tables, now)) {
      if (!removed.has(person.id as string)) {
        people.set(person.id as string, person);
      }
    }
  }
  return [...people.values()];
}

/**
 * `google_group_filled_twice` findings: a Google Group a CRM group fills along with a race team or
 * another group. The sync fills it from none of them, so it waits for someone to pick one.
 */
export function findContestedGoogleGroups(
  groups: readonly GoogleGroupRow[],
  sources: ReadonlyMap<string, GroupSource[]>,
  raceTeams: readonly RaceTeamRow[],
  programGroups: readonly ProgramGroupRow[],
  accessGroups: readonly AccessGroupRow[],
): GsuiteAuditFinding[] {
  const name = (source: GroupSource): string =>
    "raceTeam" in source
      ? `the race team ${raceTeamName(source.raceTeam, raceTeams, programGroups)}`
      : `the group ${accessGroups.find((group) => group.id === source.group)?.name ?? source.group}`;
  return [...contestedGoogleGroups(sources)].sort().map((id) => {
    const label = googleGroupLabel(groups, id);
    return {
      source: GSUITE_SYNC_SOURCE,
      kind: "google_group_filled_twice" as const,
      subject: label,
      detail: `${label} is filled by ${(sources.get(id) ?? []).map(name).join(" and ")}, so the Google sync fills it from neither until only one does`,
    };
  });
}

/**
 * `google_group_mass_removal` finding: a Google Group the sync would take so many out of, for a CRM
 * group or for ended Crew terms, that it waits for someone to run it with `--allow-mass-removal`.
 */
export function findMassRemoval(
  group: Pick<GoogleGroupRow, "email">,
  /** What would take them out, such as "The group Board of Directors". */
  cause: string,
  count: number,
): GsuiteAuditFinding {
  return {
    source: GSUITE_SYNC_SOURCE,
    kind: "google_group_mass_removal",
    subject: group.email,
    detail: `${cause} would take ${count} out of ${group.email}, so the Google sync waits for someone to allow it`,
  };
}

/**
 * `invalid_email` findings: a person whose `email` isn't a usable address. Membership skips them
 * (see `isValidEmail`), so this is where they surface to be fixed. The caller passes only
 * `candidateMemberPeople`, so nobody outside a current group is reported.
 * Fix it in Directus: clubspot-sync only fills empty `people` fields (cyc-seattle/isthmia#137), so a Clubspot-only
 * correction never lands.
 */
export function findInvalidEmails(people: readonly Pick<PersonRow, "id" | "email">[]): GsuiteAuditFinding[] {
  return people
    .filter((person) => person.id && person.email && person.email.trim() !== "" && !isValidEmail(person.email))
    .map((person) => ({
      source: CLUBSPOT_SYNC_SOURCE,
      kind: "invalid_email" as const,
      subject: person.id as string,
      detail: `Person ${person.id} has an email that isn't a usable address`,
    }));
}

/**
 * `mismatched_revenue_account` findings: a camp whose classes map to programs whose products book
 * to more than one revenue account. A Clubspot Camp has a single sales account
 * (`clubspot_sales_account`), so every class within it should share one. A product with no account
 * isn't mapped yet and doesn't itself count as a conflict - only two or more distinct accounts do. Tagged `clubspot-sync`, the same as
 * `class_without_program`: this is a Clubspot/finance concern, not a Google one, even though this
 * pass computes it.
 */
export function findMismatchedRevenueAccounts(
  camps: readonly Pick<CampRow, "id" | "name" | "clubspot_sales_account">[],
  classes: readonly ClassRow[],
  programs: readonly Pick<ProgramRow, "id" | "product_id">[],
  products: readonly Pick<ProductRow, "id" | "revenue_account_id" | "program_area_id">[],
  accounts: readonly Pick<AccountRow, "id" | "number">[],
  areas: readonly Pick<ProgramAreaRow, "id" | "revenue_account_id">[] = [],
): GsuiteAuditFinding[] {
  const programById = byId(programs);
  const productById = byId(products);
  const accountById = byId(accounts);
  const areaById = byId(areas);
  const accountOf = (programId: string): string | undefined => {
    const productId = programById.get(programId)?.product_id;
    const product = productId === undefined ? undefined : productById.get(productId);
    const area = product?.program_area_id ? areaById.get(product.program_area_id) : undefined;
    const accountId = area?.revenue_account_id ?? product?.revenue_account_id;
    return accountId ? (accountById.get(accountId)?.number ?? accountId) : undefined;
  };

  const findings: GsuiteAuditFinding[] = [];
  for (const camp of camps) {
    if (!camp.id) {
      continue;
    }
    const accounts = new Set<string>();
    for (const cls of classes) {
      if (cls.camp_id !== camp.id || !cls.program_id) {
        continue;
      }
      const account = accountOf(cls.program_id);
      if (account) {
        accounts.add(account);
      }
    }
    if (accounts.size > 1) {
      findings.push({
        source: CLUBSPOT_SYNC_SOURCE,
        kind: "mismatched_revenue_account",
        subject: camp.id,
        detail: `Camp "${camp.name}" (${camp.id}, sales account ${camp.clubspot_sales_account ?? "none"}) has classes mapped to programs whose products book to different revenue accounts: ${[...accounts].sort().join(", ")}`,
      });
    }
  }
  return findings;
}

/**
 * `revenue_account_differs_from_area` findings: a product in a program area books to the area's
 * revenue account, so its own account, if set, should be the same one.
 */
export function findAreaAccountMismatches(
  products: readonly Pick<ProductRow, "id" | "name" | "revenue_account_id" | "program_area_id">[],
  areas: readonly Pick<ProgramAreaRow, "id" | "name" | "revenue_account_id">[],
): GsuiteAuditFinding[] {
  const areaById = byId(areas);
  const findings: GsuiteAuditFinding[] = [];
  for (const product of products) {
    const area = product.program_area_id ? areaById.get(product.program_area_id) : undefined;
    if (!product.id || !area || !product.revenue_account_id || product.revenue_account_id === area.revenue_account_id) {
      continue;
    }
    findings.push({
      source: GSUITE_SYNC_SOURCE,
      kind: "revenue_account_differs_from_area",
      subject: product.id,
      detail: `Product "${product.name}" (${product.id}) books to revenue account ${product.revenue_account_id}, but its program area "${area.name}" books to ${area.revenue_account_id}`,
    });
  }
  return findings;
}

/**
 * `program_product_wrong_kind` findings: a program must be a product of kind `program`, and
 * Directus can't compare a field across collections to enforce it (cyc-seattle/isthmia#213 §2).
 */
export function findProgramProductProblems(
  programs: readonly Pick<ProgramRow, "id" | "name" | "product_id">[],
  products: readonly Pick<ProductRow, "id" | "kind">[],
): GsuiteAuditFinding[] {
  const productById = byId(products);
  const findings: GsuiteAuditFinding[] = [];
  for (const program of programs) {
    if (!program.id) {
      continue;
    }
    const product = productById.get(program.product_id);
    if (product && product.kind !== "program") {
      findings.push({
        source: GSUITE_SYNC_SOURCE,
        kind: "program_product_wrong_kind",
        subject: program.id,
        detail: `Program "${program.name}" (${program.id}) has product ${program.product_id} of kind ${product.kind}, not program`,
      });
    }
  }
  return findings;
}

function byId<T extends { id?: string }>(rows: readonly T[]): Map<string, T> {
  return new Map(rows.filter((row) => row.id).map((row) => [row.id as string, row]));
}

/** Every row the audit pass needs to compute a group's full planned membership, regardless of
 * role - the union of what every write pass would add there. `clubspot_camps` and `programs` carry the
 * extra fields `findMismatchedRevenueAccounts` and `isCampActive` need, on top of what
 * `MembershipTables` itself requires, and `products`, `programAreas` and `accounts` are read only
 * for those checks. `contactPoints` is read only here, for
 * `findSecondaryEmailAddresses` - no write pass needs a person's non-primary addresses. */
export interface AuditTables extends MembershipTables {
  groups: readonly GoogleGroupRow[];
  camps: readonly CampRow[];
  programs: readonly ProgramInGroup[];
  /** Read only to name a race team in a finding. */
  programGroups: readonly ProgramGroupRow[];
  products: readonly Pick<ProductRow, "id" | "name" | "kind" | "revenue_account_id" | "program_area_id">[];
  programAreas: readonly Pick<ProgramAreaRow, "id" | "name" | "revenue_account_id">[];
  accounts: readonly Pick<AccountRow, "id" | "number">[];
  contactPoints: readonly Pick<ContactPointRow, "person_id" | "kind" | "normalized">[];
  groupMemberships: readonly GoogleGroupMembershipRow[];
}

/**
 * A group's planned membership under two views, both reachable from `MembershipTables`: `current`
 * is what a write pass would add today (participants of active camps, plus current Crew terms,
 * nested children, and owners); `all` also counts participants of camps that have ended or been
 * archived. A live member in `all` but not `current` is from a past season rather than never
 * planned - see `findStaleMembers` vs `findUnexpectedMembers`.
 */
export interface PlannedGroupMembers {
  current: string[];
  all: string[];
}

/**
 * Whether some race team points at `group`. Gates both membership auditing - an unmapped group has
 * no plan beyond its owners, so auditing it would report every member as unexpected, including
 * umbrella groups like `race-team@` whose only planned members are nested groups - and, for an
 * archived group, whether `missing_group` is worth raising at all.
 */
export function isTeamGroup(
  group: Pick<GoogleGroupRow, "id">,
  raceTeams: readonly Pick<RaceTeamRow, "google_group_id">[],
): boolean {
  return group.id != null && raceTeams.some((team) => team.google_group_id === group.id);
}

/**
 * Computes both membership views for `group`: race team members (participants, guardians, and Crew
 * terms - see `planTeamMembers`), nested child groups, and owners. This is deliberately
 * the union of every role - `findUnexpectedMembers`/`findStaleMembers` only care whether someone
 * belongs at all, not which role they hold.
 */
export function plannedGroupMembers(
  group: Pick<GoogleGroupRow, "id">,
  tables: AuditTables,
  now: Date,
  groupOwners: readonly string[],
): PlannedGroupMembers {
  const current = new Set<string>();
  const all = new Set<string>();

  for (const team of tables.raceTeams) {
    if (!team.id || team.google_group_id !== group.id) {
      continue;
    }
    for (const email of planTeamMembers(team.id, tables, now)) {
      current.add(email);
      all.add(email);
    }
    for (const email of planTeamMembers(team.id, tables, now, { includeInactiveCamps: true })) {
      all.add(email);
    }
  }

  for (const { child, parent } of planGroupNesting(tables.groups)) {
    if (parent.id === group.id) {
      current.add(normalizeEmail(child.email));
      all.add(normalizeEmail(child.email));
    }
  }

  for (const email of planGroupOwners(groupOwners)) {
    current.add(email);
    all.add(email);
  }

  return { current: [...current], all: [...all] };
}
