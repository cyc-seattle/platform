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
    programGroups: [],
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

  it("renames clinic programs and products to the rule, merges HP Clinics, and lists names now shared", () => {
    const withClinics = snapshot();
    withClinics.camps.push({
      id: "hp",
      name: "2024 High Performance Clinics",
      start_date: "2024-07-01",
      end_date: "2024-08-31",
      archived: true,
    });
    withClinics.sessions.push({
      id: "shp",
      camp_id: "hp",
      name: "Opti HP Jul 29 - Aug 2",
      start_date: "2024-07-29",
      end_date: "2024-08-02",
      archived: false,
    });
    withClinics.classes.push({ id: "ohp", camp_id: "hp", name: "Optimist HP Clinics with Mateo" });
    withClinics.entries.push({ class_id: "ohp", session_id: "shp", status: "confirmed" });
    withClinics.products.push(
      { id: "p-opc", name: "Opti Clinics", kind: "program" },
      { id: "p-ic", name: "ILCA Clinics", kind: "program" },
      { id: "p-ipc", name: "ILCA Performance Clinics", kind: "program" },
      { id: "p-hp", name: "HP Clinics", kind: "program" },
    );
    withClinics.programs.push(
      // Renamed already, but its product wasn't.
      { id: "opc", name: "Opti Performance Clinics", product_id: "p-opc", program_group_id: null },
      { id: "ic", name: "ILCA Clinics", product_id: "p-ic", program_group_id: null },
      { id: "ipc", name: "ILCA Performance Clinics", product_id: "p-ipc", program_group_id: null },
      { id: "hp", name: "HP Clinics", product_id: "p-hp", program_group_id: null },
    );
    withClinics.offerings.push(
      offering({ id: "o-hp", product_id: "p-hp", name: "Weekend 1", starts_on: "2026-06-13", ends_on: "2026-06-14" }),
    );
    const renamed = backfill(withClinics, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);
    expect(renamed.operations.filter((o) => o.op === "update")).toEqual([
      { op: "update", collection: "products", id: "p-opc", patch: { name: "Opti Performance Clinics" } },
      { op: "update", collection: "programs", id: "ic", patch: { name: "ILCA Performance Clinics" } },
      { op: "update", collection: "products", id: "p-ic", patch: { name: "ILCA Performance Clinics" } },
      // HP Clinics, the Labor Day clinics, merge into Opti Performance Clinics.
      { op: "update", collection: "offerings", id: "o-hp", patch: { product_id: "p-opc" } },
      { op: "update", collection: "programs", id: "hp", patch: { archived_at: "2026-11-29T12:00:00.000Z" } },
    ]);
    const clinic = renamed.mappings.find((m) => m.cls.id === "ohp")!.target;
    expect(clinic.kind === "existing" && clinic.program.id).toBe("opc");
    expect(renamed.newPrograms.map((p) => p.name)).not.toContain("Opti Performance Clinics");
    expect(renamed.toDecide.sameName.map((d) => d.programs.map((p) => p.id))).toEqual([["ic", "ipc"]]);
    expect(renamed.toDecide.noBoat).toEqual([]);
    const text = review(renamed, withClinics, "2026-11-29");
    expect(text).toContain("HP Clinics' product, HP Clinics, stays with no offerings");
    expect(text).toContain('2 programs are named "ILCA Performance Clinics"');
  });

  it("sets up ILCA Race Team like Opti Race Team, running, in a race team group of its own", () => {
    const teams = snapshot();
    teams.camps.push({
      id: "fj",
      name: "Fall 2024 FJ Race Program",
      start_date: "2024-09-23",
      end_date: "2024-11-01",
      archived: true,
    });
    teams.sessions.push({
      id: "sfj",
      camp_id: "fj",
      name: "Mon and Wed",
      start_date: "2024-09-23",
      end_date: "2024-11-01",
      archived: false,
    });
    teams.classes.push({ id: "laser", camp_id: "fj", name: "Laser Race Team" });
    teams.entries.push({ class_id: "laser", session_id: "sfj", status: "confirmed" });
    teams.products.push({ id: "p-ort", name: "Opti Race Team", kind: "program", program_area_id: "singlehanded" });
    teams.programs.push({ id: "ort", name: "Opti Race Team", product_id: "p-ort", program_group_id: "g-ort" });
    teams.programGroups.push({ id: "g-ort", name: "Opti Race Team", kind: "race_team", parent_id: "g-junior" });
    teams.raceTeamGroups.push("g-ort");
    const made = backfill(teams, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);
    const ilca = made.newPrograms.find((p) => p.name === "ILCA Race Team")!;
    expect(ilca.archived).toBe(false);
    const rows = made.operations.flatMap((o) => (o.op === "create" ? [{ collection: o.collection, row: o.row }] : []));
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          collection: "products",
          row: { id: ilca.productId, name: "ILCA Race Team", kind: "program", program_area_id: "singlehanded" },
        },
        {
          collection: "program_groups",
          row: { id: ilca.mirror!.groupId, name: "ILCA Race Team", kind: "race_team", parent_id: "g-junior" },
        },
        { collection: "race_teams", row: { id: expect.any(String), program_group_id: ilca.mirror!.groupId } },
        {
          collection: "programs",
          row: {
            id: ilca.programId,
            name: "ILCA Race Team",
            product_id: ilca.productId,
            program_group_id: ilca.mirror!.groupId,
          },
        },
      ]),
    );
    expect(made.offerings.find((o) => o.cls.id === "laser")?.row.name).toBe("Fall");
    expect(review(made, teams, "2026-11-29")).toContain("has no Google Group yet");
  });

  it("puts ILCA Race Team in its race team group when there is one", () => {
    const teams = snapshot();
    teams.camps.push({
      id: "fj",
      name: "Fall 2024 FJ Race Program",
      start_date: "2024-09-23",
      end_date: "2024-11-01",
      archived: true,
    });
    teams.sessions.push({
      id: "sfj",
      camp_id: "fj",
      name: "Mon and Wed",
      start_date: "2024-09-23",
      end_date: "2024-11-01",
      archived: false,
    });
    teams.classes.push({ id: "laser", camp_id: "fj", name: "Laser Race Team" });
    teams.entries.push({ class_id: "laser", session_id: "sfj", status: "confirmed" });
    teams.products.push({ id: "p-ort", name: "Opti Race Team", kind: "program" });
    teams.programs.push({ id: "ort", name: "Opti Race Team", product_id: "p-ort", program_group_id: "g-ort" });
    teams.programGroups.push(
      { id: "g-ort", name: "Opti Race Team", kind: "race_team", parent_id: "g-junior" },
      { id: "g-irt", name: "ILCA Race Team", kind: "race_team", parent_id: "g-junior" },
    );
    const made = backfill(teams, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);
    const collections = made.operations.flatMap((o) => (o.op === "create" ? [o.collection] : []));
    expect(collections).not.toContain("program_groups");
    expect(collections).not.toContain("race_teams");
    expect(made.newPrograms.find((p) => p.name === "ILCA Race Team")!.mirror!.groupId).toBe("g-irt");
  });

  it("merges Opti and ILCA Regatta Support into one, and lists what it can't move", () => {
    const regattas = snapshot();
    regattas.camps.push({
      id: "rc",
      name: "Fall 2025 Regatta Coaching",
      start_date: "2025-09-01",
      end_date: "2025-11-30",
      archived: false,
    });
    regattas.sessions.push({
      id: "tb",
      camp_id: "rc",
      name: "Turkey Bowl @ CYC",
      start_date: "2025-11-22",
      end_date: "2025-11-23",
      archived: false,
    });
    regattas.classes.push({ id: "rcc", camp_id: "rc", name: "Regatta Coaching" });
    regattas.entries.push({ class_id: "rcc", session_id: "tb", status: "confirmed" });
    regattas.products.push(
      { id: "p-ors", name: "Opti Regatta Support", kind: "program" },
      { id: "p-irs", name: "ILCA Regatta Support", kind: "program" },
    );
    regattas.programs.push(
      { id: "ors", name: "Opti Regatta Support", product_id: "p-ors", program_group_id: null },
      { id: "irs", name: "ILCA Regatta Support", product_id: "p-irs", program_group_id: null },
    );
    regattas.offerings.push(
      offering({ id: "o-ors1", product_id: "p-ors" }),
      offering({ id: "o-ors2", product_id: "p-ors" }),
      offering({ id: "o-irs", product_id: "p-irs" }),
    );
    regattas.programBoatClasses = [
      { id: "b1", program_id: "ors", boat_class_id: "opti" },
      { id: "b2", program_id: "irs", boat_class_id: "ilca" },
    ];
    regattas.planProductRows = [
      { collection: "plan_programs", id: "pp", product_id: "p-irs", financial_plan_id: "fp" },
    ];
    const merged = backfill(regattas, "2026-11-29", "2026-11-29T12:00:00.000Z", ids);
    expect(merged.operations.filter((o) => o.op === "update")).toEqual([
      { op: "update", collection: "programs", id: "ors", patch: { name: "Regatta Support" } },
      { op: "update", collection: "products", id: "p-ors", patch: { name: "Regatta Support" } },
      { op: "update", collection: "offerings", id: "o-irs", patch: { product_id: "p-ors" } },
      { op: "update", collection: "programs", id: "irs", patch: { archived_at: "2026-11-29T12:00:00.000Z" } },
    ]);
    expect(merged.operations).toContainEqual({
      op: "create",
      collection: "program_boat_classes",
      row: { id: expect.any(String), program_id: "ors", boat_class_id: "ilca" },
    });
    const coaching = merged.mappings.find((m) => m.cls.id === "rcc")!.target;
    expect(coaching.kind === "existing" && coaching.program.id).toBe("ors");
    expect(merged.offerings.find((o) => o.cls.id === "rcc")).toMatchObject({
      row: { product_id: "p-ors", name: "Turkey Bowl" },
    });
    expect(merged.merges[0]!.unmoved).toContain(
      'ILCA Regatta Support\'s product is named in a `plan_programs` row in "2026 Budget" (frozen).',
    );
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
