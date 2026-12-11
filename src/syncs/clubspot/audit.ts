import { type ParticipantRow } from "../../model/clubspot/index.ts";
import { type AuditFindingInput } from "../runtime/index.ts";
import { type DuplicatePersonGroup } from "./merge.ts";

/** The kinds this run-level detection pass raises (design doc "Merge, unmerge, and review",
 * cyc-seattle/isthmia#133, and cyc-seattle/platform#332). Scopes `planAuditFindingWrites` to the rows it owns, so it never resolves a finding some
 * other sync raised - `class_without_program`, also tagged `source: "clubspot-sync"`, is owned and
 * reconciled by gsuite-sync's own audit pass instead. */
export type AuditFindingKind =
  | "duplicate_person"
  | "unlinked_participant"
  | "offering_differs"
  | "class_without_offering"
  | "session_to_name"
  | "offering_without_session"
  | "block_date_mismatch";

export const AUDIT_FINDING_KINDS: readonly AuditFindingKind[] = [
  "duplicate_person",
  "unlinked_participant",
  "offering_differs",
  "class_without_offering",
  "session_to_name",
  // Raised no more, since every offering has a session (cyc-seattle/platform#430), and listed so open ones resolve.
  "offering_without_session",
  "block_date_mismatch",
];

export type ClubspotSyncAuditFinding = AuditFindingInput & { kind: AuditFindingKind };

const SOURCE = "clubspot-sync";

/**
 * `duplicate_person` findings: one per `findDuplicatePeople` group, `subject` set to its proposed
 * keeper so an approved merge resolves the same finding it was raised from. `detail` lists each
 * member by id, keeper included, and nothing else of them (cyc-seattle/platform#509). It's stable
 * across runs since `group.members` is already sorted by id.
 */
export function findDuplicatePersonFindings(groups: readonly DuplicatePersonGroup[]): ClubspotSyncAuditFinding[] {
  return groups.map((group) => ({
    source: SOURCE,
    kind: "duplicate_person" as const,
    subject: group.keeperId,
    detail: `${group.members.length} people: ${group.members.map((member) => member.id).join(", ")}`,
  }));
}

/**
 * The inverse of `findDuplicatePersonFindings`'s `detail` format: every member id it listed,
 * keeper included. The merge executor uses this to re-read a group's rows from an approved
 * finding, since `detail` - not a structured field - is the only place the group's membership
 * is recorded. It also reads the old format, `<name>: <id> (dob <date>), ...`, which an approved
 * finding raised before cyc-seattle/platform#509 still has.
 */
export function parseDuplicatePersonFindingMemberIds(detail: string): string[] {
  const old = [...detail.matchAll(/(\S+) \(dob [^)]*\)/g)].map((match) => match[1]!);
  if (old.length > 0) return old;
  const listed = /^\d+ people: (.*)$/.exec(detail)?.[1];
  return listed === undefined ? [] : listed.split(", ").filter((id) => id.length > 0);
}

/**
 * `unlinked_participant` findings: a `clubspot_participants` row `person-sync.ts`'s matcher never linked
 * to a person. `detail` carries only the participant's id, which the Data Studio looks up.
 */
export function findUnlinkedParticipantFindings(
  participants: readonly Pick<ParticipantRow, "id" | "person_id">[],
): ClubspotSyncAuditFinding[] {
  return participants
    .filter((participant) => participant.person_id === null)
    .map((participant) => ({
      source: SOURCE,
      kind: "unlinked_participant" as const,
      subject: participant.id,
      detail: participant.id,
    }));
}

/**
 * `block_date_mismatch` findings: a catalog activity block with activities on another day, which Directus can't
 * refuse (cyc-seattle/platform#430). Only live blocks and activities count.
 */
export function findBlockDateMismatches(
  blocks: readonly { id: string; date: string; name: string | null }[],
  activities: readonly { id: string; date: string; block_id: string | null }[],
): ClubspotSyncAuditFinding[] {
  return blocks.flatMap((block) => {
    const away = activities
      .filter((a) => a.block_id === block.id && a.date !== block.date)
      .map((a) => `${a.id} (${a.date})`)
      .sort();
    if (away.length === 0) return [];
    const name = block.name === null ? block.date : `${block.name}, ${block.date}`;
    return [
      {
        source: SOURCE,
        kind: "block_date_mismatch" as const,
        subject: block.id,
        detail: `${name}: activities on another day: ${away.join(", ")}`,
      },
    ];
  });
}
