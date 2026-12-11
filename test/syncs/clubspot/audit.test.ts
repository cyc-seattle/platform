import { describe, it, expect } from "vitest";
import { type AuditFindingRow, fingerprintFinding, planAuditFindingWrites } from "../../../src/syncs/runtime/index.ts";
import { type DuplicatePersonGroup, findDuplicatePeople, type MergePerson } from "../../../src/syncs/clubspot/merge.ts";
import {
  AUDIT_FINDING_KINDS,
  findBlockDateMismatches,
  findDuplicatePersonFindings,
  findUnlinkedParticipantFindings,
  parseDuplicatePersonFindingMemberIds,
} from "../../../src/syncs/clubspot/audit.ts";

function mergePerson(overrides: Partial<MergePerson> & { id: string }): MergePerson {
  return {
    first_name: "Jane",
    last_name: "Doe",
    email: null,
    phone: null,
    date_of_birth: null,
    gender: null,
    street: null,
    city: null,
    state: null,
    postal_code: null,
    school_id: null,
    school: null,
    share_contact: null,
    display_name: null,
    ...overrides,
  };
}

describe("findDuplicatePersonFindings", () => {
  it("lists every member by id, keeper included, and no name, date of birth, email or phone", () => {
    const group: DuplicatePersonGroup = {
      keeperId: "person-1",
      members: [
        { id: "person-1", date_of_birth: "2010-01-01" },
        { id: "person-2", date_of_birth: "2011-02-02" },
      ],
    };

    const [finding] = findDuplicatePersonFindings([group]);

    expect(finding).toMatchObject({ source: "clubspot-sync", kind: "duplicate_person", subject: "person-1" });
    expect(finding!.detail).toBe("2 people: person-1, person-2");
  });

  it("produces the same detail across two calls with the same input, so the fingerprint is stable", () => {
    const group: DuplicatePersonGroup = {
      keeperId: "person-1",
      members: [
        { id: "person-1", date_of_birth: "2010-01-01" },
        { id: "person-2", date_of_birth: null },
      ],
    };

    expect(findDuplicatePersonFindings([group])).toEqual(findDuplicatePersonFindings([group]));
  });
});

describe("parseDuplicatePersonFindingMemberIds", () => {
  it("reads back the member ids a finding lists", () => {
    const [finding] = findDuplicatePersonFindings([
      {
        keeperId: "person-1",
        members: [
          { id: "person-1", date_of_birth: null },
          { id: "person-2", date_of_birth: null },
        ],
      },
    ]);

    expect(parseDuplicatePersonFindingMemberIds(finding!.detail)).toEqual(["person-1", "person-2"]);
  });

  it("reads the old format, which an approved finding may still have", () => {
    expect(parseDuplicatePersonFindingMemberIds("Jane Doe: person-1 (dob unknown), person-2 (dob unknown)")).toEqual([
      "person-1",
      "person-2",
    ]);
  });

  it("reads nothing from a detail in neither format", () => {
    expect(parseDuplicatePersonFindingMemberIds("person-1")).toEqual([]);
  });
});

describe("findUnlinkedParticipantFindings", () => {
  it("raises a finding for a participant with no linked person, carrying only its id", () => {
    const findings = findUnlinkedParticipantFindings([{ id: "participant-1", person_id: null }]);

    expect(findings).toEqual([
      {
        source: "clubspot-sync",
        kind: "unlinked_participant",
        subject: "participant-1",
        detail: "participant-1",
      },
    ]);
  });

  it("raises nothing for a participant that already has a linked person", () => {
    expect(findUnlinkedParticipantFindings([{ id: "participant-1", person_id: "person-1" }])).toEqual([]);
  });
});

describe("reconciling a partly-merged duplicate_person finding", () => {
  it("resolves the reopened finding and raises a fresh one for whatever duplicate remains", () => {
    const originalGroup = findDuplicatePeople(
      [mergePerson({ id: "person-1" }), mergePerson({ id: "person-2" }), mergePerson({ id: "person-3" })],
      new Map(),
    );
    const [originalFinding] = findDuplicatePersonFindings(originalGroup);
    // `finalizeMerge` reopens the finding as-is when a blocked reference stops the delete - person-2
    // merged and was deleted, but person-3's row, and this finding's stale detail naming all three
    // members, are both still here.
    const reopenedFinding: AuditFindingRow = {
      id: "finding-1",
      ...originalFinding!,
      status: "open",
      fingerprint: fingerprintFinding(originalFinding!),
    };

    // This run's detection pass sees current state: person-2 is gone, person-1 and person-3 remain
    // and still share a name.
    const currentGroup = findDuplicatePeople(
      [mergePerson({ id: "person-1" }), mergePerson({ id: "person-3" })],
      new Map(),
    );
    const freshFindings = findDuplicatePersonFindings(currentGroup);

    const { toCreate, toResolve, toReopen } = planAuditFindingWrites(
      freshFindings,
      [reopenedFinding],
      AUDIT_FINDING_KINDS,
    );

    expect(toResolve).toEqual([reopenedFinding]);
    expect(toReopen).toEqual([]);
    expect(toCreate).toEqual([
      expect.objectContaining({
        subject: "person-1",
        detail: "2 people: person-1, person-3",
      }),
    ]);
  });
});

describe("findBlockDateMismatches", () => {
  it("reports a block with activities on another day, and only those activities", () => {
    const findings = findBlockDateMismatches(
      [
        { id: "tuesday", date: "2027-06-22", name: "Doublehanded Tuesday" },
        { id: "fine", date: "2027-06-23", name: null },
      ],
      [
        { id: "a1", date: "2027-06-22", block_id: "tuesday" },
        { id: "a2", date: "2027-06-24", block_id: "tuesday" },
        { id: "a3", date: "2027-06-23", block_id: "fine" },
      ],
    );
    expect(findings).toEqual([
      {
        source: "clubspot-sync",
        kind: "block_date_mismatch",
        subject: "tuesday",
        detail: "Doublehanded Tuesday, 2027-06-22: activities on another day: a2 (2027-06-24)",
      },
    ]);
  });

  it("names an unnamed block by its date", () => {
    const [finding] = findBlockDateMismatches(
      [{ id: "b", date: "2027-06-22", name: null }],
      [{ id: "a", date: "2027-06-21", block_id: "b" }],
    );
    expect(finding?.detail).toBe("2027-06-22: activities on another day: a (2027-06-21)");
  });
});
