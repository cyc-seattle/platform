import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { describe, it, expect } from "vitest";
import { discoverSchemaFiles, mergeSchemas } from "../src/directus/client.ts";
import { defaultViews } from "../stacks/backend/default-views.ts";

// The rules that keep the Data Studio readable for staff, checked from the schemas
// (.agents/skills/directus-schema/SKILL.md). An exception names the field or collection and why.

interface Collection {
  collection: string;
  meta: {
    display_template: string | null;
    group: string | null;
    hidden: boolean;
    note: string | null;
    singleton?: boolean;
  };
  schema?: unknown;
}

interface Field {
  collection: string;
  field: string;
  type: string;
  meta: {
    display: string | null;
    display_options: { template?: string; choices?: { text: string; value: unknown }[]; type?: string } | null;
    hidden: boolean;
    interface: string | null;
    note: string | null;
    options: { choices?: { text: string; value: unknown }[] } | null;
    readonly: boolean;
    special: string[] | null;
    translations: { language: string; translation: string }[] | null;
  };
  schema?: { is_primary_key: boolean } | null;
}

interface Relation {
  collection: string;
  field: string;
  related_collection: string | null;
  meta: { one_field: string | null; junction_field: string | null } | null;
}

const loaded = discoverSchemaFiles(path.join(import.meta.dirname, "../schemas")).map(({ name, path: file }) => ({
  name,
  schema: yaml.load(fs.readFileSync(file, "utf8")) as { collections: Collection[] },
}));
const schema = mergeSchemas(loaded) as { collections: Collection[]; fields: Field[]; relations: Relation[] };

/** Fields a staffer sees as an ID, but that say what a row is about. */
const VISIBLE_KEYS: Record<string, string> = {
  "sync_tasks.key": "Names what the task works on, such as a camp, not the task itself.",
};

/** IDs planners type on the row's page, copying another row's ID. Out of the default columns. */
const PLANNER_IDS: Record<string, string> = {
  "plan_labor_lines.cost_center_id":
    "A cost center is an offering, a pool, a product or an area, so no one picker fits.",
  "plan_budget_lines.cost_center_id":
    "A cost center is an offering, a pool, a product or an area, so no one picker fits.",
};

const shownOnPurpose = (field: Field) => key(field) in VISIBLE_KEYS || key(field) in PLANNER_IDS;

/** Status fields that stay free text. */
const FREE_TEXT_STATUS: Record<string, string> = {
  "clubspot_registrations.status": "Clubspot's own code, stored as Clubspot sends it. Its full list isn't known.",
  "clubspot_registrations.waiver_status":
    "Clubspot's own code, stored as Clubspot sends it. Its full list isn't known.",
  "clubspot_registration_entries.clubspot_status": "Clubspot's own code, kept beside the status staff use.",
};

/** Join tables the sidebar still shows. */
const VISIBLE_JOIN_TABLES: Record<string, string> = {
  clubspot_session_classes: "No session or class links to it, so the sidebar is the only way in.",
  plan_result_versions: "The versions a saved version's results were worked out with. Nothing links to it.",
};

/** Tables of an ID and two links that aren't join tables. */
const NOT_JOIN_TABLES: Record<string, string> = {
  race_teams: "A program group's race team details, which Crew terms link to, not a pairing of two tables.",
};

/** Fields a Clubspot sync copies but staff set by hand. Matches the writer rules in policies.ts. */
const SET_BY_HAND = new Set(["clubspot_participants.person_id"]);

/** Words in a field's key a staffer wouldn't know without a label or a note. */
const ACRONYMS = ["ga", "cogs", "byob", "mtdc", "990"];

const tables = schema.collections.filter((c) => c.schema !== undefined);
const visibleTables = tables.filter((c) => !c.meta.hidden);
const columns = schema.fields.filter((f) => f.type !== "alias");
const relationOf = (field: Field) =>
  schema.relations.find((r) => r.collection === field.collection && r.field === field.field && r.related_collection);
const links = columns.filter((field) => relationOf(field) !== undefined);
// A file link. A gallery's join table links its files as many-to-one instead.
const isFile = (field: Field) => field.meta.special?.includes("file") === true;
const key = (field: Field) => `${field.collection}.${field.field}`;
const isPrimaryKey = (field: Field) => field.schema?.is_primary_key === true;
const label = (field: Field) => field.meta.translations?.find((t) => t.language === "en-US")?.translation;

/** A table that only pairs two others: its own ID and two links. */
function isJoinTable(collection: string): boolean {
  if (collection in NOT_JOIN_TABLES) return false;
  const own = columns.filter((field) => field.collection === collection && !isPrimaryKey(field));
  return own.length === 2 && own.every((field) => relationOf(field) !== undefined);
}

describe("the Data Studio", () => {
  describe("names each row", () => {
    it.each(tables.map((c) => [c.collection, c]))("%s has a display template", (_, c) => {
      expect(c.meta.display_template, "no display template").toBeTruthy();
    });

    it.each(tables.map((c) => [c.collection, c]))("%s's template shows no raw ID", (_, c) => {
      const raw = [...(c.meta.display_template ?? "").matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)]
        .map(([, ref]) => ref!)
        .filter((ref) => ref === "id" || ref === "key" || /_id$/.test(ref))
        .filter((ref) => !(`${c.collection}.${ref}` in VISIBLE_KEYS));
      expect(raw, "a template part that shows an ID").toEqual([]);
    });
  });

  describe("names only fields that exist in its templates", () => {
    const known = new Set(schema.collections.map((c) => c.collection));
    /** The collection a field leads to: a many-to-one's related row, or a one-to-many's rows. */
    const next = (collection: string, field: string) =>
      schema.relations.find((r) => r.collection === collection && r.field === field)?.related_collection ??
      schema.relations.find((r) => r.related_collection === collection && r.meta?.one_field === field)?.collection;
    /** A template's field paths that don't resolve, from `collection`. Another app's collection isn't checked. */
    const missing = (collection: string, template: string) =>
      [...template.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)]
        .map(([, ref]) => ref!)
        .filter((ref) => {
          let at: string | null | undefined = collection;
          for (const part of ref.split(".")) {
            if (!at || !known.has(at) || part.startsWith("$")) return false;
            if (!schema.fields.some((f) => f.collection === at && f.field === part)) return true;
            at = next(at, part);
          }
          return false;
        });
    const templates = [
      ...schema.collections.map((c) => [c.collection, c.collection, c.meta.display_template ?? ""] as const),
      ...schema.fields.flatMap((f) =>
        [f.meta.display_options?.template, (f.meta.options as { template?: string } | null)?.template]
          .filter((t): t is string => !!t)
          .map((t) => [key(f), next(f.collection, f.field) ?? "", t] as const),
      ),
    ].filter(([, , t]) => t.includes("{{"));

    it.each(templates)("%s", (_, collection, template) => {
      expect(missing(collection, template), template).toEqual([]);
    });
  });

  describe("shows a link by the linked row's name", () => {
    it.each(links.filter((f) => !isFile(f)).map((f) => [key(f), f]))("%s", (_, field) => {
      expect(field.meta.special).toContain("m2o");
      expect(field.meta.display).toBe("related-values");
      expect(field.meta.display_options?.template).toBeTruthy();
    });

    it.each(links.filter(isFile).map((f) => [key(f), f]))("%s, an image, shows the image", (_, field) => {
      expect(field.meta.special).toEqual(["file"]);
      expect(field.meta.display).toBe("image");
    });

    it.each(
      schema.fields.filter((f) => ["list-o2m", "list-m2m"].includes(f.meta.interface ?? "")).map((f) => [key(f), f]),
    )("%s, a list of linked rows", (_, field) => {
      expect(field.meta.display).toBe("related-values");
      expect(field.meta.display_options?.template).toBeTruthy();
    });

    it("lists rows through a join table as many-to-many, so Add existing offers the real rows", () => {
      const oneToManyJoins = schema.fields
        .filter((field) => field.meta.interface === "list-o2m")
        .flatMap((field) => {
          const many = schema.relations.find(
            (r) => r.related_collection === field.collection && r.meta?.one_field === field.field,
          );
          return many && isJoinTable(many.collection) ? [key(field)] : [];
        });
      expect(oneToManyJoins).toEqual([]);
    });

    it("labels a link without ID", () => {
      const unlabelled = links
        .filter((field) => field.field.endsWith("_id"))
        .filter((field) => !label(field) || /\bID\b/i.test(label(field)!))
        .map(key);
      expect(unlabelled).toEqual([]);
    });
  });

  describe("hides IDs", () => {
    it("hides each row ID and key", () => {
      const shown = columns
        .filter((field) => isPrimaryKey(field) || field.field === "key" || /_keys?$/.test(field.field))
        .filter((field) => !field.meta.hidden && !shownOnPurpose(field))
        .map(key);
      expect(shown).toEqual([]);
    });

    it("keeps the IDs planners type out of the default columns, with a note", () => {
      const keyFields = columns.filter((field) => key(field) in PLANNER_IDS);
      const columned = keyFields.filter((field) =>
        defaultViews.some((view) => view.collection === field.collection && view.fields.includes(field.field)),
      );
      expect(columned.map(key)).toEqual([]);
      expect(keyFields.filter((field) => !field.meta.note).map(key)).toEqual([]);
      expect(Object.keys(PLANNER_IDS).filter((k) => !columns.some((field) => key(field) === k))).toEqual([]);
    });

    it("hides an ID that links to nothing", () => {
      const shown = columns
        .filter((field) => field.type === "uuid" && !isPrimaryKey(field) && relationOf(field) === undefined)
        .filter((field) => !field.meta.hidden && !shownOnPurpose(field))
        .map(key);
      expect(shown).toEqual([]);
    });
  });

  describe("opens each table usefully", () => {
    it("gives every table the sidebar shows a default view", () => {
      // A singleton opens straight to its one row's form.
      const missing = visibleTables
        .filter((c) => !c.meta.singleton)
        .map((c) => c.collection)
        .filter((c) => !defaultViews.some((v) => v.collection === c));
      expect(missing).toEqual([]);
    });

    it("puts every table the sidebar shows in a folder", () => {
      expect(visibleTables.filter((c) => c.meta.group === null).map((c) => c.collection)).toEqual([]);
    });

    it("keeps a join table out of the sidebar", () => {
      const shown = visibleTables.map((c) => c.collection).filter((c) => isJoinTable(c) && !(c in VISIBLE_JOIN_TABLES));
      expect(shown).toEqual([]);
    });
  });

  describe("shows values in words", () => {
    it("shows a dropdown's choices by their labels", () => {
      const raw = schema.fields
        .filter((field) => field.meta.interface === "select-dropdown")
        .filter((field) => {
          const shown = field.meta.display_options?.choices?.map(({ text, value }) => [text, value]);
          const offered = field.meta.options?.choices?.map(({ text, value }) => [text, value]);
          return field.meta.display !== "labels" || JSON.stringify(shown) !== JSON.stringify(offered);
        })
        .map(key);
      expect(raw).toEqual([]);
    });

    it("gives a dropdown's choices words, not codes", () => {
      const codes = schema.fields.flatMap((field) =>
        (field.meta.options?.choices ?? [])
          .filter(({ text }) => /_/.test(text) || /^[a-z]/.test(text))
          .map(({ text }) => `${key(field)}: ${text}`),
      );
      expect(codes).toEqual([]);
    });

    it("offers a status as a dropdown", () => {
      const freeText = columns
        .filter((field) => /(^|_)status$/.test(field.field) && field.meta.interface !== "select-dropdown")
        .filter((field) => !(key(field) in FREE_TEXT_STATUS))
        .map(key);
      expect(freeText).toEqual([]);
    });

    it("shows money in cents as dollars", () => {
      const wrong = columns
        .filter(
          (field) =>
            field.field.endsWith("_cents") ||
            (["integer", "bigInteger"].includes(field.type) && field.meta.display_options?.type === "currency"),
        )
        .filter((field) => field.meta.display !== "cents-as-dollars")
        .map(key);
      expect(wrong).toEqual([]);
    });

    it("gives a date a date picker", () => {
      const typed = columns
        .filter((field) => ["date", "timestamp", "dateTime", "time"].includes(field.type))
        .filter((field) => field.meta.interface === "input")
        .map(key);
      expect(typed).toEqual([]);
    });

    it("explains an acronym in a label or a note", () => {
      const unexplained = columns
        .filter((field) => field.field.split("_").some((part) => ACRONYMS.includes(part)))
        .filter((field) => !label(field) && !field.meta.note)
        .map(key);
      expect(unexplained).toEqual([]);
    });
  });

  describe("writes notes for staff", () => {
    const fieldKeys = new Set(schema.fields.map(key));
    const notes = [
      ...schema.collections.map((c) => [c.collection, c.meta.note] as const),
      ...schema.fields.map((f) => [key(f), f.meta.note] as const),
    ].filter((entry): entry is readonly [string, string] => typeof entry[1] === "string");

    it.each(notes)("%s", (_, note) => {
      expect(note, "names a code file").not.toMatch(/\b[\w-]+\.(ts|js|cjs|mjs|md|yaml)\b/);
      expect(note, "points to an issue").not.toMatch(/#\d+/);
      expect(note, "uses developer words").not.toMatch(/\bReverse of\b/i);
      const keys = [...note.matchAll(/\b([a-z_]+\.[a-z_]+)\b/g)]
        .map(([, ref]) => ref!)
        .filter((ref) => fieldKeys.has(ref));
      expect(keys, "names a field by its key").toEqual([]);
      expect(note.length, "is longer than 280 characters").toBeLessThanOrEqual(280);
    });
  });

  // A note people write is short, on one line (.agents/skills/schema-review/SKILL.md).
  describe("keeps a note field short", () => {
    // A program's note holds the list of notes it replaced, joined, so it has no limit (cyc-seattle/platform#549).
    const noteFields = schema.fields.filter((f) => f.field === "note" && key(f) !== "plan_programs.note");

    it.each(noteFields.map((f) => [key(f), f] as const))("%s", (_, f) => {
      expect(f.type).toBe("string");
      expect(f.meta.interface).toBe("input");
      expect((f.schema as { max_length: number | null } | null)?.max_length).toBeLessThanOrEqual(280);
    });
  });

  describe("keeps a synced field read-only", () => {
    const clubspot = loaded.find(({ name }) => name === "clubspot")!.schema.collections.filter((c) => c.schema);
    // Staff keep promoted_fields themselves.
    const synced = clubspot.map((c) => c.collection).filter((c) => c !== "clubspot_promoted_fields");

    it.each(synced)("%s", (collection) => {
      const editable = columns
        .filter((field) => field.collection === collection && !field.meta.readonly && !SET_BY_HAND.has(key(field)))
        .map(key);
      expect(editable).toEqual([]);
    });
  });
});
