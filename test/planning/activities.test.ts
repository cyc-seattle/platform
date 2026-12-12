import { describe, expect, it } from "vitest";
import { activity, block, emptyPlan, offering, pnlOf, product, computePlan } from "./fixtures.ts";

function setup(activities: (offeringId: string) => ReturnType<typeof activity>[]) {
  const p = product();
  const o = offering(p.id, { target_enrollment: 6 });
  return { o, out: computePlan(emptyPlan({ products: [p], plan_offerings: [o], plan_activities: activities(o.id) })) };
}

describe("activities", () => {
  it("pays start to end", () => {
    const { out } = setup((id) => [activity(id, { start_time: "16:00", end_time: "18:00" })]);
    expect(out.activities[0]?.paid_minutes).toBe(120);
  });

  it("runs past midnight when an activity ends before it starts", () => {
    const { out } = setup((id) => [activity(id, { start_time: "22:00", end_time: "01:00" })]);
    expect(out.activities[0]?.paid_minutes).toBe(180);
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

  it("counts an offering's activity hours, in its own activities and those its blocks share, with or without boats", () => {
    const p = product();
    const [a, b, c] = [offering(p.id), offering(p.id), offering(p.id)];
    const own = [
      activity(a.id, { uses_boats: false }),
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
          shared({ start_time: "16:00", end_time: "17:30" }),
          shared({ kind: "travel" }),
          shared({ kind: "clean_up" }),
          activity(a.id, { kind: "setup" }),
        ],
      }),
    );
    // Time ashore is still programming, so it counts, but travel, setup and clean up don't.
    expect([a, b, c].map((o) => pnlOf(out, o.id).activity_hours)).toEqual([3.5, 2, 1]);
    expect(pnlOf(out, p.id, "product").activity_hours).toBe(6.5);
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
