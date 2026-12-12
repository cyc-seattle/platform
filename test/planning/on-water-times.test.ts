import { describe, expect, it } from "vitest";
import type { PlanActivityBoats, PlanActivityStaff, PlanData } from "../../src/planning/index.ts";
import {
  activity,
  block,
  computePlan,
  emptyPlan,
  offering,
  position,
  product,
  program,
  staffLevel,
  total,
} from "./fixtures.ts";

const coach = staffLevel({ hourly_rate_cents: 2000 });
const director = position({ name: "Program Director", annual_salary_cents: 5_000_000 });

/** Guppies, 10 expected at 5 per coach, 9 to noon on July 13, on the water for `water`, given `staff` and `boats`. */
function guppies(
  staff: Partial<PlanActivityStaff>[],
  boats: Partial<PlanActivityBoats>[] = [],
  water: [string | null, string | null] = [null, null],
  times: [string | null, string | null] = ["09:00", "12:00"],
): PlanData {
  const p = product({ name: "Guppies" });
  const o = offering(p.id, { name: "Week 2", capacity: 10, target_enrollment: 10 });
  const a = activity(o.id, {
    date: "2027-07-13",
    start_time: times[0],
    end_time: times[1],
    on_water_start_time: water[0],
    on_water_end_time: water[1],
  });
  return emptyPlan({
    products: [p],
    plan_programs: [program(p.id, { sailors_per_coach: 5 })],
    plan_offerings: [o],
    plan_activities: [a],
    plan_staff_levels: [coach],
    plan_salaried_positions: [director],
    boat_classes: [
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null },
      { id: "harpoon", name: "Harpoon", max_capacity: 3, footprint_sq_ft: null },
    ],
    plan_boat_rates: [
      {
        id: "rib",
        plan_id: "v1",
        boat_class_id: "rib",
        maintenance_per_boat_hour_cents: 1000,
        fuel_per_hour_cents: null,
      },
    ],
    ...block([a], { staff, boats, on_water: null }, { name: "Guppies" }),
  });
}

const ribs = [{ boat_class_id: "rib", count: 2 }];
const upkeep = (data: PlanData) => total(computePlan(data), { line: "boats" });
const warnings = (data: PlanData, code: string) =>
  computePlan(data)
    .warnings.filter((w) => w.code === code)
    .map((w) => w.message);

describe("an activity's on-water times", () => {
  it("costs the organization's boats their upkeep only while it's on the water", () => {
    // 2 RIBs × 2 h × 1000¢.
    expect(upkeep(guppies([], ribs, ["09:30", "11:30"]))).toBe(4000);
    expect(upkeep(guppies([], ribs, ["09:00", "12:00"]))).toBe(6000);
  });

  it("costs nothing for boats that aren't on the water, as at anchor overnight", () => {
    expect(upkeep(guppies([], ribs))).toBe(0);
    expect(upkeep(guppies([], [{ boat_class_id: "harpoon", count: 3 }]))).toBe(0);
  });

  it("treats only one on-water time as none", () => {
    expect(upkeep(guppies([], ribs, ["09:30", null]))).toBe(0);
    expect(upkeep(guppies([], ribs, [null, "11:00"]))).toBe(0);
  });

  it("pays staff, and counts a salaried position's hours, for the activity's whole time", () => {
    const data = guppies(
      [
        { staff_level_id: coach.staff_level_id, count: 2 },
        { position_id: director.id, count: 1 },
      ],
      [],
      ["10:00", "11:00"],
    );
    const out = computePlan(data);
    // 2 coaches × 3 h × 2000¢.
    expect(total(out, { line: "coach_wages" })).toBe(12_000);
    expect(out.positions[0]?.salaried_coaching_hours).toBe(3);
  });

  it("counts only the part within the activity, and warns", () => {
    const data = guppies([], ribs, ["08:00", "10:00"]);
    expect(upkeep(data)).toBe(2000);
    expect(warnings(data, "on_water_outside_activity")).toEqual([
      "2027 Guppies's practice on July 13 has its boats on the water 8:00 am-10:00 am, but it's 9:00 am-12:00 pm. Only the time within it counts.",
    ]);
  });

  it("counts none of times that end before they start, and warns", () => {
    const data = guppies([], ribs, ["11:00", "10:00"]);
    expect(upkeep(data)).toBe(0);
    expect(warnings(data, "on_water_outside_activity")).toEqual([
      "2027 Guppies's practice on July 13 has its boats on the water 11:00 am-10:00 am, which ends before it starts. They count for none of it.",
    ]);
  });

  it("runs past midnight as its activity does", () => {
    const data = guppies([], ribs, ["23:00", "00:30"], ["22:00", "01:00"]);
    expect(upkeep(data)).toBe(3000);
    expect(warnings(data, "on_water_outside_activity")).toEqual([]);
  });

  it("costs nothing on an activity with no times", () => {
    const data = guppies([], ribs, ["10:00", "11:00"], [null, null]);
    expect(upkeep(data)).toBe(0);
    expect(warnings(data, "on_water_outside_activity")).toEqual([]);
  });

  it("checks the staff the sailors need over the activity's whole time", () => {
    // 10 sailors at 5 per coach need 2.
    expect(
      warnings(guppies([{ staff_level_id: coach.staff_level_id, count: 1 }], [], ["10:00", "11:00"]), "short_of_staff"),
    ).toEqual(["Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 staff. It has 1."]);
  });
});
