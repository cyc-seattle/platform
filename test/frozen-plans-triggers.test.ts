import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { frozenPlansConfig } from "../stacks/backend/policies.ts";
import {
  ACTIVE_STAYS,
  ARCHIVED_NOT_ACTIVE,
  ASSET_WITH_LINES,
  BONUS_IN_OPERATIONS,
  CAPITAL_IN_LIST,
  CHECKPOINT_SAVED,
  CHECKPOINT_STAYS,
  HAS_CHECKPOINTS,
  saveCheckpoint,
  CLUB_LINES_STAY,
  COST_ON_CLUB,
  copyOrder,
  copyParent,
  withPlanned,
  withRank,
  NEEDS_PRODUCT,
  draftsChangedBy,
  markStale,
  onSchema,
  fingerprint,
  IN_FORCE_NOT_ARCHIVED,
  installTriggers,
  NEEDS_OPERATIONS,
  ONE_PER_AREA,
  ONE_PER_DATE,
  ONE_TERM_NAME,
  PLAN_STAYS,
  PLANS_FIXED,
  REFUSED,
  RESULTS_BY_HOOK,
  SET_STAYS,
  SHORT_NOTES,
  triggerStatements,
  triggerStatus,
  writeDraftResults,
  engineWorker,
  workOutAgain,
  writeSetResults,
  backfillValues,
  holdsPolicy,
  type DraftTiming,
} from "../stacks/backend/frozen-plans.cjs";
import { computePlan } from "../src/planning/index.ts";
import { engineFiles } from "../stacks/backend/engine-files.ts";
import { connect, database, schemas, tables } from "./planning-database.ts";

// The frozen-plans hook's triggers, in a real Postgres (PGlite), on tables made from the schemas:
// the only guard on a path that skips Directus's filters, such as a flow's data steps.

const config = (deletable: boolean) => frozenPlansConfig(schemas, deletable, "1.0.0+engine.abc");

type Values = Record<string, unknown>;

/** Writes through one database, returning its error, if any. */
function writer(db: PGlite) {
  const run = async (sql: string, params: unknown[] = []) => {
    try {
      await db.query(sql, params);
      return undefined;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };
  const insert = async (table: string, values: Values) => {
    const id = (values["id"] as string | undefined) ?? randomUUID();
    const row = { id, ...values };
    const columns = Object.keys(row);
    const error = await run(
      `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row),
    );
    if (error) throw error;
    return id;
  };
  return {
    insert,
    /** An insert that should fail; resolves to its error. */
    refusedInsert: async (table: string, values: Values) => {
      try {
        await insert(table, values);
      } catch (error) {
        return error as { code?: string; message: string };
      }
      return undefined;
    },
    update: (table: string, id: string, values: Values) => {
      const columns = Object.keys(values);
      return run(`UPDATE "${table}" SET ${columns.map((c, i) => `"${c}" = $${i + 2}`).join(", ")} WHERE id = $1`, [
        id,
        ...Object.values(values),
      ]);
    },
    remove: (table: string, id: string) => run(`DELETE FROM "${table}" WHERE id = $1`, [id]),
    read: async (table: string, id: string) =>
      (await db.query<Values>(`SELECT * FROM "${table}" WHERE id = $1`, [id])).rows[0],
  };
}

const ROW_STAYS = "A plan row can't move to another plan. Copy it into that plan instead.";
const SAME_PLAN = "A plan row can only link to rows in its own Financial Plan.";
const AREA_NAMED = "A program area's plan names its program area, and an Operations Plan names none.";

const refusal = (message: string) => expect.objectContaining({ code: "CY001", message });

/**
 * An organization's year: a frozen Financial Plan holding the Operations Plan and a program area's
 * plan, and a draft Financial Plan started from it, holding a program area's plan of its own.
 */
async function plans(db: PGlite, year = 2027) {
  const w = writer(db);
  const organization = await w.insert("organizations", { name: "Test club", kind: "own", fiscal_year_start_month: 10 });
  const area = await w.insert("program_areas", { name: "Test area" });
  const product = await w.insert("products", { name: "Test product", kind: "program", program_area_id: area });
  const set = await w.insert("financial_plans", {
    organization_id: organization,
    fiscal_year: year,
    name: "Budget",
    status: "draft",
  });
  const operations = await w.insert("plans", { financial_plan_id: set, kind: "operations" });
  const frozen = await w.insert("plans", { financial_plan_id: set, kind: "program_area", program_area_id: area });
  // The catalog offering both Financial Plans' offerings plan.
  const session = await w.insert("sessions", {
    name: "Offering",
    starts_on: `${year}-07-05`,
    ends_on: `${year}-07-09`,
  });
  const catalog = await w.insert("offerings", { product_id: product, session_id: session });
  const offering = async (plan: string) => w.insert("plan_offerings", { plan_id: plan, offering_id: catalog });
  const frozenOffering = await offering(frozen);
  const block = await w.insert("plan_activity_blocks", {
    plan_id: frozen,
    date: `${year}-06-06`,
    name: "Saturday morning",
  });
  await w.insert("plan_activities", {
    plan_id: frozen,
    offering_id: frozenOffering,
    date: `${year}-06-06`,
    block_id: block,
  });
  await w.insert("plan_revenue_charges", {
    plan_id: operations,
    name: "Card fees",
    rate: 0,
    product_kinds: JSON.stringify(["program", "charter"]),
  });
  expect(await w.update("financial_plans", set, { status: "frozen" })).toBeUndefined();

  const draftSet = await w.insert("financial_plans", {
    organization_id: organization,
    fiscal_year: year,
    name: "Next",
    status: "draft",
    parent_id: set,
  });
  const draft = await w.insert("plans", { financial_plan_id: draftSet, kind: "program_area", program_area_id: area });
  const draftOffering = await offering(draft);
  return {
    catalog,
    organization,
    area,
    product,
    set,
    operations,
    frozen,
    draftSet,
    draft,
    frozenOffering,
    draftOffering,
  };
}

// Starting a PGlite can take longer than the 5s default on a CI runner.
describe("the frozen-plans triggers", { timeout: 30_000 }, () => {
  let db: PGlite;
  let w: ReturnType<typeof writer>;
  beforeAll(async () => {
    db = await database(config(false));
    w = writer(db);
  }, 30_000);

  describe("on a Financial Plan's results", () => {
    /** Writes a warning and then the totals for `set`, as the hook does; returns the error, if any. */
    const hookWrites = async (set: string, plan: string | null = null) => {
      try {
        await db.transaction(async (tx) => {
          await tx.exec("SET LOCAL cyc.writing_results = 'on'");
          await tx.query(
            `INSERT INTO plan_result_warnings (id, financial_plan_id, plan_id, code, message) VALUES ($1, $2, $3, 'x', 'y')`,
            [randomUUID(), set, plan],
          );
          await tx.query(
            `INSERT INTO plan_results (id, financial_plan_id, net_change_in_cash_cents) VALUES ($1, $2, 0)`,
            [randomUUID(), set],
          );
        });
        return undefined;
      } catch (error) {
        return error as { code?: string; message: string };
      }
    };

    it("let only the hook write a frozen Financial Plan's results, once", async () => {
      const { set } = await plans(db, 2201);
      expect(
        await w.refusedInsert("plan_result_warnings", { financial_plan_id: set, code: "x", message: "y" }),
      ).toEqual(refusal(RESULTS_BY_HOOK));
      expect(await hookWrites(set)).toBeUndefined();
      expect(await hookWrites(set)).toEqual(refusal(RESULTS_BY_HOOK));
    });

    it("let only the hook write or clear a draft's results", async () => {
      const { draftSet } = await plans(db, 2202);
      expect(
        await w.refusedInsert("plan_results", { financial_plan_id: draftSet, net_change_in_cash_cents: 0 }),
      ).toEqual(refusal(RESULTS_BY_HOOK));
      expect(await hookWrites(draftSet)).toBeUndefined();
      expect(await hookWrites(draftSet)).toEqual(refusal(RESULTS_BY_HOOK));
      const [{ id }] = (
        await db.query<{ id: string }>(`SELECT id FROM plan_results WHERE financial_plan_id = $1`, [draftSet])
      ).rows as [{ id: string }];
      expect(await w.update("plan_results", id, { net_change_in_cash_cents: 1 })).toEqual(refusal(RESULTS_BY_HOOK));
      expect(await w.remove("plan_results", id)).toEqual(refusal(RESULTS_BY_HOOK));
      await db.transaction(async (tx) => {
        await tx.exec("SET LOCAL cyc.writing_results = 'on'");
        await tx.query(`DELETE FROM plan_result_warnings WHERE financial_plan_id = $1`, [draftSet]);
        await tx.query(`DELETE FROM plan_results WHERE financial_plan_id = $1`, [draftSet]);
      });
      expect(await hookWrites(draftSet)).toBeUndefined();
    });

    it("clear a draft's results when it's frozen, for the hook to write again", async () => {
      const { draftSet } = await plans(db, 2204);
      await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await hookWrites(draftSet)).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, { status: "frozen" })).toBeUndefined();
      for (const table of ["plan_results", "plan_result_warnings"]) {
        const { rows } = await db.query(`SELECT 1 FROM "${table}" WHERE financial_plan_id = $1`, [draftSet]);
        expect(rows, table).toEqual([]);
      }
      expect(await hookWrites(draftSet)).toBeUndefined();
      expect(await hookWrites(draftSet)).toEqual(refusal(RESULTS_BY_HOOK));
    });

    it("let a draft with results be deleted, or a plan be taken out of it, with their results", async () => {
      const { draftSet, draft } = await plans(db, 2205);
      expect(await hookWrites(draftSet, draft)).toBeUndefined();
      await db.query(`DELETE FROM plan_offerings WHERE plan_id = $1`, [draft]);
      expect(await w.remove("plans", draft)).toBeUndefined();
      expect(
        (await db.query(`SELECT 1 FROM plan_result_warnings WHERE financial_plan_id = $1`, [draftSet])).rows,
      ).toEqual([]);
      expect(await w.remove("financial_plans", draftSet)).toBeUndefined();
      expect((await db.query(`SELECT 1 FROM plan_results WHERE financial_plan_id = $1`, [draftSet])).rows).toEqual([]);
    });

    it("let a draft's pool, Operations Plan and Financial Plan be deleted with result lines that name the pool", async () => {
      const { draftSet, organization } = await plans(db, 2208);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const account = await w.insert("accounts", { number: "6100", name: "Office", type: "expense" });
      // Each step writes the draft's results again, naming the pool it has then, as the hook does after a change.
      const lines = async (pool: string | null) => {
        await db.transaction(async (tx) => {
          await tx.exec("SET LOCAL cyc.writing_results = 'on'");
          await tx.query(`DELETE FROM plan_results WHERE financial_plan_id = $1`, [draftSet]);
          await tx.query(`DELETE FROM plan_result_lines WHERE financial_plan_id = $1`, [draftSet]);
          await tx.query(
            `INSERT INTO plan_result_lines (id, financial_plan_id, plan_id, cost_center_type, cost_center_name, account_id,
              amount_cents, line, line_name, pool_id)
              VALUES ($1, $2, $3, 'org', 'Organization', $4, 100, 'unrecovered:x', 'Office', $5)`,
            [randomUUID(), draftSet, operations, account, pool],
          );
          await tx.query(
            `INSERT INTO plan_results (id, financial_plan_id, net_change_in_cash_cents) VALUES ($1, $2, 0)`,
            [randomUUID(), draftSet],
          );
        });
      };
      const pool = async () => w.insert("plan_pools", { plan_id: operations, name: `Pool ${organization}` });
      const first = await pool();
      await lines(first);
      expect(await w.remove("plan_pools", first)).toBeUndefined();
      await lines(await pool());
      expect(await w.remove("plans", operations)).toBeUndefined();
      await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await w.remove("financial_plans", draftSet)).toBeUndefined();
      expect((await db.query(`SELECT 1 FROM plan_result_lines WHERE financial_plan_id = $1`, [draftSet])).rows).toEqual(
        [],
      );
    });

    it("refuse to turn a frozen one back into a draft, and keep its results", async () => {
      const { set } = await plans(db, 2206);
      expect(await hookWrites(set)).toBeUndefined();
      expect(await w.update("financial_plans", set, { status: "draft" })).toEqual(refusal(SET_STAYS));
      expect(await w.read("financial_plans", set)).toMatchObject({ status: "frozen" });
      const { rows } = await db.query(`SELECT 1 FROM plan_results WHERE financial_plan_id = $1`, [set]);
      expect(rows).toHaveLength(1);
    });

    it("refuse SQL that sets the hook's setting to clear a frozen one's results", async () => {
      const { set } = await plans(db, 2207);
      expect(await hookWrites(set)).toBeUndefined();
      const error = await db
        .transaction(async (tx) => {
          await tx.exec("SET LOCAL cyc.writing_results = 'on'");
          await tx.query(`DELETE FROM plan_results WHERE financial_plan_id = $1`, [set]);
        })
        .then(
          () => undefined,
          (e: unknown) => e as { code?: string; message: string },
        );
      expect(error).toEqual(refusal(RESULTS_BY_HOOK));
      const { rows } = await db.query(`SELECT 1 FROM plan_results WHERE financial_plan_id = $1`, [set]);
      expect(rows).toHaveLength(1);
    });

    it("refuse to change or delete them", async () => {
      const { set } = await plans(db, 2203);
      await hookWrites(set);
      const [{ id }] = (
        await db.query<{ id: string }>(`SELECT id FROM plan_results WHERE financial_plan_id = $1`, [set])
      ).rows as [{ id: string }];
      expect(await w.update("plan_results", id, { net_change_in_cash_cents: 1 })).toEqual(refusal(RESULTS_BY_HOOK));
      expect(await w.remove("plan_results", id)).toEqual(refusal(RESULTS_BY_HOOK));
    });
  });

  describe("on a frozen plan's rows", () => {
    it("refuse to add, change, or delete one", async () => {
      const { frozen, frozenOffering, catalog } = await plans(db, 2101);
      expect(await w.refusedInsert("plan_offerings", { plan_id: frozen, offering_id: catalog })).toEqual(
        refusal(REFUSED),
      );
      expect(await w.update("plan_offerings", frozenOffering, { capacity: 3 })).toEqual(refusal(REFUSED));
      expect(await w.remove("plan_offerings", frozenOffering)).toEqual(refusal(REFUSED));
      expect((await w.read("plan_offerings", frozenOffering))?.["capacity"]).toBeNull();
    });

    it("let Sync from plan write back the actual a row became, and nothing else with it", async () => {
      const { frozenOffering, catalog } = await plans(db, 2125);
      expect(await w.update("plan_offerings", frozenOffering, { offering_id: null })).toBeUndefined();
      expect(await w.update("plan_offerings", frozenOffering, { offering_id: catalog })).toBeUndefined();
      expect(await w.update("plan_offerings", frozenOffering, { offering_id: null, capacity: 3 })).toEqual(
        refusal(REFUSED),
      );
      expect((await w.read("plan_offerings", frozenOffering))?.["offering_id"]).toBe(catalog);
    });

    it("let Sync from plan write back the catalog term a plan term became", async () => {
      const { operations } = await plans(db, 2126);
      await db.exec("ALTER TABLE plan_terms DISABLE TRIGGER cyc_frozen_plans");
      const fall = await w.insert("plan_terms", {
        plan_id: operations,
        name: "Fall",
        starts_on: "2126-09-01",
        ends_on: "2126-11-30",
      });
      await db.exec("ALTER TABLE plan_terms ENABLE TRIGGER cyc_frozen_plans");
      const catalogFall = await w.insert("terms", {
        year: 2126,
        name: "Fall",
        starts_on: "2126-09-01",
        ends_on: "2126-11-30",
      });
      expect(await w.update("plan_terms", fall, { term_id: catalogFall })).toBeUndefined();
      expect(await w.update("plan_terms", fall, { name: "Autumn" })).toEqual(refusal(REFUSED));
      expect((await w.read("plan_terms", fall))?.["term_id"]).toBe(catalogFall);
    });

    it("lock the Financial Plan inside the write's transaction, so freezing it waits for the write", async () => {
      const { draft, draftSet, catalog } = await plans(db, 2102);
      // A row lock lives in the Financial Plan's tuple: its xmax, and these bits of its infomask.
      const LOCK_ONLY = 0x0080;
      const SHARE = 0x0050;
      await db.transaction(async (tx) => {
        await tx.query(`INSERT INTO plan_offerings (id, plan_id, offering_id) VALUES ($1, $2, $3)`, [
          randomUUID(),
          draft,
          catalog,
        ]);
        const [tuple] = (
          await tx.query<{ t_infomask: number; t_xmax: string; xid: string }>(
            `SELECT h.t_infomask, h.t_xmax::text, pg_current_xact_id()::text AS xid
               FROM financial_plans s, heap_page_items(get_raw_page('financial_plans', (s.ctid::text::point)[0]::int)) h
              WHERE s.id = $1 AND h.t_ctid = s.ctid`,
            [draftSet],
          )
        ).rows;
        expect(tuple, "the draft's tuple is locked").toBeDefined();
        expect(tuple!.t_xmax).toBe(tuple!.xid);
        // A share lock, not just the foreign key's key-share, which wouldn't stop a freeze.
        expect(tuple!.t_infomask & LOCK_ONLY).toBe(LOCK_ONLY);
        expect(tuple!.t_infomask & SHARE).toBe(SHARE);
        await tx.rollback();
      });
    });

    it("refuse to move a row to another plan", async () => {
      const { draftOffering, frozen, draftSet } = await plans(db, 2103);
      const other = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await w.update("plan_offerings", draftOffering, { plan_id: frozen })).toEqual(refusal(ROW_STAYS));
      expect(await w.update("plan_offerings", draftOffering, { plan_id: other })).toEqual(refusal(ROW_STAYS));
    });
  });

  describe("on a draft plan's rows", () => {
    it("let an Operations Plan have each term name once, and one term with no name", async () => {
      const { draftSet } = await plans(db, 2127);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const term = (name: string | null) => ({
        plan_id: operations,
        name,
        starts_on: "2127-01-01",
        ends_on: "2127-12-31",
      });
      const fall = await w.insert("plan_terms", term("Fall"));
      await w.insert("plan_terms", term(null));
      expect(await w.refusedInsert("plan_terms", term("Fall"))).toEqual(refusal(ONE_TERM_NAME));
      expect(await w.refusedInsert("plan_terms", term(null))).toEqual(refusal(ONE_TERM_NAME));
      expect(await w.refusedInsert("plan_terms", term(""))).toEqual(refusal(ONE_TERM_NAME));
      const spring = await w.insert("plan_terms", term("Spring"));
      expect(await w.update("plan_terms", spring, { name: "Fall" })).toEqual(refusal(ONE_TERM_NAME));
      // Saving a term again, with its own name, is no clash.
      expect(await w.update("plan_terms", fall, { name: "Fall", ends_on: "2127-11-30" })).toBeUndefined();
      // Another Financial Plan's Operations Plan has its own.
      const other = await w.insert("financial_plans", {
        organization_id: (await w.read("financial_plans", draftSet))!["organization_id"],
        fiscal_year: 2127,
        name: "Other",
        status: "draft",
      });
      const otherOperations = await w.insert("plans", { financial_plan_id: other, kind: "operations" });
      await w.insert("plan_terms", { ...term("Fall"), plan_id: otherOperations });
    });

    it("let them be added, changed, and deleted", async () => {
      const { draft, draftOffering, catalog } = await plans(db, 2104);
      const added = await w.insert("plan_offerings", { plan_id: draft, offering_id: catalog });
      expect(await w.update("plan_offerings", draftOffering, { capacity: 3 })).toBeUndefined();
      expect(await w.remove("plan_offerings", added)).toBeUndefined();
    });

    it("refuse a link to a row in another Financial Plan, for every link, and take one in its own", async () => {
      const { draft: programDraft, frozen, draftSet } = await plans(db, 2105);
      const operationsDraft = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const { links } = config(false);
      // A row in the frozen plan for each table a link points at. Made after the freeze would
      // need them in a draft, so they go straight into the table with the triggers off.
      for (const [table, fields] of Object.entries(links)) {
        // Only an Operations Plan holds a bonus.
        const draft = table.startsWith("plan_bonus_") ? operationsDraft : programDraft;
        const sibling = draft === programDraft ? operationsDraft : programDraft;
        for (const [field, target] of Object.entries(fields)) {
          const elsewhere = randomUUID();
          await db.exec(`ALTER TABLE "${target}" DISABLE TRIGGER cyc_frozen_plans`);
          await db.query(`INSERT INTO "${target}" (id, plan_id) VALUES ($1, $2)`, [elsewhere, frozen]);
          await db.exec(`ALTER TABLE "${target}" ENABLE TRIGGER cyc_frozen_plans`);
          const here = randomUUID();
          const besides = randomUUID();
          await db.exec(`ALTER TABLE "${target}" DISABLE TRIGGER cyc_frozen_plans`);
          await db.query(`INSERT INTO "${target}" (id, plan_id) VALUES ($1, $2), ($3, $4)`, [
            here,
            draft,
            besides,
            sibling,
          ]);
          await db.exec(`ALTER TABLE "${target}" ENABLE TRIGGER cyc_frozen_plans`);
          expect(await w.refusedInsert(table, { plan_id: draft, [field]: elsewhere }), `${table}.${field}`).toEqual(
            refusal(SAME_PLAN),
          );
          const row = await w.insert(table, { plan_id: draft, [field]: here });
          expect(await w.update(table, row, { [field]: elsewhere }), `${table}.${field}`).toEqual(refusal(SAME_PLAN));
          // A row in another of its Financial Plan's plans, such as an Operations Plan's term, is its own.
          await w.insert(table, { plan_id: draft, [field]: besides });
        }
      }
    });
  });

  describe("on a plan", () => {
    it("refuse to add, change, or take one out of a frozen Financial Plan", async () => {
      const { set, frozen, operations } = await plans(db, 2106);
      const other = await w.insert("program_areas", { name: "Another area" });
      expect(
        await w.refusedInsert("plans", { financial_plan_id: set, kind: "program_area", program_area_id: other }),
      ).toEqual(refusal(PLANS_FIXED));
      expect(await w.update("plans", frozen, { notes: JSON.stringify(["Changed"]) })).toEqual(refusal(PLANS_FIXED));
      expect(await w.remove("plans", operations)).toEqual(refusal(PLANS_FIXED));
    });

    it("refuse to move one to another Financial Plan", async () => {
      const { draft, set, organization } = await plans(db, 2112);
      const option = await w.insert("financial_plans", {
        organization_id: organization,
        fiscal_year: 2112,
        status: "draft",
      });
      expect(await w.update("plans", draft, { financial_plan_id: set })).toEqual(refusal(PLAN_STAYS));
      expect(await w.update("plans", draft, { financial_plan_id: option })).toEqual(refusal(PLAN_STAYS));
    });

    it("refuse a program area's plan without its program area, or an Operations Plan with one", async () => {
      const { draftSet, area } = await plans(db, 2125);
      expect(await w.refusedInsert("plans", { financial_plan_id: draftSet, kind: "program_area" })).toEqual(
        refusal(AREA_NAMED),
      );
      expect(
        await w.refusedInsert("plans", { financial_plan_id: draftSet, kind: "operations", program_area_id: area }),
      ).toEqual(refusal(AREA_NAMED));
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await w.update("plans", operations, { program_area_id: area })).toEqual(refusal(AREA_NAMED));
    });

    it("hold one Operations Plan, and at most one Program Plan for each program area", async () => {
      const { draftSet, draft, area } = await plans(db, 2402);
      const error = await w.refusedInsert("plans", {
        financial_plan_id: draftSet,
        kind: "program_area",
        program_area_id: area,
      });
      expect(error).toEqual(refusal(ONE_PER_AREA));
      expect(error).toMatchObject({ detail: "It already has Test area." });
      await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await w.refusedInsert("plans", { financial_plan_id: draftSet, kind: "operations" })).toEqual(
        refusal(ONE_PER_AREA),
      );
      // Nor by changing a plan into one the Financial Plan already has.
      const other = await w.insert("program_areas", { name: "Another area" });
      const second = await w.insert("plans", {
        financial_plan_id: draftSet,
        kind: "program_area",
        program_area_id: other,
      });
      expect(await w.update("plans", second, { program_area_id: area })).toEqual(refusal(ONE_PER_AREA));
      expect(await w.update("plans", draft, { notes: JSON.stringify(["Mondays"]) })).toBeUndefined();
    });

    it("take notes only as a list of short ones, each one line", async () => {
      const { draft, draftOffering, product } = await plans(db, 2126);
      for (const notes of [["x".repeat(281)], ["Two\nlines"], [1], { a: "b" }, "Mondays"]) {
        expect(await w.update("plans", draft, { notes: JSON.stringify(notes) }), JSON.stringify(notes)).toEqual(
          refusal(SHORT_NOTES),
        );
      }
      for (const notes of [["x".repeat(280), "**Mondays**"], [], null]) {
        expect(await w.update("plans", draft, { notes: notes && JSON.stringify(notes) })).toBeUndefined();
      }
      await w.insert("plan_programs", { plan_id: draft, product_id: product, note: "Up to 8 sailors" });
      expect(draftOffering).toBeDefined();
    });
  });

  describe("on a Financial Plan", () => {
    it("freeze it, and stamp when", async () => {
      const { set } = await plans(db, 2301);
      expect(await w.read("financial_plans", set)).toMatchObject({ status: "frozen", frozen_at: expect.any(Date) });
    });

    it("refuse to freeze one without an Operations Plan", async () => {
      const { draftSet } = await plans(db, 2302);
      expect(await w.update("financial_plans", draftSet, { status: "frozen" })).toEqual(refusal(NEEDS_OPERATIONS));
      expect(await w.read("financial_plans", draftSet)).toMatchObject({ status: "draft" });
    });

    it("refuse a new one that isn't a draft", async () => {
      const { organization } = await plans(db, 2304);
      expect(
        await w.refusedInsert("financial_plans", {
          organization_id: organization,
          fiscal_year: 2304,
          status: "frozen",
        }),
      ).toEqual(refusal("A new Financial Plan starts as a draft."));
    });

    it("let a frozen one's name and note change, and nothing else", async () => {
      const { set } = await plans(db, 2305);
      expect(await w.update("financial_plans", set, { note: "Reviewed with the board" })).toBeUndefined();
      expect(await w.update("financial_plans", set, { name: "Board budget" })).toBeUndefined();
      for (const change of [
        { frozen_at: "2000-01-01T00:00:00Z" },
        { status: "draft", note: "Corrected" },
        { note: "Adopted", frozen_at: "2000-01-01T00:00:00Z" },
      ]) {
        expect(await w.update("financial_plans", set, change), JSON.stringify(change)).toEqual(refusal(SET_STAYS));
      }
      expect(await w.remove("financial_plans", set)).toEqual(refusal(SET_STAYS));
      expect(await w.read("financial_plans", set)).toMatchObject({
        note: "Reviewed with the board",
        name: "Board budget",
      });
    });

    it("refuse to change a draft's organization, year, or parent", async () => {
      const { draftSet } = await plans(db, 2306);
      const other = await plans(db, 2307);
      for (const change of [{ organization_id: other.organization }, { fiscal_year: 2308 }, { parent_id: null }]) {
        expect(await w.update("financial_plans", draftSet, change), JSON.stringify(change)).toEqual(
          refusal("A Financial Plan's organization, year, and parent can't change."),
        );
      }
      expect(await w.update("financial_plans", draftSet, { name: "Three coaches" })).toBeUndefined();
    });

    it("start only from one for the same organization, from any year", async () => {
      const { organization, set } = await plans(db, 2309);
      const other = await plans(db, 2309);
      expect(
        await w.refusedInsert("financial_plans", {
          organization_id: other.organization,
          fiscal_year: 2309,
          status: "draft",
          parent_id: set,
        }),
      ).toEqual(refusal("A Financial Plan can only start from one for the same organization."));
      expect(
        await w.insert("financial_plans", {
          organization_id: organization,
          fiscal_year: 2310,
          status: "draft",
          parent_id: set,
        }),
      ).toEqual(expect.any(String));
    });

    it("allow several drafts for one year", async () => {
      const { organization, set } = await plans(db, 2311);
      const another = { organization_id: organization, fiscal_year: 2311, status: "draft", parent_id: set };
      expect(await w.insert("financial_plans", { ...another, name: "Two coaches" })).toEqual(expect.any(String));
      expect(await w.insert("financial_plans", { ...another, name: "Three coaches" })).toEqual(expect.any(String));
    });

    it("let a draft be deleted, with its plans and every row in them", async () => {
      const { draftSet, draft, catalog } = await plans(db, 2312);
      // Rows that link to each other, which a cascade deletes together.
      const offering = await w.insert("plan_offerings", { plan_id: draft, offering_id: catalog });
      const block = await w.insert("plan_activity_blocks", { plan_id: draft, date: "2312-06-06" });
      const activity = await w.insert("plan_activities", {
        plan_id: draft,
        offering_id: offering,
        block_id: block,
        date: "2312-06-06",
      });
      await w.insert("plan_activity_staff", { plan_id: draft, activity_id: activity, count: 1 });
      expect(await w.remove("financial_plans", draftSet)).toBeUndefined();
      expect(await w.read("plans", draft)).toBeUndefined();
      for (const table of ["plan_offerings", "plan_activities", "plan_activity_blocks", "plan_activity_staff"]) {
        expect((await db.query(`SELECT 1 FROM "${table}" WHERE plan_id = $1`, [draft])).rows, table).toEqual([]);
      }
    });
  });

  describe("on the date a Financial Plan is active from", () => {
    /** The day `days` from the database's today, as `YYYY-MM-DD`. */
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

    it("take a date on a draft or a frozen one, and a change to it", async () => {
      const { set, draftSet } = await plans(db, 2501);
      expect(await w.update("financial_plans", set, { effective_from: "2500-07-01", note: "Adopted" })).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, { effective_from: "2500-09-01" })).toBeUndefined();
      expect(await w.update("financial_plans", set, { effective_from: "2500-08-01" })).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, { effective_from: null })).toBeUndefined();
      expect(await w.read("financial_plans", set)).toMatchObject({ status: "frozen", note: "Adopted" });
    });

    it("refuse two Financial Plans for a year active from the same date, but not in another year", async () => {
      const { set, draftSet } = await plans(db, 2502);
      const otherYear = await plans(db, 2503);
      expect(await w.update("financial_plans", set, { effective_from: "2501-10-01" })).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, { effective_from: "2501-10-01" })).toEqual(
        refusal(ONE_PER_DATE),
      );
      expect(await w.update("financial_plans", otherYear.set, { effective_from: "2501-10-01" })).toBeUndefined();
    });

    it("keep one Financial Plan for a year active from each date, even past the trigger", async () => {
      const { set, draftSet } = await plans(db, 2504);
      expect(await w.update("financial_plans", set, { effective_from: "2503-10-01" })).toBeUndefined();
      await db.exec("ALTER TABLE financial_plans DISABLE TRIGGER USER");
      const error = await w.update("financial_plans", draftSet, { effective_from: "2503-10-01" });
      await db.exec("ALTER TABLE financial_plans ENABLE TRIGGER USER");
      expect(error).toMatchObject({ code: "23505" });
    });

    it("refuse archiving the plan in force, or one active from a later date, but not one another took over from", async () => {
      const { set, draftSet } = await plans(db, 2505);
      const archived = { archived_at: new Date().toISOString() };
      expect(await w.update("financial_plans", set, { effective_from: day(-30) })).toBeUndefined();
      expect(await w.update("financial_plans", set, archived)).toEqual(refusal(IN_FORCE_NOT_ARCHIVED));
      expect(await w.update("financial_plans", draftSet, { effective_from: day(30) })).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, archived)).toEqual(refusal(IN_FORCE_NOT_ARCHIVED));
      expect(await w.update("financial_plans", draftSet, { effective_from: day(-1) })).toBeUndefined();
      expect(await w.update("financial_plans", set, archived)).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, archived)).toEqual(refusal(IN_FORCE_NOT_ARCHIVED));
    });

    it("refuse a date on an archived Financial Plan", async () => {
      const { draftSet } = await plans(db, 2506);
      expect(await w.update("financial_plans", draftSet, { archived_at: new Date().toISOString() })).toBeUndefined();
      expect(await w.update("financial_plans", draftSet, { effective_from: "2505-07-01" })).toEqual(
        refusal(ARCHIVED_NOT_ACTIVE),
      );
      expect(
        await w.update("financial_plans", draftSet, { effective_from: "2505-07-01", archived_at: null }),
      ).toBeUndefined();
    });

    it("refuse deleting an active draft until its date is cleared", async () => {
      const { draftSet } = await plans(db, 2507);
      expect(await w.update("financial_plans", draftSet, { effective_from: "2506-07-01" })).toBeUndefined();
      expect(await w.remove("financial_plans", draftSet)).toEqual(refusal(ACTIVE_STAYS));
      expect(await w.update("financial_plans", draftSet, { effective_from: null })).toBeUndefined();
      expect(await w.remove("financial_plans", draftSet)).toBeUndefined();
    });

    it("keep a frozen one frozen, whatever its date", async () => {
      const { set } = await plans(db, 2508);
      expect(await w.update("financial_plans", set, { effective_from: "2507-07-01" })).toBeUndefined();
      expect(await w.update("financial_plans", set, { status: "draft", effective_from: "2507-08-01" })).toEqual(
        refusal(SET_STAYS),
      );
      expect(await w.update("financial_plans", set, { frozen_at: "2000-01-01T00:00:00Z" })).toEqual(refusal(SET_STAYS));
      expect(await w.update("financial_plans", set, { name: "Adopted" })).toBeUndefined();
      expect(await w.remove("financial_plans", set)).toEqual(refusal(SET_STAYS));
    });
  });

  describe("on a bonus", () => {
    it("refuse one in a Program Plan, and take one in an Operations Plan", async () => {
      const { draft, draftSet } = await plans(db, 2509);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      expect(await w.refusedInsert("plan_bonus_owners", { plan_id: draft })).toEqual(refusal(BONUS_IN_OPERATIONS));
      const owner = await w.insert("plan_bonus_owners", { plan_id: operations });
      expect(await w.refusedInsert("plan_bonus_owner_products", { plan_id: draft })).toEqual(
        refusal(BONUS_IN_OPERATIONS),
      );
      await w.insert("plan_bonus_owner_products", { plan_id: operations, bonus_owner_id: owner });
    });
  });

  describe("on the whole club", () => {
    it("refuse a cost or a labor line on it, and take revenue", async () => {
      const { draftSet } = await plans(db, 2514);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const storage = await w.insert("accounts", { number: "9101", name: "Storage", type: "expense" });
      const donations = await w.insert("accounts", { number: "9104", name: "Donations", type: "revenue" });
      const line = {
        plan_id: operations,
        name: "Storage",
        cost_center_type: "org",
        fiscal_year: 2514,
        amount_cents: 1,
      };
      expect(await w.refusedInsert("plan_budget_lines", { ...line, account_id: storage })).toEqual(
        refusal(COST_ON_CLUB),
      );
      const gift = await w.insert("plan_budget_lines", { ...line, account_id: donations });
      expect(await w.update("plan_budget_lines", gift, { account_id: storage })).toEqual(refusal(COST_ON_CLUB));
      await w.insert("plan_budget_lines", { ...line, cost_center_type: "fundraising", account_id: storage });
      expect(await w.refusedInsert("plan_budget_lines", line)).toEqual(refusal(COST_ON_CLUB));
      expect(
        await w.refusedInsert("plan_labor_lines", { plan_id: operations, name: "Gala crew", cost_center_type: "org" }),
      ).toEqual(refusal(COST_ON_CLUB));
    });

    it("refuse making an account with lines on it an expense account", async () => {
      const { draftSet } = await plans(db, 2515);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const gifts = await w.insert("accounts", { number: "9105", name: "Gifts", type: "revenue" });
      await w.insert("plan_budget_lines", {
        plan_id: operations,
        name: "Gifts",
        cost_center_type: "org",
        fiscal_year: 2515,
        account_id: gifts,
        amount_cents: 1,
      });
      expect(await w.update("accounts", gifts, { type: "expense" })).toEqual(refusal(CLUB_LINES_STAY));
    });
  });

  describe("on capital", () => {
    it("refuse a budget line on an asset account, and take one on any other", async () => {
      const { draftSet } = await plans(db, 2510);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const equipment = await w.insert("accounts", { number: "1500", name: "Equipment", type: "asset" });
      const office = await w.insert("accounts", { number: "6100", name: "Office", type: "expense" });
      const line = { plan_id: operations, name: "Powerboat", cost_center_type: "fundraising", fiscal_year: 2510 };
      expect(await w.refusedInsert("plan_budget_lines", { ...line, account_id: equipment, amount_cents: 1 })).toEqual(
        refusal(CAPITAL_IN_LIST),
      );
      const added = await w.insert("plan_budget_lines", { ...line, account_id: office, amount_cents: 1 });
      expect(await w.update("plan_budget_lines", added, { account_id: equipment })).toEqual(refusal(CAPITAL_IN_LIST));
    });

    it("refuse making an account with budget lines an asset, and take it once its lines are gone", async () => {
      const { draftSet } = await plans(db, 2513);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const boats = await w.insert("accounts", { number: "6200", name: "Boats", type: "expense" });
      const line = await w.insert("plan_budget_lines", {
        plan_id: operations,
        name: "Powerboat",
        cost_center_type: "fundraising",
        fiscal_year: 2513,
        account_id: boats,
        amount_cents: 1,
      });
      expect(await w.update("accounts", boats, { name: "Powerboats" })).toBeUndefined();
      expect(await w.update("accounts", boats, { type: "asset" })).toEqual(refusal(ASSET_WITH_LINES));
      expect(await w.remove("plan_budget_lines", line)).toBeUndefined();
      expect(await w.update("accounts", boats, { type: "asset" })).toBeUndefined();
    });

    it("rank an item added with no rank after the plan's others", async () => {
      const { draftSet, draft } = await plans(db, 2511);
      const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
      const equipment = await w.insert("accounts", { number: "1501", name: "Equipment", type: "asset" });
      const item = (plan: string, sort?: number) =>
        w.insert("plan_capital_items", { plan_id: plan, name: "Item", amount_cents: 1, account_id: equipment, sort });
      const first = await item(operations);
      await item(operations, 5);
      const last = await item(operations);
      // Another plan's ranks are its own.
      const elsewhere = await item(draft);
      expect((await w.read("plan_capital_items", first))?.["sort"]).toBe(1);
      expect((await w.read("plan_capital_items", last))?.["sort"]).toBe(6);
      expect((await w.read("plan_capital_items", elsewhere))?.["sort"]).toBe(1);
      expect(await w.update("plan_capital_items", first, { sort: null })).toBeUndefined();
      expect((await w.read("plan_capital_items", first))?.["sort"]).toBe(7);
    });
  });

  it("stay in place when a schema apply changes a table", async () => {
    const { frozenOffering } = await plans(db, 2124);
    await db.exec(`ALTER TABLE plan_offerings ADD COLUMN extra integer`);
    await db.exec(`ALTER TABLE plan_offerings ALTER COLUMN note TYPE text`);
    await db.exec(`ALTER TABLE plan_offerings ALTER COLUMN capacity SET NOT NULL`).catch(() => undefined);
    expect(await w.update("plan_offerings", frozenOffering, { capacity: 3 })).toEqual(refusal(REFUSED));
  });

  it("install again in place, without a second trigger", async () => {
    await db.exec(`DROP TRIGGER cyc_frozen_plans ON plan_activity_costs`);
    await db.transaction((tx) => installTriggers(config(false), connect(tx)));
    const { rows } = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_trigger WHERE tgname = 'cyc_frozen_plans' AND tgrelid = 'plan_offerings'::regclass`,
    );
    expect(rows[0]!.count).toBe(1);
  });
});

describe("installing the frozen-plans triggers", { timeout: 30_000 }, () => {
  it("waits until every planning table has the columns they read", async () => {
    const db = await PGlite.create();
    for (const statement of tables()) await db.exec(statement);
    await db.exec(`ALTER TABLE plans DROP COLUMN notes`);
    const { missing } = await db.transaction((tx) => installTriggers(config(false), connect(tx)));
    expect(missing).toEqual(["plans"]);
    const { rows } = await db.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'cyc_frozen_plans'`);
    expect(rows).toEqual([]);
  });

  it("skips the install when the triggers it would install are already there", async () => {
    const db = await database(config(false));
    const again = () => db.transaction((tx) => installTriggers(config(false), connect(tx)));
    expect(await again()).toEqual({ missing: [], installed: false });
    // A table a schema apply made again has lost its trigger.
    await db.exec(`DROP TRIGGER cyc_frozen_plans ON plan_activity_costs`);
    expect(await again()).toEqual({ missing: [], installed: true });
    // So has a config that changed, such as the CI stack's flag.
    expect(await db.transaction((tx) => installTriggers(config(true), connect(tx)))).toEqual({
      missing: [],
      installed: true,
    });
  });

  it("gives up after a few seconds waiting for a lock, instead of holding up Directus's start", async () => {
    const db = await database(config(false));
    const timeout = await db.transaction(async (tx) => {
      await installTriggers(config(false), connect(tx));
      return (await tx.query<{ lock_timeout: string }>(`SHOW lock_timeout`)).rows[0]!.lock_timeout;
    });
    expect(timeout).toBe("5s");
    expect((await db.query<{ lock_timeout: string }>(`SHOW lock_timeout`)).rows[0]!.lock_timeout).toBe("0");
  });

  it("reports a table that lacks its trigger", async () => {
    const db = await database(config(false));
    await db.exec(`DROP TRIGGER cyc_frozen_plans ON plan_activity_costs`);
    const status = await db.transaction((tx) => triggerStatus(config(false), connect(tx)));
    expect(status.tables).toMatchObject({
      plan_activity_costs: false,
      plan_offerings: true,
      plans: true,
      financial_plans: true,
    });
    expect(status.fingerprint).toBe(fingerprint(config(false)));
    expect(fingerprint(config(true))).not.toBe(fingerprint(config(false)));
  });

  // knex reads a ? as a binding, even in a statement with none.
  it("writes no ? into its SQL", () => {
    expect(triggerStatements(config(true)).join("\n")).not.toContain("?");
  });
});

describe("the frozen-plans triggers with the CI stack's flag", { timeout: 30_000 }, () => {
  it("let an active frozen Financial Plan be deleted, with its plans and rows, but not changed", async () => {
    const db = await database(config(true));
    const w = writer(db);
    const { set, frozen, draftSet, frozenOffering } = await plans(db);
    expect(await w.update("financial_plans", set, { effective_from: "2026-07-01" })).toBeUndefined();
    expect(await w.update("financial_plans", set, { frozen_at: "2000-01-01T00:00:00Z" })).toEqual(refusal(SET_STAYS));
    expect(await w.update("plan_offerings", frozenOffering, { capacity: 3 })).toEqual(refusal(REFUSED));
    expect(await w.update("plans", frozen, { notes: JSON.stringify(["Changed"]) })).toEqual(refusal(PLANS_FIXED));
    // The draft started from it goes first, since it points at it.
    expect(await w.remove("financial_plans", draftSet)).toBeUndefined();
    expect(await w.remove("financial_plans", set)).toBeUndefined();
    expect(await w.read("plans", frozen)).toBeUndefined();
    expect(await w.read("plan_offerings", frozenOffering)).toBeUndefined();
  });
});

/**
 * Just enough of knex, over PGlite, for `copyParent` and the results: a builder that runs when
 * awaited, with `where`, `whereIn`, `select`, `first`, `forShare`, `insert`, `update`, and `delete`,
 * and `raw` and `transaction` on the root.
 */
function knexOver(db: PGlite | Transaction): unknown {
  const query = async (sql: string, params: unknown[]) => (await db.query<Values>(sql, params)).rows;
  const builder = (table: string) => {
    const where: [string, unknown[]][] = [];
    let columns = "*";
    let lock = "";
    let one = false;
    const clause = (offset = 0) => {
      const params: unknown[] = [];
      const parts = where.map(([column, values]) => {
        const marks = values.map((value) => {
          params.push(value);
          return `$${offset + params.length}`;
        });
        return `"${column}" IN (${marks.join(", ") || "NULL"})`;
      });
      return { sql: parts.length > 0 ? ` WHERE ${parts.join(" AND ")}` : "", params };
    };
    const run = async () => {
      const { sql, params } = clause();
      const rows = await query(`SELECT ${columns} FROM "${table}"${sql}${lock}`, params);
      return one ? rows[0] : rows;
    };
    const self = {
      where: (column: string, value: unknown) => (where.push([column, [value]]), self),
      whereIn: (column: string, values: unknown[]) => (where.push([column, values]), self),
      select: (...list: string[]) => {
        columns = list.length === 0 || list.includes("*") ? "*" : list.map((c) => `"${c}"`).join(", ");
        return self;
      },
      first: () => ((one = true), self),
      forShare: () => ((lock = " FOR SHARE"), self),
      forUpdate: () => ((lock = " FOR UPDATE"), self),
      then: <T>(resolve: (rows: unknown) => T, reject: (error: unknown) => T) => run().then(resolve, reject),
      insert: async (rows: Values | Values[]) => {
        for (const row of Array.isArray(rows) ? rows : [rows]) {
          const names = Object.keys(row);
          await query(
            `INSERT INTO "${table}" (${names.map((c) => `"${c}"`).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
            Object.values(row),
          );
        }
      },
      update: async (values: Values) => {
        const names = Object.keys(values);
        const { sql, params } = clause(names.length);
        await query(`UPDATE "${table}" SET ${names.map((c, i) => `"${c}" = $${i + 1}`).join(", ")}${sql}`, [
          ...Object.values(values),
          ...params,
        ]);
      },
      delete: async () => {
        const { sql, params } = clause();
        await query(`DELETE FROM "${table}"${sql}`, params);
      },
    };
    return self;
  };
  return Object.assign(builder, {
    // As knex's pg driver answers.
    raw: async (sql: string, bindings: unknown[] = []) => {
      let n = 0;
      return {
        rows: await query(
          sql.replace(/\?/g, () => `$${++n}`),
          bindings,
        ),
      };
    },
    transaction: <T>(fn: (trx: unknown) => Promise<T>) =>
      "transaction" in db ? db.transaction((tx) => fn(knexOver(tx))) : fn(knexOver(db)),
  });
}

describe("starting a Financial Plan from another", { timeout: 30_000 }, () => {
  it("copies each plan in the parent into a draft, with every row, and its links, across plans too", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { catalog, organization, set, frozen, operations, frozenOffering } = await plans(db, 2601);
    await db.exec("ALTER TABLE plans DISABLE TRIGGER USER");
    await db.query("UPDATE plans SET notes = $2 WHERE id = $1", [frozen, JSON.stringify(["Mondays"])]);
    await db.exec("ALTER TABLE plans ENABLE TRIGGER USER");
    // An offering in the Operations Plan's term, and lines charged to the offering and to a pool.
    const [term, pool] = [randomUUID(), randomUUID()];
    await db.exec("SET session_replication_role = replica");
    const catalogTerm = randomUUID();
    await db.query(
      "INSERT INTO terms (id, year, name, starts_on, ends_on) VALUES ($1, 2601, 'Summer', '2601-06-01', '2601-08-31')",
      [catalogTerm],
    );
    await db.query("INSERT INTO plan_terms (id, plan_id, name, term_id) VALUES ($1, $2, 'Summer', $3)", [
      term,
      operations,
      catalogTerm,
    ]);
    await db.query("INSERT INTO plan_pools (id, plan_id, name) VALUES ($1, $2, 'G&A')", [pool, operations]);
    await db.query("UPDATE plan_offerings SET term_id = $2 WHERE id = $1", [frozenOffering, term]);
    // And in a planned session.
    const session = randomUUID();
    await db.query(
      "INSERT INTO plan_sessions (id, plan_id, name, starts_on, ends_on) VALUES ($1, $2, 'Week 1', '2601-06-22', '2601-06-26')",
      [session, frozen],
    );
    await db.query("UPDATE plan_offerings SET plan_session_id = $2 WHERE id = $1", [frozenOffering, session]);
    await db.query(
      `INSERT INTO plan_budget_lines (id, plan_id, name, cost_center_type, cost_center_id)
        VALUES ($1, $2, 'Rent', 'offering', $3), ($4, $5, 'Audit', 'pool', $6)`,
      [randomUUID(), frozen, frozenOffering, randomUUID(), operations, pool],
    );
    await db.exec("SET session_replication_role = DEFAULT");
    const child = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2601,
      name: "Three coaches",
      status: "draft",
      parent_id: set,
    });
    expect(await copyParent(config(false), knexOver(db), child)).toBe(true);
    const copies = (await db.query<Values>(`SELECT * FROM plans WHERE financial_plan_id = $1`, [child])).rows;
    expect(copies.map((p) => p["kind"]).sort()).toEqual(["operations", "program_area"]);
    expect(copies.some((p) => p["id"] === frozen || p["id"] === operations)).toBe(false);
    const copy = copies.find((p) => p["kind"] === "program_area")!;
    expect(copy).toMatchObject({ notes: ["Mondays"] });
    const [offering] = (await db.query<Values>(`SELECT * FROM plan_offerings WHERE plan_id = $1`, [copy["id"]])).rows;
    // A Financial Plan for the same year plans the same catalog offering.
    expect(offering).toMatchObject({ offering_id: catalog });
    expect(offering!["id"]).not.toBe(frozenOffering);
    // Each copy says what it was copied from, and links to the copy of its planned session.
    expect(offering!["copied_from_id"]).toBe(frozenOffering);
    const [sessionCopy] = (await db.query<Values>(`SELECT * FROM plan_sessions WHERE plan_id = $1`, [copy["id"]])).rows;
    expect(sessionCopy).toMatchObject({ name: "Week 1", copied_from_id: session });
    expect(offering!["plan_session_id"]).toBe(sessionCopy!["id"]);
    const operationsCopy = copies.find((p) => p["kind"] === "operations")!;
    const [termCopy] = (await db.query<Values>(`SELECT * FROM plan_terms WHERE plan_id = $1`, [operationsCopy["id"]]))
      .rows;
    expect(offering!["term_id"]).toBe(termCopy!["id"]);
    // A copy for the same year is in the same catalog term.
    expect(termCopy!["term_id"]).toBe(catalogTerm);
    const [poolCopy] = (await db.query<Values>(`SELECT * FROM plan_pools WHERE plan_id = $1`, [operationsCopy["id"]]))
      .rows;
    const lines = (
      await db.query<Values>(
        `SELECT name, cost_center_id FROM plan_budget_lines WHERE plan_id IN ($1, $2) ORDER BY name`,
        [copy["id"], operationsCopy["id"]],
      )
    ).rows;
    expect(lines).toEqual([
      { name: "Audit", cost_center_id: poolCopy!["id"] },
      { name: "Rent", cost_center_id: offering!["id"] },
    ]);
    const [activity] = (await db.query<Values>(`SELECT * FROM plan_activities WHERE plan_id = $1`, [copy["id"]])).rows;
    const [block] = (await db.query<Values>(`SELECT * FROM plan_activity_blocks WHERE plan_id = $1`, [copy["id"]]))
      .rows;
    expect(activity).toMatchObject({ offering_id: offering!["id"], block_id: block!["id"] });
    const [charge] = (
      await db.query<Values>(`SELECT * FROM plan_revenue_charges WHERE plan_id = $1`, [operationsCopy["id"]])
    ).rows;
    expect(charge).toMatchObject({ product_kinds: ["program", "charter"] });
    // The copy is a draft, so it can change, and the parent stays as it was.
    expect(await w.update("plan_offerings", offering!["id"] as string, { capacity: 3 })).toBeUndefined();
    expect((await w.read("plan_offerings", frozenOffering))!["capacity"]).toBeNull();
    // A second try copies nothing more.
    expect(await copyParent(config(false), knexOver(db), child)).toBe(false);
  });

  it("moves a parent's costs on the whole club where the triggers take them", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { organization, set, operations } = await plans(db, 2605);
    const [storage, scholarships, gala, gifts, grants, pool] = [1, 2, 3, 4, 5, 6].map(() => randomUUID());
    await db.exec("SET session_replication_role = replica");
    await db.query("INSERT INTO form_990_lines (id, part, line, name) VALUES ($1, 'IX', '2', 'Grants')", [grants]);
    await db.query(
      `INSERT INTO accounts (id, number, name, type, default_function, form_990_line_id) VALUES
        ($1, '9101', 'Storage', 'expense', 'management', NULL), ($2, '9102', 'Scholarships', 'expense', 'program', $5),
        ($3, '9103', 'Gala', 'expense', 'fundraising', NULL), ($4, '9104', 'Gifts', 'revenue', NULL, NULL)`,
      [storage, scholarships, gala, gifts, grants],
    );
    await db.query(
      "INSERT INTO plan_pools (id, plan_id, name, function) VALUES ($1, $2, 'Management and general', 'management')",
      [pool, operations],
    );
    await db.query(
      `INSERT INTO plan_budget_lines (id, plan_id, name, account_id, cost_center_type, amount_cents, fiscal_year) VALUES
        ($1, $5, 'Storage', $2, 'org', 437500, 2605), ($6, $5, 'Scholarships', $3, 'org', 300000, 2605),
        ($7, $5, 'Gala', $4, 'org', 5000, 2605), ($8, $5, 'Gifts', $9, 'org', 100000, 2605)`,
      [randomUUID(), storage, scholarships, gala, operations, randomUUID(), randomUUID(), randomUUID(), gifts],
    );
    await db.exec("SET session_replication_role = DEFAULT");
    const child = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2605,
      name: "Copy",
      status: "draft",
      parent_id: set,
    });
    expect(await copyParent(config(false), knexOver(db), child)).toBe(true);
    const [copy] = (
      await db.query<Values>(`SELECT id FROM plans WHERE financial_plan_id = $1 AND kind = 'operations'`, [child])
    ).rows;
    const [poolCopy] = (await db.query<Values>(`SELECT id FROM plan_pools WHERE plan_id = $1`, [copy!["id"]])).rows;
    expect(
      (
        await db.query<Values>(
          `SELECT name, cost_center_type, cost_center_id FROM plan_budget_lines WHERE plan_id = $1 ORDER BY name`,
          [copy!["id"]],
        )
      ).rows,
    ).toEqual([
      { name: "Gala", cost_center_type: "fundraising", cost_center_id: null },
      { name: "Gifts", cost_center_type: "org", cost_center_id: null },
      { name: "Storage", cost_center_type: "pool", cost_center_id: poolCopy!["id"] },
    ]);
    expect(
      (
        await db.query<Values>(
          `SELECT name, rate::float AS rate, product_kinds FROM plan_revenue_charges
            WHERE plan_id = $1 AND account_id = $2`,
          [copy!["id"], scholarships],
        )
      ).rows,
    ).toEqual([{ name: "Scholarships", rate: 0.02, product_kinds: ["program"] }]);
  });

  it("copies a Financial Plan from another year with no actuals, and makes no catalog rows", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { catalog, organization, set, product, frozen, operations } = await plans(db, 2603);
    // A planned session that became a catalog session this year.
    const actual = randomUUID();
    await db.exec("SET session_replication_role = replica");
    await db.query(
      "INSERT INTO sessions (id, name, starts_on, ends_on) VALUES ($1, 'Week 1', '2603-06-22', '2603-06-26')",
      [actual],
    );
    await db.query(
      `INSERT INTO plan_sessions (id, plan_id, name, starts_on, ends_on, session_id)
        VALUES ($1, $2, 'Week 1', '2603-06-22', '2603-06-26', $3)`,
      [randomUUID(), frozen, actual],
    );
    // And a term that became a catalog term.
    const catalogTerm = randomUUID();
    await db.query(
      "INSERT INTO terms (id, year, name, starts_on, ends_on) VALUES ($1, 2603, 'Summer', '2603-06-01', '2603-08-31')",
      [catalogTerm],
    );
    await db.query(
      `INSERT INTO plan_terms (id, plan_id, name, starts_on, ends_on, term_id)
        VALUES ($1, $2, 'Summer', '2603-06-01', '2603-08-31', $3)`,
      [randomUUID(), operations, catalogTerm],
    );
    await db.exec("SET session_replication_role = DEFAULT");
    const child = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2604,
      name: "Next year",
      status: "draft",
      parent_id: set,
    });
    expect(await copyParent(config(false), knexOver(db), child)).toBe(true);
    const [offering] = (
      await db.query<Values>(
        `SELECT o.offering_id, o.product_id FROM plan_offerings o JOIN plans p ON p.id = o.plan_id
          WHERE p.financial_plan_id = $1`,
        [child],
      )
    ).rows;
    // Next year's actual comes from Sync from plan; the copy keeps the product this year's actual gave it.
    expect(offering).toEqual({ offering_id: null, product_id: product });
    // Next year's planned session isn't this year's catalog session.
    const [planned] = (
      await db.query<Values>(
        `SELECT s.session_id FROM plan_sessions s JOIN plans p ON p.id = s.plan_id WHERE p.financial_plan_id = $1`,
        [child],
      )
    ).rows;
    expect(planned).toEqual({ session_id: null });
    // Nor is its term this year's catalog term: Sync from plan makes next year's.
    const [term] = (
      await db.query<Values>(
        `SELECT t.name, t.term_id FROM plan_terms t JOIN plans p ON p.id = t.plan_id WHERE p.financial_plan_id = $1`,
        [child],
      )
    ).rows;
    expect(term).toEqual({ name: "Summer", term_id: null });
    const { rows } = await db.query<Values>("SELECT id FROM offerings");
    expect(rows).toEqual([{ id: catalog }]);
  });

  it("moves a copy from another year's dates: a camp week, activities and blocks by 52 weeks, the rest by a year", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { organization, set, frozen, operations } = await plans(db, 2027);
    const fall = randomUUID();
    await db.exec("SET session_replication_role = replica");
    const insert = (table: string, values: Values) => w.insert(table, values);
    // 2027-06-21 is a Monday.
    await insert("plan_sessions", { plan_id: frozen, name: "Week 1", starts_on: "2027-06-21", ends_on: "2027-06-25" });
    await insert("plan_sessions", {
      id: fall,
      plan_id: frozen,
      name: "Fall",
      starts_on: "2027-09-07",
      ends_on: "2027-11-09",
    });
    await insert("plan_terms", {
      plan_id: operations,
      name: "Fall 2027",
      starts_on: "2027-09-01",
      ends_on: "2028-02-29",
    });
    await insert("plan_closed_dates", { plan_id: operations, name: "Independence Day", date: "2027-07-05" });
    await insert("plan_budget_lines", { plan_id: operations, name: "Dock rent", fiscal_year: 2027, amount_cents: 1 });
    await db.exec("SET session_replication_role = DEFAULT");
    const child = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2028,
      name: "Next year",
      status: "draft",
      parent_id: set,
    });
    expect(await copyParent(config(false), knexOver(db), child)).toBe(true);
    const read = async (columns: string, table: string, where = "TRUE") =>
      (
        await db.query<Values>(
          `SELECT ${columns} FROM ${table} t JOIN plans p ON p.id = t.plan_id
            WHERE p.financial_plan_id = $1 AND ${where} ORDER BY 1`,
          [child],
        )
      ).rows;
    expect(await read("t.name, t.starts_on::text, t.ends_on::text", "plan_sessions")).toEqual([
      { name: "Fall", starts_on: "2028-09-07", ends_on: "2028-11-09" },
      { name: "Week 1", starts_on: "2028-06-19", ends_on: "2028-06-23" },
    ]);
    // 2027-06-06 was a Sunday, and so is 2028-06-04.
    expect(await read("t.date::text", "plan_activities")).toEqual([{ date: "2028-06-04" }]);
    expect(await read("t.date::text", "plan_activity_blocks")).toEqual([{ date: "2028-06-04" }]);
    expect(await read("t.starts_on::text, t.ends_on::text", "plan_terms")).toEqual([
      { starts_on: "2028-09-01", ends_on: "2029-02-28" },
    ]);
    expect(await read("t.date::text", "plan_closed_dates")).toEqual([{ date: "2028-07-05" }]);
    expect(await read("t.fiscal_year", "plan_budget_lines")).toEqual([{ fiscal_year: 2028 }]);
  });

  it("does nothing for a Financial Plan with no parent", async () => {
    const db = await database(config(false));
    const { organization } = await plans(db, 2602);
    const w = writer(db);
    const fresh = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2602,
      status: "draft",
    });
    expect(await copyParent(config(false), knexOver(db), fresh)).toBe(false);
  });

  it("copies a table only after every table it links to", () => {
    const order = copyOrder(config(false));
    for (const [table, links] of Object.entries(config(false).links)) {
      for (const linked of Object.values(links)) {
        if (linked !== table) expect(order.indexOf(linked), `${table} → ${linked}`).toBeLessThan(order.indexOf(table));
      }
    }
  });
});

describe("a capital item made with no rank", { timeout: 30_000 }, () => {
  it("is ranked after its plan's others, and one with a rank keeps it", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { draftSet } = await plans(db, 2512);
    const operations = await w.insert("plans", { financial_plan_id: draftSet, kind: "operations" });
    const equipment = await w.insert("accounts", { number: "1502", name: "Equipment", type: "asset" });
    const payload = { plan_id: operations, name: "Item", amount_cents: 1, account_id: equipment };
    expect(await withRank(payload, knexOver(db))).toEqual({ ...payload, sort: 1 });
    await w.insert("plan_capital_items", { ...payload, sort: 4 });
    expect(await withRank(payload, knexOver(db))).toEqual({ ...payload, sort: 5 });
    const ranked = { ...payload, sort: 2 };
    expect(await withRank(ranked, knexOver(db))).toBe(ranked);
  });
});

describe("a plan offering made with only its catalog offering", { timeout: 30_000 }, () => {
  it("takes its catalog offering's product, and a planned session named by its catalog session", async () => {
    const db = await database(config(false));
    const w = writer(db);
    const { product, draft } = await plans(db);
    const session = await w.insert("sessions", { name: "Week 3", starts_on: "2027-07-05", ends_on: "2027-07-09" });
    const catalog = await w.insert("offerings", { product_id: product, session_id: session });
    const payload = { plan_id: draft, offering_id: catalog };
    const first = await withPlanned(payload, knexOver(db));
    expect(first).toEqual({ ...payload, product_id: product, plan_session_id: expect.any(String) });
    const planned = await w.read("plan_sessions", first.plan_session_id!);
    expect(planned).toMatchObject({ plan_id: draft, name: "Week 3", session_id: session });
    // Another program's Week 3 in the plan is in the same planned session.
    expect((await withPlanned(payload, knexOver(db))).plan_session_id).toBe(first.plan_session_id);
  });

  it("leaves one that gives its product and planned session as it is", async () => {
    const db = await database(config(false));
    const payload = { plan_id: "plan", offering_id: null, product_id: "product", plan_session_id: "session" };
    expect(await withPlanned(payload, knexOver(db))).toBe(payload);
  });

  it("refuses one with no product and no catalog offering", async () => {
    const db = await database(config(false));
    await expect(withPlanned({ plan_id: "plan", offering_id: null }, knexOver(db))).rejects.toMatchObject({
      status: 400,
      extensions: { reason: NEEDS_PRODUCT },
    });
  });
});

describe("working out a Financial Plan's results", { timeout: 30_000 }, () => {
  const engine = { computePlan };
  const count = async (db: PGlite, table: string, set: string) =>
    (await db.query(`SELECT 1 FROM "${table}" WHERE financial_plan_id = $1`, [set])).rows.length;
  const totals = async (db: PGlite, set: string) =>
    (await db.query<Values>(`SELECT * FROM plan_results WHERE financial_plan_id = $1`, [set])).rows;

  /** A draft holding an Operations Plan and the program area's plan. */
  async function draft(db: PGlite, year: number) {
    const w = writer(db);
    const made = await plans(db, year);
    const operations = await w.insert("plans", { financial_plan_id: made.draftSet, kind: "operations" });
    return { ...made, w, draftOperations: operations };
  }

  it("names each offering in its results by its catalog offering, after its product", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, w } = await draft(db, 2802);
    expect(await w.update("plan_offerings", draftOffering, { target_enrollment: 4, price_cents: 100 })).toBeUndefined();
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const { rows: pnl } = await db.query<Values>(
      `SELECT name FROM plan_result_pnl WHERE financial_plan_id = $1 AND level = 'offering'`,
      [draftSet],
    );
    // A line's cost center is named the same way.
    expect(pnl).toEqual([{ name: "Test product Offering" }]);
  });

  it("records how long each part of a draft's run took, and how many rows it wrote", async () => {
    const db = await database(config(false));
    const { draftSet } = await draft(db, 2803);
    const timing: DraftTiming = {};
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine, timing)).toBe(true);
    expect(Object.keys(timing).sort()).toEqual(["clear", "engine", "reads", "rows", "writes"]);
    let written = 0;
    for (const table of config(false).results) {
      const { rows } = await db.query<Values>(`SELECT count(*)::int AS n FROM ${table} WHERE financial_plan_id = $1`, [
        draftSet,
      ]);
      written += rows[0]!["n"] as number;
    }
    expect(timing.rows).toBe(written);
  });

  it("writes each bonus's programs and what its base counts of each line, naming their bonus and line", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, draftOperations, area, product, w } = await draft(db, 2813);
    const revenue = await w.insert("accounts", { number: "4100", name: "Programs", type: "revenue" });
    const wages = await w.insert("accounts", { number: "7210", name: "Wages", type: "expense" });
    await db.query(`UPDATE program_areas SET revenue_account_id = $1 WHERE id = $2`, [revenue, area]);
    expect(
      await w.update("plan_offerings", draftOffering, { target_enrollment: 4, price_cents: 10_000 }),
    ).toBeUndefined();
    const owner = await w.insert("plan_bonus_owners", {
      plan_id: draftOperations,
      role_name: "Director",
      account_id: wages,
    });
    await w.insert("plan_bonus_owner_products", {
      plan_id: draftOperations,
      bonus_owner_id: owner,
      product_id: product,
      bonus_rate: 0.1,
      shared_cost_rate: 0,
    });
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const { rows: programs } = await db.query<Values>(
      `SELECT p.product_id, p.revenue_cents, p.bonus_cents FROM plan_result_bonus_programs p
         JOIN plan_result_bonuses b ON b.id = p.bonus_id WHERE p.financial_plan_id = $1`,
      [draftSet],
    );
    expect(programs).toEqual([{ product_id: product, revenue_cents: 40_000, bonus_cents: 4_000 }]);
    const { rows: lines } = await db.query<Values>(
      `SELECT l.line_name, c.counted_cents FROM plan_result_bonus_lines c
         JOIN plan_result_lines l ON l.id = c.line_id WHERE c.financial_plan_id = $1 ORDER BY l.line_name`,
      [draftSet],
    );
    expect(lines).toContainEqual({ line_name: "Bonus: Director", counted_cents: 0 });
    expect(lines.some((l) => l["counted_cents"] === 40_000)).toBe(true);
  });

  it("writes the values each line is calculated from, and links each share to its whole", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, draftOperations, area, product, w } = await draft(db, 2814);
    const revenue = await w.insert("accounts", { number: "4100", name: "Programs", type: "revenue" });
    const wages = await w.insert("accounts", { number: "7210", name: "Wages", type: "expense" });
    await db.query(`UPDATE program_areas SET revenue_account_id = $1 WHERE id = $2`, [revenue, area]);
    expect(
      await w.update("plan_offerings", draftOffering, { target_enrollment: 4, price_cents: 10_000 }),
    ).toBeUndefined();
    const owner = await w.insert("plan_bonus_owners", {
      plan_id: draftOperations,
      role_name: "Director",
      account_id: wages,
    });
    await w.insert("plan_bonus_owner_products", {
      plan_id: draftOperations,
      bonus_owner_id: owner,
      product_id: product,
      bonus_rate: 0.1,
      shared_cost_rate: 0,
    });
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const { rows: lines } = await db.query<Values>(
      `SELECT line_name, line_kind, calculated_as, quantity::float, quantity_unit, unit_rate_cents::float,
           share_percent::float, bonus_program_id
         FROM plan_result_lines WHERE financial_plan_id = $1 ORDER BY line_name`,
      [draftSet],
    );
    expect(lines).toContainEqual({
      line_name: "Revenue",
      line_kind: "revenue",
      calculated_as: "quantity_at_rate",
      quantity: 4,
      quantity_unit: "enrollments",
      unit_rate_cents: 10_000,
      share_percent: null,
      bonus_program_id: null,
    });
    const bonus = lines.find((l) => l["line_name"] === "Bonus: Director")!;
    const { rows: programs } = await db.query<Values>(
      `SELECT id FROM plan_result_bonus_programs WHERE financial_plan_id = $1`,
      [draftSet],
    );
    expect(bonus).toMatchObject({ calculated_as: "share", share_percent: 1, bonus_program_id: programs[0]!["id"] });
  });

  it("gives a frozen plan's results from before they had values the ones that match, once, changing no amount", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, draftOperations, draft: plan, area, product, w } = await draft(db, 2815);
    const revenue = await w.insert("accounts", { number: "4100", name: "Programs", type: "revenue" });
    const wages = await w.insert("accounts", { number: "7210", name: "Wages", type: "expense" });
    // A cost on the offering, for MTDC, and an indirect cost, which its offering's share of is a shared cost's.
    const office = await w.insert("accounts", { number: "6100", name: "Office", type: "expense" });
    const pool = await w.insert("plan_pools", { plan_id: draftOperations, name: "Office" });
    const budget = { name: "Office", account_id: office, fiscal_year: 2815 };
    await w.insert("plan_budget_lines", {
      ...budget,
      plan_id: plan,
      amount_cents: 20_000,
      cost_center_type: "offering",
      cost_center_id: draftOffering,
    });
    await w.insert("plan_budget_lines", {
      ...budget,
      plan_id: draftOperations,
      amount_cents: 10_000,
      cost_center_type: "pool",
      cost_center_id: pool,
    });
    await db.query(`UPDATE program_areas SET revenue_account_id = $1 WHERE id = $2`, [revenue, area]);
    expect(
      await w.update("plan_offerings", draftOffering, { target_enrollment: 4, price_cents: 10_000 }),
    ).toBeUndefined();
    const owner = await w.insert("plan_bonus_owners", {
      plan_id: draftOperations,
      role_name: "Director",
      account_id: wages,
    });
    await w.insert("plan_bonus_owner_products", {
      plan_id: draftOperations,
      bonus_owner_id: owner,
      product_id: product,
      bonus_rate: 0.1,
      shared_cost_rate: 0,
    });
    expect(await w.update("financial_plans", draftSet, { status: "frozen" })).toBeUndefined();
    expect(await writeSetResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const lines = async () =>
      (
        await db.query<Values>(
          `SELECT line_name, amount_cents, line_kind, calculated_as, quantity::float, unit_rate_cents::float,
             share_percent::float, bonus_program_id FROM plan_result_lines WHERE financial_plan_id = $1
             ORDER BY line_name`,
          [draftSet],
        )
      ).rows;
    const before = await lines();
    expect(before.map((l) => l["calculated_as"])).not.toContain(null);

    // As results frozen before they stored values: none, and a revenue line the engine now calculates otherwise.
    await db.exec("SET session_replication_role = replica");
    await db.query(
      `UPDATE plan_result_lines SET line_kind = NULL, calculated_as = NULL, quantity = NULL, quantity_unit = NULL,
         unit_rate_cents = NULL, percent_rate = NULL, percent_of_cents = NULL, percent_of = NULL, shared_cost_id = NULL,
         position_result_id = NULL, bonus_program_id = NULL, share_percent = NULL, share_basis = NULL,
         rounding_cents = NULL WHERE financial_plan_id = $1`,
      [draftSet],
    );
    await db.query(
      `UPDATE plan_result_lines SET amount_cents = amount_cents + 1 WHERE financial_plan_id = $1 AND line_name = 'Revenue'`,
      [draftSet],
    );
    await db.query(
      `UPDATE plan_result_bonus_programs SET owner_pay_cents = NULL, share_percent = NULL WHERE financial_plan_id = $1`,
      [draftSet],
    );
    await db.query(`UPDATE plan_results SET values_checked_at = NULL WHERE financial_plan_id = $1`, [draftSet]);
    await db.query(`DELETE FROM plan_result_shared_costs WHERE financial_plan_id = $1`, [draftSet]);
    await db.exec("SET session_replication_role = origin");

    const counts = await backfillValues(config(false), knexOver(db), draftSet, engine);
    expect(counts?.["plan_result_lines"]).toEqual({ rows: before.length, matched: before.length - 1 });
    expect(counts?.["plan_result_bonus_programs"]).toEqual({ rows: 1, matched: 1 });
    const after = await lines();
    const revenueLine = after.find((l) => l["line_name"] === "Revenue")!;
    expect(revenueLine).toMatchObject({ amount_cents: 40_001, line_kind: null, calculated_as: null });
    expect(after.filter((l) => l["line_name"] !== "Revenue")).toEqual(
      before.filter((l) => l["line_name"] !== "Revenue"),
    );
    const [{ owner_pay_cents, share_percent }] = (
      await db.query<Values>(
        `SELECT owner_pay_cents, share_percent::float FROM plan_result_bonus_programs WHERE financial_plan_id = $1`,
        [draftSet],
      )
    ).rows as [Values];
    expect([owner_pay_cents, share_percent]).toEqual([0, 1]);

    const { rows: shared } = await db.query<Values>(
      `SELECT c.name, c.amount_cents, c.split_by FROM plan_result_shared_costs c
         JOIN plan_result_lines l ON l.shared_cost_id = c.id WHERE c.financial_plan_id = $1`,
      [draftSet],
    );
    expect(shared).toEqual([{ name: "Office", amount_cents: 10_000, split_by: "mtdc" }]);

    expect(await backfillValues(config(false), knexOver(db), draftSet, engine)).toBeUndefined();
    await expect(
      db.query(`UPDATE plan_result_lines SET line_kind = 'x' WHERE financial_plan_id = $1`, [draftSet]),
    ).rejects.toThrow(RESULTS_BY_HOOK);
  });

  it("names an offering by its planned session, after its own product, when it has no catalog offering", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, w } = await draft(db, 2812);
    const [{ product_id: product, plan_id: plan }] = (
      await db.query<Values>(
        "SELECT o.product_id, p.plan_id FROM plan_offerings p JOIN offerings o ON o.id = p.offering_id WHERE p.id = $1",
        [draftOffering],
      )
    ).rows as [Values];
    const session = await w.insert("plan_sessions", {
      plan_id: plan,
      name: "Week 3",
      starts_on: "2812-06-28",
      ends_on: "2812-07-02",
    });
    expect(
      await w.update("plan_offerings", draftOffering, {
        offering_id: null,
        product_id: product,
        plan_session_id: session,
        target_enrollment: 4,
        price_cents: 100,
      }),
    ).toBeUndefined();
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const { rows: pnl } = await db.query<Values>(
      `SELECT name FROM plan_result_pnl WHERE financial_plan_id = $1 AND level = 'offering'`,
      [draftSet],
    );
    expect(pnl).toEqual([{ name: "Test product Week 3" }]);
  });

  it("stores the year's indirect costs, the programs' MTDC and the indirect cost rate they make", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, draftOperations, draft: plan, w } = await draft(db, 2803);
    const account = await w.insert("accounts", { number: "6100", name: "Office", type: "expense" });
    const pool = await w.insert("plan_pools", { plan_id: draftOperations, name: "Office" });
    const line = { name: "Line", account_id: account, fiscal_year: 2803 };
    await w.insert("plan_budget_lines", {
      ...line,
      plan_id: plan,
      amount_cents: 40_000,
      cost_center_type: "offering",
      cost_center_id: draftOffering,
    });
    await w.insert("plan_budget_lines", {
      ...line,
      plan_id: draftOperations,
      amount_cents: 10_000,
      cost_center_type: "pool",
      cost_center_id: pool,
    });
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const [row] = await totals(db, draftSet);
    expect([row!["indirect_cents"], row!["program_mtdc_cents"], Number(row!["indirect_cost_rate"])]).toEqual([
      10_000, 40_000, 0.25,
    ]);
  });

  it("works out a draft whose results a migration cleared once the schema apply adds their column", async () => {
    const db = await database(config(false));
    const { draftSet, set } = await draft(db, 2820);
    expect(await writeSetResults(config(false), knexOver(db), set, engine)).toBe(true);
    // As a deploy that adds a results column starts: the column dropped here stands for the one the apply has yet to add.
    await db.exec("ALTER TABLE plan_result_pnl DROP COLUMN activity_hours");
    const runs: Promise<string>[] = [];
    const queue = {
      mark: (ids: string[]) => {
        for (const id of ids)
          runs.push(
            writeDraftResults(config(false), knexOver(db), id, engine).then(
              () => `${id} written`,
              () => `${id} failed`,
            ),
          );
      },
    };
    const handlers = new Map<string, () => unknown>();
    const hook = (event: string, handler: () => unknown) => void handlers.set(event, handler);
    onSchema({ action: hook, init: hook }, async () => void (await markStale(config(false), knexOver(db), queue)), 0);

    await handlers.get("app.after")!();
    expect(await Promise.all(runs)).toEqual([`${draftSet} failed`]);
    expect(await totals(db, draftSet)).toEqual([]);

    await db.exec("ALTER TABLE plan_result_pnl ADD COLUMN activity_hours numeric");
    handlers.get("fields.create")!();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(await runs[1]).toBe(`${draftSet} written`);
    expect(await totals(db, draftSet)).toHaveLength(1);
  });

  it("works out a draft again at start when another engine worked out its results, and never a frozen one", async () => {
    const db = await database(config(false));
    const { draftSet, set } = await draft(db, 2821);
    const older = frozenPlansConfig(schemas, false, "0.9.0+engine.old");
    expect(await writeDraftResults(older, knexOver(db), draftSet, engine)).toBe(true);
    expect(await writeSetResults(older, knexOver(db), set, engine)).toBe(true);
    const marked: string[] = [];
    const queue = { mark: (ids: string[]) => void marked.push(...ids) };

    expect(await markStale(config(false), knexOver(db), queue)).toBe(1);
    expect(marked).toEqual([draftSet]);

    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    expect(await markStale(config(false), knexOver(db), queue)).toBe(0);
  });

  it("works out the drafts again when Directus starts with a new engine, as the deployed hook runs", async () => {
    const db = await database(config(false));
    const { draftSet, set } = await draft(db, 2822);
    const older = frozenPlansConfig(schemas, false, "0.9.0+engine.old");
    expect(await writeDraftResults(older, knexOver(db), draftSet, engine)).toBe(true);
    expect(await writeSetResults(older, knexOver(db), set, engine)).toBe(true);
    // The hook as `backend` mounts it: its config and the bundled engine beside it.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frozen-plans-"));
    fs.copyFileSync(path.join(import.meta.dirname, "../stacks/backend/frozen-plans.cjs"), path.join(dir, "index.cjs"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(config(false)));
    for (const [name, source] of Object.entries(engineFiles())) fs.writeFileSync(path.join(dir, name), source);
    const register = createRequire(import.meta.url)(path.join(dir, "index.cjs"));
    const inits = new Map<string, () => Promise<void>>();
    const none = () => {};
    register(
      { filter: none, action: none, init: (event: string, handler: () => Promise<void>) => inits.set(event, handler) },
      {
        services: {},
        env: {},
        database: knexOver(db),
        getSchema: none,
        logger: { info: none, warn: none, error: none },
      },
    );

    await inits.get("app.after")!();
    await vi.waitFor(
      async () => expect((await totals(db, draftSet))[0]!["platform_version"]).toBe("1.0.0+engine.abc"),
      {
        timeout: 20_000,
      },
    );
    expect((await totals(db, set))[0]!["platform_version"]).toBe("0.9.0+engine.old");
  });

  it("works out a draft's results again in place of the ones it had", async () => {
    const db = await database(config(false));
    const { draftSet, draftOffering, w } = await draft(db, 2801);
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const [first] = await totals(db, draftSet);
    expect(first).toBeDefined();
    expect(await w.update("plan_offerings", draftOffering, { capacity: 12 })).toBeUndefined();
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const again = await totals(db, draftSet);
    expect(again).toHaveLength(1);
    expect(again[0]!["id"]).not.toBe(first!["id"]);
  });

  it("works out the same results on the engine's worker, as Directus runs it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frozen-plans-"));
    for (const [name, source] of Object.entries(engineFiles())) fs.writeFileSync(path.join(dir, name), source);
    const worker = engineWorker(url.pathToFileURL(path.join(dir, "planning-index.mjs")).href);
    const db = await database(config(false));
    const { draftSet, draftOffering, w } = await draft(db, 2810);
    expect(await w.update("plan_offerings", draftOffering, { target_enrollment: 4, price_cents: 100 })).toBeUndefined();
    // Every result row, without the ids and timestamps each run makes anew.
    const results = async () => {
      const rows = [];
      for (const table of config(false).results) {
        const found = await db.query<Values>(`SELECT * FROM "${table}" WHERE financial_plan_id = $1`, [draftSet]);
        for (const row of found.rows) {
          delete row["id"];
          delete row["calculated_at"];
          delete row["values_checked_at"];
          rows.push(JSON.stringify({ table, ...row }));
        }
      }
      return rows.sort();
    };
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const direct = await results();
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, worker)).toBe(true);
    expect(direct.length).toBeGreaterThan(0);
    expect(await results()).toEqual(direct);
  });

  it("records the engine that worked out each set of results", async () => {
    const db = await database(config(false));
    const { draftSet } = await draft(db, 2808);
    const { set } = await plans(db, 2809);
    await writeDraftResults(config(false), knexOver(db), draftSet, engine);
    await writeSetResults(config(false), knexOver(db), set, engine);
    expect((await totals(db, draftSet))[0]!["platform_version"]).toBe("1.0.0+engine.abc");
    expect((await totals(db, set))[0]!["platform_version"]).toBe("1.0.0+engine.abc");
  });

  it("works out a draft's results again on request, only for someone who may edit it", async () => {
    const db = await database(config(false));
    const { draftSet } = await draft(db, 2810);
    const { set } = await plans(db, 2811);
    const may = async () => true;
    const mayNot = async () => false;
    expect(await workOutAgain(config(false), knexOver(db), draftSet, engine, mayNot)).toBe(403);
    expect(await count(db, "plan_results", draftSet)).toBe(0);
    expect(await workOutAgain(config(false), knexOver(db), draftSet, engine, may)).toBe(200);
    expect(await count(db, "plan_results", draftSet)).toBe(1);
    // A frozen Financial Plan's results never change.
    expect(await workOutAgain(config(false), knexOver(db), set, engine, may)).toBe(409);
    expect(await count(db, "plan_results", set)).toBe(0);
  });

  it("clears a draft's results when the engine fails, and says why", async () => {
    const db = await database(config(false));
    const { draftSet } = await draft(db, 2802);
    await writeDraftResults(config(false), knexOver(db), draftSet, engine);
    const broken = {
      computePlan: () => {
        throw new Error("No rates");
      },
    };
    await expect(writeDraftResults(config(false), knexOver(db), draftSet, broken)).rejects.toThrow("No rates");
    expect(await count(db, "plan_results", draftSet)).toBe(0);
  });

  it("clears a draft's results when writing them fails in the database", async () => {
    const db = await database(config(false));
    const { draftSet } = await draft(db, 2806);
    await writeDraftResults(config(false), knexOver(db), draftSet, engine);
    // A line booked to an account that doesn't exist, which the foreign key refuses.
    const unbookable = {
      computePlan: (data: Parameters<typeof computePlan>[0]) => {
        const out = computePlan(data);
        const line = {
          cost_center_type: "organization",
          cost_center_id: null,
          account_id: randomUUID(),
          function: "program",
          amount_cents: 1,
          line_key: "x",
          line_name: "X",
          explanation: null,
        };
        return { ...out, lines: [...out.lines, line] };
      },
    };
    await expect(writeDraftResults(config(false), knexOver(db), draftSet, unbookable)).rejects.toThrow();
    expect(await count(db, "plan_results", draftSet)).toBe(0);
  });

  it("names the plan and the date each warning is about", async () => {
    const db = await database(config(false));
    const { draftSet, draft: plan, draftOffering, draftOperations, w } = await draft(db, 2807);
    await w.insert("plan_activities", {
      plan_id: plan,
      offering_id: draftOffering,
      date: "2807-06-06",
      kind: "practice",
    });
    await w.insert("plan_closed_dates", {
      plan_id: draftOperations,
      date: "2807-06-06",
      name: "Closed",
    });
    expect(await writeDraftResults(config(false), knexOver(db), draftSet, engine)).toBe(true);
    const { rows } = await db.query<Values>(
      `SELECT plan_id, to_char(date, 'YYYY-MM-DD') AS date, category, severity FROM plan_result_warnings
        WHERE financial_plan_id = $1 AND code = 'closed_date'`,
      [draftSet],
    );
    expect(rows).toEqual([{ plan_id: plan, date: "2807-06-06", category: "allocation", severity: "warning" }]);
  });

  it("leaves a frozen Financial Plan's results to its freeze", async () => {
    const db = await database(config(false));
    const { set } = await plans(db, 2803);
    expect(await writeDraftResults(config(false), knexOver(db), set, engine)).toBe(false);
    expect(await writeSetResults(config(false), knexOver(db), set, engine)).toBe(true);
    expect(await writeDraftResults(config(false), knexOver(db), set, engine)).toBe(false);
    expect(await writeSetResults(config(false), knexOver(db), set, engine)).toBe(false);
    expect(await count(db, "plan_results", set)).toBe(1);
  });

  it("finds the drafts a change to a plan's rows, its plan, or the catalog changes", async () => {
    const db = await database(config(false));
    const { draftSet, draft: plan, draftOffering, frozenOffering, frozen, product } = await draft(db, 2804);
    const other = await draft(db, 2805);
    const knex = knexOver(db);
    const changes = (collection: string, keys: string[]) => draftsChangedBy(config(false), knex, collection, keys);
    expect(await changes("plan_offerings", [draftOffering])).toEqual([draftSet]);
    // A frozen Financial Plan's results never change.
    expect(await changes("plan_offerings", [frozenOffering])).toEqual([]);
    expect(await changes("plans", [frozen])).toEqual([]);
    expect(await changes("plans", [plan])).toEqual([draftSet]);
    expect((await changes("products", [product])).sort()).toEqual(
      expect.arrayContaining([draftSet, other.draftSet].sort()),
    );
    expect(await changes("organizations", [randomUUID()])).toEqual(expect.arrayContaining([draftSet, other.draftSet]));
    expect(await changes("directus_users", [randomUUID()])).toEqual([]);
  });

  it("finds the drafts of a catalog offering's year, and any other that plans it, for a change to it or its session", async () => {
    const db = await database(config(false));
    const knex = knexOver(db);
    const changes = async (collection: string, keys: string[]) =>
      (await draftsChangedBy(config(false), knex, collection, keys)).sort();
    const same = await draft(db, 2806);
    const planning = await draft(db, 2807);
    const unrelated = await draft(db, 2808);
    const term = await same.w.insert("terms", {
      year: 2806,
      name: "Summer",
      starts_on: "2806-06-01",
      ends_on: "2806-08-31",
    });
    const session = await same.w.insert("sessions", { name: "Week 1", starts_on: "2806-07-05", ends_on: "2806-07-09" });
    const catalog = await same.w.insert("offerings", {
      product_id: planning.product,
      session_id: session,
      term_id: term,
    });
    // A draft whose year has no use for it.
    expect(await changes("offerings", [catalog])).toEqual([same.draftSet]);
    // Another year's draft that plans it anyway.
    expect(await same.w.update("plan_offerings", planning.draftOffering, { offering_id: catalog })).toBeUndefined();
    const both = [same.draftSet, planning.draftSet].sort();
    expect(await changes("offerings", [catalog])).toEqual(both);
    expect(await changes("sessions", [session])).toEqual(both);
    expect(both).not.toContain(unrelated.draftSet);
    // An offering in no term changes only the drafts that plan it, and a session with no offerings none.
    expect(await changes("offerings", [unrelated.catalog])).toEqual([unrelated.draftSet]);
    expect(await changes("sessions", [randomUUID()])).toEqual([]);
    expect(await changes("offerings", [])).toEqual([]);
  });
});

describe("saving a checkpoint of a draft", { timeout: 30_000 }, () => {
  const engine = { computePlan };
  const stamp = { note: "Before Summer staffing changes", user: randomUUID(), now: "2027-03-01T12:00:00.000Z" };

  /** A draft holding an Operations Plan and the program area's plan, and a checkpoint saved from it. */
  async function saved(db: PGlite, year: number) {
    const w = writer(db);
    const made = await plans(db, year);
    await w.insert("plans", { financial_plan_id: made.draftSet, kind: "operations" });
    expect(await w.update("plan_offerings", made.draftOffering, { target_enrollment: 4, price_cents: 100 })).toBe(
      undefined,
    );
    const checkpoint = (await saveCheckpoint(config(false), knexOver(db), made.draftSet, stamp, engine))!;
    expect(checkpoint).toEqual(expect.any(String));
    const [plan] = (
      await db.query<{ id: string }>(
        "SELECT p.id FROM plans p WHERE p.financial_plan_id = $1 AND p.kind = 'program_area'",
        [checkpoint],
      )
    ).rows as [{ id: string }];
    const [offering] = (await db.query<{ id: string }>("SELECT id FROM plan_offerings WHERE plan_id = $1", [plan.id]))
      .rows as [{ id: string }];
    return { ...made, w, checkpoint, checkpointPlan: plan.id, checkpointOffering: offering.id };
  }

  it("copies the draft, named as it is, with the note, who saved it and when, and its results", async () => {
    const db = await database(config(false));
    const { w, draftSet, checkpoint, checkpointOffering, organization } = await saved(db, 2901);
    expect(await w.read("financial_plans", checkpoint)).toMatchObject({
      organization_id: organization,
      fiscal_year: 2901,
      name: "Next",
      note: stamp.note,
      status: "checkpoint",
      parent_id: draftSet,
      user_created: stamp.user,
      date_created: new Date(stamp.now),
      effective_from: null,
    });
    expect(await w.read("plan_offerings", checkpointOffering)).toMatchObject({
      target_enrollment: 4,
      price_cents: 100,
    });
    const { rows } = await db.query<Values>("SELECT platform_version FROM plan_results WHERE financial_plan_id = $1", [
      checkpoint,
    ]);
    expect(rows).toEqual([{ platform_version: "1.0.0+engine.abc" }]);
  });

  it("leaves the draft as it was, to keep changing", async () => {
    const db = await database(config(false));
    const { w, draftSet, draftOffering, checkpointOffering } = await saved(db, 2902);
    expect(await w.read("financial_plans", draftSet)).toMatchObject({ status: "draft" });
    expect(await w.update("plan_offerings", draftOffering, { price_cents: 200 })).toBeUndefined();
    expect(await w.read("plan_offerings", checkpointOffering)).toMatchObject({ price_cents: 100 });
  });

  it("is saved only from a draft", async () => {
    const db = await database(config(false));
    const { set, checkpoint } = await saved(db, 2903);
    for (const id of [set, checkpoint, randomUUID()]) {
      expect(await saveCheckpoint(config(false), knexOver(db), id, stamp, engine)).toBeUndefined();
    }
  });

  it("can't be changed, apart from its name, its note, and whether it's archived", async () => {
    const db = await database(config(false));
    const { w, checkpoint } = await saved(db, 2904);
    expect(await w.update("financial_plans", checkpoint, { note: "Before the board meeting" })).toBeUndefined();
    expect(await w.update("financial_plans", checkpoint, { name: "Two coaches" })).toBeUndefined();
    for (const change of [
      { status: "draft" },
      { status: "frozen" },
      { effective_from: "2904-01-01" },
      { user_created: randomUUID() },
    ]) {
      expect(await w.update("financial_plans", checkpoint, change), JSON.stringify(change)).toEqual(
        refusal(CHECKPOINT_STAYS),
      );
    }
    expect(await w.remove("financial_plans", checkpoint)).toEqual(refusal(CHECKPOINT_STAYS));
    expect(await w.update("financial_plans", checkpoint, { archived_at: "2027-04-01T00:00:00Z" })).toBeUndefined();
  });

  it("can't have its plans, their rows, or its results changed, nor an actual written back", async () => {
    const db = await database(config(false));
    const { w, area, checkpoint, checkpointPlan, checkpointOffering } = await saved(db, 2905);
    expect(
      await w.refusedInsert("plans", { financial_plan_id: checkpoint, kind: "program_area", program_area_id: area }),
    ).toEqual(refusal(CHECKPOINT_STAYS));
    expect(await w.remove("plans", checkpointPlan)).toEqual(refusal(CHECKPOINT_STAYS));
    expect(await w.update("plan_offerings", checkpointOffering, { price_cents: 1 })).toEqual(refusal(CHECKPOINT_STAYS));
    expect(await w.update("plan_offerings", checkpointOffering, { offering_id: null })).toEqual(
      refusal(CHECKPOINT_STAYS),
    );
    expect(await w.remove("plan_offerings", checkpointOffering)).toEqual(refusal(CHECKPOINT_STAYS));
    const cleared = await db
      .transaction(async (tx) => {
        await tx.exec("SET LOCAL cyc.writing_results = 'on'");
        await tx.query("DELETE FROM plan_results WHERE financial_plan_id = $1", [checkpoint]);
      })
      .catch((error: unknown) => error);
    expect(cleared).toEqual(refusal(RESULTS_BY_HOOK));
  });

  it("is never worked out again", async () => {
    const db = await database(config(false));
    const { checkpoint } = await saved(db, 2906);
    expect(await writeDraftResults(config(false), knexOver(db), checkpoint, engine)).toBe(false);
    const marked: string[] = [];
    await markStale(frozenPlansConfig(schemas, false, "2.0.0+engine.new"), knexOver(db), {
      mark: (ids: string[]) => void marked.push(...ids),
    });
    expect(marked).not.toContain(checkpoint);
  });

  it("is made only by the hook, never by changing a draft's status", async () => {
    const db = await database(config(false));
    const { w, draftSet, set } = await saved(db, 2907);
    expect(await w.update("financial_plans", draftSet, { status: "checkpoint" })).toEqual(refusal(CHECKPOINT_SAVED));
    expect(await w.update("financial_plans", set, { status: "checkpoint" })).toEqual(refusal(SET_STAYS));
  });

  it("keeps its draft from being deleted", async () => {
    const db = await database(config(false));
    const { w, draftSet } = await saved(db, 2908);
    expect(await w.remove("financial_plans", draftSet)).toEqual(refusal(HAS_CHECKPOINTS));
    expect(await w.update("financial_plans", draftSet, { archived_at: "2027-04-01T00:00:00Z" })).toBeUndefined();
  });

  it("starts a new draft that copies it", async () => {
    const db = await database(config(false));
    const { w, organization, checkpoint } = await saved(db, 2909);
    const restored = await w.insert("financial_plans", {
      organization_id: organization,
      fiscal_year: 2909,
      name: "Next, from its checkpoint",
      status: "draft",
      parent_id: checkpoint,
    });
    expect(await copyParent(config(false), knexOver(db), restored)).toBe(true);
    const { rows } = await db.query<Values>(
      `SELECT o.price_cents FROM plan_offerings o JOIN plans p ON p.id = o.plan_id WHERE p.financial_plan_id = $1`,
      [restored],
    );
    expect(rows).toEqual([{ price_cents: 100 }]);
  });
});

describe("who holds a policy", { timeout: 30_000 }, () => {
  it("counts one given to the user or to their role, by its name", async () => {
    const db = await PGlite.create();
    await db.exec(`
      CREATE TABLE directus_policies (id uuid PRIMARY KEY, name varchar NOT NULL);
      CREATE TABLE directus_users (id uuid PRIMARY KEY, role uuid);
      CREATE TABLE directus_access (id uuid PRIMARY KEY, policy uuid NOT NULL, "user" uuid, role uuid);
      INSERT INTO directus_policies VALUES ('${ids.policy}', 'Catalog Writer'), ('${ids.other}', 'Plan Admin');
      INSERT INTO directus_users VALUES ('${ids.direct}', NULL), ('${ids.byRole}', '${ids.role}'), ('${ids.none}', NULL);
      INSERT INTO directus_access VALUES (gen_random_uuid(), '${ids.policy}', '${ids.direct}', NULL),
        (gen_random_uuid(), '${ids.policy}', NULL, '${ids.role}'), (gen_random_uuid(), '${ids.other}', '${ids.none}', NULL);
    `);
    let n = 0;
    const query = async (sql: string, bindings: unknown[]) =>
      (
        await db.query<Record<string, unknown>>(
          sql.replace(/\?/g, () => `$${++n}`),
          bindings,
        )
      ).rows;
    const holds = async (user: string | null) => {
      n = 0;
      return holdsPolicy(query, user, "Catalog Writer");
    };
    expect(await holds(ids.direct)).toBe(true);
    expect(await holds(ids.byRole)).toBe(true);
    expect(await holds(ids.none)).toBe(false);
    expect(await holds(null)).toBe(false);
  });
});

const ids = {
  policy: randomUUID(),
  other: randomUUID(),
  role: randomUUID(),
  direct: randomUUID(),
  byRole: randomUUID(),
  none: randomUUID(),
};
