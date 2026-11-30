import { describe, expect, it } from "vitest";
import {
  type CatalogOffering,
  type PlanOffering,
  type PlanSession,
  propose,
  review,
  type Snapshot,
  withoutProgram,
} from "../scripts/plan-only-offerings.ts";

function catalog(overrides: Partial<CatalogOffering> & Pick<CatalogOffering, "id">): CatalogOffering {
  return {
    product_id: "guppies",
    name: "Week 3",
    starts_on: "2027-06-28",
    ends_on: "2027-07-02",
    archived_at: null,
    clubspot_class_id: null,
    session_id: null,
    ...overrides,
  };
}
function planOffering(overrides: Partial<PlanOffering> & Pick<PlanOffering, "id">): PlanOffering {
  return {
    plan_id: "draft-plan",
    offering_id: null,
    product_id: "guppies",
    plan_session_id: "ps-week-3",
    starts_on: null,
    ends_on: null,
    ...overrides,
  };
}
const week3: PlanSession = {
  id: "ps-week-3",
  plan_id: "draft-plan",
  name: "Week 3",
  starts_on: "2027-06-28",
  ends_on: "2027-07-02",
  session_id: null,
  sort: 1,
};

function snapshot(overrides: Partial<Snapshot>): Snapshot {
  return {
    offerings: [],
    planOfferings: [],
    planSessions: [week3],
    plans: [
      { id: "draft-plan", financial_plan_id: "draft" },
      { id: "frozen-plan", financial_plan_id: "frozen" },
    ],
    financialPlans: [
      { id: "draft", name: "2027 Plan", status: "draft" },
      { id: "frozen", name: "2026 as originally planned", status: "frozen" },
    ],
    products: [
      { id: "guppies", name: "Guppies" },
      { id: "tadpoles", name: "Tadpoles" },
    ],
    programs: [],
    raceTeamGroups: [],
    referenced: [],
    ...overrides,
  };
}

let n = 0;
const ids = () => `new-${++n}`;

describe("withoutProgram", () => {
  it("drops a leading program name, and keeps a name that's only the program", () => {
    expect(withoutProgram("Guppies Week 3", "Guppies")).toBe("Week 3");
    expect(withoutProgram("Week 3", "Guppies")).toBe("Week 3");
    expect(withoutProgram("Guppies", "Guppies")).toBe("Guppies");
  });
});

describe("propose", () => {
  it("clears a plan-only offering from its plan offerings, and deletes it when nothing else references it", () => {
    const p = propose(
      snapshot({
        offerings: [
          catalog({ id: "plan-made" }),
          catalog({ id: "ran", product_id: "tadpoles" }),
          catalog({ id: "actual", clubspot_class_id: "cls", session_id: "s" }),
        ],
        planOfferings: [
          planOffering({ id: "po1", offering_id: "plan-made" }),
          planOffering({ id: "po2", offering_id: "ran", product_id: "tadpoles" }),
          planOffering({ id: "po3", offering_id: "actual" }),
        ],
        referenced: ["ran"],
      }),
      ids,
    );
    expect(p.moved.map((m) => [m.offering.id, m.deleted])).toEqual([
      ["plan-made", true],
      ["ran", false],
    ]);
    expect(p.operations).toEqual([
      { op: "updateMany", collection: "plan_offerings", ids: ["po1", "po2"], patch: { offering_id: null } },
      { op: "delete", collection: "offerings", id: "plan-made" },
      { op: "update", collection: "offerings", id: "ran", patch: { archived_at: expect.any(String) } },
    ]);
  });

  it("gives a plan offering cyc0038 left without them its product and a planned session, shared in its plan", () => {
    const p = propose(
      snapshot({
        planSessions: [],
        offerings: [
          catalog({ id: "g", name: "Guppies Week 4", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
          catalog({ id: "t", product_id: "tadpoles", name: "Week 4", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
        ],
        planOfferings: [
          planOffering({ id: "po1", offering_id: "g", product_id: null, plan_session_id: null }),
          planOffering({ id: "po2", offering_id: "t", product_id: null, plan_session_id: null }),
        ],
      }),
      () => "made",
    );
    expect(p.created).toEqual([expect.objectContaining({ id: "made", name: "Week 4", starts_on: "2027-07-05" })]);
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "plan_offerings",
      id: "po1",
      patch: { product_id: "guppies", plan_session_id: "made", offering_id: null },
    });
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "plan_offerings",
      id: "po2",
      patch: { product_id: "tadpoles", plan_session_id: "made", offering_id: null },
    });
  });

  it("renames a planned session by the rules, and folds it into one with the same name and dates", () => {
    const crude: PlanSession = { ...week3, id: "ps-crude", name: "Tadpoles Week 3", sort: 2 };
    const p = propose(
      snapshot({
        planSessions: [week3, crude],
        offerings: [catalog({ id: "g" }), catalog({ id: "t", product_id: "tadpoles", name: "Tadpoles Week 3" })],
        planOfferings: [
          planOffering({ id: "po1", offering_id: "g" }),
          planOffering({ id: "po2", offering_id: "t", product_id: "tadpoles", plan_session_id: "ps-crude" }),
        ],
      }),
      ids,
    );
    expect(p.renamed.map((r) => [r.from, r.session.name])).toEqual([["Tadpoles Week 3", "Week 3"]]);
    expect(p.merged.map((m) => [m.from.id, m.into.id])).toEqual([["ps-crude", "ps-week-3"]]);
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "plan_offerings",
      id: "po2",
      patch: { plan_session_id: "ps-week-3", offering_id: null },
    });
    expect(p.operations).toContainEqual({ op: "delete", collection: "plan_sessions", id: "ps-crude" });
    expect(p.operations).not.toContainEqual(expect.objectContaining({ collection: "plan_sessions", op: "update" }));
  });

  it("turns a frozen Financial Plan back into a draft first, and freezes it again last", () => {
    const p = propose(
      snapshot({
        planSessions: [{ ...week3, plan_id: "frozen-plan" }],
        offerings: [catalog({ id: "plan-made" })],
        planOfferings: [planOffering({ id: "po1", plan_id: "frozen-plan", offering_id: "plan-made" })],
      }),
      ids,
    );
    expect(p.operations[0]).toEqual({ op: "unfreeze", id: "frozen" });
    expect(p.operations.at(-1)).toEqual({ op: "refreeze", id: "frozen" });
  });

  it("leaves a plan offering with no dates anywhere on its catalog offering, which stays", () => {
    const p = propose(
      snapshot({
        offerings: [catalog({ id: "undated", starts_on: null, ends_on: null })],
        planOfferings: [planOffering({ id: "po1", offering_id: "undated", plan_session_id: null })],
      }),
      ids,
    );
    expect(p.undated.map((po) => po.id)).toEqual(["po1"]);
    expect(p.moved).toEqual([]);
    expect(p.operations).toEqual([]);
  });
});

describe("review", () => {
  it("shows each changed Financial Plan's totals, and flags a frozen one whose totals would change", () => {
    const s = snapshot({
      planSessions: [{ ...week3, plan_id: "frozen-plan" }],
      offerings: [catalog({ id: "plan-made" })],
      planOfferings: [planOffering({ id: "po1", plan_id: "frozen-plan", offering_id: "plan-made" })],
    });
    const p = propose(s, ids);
    const same = { operating_net_cents: 100, fundraising_net_cents: 0, capital_cents: 0, total_cents: 100 };
    const text = review(p, s, [
      { plan: s.financialPlans[1]!, stored: same, now: same, after: { ...same, total_cents: 90 } },
    ]);
    expect(text).toContain("| 2026 as originally planned | frozen | $1 → $1 → $1 |");
    expect(text).toContain("**yes**");
    expect(text).toContain("Turned back into a draft and frozen again:** 2026 as originally planned");
    expect(text).toContain(
      "| Guppies | Week 3 `plan-mad` | 2027-06-28 to 2027-07-02 | Week 3 | 2026 as originally planned | deleted |",
    );
  });
});
