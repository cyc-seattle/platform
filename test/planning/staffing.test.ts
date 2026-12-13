import { describe, expect, it } from "vitest";
import { type PlanBoatRate, type PlanData } from "../../src/planning/index.ts";
import {
  A,
  activity,
  assetList,
  block,
  blocks,
  budgetLine,
  emptyPlan,
  given,
  pnlOf,
  offering,
  position,
  product,
  pool,
  program,
  cost,
  rate,
  staffLevel,
  total,
  type Given,
  computePlan,
  PROVIDER,
} from "./fixtures.ts";

const codes = (data: PlanData) => computePlan(data).warnings.map((w) => w.code);

/** One offering of 13 sailors with one practice, 4pm to 6pm, in a block given `given`. */
function onePractice(given: Given = {}, extra: Partial<PlanData> = {}) {
  const p = product();
  const off = offering(p.id, { target_enrollment: 13 });
  const a = activity(off.id);
  const data = emptyPlan({
    products: [p],
    plan_offerings: [off],
    plan_activities: [a],
    ...block([a], given),
    ...extra,
  });
  return { p, off, a, data };
}

describe("staffing", () => {
  it("pays a block's staff for its paid hours at their level's rate", () => {
    const level = staffLevel({ hourly_rate_cents: 2500 });
    const { data, off } = onePractice(
      { staff: [{ staff_level_id: level.staff_level_id, count: 3 }] },
      { plan_staff_levels: [level] },
    );
    const out = computePlan(data);
    // 3 staff × 2 h × 2500¢
    expect(total(out, { line: "coach_wages", cost_center_id: off.id })).toBe(15_000);
    expect(out.activities[0]?.coaches).toBe(3);
  });

  it("pays volunteers nothing", () => {
    const level = staffLevel({ hourly_rate_cents: 0 });
    const { data } = onePractice(
      { staff: [{ staff_level_id: level.staff_level_id, count: 2 }] },
      { plan_staff_levels: [level] },
    );
    const out = computePlan(data);
    expect(total(out, { line: "coach_wages" })).toBe(0);
    expect(out.activities[0]?.coaches).toBe(2);
  });

  it("costs nothing an activity isn't given, and doesn't warn that it has no staff", () => {
    const p = product();
    const off = offering(p.id, { target_enrollment: 13 });
    const a = activity(off.id, { date: "2027-08-02" });
    const out = computePlan(emptyPlan({ products: [p], plan_offerings: [off], plan_activities: [a] }));
    expect(out.lines.filter((l) => l.line_key.startsWith("coach_wages"))).toEqual([]);
    expect(out.warnings.filter((w) => w.category === "allocation")).toEqual([]);
  });

  it("pays each activity's staff from its start to its end, setup and clean up as activities of their own", () => {
    const p = product();
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const [x, y] = [offering(p.id, { target_enrollment: 5 }), offering(p.id, { target_enrollment: 5 })];
    const ax = activity(x.id, { start_time: "09:00", end_time: "11:00" });
    const ay = activity(y.id, { start_time: "10:00", end_time: "12:00" });
    const setup = activity("", {
      offering_id: null,
      start_time: "08:30",
      end_time: "09:00",
      kind: "setup",
      uses_boats: false,
    });
    const cleanUp = activity("", {
      offering_id: null,
      start_time: "12:00",
      end_time: "12:30",
      kind: "clean_up",
      uses_boats: false,
    });
    const coach = { staff: [{ staff_level_id: level.staff_level_id }] };
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay, setup, cleanUp],
        plan_staff_levels: [level],
        ...block([ax, ay]),
        plan_activity_staff: [ax, ay, setup, cleanUp].flatMap((a) => given(a, coach).plan_activity_staff),
      }),
    );
    // Recalculated now the setup and clean up are in the block.
    const rows = block([ax, ay]);
    for (const a of [setup, cleanUp]) a.block_id = ax.block_id;
    const again = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay, setup, cleanUp],
        plan_staff_levels: [level],
        ...rows,
        plan_activity_staff: [ax, ay, setup, cleanUp].flatMap((a) => given(a, coach).plan_activity_staff),
      }),
    );
    expect(out.warnings.map((w) => w.code)).toContain("activity_without_offering");
    // Without a block, the setup and clean up cost nothing: 1 coach × 2 h × 2000¢ for each offering.
    expect(total(out, { line: "coach_wages", cost_center_id: x.id })).toBe(4000);
    // In the block, its offerings share them: + 1 coach × 1 h × 2000¢, half to each.
    expect(total(again, { line: "coach_wages", cost_center_id: x.id })).toBe(5000);
    expect(total(again, { line: "coach_wages", cost_center_id: y.id })).toBe(5000);
  });

  it("splits a block's costs among its offerings by their target sailors", () => {
    const p = product();
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const x = offering(p.id, { target_enrollment: 6 });
    const y = offering(p.id, { target_enrollment: 4 });
    const [ax, ay] = [
      activity(x.id, { start_time: "09:00", end_time: "12:00" }),
      activity(y.id, { start_time: "09:00", end_time: "12:00" }),
    ];
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay],
        plan_staff_levels: [level],
        ...block([ax, ay], { staff: [{ staff_level_id: level.staff_level_id }] }),
      }),
    );
    expect(total(out, { line: "coach_wages", cost_center_id: x.id })).toBe(3600);
    expect(total(out, { line: "coach_wages", cost_center_id: y.id })).toBe(2400);
    expect(out.activities.filter((a) => a.offering_id !== null).map((a) => a.coaches)).toEqual([0.6, 0.4]);
  });

  it("counts an offering's sailors once in a block, however many of its activities are in it", () => {
    const p = product();
    const level = staffLevel({ hourly_rate_cents: 2000 });
    const x = offering(p.id, { target_enrollment: 5 });
    const y = offering(p.id, { target_enrollment: 5 });
    const acts = [
      activity(x.id, { start_time: "09:00", end_time: "10:00" }),
      activity(x.id, { start_time: "10:00", end_time: "11:00" }),
      activity(y.id, { start_time: "09:00", end_time: "11:00" }),
    ];
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: acts,
        plan_staff_levels: [level],
        ...block(acts, { staff: [{ staff_level_id: level.staff_level_id }] }),
      }),
    );
    // 1 coach × 2 h × 2000¢, half to each offering.
    expect(total(out, { line: "coach_wages", cost_center_id: x.id })).toBe(2000);
    expect(total(out, { line: "coach_wages", cost_center_id: y.id })).toBe(2000);
  });

  /** A class's boat rate for the year. */
  const boatRate = (boat_class_id: string, fields: Partial<PlanBoatRate> = {}): PlanBoatRate => ({
    id: `rate-${boat_class_id}`,
    plan_id: "v1",
    boat_class_id,
    maintenance_per_boat_hour_cents: 0,
    ...fields,
  });

  it("charges fuel and upkeep for the organization's boats, and nothing for boats sailors bring", () => {
    const { data, off } = onePractice(
      {
        boats: [
          { boat_class_id: "opti", count: 4 },
          { boat_class_id: "opti", provider_id: PROVIDER.participants, count: 3 },
        ],
      },
      {
        boat_classes: [{ id: "opti", name: "Opti", max_capacity: 1, footprint_sq_ft: null }],
        plan_boat_rates: [boatRate("opti", { maintenance_per_boat_hour_cents: 50, fuel_per_hour_cents: 25 })],
      },
    );
    const out = computePlan(data);
    // 4 boats × 2 h × (50¢ + 25¢)
    expect(total(out, { line: "boats", account_id: A.boats })).toBe(600);
    expect(out.lines.find((l) => l.line_key.startsWith("boats"))?.line_name).toBe("Boats: Opti");
    expect(pnlOf(out, off.id).mtdc_cents).toBe(600);
    expect(out.activities[0]?.boats).toBe(7);
  });

  it("books a class's fuel and upkeep to its own account, such as powerboats for RIBs", () => {
    const { data } = onePractice(
      { boats: [{ boat_class_id: "rib", count: 2 }] },
      {
        boat_classes: [{ id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null, account_id: A.powerboats }],
        plan_boat_rates: [boatRate("rib", { maintenance_per_boat_hour_cents: 800, fuel_per_hour_cents: 1500 })],
      },
    );
    // 2 RIBs × 2 h × (800¢ + 1500¢)
    expect(total(computePlan(data), { line: "boats", account_id: A.powerboats })).toBe(9200);
  });

  describe("a block's shared activities", () => {
    const classes = [
      { id: "opti", name: "Opti", max_capacity: 1, footprint_sq_ft: null },
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null, account_id: A.powerboats },
    ];

    /** Two camps, of 6 and 4 expected, 9 to 4 on July 13 with their own Optis, sharing `ribs` RIBs and a setup. */
    function summerCamp(ribs: number, extra: Partial<PlanData> = {}) {
      const p = product({ name: "Camp" });
      const [x, y] = [6, 4].map((n) => offering(p.id, { target_enrollment: n, capacity: n }));
      const [ax, ay] = [x!, y!].map((o) =>
        activity(o.id, { date: "2027-07-13", start_time: "09:00", end_time: "16:00" }),
      );
      const setup = activity("", {
        offering_id: null,
        date: "2027-07-13",
        start_time: "08:00",
        end_time: "09:00",
        kind: "setup",
        uses_boats: false,
      });
      const powerboats = activity("", {
        offering_id: null,
        date: "2027-07-13",
        start_time: "09:00",
        end_time: "16:00",
      });
      const rows = block([ax!, ay!]);
      for (const a of [setup, powerboats]) a.block_id = ax!.block_id;
      // Every boat is out for the 5 hours in the middle of 9-4.
      const own = (a: typeof ax, n: number) =>
        given(a!, { boats: [{ boat_class_id: "opti", count: n }], on_water: 300 });
      const shared = given(powerboats, { boats: [{ boat_class_id: "rib", count: ribs }], on_water: 300 });
      const data = emptyPlan({
        boat_classes: classes,
        ...assetList([{ boat_class_id: "rib", count: 6, kind: "powerboat" }]),
        products: [p],
        plan_programs: [program(p.id, { sailboats_per_powerboat: 3 })],
        plan_offerings: [x!, y!],
        plan_activities: [ax!, ay!, setup, powerboats],
        plan_activity_blocks: rows.plan_activity_blocks,
        plan_activity_staff: [],
        plan_activity_boats: [
          ...own(ax, 6).plan_activity_boats,
          ...own(ay, 4).plan_activity_boats,
          ...shared.plan_activity_boats,
        ],
        plan_boat_rates: [boatRate("rib", { maintenance_per_boat_hour_cents: 1000 })],
        ...extra,
      });
      return { data, x: x!, y: y! };
    }

    it("splits a shared activity's powerboats by participants, on the water only for its own time", () => {
      const { data, x, y } = summerCamp(4);
      const out = computePlan(data);
      // 4 RIBs × 5 h × 1000¢, 60% and 40%.
      expect(total(out, { line: "boats", cost_center_id: x.id })).toBe(12_000);
      expect(total(out, { line: "boats", cost_center_id: y.id })).toBe(8000);
    });

    it("counts a shared activity's powerboats against every camp's sailboats on the water", () => {
      // 10 Optis at 3 per powerboat need 4.
      expect(codes(summerCamp(4).data)).not.toContain("short_of_powerboats");
      expect(
        computePlan(summerCamp(3).data)
          .warnings.filter((w) => w.code === "short_of_powerboats")
          .map((w) => w.message),
      ).toEqual([
        "Tue July 13, 10:00 am-3:00 pm: A block needs 4 powerboats and has 3: 10 Optis at 3 per powerboat (3.33).",
      ]);
    });

    it("seats each offering in its own boats, and the rest in a shared activity's", () => {
      const { data, x, y } = summerCamp(4);
      const sharedOptis = data.plan_activities.find((a) => a.offering_id === null && a.kind === "practice")!;
      data.plan_activity_boats.push(
        ...given(sharedOptis, { boats: [{ boat_class_id: "opti", count: 3 }] }).plan_activity_boats,
      );
      const out = computePlan(data);
      // Its own 6, and the 3 shared, which the other camp's own 4 Optis leave free.
      expect(pnlOf(out, x.id).allocated_capacity).toBe(9);
      expect(pnlOf(out, y.id).allocated_capacity).toBe(7);
    });
  });

  describe("boats from other providers", () => {
    /** RIBs chartered by two blocks on July 13, `first` by the morning one and `second` by one at `times`. */
    function charters(
      first: number,
      second: number,
      times: [string, string],
      rate: number | null = 15_000,
      on_water?: number | null,
    ) {
      const p = product();
      const [x, y] = [offering(p.id, { name: "Guppies" }), offering(p.id, { name: "Minnows" })];
      const ax = activity(x.id, { date: "2027-07-13", start_time: "09:00", end_time: "12:00" });
      const ay = activity(y.id, { date: "2027-07-13", start_time: times[0], end_time: times[1] });
      const given = (n: number) => ({
        boats: [{ boat_class_id: "rib", provider_id: PROVIDER.charter, count: n }],
        on_water,
      });
      return emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay],
        boat_classes: [{ id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null }],
        plan_boat_rates: [boatRate("rib", { maintenance_per_boat_hour_cents: 1000 })],
        plan_boat_provider_rates:
          rate === null
            ? []
            : [
                {
                  id: "day-rib",
                  plan_id: "v1",
                  provider_id: PROVIDER.charter,
                  boat_class_id: "rib",
                  per_day_cents: rate,
                },
              ],
        ...blocks(block([ax], given(first)), block([ay], given(second))),
      });
    }

    it("charges a provider's rate for a class once a day, for the most out at once, and no upkeep", () => {
      const out = computePlan(charters(1, 1, ["13:00", "16:00"]));
      expect(total(out, { line: "boat_days", account_id: A.resources })).toBe(15_000);
      expect(out.lines.find((l) => l.line_key.startsWith("boat_days"))?.line_name).toBe("Boats from Charter: RIB");
      expect(total(out, { line: "boats:" })).toBe(0);
      expect(total(computePlan(charters(1, 1, ["10:00", "13:00"])), { line: "boat_days" })).toBe(30_000);
    });

    it("counts the boats out for their activities' whole times, on the water or not", () => {
      // On the water 9:30-11:30 and 11:30-1:30, but out together from 11 to 12.
      expect(total(computePlan(charters(1, 1, ["11:00", "14:00"])), { line: "boat_days" })).toBe(30_000);
      expect(total(computePlan(charters(1, 1, ["11:00", "14:00"], 15_000, 120)), { line: "boat_days" })).toBe(30_000);
      expect(total(computePlan(charters(1, 1, ["11:00", "14:00"], 15_000, null)), { line: "boat_days" })).toBe(30_000);
    });

    it("shares a day's cost among the blocks by how many each uses", () => {
      const data = charters(2, 1, ["10:00", "13:00"]);
      const out = computePlan(data);
      const [x, y] = data.plan_offerings;
      expect(total(out, { line: "boat_days", cost_center_id: x!.id })).toBe(30_000);
      expect(total(out, { line: "boat_days", cost_center_id: y!.id })).toBe(15_000);
    });

    it("leaves their cost out of MTDC", () => {
      const data = charters(1, 0, ["13:00", "16:00"]);
      expect(pnlOf(computePlan(data), data.plan_offerings[0]!.id).mtdc_cents).toBe(0);
    });

    it("costs nothing, without a warning, for a class the provider has no rate for", () => {
      const out = computePlan(charters(1, 0, ["13:00", "16:00"], null));
      expect(out.lines.filter((l) => l.amount_cents > 0)).toEqual([]);
      expect(out.warnings.map((w) => w.code)).toEqual(["program_without_area"]);
    });
  });

  describe("salaried staff", () => {
    function coached(pay: "salary" | "hourly" | null, rate: number | null = null) {
      const director = position({
        annual_salary_cents: 1_200_000,
        hourly_coaching_rate_cents: rate,
      });
      const { data, off } = onePractice(
        { staff: [{ position_id: director.id, pay }] },
        { plan_salaried_positions: [director] },
      );
      return { data, off, director };
    }

    it("charges a salaried coach's hours on a block to its offerings out of the salary", () => {
      const { data, director } = coached(null);
      const out = computePlan(data);
      // Its only hours on programs, so the offering takes its whole salary.
      expect(total(out, { line: `salary:${director.id}:coaching` })).toBe(1_200_000);
      expect(total(out, { line: `salary:${director.id}:remainder`, cost_center_type: "org" })).toBe(0);
      expect(total(out, { line: "coach_wages" })).toBe(0);
    });

    it("pays a salaried coach paid by the hour their own rate, on top of the salary", () => {
      const { data, director } = coached("hourly", 3000);
      const out = computePlan(data);
      expect(total(out, { line: "coach_wages" })).toBe(6000);
      expect(total(out, { line: `salary:${director.id}:coaching` })).toBe(0);
      expect(out.positions[0]).toMatchObject({ hourly_coaching_hours: 2, hourly_coaching_cents: 6000 });
    });

    it("pays nothing for the hours of a salaried coach paid by the hour with no rate, and warns", () => {
      const { data } = coached("hourly");
      const out = computePlan(data);
      expect(total(out, { line: "coach_wages" })).toBe(0);
      expect(out.warnings.map((w) => w.code)).toContain("no_hourly_rate");
    });

    it("warns when a salaried coach is on two blocks at once, with the hours another coach needs", () => {
      const director = position();
      const p = product();
      const [x, y] = [offering(p.id, { target_enrollment: 1 }), offering(p.id, { target_enrollment: 1 })];
      const ax = activity(x.id, { start_time: "09:00", end_time: "12:00" });
      const ay = activity(y.id, { start_time: "10:00", end_time: "14:00" });
      const on = { staff: [{ position_id: director.id }] };
      const data = emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay],
        plan_salaried_positions: [director],
        ...blocks(block([ax], on), block([ay], on)),
      });
      let out = computePlan(data);
      expect(out.warnings).toContainEqual(
        expect.objectContaining({ code: "position_double_booked", category: "allocation", date: "2027-06-01" }),
      );
      expect(out.positions[0]).toMatchObject({ double_booked_hours: 2, double_booked_dates: 1 });
      ay.start_time = "13:00";
      out = computePlan(data);
      expect(out.warnings.map((w) => w.code)).not.toContain("position_double_booked");
    });
  });

  describe("program settings and boat classes", () => {
    const L1 = staffLevel();

    function guppies(given: Given) {
      const p = product({ name: "Guppies" });
      const off = offering(p.id, { name: "Guppies Week 2", target_enrollment: 14 });
      const a = activity(off.id);
      return emptyPlan({
        products: [p],
        plan_programs: [program(p.id, { staff_level_id: L1.staff_level_id, sailors_per_coach: 10 })],
        plan_offerings: [off],
        plan_activities: [a],
        plan_staff_levels: [L1],
        ...block([a], given, { name: "Guppies" }),
      });
    }

    it("doesn't warn about a program with no settings, which needs no powerboats", () => {
      const data = guppies({ staff: [{ staff_level_id: L1.staff_level_id }] });
      data.plan_programs = [];
      expect(codes(data)).not.toContain("no_program_settings");
    });

    it("warns when a class has no max capacity", () => {
      const data = guppies({
        staff: [{ staff_level_id: L1.staff_level_id }],
        boats: [{ boat_class_id: "x", count: 1 }],
      });
      data.boat_classes = [{ id: "x", name: "X", max_capacity: null, footprint_sq_ft: null }];
      expect(codes(data)).toContain("no_max_capacity");
    });
  });

  describe("staff for the sailors", () => {
    const L1 = staffLevel();

    /** Guppies, for up to 16 sailors and expecting 10, a coach for every `perCoach`, given `staff` on the morning of July 13. */
    function guppies(staff: number, perCoach: number | null = 5) {
      const p = product({ name: "Guppies" });
      const off = offering(p.id, { name: "Guppies Week 2", capacity: 16, target_enrollment: 10 });
      const a = activity(off.id, { date: "2027-07-13", start_time: "09:00", end_time: "12:00", uses_boats: false });
      return emptyPlan({
        products: [p],
        plan_programs: [program(p.id, { staff_level_id: L1.staff_level_id, sailors_per_coach: perCoach })],
        plan_offerings: [off],
        plan_activities: [a],
        plan_staff_levels: [L1],
        ...block([a], { staff: [{ staff_level_id: L1.staff_level_id, count: staff }] }, { name: "Guppies" }),
      });
    }
    const short = (data: PlanData) =>
      computePlan(data)
        .warnings.filter((w) => w.code === "short_of_staff")
        .map((w) => [w.severity, w.message]);

    it("is an error with too few staff for the sailors expected", () => {
      expect(short(guppies(1))).toEqual([["error", "Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 staff. It has 1."]]);
    });

    it("doesn't check staff for a full program, since staff are hired to match enrollment", () => {
      expect(short(guppies(2))).toEqual([]);
    });

    it("needs no staff for a program with no sailors per coach", () => {
      expect(short(guppies(0, null))).toEqual([]);
    });

    it("warns about each day on its own block, so it shows on that block", () => {
      const p = product({ name: "Guppies" });
      const off = offering(p.id, { name: "Guppies Week 2", capacity: 10, target_enrollment: 10 });
      const days = ["2027-06-28", "2027-06-29", "2027-06-30", "2027-07-01", "2027-07-02", "2027-07-06"];
      const acts = days.map((date) => activity(off.id, { date, start_time: "09:00", end_time: "16:00" }));
      const data = emptyPlan({
        products: [p],
        plan_programs: [program(p.id, { sailors_per_coach: 5 })],
        plan_offerings: [off],
        plan_activities: acts,
        ...blocks(...acts.map((a) => block([a], { staff: [{ count: 1 }] }, { name: "Guppies" }))),
      });
      const out = computePlan(data).warnings.filter((w) => w.code === "short_of_staff");
      expect(out.map((w) => w.message)).toEqual([
        "Mon June 28, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
        "Tue June 29, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
        "Wed June 30, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
        "Thu July 1, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
        "Fri July 2, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
        "Tue July 6, 9:00 am-4:00 pm: Guppies needs 2 staff. It has 1.",
      ]);
      expect(out.map((w) => w.subject_id)).toEqual(data.plan_activity_blocks.map((b) => b.id));
    });
  });

  describe("powerboats for the sailboats on the water", () => {
    const classes = [
      { id: "opti", name: "Opti", max_capacity: 1, footprint_sq_ft: null },
      { id: "sailqube", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null },
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null },
      { id: "support", name: "Support", max_capacity: 0, footprint_sq_ft: null },
    ];
    interface Group {
      name: string;
      sailors: number;
      expected?: number;
      ratio: number | null;
      boats: NonNullable<Given["boats"]>;
      start?: string;
      end?: string;
      onWater?: number | null | undefined;
    }

    /** Each group as its own program and block on July 13, with the organization's `ribs`. */
    function day(groups: Group[], ribs = 6) {
      const data = emptyPlan({
        boat_classes: classes,
        ...assetList([{ boat_class_id: "rib", count: ribs, kind: "powerboat" }]),
      });
      const made = groups.map((g) => {
        const p = product({ name: g.name });
        const off = offering(p.id, { name: g.name, capacity: g.sailors, target_enrollment: g.expected ?? g.sailors });
        const a = activity(off.id, {
          date: "2027-07-13",
          start_time: g.start ?? "09:00",
          end_time: g.end ?? "12:00",
        });
        return {
          p,
          off,
          a,
          prog: program(p.id, { sailboats_per_powerboat: g.ratio }),
          b: block([a], { boats: g.boats, on_water: g.onWater }, { name: g.name }),
        };
      });
      return {
        ...data,
        products: made.map((m) => m.p),
        plan_offerings: made.map((m) => m.off),
        plan_activities: made.map((m) => m.a),
        plan_programs: made.map((m) => m.prog),
        ...blocks(...made.map((m) => m.b)),
      };
    }
    const short = (data: PlanData) =>
      computePlan(data)
        .warnings.filter((w) => w.code === "short_of_powerboats")
        .map((w) => [w.severity, w.message]);
    const optis = (n: number, ribs = 0) => [
      { boat_class_id: "opti", count: n },
      ...(ribs > 0 ? [{ boat_class_id: "rib", count: ribs }] : []),
    ];

    it("counts only a block's own powerboats, since another block may be somewhere else", () => {
      // 6 Optis at 3 per powerboat need 2, and 8 at 8 need 1.
      const racers = { name: "Racers", sailors: 8, ratio: 8, boats: optis(8, 3) };
      expect(short(day([{ name: "Guppies", sailors: 6, ratio: 3, boats: optis(6, 2) }, racers]))).toEqual([]);
      const data = day([{ name: "Guppies", sailors: 6, ratio: 3, boats: optis(6) }, racers]);
      expect(short(data)).toEqual([
        [
          "error",
          "Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 powerboats and has 0: 6 Optis at 3 per powerboat (2).",
        ],
      ]);
      const guppies = data.plan_activity_blocks.find((b) => b.name === "Guppies")!;
      expect(computePlan(data).warnings.find((w) => w.code === "short_of_powerboats")?.subject_id).toBe(guppies.id);
    });

    it("warns, too, when the organization hasn't enough for it", () => {
      const data = day([{ name: "Guppies", sailors: 6, ratio: 3, boats: optis(6, 1) }], 1);
      expect(short(data)).toEqual([
        [
          "error",
          "Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 powerboats and has 1: 6 Optis at 3 per powerboat (2).",
        ],
        ["warning", "Tue July 13, 9:00 am-12:00 pm: 2 powerboats needed if every program fills. A club has 1."],
      ]);
    });

    it("names the span of the day that's short, with the most needed in it, and each class's share then", () => {
      // 9-10: 2 needed, 2 given. 10-12: 3 needed, 2 given. 12-2: 1 needed, none given.
      const [g, r] = [product({ name: "Guppies" }), product({ name: "Racers" })];
      const [og, or] = [g, r].map((p) => offering(p.id, { name: p.name, capacity: 8, target_enrollment: 8 }));
      const ag = activity(og!.id, { date: "2027-07-13", start_time: "09:00", end_time: "12:00" });
      const ar = activity(or!.id, { date: "2027-07-13", start_time: "10:00", end_time: "14:00" });
      const data = emptyPlan({
        boat_classes: classes,
        ...assetList([{ boat_class_id: "rib", count: 6, kind: "powerboat" }]),
        products: [g, r],
        plan_offerings: [{ ...og!, capacity: 6, target_enrollment: 6 }, or!],
        plan_activities: [ag, ar],
        plan_programs: [program(g.id, { sailboats_per_powerboat: 3 }), program(r.id, { sailboats_per_powerboat: 8 })],
        ...blocks(block([ag, ar], {}, { name: "Morning" })),
      });
      data.plan_activity_boats = [
        ...block([ag], { boats: optis(6, 2) }).plan_activity_boats,
        ...block([ar], { boats: optis(8) }).plan_activity_boats,
      ];
      ag.block_id = ar.block_id = data.plan_activity_blocks[0]!.id;
      expect(short(data)).toEqual([
        [
          "error",
          "Tue July 13, 10:00 am-2:00 pm: Morning needs 3 powerboats and has 2: 6 Optis at 3 per powerboat (2) and 8 Optis at 8 per powerboat (1).",
        ],
      ]);
    });

    it("counts only the boats the participants expected need for the error, and every boat given, against the organization's, for the warning", () => {
      // 10 expected fill 5 Sailqubes, 2 powerboats at 3 per powerboat; all 8 given need 3.
      const guppies = (ribs: number): Group => ({
        name: "Guppies",
        sailors: 16,
        expected: 10,
        ratio: 3,
        boats: [
          { boat_class_id: "sailqube", count: 8 },
          { boat_class_id: "rib", count: ribs },
        ],
      });
      expect(short(day([guppies(1)]))).toEqual([
        [
          "error",
          "Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 powerboats and has 1: 5 Sailqubes at 3 per powerboat (1.67).",
        ],
      ]);
      // Given 2 is the planner's choice for the participants expected; the organization has the 3 a full program needs.
      expect(short(day([guppies(2)]))).toEqual([]);
      expect(short(day([guppies(2)], 2))).toEqual([
        ["warning", "Tue July 13, 9:00 am-12:00 pm: 3 powerboats needed if every program fills. A club has 2."],
      ]);
    });

    it("warns once for the organization when every block out at once needs more than it has, naming none", () => {
      // 3 expected need 1 powerboat each, which they're given; all 6 Optis each need 2, 4 together.
      const camp = (name: string, ribs = 1): Group => ({
        name,
        sailors: 6,
        expected: 3,
        ratio: 3,
        boats: optis(6, ribs),
      });
      const out = computePlan(day([camp("Guppies"), camp("Minnows")], 3)).warnings.filter(
        (w) => w.code === "short_of_powerboats",
      );
      expect(out.map((w) => [w.severity, w.subject_id, w.message])).toEqual([
        [
          "warning",
          "powerboats",
          "Tue July 13, 9:00 am-12:00 pm: 4 powerboats needed if every program fills. A club has 3.",
        ],
      ]);
    });

    it("counts the blocks' powerboats together only while their rows have them both out", () => {
      const camp = (name: string, start: string, end: string, onWater?: number): Group => ({
        name,
        sailors: 6,
        expected: 3,
        ratio: 3,
        boats: optis(6, 1),
        start,
        end,
        onWater,
      });
      expect(short(day([camp("Guppies", "09:00", "12:00"), camp("Minnows", "11:00", "14:00")], 3))).toEqual([
        ["warning", "Tue July 13, 11:00 am-12:00 pm: 4 powerboats needed if every program fills. A club has 3."],
      ]);
      // Out 9:30-11:30 and 11:30-1:30.
      expect(short(day([camp("Guppies", "09:00", "12:00", 120), camp("Minnows", "11:00", "14:00", 120)], 3))).toEqual(
        [],
      );
    });

    it("counts only sailboats on the water, not those at anchor", () => {
      const camp = (name: string, onWater?: number | null): Group => ({
        name,
        sailors: 6,
        expected: 3,
        ratio: 3,
        boats: optis(6, 1),
        onWater,
      });
      expect(short(day([camp("Guppies"), camp("Minnows")], 3))).toEqual([
        ["warning", "Tue July 13, 9:00 am-12:00 pm: 4 powerboats needed if every program fills. A club has 3."],
      ]);
      expect(short(day([camp("Guppies"), camp("Minnows", null)], 3))).toEqual([]);
    });

    it("warns only that too many are out when the powerboats given are already more than the organization has", () => {
      const camp = (name: string): Group => ({ name, sailors: 6, expected: 3, ratio: 3, boats: optis(6, 2) });
      const out = computePlan(day([camp("Guppies"), camp("Minnows")], 3)).warnings;
      expect(out.filter((w) => w.code === "short_of_powerboats")).toEqual([]);
      expect(out.filter((w) => w.code === "over_inventory_boats" && w.subject_id === "powerboats")).toEqual([
        expect.objectContaining({ message: "Tue July 13, 9:00 am-12:00 pm: 4 powerboats out at once. A club has 3." }),
      ]);
    });

    it("counts powerboats from any provider, such as a regatta host's, and charges them nothing without a rate", () => {
      const boats = [
        { boat_class_id: "opti", count: 6 },
        { boat_class_id: "rib", count: 1 },
        { boat_class_id: "rib", provider_id: PROVIDER.participants, count: 1 },
      ];
      const data = day([{ name: "Racers", sailors: 6, ratio: 3, boats }]);
      expect(short(data)).toEqual([]);
      expect(total(computePlan(data), { line: "boat_days" })).toBe(0);
    });

    it("counts another provider's powerboats with the organization's when every offering fills", () => {
      // All 8 Sailqubes need 3 powerboats at 3 per powerboat: the organization's 2, and 1 a regatta host lends.
      const boats = (lent: number, ours = 2) => [
        { boat_class_id: "sailqube", count: 8 },
        { boat_class_id: "rib", count: ours },
        { boat_class_id: "rib", provider_id: PROVIDER.participants, count: lent },
      ];
      const guppies = (lent: number, ours = 2): Group => ({
        name: "Guppies",
        sailors: 16,
        expected: 10,
        ratio: 3,
        boats: boats(lent, ours),
      });
      expect(short(day([guppies(1)], 2))).toEqual([]);
      expect(short(day([guppies(0)], 2))).toEqual([
        ["warning", "Tue July 13, 9:00 am-12:00 pm: 3 powerboats needed if every program fills. A club has 2."],
      ]);
      // Too few even with the lent one: the warning counts it.
      expect(short(day([guppies(1, 1)], 1))).toEqual([
        [
          "warning",
          "Tue July 13, 9:00 am-12:00 pm: 3 powerboats needed if every program fills. A club has 1, and 1 more is given.",
        ],
      ]);
    });

    it("counts the boats sailors bring, and any class that seats no sailors as a powerboat", () => {
      const boats = [
        { boat_class_id: "opti", count: 3 },
        { boat_class_id: "opti", provider_id: PROVIDER.participants, count: 3 },
        { boat_class_id: "rib", count: 1 },
        { boat_class_id: "support", count: 1 },
      ];
      expect(short(day([{ name: "Racers", sailors: 6, ratio: 3, boats }]))).toEqual([]);
      expect(short(day([{ name: "Racers", sailors: 6, ratio: 2, boats }]))).toEqual([
        [
          "error",
          "Tue July 13, 9:00 am-12:00 pm: Racers needs 3 powerboats and has 2: 6 Optis at 2 per powerboat (3).",
        ],
      ]);
    });

    it("uses the strictest ratio of a block's programs", () => {
      const g = product({ name: "Guppies" });
      const r = product({ name: "Racers" });
      const offs = [g, r].map((p) => offering(p.id, { name: p.name, capacity: 3, target_enrollment: 3 }));
      const acts = offs.map((o) => activity(o.id, { date: "2027-07-13" }));
      const data = emptyPlan({
        boat_classes: classes,
        ...assetList([{ boat_class_id: "rib", count: 6, kind: "powerboat" }]),
        products: [g, r],
        plan_offerings: offs,
        plan_activities: acts,
        plan_programs: [program(g.id, { sailboats_per_powerboat: 3 }), program(r.id, { sailboats_per_powerboat: 6 })],
        ...block(acts, { boats: optis(6, 1) }),
      });
      expect(short(data)).toEqual([
        [
          "error",
          "Tue July 13, 4:00 pm-6:00 pm: A block needs 2 powerboats and has 1: 6 Optis at 3 per powerboat (2).",
        ],
      ]);
    });

    it("needs no powerboats for a program with no ratio, and asks for one", () => {
      const data = day([{ name: "Guppies", sailors: 6, ratio: null, boats: optis(6) }]);
      expect(short(data)).toEqual([]);
      expect(computePlan(data).warnings.filter((w) => w.code === "no_sailboats_per_powerboat")).toEqual([
        expect.objectContaining({
          category: "data",
          message: "Add 2027 Guppies's sailboats per powerboat to check there are enough powerboats.",
        }),
      ]);
    });

    it("leaves powerboats out of the sailboat check", () => {
      const data = day([{ name: "Guppies", sailors: 6, ratio: 1, boats: optis(6, 1) }], 1);
      expect(codes(data)).not.toContain("short_of_boats");
    });
  });

  describe("boats for a full program", () => {
    const L1 = staffLevel();
    const classes = [
      { id: "sailqube", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null },
      { id: "fj", name: "FJ", max_capacity: 2, footprint_sq_ft: null },
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null },
    ];

    /** Guppies Week 2, for up to 16 sailors and expecting 10, a coach for every 5, in a block given `given`. */
    function guppies(given: Given, owned: Parameters<typeof assetList>[0]) {
      const p = product({ name: "Guppies" });
      const off = offering(p.id, { name: "Guppies Week 2", capacity: 16, target_enrollment: 10 });
      const a = activity(off.id, { date: "2027-07-13", start_time: "09:00", end_time: "12:00" });
      return emptyPlan({
        products: [p],
        plan_programs: [program(p.id, { staff_level_id: L1.staff_level_id, sailors_per_coach: 5 })],
        plan_offerings: [off],
        plan_activities: [a],
        plan_staff_levels: [L1],
        boat_classes: classes,
        ...assetList(owned),
        ...block([a], { staff: [{ staff_level_id: L1.staff_level_id, count: 2 }], ...given }, { name: "Guppies" }),
      });
    }
    const sailqubes = (count: number) => [{ boat_class_id: "sailqube", count }];
    const short = (data: PlanData) => computePlan(data).warnings.filter((w) => w.code === "short_of_boats");

    it("warns when the organization hasn't enough sailboats to seat every sailor of a full program", () => {
      // 5 Sailqubes seat 10; 16 sailors need 8.
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, sailqubes(6));
      expect(short(data)).toEqual([
        expect.objectContaining({
          category: "allocation",
          date: "2027-07-13",
          plan_id: "v1",
          message: "Tue July 13, 9:00 am-12:00 pm: 8 Sailqubes needed if every program fills. A club has 6.",
          subject_id: "sailqube",
        }),
      ]);
      expect(short(guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, sailqubes(8)))).toEqual([]);
    });

    it("doesn't warn about coaches, since more can be hired", () => {
      const data = guppies({ staff: [{ staff_level_id: L1.staff_level_id, count: 1 }] }, []);
      expect(computePlan(data).warnings.filter((w) => w.code === "short_of_boats")).toEqual([]);
    });

    it("counts the seats a block is short across its classes, and adds the fewest boats to seat them", () => {
      // A Harpoon and a Venture seat 12, so 16 sailors are 4 short: 1 more Harpoon, not 2 of each.
      const given = {
        boats: [
          { boat_class_id: "harpoon", count: 1 },
          { boat_class_id: "venture", count: 1 },
        ],
      };
      const data = guppies(given, [
        { boat_class_id: "harpoon", count: 2 },
        { boat_class_id: "venture", count: 1 },
      ]);
      data.boat_classes = [
        ...classes,
        { id: "harpoon", name: "Harpoon", max_capacity: 6, footprint_sq_ft: null },
        { id: "venture", name: "Venture", max_capacity: 6, footprint_sq_ft: null },
      ];
      expect(short(data)).toEqual([]);
      data.boats.splice(1, 1);
      expect(short(data)[0]?.message).toMatch(/2 Harpoons needed if every program fills/);
    });

    it("adds the boat, between classes given alike, of the class the organization has most of, whatever their order", () => {
      const harpoon = { boat_class_id: "harpoon", count: 1 };
      const venture = { boat_class_id: "venture", count: 1 };
      for (const boats of [
        [harpoon, venture],
        [venture, harpoon],
      ]) {
        const data = guppies({ boats }, [
          { boat_class_id: "harpoon", count: 2 },
          { boat_class_id: "venture", count: 1 },
        ]);
        data.boat_classes = [
          ...classes,
          { id: "harpoon", name: "Harpoon", max_capacity: 6, footprint_sq_ft: null },
          { id: "venture", name: "Venture", max_capacity: 6, footprint_sq_ft: null },
        ];
        expect(short(data)).toEqual([]);
      }
    });

    it("keeps the boats sailors bring as they are", () => {
      // 2 of theirs seat 4, so 5 of the organization's seating 10 need to seat 12: 6.
      const given = {
        boats: [
          { boat_class_id: "sailqube", count: 5 },
          { boat_class_id: "sailqube", provider_id: PROVIDER.participants, count: 2 },
        ],
      };
      expect(short(guppies(given, sailqubes(6)))).toEqual([]);
      expect(short(guppies(given, sailqubes(5)))[0]?.message).toMatch(/6 Sailqubes needed/);
    });

    it("scales the organization's own class, not a roomier one another provider brings", () => {
      // 5 Sailqubes seat 10 and the participants' Harpoon 4, so 16 sailors need 1 more Sailqube.
      const data = guppies(
        {
          boats: [
            { boat_class_id: "sailqube", count: 5 },
            { boat_class_id: "harpoon", provider_id: PROVIDER.participants, count: 1 },
          ],
        },
        sailqubes(5),
      );
      data.boat_classes = [
        ...data.boat_classes,
        { id: "harpoon", name: "Harpoon", max_capacity: 4, footprint_sq_ft: null },
      ];
      expect(short(data)[0]?.message).toMatch(/6 Sailqubes needed if every program fills\. A club has 5\.$/);
    });

    it("keeps charters as given, so the organization's own boats make up the rest", () => {
      // 5 seat 10, so 16 sailors need 8, and 2 are chartered.
      const given = {
        boats: [
          { boat_class_id: "sailqube", count: 3 },
          { boat_class_id: "sailqube", provider_id: PROVIDER.charter, count: 2 },
        ],
      };
      expect(short(guppies(given, sailqubes(6)))).toEqual([]);
      expect(short(guppies(given, sailqubes(5)))[0]?.message).toMatch(
        /6 Sailqubes needed if every program fills\. A club has 5\.$/,
      );
    });

    it("doesn't warn about a class the organization has none of, since more can be chartered", () => {
      const data = guppies({ boats: [{ boat_class_id: "fj", provider_id: PROVIDER.charter, count: 5 }] }, sailqubes(6));
      expect(codes(data)).not.toContain("short_of_boats");
    });

    /** Lets Guppies sail `ids`, in the catalog. */
    const sails = (data: PlanData, ids: string[]) => {
      data.programs = [{ id: "guppies", product_id: data.products[0]!.id }];
      data.program_boat_classes = ids.map((id) => ({ program_id: "guppies", boat_class_id: id }));
      return data;
    };

    it("covers a class that runs short with spare boats of another class its programs can sail", () => {
      // 16 sailors need 8 Sailqubes, and the organization has 6, so 2 FJs stand in.
      const owned = [...sailqubes(6), { boat_class_id: "fj", count: 2 }];
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, owned);
      expect(short(data)).toHaveLength(1);
      expect(short(sails(data, ["sailqube", "fj"]))).toEqual([]);
      data.boats.pop();
      expect(short(data)[0]?.message).toMatch(/8 Sailqubes needed if every program fills/);
    });

    it("counts only the stand-ins no other block has out at the same time", () => {
      const data = sails(
        guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, [
          ...sailqubes(6),
          { boat_class_id: "fj", count: 2 },
        ]),
        ["sailqube", "fj"],
      );
      const p = product({ name: "Minnows" });
      const off = offering(p.id, { name: "Minnows Week 2", capacity: 2, target_enrollment: 2 });
      const a = activity(off.id, { date: "2027-07-13", start_time: "10:00", end_time: "11:00" });
      const other = block([a], { boats: [{ boat_class_id: "fj", count: 1 }] }, { name: "Minnows" });
      data.products.push(p);
      data.plan_offerings.push(off);
      data.plan_activities.push(a);
      data.plan_activity_blocks.push(...other.plan_activity_blocks);
      data.plan_activity_boats.push(...other.plan_activity_boats);
      expect(short(data)[0]?.message).toMatch(/8 Sailqubes needed if every program fills/);
    });

    it("lets a class stand in for the sailors of the programs in the block that can sail it", () => {
      const [l, k] = [product({ name: "L Pod" }), product({ name: "K Pod" })];
      const [x, y] = [
        offering(l.id, { capacity: 15, target_enrollment: 11 }),
        offering(k.id, { capacity: 10, target_enrollment: 10 }),
      ];
      const acts = [x, y].map((o) => activity(o.id, { date: "2027-03-02" }));
      // 10 FJs and a C420 seat the 21 expected; the 25 when full need 2 more FJs, or 2 C420s for K Pod.
      const data = emptyPlan({
        products: [l, k],
        plan_offerings: [x, y],
        boat_classes: [...classes, { id: "c420", name: "C420", max_capacity: 2, footprint_sq_ft: null }],
        ...assetList([
          { boat_class_id: "fj", count: 10 },
          { boat_class_id: "c420", count: 6 },
        ]),
        programs: [
          { id: "l", product_id: l.id },
          { id: "k", product_id: k.id },
        ],
        program_boat_classes: [
          { program_id: "l", boat_class_id: "fj" },
          { program_id: "k", boat_class_id: "fj" },
          { program_id: "k", boat_class_id: "c420" },
        ],
        ...block(
          acts,
          {
            boats: [
              { boat_class_id: "fj", count: 10 },
              { boat_class_id: "c420", count: 1 },
            ],
          },
          { name: "Doublehanded Practice" },
        ),
      });
      expect(short(data)).toEqual([]);
      // K Pod's 2 sailors fill the C420 it's given, so none of them can take another.
      y.capacity = 2;
      x.capacity = 21;
      expect(short(data).map((w) => w.message)).toEqual([
        "Tue March 2, 4:00 pm-6:00 pm: 11 FJs needed if every program fills. A club has 10.",
      ]);
      data.program_boat_classes!.pop();
      y.capacity = 10;
      x.capacity = 15;
      expect(short(data).map((w) => w.message)).toEqual([
        "Tue March 2, 4:00 pm-6:00 pm: 12 FJs needed if every program fills. A club has 10.",
      ]);
    });

    it("covers boats given beyond what the organization has, too", () => {
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 7 }] }, [
        ...sailqubes(6),
        { boat_class_id: "fj", count: 1 },
      ]);
      expect(codes(data)).toContain("over_inventory_boats");
      expect(codes(sails(data, ["sailqube", "fj"]))).not.toContain("over_inventory_boats");
    });

    it("is a warning when the organization's boats run short only if every offering fills", () => {
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, sailqubes(6));
      expect(short(data)[0]?.severity).toBe("warning");
    });

    it("is an error when the organization's boats run short even for the sailors expected", () => {
      // 4 Sailqubes seat 8; the 10 expected need 5, and a full 16 need 8.
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 4 }] }, sailqubes(4));
      expect(short(data)).toEqual([
        expect.objectContaining({
          severity: "error",
          message: "Tue July 13, 9:00 am-12:00 pm: 5 Sailqubes needed for the sailors expected. A club has 4.",
        }),
      ]);
    });

    it("adds up the blocks out at once, and warns once for the organization, when they're all out", () => {
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 5 }] }, sailqubes(12));
      const p = product({ name: "Minnows" });
      const off = offering(p.id, { name: "Minnows Week 2", capacity: 8, target_enrollment: 4 });
      const a = activity(off.id, { date: "2027-07-13", start_time: "10:00", end_time: "11:00" });
      const other = block([a], { boats: [{ boat_class_id: "sailqube", count: 2 }] }, { name: "Minnows" });
      data.products.push(p);
      data.plan_offerings.push(off);
      data.plan_activities.push(a);
      data.plan_activity_blocks.push(...other.plan_activity_blocks);
      data.plan_activity_boats.push(...other.plan_activity_boats);
      // 8 for Guppies and 4 for Minnows.
      expect(short(data)).toEqual([]);
      data.boats.pop();
      expect(short(data).map((w) => w.message)).toEqual([
        "Tue July 13, 10:00 am-11:00 am: 12 Sailqubes needed if every program fills. A club has 11.",
      ]);
      a.start_time = "13:00";
      a.end_time = "14:00";
      expect(short(data)).toEqual([]);
    });

    it("warns only that too many are out when the boats given are already more than the organization has", () => {
      const data = guppies({ boats: [{ boat_class_id: "sailqube", count: 7 }] }, sailqubes(6));
      expect(codes(data)).toContain("over_inventory_boats");
      expect(codes(data)).not.toContain("short_of_boats");
    });
  });

  describe("seats for the sailors expected", () => {
    const classes = [
      { id: "opti", name: "Opti", max_capacity: 1, footprint_sq_ft: null },
      { id: "sailqube", name: "Sailqube", max_capacity: 1, footprint_sq_ft: null },
      { id: "fj", name: "FJ", max_capacity: 2, footprint_sq_ft: null },
    ];
    const seats = (data: PlanData) =>
      computePlan(data)
        .warnings.filter((w) => w.code === "boats_seat_too_few")
        .map((w) => [w.severity, w.date, w.message]);

    /** Race and Development on each of `dates`, each with its own practice and boats, in one block a day. */
    function teams(race: Given, development: Given, shared?: Given, dates = ["2027-03-01"]) {
      const [r, d] = [product({ name: "Race" }), product({ name: "Development" })];
      const [x, y] = [
        offering(r.id, { capacity: 10, target_enrollment: 8 }),
        offering(d.id, { capacity: 10, target_enrollment: 10 }),
      ];
      const days = dates.map((date) => {
        const [ax, ay] = [x, y].map((o) => activity(o.id, { date }));
        const rows = block([ax!, ay!], shared ?? {}, { name: "Race and Development" });
        const own = [given(ax!, race), given(ay!, development)];
        return { ...rows, plan_activities: rows.plan_activities ?? [ax!, ay!], own };
      });
      return emptyPlan({
        products: [r, d],
        plan_offerings: [x, y],
        plan_activities: days.flatMap((day) => day.plan_activities),
        boat_classes: classes,
        ...assetList([
          { boat_class_id: "opti", count: 27 },
          { boat_class_id: "sailqube", count: 12 },
        ]),
        plan_activity_blocks: days.flatMap((day) => day.plan_activity_blocks),
        plan_activity_staff: [],
        plan_activity_boats: days.flatMap((day) => [
          ...day.plan_activity_boats,
          ...day.own.flatMap((g) => g.plan_activity_boats),
        ]),
      });
    }

    it("is an error when an offering's boats seat fewer than its sailors expected, though the club has more", () => {
      const data = teams(
        { boats: [{ boat_class_id: "opti", count: 9 }] },
        { boats: [{ boat_class_id: "sailqube", count: 2 }] },
      );
      expect(seats(data)).toEqual([
        ["error", "2027-03-01", "Race and Development: 2027 Development's boats seat 2 of the 10 sailors expected."],
      ]);
      expect(codes(data)).not.toContain("short_of_boats");
      expect(
        seats(
          teams(
            { boats: [{ boat_class_id: "opti", count: 9 }] },
            { boats: [{ boat_class_id: "sailqube", count: 10 }] },
          ),
        ),
      ).toEqual([]);
    });

    it("doesn't let one offering's own boats, or the boats its sailors bring, seat another's sailors", () => {
      const data = teams(
        { boats: [{ boat_class_id: "opti", provider_id: PROVIDER.participants, count: 18 }] },
        { boats: [{ boat_class_id: "sailqube", count: 2 }] },
      );
      expect(seats(data)).toHaveLength(1);
      data.plan_activity_boats.push({
        ...data.plan_activity_boats.find((b) => b.boat_class_id === "sailqube")!,
        id: "theirs",
        provider_id: PROVIDER.participants,
        count: 8,
      });
      expect(seats(data)).toEqual([]);
    });

    it("counts a shared activity's seats for any offering in the block, and names the block", () => {
      const data = teams({}, {}, { boats: [{ boat_class_id: "fj", count: 8 }] });
      expect(seats(data)).toEqual([
        ["error", "2027-03-01", "Race and Development's boats seat 16 of the 18 sailors expected."],
      ]);
      data.plan_activity_boats[0]!.count = 9;
      expect(seats(data)).toEqual([]);
    });

    it("doesn't check a block given no sailboats yet", () => {
      expect(seats(teams({}, {}))).toEqual([]);
    });

    it("gives the error on each date it happens", () => {
      const data = teams(
        { boats: [{ boat_class_id: "opti", count: 9 }] },
        { boats: [{ boat_class_id: "sailqube", count: 2 }] },
        undefined,
        ["2027-03-01", "2027-03-03"],
      );
      expect(seats(data).map(([, date]) => date)).toEqual(["2027-03-01", "2027-03-03"]);
    });
  });

  describe("sailors on the water at once", () => {
    const classes = [
      { id: "fj", name: "FJ", max_capacity: 2, footprint_sq_ft: null },
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null },
    ];
    const checks = ["boats_seat_too_few", "short_of_boats", "short_of_staff", "short_of_powerboats"];
    const found = (data: PlanData) =>
      computePlan(data)
        .warnings.filter((w) => checks.includes(w.code))
        .map((w) => [w.code, w.message]);

    /** Three pods of 15, 12 and 12 sharing a practice with 12 FJs, 2 coaches and 2 RIBs, in a block given `limit`. */
    function practice(limit: { on_water_cap?: number; on_water_share?: number } = {}) {
      const pods = ["A Pod", "B Pod", "C Pod"].map((name) => product({ name }));
      const offerings = pods.map((p, i) =>
        offering(p.id, { target_enrollment: i === 0 ? 15 : 12, capacity: i === 0 ? 15 : 12 }),
      );
      const own = offerings.map((o) => activity(o.id, { date: "2027-03-05", start_time: "16:30", end_time: "18:30" }));
      const rows = block(
        own,
        {
          staff: [{ count: 2 }],
          boats: [
            { boat_class_id: "fj", count: 12 },
            { boat_class_id: "rib", count: 2 },
          ],
        },
        { name: "Practice", ...limit },
      );
      return emptyPlan({
        boat_classes: classes,
        ...assetList([
          { boat_class_id: "fj", count: 12 },
          { boat_class_id: "rib", count: 2, kind: "powerboat" },
        ]),
        products: pods,
        plan_programs: pods.map((p) => program(p.id, { sailors_per_coach: 12, sailboats_per_powerboat: 6 })),
        plan_offerings: offerings,
        ...rows,
      });
    }

    it("counts every sailor on the water with neither a cap nor a share", () => {
      expect(found(practice())).toEqual([
        ["boats_seat_too_few", "Practice's boats seat 24 of the 39 sailors expected."],
        ["short_of_boats", "Fri March 5, 4:30 pm-6:30 pm: 20 FJs needed for the sailors expected. A club has 12."],
        ["short_of_staff", "Fri March 5, 4:30 pm-6:30 pm: Practice needs 4 staff. It has 2."],
        [
          "short_of_powerboats",
          "Fri March 5, 4:30 pm-6:30 pm: Practice needs 4 powerboats and has 2: 20 FJs at 6 per powerboat (3.33).",
        ],
        [
          "short_of_powerboats",
          "Fri March 5, 4:30 pm-6:30 pm: 4 powerboats needed if every program fills. A club has 2.",
        ],
      ]);
    });

    it("sizes boats, seats, staff and powerboats for the cap", () => {
      // 24 sailors seat 12 FJs, need 2 coaches at 12 a coach, and 2 RIBs at 6 FJs a RIB.
      expect(found(practice({ on_water_cap: 24 }))).toEqual([]);
      expect(found(practice({ on_water_cap: 30 }))).toContainEqual([
        "boats_seat_too_few",
        "Practice's boats seat 24 of the 30 sailors on the water.",
      ]);
    });

    it("rounds a share up to whole sailors", () => {
      // 60% of 39 is 23.4, so 24 are on the water.
      expect(found(practice({ on_water_share: 0.6 }))).toEqual([]);
      expect(found(practice({ on_water_share: 0.65 }))).toContainEqual([
        "boats_seat_too_few",
        "Practice's boats seat 24 of the 26 sailors on the water.",
      ]);
    });

    it("uses the smaller of a cap and a share", () => {
      expect(found(practice({ on_water_cap: 30, on_water_share: 0.6 }))).toEqual([]);
      expect(found(practice({ on_water_cap: 24, on_water_share: 0.9 }))).toEqual([]);
    });

    it("splits the sailors on the water among the pods by their sailors, in whole sailors", () => {
      // Of a cap of 10: 15, 12 and 12 of 39 are 3.8, 3.1 and 3.1, so 4, 3 and 3.
      const data = practice({ on_water_cap: 10 });
      data.plan_programs.forEach((p, i) => (p.sailors_per_coach = i === 0 ? 4 : null));
      data.plan_activity_staff[0]!.count = 1;
      expect(found(data)).toEqual([]);
      data.plan_programs[0]!.sailors_per_coach = 3;
      expect(found(data).map(([code]) => code)).toEqual(["short_of_staff"]);
    });

    it("lets the seats take as many sailors as leave the sailors on the water seated", () => {
      const most = (data: PlanData) =>
        computePlan(data)
          .pnl.filter((r) => r.level === "offering")
          .map((r) => [r.enrollment, r.allocated_capacity]);
      // With every other pod full, 24 seats leave nothing for the third.
      expect(most(practice())).toEqual([
        [15, 0],
        [12, 0],
        [12, 0],
      ]);
      // 24 seats seat a cap of 24, however many sign up.
      expect(most(practice({ on_water_cap: 24 }))).toEqual([
        [15, null],
        [12, null],
        [12, null],
      ]);
      // 60% of 16 and the other 24 is 24, and of 17 and 24 is 25; 60% of 13 and the other 27 is 24.
      expect(most(practice({ on_water_share: 0.6 }))).toEqual([
        [15, 16],
        [12, 13],
        [12, 13],
      ]);
    });

    it("changes no enrollment or revenue", () => {
      const before = computePlan(practice()).pnl;
      const after = computePlan(practice({ on_water_cap: 24 })).pnl;
      expect(after.map((r) => [r.enrollment, r.by_account])).toEqual(before.map((r) => [r.enrollment, r.by_account]));
    });
  });

  describe("inventory", () => {
    /** Two blocks on July 13, with `first` and `second` Sailqubes, at the given times. */
    function twoBlocks(
      first: number,
      second: number,
      times: [string, string][],
      chartered = 0,
      onWater: [(number | null)?, (number | null)?] = [],
    ) {
      const [guppies, minnows] = [product({ name: "Guppies" }), product({ name: "Minnows" })];
      const [x, y] = [
        offering(guppies.id, { name: "Week 3", target_enrollment: 1 }),
        offering(minnows.id, { name: "Week 3", target_enrollment: 1 }),
      ];
      const ax = activity(x.id, { date: "2027-07-13", start_time: times[0]![0], end_time: times[0]![1] });
      const ay = activity(y.id, { date: "2027-07-13", start_time: times[1]![0], end_time: times[1]![1] });
      const given = (n: number, on_water?: number | null) => ({
        on_water,
        boats: [
          { boat_class_id: "sailqube", count: n },
          { boat_class_id: "sailqube", provider_id: PROVIDER.charter, count: chartered },
        ],
      });
      return emptyPlan({
        products: [guppies, minnows],
        plan_offerings: [x, y],
        plan_activities: [ax, ay],
        boat_classes: [{ id: "sailqube", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null }],
        ...assetList([{ boat_class_id: "sailqube", count: 12 }]),
        ...blocks(
          block([ax], given(first, onWater[0]), { name: "Guppies" }),
          block([ay], given(second, onWater[1]), { name: "Minnows" }),
        ),
      });
    }
    const morning: [string, string][] = [
      ["09:00", "12:00"],
      ["09:30", "11:30"],
    ];

    it("warns once for the organization when more of its boats are out at once than it has, when they're all out", () => {
      const out = computePlan(twoBlocks(9, 5, morning));
      expect(out.warnings).toContainEqual(
        expect.objectContaining({
          code: "over_inventory_boats",
          category: "allocation",
          date: "2027-07-13",
          plan_id: "v1",
          subject_id: "sailqube",
          message: "Tue July 13, 9:30 am-11:30 am: 14 Sailqubes out at once. A club has 12.",
        }),
      );
    });

    it("counts boats out for their activities' whole times, on the water or not", () => {
      const ends: [string, string][] = [
        ["09:00", "12:00"],
        ["11:00", "14:00"],
      ];
      const over = (data: PlanData) =>
        computePlan(data)
          .warnings.filter((w) => w.code === "over_inventory_boats")
          .map((w) => w.message);
      const both = ["Tue July 13, 11:00 am-12:00 pm: 14 Sailqubes out at once. A club has 12."];
      expect(over(twoBlocks(9, 5, ends))).toEqual(both);
      // On the water 9:30-11:30 and 11:30-1:30, or not at all, but out together from 11 to 12.
      expect(over(twoBlocks(9, 5, ends, 0, [120, 120]))).toEqual(both);
      expect(over(twoBlocks(9, 5, ends, 0, [null, null]))).toEqual(both);
    });

    it("names no block, even when only one is over", () => {
      const out = computePlan(twoBlocks(14, 0, morning));
      expect(out.warnings.map((w) => w.message)).toContain(
        "Tue July 13, 9:00 am-12:00 pm: 14 Sailqubes out at once. A club has 12.",
      );
    });

    it("uses a boat class's name as given unless it's one word", () => {
      const data = twoBlocks(9, 5, morning);
      data.boat_classes[0]!.name = "Laser Radial";
      expect(computePlan(data).warnings.map((w) => w.message)).toContain(
        "Tue July 13, 9:30 am-11:30 am: 14 Laser Radial out at once. A club has 12.",
      );
    });

    it("lets another class stand in boat for boat, however few sailors the blocks have", () => {
      const data = twoBlocks(9, 5, morning);
      data.boat_classes.push({ id: "fj", name: "FJ", max_capacity: 2, footprint_sq_ft: null });
      Object.assign(
        data,
        assetList([
          { boat_class_id: "sailqube", count: 12 },
          { boat_class_id: "fj", count: 2 },
        ]),
      );
      data.programs = data.products.map((p) => ({ id: p.id, product_id: p.id }));
      data.program_boat_classes = data.products.flatMap((p) =>
        ["sailqube", "fj"].map((id) => ({ program_id: p.id, boat_class_id: id })),
      );
      expect(codes(data)).not.toContain("over_inventory_boats");
    });

    it("lets a morning block and an afternoon block use the same boats", () => {
      expect(
        codes(
          twoBlocks(9, 5, [
            ["09:00", "12:00"],
            ["13:00", "16:00"],
          ]),
        ),
      ).not.toContain("over_inventory_boats");
    });

    it("counts a boat from the day the organization gets it until the day it disposes of it", () => {
      const data = twoBlocks(9, 5, morning);
      const sailqubes = (boats: Parameters<typeof assetList>[0]) => Object.assign(data, assetList(boats));
      sailqubes([
        { boat_class_id: "sailqube", count: 12 },
        { boat_class_id: "sailqube", count: 2, acquired_on: "2027-07-13" },
      ]);
      expect(codes(data)).not.toContain("over_inventory_boats");
      sailqubes([
        { boat_class_id: "sailqube", count: 12 },
        { boat_class_id: "sailqube", count: 2, acquired_on: "2027-07-14" },
      ]);
      expect(codes(data)).toContain("over_inventory_boats");
      sailqubes([
        { boat_class_id: "sailqube", count: 12 },
        { boat_class_id: "sailqube", count: 2, disposed_on: "2027-07-14" },
      ]);
      expect(codes(data)).not.toContain("over_inventory_boats");
      sailqubes([
        { boat_class_id: "sailqube", count: 12 },
        { boat_class_id: "sailqube", count: 2, disposed_on: "2027-07-13" },
      ]);
      expect(codes(data)).toContain("over_inventory_boats");
    });

    it("says the organization has none of a boat class with no boats that day", () => {
      const data = Object.assign(twoBlocks(9, 5, morning), assetList([{ boat_class_id: "opti", count: 12 }]));
      expect(computePlan(data).warnings.map((w) => w.message)).toContain(
        "Tue July 13, 9:30 am-11:30 am: 14 Sailqubes out at once. A club has 0.",
      );
    });

    it("counts powerboats of a class the same way, such as RIBs", () => {
      const data = twoBlocks(4, 3, morning);
      data.boat_classes[0]!.name = "RIB";
      Object.assign(data, assetList([{ boat_class_id: "sailqube", count: 6, kind: "powerboat" }]));
      expect(computePlan(data).warnings.map((w) => w.message)).toContain(
        "Tue July 13, 9:30 am-11:30 am: 7 RIBs out at once. A club has 6.",
      );
    });

    it("doesn't count other providers' boats against the organization's", () => {
      expect(codes(twoBlocks(6, 6, morning, 4))).not.toContain("over_inventory_boats");
    });

    it("counts a block with no times as out all day", () => {
      const data = twoBlocks(9, 5, [
        ["09:00", "12:00"],
        ["13:00", "16:00"],
      ]);
      data.plan_activities[1]!.start_time = null;
      data.plan_activities[1]!.end_time = null;
      expect(codes(data)).toContain("over_inventory_boats");
    });

    it("warns about each day on its own, so it shows beside that day's date", () => {
      const data = twoBlocks(9, 5, morning);
      for (const [i, n] of [9, 5].entries()) {
        const a = activity(data.plan_offerings[i]!.id, { date: "2027-07-14", start_time: "09:00", end_time: "12:00" });
        const next = block([a], { boats: [{ boat_class_id: "sailqube", count: n }] });
        data.plan_activities.push(a);
        data.plan_activity_blocks.push(...next.plan_activity_blocks);
        data.plan_activity_boats.push(...next.plan_activity_boats);
      }
      const out = computePlan(data).warnings.filter((w) => w.code === "over_inventory_boats");
      expect(out.map((w) => [w.date, w.message])).toEqual([
        ["2027-07-13", "Tue July 13, 9:30 am-11:30 am: 14 Sailqubes out at once. A club has 12."],
        ["2027-07-14", "Wed July 14, 9:00 am-12:00 pm: 14 Sailqubes out at once. A club has 12."],
      ]);
    });
  });

  it("warns about an activity in a block on another date, and one in a missing block", () => {
    const { data, a } = onePractice();
    a.date = "2027-06-02";
    expect(codes(data)).toContain("block_date_mismatch");
    a.block_id = "missing";
    expect(codes(data)).toContain("unknown_block");
  });

  it("books an activity's costs to its offering, each its whole amount", () => {
    const p = product();
    const off = offering(p.id, { target_enrollment: 7 });
    const overnight = activity(off.id, { date: "2027-06-11" });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [off],
      plan_activities: [overnight],
      plan_activity_costs: [
        cost(overnight.id, { name: "Airfare", amount_cents: 60_000 }),
        cost(overnight.id, { name: "Food", amount_cents: 45_000, account_id: A.resources }),
      ],
    });
    const out = computePlan(data);
    expect(total(out, { line: "costs", account_id: A.travel, cost_center_id: off.id })).toBe(60_000);
    expect(total(out, { line: "costs", account_id: A.resources, cost_center_id: off.id })).toBe(45_000);
    expect(out.lines).toContainEqual(expect.objectContaining({ line_name: "Food" }));
    // The planner's number stands, whatever the enrollment.
    off.target_enrollment = 3;
    expect(total(computePlan(data), { line: "costs", account_id: A.resources })).toBe(45_000);
  });

  it("books a cost at a rate as its quantity × the rate, on the rate's account", () => {
    const p = product();
    const off = offering(p.id, { target_enrollment: 7 });
    const travel = activity(off.id, { date: "2027-10-16", kind: "travel", uses_boats: false });
    const lodging = rate({ name: "Lodging, a night", amount_cents: 15_000, account_id: A.travel });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [off],
      plan_activities: [travel],
      plan_rates: [lodging],
      plan_activity_costs: [
        cost(travel.id, { name: "Hotel", rate_id: lodging.id, quantity: 6, account_id: null, amount_cents: null }),
      ],
    });
    const out = computePlan(data);
    const line = out.lines.find((l) => l.line_name === "Hotel")!;
    expect(line).toMatchObject({ account_id: A.travel, amount_cents: 90_000, cost_center_id: off.id });
    expect(line.how).toMatchObject({ quantity: 6, quantity_unit: "nights", unit_rate_cents: 15_000 });
  });

  it("warns about a cost at a missing rate, or with neither a rate nor an amount and account", () => {
    const p = product();
    const off = offering(p.id, { target_enrollment: 7 });
    const a = activity(off.id);
    const data = emptyPlan({
      products: [p],
      plan_offerings: [off],
      plan_activities: [a],
      plan_activity_costs: [
        cost(a.id, { name: "Hotel", rate_id: "missing", amount_cents: null, account_id: null }),
        cost(a.id, { name: "Van", amount_cents: 40_000, account_id: null }),
      ],
    });
    const out = computePlan(data);
    expect(total(out, { line: "costs" })).toBe(0);
    expect(out.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["unknown_rate", "cost_without_amount"]));
  });

  it("counts a cost toward MTDC only if its account does", () => {
    const p = product();
    const off = offering(p.id, { target_enrollment: 7 });
    const overnight = activity(off.id, { uses_boats: false });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [off],
      plan_activities: [overnight],
      plan_activity_costs: [
        cost(overnight.id, { name: "Airfare", amount_cents: 60_000 }),
        cost(overnight.id, { name: "Food", amount_cents: 45_000, account_id: A.resources }),
      ],
    });
    data.accounts = data.accounts.map((a) => (a.id === A.resources ? { ...a, included_in_mtdc: false } : a));
    expect(pnlOf(computePlan(data), off.id).mtdc_cents).toBe(60_000);
  });

  it("shares a cost on an activity with no offering among its block's offerings, by participants", () => {
    const p = product();
    const [x, y] = [offering(p.id, { target_enrollment: 6 }), offering(p.id, { target_enrollment: 2 })];
    const [ax, ay] = [activity(x.id), activity(y.id)];
    const shared = activity("", { offering_id: null, kind: "travel", uses_boats: false });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [x, y],
      plan_activities: [ax, ay, shared],
      plan_activity_costs: [cost(shared.id, { name: "Van rental", amount_cents: 40_000 })],
      ...block([ax, ay, shared]),
    });
    const out = computePlan(data);
    expect(total(out, { line: "costs", cost_center_id: x.id })).toBe(30_000);
    expect(total(out, { line: "costs", cost_center_id: y.id })).toBe(10_000);
    const line = out.lines.find((l) => l.line_key.startsWith("costs:") && l.cost_center_id === x.id);
    expect(line?.how).toMatchObject({ calculated_as: "share", share_basis: 6, share_percent: 0.75 });
    const whole = out.shared_costs[(line!.how.whole as { shared_cost_index: number }).shared_cost_index];
    expect(whole).toMatchObject({ amount_cents: 40_000, split_by: "target_enrollment", split_total: 8 });
  });

  it("warns about a cost on an activity whose block has no offering to pay for it", () => {
    const shared = activity("", { offering_id: null, kind: "travel", uses_boats: false });
    const data = emptyPlan({
      plan_activities: [shared],
      plan_activity_costs: [cost(shared.id, { name: "Van rental", amount_cents: 40_000 })],
      ...block([shared], {}, { name: "Regatta trip" }),
    });
    const out = computePlan(data);
    expect(total(out, { line: "costs" })).toBe(0);
    expect(out.warnings).toContainEqual(
      expect.objectContaining({
        code: "cost_without_offerings",
        message: "Van rental on Regatta trip has no offering in its block to pay for it, so it costs nothing.",
        plan_id: "v1",
        date: "2027-06-01",
      }),
    );
  });

  it("names the plan and the date of a warning about one block's rows", () => {
    const { data } = onePractice({ staff: [{ staff_level_id: "missing" }] });
    expect(computePlan(data).warnings).toContainEqual(
      expect.objectContaining({ code: "unknown_staff_level", category: "data", plan_id: "v1", date: "2027-06-01" }),
    );
  });
});

describe("a block costs what it's given", () => {
  const coach = staffLevel({ hourly_rate_cents: 2000 });
  const director = position({ name: "Sailing Director" });

  /** An offering for up to `max` sailors, expecting `expected`, with one practice, 4pm to 6pm, in a block given `given`. */
  function full(max: number, expected: number, given: Given, extra: Partial<PlanData> = {}, perCoach = 5) {
    const p = product({ name: "Guppies" });
    const off = offering(p.id, { name: "Guppies Week 2", capacity: max, target_enrollment: expected });
    const a = activity(off.id);
    const data = emptyPlan({
      products: [p],
      plan_programs: [program(p.id, { staff_level_id: coach.staff_level_id, sailors_per_coach: perCoach })],
      plan_offerings: [off],
      plan_activities: [a],
      plan_staff_levels: [coach],
      plan_salaried_positions: [director],
      ...block([a], given),
      ...extra,
    });
    return { off, data };
  }

  it("pays every coach it's given, however many sailors are expected", () => {
    const wages = (expected: number) => {
      const { data, off } = full(20, expected, { staff: [{ staff_level_id: coach.staff_level_id, count: 4 }] });
      const out = computePlan(data);
      expect(out.activities[0]?.coaches).toBe(4);
      return total(out, { line: "coach_wages", cost_center_id: off.id });
    };
    // 4 coaches × 2 h × 2000¢
    expect(wages(5)).toBe(16_000);
    expect(wages(20)).toBe(16_000);
  });

  it("pays a salaried coach on salary, and the hourly coaches beside them", () => {
    const { data } = full(10, 5, {
      staff: [{ position_id: director.id }, { staff_level_id: coach.staff_level_id, count: 1 }],
    });
    const out = computePlan(data);
    expect(total(out, { line: "coach_wages" })).toBe(4000);
    expect(out.positions[0]?.salaried_coaching_hours).toBe(2);
  });

  it("costs every boat it's given, the organization's and a charter's, however many sailors are expected", () => {
    const rate = (boat_class_id: string, fields: Partial<PlanBoatRate>): PlanBoatRate => ({
      id: boat_class_id,
      plan_id: "v1",
      boat_class_id,
      maintenance_per_boat_hour_cents: 0,
      ...fields,
    });
    const { data } = full(
      16,
      10,
      {
        staff: [{ staff_level_id: coach.staff_level_id, count: 4 }],
        boats: [
          { boat_class_id: "fj", count: 8 },
          { boat_class_id: "fj", provider_id: PROVIDER.charter, count: 4 },
          { boat_class_id: "rib", count: 3 },
        ],
      },
      {
        boat_classes: [
          { id: "fj", name: "FJ", max_capacity: 2, footprint_sq_ft: null },
          { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null, account_id: A.powerboats },
        ],
        plan_boat_rates: [
          rate("fj", { maintenance_per_boat_hour_cents: 100 }),
          rate("rib", { fuel_per_hour_cents: 1000 }),
        ],
        plan_boat_provider_rates: [
          { id: "day-fj", plan_id: "v1", provider_id: PROVIDER.charter, boat_class_id: "fj", per_day_cents: 5000 },
        ],
      },
    );
    const out = computePlan(data);
    // 8 boats × 2 h × 100¢
    expect(total(out, { line: "boats", account_id: A.boats })).toBe(1600);
    // 3 RIBs × 2 h × 1000¢
    expect(total(out, { line: "boats", account_id: A.powerboats })).toBe(6000);
    // 4 chartered × 5000¢
    expect(total(out, { line: "boat_days" })).toBe(20_000);
    expect(out.activities[0]).toMatchObject({ boats: 15 });
  });

  it("gives the most sailors the block's boats can seat, whatever its coaches", () => {
    const { data, off } = full(
      16,
      10,
      { staff: [{ staff_level_id: coach.staff_level_id, count: 1 }], boats: [{ boat_class_id: "q", count: 6 }] },
      { boat_classes: [{ id: "q", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null }] },
    );
    data.plan_activities[0]!.uses_boats = true;
    // One coach for 5 sailors doesn't limit it: more coaches can be hired.
    expect(pnlOf(computePlan(data), off.id)).toMatchObject({ capacity: 16, allocated_capacity: 12 });
    data.plan_activity_boats[0]!.count = 20;
    expect(pnlOf(computePlan(data), off.id).allocated_capacity).toBe(40);
  });

  it("gives no number, and no warning, for blocks that don't use boats", () => {
    const { data, off } = full(16, 10, { staff: [{ staff_level_id: coach.staff_level_id, count: 1 }] });
    data.plan_activities[0]!.uses_boats = false;
    const out = computePlan(data);
    expect(pnlOf(out, off.id).allocated_capacity).toBeNull();
  });

  it("doesn't warn when the boats seat fewer than the max, since short of boats covers it", () => {
    const { data } = full(
      16,
      10,
      { staff: [{ staff_level_id: coach.staff_level_id, count: 4 }], boats: [{ boat_class_id: "q", count: 6 }] },
      { boat_classes: [{ id: "q", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null }] },
    );
    data.plan_activities[0]!.uses_boats = true;
    expect(computePlan(data).warnings.map((w) => w.code)).not.toContain("capacity_below_max");
  });

  it("leaves room in a shared block for the other offering's most", () => {
    const [g, m] = [product(), product()];
    const og = offering(g.id, { capacity: 10, target_enrollment: 4 });
    const om = offering(m.id, { capacity: 5, target_enrollment: 2 });
    const acts = [activity(og.id, { uses_boats: true }), activity(om.id, { uses_boats: true })];
    const out = computePlan(
      emptyPlan({
        products: [g, m],
        plan_offerings: [og, om],
        plan_activities: acts,
        boat_classes: [{ id: "q", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null }],
        ...block(acts, { boats: [{ boat_class_id: "q", count: 10 }] }),
      }),
    );
    // 20 seats, less the other offering's max.
    expect(pnlOf(out, og.id).allocated_capacity).toBe(15);
    expect(pnlOf(out, om.id).allocated_capacity).toBe(10);
  });

  it("takes the fewest sailors any of the offering's blocks can seat", () => {
    const p = product();
    const off = offering(p.id, { capacity: 16 });
    const [a, b] = [activity(off.id, { uses_boats: true }), activity(off.id, { date: "2027-06-02", uses_boats: true })];
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [off],
        plan_activities: [a, b],
        boat_classes: [{ id: "q", name: "Sailqube", max_capacity: 2, footprint_sq_ft: null }],
        ...blocks(
          block([a], { boats: [{ boat_class_id: "q", count: 8 }] }),
          block([b], { boats: [{ boat_class_id: "q", count: 4 }] }),
        ),
      }),
    );
    expect(pnlOf(out, off.id).allocated_capacity).toBe(8);
  });

  describe("breakeven", () => {
    const withCosts = (capacity: number | null, price: number, costs: number) => {
      const p = product();
      const off = offering(p.id, { capacity, target_enrollment: 1, price_cents: price });
      const data = emptyPlan({
        products: [p],
        plan_offerings: [off],
        plan_budget_lines: [budgetLine({ cost_center_type: "offering", cost_center_id: off.id, amount_cents: costs })],
      });
      return pnlOf(computePlan(data), off.id).breakeven_enrollment;
    };

    it("is the fewest sailors at which the offering covers its costs", () => {
      expect(withCosts(16, 50_000, 300_000)).toBe(6);
      expect(withCosts(16, 50_000, 0)).toBe(1);
    });

    it("is null when the offering doesn't cover its costs even when full, or has no capacity", () => {
      expect(withCosts(10, 10_000, 200_000)).toBeNull();
      expect(withCosts(null, 50_000, 300_000)).toBeNull();
    });

    it("warns when the offering breaks even above its target, or never does", () => {
      const warningsFor = (capacity: number | null, price: number, costs: number) => {
        const p = product();
        const off = offering(p.id, { capacity, target_enrollment: 1, price_cents: price });
        const data = emptyPlan({
          products: [p],
          plan_offerings: [off],
          plan_budget_lines: [
            budgetLine({ cost_center_type: "offering", cost_center_id: off.id, amount_cents: costs }),
          ],
        });
        return computePlan(data)
          .warnings.filter((w) => w.subject_id === off.id)
          .map((w) => [w.code, w.message.replace(/^.+? (?=breaks|loses)/, "It ")]);
      };
      expect(warningsFor(16, 50_000, 300_000)).toEqual([
        ["breakeven_above_target", "It breaks even at 6. Target is 1."],
      ]);
      expect(warningsFor(10, 10_000, 200_000)).toEqual([["never_breaks_even", "It loses money even when full."]]);
      expect(warningsFor(16, 50_000, 0)).toEqual([]);
      expect(warningsFor(null, 50_000, 300_000)).toEqual([]);
    });

    it("is an error when an offering's target is more than its capacity", () => {
      const p = product({ name: "Opti Race Team" });
      const off = offering(p.id, { capacity: 10, target_enrollment: 12 });
      const errors = (data: PlanData) => computePlan(data).warnings.filter((w) => w.code === "target_above_capacity");
      const data = emptyPlan({ products: [p], plan_offerings: [off] });
      expect(errors(data)).toEqual([
        expect.objectContaining({
          category: "data",
          severity: "error",
          subject_id: off.id,
          message: "2027 Opti Race Team's target is 12, more than its capacity of 10.",
        }),
      ]);
      off.target_enrollment = 10;
      expect(errors(data)).toEqual([]);
    });

    it("counts the year's indirect cost rate on its own MTDC, which grows with its enrollment", () => {
      const p = product();
      const ga = pool();
      const off = offering(p.id, { capacity: 16, target_enrollment: 1, price_cents: 10_000, cogs_rate: 0.5 });
      const other = offering(p.id);
      const data = emptyPlan({
        products: [p],
        plan_offerings: [off, other],
        plan_pools: [ga],
        plan_budget_lines: [
          budgetLine({ cost_center_type: "offering", cost_center_id: off.id, amount_cents: 10_000 }),
          // With its 15,000¢ of MTDC at its target, the year's rate is 25%.
          budgetLine({ cost_center_type: "offering", cost_center_id: other.id, amount_cents: 3_985_000 }),
          budgetLine({ cost_center_type: "pool", cost_center_id: ga.id, amount_cents: 1_000_000 }),
        ],
      });
      // Each sailor brings 10_000¢, less 5000¢ of COGS and 1250¢ of indirect costs on it: 3750¢ toward
      // the 10_000¢ line and its 2500¢ of indirect costs.
      expect(pnlOf(computePlan(data), off.id).breakeven_enrollment).toBe(4);
    });

    it("counts every coach the block is given, whoever signs up", () => {
      const { data, off } = full(10, 10, { staff: [{ staff_level_id: coach.staff_level_id, count: 2 }] });
      data.plan_offerings[0]!.price_cents = 2000;
      // Two coaches cost 2 × 2 h × 2000¢ = 8000¢, which 4 sailors pay.
      expect(pnlOf(computePlan(data), off.id).breakeven_enrollment).toBe(4);
      data.plan_budget_lines = [
        budgetLine({ cost_center_type: "offering", cost_center_id: off.id, amount_cents: 10_000 }),
      ];
      // 9 sailors pay 18_000¢ against the coaches' 8000¢ + 10_000¢.
      expect(pnlOf(computePlan(data), off.id).breakeven_enrollment).toBe(9);
    });

    // It works out about 2,500 plans, which takes a CI runner more than the 5s default.
    it(
      "finds the same number as trying each one in turn, with a block's costs shared with another offering",
      { timeout: 30_000 },
      () => {
        const p = product();
        const level = staffLevel({ hourly_rate_cents: 2500 });
        const planWith = (price: number, sailors: number) => {
          const x = offering(p.id, { capacity: 20, target_enrollment: sailors, price_cents: price, cogs_rate: 0.1 });
          const y = offering(p.id, { capacity: 10, target_enrollment: 7, price_cents: 3000 });
          const [ax, ay] = [activity(x.id), activity(y.id)];
          const data = emptyPlan({
            products: [p],
            plan_offerings: [x, y],
            plan_activities: [ax, ay],
            plan_staff_levels: [level],
            plan_budget_lines: [
              budgetLine({ cost_center_type: "offering", cost_center_id: x.id, amount_cents: 20_000 }),
            ],
            ...block([ax, ay], { staff: [{ staff_level_id: level.staff_level_id, count: 3 }] }),
          });
          return { data, x };
        };
        const found = new Set<number | null>();
        for (let price = 500; price <= 30_000; price += 250) {
          const { data, x } = planWith(price, 1);
          // Here the slice is the whole plan, so the offering's own net at each number is the reference.
          const nets = Array.from({ length: 20 }, (_, i) => {
            const at = planWith(price, i + 1);
            return pnlOf(computePlan(at.data), at.x.id).net_cents;
          });
          const first = nets.findIndex((net) => net >= 0);
          const expected = first === -1 ? null : first + 1;
          expect(pnlOf(computePlan(data), x.id).breakeven_enrollment, `at ${price}¢`).toBe(expected);
          found.add(expected);
        }
        // The prices cover breaking even at 1, in between, and never.
        expect(found).toContain(null);
        expect(found).toContain(1);
        expect(found.size).toBeGreaterThan(10);
      },
    );
  });
});
