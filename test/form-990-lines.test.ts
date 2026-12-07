import { describe, expect, it } from "vitest";
import { FORM_990_LINES } from "../stacks/backend/form-990-lines.ts";

// The IRS's lines the catalog-rules hook adds to form_990_lines.
describe("the Form 990 lines", () => {
  it("list each part and line once", () => {
    const keys = FORM_990_LINES.map((l) => `${l.part} ${l.line}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("name, for each lettered line, a line of its own in the same part", () => {
    const tops = new Set(FORM_990_LINES.filter((l) => l.parent === undefined).map((l) => `${l.part} ${l.line}`));
    for (const l of FORM_990_LINES.filter((x) => x.parent !== undefined)) {
      expect(tops, `${l.part} ${l.line}`).toContain(`${l.part} ${l.parent}`);
    }
  });

  it("hold every line prod's accounts were on", () => {
    const keys = new Set(FORM_990_LINES.map((l) => `${l.part} ${l.line}`));
    const prod = [
      ...["7", "10", "11b", "11c", "11g", "12", "14", "16", "17", "20", "23", "24", "24e"].map((l) => `IX ${l}`),
      ...["1e", "1f", "1g", "2a", "3", "7a", "7b", "8a", "8b", "10a", "10b"].map((l) => `VIII ${l}`),
      "X 10a",
    ];
    for (const key of prod) expect(keys, key).toContain(key);
  });
});
