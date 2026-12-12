import { dayOf, minutesOf } from "./dates.ts";
import type { Context } from "./context.ts";
import type { ActivityKind, PlanActivity, OfferingInPlan, TimeString } from "./types.ts";

/** The kinds that are the time around an activity, which make no day of an offering's and take no participants. */
export const AROUND: ReadonlySet<ActivityKind> = new Set(["travel", "setup", "clean_up"]);

/** A kind as a sentence says it: "clean up". */
export function kindName(kind: ActivityKind): string {
  return kind.replace("_", " ");
}

/** A stored activity, before staffing, with its paid time and time on the water. */
export interface ScheduledActivity {
  /** Null for an activity its block's offerings share. */
  offering: OfferingInPlan | null;
  stored: PlanActivity;
  date: string;
  /** Minutes after midnight, or null when the activity has no times. */
  start_minutes: number | null;
  end_minutes: number | null;
  kind: ActivityKind;
  /** When its boats are on the water, as `onWaterWindow` gives it; null when it has no times. */
  water_start_minutes: number | null;
  water_end_minutes: number | null;
  paid_minutes: number;
  on_water_minutes: number;
  uses_boats: boolean;
}

/** An activity's start and end in minutes after midnight, the end past midnight when it ends before it starts. */
function minutesSpan(activity: Pick<PlanActivity, "start_time" | "end_time">): { start: number; end: number } | null {
  if (activity.start_time == null || activity.end_time == null) return null;
  const start = minutesOf(activity.start_time);
  const end = minutesOf(activity.end_time);
  return { start, end: end < start ? end + 24 * 60 : end };
}

/** The on-water window of an activity from `start` to `end`, in minutes, as `onWaterWindow` gives it. */
function waterSpan(start: number, end: number, onWater: number | null): { start: number; end: number } {
  if (onWater == null) return { start, end };
  const minutes = Math.min(Math.max(onWater, 0), end - start);
  const before = start + Math.floor((end - start - minutes) / 2);
  return { start: before, end: before + minutes };
}

const timeString = (minutes: number): TimeString => {
  const m = minutes % (24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
};

/**
 * When an activity is on the water: its `on_water_minutes` in the middle of its time, with the time off the water
 * split evenly between its start and its end, to the minute (cyc-seattle/platform#538). A 4:30-7:30 pm practice
 * with 120 minutes on the water is on the water 5:00-7:00 pm. With no `on_water_minutes`, it's the whole activity.
 * Null when it has no times. Times are "HH:MM:SS", and a window that ends before it starts runs past midnight, as
 * an activity does.
 */
export function onWaterWindow(
  activity: Pick<PlanActivity, "start_time" | "end_time" | "on_water_minutes">,
): { start_time: TimeString; end_time: TimeString } | null {
  const span = minutesSpan(activity);
  if (span === null) return null;
  const water = waterSpan(span.start, span.end, activity.on_water_minutes);
  return { start_time: timeString(water.start), end_time: timeString(water.end) };
}

/** How a warning names an activity: "2027 Summer Guppies · Week 2's practice", or "A setup" with no offering. */
export function activityName(ctx: Context, a: Pick<ScheduledActivity, "offering" | "kind">): string {
  return a.offering === null ? `A ${kindName(a.kind)}` : `${ctx.offeringName(a.offering)}'s ${kindName(a.kind)}`;
}

/**
 * The plan's activities. Paid time is start to end; on-water time is `on_water_minutes` if set,
 * otherwise the whole span, and zero when the activity uses no boats. An activity with no offering
 * needs a block, whose offerings share it.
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
    const water = times === null ? null : waterSpan(times.start, times.end, activity.on_water_minutes);
    const span = times === null ? 0 : times.end - times.start;
    const closedFor = closed.get(activity.date);
    if (closedFor !== undefined && offering !== null && !AROUND.has(activity.kind)) {
      ctx.warn("closed_date", `${ctx.offeringName(offering)}'s ${activity.kind} is on ${closedFor}.`, activity.id, {
        plan_id: activity.plan_id,
        date: activity.date,
      });
    }
    result.push({
      offering,
      stored: activity,
      date: activity.date,
      start_minutes: times?.start ?? null,
      end_minutes: times?.end ?? null,
      water_start_minutes: water?.start ?? null,
      water_end_minutes: water?.end ?? null,
      kind: activity.kind,
      paid_minutes: span,
      on_water_minutes: activity.uses_boats ? (activity.on_water_minutes ?? span) : 0,
      uses_boats: activity.uses_boats,
    });
  }
  return result.sort(
    (a, b) => a.date.localeCompare(b.date) || (a.offering?.id ?? "").localeCompare(b.offering?.id ?? ""),
  );
}
