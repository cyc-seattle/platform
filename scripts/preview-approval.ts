// Says whether a maintainer must approve the deploy a `pulumi preview` describes: it must when the preview deletes or
// replaces anything but what every release replaces. scripts/each-stack pipes each project's preview through it.
import { text } from "node:stream/consumers";

// Each release replaces these. The ConfigMap holds the planning engine, stamped with the release, and the command only
// waits for Directus to answer.
const ROUTINE = new Set(["kubernetes:core/v1:ConfigMap directus-frozen-plans", "command:local:Command directus-ready"]);

/** The summary's operations that lose nothing. Any it doesn't name needs approval. */
const SAFE_OPERATIONS = new Set(["create", "update"]);

/** The reasons a preview needs a maintainer's approval, or none. */
export function approvalReasons(preview: string): string[] {
  const lines = preview.split("\n");
  // Pulumi can print a resource's line more than once.
  const listed = (pattern: RegExp) => new Set(lines.flatMap((line) => pattern.exec(line)?.[1] ?? []));
  const replaced = listed(/^\s*\+-\s+(\S+:\S+ \S+) replace\b/);
  const deleted = listed(/^\s*-\s+(\S+:\S+ \S+) delete(?!\[retain\])/);
  // Leaves the resource in place and only forgets it.
  const retained = listed(/^\s*-\s+(\S+:\S+ \S+) delete\[retain\]/);

  const reasons = [
    ...[...replaced].filter((resource) => !ROUTINE.has(resource)).map((resource) => `replaces ${resource}`),
    ...[...deleted].map((resource) => `deletes ${resource}`),
  ];

  // The summary's counts catch a line this didn't recognize.
  const start = lines.findIndex((line) => line.startsWith("Resources:"));
  if (start === -1) return [...reasons, "has no summary"];
  const counts = new Map<string, number>();
  for (const line of lines.slice(start + 1)) {
    const count = /^\s+\S*?\s*(\d+) to (.+?)\s*$/.exec(line);
    if (count) counts.set(count[2]!, Number(count[1]));
  }
  const expected = new Map([
    ["replace", replaced.size],
    ["delete", deleted.size + retained.size],
  ]);
  for (const [operation, count] of counts) {
    if (SAFE_OPERATIONS.has(operation) || expected.get(operation) === count) continue;
    reasons.push(`has ${count} to ${operation}, and lists ${expected.get(operation) ?? 0}`);
  }
  return reasons;
}

if (import.meta.main) {
  const reasons = approvalReasons(await text(process.stdin));
  for (const reason of reasons) console.error(`Needs approval: the preview ${reason}.`);
  console.log(reasons.length > 0);
}
