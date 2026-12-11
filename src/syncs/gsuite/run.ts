import winston from "winston";
import { type ContactRow, normalizeEmail, type PersonRow } from "../../model/crm/index.ts";
import {
  type CampRow,
  type ClassRow,
  type ParticipantRow,
  type RegistrationEntryRow,
  type RegistrationRow,
} from "../../model/clubspot/index.ts";
import {
  type DirectusClient,
  runQueue,
  type SyncQueue,
  type SyncTaskHandler,
  type SyncTaskRow,
  targetFromKey,
  TaskOrphaned,
  withQueueLease,
} from "../runtime/index.ts";
import { resolveGroupSettingsTemplate } from "@cyc-seattle/gsuite-sdk";
import { type DirectoryReader, runAudit } from "./audit-writer.ts";
import { type SettingsReader } from "./audit-settings.ts";
import {
  type AccessGroupMemberRow,
  type AccessGroupRow,
  accessGroupPeople,
  contestedGoogleGroups,
  googleGroupSources,
  planAccessGroup,
  readAccessGroups,
} from "./access-groups.ts";
import { type MemberAdder, type MemberRemover } from "./directory-writer.ts";
import { type GroupDirectoryReader, runDiscovery } from "./discovery-writer.ts";
import { planMembershipWrites, planTeamGroupRemovals } from "./group-memberships.ts";
import { type MembershipTables, planTeamMemberPeople, readCrew, readRaceTeams } from "./membership.ts";
import { planGroupNesting } from "./nesting.ts";
import { planGroupOwners } from "./owners.ts";
import { type GoogleGroupMembershipRow, type GoogleGroupRow, type ProgramInGroup } from "./schema.ts";
import { planGroupsWithSettings } from "./settings.ts";
import { type SettingsApplier } from "./settings-writer.ts";

const QUEUE = "gsuite-sync";
// Discovery gets its own queue value, not just its own kind, so it can be drained to completion
// before the other passes are even enqueued - `runQueue` claims whatever's due next with no
// notion of priority between kinds sharing one queue, so a shared drain couldn't guarantee this.
const DISCOVERY_QUEUE = "gsuite-sync-discovery";
const DISCOVERY_KIND = "sync_group_discovery";
const RACE_TEAM_MEMBERS_KIND = "sync_race_team_members";
// Programs filled Google Groups before race teams did. A row of this kind a past run left pending is
// cancelled, since `runQueue` stops the whole run on a kind with no handler.
const RETIRED_PROGRAM_MEMBERS_KIND = "sync_program_members";
const ACCESS_GROUP_MEMBERS_KIND = "sync_access_group_members";
const SETTINGS_KIND = "sync_group_settings";
const NESTING_KIND = "sync_group_nesting";
const OWNERS_KIND = "sync_group_owners";
const AUDIT_KIND = "sync_audit_findings";

/** The discovery pass's task, keyed on a fixed target - like the audit pass, it's one Workspace
 * scan each run, not one task per row. */
function discoveryTaskHandler(
  directus: DirectusClient,
  directory: GroupDirectoryReader,
  customer: string,
): SyncTaskHandler {
  return async () => {
    await runDiscovery({ directus, directory, customer });
  };
}

/** Enqueues the one `sync_group_discovery` task each run, on `DISCOVERY_QUEUE` rather than `QUEUE`
 * - see the note on `DISCOVERY_QUEUE`. */
export async function enqueueDiscovery(now: Date, queue: SyncQueue): Promise<string[]> {
  const task = await queue.enqueue({ queue: DISCOVERY_QUEUE, kind: DISCOVERY_KIND, target: "run" }, now);
  return task.id ? [task.id] : [];
}

/** The rows every membership task plans from. Nothing in a run's main queue writes them, so one
 * read serves every race team (cyc-seattle/isthmia#271). */
export interface MembershipSnapshot extends MembershipTables {
  groups: GoogleGroupRow[];
  accessGroups: AccessGroupRow[];
  accessGroupMembers: AccessGroupMemberRow[];
}

async function readMembershipSnapshot(directus: DirectusClient): Promise<MembershipSnapshot> {
  const [
    programs,
    [raceTeams],
    groups,
    classes,
    camps,
    registrationEntries,
    registrations,
    participants,
    people,
    contacts,
    [crewTerms, crewMembers],
    [accessGroups, accessGroupMembers],
  ] = await Promise.all([
    directus.readItems<ProgramInGroup>("programs", { limit: -1 }),
    readRaceTeams(directus),
    directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 }),
    directus.readItems<ClassRow>("clubspot_classes", { limit: -1 }),
    directus.readItems<CampRow>("clubspot_camps", { limit: -1 }),
    directus.readItems<RegistrationEntryRow>("clubspot_registration_entries", { limit: -1 }),
    directus.readItems<RegistrationRow>("clubspot_registrations", { limit: -1 }),
    directus.readItems<Pick<ParticipantRow, "id" | "person_id">>("clubspot_participants", {
      fields: ["id", "person_id"],
      limit: -1,
    }),
    directus.readItems<PersonRow>("people", { limit: -1 }),
    directus.readItems<ContactRow>("contacts", { limit: -1 }),
    readCrew(directus),
    readAccessGroups(directus),
  ]);
  return {
    programs,
    raceTeams,
    groups,
    accessGroups,
    accessGroupMembers,
    classes,
    camps,
    registrationEntries,
    registrations,
    participants,
    people,
    contacts,
    crewTerms,
    crewMembers,
  };
}

/** Reads the snapshot on first use and shares it, but forgets a failed read so the next task retries it. */
export function sharedMembershipSnapshot(directus: DirectusClient): () => Promise<MembershipSnapshot> {
  let snapshot: Promise<MembershipSnapshot> | undefined;
  return () => {
    snapshot ??= readMembershipSnapshot(directus).catch((error: unknown) => {
      snapshot = undefined;
      throw error;
    });
    return snapshot;
  };
}

/** Adds a race team's members to its Google Group, and records who it added and who left. */
async function syncRaceTeamMembers(
  raceTeamId: string,
  directus: DirectusClient,
  directory: DirectoryReader,
  adder: MemberAdder,
  remover: MemberRemover,
  snapshot: () => Promise<MembershipSnapshot>,
  now: Date,
  allowMassRemoval: boolean,
): Promise<void> {
  const { groups, accessGroups, ...tables } = await snapshot();

  const team = tables.raceTeams.find((row) => row.id === raceTeamId);
  const googleGroupId = team?.google_group_id;
  if (!googleGroupId) {
    throw new TaskOrphaned(`Race team ${raceTeamId} has no Google Group; this task should not have been enqueued`);
  }
  const group = groups.find((row) => row.id === googleGroupId);
  if (!group || group.archived) {
    throw new TaskOrphaned(
      `Race team ${raceTeamId} references google_groups id ${googleGroupId}, which is missing or archived`,
    );
  }

  if (contestedGoogleGroups(googleGroupSources(tables.raceTeams, accessGroups)).has(googleGroupId)) {
    throw new TaskOrphaned(`Race team ${raceTeamId}'s Google Group has another source, so neither fills it`);
  }

  const planned = planTeamMemberPeople(raceTeamId, tables, now);
  const [liveMembers, membershipRows] = await Promise.all([
    directory.listMembers(group.email),
    directus.readItems<GoogleGroupMembershipRow>("google_group_memberships", {
      filter: { group_id: { _eq: googleGroupId } },
      limit: -1,
    }),
  ]);

  // Race teams can share a Google Group, so whoever any of them still wants stays.
  const sharing = tables.raceTeams.flatMap((row) => (row.id && row.google_group_id === googleGroupId ? [row.id] : []));
  const removals = planTeamGroupRemovals(sharing, googleGroupId, tables, liveMembers, membershipRows, now);
  const removed = new Set<string>();
  logPlannedRemovals(group.email, removals.remove, removals.massRemoval && !allowMassRemoval);
  if (removals.massRemoval && !allowMassRemoval) {
    // The audit raises `google_group_mass_removal` for it.
    winston.warn("Not taking so many out of a race team's Google Group without --allow-mass-removal", {
      group: group.email,
      count: removals.remove.length,
    });
  } else {
    for (const email of removals.remove) {
      await remover.removeMember(group.email, email);
      removed.add(email);
    }
    for (const id of removals.forget) {
      await directus.deleteItem("google_group_memberships", id);
    }
  }
  const forgotten = new Set(removed.size > 0 ? removals.forget : []);

  const plan = planMembershipWrites(
    googleGroupId,
    planned,
    new Set(
      liveMembers.flatMap((member) =>
        member.email && !removed.has(normalizeEmail(member.email)) ? [member.email] : [],
      ),
    ),
    membershipRows.filter((row) => !row.id || !forgotten.has(row.id)),
    now,
  );

  for (const email of plan.add) {
    await adder.addMember(group.email, email, "MEMBER");
  }
  if (plan.create.length > 0) {
    await directus.createItems<GoogleGroupMembershipRow>("google_group_memberships", plan.create);
  }
  for (const { id, patch } of plan.update) {
    await directus.updateItem<GoogleGroupMembershipRow>("google_group_memberships", id, patch);
  }
}

/**
 * One race team's membership task, per `enqueueRaceTeamGroups`. A worker only ever sees the claimed
 * row, so the handler recovers the race team id `SyncQueue.enqueue` folded into the task's key.
 */
function raceTeamMembersTaskHandler(
  directus: DirectusClient,
  directory: DirectoryReader,
  adder: MemberAdder,
  remover: MemberRemover,
  snapshot: () => Promise<MembershipSnapshot>,
  now: Date,
  allowMassRemoval: boolean,
): SyncTaskHandler {
  return (task: SyncTaskRow) =>
    syncRaceTeamMembers(targetFromKey(task), directus, directory, adder, remover, snapshot, now, allowMassRemoval);
}

/**
 * Enqueues one `sync_race_team_members` task per race team with a Google Group. That's the only
 * gate: a team whose only current activity is a Crew term - off-season, or with no class yet - still
 * needs its term holders synced, so this doesn't require a due class (cyc-seattle/isthmia#149). Which
 * participants get added is `planTeamMembers`'s call, not this one's.
 * `SyncQueue.enqueue`'s composed `key` means a team already queued from a prior run is reset to
 * pending here, not duplicated.
 */
export async function enqueueRaceTeamGroups(now: Date, directus: DirectusClient, queue: SyncQueue): Promise<string[]> {
  const [[raceTeams], groups, [accessGroups]] = await Promise.all([
    readRaceTeams(directus),
    directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 }),
    readAccessGroups(directus),
  ]);
  const archivedGroupIds = new Set(groups.filter((group) => group.archived && group.id).map((group) => group.id));
  const contested = contestedGoogleGroups(googleGroupSources(raceTeams, accessGroups));

  const taskIds: string[] = [];
  for (const team of raceTeams) {
    if (
      !team.id ||
      !team.google_group_id ||
      archivedGroupIds.has(team.google_group_id) ||
      contested.has(team.google_group_id)
    ) {
      continue;
    }
    const task = await queue.enqueue({ queue: QUEUE, kind: RACE_TEAM_MEMBERS_KIND, target: team.id }, now);
    if (task.id) {
      taskIds.push(task.id);
    }
  }
  return taskIds;
}

/**
 * One line per Google Group with how many a run would take out, so a `--dry-run` shows them by group
 * before a change, such as moving Crew terms onto race teams, takes anyone out for real. It counts
 * them rather than naming them, since job output goes to Cloud Logging (cyc-seattle/platform#509).
 */
function logPlannedRemovals(group: string, remove: readonly string[], heldBack: boolean): void {
  if (remove.length > 0) winston.info("Planned removals", { group, count: remove.length, heldBack });
}

/** Makes a CRM group's Google Group hold exactly its members, taking out only plain members. */
async function syncAccessGroupMembers(
  groupId: string,
  directory: DirectoryReader,
  adder: MemberAdder,
  remover: MemberRemover,
  snapshot: () => Promise<MembershipSnapshot>,
  allowMassRemoval: boolean,
): Promise<void> {
  const { raceTeams, groups, accessGroups, accessGroupMembers, people } = await snapshot();
  const accessGroup = accessGroups.find((row) => row.id === groupId);
  if (!accessGroup?.google_group_id) {
    throw new TaskOrphaned(`Group ${groupId} fills no Google Group; this task should not have been enqueued`);
  }
  const googleGroup = groups.find((row) => row.id === accessGroup.google_group_id);
  if (!googleGroup || googleGroup.archived) {
    throw new TaskOrphaned(`Group ${groupId}'s Google Group ${accessGroup.google_group_id} is missing or archived`);
  }
  if (contestedGoogleGroups(googleGroupSources(raceTeams, accessGroups)).has(accessGroup.google_group_id)) {
    throw new TaskOrphaned(`Group ${groupId}'s Google Group has another source, so neither fills it`);
  }

  const plan = await planAccessGroup(
    accessGroupPeople(groupId, accessGroupMembers, people),
    googleGroup.email,
    directory,
  );
  logPlannedRemovals(googleGroup.email, plan.remove, plan.massRemoval && !allowMassRemoval);
  if (plan.massRemoval && !allowMassRemoval) {
    // The audit raises `google_group_mass_removal` for it. Adding is still safe.
    winston.warn("Not taking so many out of a Google Group without --allow-mass-removal", {
      group: googleGroup.email,
      count: plan.remove.length,
    });
  } else {
    for (const email of plan.remove) {
      await remover.removeMember(googleGroup.email, email);
    }
  }
  for (const email of plan.add) {
    await adder.addMember(googleGroup.email, email, "MEMBER");
  }
}

/** Enqueues one `sync_access_group_members` task per CRM group whose Google Group it alone fills. */
export async function enqueueAccessGroups(now: Date, directus: DirectusClient, queue: SyncQueue): Promise<string[]> {
  const [[raceTeams], groups, [accessGroups]] = await Promise.all([
    readRaceTeams(directus),
    directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 }),
    readAccessGroups(directus),
  ]);
  const archived = new Set(groups.filter((group) => group.archived && group.id).map((group) => group.id));
  const contested = contestedGoogleGroups(googleGroupSources(raceTeams, accessGroups));

  const taskIds: string[] = [];
  for (const group of accessGroups) {
    const target = group.google_group_id;
    if (!group.id || !target || archived.has(target) || contested.has(target)) {
      continue;
    }
    const task = await queue.enqueue({ queue: QUEUE, kind: ACCESS_GROUP_MEMBERS_KIND, target: group.id }, now);
    if (task.id) {
      taskIds.push(task.id);
    }
  }
  return taskIds;
}

/** A `google_groups` row's settings task, keyed on its own id. Resolves `settings_template` to a
 * `@cyc-seattle/gsuite-sdk` template by name and applies it - an unrecognized name (a typo, most
 * likely) throws a plain error rather than `TaskOrphaned`, so the task keeps retrying and
 * eventually flags `needs_attention` instead of quietly leaving the group unmanaged. */
function groupSettingsTaskHandler(directus: DirectusClient, applier: SettingsApplier): SyncTaskHandler {
  return async (task: SyncTaskRow) => {
    const groupId = targetFromKey(task);
    const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

    const group = groups.find((row) => row.id === groupId);
    if (!group || group.archived) {
      throw new TaskOrphaned(
        `google_groups row ${groupId} is missing or archived; this task should not have been enqueued`,
      );
    }
    if (group.settings_template == null) {
      throw new TaskOrphaned(
        `google_groups row ${groupId} has no settings_template; this task should not have been enqueued`,
      );
    }

    await applier.patchSettings(group.email, resolveGroupSettingsTemplate(group.settings_template));
  };
}

/** Enqueues one `sync_group_settings` task per `google_groups` row with a `settings_template` set. */
export async function enqueueGroupSettings(now: Date, directus: DirectusClient, queue: SyncQueue): Promise<string[]> {
  const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

  const taskIds: string[] = [];
  for (const group of planGroupsWithSettings(groups)) {
    if (!group.id) {
      continue;
    }
    const task = await queue.enqueue({ queue: QUEUE, kind: SETTINGS_KIND, target: group.id }, now);
    if (task.id) {
      taskIds.push(task.id);
    }
  }
  return taskIds;
}

/** A `google_groups` row's nesting task, keyed on the nesting (child) group's own id - it joins
 * its parent group the same way a person does, per `MemberAdder`. */
function groupNestingTaskHandler(directus: DirectusClient, adder: MemberAdder): SyncTaskHandler {
  return async (task: SyncTaskRow) => {
    const groupId = targetFromKey(task);
    const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

    const [nesting] = planGroupNesting(groups).filter(({ child }) => child.id === groupId);
    if (!nesting) {
      throw new TaskOrphaned(
        `google_groups row ${groupId} has no resolvable parent_id; this task should not have been enqueued`,
      );
    }

    await adder.addMember(nesting.parent.email, nesting.child.email, "MEMBER");
  };
}

/** Enqueues one `sync_group_nesting` task per `google_groups` row whose `parent_id` resolves to
 * another row - see `planGroupNesting`. */
export async function enqueueGroupNesting(now: Date, directus: DirectusClient, queue: SyncQueue): Promise<string[]> {
  const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

  const taskIds: string[] = [];
  for (const { child } of planGroupNesting(groups)) {
    if (!child.id) {
      continue;
    }
    const task = await queue.enqueue({ queue: QUEUE, kind: NESTING_KIND, target: child.id }, now);
    if (task.id) {
      taskIds.push(task.id);
    }
  }
  return taskIds;
}

/** A `google_groups` row's owners task, keyed on its own id. Owners come from `owners`, a config
 * list rather than any CRM row - see `planGroupOwners`. */
function groupOwnersTaskHandler(
  directus: DirectusClient,
  adder: MemberAdder,
  owners: readonly string[],
): SyncTaskHandler {
  return async (task: SyncTaskRow) => {
    const groupId = targetFromKey(task);
    const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

    const group = groups.find((row) => row.id === groupId);
    if (!group || group.archived) {
      throw new TaskOrphaned(
        `google_groups row ${groupId} is missing or archived; this task should not have been enqueued`,
      );
    }

    for (const email of planGroupOwners(owners)) {
      await adder.addMember(group.email, email, "OWNER");
    }
  };
}

/** Enqueues one `sync_group_owners` task per `google_groups` row. */
export async function enqueueGroupOwners(now: Date, directus: DirectusClient, queue: SyncQueue): Promise<string[]> {
  const groups = await directus.readItems<GoogleGroupRow>("google_groups", { limit: -1 });

  const taskIds: string[] = [];
  for (const group of groups) {
    if (!group.id || group.archived) {
      continue;
    }
    const task = await queue.enqueue({ queue: QUEUE, kind: OWNERS_KIND, target: group.id }, now);
    if (task.id) {
      taskIds.push(task.id);
    }
  }
  return taskIds;
}

/** The audit pass's task, keyed on a fixed target - it's one comparison over every group and
 * race team each run, not one task per row like the write passes. */
function auditTaskHandler(
  directus: DirectusClient,
  directory: DirectoryReader,
  settingsReader: SettingsReader,
  groupOwners: readonly string[],
  now: Date,
): SyncTaskHandler {
  return async () => {
    await runAudit({ directus, directory, settings: settingsReader, now, groupOwners });
  };
}

/** Enqueues the one `sync_audit_findings` task each run - see `auditTaskHandler`. Unlike the other
 * `enqueue*` functions, this needs no Directus read: the task's target is fixed, not derived from
 * any row. */
export async function enqueueAudit(now: Date, queue: SyncQueue): Promise<string[]> {
  const task = await queue.enqueue({ queue: QUEUE, kind: AUDIT_KIND, target: "run" }, now);
  return task.id ? [task.id] : [];
}

export interface RunGroupSyncOptions {
  now: Date;
  directus: DirectusClient;
  queue: SyncQueue;
  adder: MemberAdder;
  remover: MemberRemover;
  settingsApplier: SettingsApplier;
  directory: DirectoryReader & GroupDirectoryReader;
  settingsReader: SettingsReader;
  /** Break-glass super-admin emails the owners pass grants OWNER on every group. */
  groupOwners: readonly string[];
  /** The Workspace customer id the discovery pass lists groups for - see `DirectoryClient.listGroups`. */
  customer: string;
  /**
   * Syncs only this race team's Google Group membership, bypassing discovery, the queue, and the
   * other passes, as clubspot-sync's `campId` does for one camp. The features run it in their own process.
   */
  raceTeamId?: string;
  /** Syncs only this CRM group's Google Group, the same way. */
  accessGroupId?: string;
  /**
   * Takes out of a CRM group's Google Group more than `MASS_REMOVAL_LIMIT` members, or all of its
   * plain members. Without it, such a run only adds, and the audit reports it.
   */
  allowMassRemoval?: boolean;
}

export interface RunGroupSyncResult {
  status: "ok" | "failed";
  tasksChecked: number;
  tasksFailed: number;
}

/**
 * One job execution: runs discovery to completion first (its own queue - see `DISCOVERY_QUEUE`),
 * then enqueues every due task across the other four passes (membership, settings, nesting,
 * owners) plus audit, and drains the `gsuite-sync` queue once. Those five share the
 * queue, so they're claimed and run together here rather than through separate drains - `taskKey`
 * composing `queue:kind:target` is what lets a settings task and a members task on the same group
 * coexist without colliding. Each task is isolated from its siblings' failures by the queue's own
 * per-task retry.
 */
export async function runGroupSync(options: RunGroupSyncOptions): Promise<RunGroupSyncResult> {
  const {
    now,
    directus,
    queue,
    adder,
    remover,
    settingsApplier,
    directory,
    settingsReader,
    groupOwners,
    customer,
    raceTeamId,
    accessGroupId,
    allowMassRemoval = false,
  } = options;

  if (accessGroupId !== undefined) {
    try {
      await syncAccessGroupMembers(
        accessGroupId,
        directory,
        adder,
        remover,
        sharedMembershipSnapshot(directus),
        allowMassRemoval,
      );
      return { status: "ok", tasksChecked: 1, tasksFailed: 0 };
    } catch (error) {
      winston.error("Group sync of one CRM group failed", {
        accessGroupId,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
      });
      return { status: "failed", tasksChecked: 1, tasksFailed: 1 };
    }
  }

  if (raceTeamId !== undefined) {
    try {
      await syncRaceTeamMembers(
        raceTeamId,
        directus,
        directory,
        adder,
        remover,
        sharedMembershipSnapshot(directus),
        now,
        allowMassRemoval,
      );
      return { status: "ok", tasksChecked: 1, tasksFailed: 0 };
    } catch (error) {
      winston.error("Group sync of one race team failed", {
        raceTeamId,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
      });
      return { status: "failed", tasksChecked: 1, tasksFailed: 1 };
    }
  }

  let tasksFailed = 0;
  let checkedTaskIds: string[] = [];
  let runError: string | undefined;

  try {
    // Both queues' leases, around the enqueues too: an enqueue resets a task another run holds.
    await withQueueLease(directus, [DISCOVERY_QUEUE, QUEUE], async (signal) => {
      const discoveryEnqueuedIds = await enqueueDiscovery(now, queue);
      const { taskIds: discoveryClaimedIds } = await runQueue(
        directus,
        DISCOVERY_QUEUE,
        {
          [DISCOVERY_KIND]: discoveryTaskHandler(directus, directory, customer),
        },
        signal,
      );

      const enqueued = await Promise.all([
        enqueueRaceTeamGroups(now, directus, queue),
        enqueueAccessGroups(now, directus, queue),
        enqueueGroupSettings(now, directus, queue),
        enqueueGroupNesting(now, directus, queue),
        enqueueGroupOwners(now, directus, queue),
        enqueueAudit(now, queue),
      ]);
      const enqueuedTaskIds = enqueued.flat();

      const snapshot = sharedMembershipSnapshot(directus);
      const { taskIds: claimedTaskIds } = await runQueue(
        directus,
        QUEUE,
        {
          [RACE_TEAM_MEMBERS_KIND]: raceTeamMembersTaskHandler(
            directus,
            directory,
            adder,
            remover,
            snapshot,
            now,
            allowMassRemoval,
          ),
          [RETIRED_PROGRAM_MEMBERS_KIND]: () => {
            throw new TaskOrphaned("Programs no longer fill Google Groups: race teams do");
          },
          [ACCESS_GROUP_MEMBERS_KIND]: (task: SyncTaskRow) =>
            syncAccessGroupMembers(targetFromKey(task), directory, adder, remover, snapshot, allowMassRemoval),
          [SETTINGS_KIND]: groupSettingsTaskHandler(directus, settingsApplier),
          [NESTING_KIND]: groupNestingTaskHandler(directus, adder),
          [OWNERS_KIND]: groupOwnersTaskHandler(directus, adder, groupOwners),
          [AUDIT_KIND]: auditTaskHandler(directus, directory, settingsReader, groupOwners, now),
        },
        signal,
      );

      // The union, not just what this run enqueued: a task the seeder orphaned earlier (its race team
      // or group deleted, say) is claimed and retired here without ever being re-enqueued, and still
      // belongs in what this run reports on - see `TaskOrphaned`.
      checkedTaskIds = [
        ...new Set([...discoveryEnqueuedIds, ...discoveryClaimedIds, ...enqueuedTaskIds, ...claimedTaskIds]),
      ];

      if (checkedTaskIds.length > 0) {
        const [mainTasks, discoveryTasks] = await Promise.all([
          directus.readItems<SyncTaskRow>("sync_tasks", { filter: { queue: { _eq: QUEUE } }, limit: -1 }),
          directus.readItems<SyncTaskRow>("sync_tasks", { filter: { queue: { _eq: DISCOVERY_QUEUE } }, limit: -1 }),
        ]);
        const taskById = new Map(
          [...mainTasks, ...discoveryTasks].filter((task) => task.id).map((task) => [task.id as string, task]),
        );
        // Neither "done" nor "cancelled" is a failure worth surfacing: "cancelled" means the task's
        // own precondition evaporated, not that anything is broken. A task still "pending" is,
        // whether it failed once or has been failing for weeks (`needs_attention`).
        tasksFailed = checkedTaskIds.filter((id) => {
          const status = taskById.get(id)?.status;
          return status !== "done" && status !== "cancelled";
        }).length;
      }
    });
  } catch (error) {
    winston.error("Group sync run failed", {
      error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
    });
    runError = error instanceof Error ? error.message : String(error);
  }

  const status: "ok" | "failed" = runError !== undefined || tasksFailed > 0 ? "failed" : "ok";
  return { status, tasksChecked: checkedTaskIds.length, tasksFailed };
}
