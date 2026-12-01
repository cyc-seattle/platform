import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { catalogDifference, type CatalogDifference } from "../../src/planning/index.ts";
import { cents, PnlPlan } from "./pnl.ts";
import { describeAccessFeature, onEachScenario, Step } from "./steps/index.ts";
import { admin, adminCreate, type Item, key, PLAN_YEAR, type Row } from "./steps/rows.ts";

// The plan-to-catalog sync's difference (cyc-seattle/platform#395), from the rows a scenario makes in Directus.

let p = new PnlPlan();
let offering: Item | undefined;
let others: string[] = [];
/** The plan offerings a scenario plans with no catalog offering yet, and the planned sessions they're in. */
let unmade: Item[] = [];
let planSessions: Item[] = [];
/** The scenario's plan term, named with a key so no other scenario's catalog term has its year and name. */
let planTerm: string | undefined;
let difference: CatalogDifference | undefined;
onEachScenario(() => {
  planTerm = undefined;
  p = new PnlPlan();
  offering = undefined;
  others = [];
  unmade = [];
  planSessions = [];
  difference = undefined;
});

const day = (monthDay: string) => `${PLAN_YEAR}-${monthDay}`;
const june = (date: number) => day(`06-${String(date).padStart(2, "0")}`);

const august = (date: number) => day(`08-${String(date).padStart(2, "0")}`);

const read = async (collection: string, filter: object, fields = "*"): Promise<Row[]> =>
  (await admin()).ok(
    "GET",
    `/items/${collection}?limit=-1&fields=${fields}&filter=${encodeURIComponent(JSON.stringify(filter))}`,
  );

async function planned(price: number): Promise<Item> {
  const area = await p.area();
  offering = await p.offering(p.areaPlan(area), await p.product("program", area), price, 10, 0, {
    starts_on: day("06-01"),
    ends_on: day("06-30"),
  });
  return offering;
}

async function practices(dates: string[], times: [string | null, string | null] = ["09:00", "12:00"]) {
  for (const date of dates) {
    await adminCreate("plan_activities", {
      id: randomUUID(),
      plan_id: offering!["plan_id"],
      offering_id: offering!["id"],
      date,
      start_time: times[0],
      end_time: times[1],
      kind: "practice",
      uses_boats: false,
    });
  }
}

/** An offering in a new Program Plan, in its own planned session `name`, with no catalog offering yet. */
async function inNewSession(name: string, starts: string, ends: string, extra: Row = {}): Promise<void> {
  const area = await p.area();
  const plan = p.areaPlan(area);
  const session = await adminCreate("plan_sessions", {
    id: randomUUID(),
    plan_id: plan,
    name,
    starts_on: starts,
    ends_on: ends,
  });
  planSessions.push(session);
  unmade.push(
    await adminCreate("plan_offerings", {
      id: randomUUID(),
      plan_id: plan,
      product_id: await p.product("program", area),
      plan_session_id: session.id,
      capacity: 12,
      price_cents: 39_500,
      ...extra,
    }),
  );
}

const fall = (term: Row = {}) =>
  p.operationsRow("plan_terms", {
    name: `Fall ${key("term")}`,
    starts_on: day("09-01"),
    ends_on: day("11-30"),
    ...term,
  });
const november = (date: number) => day(`11-${String(date).padStart(2, "0")}`);

Step(
  "a frozen Financial Plan whose Operations Plan has a new term, Fall, from September 1 to November 30",
  async () => {
    planTerm = await fall();
  },
);
Step("an offering in Fall, in a new session", async () => {
  await inNewSession(`Week ${key("week")}`, day("09-07"), day("09-11"), { term_id: planTerm });
  await p.frozenSet();
});
Step("a frozen Financial Plan whose Operations Plan has a term, Fall, from September 1 to November 30", async () => {
  const name = `Fall ${key("term")}`;
  const catalog = await adminCreate("terms", {
    id: randomUUID(),
    year: PLAN_YEAR,
    name,
    starts_on: day("09-01"),
    ends_on: day("11-30"),
  });
  planTerm = await fall({ name, term_id: catalog.id });
  await planned(39_500);
  await p.frozenSet();
});
Step("its catalog term ends on November {int}", async (_, date: number) => {
  const [term] = await read("plan_terms", { id: { _eq: planTerm } });
  await (await admin()).ok("PATCH", `/items/terms/${term!["term_id"]}`, { ends_on: november(date) });
});

Step(
  "a frozen Financial Plan with an offering in a new session, Week {int}, from August {int} to August {int}",
  async (_, week: number, from: number, to: number) => {
    await inNewSession(`Week ${week}`, august(from), august(to));
  },
);
Step("another Program Plan has an offering in its own Week {int}, on the same days", async (_, week: number) => {
  await inNewSession(`Week ${week}`, planSessions[0]!["starts_on"] as string, planSessions[0]!["ends_on"] as string);
  await p.frozenSet();
});
Step(
  "a frozen Financial Plan with an offering in Week {int}, from June {int} to June {int}",
  async (_, week: number, from: number, to: number) => {
    const area = await p.area();
    const plan = p.areaPlan(area);
    const product = await p.product("program", area);
    const name = `Week ${week}`;
    const actual = await adminCreate("sessions", { name, starts_on: june(from), ends_on: june(to) });
    const catalog = await adminCreate("offerings", { id: randomUUID(), product_id: product, session_id: actual.id });
    const session = await adminCreate("plan_sessions", {
      id: randomUUID(),
      plan_id: plan,
      name,
      starts_on: june(from),
      ends_on: june(to),
      session_id: actual.id,
    });
    planSessions.push(session);
    offering = await adminCreate("plan_offerings", {
      id: randomUUID(),
      plan_id: plan,
      offering_id: catalog.id,
      product_id: product,
      plan_session_id: session.id,
    });
    await p.frozenSet();
  },
);
Step("its catalog session ends on June {int}", async (_, date: number) => {
  await (await admin()).ok("PATCH", `/items/sessions/${planSessions[0]!["session_id"]}`, { ends_on: june(date) });
});

Step(
  "a Financial Plan that plans an offering with practices on June {int} and June {int}",
  async (_, d1: number, d2: number) => {
    await planned(39_500);
    await practices([june(d1), june(d2)]);
  },
);
/** Puts the plan's practice on `only`, or all its practices, in a new block, Doublehanded practice, on `date`. */
async function planBlock(date: number, only?: number) {
  const block = await adminCreate("plan_activity_blocks", {
    id: randomUUID(),
    plan_id: offering!["plan_id"],
    date: june(date),
    name: "Doublehanded practice",
  });
  const ours = await read("plan_activities", {
    offering_id: { _eq: offering!["id"] },
    ...(only !== undefined && { date: { _eq: june(only) } }),
  });
  for (const a of ours) await (await admin()).ok("PATCH", `/items/plan_activities/${a["id"]}`, { block_id: block.id });
}
Step(
  "the plan has a block, Doublehanded practice, on June {int}, with the practice on June {int}",
  (_, date: number, practice: number) => planBlock(date, practice),
);
Step("the plan has a block, Doublehanded practice, on June {int}, with both practices", (_, date: number) =>
  planBlock(date),
);
Step("the board has approved the plan", async () => {
  await p.frozenSet();
});
Step("its catalog offering has practices on June {int} and June {int}", async (_, d1: number, d2: number) => {
  for (const date of [d1, d2]) {
    await adminCreate("activities", {
      id: randomUUID(),
      offering_id: offering!["offering_id"],
      date: june(date),
      start_time: "09:00",
      end_time: "12:00",
    });
  }
});
Step(
  "the catalog has a block on June {int} with the practice on June {int}",
  async (_, date: number, practice: number) => {
    const block = await adminCreate("activity_blocks", { date: june(date) });
    const [activity] = await read("activities", {
      offering_id: { _eq: offering!["offering_id"] },
      date: { _eq: june(practice) },
    });
    await (await admin()).ok("PATCH", `/items/activities/${activity!["id"]}`, { block_id: block.id });
  },
);

Step("a frozen Financial Plan that plans an offering at {money} a sailor", async (_, money: string) => {
  await planned(cents(money));
  await p.frozenSet();
});
Step("a draft Financial Plan that plans an offering at {money} a sailor", async (_, money: string) => {
  await planned(cents(money));
  await p.draftSet();
});
Step("its catalog offering is {money} a sailor", async (_, money: string) => {
  await (await admin()).ok("PATCH", `/items/offerings/${offering!["offering_id"]}`, { price_cents: cents(money) });
});
Step(
  "a frozen Financial Plan that plans an offering with practices on June {int} and June {int}",
  async (_, d1: number, d2: number) => {
    await planned(39_500);
    await practices([june(d1), june(d2)]);
    await p.frozenSet();
  },
);
Step(
  "a frozen Financial Plan that plans an offering with a practice on June {int} with no times",
  async (_, date: number) => {
    await planned(39_500);
    await practices([june(date)], [null, null]);
    await p.frozenSet();
  },
);
Step(
  "a frozen Financial Plan that plans an offering with practices every Tuesday and Thursday for four weeks",
  async () => {
    await planned(39_500);
    // The first Tuesday of June, and the three after it.
    const first = new Date(Date.UTC(PLAN_YEAR, 5, 1));
    first.setUTCDate(1 + ((2 - first.getUTCDay() + 7) % 7));
    const dates = [0, 7, 14, 21].flatMap((weeks) =>
      [0, 2].map((plus) => {
        const d = new Date(first);
        d.setUTCDate(first.getUTCDate() + weeks + plus);
        return d.toISOString().slice(0, 10);
      }),
    );
    await practices(dates, ["16:15", "19:30"]);
  },
);
Step("a practice on one Saturday", async () => {
  const saturday = new Date(Date.UTC(PLAN_YEAR, 5, 1));
  saturday.setUTCDate(1 + ((6 - saturday.getUTCDay() + 7) % 7));
  await practices([saturday.toISOString().slice(0, 10)], ["10:00", "14:00"]);
  await p.frozenSet();
});
Step("its catalog offering has a practice on June {int}", async (_, date: number) => {
  await adminCreate("activities", {
    id: randomUUID(),
    offering_id: offering!["offering_id"],
    date: june(date),
    start_time: "09:00",
    end_time: "12:00",
  });
});
Step("another of the year's Financial Plans plans another offering", async () => {
  const other = await adminCreate("offerings", {
    id: randomUUID(),
    product_id: offering!["product_id"],
    name: `Week ${key("week")}`,
  });
  const set = await adminCreate("financial_plans", {
    id: randomUUID(),
    organization_id: await p.organization(),
    fiscal_year: PLAN_YEAR,
    name: `Another ${key("set")}`,
  });
  const plan = await adminCreate("plans", { id: randomUUID(), financial_plan_id: set.id, kind: "operations" });
  await adminCreate("plan_offerings", {
    id: randomUUID(),
    plan_id: plan.id,
    offering_id: other.id,
  });
  others.push(other.id);
});

Step("the sync compares the plan with the catalog", async () => {
  const [set] = await read("financial_plans", { id: { _eq: await setOf() } });
  const year = await read("financial_plans", {
    organization_id: { _eq: set!["organization_id"] },
    fiscal_year: { _eq: PLAN_YEAR },
  });
  const plans = await read("plans", { financial_plan_id: { _in: year.map((s) => s["id"]) } });
  const inForce = plans.filter((plan) => plan["financial_plan_id"] === set!["id"]).map((plan) => plan["id"]);
  const allPlanOfferings = await read("plan_offerings", { plan_id: { _in: plans.map((plan) => plan["id"]) } });
  const offeringIds = [...new Set(allPlanOfferings.flatMap((o) => (o["offering_id"] ? [o["offering_id"]] : [])))];
  const activities = await read("activities", { offering_id: { _in: [...offeringIds, randomUUID()] } });
  const ownSessions = await read("plan_sessions", { plan_id: { _in: inForce } });
  const planTerms = await read("plan_terms", { plan_id: { _in: inForce } });
  const sessionIds = ownSessions.flatMap((s) => (s["session_id"] ? [s["session_id"]] : []));
  // The catalog sessions the plan links to, and any it could link to by name and dates.
  const sessions = await read("sessions", {
    _or: [{ id: { _in: [...sessionIds, randomUUID()] } }, { name: { _in: ownSessions.map((s) => s["name"]) } }],
  });
  difference = catalogDifference({
    financialPlan: {
      id: set!["id"] as string,
      status: set!["status"] as "draft" | "frozen",
      fiscal_year: set!["fiscal_year"] as number,
    },
    planTerms: planTerms as never,
    terms: (await read("terms", { year: { _eq: PLAN_YEAR } })) as never,
    planSessions: ownSessions as never,
    planOfferings: allPlanOfferings.filter((o) => inForce.includes(o["plan_id"])) as never,
    planActivities: (await read("plan_activities", { plan_id: { _in: inForce } })) as never,
    sessions: sessions as never,
    offerings: (await read("offerings", { id: { _in: [...offeringIds, randomUUID()] } })) as never,
    schedule: (await read("offering_schedule", { offering_id: { _in: [...offeringIds, randomUUID()] } })) as never,
    activities: activities as never,
    planBlocks: (await read("plan_activity_blocks", { plan_id: { _in: inForce } })) as never,
    blocks: (await read("activity_blocks", {
      id: { _in: [...activities.flatMap((a) => (a["block_id"] ? [a["block_id"]] : [])), randomUUID()] },
    })) as never,
  });
});
async function setOf(): Promise<string> {
  const [plan] = await read("plans", { id: { _eq: (offering ?? unmade[0])!["plan_id"] } }, "financial_plan_id");
  return plan!["financial_plan_id"] as string;
}

const theOffering = () => {
  if (difference === undefined || difference.refused) throw new Error("The sync refused.");
  return difference.offerings.find((o) => o.offering.id === offering!["offering_id"])!;
};

Step("it shows the offering's price changing from {money} to {money}", (_, was: string, now: string) => {
  expect(theOffering().fields).toContainEqual({ field: "price_cents", plan: cents(now), catalog: cents(was) });
});
Step("it adds the practices on June {int} and June {int}", (_, d1: number, d2: number) => {
  expect(theOffering().adds.map((a) => a.date)).toEqual([june(d1), june(d2)]);
});
Step("it archives the practice on June {int}", (_, date: number) => {
  expect(theOffering().archives.map((a) => a.date)).toEqual([june(date)]);
});
Step("it skips the practice on June {int}", (_, date: number) => {
  expect(theOffering().skipped.map((a) => a.date)).toEqual([june(date)]);
  expect(theOffering().adds).toEqual([]);
});
Step("it shows the offering's schedule as Tuesdays and Thursdays", () => {
  expect(theOffering().schedule?.plan).toEqual([
    { weekday: 2, start_time: "16:15:00", end_time: "19:30:00" },
    { weekday: 4, start_time: "16:15:00", end_time: "19:30:00" },
  ]);
});
Step("it refuses, since the plan is a draft", () => {
  expect(difference).toEqual({ refused: "draft" });
});
Step("it archives the other offering", () => {
  if (difference === undefined || difference.refused) throw new Error("The sync refused.");
  expect(difference.archives.map((o) => o.id)).toEqual(others);
});

const ready = () => {
  if (difference === undefined || difference.refused) throw new Error("The sync refused.");
  return difference;
};

Step(
  "it makes one catalog session, Week {int}, from August {int} to August {int}, for both Program Plans",
  (_, week: number, from: number, to: number) => {
    const makes = ready().sessions.filter((s) => s.kind === "make");
    expect(makes).toEqual([
      {
        kind: "make",
        planned: expect.objectContaining({
          name: `Week ${week}`,
          starts_on: august(from),
          ends_on: august(to),
          plan_session_ids: expect.arrayContaining(planSessions.map((s) => s.id)),
        }),
      },
    ]);
  },
);
Step("it makes a catalog offering in that session for each of the two offerings", () => {
  const makes = ready().makes;
  // Directus reads the plan offerings in no set order.
  expect(makes.map((m) => m.plan_offering_id).sort()).toEqual(unmade.map((o) => o.id).sort());
  expect(makes.map((m) => m.kind === "make" && m.session)).toEqual([
    { make: expect.stringContaining("Week") },
    { make: expect.stringContaining("Week") },
  ]);
});
Step("it shows the session's last day changing from June {int} to June {int}", (_, was: number, now: number) => {
  const change = ready().sessions.find((s) => s.kind === "change" && s.session.id === planSessions[0]!["session_id"]);
  expect(change).toMatchObject({ fields: [{ field: "ends_on", plan: june(now), catalog: june(was) }] });
});

Step("it makes the catalog term Fall, from September 1 to November 30", () => {
  const make = ready().terms.find((t) => t.planned.plan_term_id === planTerm);
  expect(make).toMatchObject({
    kind: "make",
    planned: { year: PLAN_YEAR, starts_on: day("09-01"), ends_on: day("11-30") },
  });
});
Step("it makes the offering in that term", () => {
  expect(ready().makes).toEqual([expect.objectContaining({ kind: "make", term: { make: planTerm } })]);
});
Step("it shows the term's last day changing from November {int} to November {int}", (_, was: number, now: number) => {
  const change = ready().terms.find((t) => t.planned.plan_term_id === planTerm);
  expect(change).toMatchObject({
    kind: "change",
    fields: [{ field: "ends_on", plan: november(now), catalog: november(was) }],
  });
});

Step(
  "it makes a catalog block, Doublehanded practice, on June {int}, with the practice on June {int}",
  (_, date: number, practice: number) => {
    expect(ready().blocks).toMatchObject([
      { kind: "make", date: june(date), name: "Doublehanded practice", activities: [{ date: june(practice) }] },
    ]);
  },
);
Step("it archives the catalog block on June {int}", (_, date: number) => {
  expect(ready().blocks).toMatchObject([{ kind: "archive", block: { date: june(date) } }]);
});
Step("it warns that the block on June {int} has a practice on June {int}", (_, date: number, practice: number) => {
  expect(ready().blockWarnings).toMatchObject([{ date: june(date), activities: [{ date: june(practice) }] }]);
});

describeAccessFeature("plan-to-catalog.feature");
