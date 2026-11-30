import { describe, expect, it } from "vitest";
import { type DirectusClient } from "../../../src/syncs/runtime/index.ts";
import {
  type CatalogSession,
  type LinkOffering,
  linkSessions,
  planSessionLinks,
  type SessionLinkInput,
} from "../../../src/syncs/clubspot/session-links.ts";

const camps = [
  { id: "summer", name: "2026 Summer Sailing School", start_date: "2026-06-15", end_date: "2026-08-28" },
  { id: "race", name: "Opti Race Team", start_date: "2026-03-01", end_date: "2026-11-30" },
];
const clubspotSessions = [
  { id: "week-1", camp_id: "summer", name: "Week 1 (June 15-19)", start_date: "2026-06-15", end_date: "2026-06-19" },
  { id: "week-3", camp_id: "summer", name: "Week 3 (June 29-Jul 3)", start_date: "2026-06-29", end_date: "2026-07-03" },
  { id: "weekends", camp_id: "race", name: "Weekends Only", start_date: "2026-04-01", end_date: "2026-06-30" },
  { id: "undated", camp_id: "summer", name: "Week 9", start_date: null, end_date: null },
];

function offering(overrides: Partial<LinkOffering> & Pick<LinkOffering, "id">): LinkOffering {
  return {
    product_id: "guppies",
    name: null,
    starts_on: null,
    ends_on: null,
    clubspot_class_id: "class-guppies",
    clubspot_session_id: null,
    session_id: null,
    ...overrides,
  };
}

function input(overrides: Partial<SessionLinkInput>): SessionLinkInput {
  return {
    clubspotSessions,
    camps,
    offerings: [],
    sessions: [],
    forms: [{ id: "form-summer", clubspot_camp_id: "summer" }],
    products: [
      { id: "guppies", name: "Guppies" },
      { id: "opti-race", name: "Opti Race Team" },
    ],
    programs: [{ product_id: "opti-race", program_group_id: "group-race" }],
    raceTeamGroups: ["group-race"],
    ...overrides,
  };
}

let n = 0;
const ids = () => `new-${++n}`;

describe("planSessionLinks", () => {
  it("links an offering to the catalog session for its Clubspot session", () => {
    const week1: CatalogSession = {
      id: "s1",
      name: "Week 1",
      starts_on: "2026-06-15",
      ends_on: "2026-06-19",
      registration_form_id: "form-summer",
      clubspot_session_id: "week-1",
    };
    const plan = planSessionLinks(
      input({ offerings: [offering({ id: "o1", clubspot_session_id: "week-1" })], sessions: [week1] }),
      ids,
    );
    expect(plan.toCreate).toEqual([]);
    expect(plan.links).toEqual([{ offeringId: "o1", sessionId: "s1" }]);
    expect(plan.findings).toEqual([]);
  });

  it("makes a missing session, named by the rules, on its camp's form, and links every offering in it", () => {
    const plan = planSessionLinks(
      input({
        offerings: [
          offering({ id: "o1", clubspot_session_id: "week-3" }),
          offering({
            id: "o2",
            product_id: "tadpoles",
            clubspot_class_id: "class-tadpoles",
            clubspot_session_id: "week-3",
          }),
        ],
      }),
      () => "made",
    );
    expect(plan.toCreate).toEqual([
      {
        id: "made",
        name: "Week 3",
        starts_on: "2026-06-29",
        ends_on: "2026-07-03",
        registration_form_id: "form-summer",
        clubspot_session_id: "week-3",
      },
    ]);
    expect(plan.links).toEqual([
      { offeringId: "o1", sessionId: "made" },
      { offeringId: "o2", sessionId: "made" },
    ]);
  });

  it("dates a session by its offering over Clubspot's, and by its camp when neither has dates", () => {
    const byOffering = planSessionLinks(
      input({
        offerings: [
          offering({ id: "o1", clubspot_session_id: "week-1", starts_on: "2026-06-15", ends_on: "2026-06-18" }),
        ],
      }),
      ids,
    );
    expect(byOffering.toCreate[0]).toMatchObject({ starts_on: "2026-06-15", ends_on: "2026-06-18" });
    const byCamp = planSessionLinks(
      input({ offerings: [offering({ id: "o1", clubspot_session_id: "undated" })] }),
      ids,
    );
    expect(byCamp.toCreate[0]).toMatchObject({ starts_on: "2026-06-15", ends_on: "2026-08-28" });
  });

  it("leaves an offering with no class, or already in its Clubspot session's catalog session, alone", () => {
    const plan = planSessionLinks(
      input({
        offerings: [
          offering({ id: "o1", clubspot_class_id: null, clubspot_session_id: "week-1" }),
          offering({ id: "o2", clubspot_session_id: "week-1", session_id: "s1" }),
        ],
        sessions: [
          {
            id: "s1",
            name: "Week 1",
            starts_on: "2026-06-15",
            ends_on: "2026-06-19",
            registration_form_id: "form-summer",
            clubspot_session_id: "week-1",
          },
        ],
      }),
      ids,
    );
    expect(plan.toCreate).toEqual([]);
    expect(plan.links).toEqual([]);
  });

  it("names a race team's session by its choice, and on a clash with one on its form, adds its dates", () => {
    const existing: CatalogSession = {
      id: "s-old",
      name: "Weekends only",
      starts_on: "2025-04-01",
      ends_on: "2025-06-30",
      registration_form_id: "form-race",
      clubspot_session_id: "old-weekends",
    };
    const plan = planSessionLinks(
      input({
        forms: [{ id: "form-race", clubspot_camp_id: "race" }],
        sessions: [existing],
        offerings: [
          offering({ id: "o-old", product_id: "opti-race", clubspot_session_id: "old-weekends", session_id: "s-old" }),
          offering({ id: "o1", product_id: "opti-race", clubspot_session_id: "weekends" }),
        ],
      }),
      () => "made",
    );
    expect(plan.toCreate[0]).toMatchObject({ name: "Weekends only, Apr 1st - Jun 30th" });
    expect(existing.name).toBe("Weekends only");
  });

  it("raises a finding for a session the rules can't name cleanly, until it's renamed", () => {
    const lesson = {
      id: "lesson",
      camp_id: "privates",
      name: "1 on 1",
      start_date: "2026-06-12",
      end_date: "2026-06-12",
    };
    const twin = { ...lesson, id: "lesson-2" };
    const offerings = [
      offering({ id: "o1", product_id: "privates", clubspot_session_id: "lesson" }),
      offering({ id: "o2", product_id: "privates", clubspot_session_id: "lesson-2" }),
    ];
    const products = [{ id: "privates", name: "Singlehanded Private Lessons" }];
    const forms = [{ id: "form-privates", clubspot_camp_id: "privates" }];
    const plan = planSessionLinks(input({ clubspotSessions: [lesson, twin], offerings, products, forms }), ids);
    expect(plan.toCreate.map((s) => s.name)).toEqual(["Private lesson, Jun 12th", "Private lesson, Jun 12th"]);
    expect(plan.findings.map((f) => f.kind)).toEqual(["session_to_name", "session_to_name"]);

    const made = plan.toCreate.map((s, i) => (i === 0 ? { ...s, name: "Private lesson, Jun 12th, Morning" } : s));
    const later = planSessionLinks(
      input({
        clubspotSessions: [lesson, twin],
        products,
        forms,
        sessions: made,
        offerings: offerings.map((o, i) => ({ ...o, session_id: made[i]!.id })),
      }),
      ids,
    );
    expect(later.findings.map((f) => f.subject)).toEqual([made[1]!.id]);
  });
});

describe("planSessionLinks, as runs go on", () => {
  it("moves an offering whose Clubspot session changed into that session's catalog session, made if need be", () => {
    const week1: CatalogSession = {
      id: "s1",
      name: "Week 1",
      starts_on: "2026-06-15",
      ends_on: "2026-06-19",
      registration_form_id: "form-summer",
      clubspot_session_id: "week-1",
    };
    const plan = planSessionLinks(
      input({
        sessions: [week1],
        offerings: [offering({ id: "o1", clubspot_session_id: "week-3", session_id: "s1" })],
      }),
      () => "made",
    );
    expect(plan.toCreate.map((s) => s.clubspot_session_id)).toEqual(["week-3"]);
    expect(plan.links).toEqual([{ offeringId: "o1", sessionId: "made" }]);
  });

  it("reports an offering with no dates anywhere, which gets no session", () => {
    const camp = { id: "undated-camp", name: "Someday", start_date: null, end_date: null };
    const session = { id: "never", camp_id: "undated-camp", name: "Later", start_date: null, end_date: null };
    const plan = planSessionLinks(
      input({
        camps: [camp],
        clubspotSessions: [session],
        offerings: [offering({ id: "o1", clubspot_session_id: "never" })],
      }),
      ids,
    );
    expect(plan.toCreate).toEqual([]);
    expect(plan.links).toEqual([]);
    expect(plan.findings).toEqual([expect.objectContaining({ kind: "offering_without_session", subject: "o1" })]);
  });

  it("keeps asking to rename a session it named with its dates, run after run", () => {
    const lesson = { id: "a", camp_id: "privates", name: "1 on 1", start_date: "2026-06-12", end_date: "2026-06-12" };
    const twin = { ...lesson, id: "b" };
    const products = [{ id: "privates", name: "Singlehanded Private Lessons" }];
    const forms = [{ id: "form-privates", clubspot_camp_id: "privates" }];
    const privates = [{ id: "privates", name: "Private lessons", start_date: null, end_date: null }];
    const first: CatalogSession = {
      id: "s-a",
      name: "Private lesson, Jun 12th",
      starts_on: "2026-06-12",
      ends_on: "2026-06-12",
      registration_form_id: "form-privates",
      clubspot_session_id: "a",
    };
    const offerings = [
      offering({ id: "o1", product_id: "privates", clubspot_session_id: "a", session_id: "s-a" }),
      offering({ id: "o2", product_id: "privates", clubspot_session_id: "b" }),
    ];
    const run1 = planSessionLinks(
      input({ clubspotSessions: [lesson, twin], camps: privates, products, forms, sessions: [first], offerings }),
      () => "s-b",
    );
    const made = run1.toCreate[0]!;
    expect(made.name).not.toBe(first.name);
    const run2 = planSessionLinks(
      input({
        clubspotSessions: [lesson, twin],
        camps: privates,
        products,
        forms,
        sessions: [first, made],
        offerings: offerings.map((o) => (o.id === "o2" ? { ...o, session_id: "s-b" } : o)),
      }),
      ids,
    );
    const about = (plan: typeof run1) => plan.findings.find((f) => f.subject === "s-b");
    expect(about(run1)).toBeDefined();
    expect(about(run2)).toEqual(about(run1));
  });
});

describe("linkSessions", () => {
  function fake(sessions: CatalogSession[], createFails = false) {
    const created: unknown[] = [];
    const updated: { id: string; patch: unknown }[] = [];
    const rows: Record<string, unknown[]> = {
      offerings: [offering({ id: "o1", clubspot_session_id: "week-3" })],
      sessions,
      registration_forms: [{ id: "form-summer", clubspot_camp_id: "summer" }],
      products: [{ id: "guppies", name: "Guppies" }],
      programs: [],
      race_teams: [],
    };
    const directus = {
      readItems: async (collection: string, query: { filter?: unknown }) =>
        query.filter === undefined ? rows[collection] : [{ id: "theirs" }],
      createItems: async (_: string, items: unknown[]) => {
        if (createFails) throw new Error('Directus -> 400: {"errors":[{"extensions":{"code":"RECORD_NOT_UNIQUE"}}]}');
        created.push(...items);
      },
      updateItem: async (_: string, id: string, patch: unknown) => {
        updated.push({ id, patch });
      },
    };
    return { directus: directus as unknown as DirectusClient, created, updated };
  }

  it("makes the session, then links the offering to it", async () => {
    const { directus, created, updated } = fake([]);
    const result = await linkSessions(directus, { clubspotSessions, camps });
    expect(created).toHaveLength(1);
    expect(updated).toEqual([{ id: "o1", patch: { session_id: (created[0] as CatalogSession).id } }]);
    expect(result).toMatchObject({ sessionsMade: 1, offeringsLinked: 1 });
  });

  it("links to the session another run made first", async () => {
    const { directus, updated } = fake([], true);
    await linkSessions(directus, { clubspotSessions, camps });
    expect(updated).toEqual([{ id: "o1", patch: { session_id: "theirs" } }]);
  });
});
