import { type ProgramRow } from "../../model/crm/index.ts";

/** Row shape for the `google_groups` collection: one row per Google Group. See `schemas/gsuite.yaml`. */
export interface GoogleGroupRow {
  id?: string;
  email: string;
  name: string | null;
  /** Name of a `@cyc-seattle/gsuite-sdk` settings template (see `resolveGroupSettingsTemplate`), not
   * the settings themselves - staff pick a name, the settings pass resolves it. */
  settings_template: string | null;
  /** The group this one nests under, e.g. a class group's program group. Unread until the nesting pass. */
  parent_id: string | null;
  /** Mirrored from the Workspace group's own description - set on create, patched when it drifts.
   * One direction only; nothing writes it back to Workspace. */
  description: string | null;
  /** Set by discovery when the group's email no longer appears in Workspace, cleared if it
   * reappears. An archived row keeps its `settings_template` and `parent_id`, but every write pass
   * and most of the audit skip it - see `discovery.ts` and `audit.ts`. */
  archived: boolean;
}

/** Row shape for `google_group_memberships`: one row per person the membership pass has seen in a
 * race team group. A row's state comes from its dates; see `planMembershipWrites`. */
export interface GoogleGroupMembershipRow {
  id?: string;
  group_id: string;
  person_id: string;
  email: string;
  added_at: string;
  removed_at: string | null;
}

/** A program, with the group it's in. A program in a race team's group puts its families in the team's Google Group. */
export type ProgramInGroup = ProgramRow & { program_group_id: string | null };

/**
 * A `race_teams` row. `google_group_id` is a provider extension field, declared in
 * `schemas/gsuite.yaml` rather than `schemas/core.yaml`. Groups hang off race teams only -
 * `clubspot_classes` carries no such field.
 */
export interface RaceTeamRow {
  id?: string;
  program_group_id: string;
  google_group_id: string | null;
}

/** A `program_groups` row, read only for a race team's name. */
export interface ProgramGroupRow {
  id?: string;
  name: string;
}

/** A race team's name for a finding: its program group's, or its id if either row is gone. */
export function raceTeamName(
  teamId: string,
  raceTeams: readonly Pick<RaceTeamRow, "id" | "program_group_id">[],
  programGroups: readonly ProgramGroupRow[],
): string {
  const groupId = raceTeams.find((team) => team.id === teamId)?.program_group_id;
  return programGroups.find((group) => group.id === groupId)?.name ?? `race team ${teamId}`;
}
