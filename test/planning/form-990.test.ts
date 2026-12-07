import { describe, expect, it } from "vitest";
import { revenueSource, topLine, type Form990Line } from "../../src/planning/index.ts";

const line = (id: string, part: Form990Line["part"], number: string, parent_id: string | null = null): Form990Line => ({
  id,
  part,
  line: number,
  name: `${part} ${number}`,
  parent_id,
});
// Lines that start alike but are different lines, which only their links tell apart.
const LINES = [
  line("viii-1", "VIII", "1"),
  line("viii-1e", "VIII", "1e", "viii-1"),
  line("viii-2", "VIII", "2"),
  line("viii-2a", "VIII", "2a", "viii-2"),
  line("viii-10", "VIII", "10"),
  line("viii-10b", "VIII", "10b", "viii-10"),
  line("viii-11", "VIII", "11"),
  line("viii-11a", "VIII", "11a", "viii-11"),
  line("viii-3", "VIII", "3"),
  line("ix-2", "IX", "2"),
];

describe("Form 990 lines", () => {
  it("finds a lettered line's line, and a line of its own as itself", () => {
    expect(topLine("viii-1e", LINES)?.id).toBe("viii-1");
    expect(topLine("viii-3", LINES)?.id).toBe("viii-3");
    expect(topLine("unknown", LINES)).toBeUndefined();
  });

  it("groups revenue by source by its top line, compared exactly", () => {
    expect(revenueSource("viii-1e", LINES)).toBe("contributions_and_grants");
    expect(revenueSource("viii-2a", LINES)).toBe("program_service_revenue");
    expect(revenueSource("viii-10b", LINES)).toBe("other_revenue");
    expect(revenueSource("viii-11a", LINES)).toBe("other_revenue");
    expect(revenueSource("viii-3", LINES)).toBe("other_revenue");
    expect(revenueSource("ix-2", LINES)).toBeNull();
    expect(revenueSource(null, LINES)).toBeNull();
  });
});
