import { describe, expect, it } from "vitest";
import { propose, review, withoutDates, type Offering, type Snapshot } from "../scripts/catalog-sessions.ts";

const NOW = "2026-11-29T00:00:00.000Z";

function offering(id: string, over: Partial<Offering>): Offering {
  return {
    id,
    product_id: "guppies",
    name: "Week 8",
    starts_on: "2026-08-10",
    ends_on: "2026-08-14",
    registration_form_id: null,
    archived_at: null,
    clubspot_class_id: null,
    clubspot_session_id: null,
    session_id: null,
    ...over,
  };
}

function snapshot(offerings: Offering[], planOfferings: Snapshot["planOfferings"] = []): Snapshot {
  return {
    sessions: [
      { id: "cs-w8", camp_id: "camp", name: "August 10 - August 16", start_date: "2026-08-10", end_date: "2026-08-16" },
      { id: "cs-tt", camp_id: "dh", name: "Tuesdays and Thursdays", start_date: "2026-09-08", end_date: "2026-11-01" },
      { id: "cs-tw", camp_id: "dh", name: "Tuesdays and Wednesdays", start_date: "2026-09-08", end_date: "2026-11-01" },
    ],
    forms: [
      { id: "summer", name: "2026 Summer Sailing Camps", clubspot_camp_id: "camp" },
      { id: "fall-dh", name: "2026 Fall Doublehanded Race Team", clubspot_camp_id: "dh" },
    ],
    offerings,
    products: [
      { id: "guppies", name: "Guppies", kind: "program" },
      { id: "teen", name: "Teen Sailing", kind: "program" },
      { id: "kpod", name: "K Pod", kind: "program" },
      { id: "merch", name: "Merchandise", kind: "merchandise" },
    ],
    planOfferings,
    financialPlans: [
      { id: "A", name: "2026 as originally planned", status: "frozen" },
      { id: "N", name: "2026 draft", status: "draft" },
    ],
  };
}

let n = 0;
const ids = () => `s${++n}`;
const clubspot = (session: string) => ({ clubspot_class_id: "class", clubspot_session_id: session });

describe("catalog sessions", () => {
  it("makes one session for a Clubspot session that several programs share", () => {
    const p = propose(
      snapshot([offering("g", clubspot("cs-w8")), offering("t", { product_id: "teen", ...clubspot("cs-w8") })]),
      NOW,
      ids,
    );
    expect(p.sessions).toHaveLength(1);
    expect(p.sessions[0]).toMatchObject({
      name: "Week 8",
      starts_on: "2026-08-10",
      ends_on: "2026-08-14", // the catalog's corrected date, not Clubspot's Aug 16
      registration_form_id: "summer",
      clubspot_session_id: "cs-w8",
    });
    expect(p.sessionOf.get("g")).toBe(p.sessionOf.get("t"));
    expect(p.operations.filter((o) => o.op === "updateMany")).toEqual([
      { op: "updateMany", collection: "offerings", ids: ["g", "t"], patch: { session_id: p.sessions[0]!.id } },
    ]);
  });

  it("merges a plan-made duplicate, unfreezing and refreezing a frozen plan around the move", () => {
    const p = propose(
      snapshot(
        [offering("g", clubspot("cs-w8")), offering("dup", {})],
        [
          { id: "pa", offering_id: "dup", financial_plan_id: "A" },
          { id: "pn", offering_id: "dup", financial_plan_id: "N" },
        ],
      ),
      NOW,
      ids,
    );
    expect(p.merges.map((m) => [m.from.id, m.into.id])).toEqual([["dup", "g"]]);
    expect(p.refrozen.map((f) => f.id)).toEqual(["A"]);
    const ops = p.operations.map((o) =>
      o.op === "create"
        ? `create ${o.row.id}`
        : o.op === "updateMany"
          ? `updateMany ${o.ids.join()}`
          : `${o.op} ${o.id}`,
    );
    expect(ops.indexOf("unfreeze A")).toBeLessThan(ops.indexOf("update pa"));
    expect(ops.indexOf("update pa")).toBeLessThan(ops.indexOf("refreeze A"));
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "offerings",
      id: "dup",
      patch: { archived_at: NOW },
    });
    expect(p.sessionOf.get("dup")).toBe(p.sessionOf.get("g"));
  });

  it("leaves a duplicate in place where its Financial Plan already plans the Clubspot offering", () => {
    const p = propose(
      snapshot(
        [offering("g", clubspot("cs-w8")), offering("dup", {})],
        [
          { id: "pg", offering_id: "g", financial_plan_id: "N" },
          { id: "pn", offering_id: "dup", financial_plan_id: "N" },
        ],
      ),
      NOW,
      ids,
    );
    expect(p.doubled.map((d) => d.planOffering.id)).toEqual(["pn"]);
    expect(p.operations.some((o) => o.op === "update" && o.id === "pn")).toBe(false);
    expect(p.operations.some((o) => o.op === "update" && o.id === "dup" && "archived_at" in o.patch)).toBe(false);
  });

  it("merges nothing when two Clubspot offerings share the dates, such as K Pod's day choices", () => {
    const fall = { product_id: "kpod", starts_on: "2026-09-08", ends_on: "2026-11-01" };
    const p = propose(
      snapshot(
        [
          offering("tt", { ...fall, name: "Tuesdays and Thursdays", ...clubspot("cs-tt") }),
          offering("tw", { ...fall, name: "Tuesdays and Wednesdays", ...clubspot("cs-tw") }),
          offering("planned", { ...fall, name: "Fall" }),
        ],
        [{ id: "pa", offering_id: "planned", financial_plan_id: "A" }],
      ),
      NOW,
      ids,
    );
    expect(p.merges).toEqual([]);
    expect(p.unmerged.map((u) => [u.offering.id, u.candidates.length])).toEqual([["planned", 2]]);
    expect(p.refrozen).toEqual([]);
    expect(review(p, snapshot([])).includes("Name the one to merge into")).toBe(true);
  });

  it("groups the rest into sessions by name and dates, and sells merchandise in a year session", () => {
    const p = propose(
      snapshot([
        offering("g27", { name: "Week 3", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
        offering("t27", { product_id: "teen", name: "Week 3", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
        offering("m", { product_id: "merch", name: "All year", starts_on: "2026-01-01", ends_on: "2026-12-31" }),
      ]),
      NOW,
      ids,
    );
    expect(p.sessions.map((s) => [s.name, s.starts_on, s.ends_on])).toEqual([
      ["Week 3", "2027-07-05", "2027-07-09"],
      ["2026", "2026-01-01", "2026-12-31"],
    ]);
    expect(p.sessionOf.get("g27")).toBe(p.sessionOf.get("t27"));
  });

  it("names a nameless offering after its Clubspot session, and puts an undated one in its plan's year", () => {
    const s = snapshot(
      [
        offering("named-by-clubspot", {
          name: null,
          ...clubspot("cs-tt"),
          product_id: "kpod",
          starts_on: null,
          ends_on: null,
        }),
        offering("undated", { name: null, starts_on: null, ends_on: null }),
      ],
      [{ id: "pu", offering_id: "undated", financial_plan_id: "N" }],
    );
    s.financialPlans = s.financialPlans.map((f) => ({ ...f, fiscal_year: 2027 }));
    const p = propose(s, NOW, ids);
    const sessionOf = (o: string) => p.sessions.find((x) => x.id === p.sessionOf.get(o))!;
    expect(sessionOf("named-by-clubspot")).toMatchObject({
      name: "Tuesdays and Thursdays",
      starts_on: "2026-09-08",
      ends_on: "2026-11-01",
    });
    expect(sessionOf("undated")).toMatchObject({ name: "2027", starts_on: "2027-01-01", ends_on: "2027-12-31" });
    expect(p.undated.map((o) => o.id)).toEqual(["undated"]);
    expect(p.merges).toEqual([]);
    expect(review(p, s)).toContain("No dates");
  });

  it("takes the dates off a name, since the session shows them", () => {
    expect(withoutDates("Weekdays, May 12th - 28th")).toBe("Weekdays");
    expect(withoutDates("Weekends, Sep 19th - Oct 4th")).toBe("Weekends");
    expect(withoutDates("Week 8")).toBe("Week 8");
    expect(withoutDates("Mondays and Wednesdays")).toBe("Mondays and Wednesdays");
  });

  it("does nothing new once every offering has its session", () => {
    const first = propose(snapshot([offering("g", clubspot("cs-w8"))]), NOW, ids);
    const again = propose(
      snapshot([offering("g", { ...clubspot("cs-w8"), session_id: first.sessionOf.get("g")! })]),
      NOW,
      () => first.sessions[0]!.id,
    );
    expect(again.operations.filter((o) => o.op === "update" || o.op === "updateMany")).toEqual([]);
  });
});
