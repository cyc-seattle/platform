import { dayOf, minutesOf } from "./dates.ts";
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
  kind: ActivityKind;
  paid_minutes: number;
  uses_boats: boolean;
}

/** An activity's start and end in minutes after midnight, the end past midnight when it ends before it starts. */
function minutesSpan(activity: Pick<PlanActivity, "start_time" | "end_time">): { start: number; end: number } | null {
  if (activity.start_time == null || activity.end_time == null) return null;
  const start = minutesOf(activity.start_time);
  const end = minutesOf(activity.end_time);
  return { start, end: end < start ? end + 24 * 60 : end };
}

/** How a warning names an activity: "2027 Summer Guppies · Week 2's practice", or "A setup" with no offering. */
export function activityName(ctx: Context, a: Pick<ScheduledActivity, "offering" | "kind">): string {
  return a.offering === null ? `A ${kindName(a.kind)}` : `${ctx.offeringName(a.offering)}'s ${kindName(a.kind)}`;
}

/**
 * The plan's activities. Their time is start to end. An activity with no offering needs a block, whose offerings
 * share it.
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
    result.push({
      offering,
      stored: activity,
      date: activity.date,
      start_minutes: times?.start ?? null,
      end_minutes: times?.end ?? null,
      kind: activity.kind,
      paid_minutes: span,
      uses_boats: activity.uses_boats,
    });
  }
  return result.sort(
    (a, b) => a.date.localeCompare(b.date) || (a.offering?.id ?? "").localeCompare(b.offering?.id ?? ""),
  );
}
