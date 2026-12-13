import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  databaseError,
  draftQueue,
  engineWorker,
  guard,
  ONE_PER_AREA,
  PLAN_STAYS,
  PLANS_FIXED,
  REFUSED,
  RESULTS_BY_HOOK,
  SET_STAYS,
  ACTUAL_DATES,
  CHECKPOINT_SAVED,
  CHECKPOINT_STAYS,
  checkpointNote,
  HAS_CHECKPOINTS,
  ACTUAL_PRODUCT,
  ACTUAL_TERM,
  NOT_PLAN_WRITER,
  WRITE_BACK_ADMIN,
  type FinancialPlan,
  type Lookup,
  type Plan,
  type Write,
} from "../stacks/backend/frozen-plans.cjs";

// Each Financial Plan is named for its status.
const sets: Record<string, FinancialPlan> = {
  draft: { id: "draft", status: "draft", fiscal_year: 2027 },
  frozen: { id: "frozen", status: "frozen", fiscal_year: 2027 },
  archived: { id: "archived", status: "frozen", archived_at: "2027-01-01T00:00:00.000Z" },
  checkpoint: { id: "checkpoint", status: "checkpoint", fiscal_year: 2027 },
  // A draft with a checkpoint saved from it.
  saved: { id: "saved", status: "draft", fiscal_year: 2027 },
};
// Each plan is named for its kind and the status of the Financial Plan it's in.
const plans: Record<string, Plan> = {
  area: { id: "area", financial_plan_id: "draft", kind: "program_area", program_area_id: "summer" },
  operations: { id: "operations", financial_plan_id: "draft", kind: "operations", program_area_id: null },
  draft: { id: "draft", financial_plan_id: "draft", kind: "operations", program_area_id: null },
  frozen: { id: "frozen", financial_plan_id: "frozen", kind: "operations", program_area_id: null },
  checkpoint: { id: "checkpoint", financial_plan_id: "checkpoint", kind: "operations", program_area_id: null },
};
const config = {
  rows: ["plan_offerings", "plan_sessions", "plan_terms"],
  results: ["plan_result_lines"],
  links: {},
  deletable: false,
  platformVersion: "1.5.0+engine.abc",
  decimals: {},
};

// Each offering is named for the plan it belongs to. Every planned offering is Guppies, and every planned session
// Week 1; the catalog's are named for what they are.
const actuals: Record<string, Record<string, unknown>> = {
  actual: { product_id: "guppies", starts_on: "2027-06-21", ends_on: "2027-06-25" },
  opti: { product_id: "opti" },
  "week-2": { starts_on: "2027-06-28", ends_on: "2027-07-02" },
  // Every plan term is 2027's Fall.
  "2027-fall": { year: 2027, name: "Fall" },
  "2028-fall": { year: 2028, name: "Fall" },
  "2027-spring": { year: 2027, name: "Spring" },
  "2027": { year: 2027, name: null },
};
function lookup(deletesFrozen = false, policies = ["Plan Writer", "Plan Admin"]): Lookup {
  return {
    planIds: async (_, keys) => keys,
    plans: async (ids) => ids.map((id) => plans[id]!).filter(Boolean),
    sets: async (ids) => ids.map((id) => sets[id]!).filter(Boolean),
    checkpointsOf: async (ids) => (ids.includes("saved") ? [{ id: "checkpoint" }] : []),
    deletesFrozen: async () => deletesFrozen,
    holds: async (_, name) => policies.includes(name),
    rows: async (collection, keys) =>
      keys.map(() =>
        collection === "plan_terms"
          ? { name: "Fall", fiscal_year: 2027 }
          : { product_id: "guppies", starts_on: "2027-06-21", ends_on: "2027-06-25" },
      ),
    actual: async (_, id) => actuals[id],
  };
}

const now = "2027-01-01T00:00:00.000Z";
const check = (write: Omit<Write, "now">, deletesFrozen = false, policies?: string[]) =>
  guard({ user: "planner", ...write, now }, config, lookup(deletesFrozen, policies));

describe("the frozen-plans hook", () => {
  describe("a Financial Plan's results", () => {
    it("can't be written through the API", async () => {
      for (const event of ["create", "update", "delete"] as const) {
        await expect(
          check({ collection: "plan_result_lines", event, payload: { financial_plan_id: "frozen" }, keys: ["frozen"] }),
        ).rejects.toThrow(RESULTS_BY_HOOK);
      }
    });

    it("can be deleted only where the CI stack's tests clean up", async () => {
      await expect(
        check({ collection: "plan_result_lines", event: "delete", payload: ["frozen"], keys: ["frozen"] }, true),
      ).resolves.toEqual(["frozen"]);
    });
  });

  describe("a new Financial Plan", () => {
    it("starts as a draft, and can't be stamped by hand", async () => {
      await expect(
        check({ collection: "financial_plans", event: "create", payload: { name: "Budget", frozen_by: "someone" } }),
      ).resolves.toEqual({ name: "Budget" });
      await expect(
        check({ collection: "financial_plans", event: "create", payload: { name: "Budget", status: "frozen" } }),
      ).rejects.toThrow(/starts as a draft/);
    });

    it("starts from any year's, for anyone who may start one, since a copy makes no catalog rows", async () => {
      const nextYear = {
        collection: "financial_plans",
        event: "create",
        payload: { fiscal_year: 2027, parent_id: "frozen" },
      } as const;
      await expect(check(nextYear)).resolves.toEqual(nextYear.payload);
    });
  });

  describe("a draft Financial Plan", () => {
    it("is frozen, stamped with who froze it and when", async () => {
      const payload = { status: "frozen", frozen_by: "someone-else" };
      await expect(
        check({ collection: "financial_plans", event: "update", payload, keys: ["draft"] }),
      ).resolves.toEqual({
        status: "frozen",
        frozen_by: "planner",
        frozen_at: now,
      });
    });

    it("can have its plans added, changed, and taken out", async () => {
      await expect(
        check({ collection: "plans", event: "create", payload: { financial_plan_id: "draft", kind: "operations" } }),
      ).resolves.toBeDefined();
      await expect(
        check({ collection: "plans", event: "update", payload: { notes: ["Mondays"] }, keys: ["area"] }),
      ).resolves.toEqual({ notes: ["Mondays"] });
      await expect(check({ collection: "plans", event: "delete", payload: ["area"], keys: ["area"] })).resolves.toEqual(
        ["area"],
      );
    });

    it("can be deleted", async () => {
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["draft"], keys: ["draft"] }),
      ).resolves.toEqual(["draft"]);
    });
  });

  describe("archiving a Financial Plan", () => {
    it("takes a draft or a frozen one, and brings it back", async () => {
      for (const key of ["draft", "frozen"]) {
        for (const archived_at of [now, null]) {
          await expect(
            check({ collection: "financial_plans", event: "update", payload: { archived_at }, keys: [key] }),
          ).resolves.toEqual({ archived_at });
        }
      }
    });

    it("leaves the plan in force, and dates, to the database's triggers", async () => {
      await expect(
        check({
          collection: "financial_plans",
          event: "update",
          payload: { effective_from: "2026-09-01", archived_at: null },
          keys: ["archived"],
        }),
      ).resolves.toEqual({ effective_from: "2026-09-01", archived_at: null });
    });
  });

  describe("a frozen Financial Plan", () => {
    it("can't be changed, apart from its name, its note, its date, and whether it's archived", async () => {
      for (const payload of [
        { fiscal_year: 2028 },
        { status: "draft", note: "Corrected" },
        { note: "Adopted", fiscal_year: 2028 },
      ]) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload, keys: ["frozen"] }),
        ).rejects.toThrow(SET_STAYS);
      }
      for (const payload of [
        { note: "Reviewed with the board" },
        { name: "Board budget" },
        { status: "frozen", effective_from: "2026-09-01" },
      ]) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload, keys: ["frozen"] }),
        ).resolves.toEqual(payload);
      }
    });

    it("turns back into a draft, unstamped, when its status alone changes", async () => {
      await expect(
        check({ collection: "financial_plans", event: "update", payload: { status: "draft" }, keys: ["frozen"] }),
      ).resolves.toEqual({ status: "draft", frozen_by: null, frozen_at: null });
      await expect(
        check({
          collection: "financial_plans",
          event: "update",
          payload: { status: "draft" },
          keys: ["frozen", "archived"],
        }),
      ).resolves.toEqual({ status: "draft", frozen_by: null, frozen_at: null });
      for (const [payload, keys] of [
        [{ status: "draft" }, ["frozen", "draft"]],
        [{ status: "draft", plans: [{ id: "frozen", notes: ["Changed."] }] }, ["frozen"]],
      ] as const) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload, keys: [...keys] }),
          JSON.stringify(payload),
        ).rejects.toThrow(SET_STAYS);
      }
    });

    it("can't be deleted, but where the CI stack's tests clean up", async () => {
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["frozen"], keys: ["frozen"] }),
      ).rejects.toThrow(SET_STAYS);
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["frozen"], keys: ["frozen"] }, true),
      ).resolves.toEqual(["frozen"]);
    });

    it("can't have its plans added, changed, or taken out", async () => {
      await expect(
        check({ collection: "plans", event: "create", payload: { financial_plan_id: "frozen", kind: "operations" } }),
      ).rejects.toThrow(PLANS_FIXED);
      await expect(
        check({ collection: "plans", event: "update", payload: { notes: [] }, keys: ["frozen"] }),
      ).rejects.toThrow(PLANS_FIXED);
      await expect(
        check({ collection: "plans", event: "delete", payload: ["frozen"], keys: ["frozen"] }),
      ).rejects.toThrow(PLANS_FIXED);
      await expect(
        check({ collection: "plans", event: "delete", payload: ["frozen"], keys: ["frozen"] }, true),
      ).resolves.toEqual(["frozen"]);
    });

    it("refuses with a 403 the Data Studio shows as it is", async () => {
      const error = await check({ collection: "plans", event: "update", payload: {}, keys: ["frozen"] }).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ name: "DirectusError", code: "FORBIDDEN", status: 403 });
    });
  });

  describe("a checkpoint", () => {
    it("can't be changed, apart from its name, its note, and whether it's archived", async () => {
      for (const payload of [
        { fiscal_year: 2028 },
        { status: "draft" },
        { status: "frozen" },
        { effective_from: "2026-09-01" },
        { note: "Before", parent_id: "frozen" },
      ]) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload, keys: ["checkpoint"] }),
          JSON.stringify(payload),
        ).rejects.toThrow(CHECKPOINT_STAYS);
      }
      for (const payload of [
        { note: "Before Summer staffing changes" },
        { name: "Two coaches" },
        { archived_at: now },
      ]) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload, keys: ["checkpoint"] }),
        ).resolves.toEqual(payload);
      }
    });

    it("is never made by changing a status", async () => {
      for (const key of ["draft", "frozen"]) {
        await expect(
          check({ collection: "financial_plans", event: "update", payload: { status: "checkpoint" }, keys: [key] }),
        ).rejects.toThrow(key === "draft" ? CHECKPOINT_SAVED : SET_STAYS);
      }
      await expect(
        check({ collection: "financial_plans", event: "create", payload: { status: "checkpoint" } }),
      ).rejects.toThrow(/starts as a draft/);
    });

    it("can't be deleted, but where the CI stack's tests clean up", async () => {
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["checkpoint"], keys: ["checkpoint"] }),
      ).rejects.toThrow(CHECKPOINT_STAYS);
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["checkpoint"], keys: ["checkpoint"] }, true),
      ).resolves.toEqual(["checkpoint"]);
    });

    it("keeps its draft from being deleted", async () => {
      await expect(
        check({ collection: "financial_plans", event: "delete", payload: ["saved"], keys: ["saved"] }),
      ).rejects.toThrow(HAS_CHECKPOINTS);
    });

    it("can't have its plans or their rows changed, nor an actual written back", async () => {
      await expect(
        check({
          collection: "plans",
          event: "create",
          payload: { financial_plan_id: "checkpoint", kind: "operations" },
        }),
      ).rejects.toThrow(CHECKPOINT_STAYS);
      await expect(
        check({ collection: "plans", event: "update", payload: { notes: [] }, keys: ["checkpoint"] }),
      ).rejects.toThrow(CHECKPOINT_STAYS);
      for (const payload of [{ name: "Changed" }, { offering_id: "actual" }]) {
        await expect(
          check({ collection: "plan_offerings", event: "update", payload, keys: ["checkpoint"] }),
        ).rejects.toThrow(CHECKPOINT_STAYS);
      }
    });

    it("has a note of one line, up to 280 characters", () => {
      expect(checkpointNote("  Before Summer staffing changes ")).toBe("Before Summer staffing changes");
      for (const note of [undefined, 3, "", "   ", "a".repeat(281), "Before\nafter"]) {
        expect(checkpointNote(note), JSON.stringify(note)).toBeUndefined();
      }
    });
  });

  describe("making a Financial Plan active from a date", () => {
    it("takes a draft or a frozen one", async () => {
      for (const key of ["draft", "frozen"]) {
        const payload = { effective_from: "2026-07-01" };
        await expect(check({ collection: "financial_plans", event: "update", payload, keys: [key] })).resolves.toEqual(
          payload,
        );
      }
    });
  });

  describe("a frozen plan's rows", () => {
    it("can't be added, changed, or deleted", async () => {
      const writes: Omit<Write, "now">[] = [
        { collection: "plan_offerings", event: "create", payload: { plan_id: "frozen", name: "Copied" } },
        { collection: "plan_offerings", event: "create", payload: { plan_id: { id: "frozen" } } },
        { collection: "plan_offerings", event: "update", payload: { name: "Changed" }, keys: ["frozen"] },
        { collection: "plan_offerings", event: "delete", payload: ["frozen"], keys: ["frozen"] },
      ];
      for (const write of writes) {
        await expect(check(write), `${write.event}`).rejects.toThrow(REFUSED);
      }
    });

    it("can be deleted only by the user the CI stack lets clean up", async () => {
      await expect(
        check({ collection: "plan_offerings", event: "delete", payload: ["frozen"], keys: ["frozen"] }, true),
      ).resolves.toEqual(["frozen"]);
    });

    it("let only the actual a row became be written back", async () => {
      const offering = { collection: "plan_offerings", event: "update" as const, keys: ["frozen"] };
      await expect(check({ ...offering, payload: { offering_id: "actual" } })).resolves.toEqual({
        offering_id: "actual",
      });
      await expect(check({ ...offering, payload: { offering_id: "actual", capacity: 3 } })).rejects.toThrow(REFUSED);
      const session = { collection: "plan_sessions", event: "update" as const, keys: ["frozen"] };
      await expect(check({ ...session, payload: { session_id: "actual" } })).resolves.toEqual({ session_id: "actual" });
      await expect(check({ ...session, payload: { name: "Week 9" } })).rejects.toThrow(REFUSED);
    });

    it("let only a Plan Admin, or an admin, write the actual back", async () => {
      const offering = { collection: "plan_offerings", event: "update" as const, keys: ["frozen"] };
      await expect(check({ ...offering, payload: { offering_id: "actual" } }, false, ["Plan Writer"])).rejects.toThrow(
        WRITE_BACK_ADMIN,
      );
      await expect(check({ ...offering, payload: { offering_id: "actual" }, admin: true }, false, [])).resolves.toEqual(
        {
          offering_id: "actual",
        },
      );
    });

    it("can't take a draft's row moved into them", async () => {
      await expect(
        check({ collection: "plan_offerings", event: "update", payload: { plan_id: "frozen" }, keys: ["draft"] }),
      ).rejects.toThrow(REFUSED);
    });
  });

  describe("a planned row's actual", () => {
    it("is a catalog offering of the planned offering's program", async () => {
      const write = { collection: "plan_offerings", event: "update" as const, keys: ["area"] };
      await expect(check({ ...write, payload: { offering_id: "opti" } })).rejects.toThrow(ACTUAL_PRODUCT);
      await expect(
        check({
          ...write,
          event: "create",
          keys: [],
          payload: { plan_id: "area", product_id: "opti", offering_id: "opti" },
        }),
      ).resolves.toMatchObject({ offering_id: "opti" });
    });

    it("is a catalog session whose dates overlap the planned session's", async () => {
      const write = { collection: "plan_sessions", event: "update" as const, keys: ["area"] };
      await expect(check({ ...write, payload: { session_id: "week-2" } })).rejects.toThrow(ACTUAL_DATES);
      await expect(check({ ...write, payload: { session_id: "actual" } })).resolves.toEqual({ session_id: "actual" });
    });

    it("is the catalog term with the plan term's year and name", async () => {
      const write = { collection: "plan_terms", event: "update" as const, keys: ["frozen"] };
      for (const other of ["2028-fall", "2027-spring", "2027"]) {
        await expect(check({ ...write, payload: { term_id: other } }), other).rejects.toThrow(ACTUAL_TERM);
      }
      await expect(check({ ...write, payload: { term_id: "2027-fall" } })).resolves.toEqual({ term_id: "2027-fall" });
    });

    it("is checked on a new plan term too, where no name and an empty one are the same", async () => {
      const write = { collection: "plan_terms", event: "create" as const, keys: [] };
      await expect(
        check({ ...write, payload: { plan_id: "draft", name: "Spring", term_id: "2027-fall" } }),
      ).rejects.toThrow(ACTUAL_TERM);
      await expect(
        check({ ...write, payload: { plan_id: "draft", name: "", term_id: "2027" } }),
      ).resolves.toMatchObject({ term_id: "2027" });
    });

    it("is all a Plan Admin who isn't a Plan Writer can change in a Program Plan", async () => {
      const write = { collection: "plan_offerings", event: "update" as const, keys: ["area"] };
      await expect(check({ ...write, payload: { offering_id: "actual" } }, false, ["Plan Admin"])).resolves.toEqual({
        offering_id: "actual",
      });
      await expect(check({ ...write, payload: { capacity: 3 } }, false, ["Plan Admin"])).rejects.toThrow(
        NOT_PLAN_WRITER,
      );
      await expect(
        check({ ...write, keys: ["operations"], payload: { capacity: 3 } }, false, ["Plan Admin"]),
      ).resolves.toEqual({ capacity: 3 });
    });
  });

  describe("a draft plan's rows", () => {
    it("can be added, changed, and deleted", async () => {
      for (const event of ["update", "delete"] as const) {
        await expect(
          check({ collection: "plan_offerings", event, payload: { name: "Changed" }, keys: ["draft"] }),
        ).resolves.toBeDefined();
      }
      await expect(
        check({ collection: "plan_offerings", event: "create", payload: { plan_id: "draft" } }),
      ).resolves.toEqual({ plan_id: "draft" });
    });
  });

  describe("a plan", () => {
    const message = "A program area's plan names its program area, and an Operations Plan names none.";
    const create = (payload: Record<string, unknown>) =>
      check({ collection: "plans", event: "create", payload: { financial_plan_id: "draft", ...payload } });

    it("for a program area names it, and an Operations Plan names none", async () => {
      for (const payload of [{ kind: "program_area" }, { kind: "program_area", program_area_id: null }]) {
        await expect(create(payload)).rejects.toThrow(message);
      }
      await expect(create({ kind: "operations", program_area_id: "summer" })).rejects.toThrow(message);
      for (const payload of [{ kind: "program_area", program_area_id: "summer" }, { kind: "operations" }]) {
        await expect(create(payload)).resolves.toEqual({ financial_plan_id: "draft", ...payload });
      }
    });

    it("keeps that rule when it changes", async () => {
      const update = (payload: Record<string, unknown>, keys: string[]) =>
        check({ collection: "plans", event: "update", payload, keys });
      await expect(update({ program_area_id: null }, ["area"])).rejects.toThrow(message);
      await expect(update({ kind: "operations" }, ["area"])).rejects.toThrow(message);
      await expect(update({ program_area_id: "summer" }, ["operations"])).rejects.toThrow(message);
      await expect(update({ kind: "operations", program_area_id: null }, ["area"])).resolves.toBeDefined();
      await expect(update({ notes: null }, ["area", "operations"])).resolves.toEqual({ notes: null });
    });

    it("can't move to another Financial Plan", async () => {
      await expect(
        check({ collection: "plans", event: "update", payload: { financial_plan_id: "archived" }, keys: ["area"] }),
      ).rejects.toThrow(PLAN_STAYS);
      await expect(
        check({ collection: "plans", event: "update", payload: { financial_plan_id: "draft" }, keys: ["area"] }),
      ).resolves.toBeDefined();
    });
  });

  it("leaves other collections alone", async () => {
    await expect(
      check({ collection: "people", event: "delete", payload: ["frozen"], keys: ["frozen"] }),
    ).resolves.toEqual(["frozen"]);
  });
});

describe("a database error", () => {
  // knex puts the statement ahead of the trigger's message.
  const raised = (message: string) =>
    Object.assign(new Error(`update "plans" set "notes" = $1 - ${message}`), { code: "CY001" });

  it("from a trigger's refusal, reads as the hook's own refusal", () => {
    expect(databaseError(raised(REFUSED))).toMatchObject({ name: "DirectusError", status: 403, message: REFUSED });
    expect(databaseError(raised("A plan row can only link to rows in its own Financial Plan."))).toMatchObject({
      status: 400,
      message: "A plan row can only link to rows in its own Financial Plan.",
    });
  });

  it("adds what the trigger found, such as which program area", () => {
    const error = Object.assign(raised(ONE_PER_AREA), { detail: "It already has Summer." });
    expect(databaseError(error)).toMatchObject({ status: 400, message: `${ONE_PER_AREA} It already has Summer.` });
  });

  it("from a unique column of plans, stays as it is", () => {
    const duplicate = { code: "RECORD_NOT_UNIQUE", extensions: { collection: "plans", field: "id" } };
    expect(databaseError(duplicate)).toBe(duplicate);
  });

  it("from anything else, stays as it is", () => {
    const other = Object.assign(new Error("deadlock detected"), { code: "40P01" });
    expect(databaseError(other)).toBe(other);
  });
});

describe("the queue of drafts to work out", () => {
  const queue = () => {
    const runs: string[] = [];
    let release = () => {};
    const run = async (id: string) => {
      runs.push(id);
      if (id === "slow") await new Promise<void>((resolve) => (release = resolve));
    };
    return { runs, release: () => release(), drafts: draftQueue(run, 1000, 10_000) };
  };

  it("works out a draft once writes to it stop, however many there were", async () => {
    vi.useFakeTimers();
    try {
      const { runs, drafts } = queue();
      for (let i = 0; i < 200; i++) {
        drafts.mark(["a"]);
        await vi.advanceTimersByTimeAsync(10);
      }
      drafts.mark(["b", "a"]);
      expect(runs).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs.sort()).toEqual(["a", "b"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("works out a draft that keeps changing after the longest wait, without holding back the others", async () => {
    vi.useFakeTimers();
    try {
      const { runs, drafts } = queue();
      drafts.mark(["quiet"]);
      for (let i = 0; i < 19; i++) {
        drafts.mark(["busy"]);
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(runs).toEqual(["quiet"]);
      drafts.mark(["busy"]);
      await vi.advanceTimersByTimeAsync(500);
      expect(runs).toEqual(["quiet", "busy"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits by a mark's own timing, such as a catalog write's", async () => {
    vi.useFakeTimers();
    try {
      const { runs, drafts } = queue();
      const catalog = { delayMs: 30_000, maxWaitMs: 120_000 };
      drafts.mark(["a"], catalog);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(runs).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toEqual(["a"]);
      for (let i = 0; i < 5; i++) {
        drafts.mark(["b"], catalog);
        await vi.advanceTimersByTimeAsync(20_000);
      }
      expect(runs).toEqual(["a"]);
      drafts.mark(["b"], catalog);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(runs).toEqual(["a", "b"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a draft's shorter wait when a slower mark comes after it", async () => {
    vi.useFakeTimers();
    try {
      const { runs, drafts } = queue();
      drafts.mark(["a"]);
      drafts.mark(["a"], { delayMs: 30_000, maxWaitMs: 120_000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toEqual(["a"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("works one out once more if it changes while it's being worked out, and one at a time", async () => {
    vi.useFakeTimers();
    try {
      const { runs, drafts, release } = queue();
      drafts.mark(["slow"]);
      await vi.advanceTimersByTimeAsync(1000);
      drafts.mark(["slow", "other"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toEqual(["slow"]);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(runs).toEqual(["slow", "slow"]);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(runs).toEqual(["slow", "slow", "other"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the engine's worker", () => {
  const engineAt = (source: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine-"));
    const file = path.join(dir, "planning-index.mjs");
    fs.writeFileSync(file, source);
    return url.pathToFileURL(file).href;
  };

  it("answers with what the engine works out", async () => {
    const engine = engineWorker(engineAt("export const computePlan = (data) => ({ doubled: data.n * 2 });"));
    expect(await Promise.all([engine.computePlan({ n: 2 }), engine.computePlan({ n: 5 })])).toEqual([
      { doubled: 4 },
      { doubled: 10 },
    ]);
  });

  it("fails with the engine's error, and keeps working", async () => {
    const engine = engineWorker(
      engineAt(
        'export const computePlan = (data) => { if (data.bad) throw new RangeError("no plans"); return "ok"; };',
      ),
    );
    await expect(engine.computePlan({ bad: true })).rejects.toMatchObject({ name: "RangeError", message: "no plans" });
    expect(await engine.computePlan({})).toBe("ok");
  });

  it("starts again after its worker stops", async () => {
    const engine = engineWorker(
      engineAt("export const computePlan = (data) => { if (data.exit) process.exit(3); return 'back'; };"),
    );
    await expect(engine.computePlan({ exit: true })).rejects.toThrow(/stopped with code 3/);
    expect(await engine.computePlan({})).toBe("back");
  });
});
