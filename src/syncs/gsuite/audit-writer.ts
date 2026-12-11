import winston from "winston";
import {
  type AccountRow,
  type ContactPointRow,
  type ContactRow,
  type PersonRow,
  type ProductRow,
  type ProgramAreaRow,
} from "../../model/crm/index.ts";
import {
  type CampRow,
  type ClassRow,
  type ParticipantRow,
  type RegistrationEntryRow,
  type RegistrationRow,
} from "../../model/clubspot/index.ts";
import {
  type AuditFindingRow,
  type DirectusClient,
  fingerprintFinding,
  planAuditFindingWrites,
} from "../runtime/index.ts";
import { type Group, type GroupMember } from "@cyc-seattle/gsuite-sdk";
import {
  AUDIT_FINDING_KINDS,
  type AuditTables,
  candidateMemberPeople,
  findClassesWithoutProgram,
  findContestedGoogleGroups,
  findMassRemoval,
  findInvalidEmails,
  findAreaAccountMismatches,
  findMismatchedRevenueAccounts,
  findProgramProductProblems,
  findMissingGroup,
  findMissingGroupForArchivedTeamGroup,
  findRaceTeamsWithoutGroup,
  findSecondaryEmailAddresses,
  findStaleMembers,
  findUnexpectedMembers,
  type GsuiteAuditFinding,
  isTeamGroup,
  personIdsByEmail,
  plannedGroupMembers,
} from "./audit.ts";
import { findSettingsDrift, type SettingsReader } from "./audit-settings.ts";
import { planTeamGroupRemovals } from "./group-memberships.ts";
import { readCrew, readRaceTeams } from "./membership.ts";
import {
  accessGroupPeople,
  contestedGoogleGroups,
  googleGroupSources,
  planAccessGroup,
  readAccessGroups,
} from "./access-groups.ts";
import { type GoogleGroupMembershipRow, type GoogleGroupRow, type ProgramInGroup, raceTeamName } from "./schema.ts";

/** The slice of `DirectoryClient` the audit pass reads through - narrow enough that a real
 * instance satisfies it structurally, matching `MemberAdder`'s pattern. Reads have no side
 * effects, so unlike `MemberAdder`/`SettingsApplier` there's no dry-run variant: a `--dry-run` run
 * reads live Google state the same as a real one, and only skips the eventual write. */
export interface DirectoryReader {
  getGroup(groupKey: string): Promise<Group | null>;
  listMembers(groupKey: string): Promise<GroupMember[]>;
  /** Finds a member by any address, an alias included - see `planAccessGroup`. */
  getMember(groupKey: string, memberKey: string): Promise<GroupMember | null>;
}

async function readAuditTables(directus: DirectusClient): Promise<AuditTables> {
  const [
    groups,
    classes,
    camps,
    programs,
    [raceTeams, programGroups],
    products,
    programAreas,
    accounts,
    [crewTerms, crewMembers],
    people,
    contacts,
    registrationEntries,
    registrations,
    participants,
    contactPoints,
    groupMemberships,
  ] = await Promise.all([
    directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 }),
    directus.readItems<ClassRow>("clubspot_classes", { limit: -1 }),
    directus.readItems<CampRow>("clubspot_camps", { limit: -1 }),
    directus.readItems<ProgramInGroup>("programs", { limit: -1 }),
    readRaceTeams(directus),
    directus.readItems<Pick<ProductRow, "id" | "name" | "kind" | "revenue_account_id" | "program_area_id">>(
      "products",
      { fields: ["id", "name", "kind", "revenue_account_id", "program_area_id"], limit: -1 },
    ),
    directus.readItems<Pick<ProgramAreaRow, "id" | "name" | "revenue_account_id">>("program_areas", {
      fields: ["id", "name", "revenue_account_id"],
      limit: -1,
    }),
    directus.readItems<Pick<AccountRow, "id" | "number">>("accounts", { fields: ["id", "number"], limit: -1 }),
    readCrew(directus),
    directus.readItems<PersonRow>("people", { limit: -1 }),
    directus.readItems<ContactRow>("contacts", { limit: -1 }),
    directus.readItems<RegistrationEntryRow>("clubspot_registration_entries", { limit: -1 }),
    directus.readItems<RegistrationRow>("clubspot_registrations", { limit: -1 }),
    directus.readItems<Pick<ParticipantRow, "id" | "person_id">>("clubspot_participants", {
      fields: ["id", "person_id"],
      limit: -1,
    }),
    directus.readItems<Pick<ContactPointRow, "person_id" | "kind" | "normalized">>("contact_points", {
      fields: ["person_id", "kind", "normalized"],
      limit: -1,
    }),
    directus.readItems<GoogleGroupMembershipRow>("google_group_memberships", { limit: -1 }),
  ]);

  return {
    groups,
    classes,
    camps,
    programs,
    raceTeams,
    programGroups,
    products,
    programAreas,
    accounts,
    crewTerms,
    crewMembers,
    people,
    contacts,
    registrationEntries,
    registrations,
    participants,
    contactPoints,
    groupMemberships,
  };
}

export interface RunAuditOptions {
  directus: DirectusClient;
  directory: DirectoryReader;
  settings: SettingsReader;
  now: Date;
  groupOwners: readonly string[];
}

/**
 * The whole audit pass: compares live Google state and the canonical model against the plan, and
 * reconciles `audit_findings` with the result (see `planAuditFindingWrites`). Never removes a
 * group member or changes a setting - it only writes findings for a human to act on.
 */
export async function runAudit(options: RunAuditOptions): Promise<void> {
  const { directus, directory, settings, now, groupOwners } = options;
  const tables = await readAuditTables(directus);
  // Computed once for the whole run, not per group: `candidateMemberPeople` is the same
  // active-camp plan for every group's check.
  const candidatePeople = candidateMemberPeople(tables, now);
  const secondaryEmails = findSecondaryEmailAddresses(candidatePeople, tables.contactPoints);
  const known = personIdsByEmail(tables.people, tables.contactPoints);

  const [accessGroups, accessGroupMembers] = await readAccessGroups(directus);
  // Someone in a group that fills a Google Group is skipped there if their email isn't usable, too.
  const groupPeople = accessGroups
    .filter((group) => group.id && group.google_group_id)
    .flatMap((group) => accessGroupPeople(group.id as string, accessGroupMembers, tables.people));
  const reported = new Set(candidatePeople.map((person) => person.id));

  const sources = googleGroupSources(tables.raceTeams, accessGroups);
  const findings: GsuiteAuditFinding[] = [
    ...findContestedGoogleGroups(tables.groups, sources, tables.raceTeams, tables.programGroups, accessGroups),
    ...findRaceTeamsWithoutGroup(tables.raceTeams, tables.programGroups),
    ...findClassesWithoutProgram(tables.classes),
    ...findProgramProductProblems(tables.programs, tables.products),
    ...findMismatchedRevenueAccounts(
      tables.camps,
      tables.classes,
      tables.programs,
      tables.products,
      tables.accounts,
      tables.programAreas,
    ),
    ...findAreaAccountMismatches(tables.products, tables.programAreas),
    ...findInvalidEmails([
      ...candidatePeople,
      ...groupPeople.filter((person) => !reported.has(person.id) && reported.add(person.id)),
    ]),
  ];

  for (const group of tables.groups) {
    // An archived row no longer exists in Workspace, so nothing else about it is checkable - see
    // `findMissingGroupForArchivedTeamGroup`.
    if (group.archived) {
      findings.push(...findMissingGroupForArchivedTeamGroup(group, isTeamGroup(group, tables.raceTeams)));
      continue;
    }

    const liveGroup = await directory.getGroup(group.email);
    findings.push(...findMissingGroup(group, liveGroup !== null));
    if (!liveGroup) {
      continue;
    }

    // A CRM group that would take out so many that the sync waits for someone to allow it.
    const contested = contestedGoogleGroups(sources);
    for (const accessGroup of accessGroups) {
      if (!accessGroup.id || accessGroup.google_group_id !== group.id || contested.has(group.id)) continue;
      const plan = await planAccessGroup(
        accessGroupPeople(accessGroup.id, accessGroupMembers, tables.people),
        group.email,
        directory,
      );
      if (plan.massRemoval) findings.push(findMassRemoval(group, `The group ${accessGroup.name}`, plan.remove.length));
    }

    if (isTeamGroup(group, tables.raceTeams)) {
      const liveMembers = await directory.listMembers(group.email);
      const planned = plannedGroupMembers(group, tables, now, groupOwners);
      findings.push(...findUnexpectedMembers(group, planned.all, liveMembers, secondaryEmails, known));
      findings.push(...findStaleMembers(group, planned.current, planned.all, liveMembers, known));
      // A contested Google Group is filled from no source, so it takes no one out either.
      if (!contested.has(group.id as string)) {
        const sharing = tables.raceTeams.flatMap((team) =>
          team.id && team.google_group_id === group.id ? [team.id] : [],
        );
        const removals = planTeamGroupRemovals(
          sharing,
          group.id as string,
          tables,
          liveMembers,
          tables.groupMemberships,
          now,
        );
        if (removals.massRemoval) {
          const names = sharing.map((id) => raceTeamName(id, tables.raceTeams, tables.programGroups)).join(", ");
          findings.push(findMassRemoval(group, `Ended Crew terms for ${names}`, removals.remove.length));
        }
      }
    }

    // Isolated so the settings-drift check can be dropped, along with the settings write pass,
    // without touching the loop's other findings - see `findSettingsDrift`.
    if (group.settings_template != null) {
      const liveSettings = await settings.getSettings(group.email);
      findings.push(...findSettingsDrift(group, liveSettings));
    }
  }

  const existingRows = await directus.readItems<AuditFindingRow>("audit_findings", { limit: -1 });
  const { toCreate, toResolve, toReopen } = planAuditFindingWrites(findings, existingRows, AUDIT_FINDING_KINDS);

  for (const finding of toCreate) {
    winston.info("Raising audit finding", finding);
  }
  if (toCreate.length > 0) {
    const rows = toCreate.map((finding): Omit<AuditFindingRow, "id"> => ({
      ...finding,
      status: "open",
      fingerprint: fingerprintFinding(finding),
    }));
    await directus.createItems<AuditFindingRow>("audit_findings", rows as AuditFindingRow[]);
  }

  for (const row of toResolve) {
    if (row.id) {
      winston.info("Resolving audit finding", { id: row.id, kind: row.kind, subject: row.subject });
      await directus.updateItem<AuditFindingRow>("audit_findings", row.id, { status: "resolved" });
    }
  }

  for (const row of toReopen) {
    if (row.id) {
      winston.info("Reopening audit finding", { id: row.id, kind: row.kind, subject: row.subject });
      await directus.updateItem<AuditFindingRow>("audit_findings", row.id, { status: "open" });
    }
  }
}
