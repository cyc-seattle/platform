import { describe, expect, it } from "vitest";
import {
  backfill,
  daysIn,
  isCampWeek,
  review,
  timesIn,
  type Offering,
  type Snapshot,
} from "../scripts/backfill-catalog.ts";

const offering = (o: Partial<Offering> & Pick<Offering, "id" | "product_id">): Offering => ({
  name: null,
  starts_on: null,
  ends_on: null,
  capacity: null,
  price_cents: null,
  registration_form_id: null,
  archived_at: null,
  clubspot_class_id: null,
  clubspot_session_id: null,
  ...o,
});

function snapshot(): Snapshot {
  return {
    camps: [
      {
        id: "c24",
        name: "Summer Sailing School 2024",
        start_date: "2024-06-24",
        end_date: "2024-08-30",
        archived: true,
      },
      { id: "c25", name: "Fall 2025", start_date: "2025-09-01", end_date: "2025-11-30", archived: false },
      { id: "c26", name: "Summer 2026", start_date: "2026-06-22", end_date: "2026-08-28", archived: false },
      { id: "test", name: "Test Camp", start_date: "2025-01-01", end_date: "2025-12-31", archived: false },
    ],
    sessions: [
      {
        id: "s24w1",
        camp_id: "c24",
        name: "Week 1",
        start_date: "2024-06-24",
        end_date: "2024-06-28",
        archived: false,
      },
      {
        id: "s24w2",
        camp_id: "c24",
        name: "Week 2",
        start_date: "2024-07-01",
        end_date: "2024-07-05",
        archived: false,
      },
      { id: "s25", camp_id: "c25", name: "Fall", start_date: "2025-09-02", end_date: "2025-11-20", archived: false },
      {
        id: "s26w1",
        camp_id: "c26",
        name: "Week 1",
        start_date: "2026-06-22",
        end_date: "2026-06-26",
        archived: false,
      },
      { id: "st", camp_id: "test", name: "Test", start_date: "2025-02-01", end_date: "2025-02-02", archived: false },
    ],
    classes: [
      { id: "guppies24", camp_id: "c24", name: "Guppies" },
      { id: "hs24", camp_id: "c24", name: "HS Varsity" },
      { id: "fj25", camp_id: "c25", name: "FJ Scrimmage Tue/Thu 4:15-7:30pm" },
      { id: "guppies26", camp_id: "c26", name: "Guppies" },
      { id: "t", camp_id: "test", name: "Testing" },
    ],
    entries: [
      { class_id: "guppies24", session_id: "s24w1", status: "confirmed" },
      { class_id: "guppies24", session_id: "s24w1", status: "confirmed" },
      { class_id: "guppies24", session_id: "s24w2", status: "cancelled" },
      { class_id: "hs24", session_id: "s24w2", status: "confirmed" },
      { class_id: "fj25", session_id: "s25", status: "confirmed" },
      { class_id: "guppies26", session_id: "s26w1", status: "confirmed" },
      { class_id: "t", session_id: "st", status: "confirmed" },
    ],
    caps: [
      { class_id: "guppies24", session_id: "s24w1", cap: 10 },
      { class_id: "guppies24", session_id: "s24w1", cap: 12 },
    ],
    offerings: [
      offering({
        id: "o-guppies26",
        product_id: "p-guppies",
        name: "Week 1",
        starts_on: "2026-06-22",
        ends_on: "2026-06-26",
        clubspot_class_id: "guppies26",
        clubspot_session_id: "s26w1",
        price_cents: 50_000,
      }),
      offering({
        id: "o-plan-frozen",
        product_id: "p-guppies",
        name: "Week 1",
        starts_on: "2026-06-22",
        ends_on: "2026-06-26",
      }),
      offering({
        id: "o-plan-alone",
        product_id: "p-guppies",
        name: "Week 9",
        starts_on: "2026-08-17",
        ends_on: "2026-08-21",
      }),
    ],
    products: [{ id: "p-guppies", name: "Guppies", kind: "program" }],
    programs: [{ id: "guppies", name: "Guppies", product_id: "p-guppies", program_group_id: null }],
    raceTeamGroups: [],
    financialPlans: [
      {
        id: "fp",
        name: "2026 Budget",
        fiscal_year: 2026,
        status: "frozen",
        effective_from: "2026-01-01",
        archived_at: null,
      },
    ],
    plans: [{ id: "plan", financial_plan_id: "fp" }],
    planOfferings: [
      { id: "po1", plan_id: "plan", offering_id: "o-plan-frozen" },
      { id: "po2", plan_id: "plan", offering_id: "o-plan-alone" },
    ],
    planActivities: [22, 23, 24, 25, 26].map((d) => ({
      id: `a${d}`,
      offering_id: "po1",
      date: `2026-06-${d}`,
      start_time: "09:00:00",
      end_time: "15:00:00",
      kind: "practice" as const,
    })),
    schedule: [],
    forms: [],
  };
}

let n = 0;
const ids = () => `id${++n}`;

describe("names", () => {
  it("give days", () => {
    expect(daysIn("Tue/Thu")).toEqual([2, 4]);
    expect(daysIn("Saturdays")).toEqual([6]);
    expect(daysIn("Mon-Fri")).toEqual([1, 2, 3, 4, 5]);
    expect(daysIn("Tuesday and Thursday")).toEqual([2, 4]);
    expect(daysIn("Guppies")).toEqual([]);
  });
  it("give times, with am or pm from the end", () => {
    expect(timesIn("4:15-7:30pm")).toEqual({ start_time: "16:15:00", end_time: "19:30:00", guessed: false });
    expect(timesIn("9-12pm")).toEqual({ start_time: "09:00:00", end_time: "12:00:00", guessed: false });
    expect(timesIn("9am to 3pm")).toEqual({ start_time: "09:00:00", end_time: "15:00:00", guessed: false });
    expect(timesIn("4:15-7:30")).toEqual({ start_time: "16:15:00", end_time: "19:30:00", guessed: true });
  });
  it("don't take ages for times", () => {
    expect(timesIn("Ages 8-12")).toBeUndefined();
  });
});

it("knows a camp week", () => {
  expect(isCampWeek("2024-06-24", "2024-06-28")).toBe(true);
  expect(isCampWeek("2024-06-25", "2024-06-28")).toBe(false);
  expect(isCampWeek("2025-09-02", "2025-11-20")).toBe(false);
});

describe("the backfill", () => {
  const s = snapshot();
  const b = backfill(s, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);

  it("maps each class with sailors to a program, or a new one with its name", () => {
    const of = Object.fromEntries(
      b.mappings.map((m) => [m.cls.id, m.target.kind === "existing" ? m.target.program.id : `new ${m.target.name}`]),
    );
    expect(of).toEqual({
      guppies24: "guppies",
      hs24: "new HS Varsity",
      fj25: "new FJ Scrimmage Tue/Thu 4:15-7:30pm",
      guppies26: "guppies",
    });
    expect(b.newPrograms.every((p) => p.archived)).toBe(true);
  });

  it("leaves out the test camp", () => {
    expect(b.excluded.map((e) => e.why)).toEqual(["a test camp"]);
  });

  it("makes an offering for each class and session with sailors and none", () => {
    expect(b.offerings.map((o) => [o.cls.id, o.session.id, o.sailors, o.row.capacity])).toEqual([
      ["guppies24", "s24w1", 2, 12],
      ["hs24", "s24w2", 1, null],
      ["fj25", "s25", 1, null],
    ]);
  });

  it("leaves the plans' own offerings alone", () => {
    expect(b.operations.map((o) => (o.op === "create" ? o.row.id : o.id))).not.toContain("o-plan-frozen");
    expect(b.schedules.map((x) => x.offeringId)).not.toContain("o-plan-frozen");
  });

  it("schedules from names, and camp weeks from the plan's times", () => {
    const by = Object.fromEntries(b.schedules.map((x) => [x.label, [x.source, x.days.length]]));
    expect(by["FJ Scrimmage Tue/Thu 4:15-7:30pm, Fall (new)"]).toEqual(["name", 2]);
    expect(by["Guppies, Week 1 (new)"]).toEqual(["camp_week_plan", 5]);
    expect(by["HS Varsity, Week 2 (new)"]).toEqual(["blank", 0]);
  });

  it("renames a clinic program to the rule, with its product, unless another has the name", () => {
    const withClinics = snapshot();
    withClinics.products.push(
      { id: "p-oc", name: "Opti Clinics", kind: "program" },
      { id: "p-ic", name: "ILCA Clinics", kind: "program" },
      { id: "p-ipc", name: "ILCA Performance Clinics", kind: "program" },
    );
    withClinics.programs.push(
      { id: "oc", name: "Opti Clinics", product_id: "p-oc", program_group_id: null },
      { id: "ic", name: "ILCA Clinics", product_id: "p-ic", program_group_id: null },
      { id: "ipc", name: "ILCA Performance Clinics", product_id: "p-ipc", program_group_id: null },
    );
    const renamed = backfill(withClinics, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);
    expect(renamed.operations.filter((o) => o.op === "update")).toEqual([
      { op: "update", collection: "programs", id: "oc", patch: { name: "Opti Performance Clinics" } },
      { op: "update", collection: "products", id: "p-oc", patch: { name: "Opti Performance Clinics" } },
    ]);
    expect(renamed.renames.find((r) => r.program.id === "ic")?.clash?.id).toBe("ipc");
    expect(review(renamed, withClinics, "2026-11-29")).toContain('"ILCA Clinics" and "ILCA Performance Clinics"');
  });

  it("writes products and programs before the offerings that use them", () => {
    const order = b.operations.filter((o) => o.op === "create").map((o) => o.collection);
    expect(order.indexOf("offerings")).toBeGreaterThan(order.lastIndexOf("programs"));
    expect(order.indexOf("offering_schedule")).toBeGreaterThan(order.lastIndexOf("offerings"));
  });

  it("reviews every section", () => {
    const text = review(b, s, "2026-11-29");
    for (const heading of ["## What's left", "## (a)", "## (b)", "## (c)", "## Left out"])
      expect(text).toContain(heading);
  });
});
