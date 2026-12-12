import { dayOf, minutesOf, timesOf } from "./dates.ts";
import type { Context } from "./context.ts";
import type { ActivityKind, PlanActivity, OfferingInPlan } from "./types.ts";

/** The kinds that are the time around an activity, which make no day of an offering's and take no participants. */
export const AROUND: ReadonlySet<ActivityKind> = new Set(["travel", "setup", "clean_up"]);

/** A kind as a sentence says it: "clean up". */
export function kindName(kind: ActivityKind): string {
  return kind.replace("_", " ");
}

/** A stored activity, before staffing, with its time. */
export interface ScheduledActivity {
  /** Null for an activity its block's offerings share. */
  offering: OfferingInPlan | null;
  stored: PlanActivity;
  date: string;
  /** Minutes after midnight, or null when the activity has no times. */
  start_minutes: number | null;
  end_minutes: number | null;
  /** When its boats are on the water, within its times; both null when they aren't (cyc-seattle/platform#544). */
  water_start_minutes: number | null;
  water_end_minutes: number | null;
  kind: ActivityKind;
  paid_minutes: number;
  uses_boats: boolean;
}

const DAY = 24 * 60;

/** An activity's start and end in minutes after midnight, the end past midnight when it ends before it starts. */
function minutesSpan(activity: Pick<PlanActivity, "start_time" | "end_time">): { start: number; end: number } | null {
  if (activity.start_time == null || activity.end_time == null) return null;
  const start = minutesOf(activity.start_time);
  const end = minutesOf(activity.end_time);
  return { start, end: end < start ? end + DAY : end };
}

/**
 * When an activity's boats are on the water: its on-water times, or null when it has none, as on an overnight at anchor
 * (cyc-seattle/platform#544). Times that aren't within the activity's, or don't end after they start, get a warning,
 * and only the part within it counts.
 */
function waterSpan(
  ctx: Context,
  a: ScheduledActivity,
  times: { start: number; end: number } | null,
): { start: number; end: number } | null {
  const { on_water_start_time: on, on_water_end_time: off } = a.stored;
  // The database refuses only one of them.
  if (on == null || off == null) return null;
  // With no times of its own, its on-water times stand alone.
  const from = times?.start ?? minutesOf(on);
  const to = times?.end ?? (minutesOf(off) < from ? minutesOf(off) + DAY : minutesOf(off));
  // In an activity that runs past midnight, a time before its start is after midnight.
  const minutes = (time: string) => {
    const m = minutesOf(time);
    return to >= DAY && m < from ? m + DAY : m;
  };
  const start = minutes(on);
  const end = minutes(off);
  const scope = { plan_id: a.stored.plan_id, date: a.date };
  const where = `${activityName(ctx, a)} on ${dayOf(a.date)} has its boats on the water ${timesOf(start, end)}`;
  if (end <= start) {
    ctx.warn(
      "on_water_outside_activity",
      `${where}, which ends before it starts. They count for none of it.`,
      a.stored.id,
      scope,
    );
  } else if (start < from || end > to) {
    ctx.warn(
      "on_water_outside_activity",
      `${where}, but it's ${timesOf(from, to)}. Only the time within it counts.`,
      a.stored.id,
      scope,
    );
  }
  const inside = Math.min(Math.max(start, from), to);
  return { start: inside, end: Math.min(Math.max(end, inside), to) };
}

/** How a warning names an activity: "2027 Summer Guppies · Week 2's practice", or "A setup" with no offering. */
export function activityName(ctx: Context, a: Pick<ScheduledActivity, "offering" | "kind">): string {
  return a.offering === null ? `A ${kindName(a.kind)}` : `${ctx.offeringName(a.offering)}'s ${kindName(a.kind)}`;
}

/**
 * The plan's activities. Their time, and their boats' time out, is start to end, and their boats are on the water for
 * their on-water times. An activity
 * with no offering needs a block, whose offerings share it.
 */
export function scheduleActivities(ctx: Context): ScheduledActivity[] {
  const closed = new Map<string, string>();
  for (const c of ctx.data.plan_closed_dates ?? []) {
    // The closed days are the Operations Plan's, not an area's.
    if (ctx.planOf.get(c.plan_id)?.kind === "program_area") {
      ctx.warn("closed_date_in_area_plan", `${c.name} doesn't count. Only the Operations Plan's closed days do.`, c.id);
      continue;
    }
    closed.set(c.date, c.name);
  }
  const result: ScheduledActivity[] = [];
  for (const activity of ctx.data.plan_activities) {
    let offering: OfferingInPlan | null = null;
    if (activity.offering_id != null) {
      offering = ctx.offeringsById.get(activity.offering_id) ?? null;
      if (offering === null) {
        ctx.warn("unknown_offering", `Activity ${activity.id}'s offering isn't in the plan.`, activity.id);
        continue;
      }
    } else if (activity.block_id == null) {
      ctx.warn(
        "activity_without_offering",
        `A ${kindName(activity.kind)} on ${dayOf(activity.date)} has no offering or block, so it costs nothing.`,
        activity.id,
        { plan_id: activity.plan_id, date: activity.date },
      );
      continue;
    }
    const times = minutesSpan(activity);
    const span = times === null ? 0 : times.end - times.start;
    const closedFor = closed.get(activity.date);
    if (closedFor !== undefined && offering !== null && !AROUND.has(activity.kind)) {
      ctx.warn("closed_date", `${ctx.offeringName(offering)}'s ${activity.kind} is on ${closedFor}.`, activity.id, {
        plan_id: activity.plan_id,
        date: activity.date,
      });
    }
    const scheduled: ScheduledActivity = {
      offering,
      stored: activity,
      date: activity.date,
      start_minutes: times?.start ?? null,
      end_minutes: times?.end ?? null,
      water_start_minutes: null,
      water_end_minutes: null,
      kind: activity.kind,
      paid_minutes: span,
      uses_boats: activity.uses_boats,
    };
    const water = waterSpan(ctx, scheduled, times);
    scheduled.water_start_minutes = water?.start ?? null;
    scheduled.water_end_minutes = water?.end ?? null;
    result.push(scheduled);
  }
  return result.sort(
    (a, b) => a.date.localeCompare(b.date) || (a.offering?.id ?? "").localeCompare(b.offering?.id ?? ""),
  );
}
