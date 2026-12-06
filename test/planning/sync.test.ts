import { describe, expect, it } from "vitest";
import {
  catalogDifference,
  samePlannedRows,
  scheduleOf,
  type SyncActivity,
  type SyncBlock,
  type SyncInput,
  type SyncOffering,
  type SyncSession,
  type SyncTerm,
  type PlannedTerm,
} from "../../src/planning/index.ts";

// The plan-to-catalog sync's difference (cyc-seattle/platform#395). Every figure is made up.

const offering = (id: string, fields: Partial<SyncOffering> = {}): SyncOffering => ({
  id,
  product_id: "guppies",
  session_id: "catalog-week-1",
  name: "Week 1",
  clubspot_camp_id: "summer-camp",
  starts_on: "2027-06-21",
  ends_on: "2027-06-25",
  capacity: 12,
  price_cents: 39_500,
  archived_at: null,
  confirmed_count: 0,
  term_id: "catalog-summer",
  ...fields,
});

const session = (id: string, fields: Partial<SyncSession> = {}): SyncSession => ({
  id,
  name: "Week 1",
  starts_on: "2027-06-21",
  ends_on: "2027-06-25",
  clubspot_camp_id: "summer-camp",
  archived_at: null,
  ...fields,
});

type PlannedSessionRow = SyncInput["planSessions"][number];
const plannedSession = (id: string, fields: Partial<PlannedSessionRow> = {}): PlannedSessionRow => ({
  id,
  name: "Week 1",
  starts_on: "2027-06-21",
  ends_on: "2027-06-25",
  session_id: "catalog-week-1",
  ...fields,
});

type PlanOfferingRow = SyncInput["planOfferings"][number];
const plannedOffering = (id: string, fields: Partial<PlanOfferingRow> = {}): PlanOfferingRow => ({
  id,
  offering_id: null,
  product_id: "guppies",
  plan_session_id: "plan-session-week-1",
  capacity: 12,
  price_cents: 39_500,
  term_id: "plan-summer",
  ...fields,
});

type PlanActivityRow = SyncInput["planActivities"][number];
const practice = (date: string, start: string | null = "09:00", end: string | null = "12:00"): PlanActivityRow => ({
  id: `practice-${date}-${start}`,
  offering_id: "plan-week-1",
  date,
  start_time: start,
  end_time: end,
  kind: "practice",
});
const catalogActivity = (date: string, fields: Partial<SyncActivity> = {}): SyncActivity => ({
  id: `activity-${date}`,
  offering_id: "week-1",
  date,
  start_time: "09:00:00",
  end_time: "12:00:00",
  archived_at: null,
  ...fields,
});

function input(fields: Partial<SyncInput> = {}): SyncInput {
  return {
    financialPlan: { id: "budget", status: "frozen", fiscal_year: 2027 },
    planTerms: [
      { id: "plan-summer", name: "Summer", starts_on: "2027-06-01", ends_on: "2027-08-31", term_id: "catalog-summer" },
    ],
    terms: [
      {
        id: "catalog-summer",
        year: 2027,
        name: "Summer",
        starts_on: "2027-06-01",
        ends_on: "2027-08-31",
        archived_at: null,
      },
    ],
    planSessions: [plannedSession("plan-session-week-1")],
    planOfferings: [plannedOffering("plan-week-1", { offering_id: "week-1" })],
    planActivities: [],
    sessions: [session("catalog-week-1")],
    offerings: [offering("week-1")],
    schedule: [],
    activities: [],
    ...fields,
  };
}

const differenceOf = (fields: Partial<SyncInput>) => {
  const out = catalogDifference(input(fields));
  if (out.refused) throw new Error("refused");
  return out;
};

describe("the plan-to-catalog sync", () => {
  it("refuses a draft, so the catalog never takes numbers the board didn't approve", () => {
    expect(catalogDifference(input({ financialPlan: { id: "draft", status: "draft", fiscal_year: 2027 } }))).toEqual({
      refused: "draft",
    });
  });

  it("shows nothing when the catalog has what the plan plans", () => {
    expect(differenceOf({})).toEqual({
      terms: [],
      sessions: [],
      makes: [],
      blocked: [],
      offerings: [],
      archives: [],
      blocks: [],
      blockWarnings: [],
    });
  });

  it("shows each of an offering's capacity and price the plan gives another value", () => {
    const out = differenceOf({ offerings: [offering("week-1", { price_cents: 35_000, capacity: null })] });
    expect(out.offerings[0]!.fields).toEqual([
      { field: "capacity", plan: 12, catalog: null },
      { field: "price_cents", plan: 39_500, catalog: 35_000 },
    ]);
  });

  it("adds the plan's activities the catalog hasn't, changes an end time, and archives one the plan dropped", () => {
    const out = differenceOf({
      planActivities: [practice("2027-06-21"), practice("2027-06-22", "09:00", "13:00"), practice("2027-06-23")],
      activities: [
        catalogActivity("2027-06-22"),
        catalogActivity("2027-06-24"),
        catalogActivity("2027-06-23", { archived_at: "2027-01-01T00:00:00Z" }),
      ],
    });
    const [week] = out.offerings;
    expect(week!.adds).toEqual([
      {
        plan_activity_id: "practice-2027-06-21-09:00",
        date: "2027-06-21",
        start_time: "09:00:00",
        end_time: "12:00:00",
      },
    ]);
    expect(week!.changes).toEqual([
      {
        activity_id: "activity-2027-06-22",
        date: "2027-06-22",
        start_time: "09:00:00",
        end_time: { catalog: "12:00:00", plan: "13:00:00" },
        restore: false,
      },
      // An archived catalog activity the plan still has comes back.
      {
        activity_id: "activity-2027-06-23",
        date: "2027-06-23",
        start_time: "09:00:00",
        end_time: { catalog: "12:00:00", plan: "12:00:00" },
        restore: true,
      },
    ]);
    expect(week!.archives).toEqual([
      { activity_id: "activity-2027-06-24", date: "2027-06-24", start_time: "09:00:00" },
    ]);
  });

  it("lists a plan activity with no start or end time as skipped", () => {
    const out = differenceOf({ planActivities: [practice("2027-06-21", null, "12:00")] });
    expect(out.offerings[0]!.skipped).toEqual([{ plan_activity_id: "practice-2027-06-21-null", date: "2027-06-21" }]);
    expect(out.offerings[0]!.adds).toEqual([]);
  });

  it("shows the plan's schedule beside the catalog's when they differ", () => {
    const out = differenceOf({
      planActivities: [practice("2027-06-21"), practice("2027-06-23")],
      schedule: [{ id: "s", offering_id: "week-1", weekday: 1, start_time: "09:00:00", end_time: "12:00:00" }],
      activities: [catalogActivity("2027-06-21"), catalogActivity("2027-06-23")],
    });
    expect(out.offerings[0]!.schedule).toEqual({
      plan: [
        { weekday: 1, start_time: "09:00:00", end_time: "12:00:00" },
        { weekday: 3, start_time: "09:00:00", end_time: "12:00:00" },
      ],
      catalog: [{ weekday: 1, start_time: "09:00:00", end_time: "12:00:00" }],
    });
  });

  it("archives a catalog offering another of the year's Financial Plans plans, and leaves an archived one", () => {
    const out = differenceOf({
      offerings: [
        offering("week-1"),
        offering("week-9", { confirmed_count: 3 }),
        offering("gone", { archived_at: "x" }),
      ],
    });
    expect(out.archives.map((o) => [o.id, o.confirmed_count])).toEqual([["week-9", 3]]);
  });
});

describe("the plan's sessions", () => {
  it("changes a catalog session's name and dates to its planned session's", () => {
    const out = differenceOf({ sessions: [session("catalog-week-1", { name: "Week One", ends_on: null })] });
    expect(out.sessions).toEqual([
      {
        kind: "change",
        session: session("catalog-week-1", { name: "Week One", ends_on: null }),
        plan_session_ids: ["plan-session-week-1"],
        fields: [
          { field: "name", plan: "Week 1", catalog: "Week One" },
          { field: "ends_on", plan: "2027-06-25", catalog: null },
        ],
      },
    ]);
  });

  it("shows a conflict when the planned sessions of one catalog session disagree, so neither is applied", () => {
    const out = differenceOf({
      planSessions: [
        plannedSession("plan-session-week-1"),
        plannedSession("doublehanded-week-1", { ends_on: "2027-06-26" }),
      ],
    });
    expect(out.sessions).toEqual([
      {
        kind: "conflict",
        session: session("catalog-week-1"),
        planned: [
          expect.objectContaining({ plan_session_ids: ["plan-session-week-1"], ends_on: "2027-06-25" }),
          expect.objectContaining({ plan_session_ids: ["doublehanded-week-1"], ends_on: "2027-06-26" }),
        ],
      },
    ]);
  });

  it("makes one catalog session for the Program Plans' planned sessions with the same name and dates", () => {
    const out = differenceOf({
      planSessions: [
        plannedSession("summer-week-2", {
          name: "Week 2",
          starts_on: "2027-06-28",
          ends_on: "2027-07-02",
          session_id: null,
        }),
        plannedSession("doublehanded-week-2", {
          name: "Week 2",
          starts_on: "2027-06-28",
          ends_on: "2027-07-02",
          session_id: null,
        }),
      ],
      planOfferings: [],
      offerings: [],
    });
    expect(out.sessions).toEqual([
      {
        kind: "make",
        planned: {
          key: "Week 2|2027-06-28|2027-07-02",
          plan_session_ids: ["summer-week-2", "doublehanded-week-2"],
          name: "Week 2",
          starts_on: "2027-06-28",
          ends_on: "2027-07-02",
        },
      },
    ]);
  });

  it("links a planned session to the one live catalog session with its name and dates", () => {
    const out = differenceOf({
      planSessions: [plannedSession("plan-session-week-1", { session_id: null })],
      planOfferings: [],
      offerings: [],
      sessions: [session("catalog-week-1"), session("old-week-1", { archived_at: "x" })],
    });
    expect(out.sessions).toEqual([
      {
        kind: "link",
        planned: expect.objectContaining({ plan_session_ids: ["plan-session-week-1"] }),
        session: session("catalog-week-1"),
      },
    ]);
  });
});

describe("the plan's offerings with no actual", () => {
  it("makes one in the session its planned session makes, with the plan's numbers, schedule and activities", () => {
    const out = differenceOf({
      planSessions: [plannedSession("plan-session-week-1", { session_id: null })],
      planOfferings: [plannedOffering("plan-week-1")],
      planActivities: [practice("2027-06-22"), practice("2027-06-21"), practice("2027-06-23", null, null)],
      sessions: [],
      offerings: [],
    });
    expect(out.makes).toEqual([
      {
        kind: "make",
        plan_offering_id: "plan-week-1",
        product_id: "guppies",
        session: { make: "Week 1|2027-06-21|2027-06-25" },
        capacity: 12,
        price_cents: 39_500,
        term: { term_id: "catalog-summer" },
        schedule: [
          { weekday: 1, start_time: "09:00:00", end_time: "12:00:00" },
          { weekday: 2, start_time: "09:00:00", end_time: "12:00:00" },
        ],
        adds: [
          {
            plan_activity_id: "practice-2027-06-21-09:00",
            date: "2027-06-21",
            start_time: "09:00:00",
            end_time: "12:00:00",
          },
          {
            plan_activity_id: "practice-2027-06-22-09:00",
            date: "2027-06-22",
            start_time: "09:00:00",
            end_time: "12:00:00",
          },
        ],
        skipped: [{ plan_activity_id: "practice-2027-06-23-null", date: "2027-06-23" }],
      },
    ]);
  });

  it("makes one in its planned session's catalog session, when that has none of its program", () => {
    const out = differenceOf({ planOfferings: [plannedOffering("plan-week-1")], offerings: [] });
    expect(out.makes).toEqual([expect.objectContaining({ kind: "make", session: { session_id: "catalog-week-1" } })]);
  });

  it("links one to the only live catalog offering of its program in its session, such as one Clubspot made", () => {
    const clubspot = offering("clubspot-week-1");
    const out = differenceOf({
      planOfferings: [plannedOffering("plan-week-1")],
      offerings: [],
      sessionOfferings: [clubspot, offering("opti-week-1", { product_id: "opti" })],
    });
    expect(out.makes).toEqual([{ kind: "link", plan_offering_id: "plan-week-1", offering: clubspot }]);
  });

  it("can't make one with no program or no planned session", () => {
    const out = differenceOf({
      planOfferings: [
        plannedOffering("no-program", { product_id: null }),
        plannedOffering("no-session", { plan_session_id: null }),
      ],
      offerings: [],
    });
    expect(out.blocked).toEqual([
      { plan_offering_id: "no-program", reason: "no product" },
      { plan_offering_id: "no-session", reason: "no session" },
    ]);
    expect(out.makes).toEqual([]);
  });
});

describe("the plan's activity blocks", () => {
  const block = (id: string, fields: Partial<SyncBlock> = {}): SyncBlock => ({
    id,
    date: "2027-06-22",
    name: "Doublehanded Tuesday",
    archived_at: null,
    ...fields,
  });
  const planBlock = { id: "plan-tuesday", date: "2027-06-22", name: "Doublehanded Tuesday" };
  const inBlock = (date: string, block_id: string | null = "plan-tuesday") => ({ ...practice(date), block_id });
  const entry = (date: string) => ({
    activity_id: `activity-${date}`,
    offering_id: "week-1",
    date,
    start_time: "09:00:00",
  });

  it("makes a catalog block holding the catalog activities of its plan activities", () => {
    const out = differenceOf({
      planBlocks: [planBlock],
      planActivities: [inBlock("2027-06-22")],
      activities: [catalogActivity("2027-06-22")],
    });
    expect(out.blocks).toEqual([
      {
        kind: "make",
        plan_block_id: "plan-tuesday",
        date: "2027-06-22",
        name: "Doublehanded Tuesday",
        activities: [entry("2027-06-22")],
      },
    ]);
  });

  it("leaves out a plan activity whose catalog activity isn't made yet, until it is", () => {
    const out = differenceOf({ planBlocks: [planBlock], planActivities: [inBlock("2027-06-22")] });
    expect(out.blocks).toEqual([]);
    expect(out.offerings[0]!.adds.map((a) => a.date)).toEqual(["2027-06-22"]);
  });

  it("shows nothing when the catalog block holds the same activities under the same name", () => {
    const out = differenceOf({
      planBlocks: [planBlock],
      planActivities: [inBlock("2027-06-22")],
      activities: [catalogActivity("2027-06-22", { block_id: "tuesday" })],
      blocks: [block("tuesday")],
    });
    expect(out.blocks).toEqual([]);
  });

  it("renames the catalog block on its date holding most of its activities, and moves activities in and out", () => {
    const morning = { ...catalogActivity("2027-06-22"), id: "activity-morning", start_time: "08:00:00" };
    const out = differenceOf({
      planBlocks: [planBlock],
      planActivities: [inBlock("2027-06-22"), { ...inBlock("2027-06-22"), id: "afternoon", start_time: "13:00" }],
      activities: [
        catalogActivity("2027-06-22", { block_id: "tuesday" }),
        { ...catalogActivity("2027-06-22"), id: "activity-afternoon", start_time: "13:00:00", block_id: "other" },
        { ...morning, block_id: "tuesday" },
      ],
      blocks: [block("tuesday", { name: "Tuesday" }), block("other")],
    });
    expect(out.blocks).toEqual([
      {
        kind: "change",
        plan_block_id: "plan-tuesday",
        block: block("tuesday", { name: "Tuesday" }),
        name: "Doublehanded Tuesday",
        restore: false,
        joins: [{ ...entry("2027-06-22"), activity_id: "activity-afternoon", start_time: "13:00:00" }],
        leaves: [{ ...entry("2027-06-22"), activity_id: "activity-morning", start_time: "08:00:00" }],
      },
      // It held one of the plan block's activities, which moves to the other, so nothing in the plan matches it.
      { kind: "archive", block: block("other") },
    ]);
  });

  it("brings back an archived catalog block the plan still has", () => {
    const out = differenceOf({
      planBlocks: [planBlock],
      planActivities: [inBlock("2027-06-22")],
      activities: [catalogActivity("2027-06-22", { block_id: "tuesday" })],
      blocks: [block("tuesday", { archived_at: "2027-01-01T00:00:00Z" })],
    });
    expect(out.blocks).toMatchObject([{ kind: "change", restore: true, name: null, joins: [], leaves: [] }]);
  });

  it("matches only a catalog block on the plan block's date", () => {
    const out = differenceOf({
      planBlocks: [{ ...planBlock, date: "2027-06-23" }],
      planActivities: [inBlock("2027-06-23")],
      activities: [catalogActivity("2027-06-23", { block_id: "tuesday" })],
      blocks: [block("tuesday")],
    });
    expect(out.blocks.map((b) => b.kind)).toEqual(["make", "archive"]);
  });

  it("archives a catalog block no plan block matches, and leaves an archived one", () => {
    const out = differenceOf({
      planActivities: [inBlock("2027-06-22", null)],
      activities: [
        catalogActivity("2027-06-22", { block_id: "tuesday" }),
        catalogActivity("2027-06-23", { block_id: "gone" }),
      ],
      blocks: [block("tuesday"), block("gone", { archived_at: "x" })],
    });
    expect(out.blocks).toEqual([{ kind: "archive", block: block("tuesday") }]);
  });

  it("warns of a plan block with activities on another day", () => {
    const out = differenceOf({
      planBlocks: [planBlock],
      planActivities: [inBlock("2027-06-22"), inBlock("2027-06-24")],
    });
    expect(out.blockWarnings).toEqual([
      {
        plan_block_id: "plan-tuesday",
        date: "2027-06-22",
        name: "Doublehanded Tuesday",
        activities: [{ plan_activity_id: "practice-2027-06-24-09:00", date: "2027-06-24" }],
      },
    ]);
  });
});

// Terms come first (cyc-seattle/platform#457).
describe("the plan's terms", () => {
  const catalogTerm = (id: string, fields: Partial<SyncTerm> = {}): SyncTerm => ({
    id,
    year: 2027,
    name: "Fall",
    starts_on: "2027-09-01",
    ends_on: "2027-11-30",
    archived_at: null,
    ...fields,
  });
  type PlanTermRow = NonNullable<SyncInput["planTerms"]>[number];
  const planTerm = (id: string, fields: Partial<PlanTermRow> = {}): PlanTermRow => ({
    id,
    name: "Fall",
    starts_on: "2027-09-01",
    ends_on: "2027-11-30",
    term_id: null,
    ...fields,
  });
  const withTerms = (fields: Partial<SyncInput>) =>
    differenceOf({ financialPlan: { id: "budget", status: "frozen", fiscal_year: 2027 }, ...fields });
  const planned = (fields: Partial<PlannedTerm> = {}): PlannedTerm => ({
    plan_term_id: "plan-fall",
    year: 2027,
    name: "Fall",
    starts_on: "2027-09-01",
    ends_on: "2027-11-30",
    ...fields,
  });

  it("makes a term the catalog lacks for the year, the year term too", () => {
    const out = withTerms({
      planTerms: [
        planTerm("plan-fall"),
        planTerm("plan-year", { name: null, starts_on: "2027-01-01", ends_on: "2027-12-31" }),
      ],
      // Last year's Fall is another term.
      terms: [catalogTerm("fall-2026", { year: 2026 })],
    });
    expect(out.terms).toEqual([
      { kind: "make", planned: planned() },
      {
        kind: "make",
        planned: planned({ plan_term_id: "plan-year", name: null, starts_on: "2027-01-01", ends_on: "2027-12-31" }),
      },
    ]);
  });

  it("links a plan term to the catalog term with its year and name, and shows the dates it changes", () => {
    const fall = catalogTerm("fall", { ends_on: "2027-11-22" });
    const year = catalogTerm("year", { name: null, starts_on: "2027-01-01", ends_on: "2027-12-31" });
    const out = withTerms({
      planTerms: [
        planTerm("plan-fall"),
        planTerm("plan-year", { name: "", starts_on: "2027-01-01", ends_on: "2027-12-31" }),
      ],
      terms: [fall, year],
    });
    expect(out.terms).toEqual([
      {
        kind: "link",
        planned: planned(),
        term: fall,
        fields: [{ field: "ends_on", plan: "2027-11-30", catalog: "2027-11-22" }],
      },
      {
        kind: "link",
        planned: planned({ plan_term_id: "plan-year", name: null, starts_on: "2027-01-01", ends_on: "2027-12-31" }),
        term: year,
        fields: [],
      },
    ]);
  });

  it("changes a linked catalog term's dates to its plan term's, and shows nothing when they agree", () => {
    const fall = catalogTerm("fall", { starts_on: "2027-08-25" });
    const out = withTerms({ planTerms: [planTerm("plan-fall", { term_id: "fall" })], terms: [fall] });
    expect(out.terms).toEqual([
      {
        kind: "change",
        planned: planned(),
        term: fall,
        fields: [{ field: "starts_on", plan: "2027-09-01", catalog: "2027-08-25" }],
      },
    ]);
    expect(
      withTerms({ planTerms: [planTerm("plan-fall", { term_id: "fall" })], terms: [catalogTerm("fall")] }).terms,
    ).toEqual([]);
  });

  it("links a plan term renamed since it was linked again, to the catalog term with its new name, or a new one", () => {
    const fall = catalogTerm("fall");
    const autumn = catalogTerm("autumn", { name: "Autumn" });
    const renamed = planTerm("plan-fall", { name: "Autumn", term_id: "fall" });
    expect(withTerms({ planTerms: [renamed], terms: [fall, autumn] }).terms).toEqual([
      { kind: "link", planned: planned({ name: "Autumn" }), term: autumn, fields: [] },
    ]);
    expect(withTerms({ planTerms: [renamed], terms: [fall] }).terms).toEqual([
      { kind: "make", planned: planned({ name: "Autumn" }) },
    ]);
  });

  it("can't make an offering whose term isn't in the plan in force's Operations Plan", () => {
    const out = withTerms({
      planTerms: [planTerm("plan-fall", { term_id: "fall" })],
      terms: [catalogTerm("fall")],
      planOfferings: [plannedOffering("elsewhere", { term_id: "another-plans-term" })],
      offerings: [],
    });
    expect(out.blocked).toEqual([{ plan_offering_id: "elsewhere", reason: "no term" }]);
    expect(out.makes).toEqual([]);
  });

  it("gives an offering it makes its plan term's catalog term, or the one a term make makes", () => {
    const out = withTerms({
      planTerms: [planTerm("plan-fall", { term_id: "fall" }), planTerm("plan-winter", { name: "Winter" })],
      terms: [catalogTerm("fall")],
      planOfferings: [
        plannedOffering("plan-fall-offering", { term_id: "plan-fall" }),
        plannedOffering("plan-winter-offering", { term_id: "plan-winter", product_id: "opti" }),
      ],
      offerings: [],
    });
    expect(out.makes.map((m) => m.kind === "make" && m.term)).toEqual([{ term_id: "fall" }, { make: "plan-winter" }]);
  });

  it("shows an offering whose catalog term isn't its plan term's", () => {
    const out = withTerms({
      planTerms: [planTerm("plan-fall", { term_id: "fall" })],
      terms: [catalogTerm("fall")],
      planOfferings: [plannedOffering("plan-week-1", { offering_id: "week-1", term_id: "plan-fall" })],
      offerings: [offering("week-1", { term_id: "summer" })],
    });
    expect(out.offerings).toEqual([
      expect.objectContaining({ term: { plan: { term_id: "fall" }, catalog: "summer" } }),
    ]);
    const same = withTerms({
      planTerms: [planTerm("plan-fall", { term_id: "fall" })],
      terms: [catalogTerm("fall")],
      planOfferings: [plannedOffering("plan-week-1", { offering_id: "week-1", term_id: "plan-fall" })],
      offerings: [offering("week-1", { term_id: "fall" })],
    });
    expect(same.offerings).toEqual([]);
  });
});

describe("the same planned row across a year's Financial Plans", () => {
  it("follows copies both ways and through any number of them, so plans copied from last year's match", () => {
    const rows = [
      { id: "2026", copied_from_id: null },
      { id: "as-approved", copied_from_id: "2026" },
      { id: "re-planned", copied_from_id: "as-approved" },
      { id: "other-draft", copied_from_id: "2026" },
      { id: "unrelated", copied_from_id: null },
    ];
    expect(samePlannedRows(rows, "re-planned").sort()).toEqual(["2026", "as-approved", "other-draft", "re-planned"]);
    expect(samePlannedRows(rows, "unrelated")).toEqual(["unrelated"]);
  });
});

describe("an offering's schedule from its plan activities", () => {
  it("takes each weekday with an activity in at least half the weeks that have any", () => {
    // Tuesdays and Thursdays for four weeks, a Saturday in two of them, and a Sunday in one.
    const days = ["06-01", "06-03", "06-08", "06-10", "06-15", "06-17", "06-22", "06-24", "06-05", "06-19", "06-27"];
    expect(scheduleOf(days.map((d) => practice(`2027-${d}`, "16:15", "19:30"))).map((d) => d.weekday)).toEqual([
      2, 4, 6,
    ]);
  });

  it("takes the start and end most of a weekday's activities share, the earlier on a tie", () => {
    const tuesdays = [
      practice("2027-06-01", "16:00", "19:00"),
      practice("2027-06-08", "16:15", "19:30"),
      practice("2027-06-15", "16:15", "19:30"),
    ];
    expect(scheduleOf(tuesdays)).toEqual([{ weekday: 2, start_time: "16:15:00", end_time: "19:30:00" }]);
    expect(scheduleOf(tuesdays.slice(0, 2))).toEqual([{ weekday: 2, start_time: "16:00:00", end_time: "19:00:00" }]);
  });

  it("leaves out travel days, setup, clean up, and activities with no times", () => {
    expect(
      scheduleOf([
        { ...practice("2027-06-01"), kind: "travel" },
        { ...practice("2027-06-03"), kind: "setup" },
        { ...practice("2027-06-04"), kind: "clean_up" },
        practice("2027-06-02", null, null),
      ]),
    ).toEqual([]);
  });
});
