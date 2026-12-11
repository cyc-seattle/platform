import { type CampRow, type ClassRow } from "../../../src/model/clubspot/index.ts";
import { type PersonRow } from "../../../src/model/crm/index.ts";
import { describe, expect, it } from "vitest";
import {
  type AuditTables,
  candidateMemberPeople,
  findClassesWithoutProgram,
  findInvalidEmails,
  findAreaAccountMismatches,
  findMismatchedRevenueAccounts,
  findProgramProductProblems,
  findMissingGroupForArchivedTeamGroup,
  findRaceTeamsWithoutGroup,
  findSecondaryEmailAddresses,
  findStaleMembers,
  findUnexpectedMembers,
  isTeamGroup,
} from "../../../src/syncs/gsuite/audit.ts";

const NO_SECONDARY_EMAILS = new Map<string, string>();
const KNOWN = new Map([
  ["extra@example.com", "person-extra"],
  ["aged-out@example.com", "person-aged-out"],
]);

describe("findUnexpectedMembers", () => {
  it("raises a finding for a live member not in the plan", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: "extra@example.com", role: "MEMBER" }],
      NO_SECONDARY_EMAILS,
      KNOWN,
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "unexpected_member",
        subject: "class@cyccommunitysailing.org",
        detail: "Person person-extra is a member of class@cyccommunitysailing.org but isn't in the plan for it",
      },
    ]);
  });

  it("counts the members at addresses no one in the CRM has, in one finding", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [
        { email: "stranger-1@example.com", role: "MEMBER" },
        { email: "stranger-2@example.com", role: "MEMBER" },
      ],
      NO_SECONDARY_EMAILS,
      KNOWN,
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "unexpected_member",
        subject: "class@cyccommunitysailing.org",
        detail:
          "2 members of class@cyccommunitysailing.org at an address no one in the CRM has, so not in the plan for it",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("stranger");
  });

  it("raises nothing for a member who is in the plan, case- and whitespace-insensitively", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: " Planned@Example.com ", role: "MEMBER" }],
      NO_SECONDARY_EMAILS,
      KNOWN,
    );

    expect(result).toEqual([]);
  });

  it("raises nothing for an unplanned manager, since managers are hand-managed (cyc-seattle/isthmia#156)", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: "coaches@cyccommunitysailing.org", role: "MANAGER" }],
      NO_SECONDARY_EMAILS,
      KNOWN,
    );

    expect(result).toEqual([]);
  });

  it("still raises a finding for an unplanned owner", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: "stray-owner@example.com", role: "OWNER" }],
      NO_SECONDARY_EMAILS,
      KNOWN,
    );

    expect(result.map((finding) => finding.kind)).toEqual(["unexpected_member"]);
  });

  it("raises secondary_email_member, not unexpected_member, for a known secondary address", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: "old-address@example.com", role: "MEMBER" }],
      new Map([["old-address@example.com", "person-1"]]),
      KNOWN,
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "secondary_email_member",
        subject: "class@cyccommunitysailing.org",
        detail:
          "Person person-1 is a member of class@cyccommunitysailing.org by a secondary address, not their primary one",
      },
    ]);
  });

  it("still raises unexpected_member for an address that isn't a known secondary", () => {
    const result = findUnexpectedMembers(
      { email: "class@cyccommunitysailing.org" },
      ["planned@example.com"],
      [{ email: "unknown@example.com", role: "MEMBER" }],
      new Map([["old-address@example.com", "person-1"]]),
      KNOWN,
    );

    expect(result.map((finding) => finding.kind)).toEqual(["unexpected_member"]);
  });
});

describe("findSecondaryEmailAddresses", () => {
  it("returns a planned person's non-primary contact point, not their primary one", () => {
    const result = findSecondaryEmailAddresses(
      [{ id: "person-1", email: "current@example.com" }],
      [
        { person_id: "person-1", kind: "email", normalized: "current@example.com" },
        { person_id: "person-1", kind: "email", normalized: "old-address@example.com" },
      ],
    );

    expect(result).toEqual(new Map([["old-address@example.com", "person-1"]]));
  });

  it("ignores a phone contact point", () => {
    const result = findSecondaryEmailAddresses(
      [{ id: "person-1", email: "current@example.com" }],
      [{ person_id: "person-1", kind: "phone", normalized: "12065550100" }],
    );

    expect(result).toEqual(new Map());
  });

  it("ignores a contact point for a person outside the planned set", () => {
    const result = findSecondaryEmailAddresses(
      [{ id: "person-1", email: "current@example.com" }],
      [{ person_id: "person-2", kind: "email", normalized: "someone-elses-old-address@example.com" }],
    );

    expect(result).toEqual(new Map());
  });
});

describe("findStaleMembers", () => {
  it("raises a finding for a live member in the all plan but not the current one", () => {
    const result = findStaleMembers(
      { email: "class@cyccommunitysailing.org" },
      ["current@example.com"],
      ["current@example.com", "aged-out@example.com"],
      [{ email: "aged-out@example.com", role: "MEMBER" }],
      KNOWN,
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "stale_member",
        subject: "class@cyccommunitysailing.org",
        detail:
          "Person person-aged-out is a member of class@cyccommunitysailing.org from a past season, with no current or upcoming camp",
      },
    ]);
  });

  it("raises nothing for a member who is in the current plan", () => {
    const result = findStaleMembers(
      { email: "class@cyccommunitysailing.org" },
      ["current@example.com"],
      ["current@example.com"],
      [{ email: "current@example.com", role: "MEMBER" }],
      KNOWN,
    );

    expect(result).toEqual([]);
  });

  it("raises nothing for an aged-out manager, since managers are hand-managed (cyc-seattle/isthmia#156)", () => {
    const result = findStaleMembers(
      { email: "class@cyccommunitysailing.org" },
      ["current@example.com"],
      ["current@example.com", "aged-out@example.com"],
      [{ email: "aged-out@example.com", role: "MANAGER" }],
      KNOWN,
    );

    expect(result).toEqual([]);
  });

  it("raises nothing for a member in neither plan - that's unexpected_member's job", () => {
    const result = findStaleMembers(
      { email: "class@cyccommunitysailing.org" },
      [],
      [],
      [{ email: "stranger@example.com", role: "MEMBER" }],
      KNOWN,
    );

    expect(result).toEqual([]);
  });
});

describe("findRaceTeamsWithoutGroup", () => {
  const programGroups = [{ id: "pg-1", name: "Doublehanded Race Team" }];

  it("raises a finding for a race team with no Google Group, by its group's name", () => {
    const result = findRaceTeamsWithoutGroup(
      [{ id: "team-1", program_group_id: "pg-1", google_group_id: null }],
      programGroups,
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "race_team_without_group",
        subject: "team-1",
        detail: 'Race team "Doublehanded Race Team" (team-1) has no Google Group',
      },
    ]);
  });

  it("raises nothing for a race team with a Google Group", () => {
    const result = findRaceTeamsWithoutGroup(
      [{ id: "team-1", program_group_id: "pg-1", google_group_id: "group-1" }],
      programGroups,
    );

    expect(result).toEqual([]);
  });
});

describe("findClassesWithoutProgram", () => {
  function cls(overrides: Partial<ClassRow>): ClassRow {
    return {
      id: "class-1",
      camp_id: "camp-1",
      name: "Optimist",
      program_id: null,
      ...overrides,
    };
  }

  it("raises a finding for a class with no program_id", () => {
    const result = findClassesWithoutProgram([cls({ program_id: null })]);

    expect(result).toEqual([
      {
        source: "clubspot-sync",
        kind: "class_without_program",
        subject: "class-1",
        detail: 'Class "Optimist" (class-1) has no offering in the catalog, or offerings of two programs',
      },
    ]);
  });

  it("raises nothing for a class with a program_id set", () => {
    const result = findClassesWithoutProgram([cls({ program_id: "program-1" })]);

    expect(result).toEqual([]);
  });
});

describe("findMismatchedRevenueAccounts", () => {
  function camp(
    overrides: Partial<Pick<CampRow, "id" | "name" | "clubspot_sales_account">>,
  ): Pick<CampRow, "id" | "name" | "clubspot_sales_account"> {
    return { id: "camp-1", name: "2026 Fall Double-handed", clubspot_sales_account: "4000-YOUTH", ...overrides };
  }

  function cls(overrides: Partial<ClassRow>): ClassRow {
    return { id: "class-1", camp_id: "camp-1", name: "J-Pod", program_id: "program-1", ...overrides };
  }

  const classes = [cls({ id: "class-1", program_id: "program-1" }), cls({ id: "class-2", program_id: "program-2" })];
  const programs = [
    { id: "program-1", product_id: "product-1" },
    { id: "program-2", product_id: "product-2" },
  ];
  const accounts = [
    { id: "account-1", number: "4000-YOUTH" },
    { id: "account-2", number: "4100-ADULT" },
  ];

  function products(first: string | null, second: string | null) {
    return [
      { id: "product-1", revenue_account_id: first, program_area_id: null },
      { id: "product-2", revenue_account_id: second, program_area_id: null },
    ];
  }

  it("raises a finding when a camp's classes map to programs whose products book to two accounts", () => {
    const result = findMismatchedRevenueAccounts(
      [camp({})],
      classes,
      programs,
      products("account-1", "account-2"),
      accounts,
    );

    expect(result).toEqual([
      {
        source: "clubspot-sync",
        kind: "mismatched_revenue_account",
        subject: "camp-1",
        detail:
          'Camp "2026 Fall Double-handed" (camp-1, sales account 4000-YOUTH) has classes mapped to programs whose products book to different revenue accounts: 4000-YOUTH, 4100-ADULT',
      },
    ]);
  });

  it("raises nothing when every class's product books to the same account", () => {
    const result = findMismatchedRevenueAccounts(
      [camp({})],
      classes,
      programs,
      products("account-1", "account-1"),
      accounts,
    );

    expect(result).toEqual([]);
  });

  it("raises nothing when a product has no account", () => {
    expect(findMismatchedRevenueAccounts([camp({})], classes, programs, products("account-1", null), accounts)).toEqual(
      [],
    );
  });

  it("uses a program area's account for a product in the area", () => {
    const inAreas = [
      { id: "product-1", revenue_account_id: "account-2", program_area_id: "area-1" },
      { id: "product-2", revenue_account_id: null, program_area_id: "area-1" },
    ];
    const areas = [{ id: "area-1", revenue_account_id: "account-1" }];
    expect(findMismatchedRevenueAccounts([camp({})], classes, programs, inAreas, accounts, areas)).toEqual([]);
  });
});

describe("findAreaAccountMismatches", () => {
  const areas = [{ id: "area-1", name: "Summer", revenue_account_id: "account-1" }];
  const product = (revenue_account_id: string | null, program_area_id: string | null) => ({
    id: "product-1",
    name: "Guppies",
    revenue_account_id,
    program_area_id,
  });

  it("raises a finding for a product whose own account differs from its area's", () => {
    expect(findAreaAccountMismatches([product("account-2", "area-1")], areas)).toEqual([
      {
        source: "gsuite-sync",
        kind: "revenue_account_differs_from_area",
        subject: "product-1",
        detail:
          'Product "Guppies" (product-1) books to revenue account account-2, but its program area "Summer" books to account-1',
      },
    ]);
  });

  it("raises nothing for the same account, no account, or no area", () => {
    for (const p of [product("account-1", "area-1"), product(null, "area-1"), product("account-2", null)]) {
      expect(findAreaAccountMismatches([p], areas)).toEqual([]);
    }
  });
});

describe("findProgramProductProblems", () => {
  it("raises program_product_wrong_kind for a program whose product isn't a program", () => {
    const result = findProgramProductProblems(
      [{ id: "program-1", name: "Guppies", product_id: "product-1" }],
      [{ id: "product-1", kind: "charter" }],
    );

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "program_product_wrong_kind",
        subject: "program-1",
        detail: 'Program "Guppies" (program-1) has product product-1 of kind charter, not program',
      },
    ]);
  });

  it("raises nothing for a program whose product is a program", () => {
    const result = findProgramProductProblems(
      [{ id: "program-1", name: "Guppies", product_id: "product-1" }],
      [{ id: "product-1", kind: "program" }],
    );

    expect(result).toEqual([]);
  });
});

describe("isTeamGroup", () => {
  it("is true when a race team points at the group", () => {
    expect(isTeamGroup({ id: "group-1" }, [{ google_group_id: "group-1" }])).toBe(true);
  });

  it("is false when no race team points at the group", () => {
    expect(isTeamGroup({ id: "group-1" }, [{ google_group_id: "group-2" }, { google_group_id: null }])).toBe(false);
  });
});

describe("findMissingGroupForArchivedTeamGroup", () => {
  it("raises missing_group for an archived group a race team still points at", () => {
    const result = findMissingGroupForArchivedTeamGroup({ id: "group-1", email: "team@cyccommunitysailing.org" }, true);

    expect(result).toEqual([
      {
        source: "gsuite-sync",
        kind: "missing_group",
        subject: "team@cyccommunitysailing.org",
        detail:
          "google_groups row group-1 for team@cyccommunitysailing.org is archived, but a race team still references it",
      },
    ]);
  });

  it("raises nothing for an archived group no race team points at", () => {
    const result = findMissingGroupForArchivedTeamGroup({ id: "group-1", email: "old@cyccommunitysailing.org" }, false);

    expect(result).toEqual([]);
  });
});

describe("findInvalidEmails", () => {
  it("raises a clubspot-sync finding for an unusable email and nothing for a good, null or empty one", () => {
    const result = findInvalidEmails([
      { id: "p1", email: "206-555-0164" },
      { id: "p2", email: "ok@example.com" },
      { id: "p3", email: null },
      { id: "p4", email: "" },
    ]);

    expect(result).toEqual([
      {
        source: "clubspot-sync",
        kind: "invalid_email",
        subject: "p1",
        detail: "Person p1 has an email that isn't a usable address",
      },
    ]);
  });
});

describe("candidateMemberPeople", () => {
  const now = new Date("2026-09-24T00:00:00Z");

  function person(id: string, email: string): PersonRow {
    return {
      id,
      first_name: id,
      last_name: null,
      email,
      phone: null,
      date_of_birth: null,
      gender: null,
      school: null,
    } as unknown as PersonRow;
  }

  it("includes a current member of a live team group and nobody from an old camp or a program on no team", () => {
    const tables = {
      groups: [{ id: "group-1", email: "j-pod@cyccommunitysailing.org", archived: false }],
      programs: [
        { id: "mapped", name: "J Pod", program_group_id: "pg-j-pod", product_id: "product-1" },
        { id: "groupless", name: "Teen Sailing", program_group_id: "pg-teen", product_id: "product-1" },
      ],
      raceTeams: [{ id: "j-pod", program_group_id: "pg-j-pod", google_group_id: "group-1" }],
      camps: [
        {
          id: "current-camp",
          name: "Fall 2026",
          start_date: null,
          end_date: "2026-11-01",
          clubspot_sales_account: null,
        },
        { id: "old-camp", name: "Spring 2024", start_date: null, end_date: "2024-06-01", clubspot_sales_account: null },
      ],
      classes: [
        { id: "current-class", camp_id: "current-camp", name: "J Pod", program_id: "mapped" },
        { id: "old-class", camp_id: "old-camp", name: "J Pod", program_id: "mapped" },
        { id: "groupless-class", camp_id: "current-camp", name: "Teen", program_id: "groupless" },
      ],
      registrations: [
        { id: "r-current", participant_id: "p-current" },
        { id: "r-old", participant_id: "p-old" },
        { id: "r-groupless", participant_id: "p-groupless-kid" },
      ],
      participants: [
        { id: "p-current", person_id: "current" },
        { id: "p-old", person_id: "old" },
        { id: "p-groupless-kid", person_id: "groupless-kid" },
      ],
      registrationEntries: [
        { id: "e1", registration_id: "r-current", class_id: "current-class", status: "confirmed" },
        { id: "e2", registration_id: "r-old", class_id: "old-class", status: "confirmed" },
        { id: "e3", registration_id: "r-groupless", class_id: "groupless-class", status: "confirmed" },
      ],
      people: [person("current", "206-555-0164"), person("old", "Lastname"), person("groupless-kid", "N/A")],
      contacts: [],
      crewTerms: [],
      crewMembers: [],
      groupMemberships: [],
    } as unknown as AuditTables;

    const ids = candidateMemberPeople(tables, now).map((p) => p.id);
    expect(ids).toEqual(["current"]);
    expect(findInvalidEmails(candidateMemberPeople(tables, now)).map((f) => f.subject)).toEqual(["current"]);
  });

  it("leaves out a person removed from the group, since the sync won't add them back (cyc-seattle/isthmia#265)", () => {
    const tables = {
      groups: [{ id: "group-1", email: "j-pod@cyccommunitysailing.org", archived: false }],
      programs: [{ id: "mapped", name: "J Pod", program_group_id: "pg-j-pod", product_id: "product-1" }],
      raceTeams: [{ id: "j-pod", program_group_id: "pg-j-pod", google_group_id: "group-1" }],
      camps: [],
      classes: [],
      registrations: [],
      participants: [],
      registrationEntries: [],
      people: [person("left", "N/A"), person("stayed", "also bad")],
      contacts: [],
      crewTerms: [
        { crew_member_id: "crew-left", race_team_id: "j-pod", starts_on: null, ends_on: null },
        { crew_member_id: "crew-stayed", race_team_id: "j-pod", starts_on: null, ends_on: null },
      ],
      crewMembers: [
        { id: "crew-left", person_id: "left" },
        { id: "crew-stayed", person_id: "stayed" },
      ],
      groupMemberships: [
        {
          id: "m1",
          group_id: "group-1",
          person_id: "left",
          email: "n/a",
          added_at: "2026-01-01T00:00:00Z",
          removed_at: "2026-02-01T00:00:00Z",
        },
        {
          id: "m2",
          group_id: "group-1",
          person_id: "stayed",
          email: "also bad",
          added_at: "2026-01-01T00:00:00Z",
          removed_at: null,
        },
      ],
    } as unknown as AuditTables;

    expect(candidateMemberPeople(tables, now).map((p) => p.id)).toEqual(["stayed"]);
  });
});
