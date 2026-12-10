import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.resolve(import.meta.dirname, "../stacks/backend/migrations");

// Directus keys a migration by the text before its first `-`, and skips a file whose key it has recorded,
// so a retired key reused here would run everywhere but prod (cyc-seattle/platform#509).
const RETIRED_THROUGH = "cyc0051";
// Makes the Website folder, which a new database needs.
const KEPT = new Set(["cyc0007"]);

const keys = readdirSync(dir)
  .filter((f) => f.endsWith(".cjs"))
  .map((f) => f.slice(0, f.indexOf("-")));

describe("migration keys", () => {
  it.each(keys.filter((key) => !KEPT.has(key)))("%s comes after the retired keys", (key) => {
    expect(key > RETIRED_THROUGH).toBe(true);
  });

  it("are each used once", () => {
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("are cyc and four digits, so they sort in order", () => {
    for (const key of keys) expect(key).toMatch(/^cyc\d{4}$/);
  });
});
