import { describe, expect, it } from "vitest";
import type { PlanActivityBoats, PlanActivityStaff, PlanData } from "../../src/planning/index.ts";
import {
  activity,
  block,
  blocks,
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

/** Guppies, 10 expected at 5 per coach, 9 to noon on July 13, given `staff` and `boats`. */
function guppies(
  staff: Partial<PlanActivityStaff>[],
  boats: Partial<PlanActivityBoats>[] = [],
  times: [string | null, string | null] = ["09:00", "12:00"],
): PlanData {
  const p = product({ name: "Guppies" });
  const o = offering(p.id, { name: "Week 2", capacity: 10, target_enrollment: 10 });
  const a = activity(o.id, { date: "2027-07-13", start_time: times[0], end_time: times[1] });
  return emptyPlan({
    products: [p],
    plan_programs: [program(p.id, { sailors_per_coach: 5 })],
    plan_offerings: [o],
    plan_activities: [a],
    plan_staff_levels: [coach],
    plan_salaried_positions: [director],
    boat_classes: [{ id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null }],
    plan_boat_rates: [
      {
        id: "rib",
        plan_id: "v1",
        boat_class_id: "rib",
        maintenance_per_boat_hour_cents: 1000,
        fuel_per_hour_cents: null,
      },
    ],
    ...block([a], { staff, boats }, { name: "Guppies" }),
  });
}

const wages = (data: PlanData) => total(computePlan(data), { line: "coach_wages" });
const warnings = (data: PlanData, code: string) =>
  computePlan(data)
    .warnings.filter((w) => w.code === code)
    .map((w) => w.message);
const hourly = (count: number, start_time: string | null = null, end_time: string | null = null) => ({
  staff_level_id: coach.staff_level_id,
  count,
  start_time,
  end_time,
});

describe("a staff or boat row's times", () => {
  it("pays staff for their row's times, or the activity's when a row has none", () => {
    // 2 coaches × 3 h and 1 × 1 h, at 2000¢.
    expect(wages(guppies([hourly(2), hourly(1, "10:00", "11:00")]))).toBe(14_000);
    // An empty end is the activity's.
    expect(wages(guppies([hourly(1, "11:00")]))).toBe(2000);
  });

  it("counts a salaried position's coached hours for its row's times", () => {
    const out = computePlan(guppies([{ position_id: director.id, count: 1, start_time: "10:00" }]));
    expect(out.positions[0]?.salaried_coaching_hours).toBe(2);
  });

  it("costs the organization's boats their upkeep only for their row's times", () => {
    const data = guppies(
      [],
      [
        { boat_class_id: "rib", count: 2 },
        { boat_class_id: "rib", count: 1, start_time: "09:30", end_time: "11:30" },
      ],
    );
    // (2 × 3 h + 1 × 2 h) × 1000¢.
    expect(total(computePlan(data), { line: "boats" })).toBe(8000);
  });

  it("counts only the part within its activity, and warns", () => {
    const data = guppies([hourly(1, "08:00", "10:00")]);
    expect(wages(data)).toBe(2000);
    expect(warnings(data, "allocation_outside_activity")).toEqual([
      "2027 Guppies's practice on July 13 has staff on 8:00 am-10:00 am, but it's 9:00 am-12:00 pm. Only the time within it counts.",
    ]);
  });

  it("counts none of a row that ends before it starts, and warns", () => {
    const data = guppies([hourly(1, "11:00", "10:00")]);
    expect(wages(data)).toBe(0);
    expect(warnings(data, "allocation_outside_activity")).toEqual([
      "2027 Guppies's practice on July 13 has staff on 11:00 am-10:00 am, which ends before it starts. They count for none of it.",
    ]);
  });

  it("runs past midnight as its activity does", () => {
    const data = guppies([hourly(1, "23:00", "00:30")], [], ["22:00", "01:00"]);
    expect(wages(data)).toBe(3000);
    expect(warnings(data, "allocation_outside_activity")).toEqual([]);
  });

  it("doesn't count a row's times on an activity with no times", () => {
    const data = guppies([hourly(1, "10:00", "11:00")], [], [null, null]);
    expect(warnings(data, "allocation_outside_activity")).toEqual([]);
  });

  it("counts the staff on at each moment for the staff the sailors need", () => {
    // 10 sailors at 5 per coach need 2. The second coach comes at 10.
    expect(warnings(guppies([hourly(1), hourly(1, "10:00")]), "short_of_staff")).toEqual([
      "Tue July 13, 9:00 am-10:00 am: Guppies needs 2 staff. It has 1.",
    ]);
    expect(warnings(guppies([hourly(1, "09:00", "10:30"), hourly(1, "10:30")]), "short_of_staff")).toEqual([
      "Tue July 13, 9:00 am-12:00 pm: Guppies needs 2 staff. It has 1.",
    ]);
  });

  it("double-books a salaried position only while its rows overlap", () => {
    const p = product({ name: "Camp" });
    const [x, y] = [offering(p.id, { name: "Guppies" }), offering(p.id, { name: "Minnows" })];
    const ax = activity(x.id, { date: "2027-07-13", start_time: "09:00", end_time: "12:00" });
    const ay = activity(y.id, { date: "2027-07-13", start_time: "10:00", end_time: "14:00" });
    const plan = (end: string) =>
      emptyPlan({
        products: [p],
        plan_offerings: [x, y],
        plan_activities: [ax, ay],
        plan_salaried_positions: [director],
        ...blocks(
          block([ax], { staff: [{ position_id: director.id, end_time: end }] }, { name: "Guppies" }),
          block([ay], { staff: [{ position_id: director.id }] }, { name: "Minnows" }),
        ),
      });
    expect(warnings(plan("10:00"), "position_double_booked")).toEqual([]);
    expect(computePlan(plan("11:00")).positions[0]).toMatchObject({ double_booked_hours: 1, double_booked_dates: 1 });
  });
});
