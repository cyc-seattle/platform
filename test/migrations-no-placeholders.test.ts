import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const dir = path.resolve(import.meta.dirname, "../stacks/backend/migrations");

// Directus runs each migration's SQL through knex.raw, which reads every `?` as a binding and every `??` as an
// identifier, so a regex such as `(?:a|b)` reaches Postgres as `($1:a|b)`. The tests run the SQL on PGlite
// directly and never see that, which let cyc0047 crash prod Directus on start (cyc-seattle/platform#478).
// cyc0035 ran before this check, with a `(?!` its address rewrite never matched.
const RAN_BEFORE_THIS_CHECK = new Set(["cyc0035-program-pages.cjs"]);

describe("migrations", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".cjs") && !RAN_BEFORE_THIS_CHECK.has(f));

  it.each(files)("%s has no `?` for knex to read as a binding", (file) => {
    const { SQL } = require(path.join(dir, file)) as { SQL?: unknown };
    expect(typeof SQL).toBe("string");
    expect(SQL as string).not.toContain("?");
  });
});
