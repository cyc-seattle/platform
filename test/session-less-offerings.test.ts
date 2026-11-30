import { describe, expect, it } from "vitest";
import { planSessions, review, type Offering } from "../scripts/session-less-offerings.ts";

// Every catalog offering gets a session before step 7 (cyc-seattle/platform#430). Every figure is made up.

const offering = (id: string, fields: Partial<Offering> = {}): Offering => ({
  id,
  name: id,
  product_id: { id: "guppies", name: "Guppies", kind: "program" },
  starts_on: "2026-06-22",
  ends_on: "2026-06-26",
  archived_at: null,
  clubspot_class_id: null,
  ...fields,
});
const shirt = { id: "shirt", name: "Club shirt", kind: "merchandise" };
const charter = { id: "charter", name: "J/24 charter", kind: "charter" };

describe("giving every catalog offering a session", () => {
  it("puts merchandise and charters in their year's session, made once and kept if it exists", () => {
    const plan = planSessions(
      [
        offering("shirts-2026", { product_id: shirt, starts_on: "2026-03-01", ends_on: null }),
        offering("charters-2026", { product_id: charter, starts_on: "2026-05-01" }),
        offering("charters-2025", { product_id: charter, starts_on: "2025-05-01" }),
      ],
      [{ id: "year-2025", name: "2025", starts_on: "2025-01-01", ends_on: "2025-12-31" }],
      new Map(),
    );
    expect(plan.outcomes.map((o) => [o.offering.id, o.outcome])).toEqual([
      ["charters-2025", { kind: "year", session: "2025", made: false }],
      ["shirts-2026", { kind: "year", session: "2026", made: true }],
      ["charters-2026", { kind: "year", session: "2026", made: true }],
    ]);
    const made = plan.operations.filter((o) => o.op === "create");
    expect(made).toEqual([
      {
        op: "create",
        collection: "sessions",
        row: {
          id: expect.any(String),
          name: "2026",
          starts_on: "2026-01-01",
          ends_on: "2026-12-31",
          registration_form_id: null,
        },
      },
    ]);
    expect(plan.operations).toContainEqual({
      op: "update",
      collection: "offerings",
      id: "charters-2025",
      patch: { session_id: "year-2025" },
    });
  });

  it("deletes an archived offering with only schedule days, and dates one that sold", () => {
    const plan = planSessions(
      [
        offering("unused", { archived_at: "2026-11-30T00:00:00Z" }),
        offering("sold", { archived_at: "2026-11-30T00:00:00Z", starts_on: "2026-07-01", ends_on: "2026-07-31" }),
      ],
      [],
      new Map([
        ["unused", { "schedule days": 5 }],
        ["sold", { registrations: 3 }],
      ]),
    );
    expect(plan.outcomes.map((o) => [o.offering.id, o.outcome])).toEqual([
      ["unused", { kind: "delete" }],
      ["sold", { kind: "dated", session: "July", made: true }],
    ]);
    expect(plan.operations).toContainEqual({ op: "delete", collection: "offerings", id: "unused" });
  });

  it("leaves a live program, or one with no dates to go by, to the maintainer", () => {
    const plan = planSessions(
      [
        offering("live"),
        offering("undated-shirt", { product_id: shirt, starts_on: null, ends_on: null }),
        offering("undated-sold", { archived_at: "x", starts_on: null, ends_on: null }),
      ],
      [],
      new Map([["undated-sold", { activities: 1 }]]),
    );
    expect(plan.outcomes.map((o) => o.outcome.kind)).toEqual(["decide", "decide", "decide"]);
    expect(plan.operations).toEqual([]);
    expect(review(plan)).toContain("3 need a decision");
  });
});
