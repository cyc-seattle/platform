import type { Form990Line, Id } from "./types.ts";

/** Where revenue comes from, as Form 990 Part VIII groups it. */
export type RevenueSource = "contributions_and_grants" | "program_service_revenue" | "other_revenue";

/** The line a Form 990 line is part of, or the line itself when it's part of none. Undefined for an unknown id. */
export function topLine(id: Id, lines: Form990Line[]): Form990Line | undefined {
  const byId = new Map(lines.map((l) => [l.id, l]));
  // A loop the data shouldn't have stops where it starts again.
  const seen = new Set<Id>();
  let line = byId.get(id);
  while (line?.parent_id != null && !seen.has(line.id)) {
    seen.add(line.id);
    const parent = byId.get(line.parent_id);
    if (parent === undefined) break;
    line = parent;
  }
  return line;
}

/**
 * Where an account's revenue comes from, by the top line of its Form 990 line, compared exactly
 * (cyc-seattle/platform#478): Part VIII line 1 is contributions and grants, line 2 program service revenue, and every
 * other Part VIII line other revenue. Null for a line outside Part VIII, or none.
 */
export function revenueSource(id: Id | null, lines: Form990Line[]): RevenueSource | null {
  const top = id == null ? undefined : topLine(id, lines);
  if (top?.part !== "VIII") return null;
  if (top.line === "1") return "contributions_and_grants";
  if (top.line === "2") return "program_service_revenue";
  return "other_revenue";
}
