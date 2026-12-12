import { describe, expect, it } from "vitest";
import { onWaterWindow } from "../../src/planning/index.ts";
import { activity, block, emptyPlan, offering, pnlOf, product, computePlan } from "./fixtures.ts";

function setup(activities: (offeringId: string) => ReturnType<typeof activity>[]) {
  const p = product();
  const o = offering(p.id, { target_enrollment: 6 });
  return { o, out: computePlan(emptyPlan({ products: [p], plan_offerings: [o], plan_activities: activities(o.id) })) };
}

describe("activities", () => {
  it("pays start to end, and puts the given minutes on the water", () => {
    const { out } = setup((id) => [
      activity(id, {
        start_time: "16:00",
        end_time: "18:00",
        on_water_minutes: 90,
      }),
    ]);
    expect(out.activities[0]?.paid_minutes).toBe(120);
    expect(out.activities[0]?.on_water_minutes).toBe(90);
  });

  it("puts the whole span on the water when no on-water minutes are given", () => {
    const { out } = setup((id) => [activity(id)]);
    expect(out.activities[0]?.on_water_minutes).toBe(120);
  });

  it("puts nothing on the water for an activity without boats, whatever its kind", () => {
    const { out } = setup((id) => [
      activity(id, { uses_boats: false }),
      activity(id, { date: "2027-06-02", kind: "travel", uses_boats: false }),
      activity(id, { date: "2027-06-03", kind: "travel", on_water_minutes: 30 }),
    ]);
    expect(out.activities.map((a) => a.on_water_minutes)).toEqual([0, 0, 30]);
  });

  it("counts an offering's days: the dates it has an activity other than travel, setup or clean up", () => {
    const { o, out } = setup((id) => [
      activity(id, { date: "2027-06-01" }),
      activity(id, { date: "2027-06-01", start_time: "18:00", end_time: "19:00" }),
      activity(id, { date: "2027-06-02" }),
      activity(id, { date: "2027-06-03", kind: "travel" }),
      activity(id, { date: "2027-06-04", kind: "setup" }),
      activity(id, { date: "2027-06-05", kind: "clean_up" }),
    ]);
    expect(pnlOf(out, o.id).days).toBe(2);
    expect(pnlOf(out, o.id).sailor_days).toBe(12);
  });

  it("counts an offering's hours on the water, in its own activities and those its blocks share", () => {
    const p = product();
    const [a, b, c] = [offering(p.id), offering(p.id), offering(p.id)];
    const own = [
      activity(a.id, { on_water_minutes: 45 }),
      activity(b.id, { start_time: "16:00", end_time: "16:30" }),
      activity(c.id, { start_time: "10:00", end_time: "11:00" }),
    ];
    const rows = block(own.slice(0, 2));
    const shared = (overrides: Parameters<typeof activity>[1]) =>
      activity("", { offering_id: null, block_id: rows.plan_activity_blocks[0]!.id, ...overrides });
    const out = computePlan(
      emptyPlan({
        products: [p],
        plan_offerings: [a, b, c],
        ...rows,
        plan_activities: [
          ...own,
          shared({ on_water_minutes: 90 }),
          shared({ kind: "travel", on_water_minutes: 60 }),
          shared({ uses_boats: false }),
          activity(a.id, { kind: "setup", on_water_minutes: 30 }),
        ],
      }),
    );
    expect([a, b, c].map((o) => pnlOf(out, o.id).on_water_hours)).toEqual([2.25, 2, 1]);
    expect(pnlOf(out, p.id, "product").on_water_hours).toBe(5.25);
  });

  it("schedules an offering's activities on both sides of the plan year's start", () => {
    const p = product();
    const o = offering(p.id, { starts_on: "2026-12-01", ends_on: "2027-01-31", target_enrollment: 6 });
    const data = emptyPlan({
      products: [p],
      plan_offerings: [o],
      plan_activities: [activity(o.id, { date: "2026-12-05" }), activity(o.id, { date: "2027-01-05" })],
    });
    expect(computePlan(data).activities.map((a) => a.date)).toEqual(["2026-12-05", "2027-01-05"]);
  });
});

describe("onWaterWindow", () => {
  const window = (start_time: string | null, end_time: string | null, on_water_minutes: number | null) =>
    onWaterWindow({ start_time, end_time, on_water_minutes });

  it("puts the time on the water in the middle, half the time off it after the start and half before the end", () => {
    expect(window("16:30:00", "19:30:00", 120)).toEqual({ start_time: "17:00:00", end_time: "19:00:00" });
    expect(window("16:30", "19:30", 120)).toEqual({ start_time: "17:00:00", end_time: "19:00:00" });
  });

  it("is the whole activity with no on-water minutes, or more of them than the activity has", () => {
    expect(window("16:30", "19:30", null)).toEqual({ start_time: "16:30:00", end_time: "19:30:00" });
    expect(window("16:30", "19:30", 240)).toEqual({ start_time: "16:30:00", end_time: "19:30:00" });
  });

  it("splits an odd minute off the water to the minute, keeping the time on it", () => {
    expect(window("16:30", "19:30", 125)).toEqual({ start_time: "16:57:00", end_time: "19:02:00" });
  });

  it("runs past midnight as the activity does", () => {
    expect(window("22:00", "02:00", 120)).toEqual({ start_time: "23:00:00", end_time: "01:00:00" });
  });

  it("is null for an activity with no times", () => {
    expect(window(null, null, 120)).toBeNull();
    expect(window("16:30", null, 120)).toBeNull();
  });
});
