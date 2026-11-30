import { describe, expect, it } from "vitest";
import { type DirectusClient } from "../../../src/syncs/runtime/index.ts";
import {
  type CatalogSession,
  findSessionsToName,
  type SessionFindingInput,
  sessionNameFindings,
} from "../../../src/syncs/clubspot/session-findings.ts";

const lesson = { id: "a", camp_id: "privates", name: "1 on 1", start_date: "2026-06-12", end_date: "2026-06-12" };
const twin = { ...lesson, id: "b" };
const camps = [{ id: "privates", name: "Private lessons" }];
const products = [{ id: "privates", name: "Singlehanded Private Lessons" }];

/** A catalog session linked to `clubspot`, on the private lessons' form. */
const session = (id: string, clubspot: string, name: string): CatalogSession => ({
  id,
  name,
  starts_on: "2026-06-12",
  ends_on: "2026-06-12",
  registration_form_id: "form-privates",
  clubspot_session_id: clubspot,
});

function input(overrides: Partial<SessionFindingInput>): SessionFindingInput {
  return {
    clubspotSessions: [lesson, twin],
    camps,
    offerings: [],
    sessions: [],
    products,
    programs: [],
    raceTeamGroups: [],
    ...overrides,
  };
}

describe("findSessionsToName", () => {
  const offerings = [
    { id: "o1", product_id: "privates", session_id: "s-a" },
    { id: "o2", product_id: "privates", session_id: "s-b" },
  ];

  it("reports a session the rules can't name cleanly, still under the name they give it, until staff rename it", () => {
    // Two lessons on one form and day, which the rules can't tell apart: staff named one, and the other waits.
    const named = session("s-a", "a", "Private lesson, Jun 12th, Morning");
    const waiting = session("s-b", "b", "Private lesson, Jun 12th");
    const findings = findSessionsToName(input({ sessions: [named, waiting], offerings }));
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([["session_to_name", "s-b"]]);
    const renamed = { ...waiting, name: "Private lesson, Jun 12th, Afternoon" };
    expect(findSessionsToName(input({ sessions: [named, renamed], offerings }))).toEqual([]);
  });

  it("names by Clubspot's session, and reports nothing for a session the rules name cleanly", () => {
    const week = {
      id: "week-3",
      camp_id: "summer",
      name: "Week 3 (June 29-Jul 3)",
      start_date: "2026-06-29",
      end_date: "2026-07-03",
    };
    const findings = findSessionsToName(
      input({
        clubspotSessions: [week],
        camps: [{ id: "summer", name: "2026 Summer Sailing School" }],
        sessions: [{ ...session("s3", "week-3", "Week 3"), starts_on: "2026-06-29", ends_on: "2026-07-03" }],
        offerings: [{ id: "o1", product_id: "guppies", session_id: "s3" }],
        products: [{ id: "guppies", name: "Guppies" }],
      }),
    );
    expect(findings).toEqual([]);
  });

  it("leaves a session with no Clubspot session alone", () => {
    const planned = { ...session("s-a", "a", "Private lesson, Jun 12th"), clubspot_session_id: null };
    expect(findSessionsToName(input({ sessions: [planned, { ...planned, id: "s-b" }], offerings }))).toEqual([]);
  });
});

describe("sessionNameFindings", () => {
  it("reads the offerings, sessions, products, programs and race teams the rules need", async () => {
    const read: string[] = [];
    const rows: Record<string, unknown[]> = {
      offerings: [
        { id: "o1", product_id: "privates", session_id: "s-a" },
        { id: "o2", product_id: "privates", session_id: "s-b" },
      ],
      sessions: [
        session("s-a", "a", "Private lesson, Jun 12th, Morning"),
        session("s-b", "b", "Private lesson, Jun 12th"),
      ],
      products,
      programs: [],
      race_teams: [],
    };
    const directus = {
      readItems: async (collection: string) => {
        read.push(collection);
        return rows[collection];
      },
    } as unknown as DirectusClient;
    const findings = await sessionNameFindings(directus, { clubspotSessions: [lesson, twin], camps });
    expect(read.sort()).toEqual(["offerings", "products", "programs", "race_teams", "sessions"]);
    expect(findings.map((f) => f.subject)).toEqual(["s-b"]);
  });
});
