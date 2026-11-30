import { describe, expect, it } from "vitest";
import { propose, review, withoutDates, type Offering, type Snapshot } from "../scripts/catalog-sessions.ts";

const NOW = "2026-11-29T00:00:00.000Z";

function offering(id: string, over: Partial<Offering>): Offering {
  return {
    id,
    product_id: "guppies",
    name: "Week 8",
    starts_on: "2026-08-10",
    ends_on: "2026-08-14",
    registration_form_id: null,
    archived_at: null,
    clubspot_class_id: null,
    clubspot_session_id: null,
    session_id: null,
    ...over,
  };
}

function snapshot(offerings: Offering[], planOfferings: Snapshot["planOfferings"] = []): Snapshot {
  return {
    sessions: [
      { id: "cs-w1", camp_id: "camp", name: "June 22 - June 26", start_date: "2026-06-22", end_date: "2026-06-26" },
      { id: "cs-w8", camp_id: "camp", name: "August 10 - August 16", start_date: "2026-08-10", end_date: "2026-08-16" },
      { id: "cs-tt", camp_id: "dh", name: "Tuesdays and Thursdays", start_date: "2026-09-08", end_date: "2026-11-01" },
      { id: "cs-tw", camp_id: "dh", name: "Tuesdays and Wednesdays", start_date: "2026-09-08", end_date: "2026-11-01" },
    ],
    forms: [
      { id: "summer", name: "2026 Summer Sailing Camps", clubspot_camp_id: "camp" },
      { id: "fall-dh", name: "2026 Fall Doublehanded Race Team", clubspot_camp_id: "dh" },
    ],
    offerings,
    products: [
      { id: "guppies", name: "Guppies", kind: "program" },
      { id: "teen", name: "Teen Sailing", kind: "program" },
      { id: "kpod", name: "K Pod", kind: "program" },
      { id: "merch", name: "Merchandise", kind: "merchandise" },
    ],
    planOfferings,
    camps: [
      { id: "camp", name: "2026 Summer Sailing Camps" },
      { id: "dh", name: "2026 Fall Doublehanded Race Team" },
    ],
    programs: [{ product_id: "kpod", program_group_id: "doublehanded" }],
    raceTeamGroups: ["doublehanded"],
    financialPlans: [
      { id: "A", name: "2026 as originally planned", status: "frozen" },
      { id: "N", name: "2026 draft", status: "draft" },
    ],
  };
}

let n = 0;
const ids = () => `s${++n}`;
const clubspot = (session: string) => ({ clubspot_class_id: "class", clubspot_session_id: session });

describe("catalog sessions", () => {
  it("makes one session for a Clubspot session that several programs share", () => {
    const p = propose(
      snapshot([offering("g", clubspot("cs-w8")), offering("t", { product_id: "teen", ...clubspot("cs-w8") })]),
      NOW,
      ids,
    );
    expect(p.sessions).toHaveLength(1);
    expect(p.sessions[0]).toMatchObject({
      name: "Week 8",
      starts_on: "2026-08-10",
      ends_on: "2026-08-14", // the catalog's corrected date, not Clubspot's Aug 16
      registration_form_id: "summer",
      clubspot_session_id: "cs-w8",
    });
    expect(p.sessionOf.get("g")).toBe(p.sessionOf.get("t"));
    expect(p.operations.filter((o) => o.op === "updateMany")).toEqual([
      { op: "updateMany", collection: "offerings", ids: ["g", "t"], patch: { session_id: p.sessions[0]!.id } },
    ]);
  });

  it("merges a plan-made duplicate, unfreezing and refreezing a frozen plan around the move", () => {
    const p = propose(
      snapshot(
        [offering("g", clubspot("cs-w8")), offering("dup", {})],
        [
          { id: "pa", offering_id: "dup", financial_plan_id: "A" },
          { id: "pn", offering_id: "dup", financial_plan_id: "N" },
        ],
      ),
      NOW,
      ids,
    );
    expect(p.merges.map((m) => [m.from.id, m.into.id])).toEqual([["dup", "g"]]);
    expect(p.refrozen.map((f) => f.id)).toEqual(["A"]);
    const ops = p.operations.map((o) =>
      o.op === "create"
        ? `create ${o.row.id}`
        : o.op === "updateMany"
          ? `updateMany ${o.ids.join()}`
          : `${o.op} ${o.id}`,
    );
    expect(ops.indexOf("unfreeze A")).toBeLessThan(ops.indexOf("update pa"));
    expect(ops.indexOf("update pa")).toBeLessThan(ops.indexOf("refreeze A"));
    expect(p.operations).toContainEqual({
      op: "update",
      collection: "offerings",
      id: "dup",
      patch: { archived_at: NOW },
    });
    expect(p.sessionOf.get("dup")).toBe(p.sessionOf.get("g"));
  });

  it("leaves a duplicate in place where its Financial Plan already plans the Clubspot offering", () => {
    const p = propose(
      snapshot(
        [offering("g", clubspot("cs-w8")), offering("dup", {})],
        [
          { id: "pg", offering_id: "g", financial_plan_id: "N" },
          { id: "pn", offering_id: "dup", financial_plan_id: "N" },
        ],
      ),
      NOW,
      ids,
    );
    expect(p.doubled.map((d) => d.planOffering.id)).toEqual(["pn"]);
    expect(p.operations.some((o) => o.op === "update" && o.id === "pn")).toBe(false);
    expect(p.operations.some((o) => o.op === "update" && o.id === "dup" && "archived_at" in o.patch)).toBe(false);
  });

  it("merges nothing when two Clubspot offerings share the dates, such as K Pod's day choices", () => {
    const fall = { product_id: "kpod", starts_on: "2026-09-08", ends_on: "2026-11-01" };
    const p = propose(
      snapshot(
        [
          offering("tt", { ...fall, name: "Tuesdays and Thursdays", ...clubspot("cs-tt") }),
          offering("tw", { ...fall, name: "Tuesdays and Wednesdays", ...clubspot("cs-tw") }),
          offering("planned", { ...fall, name: "Fall" }),
        ],
        [{ id: "pa", offering_id: "planned", financial_plan_id: "A" }],
      ),
      NOW,
      ids,
    );
    expect(p.merges).toEqual([]);
    expect(p.unmerged.map((u) => [u.offering.id, u.candidates.length])).toEqual([["planned", 2]]);
    expect(p.refrozen).toEqual([]);
    expect(review(p, snapshot([])).includes("Name the one to merge into")).toBe(true);
  });

  it("groups the rest into sessions by name and dates, and sells merchandise in a year session", () => {
    const p = propose(
      snapshot([
        offering("g27", { name: "Week 3", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
        offering("t27", { product_id: "teen", name: "Week 3", starts_on: "2027-07-05", ends_on: "2027-07-09" }),
        offering("m", { product_id: "merch", name: "All year", starts_on: "2026-01-01", ends_on: "2026-12-31" }),
      ]),
      NOW,
      ids,
    );
    expect(p.sessions.map((s) => [s.name, s.starts_on, s.ends_on])).toEqual([
      ["Week 3", "2027-07-05", "2027-07-09"],
      ["2026", "2026-01-01", "2026-12-31"],
    ]);
    expect(p.sessionOf.get("g27")).toBe(p.sessionOf.get("t27"));
  });

  it("names a nameless offering after its Clubspot session, and puts an undated one in its plan's year", () => {
    const s = snapshot(
      [
        offering("named-by-clubspot", {
          name: null,
          ...clubspot("cs-tt"),
          product_id: "kpod",
          starts_on: null,
          ends_on: null,
        }),
        offering("undated", { name: null, starts_on: null, ends_on: null }),
      ],
      [{ id: "pu", offering_id: "undated", financial_plan_id: "N" }],
    );
    s.financialPlans = s.financialPlans.map((f) => ({ ...f, fiscal_year: 2027 }));
    const p = propose(s, NOW, ids);
    const sessionOf = (o: string) => p.sessions.find((x) => x.id === p.sessionOf.get(o))!;
    expect(sessionOf("named-by-clubspot")).toMatchObject({
      name: "Tuesdays & Thursdays", // a choice of days keeps its days
      starts_on: "2026-09-08",
      ends_on: "2026-11-01",
    });
    expect(sessionOf("undated")).toMatchObject({ name: "2027", starts_on: "2027-01-01", ends_on: "2027-12-31" });
    expect(p.undated.map((o) => o.id)).toEqual(["undated"]);
    expect(p.merges).toEqual([]);
    expect(review(p, s)).toContain("No dates");
  });

  describe("names", () => {
    const named = (sessions: Snapshot["sessions"], offerings: Offering[], products: Snapshot["products"] = []) => {
      const s = snapshot(offerings);
      s.sessions.push(...sessions);
      s.products.push(...products);
      s.camps!.push(
        { id: "fsh", name: "2026 Fall Singlehanded Race Teams" },
        { id: "hp", name: "2026 Summer High-performance programs" },
      );
      s.programs!.push(
        { product_id: "regional", program_group_id: "opti" },
        { product_id: "support", program_group_id: null },
      );
      s.raceTeamGroups!.push("opti");
      const p = propose(s, NOW, ids);
      return { p, nameOf: (o: string) => p.sessions.find((x) => x.id === p.sessionOf.get(o))!.name };
    };
    const fall = { camp_id: "dh", start_date: "2026-09-08", end_date: "2026-11-01" };

    it("names a camp week Week N, from the summer's first", () => {
      const { nameOf } = named([], [offering("g", clubspot("cs-w8"))]);
      expect(nameOf("g")).toBe("Week 8");
    });

    it("names a race team's day choices with plain days when one form has several", () => {
      const k = { product_id: "kpod", starts_on: "2026-09-08", ends_on: "2026-11-01" };
      const { nameOf } = named(
        [{ id: "cs-wt", name: "Wednesdays and Thursdays", ...fall }],
        [
          offering("tt", { ...k, name: "Fall", ...clubspot("cs-tt") }),
          offering("tw", { ...k, name: "Fall", ...clubspot("cs-tw") }),
          offering("wt", { ...k, name: "Fall", ...clubspot("cs-wt") }),
        ],
      );
      expect([nameOf("tt"), nameOf("tw"), nameOf("wt")]).toEqual([
        "Tuesdays & Thursdays",
        "Tuesdays & Wednesdays",
        "Wednesdays & Thursdays",
      ]);
    });

    it("names a race team's pricing choices in plain words, and its whole season by the season", () => {
      const season = { camp_id: "fsh", start_date: "2026-09-07", end_date: "2026-11-22" };
      const r = { product_id: "regional", starts_on: "2026-09-07", ends_on: "2026-11-22" };
      const { nameOf } = named(
        [
          { id: "cs-all", name: "Entire Program", ...season },
          { id: "cs-we", name: "Weekends Only (7 weekends, 14 sessions)", ...season, start_date: "2026-09-19" },
          { id: "cs-ala", name: "ILCA/Opti Weekdays A-la-cart Sessions Deposit", ...season, end_date: "2026-11-01" },
          { id: "cs-drop", name: "Optimist Saturday Drop-Ins (1 Session Deposit)", ...season },
        ],
        [
          offering("all", { ...r, name: "Fall", ...clubspot("cs-all") }),
          offering("we", { ...r, name: "Weekends Only", ...clubspot("cs-we") }),
          offering("ala", { ...r, name: "Weekdays A-la-cart Sessions Deposit", ...clubspot("cs-ala") }),
          offering("drop", { ...r, name: "Saturday Drop-Ins", ...clubspot("cs-drop") }),
        ],
        [{ id: "regional", name: "Opti Regional Race Team", kind: "program" }],
      );
      expect(["all", "we", "ala", "drop"].map(nameOf)).toEqual([
        "Fall",
        "Weekends only",
        "Weekdays",
        "Saturday drop-in",
      ]);
    });

    it("names a regatta by its short common name, and lists two on the same weekend to decide", () => {
      const regatta = { camp_id: "fsh", start_date: "2026-09-12", end_date: "2026-09-13" };
      const support = { product_id: "support", starts_on: "2026-09-12", ends_on: "2026-09-13" };
      const { p, nameOf } = named(
        [
          {
            id: "cs-pb",
            name: "2026 Pumpkin Bowl (Opti Oct 17 - 18)",
            ...regatta,
            start_date: "2026-10-17",
            end_date: "2026-10-18",
          },
          { id: "cs-of1", name: "NWYRC 5/5: SSP Octoberfest ILCA (Sept 12-13)", ...regatta },
          { id: "cs-of2", name: "NWYRC 5/5: SSP Octoberfest OPTI (Sept 12-13)", ...regatta },
        ],
        [
          offering("pb", {
            ...support,
            starts_on: "2026-10-17",
            ends_on: "2026-10-18",
            name: "x",
            ...clubspot("cs-pb"),
          }),
          offering("of1", { ...support, name: "x", ...clubspot("cs-of1") }),
          offering("of2", { ...support, name: "x", ...clubspot("cs-of2") }),
        ],
        [{ id: "support", name: "Opti Regatta Support", kind: "program" }],
      );
      expect(nameOf("pb")).toBe("Pumpkin Bowl");
      expect(nameOf("of1")).toBe("Octoberfest");
      expect(p.toDecide.map((d) => d.session.clubspot_session_id).sort()).toEqual(["cs-of1", "cs-of2"]);
    });

    it("names a private lesson by its day, with no coach", () => {
      const { nameOf } = named(
        [
          {
            id: "cs-1on1",
            camp_id: "fsh",
            name: "1 on 1 with Roy Li Nov 18th (2:30pm-5:00pm)",
            start_date: "2026-11-18",
            end_date: "2026-11-18",
          },
        ],
        [
          offering("lesson", {
            product_id: "lessons",
            name: "1 on 1 with Roy Li",
            starts_on: "2026-11-18",
            ends_on: "2026-11-18",
            ...clubspot("cs-1on1"),
          }),
        ],
        [{ id: "lessons", name: "Singlehanded Private Lessons", kind: "program" }],
      );
      expect(nameOf("lesson")).toBe("Private lesson, Nov 18th");
    });

    it("keeps a name staff gave that keeps the rules, such as Adult Learn to Sail's", () => {
      const { nameOf } = named(
        [
          {
            id: "cs-alts",
            camp_id: "alts",
            name: "Tuesdays & Thursdays 5:00-8:00",
            start_date: "2026-05-12",
            end_date: "2026-05-28",
          },
        ],
        [
          offering("alts", {
            product_id: "teen",
            name: "Weekdays, May 12th - 28th",
            starts_on: "2026-05-12",
            ends_on: "2026-05-28",
            ...clubspot("cs-alts"),
          }),
        ],
      );
      expect(nameOf("alts")).toBe("Weekdays, May 12th - 28th");
    });

    it("writes out a month that stands alone", () => {
      const { nameOf } = named(
        [],
        [offering("jul", { name: "Weekday Jul", starts_on: "2026-07-01", ends_on: "2026-07-31" })],
      );
      expect(nameOf("jul")).toBe("Weekdays, July");
    });

    const decided = (p: ReturnType<typeof propose>, o: string) =>
      p.toDecide.some((d) => d.session.id === p.sessionOf.get(o));
    const hp = { camp_id: "hp", start_date: "2026-06-13", end_date: "2026-09-06" };

    it("adds nothing to a name another form, year or program shares, and an option before dates in one form", () => {
      const { p, nameOf } = named(
        [
          { id: "cs-ilca", name: "ILCA HP Weekend with Mateo (Full Program 5 Weekends)", ...hp },
          { id: "cs-opti", name: "Optimist HP Weekends with Ramiro & Mateo (Full Program)", ...hp },
          { id: "cs-tt1", name: "Tuesday and Thursday", ...fall },
          { id: "cs-half", name: "Tuesday and Thursday (Half)", ...fall, start_date: "2026-10-01" },
        ],
        [
          offering("ilca", { product_id: "ilca", name: null, ...clubspot("cs-ilca") }),
          offering("opti", { product_id: "opti", name: null, ...clubspot("cs-opti") }),
          offering("tt1", { product_id: "kpod", name: null, ...clubspot("cs-tt1") }),
          offering("half", { product_id: "kpod", name: null, ...clubspot("cs-half") }),
          offering("w9", { name: "Week 9", starts_on: "2027-08-23", ends_on: "2027-08-27" }),
          offering("w9b", { product_id: "teen", name: "Week 9", starts_on: "2028-08-21", ends_on: "2028-08-25" }),
          offering("ld26", { product_id: "teen", name: "Labor Day", starts_on: "2026-09-01", ends_on: "2026-09-30" }),
          offering("ld27", { product_id: "teen", name: "Labor Day", starts_on: "2027-09-01", ends_on: "2027-09-30" }),
        ],
        [
          { id: "ilca", name: "ILCA Performance Clinics", kind: "program" },
          { id: "opti", name: "Opti Performance Clinics", kind: "program" },
        ],
      );
      expect(["ilca", "opti", "tt1", "half", "w9", "w9b", "ld26", "ld27"].map(nameOf)).toEqual([
        "Full program",
        "Full program",
        "Tuesdays & Thursdays",
        "Tuesdays & Thursdays, half season",
        "Week 9",
        "Week 9",
        "Labor Day",
        "Labor Day",
      ]);
      expect(p.toDecide).toEqual([]);
    });

    it("names a race team's fleet by its season, and leaves Early Summer and a bare choice to decide", () => {
      const winter = { camp_id: "fsh", start_date: "2026-12-01", end_date: "2027-02-28" };
      const r = { product_id: "regional", starts_on: "2026-12-01", ends_on: "2027-02-28" };
      const { p, nameOf } = named(
        [
          { id: "cs-fleet", name: "Opti Green Fleet", ...winter },
          { id: "cs-early", name: "Early Summer", ...winter, start_date: "2026-06-24", end_date: "2026-08-28" },
          { id: "cs-we", name: "Weekend", ...winter, start_date: "2026-11-14", end_date: "2026-11-15" },
        ],
        [
          offering("fleet", { ...r, name: null, ...clubspot("cs-fleet") }),
          offering("early", {
            ...r,
            name: null,
            starts_on: "2026-06-24",
            ends_on: "2026-08-28",
            ...clubspot("cs-early"),
          }),
          offering("we", {
            product_id: "teen",
            name: null,
            starts_on: "2026-11-14",
            ends_on: "2026-11-15",
            ...clubspot("cs-we"),
          }),
        ],
        [{ id: "regional", name: "Opti Regional Race Team", kind: "program" }],
      );
      expect(["fleet", "early", "we"].map(nameOf)).toEqual(["Winter", "Early Summer", "Weekend"]);
      expect(["fleet", "early", "we"].map((o) => decided(p, o))).toEqual([false, true, true]);
      expect(review(p, snapshot([]))).toContain('from "Early Summer"');
    });

    it("names a single day by its date, though Clubspot's session runs on", () => {
      const { nameOf } = named(
        [
          { id: "cs-scrim", name: "July 11", camp_id: "fsh", start_date: "2026-07-11", end_date: "2026-07-11" },
          {
            id: "cs-sat",
            name: "Saturday - Sept 5th",
            camp_id: "hp",
            start_date: "2026-09-05",
            end_date: "2026-09-09",
          },
          {
            id: "cs-1on1",
            name: "1 on 1 Nov 4th 2:30pm-4:30pm W/ Dalia Coper",
            camp_id: "fsh",
            start_date: "2025-11-04",
            end_date: "2026-11-04",
          },
          {
            id: "cs-fri",
            name: "Thanksgiving ILCA Clinic (Friday Only)",
            camp_id: "fsh",
            start_date: "2026-11-27",
            end_date: "2026-11-27",
          },
        ],
        [
          offering("scrim", {
            product_id: "regional",
            name: null,
            starts_on: "2026-07-11",
            ends_on: "2026-07-11",
            ...clubspot("cs-scrim"),
          }),
          offering("sat", {
            product_id: "teen",
            name: null,
            starts_on: "2026-09-05",
            ends_on: "2026-09-09",
            ...clubspot("cs-sat"),
          }),
          offering("1on1", {
            product_id: "lessons",
            name: null,
            starts_on: "2025-11-04",
            ends_on: "2026-11-04",
            ...clubspot("cs-1on1"),
          }),
          offering("fri", {
            product_id: "teen",
            name: null,
            starts_on: "2026-11-27",
            ends_on: "2026-11-27",
            ...clubspot("cs-fri"),
          }),
        ],
        [
          { id: "regional", name: "Opti Regional Race Team", kind: "program" },
          { id: "lessons", name: "Singlehanded Private Lessons", kind: "program" },
        ],
      );
      expect(["scrim", "sat", "1on1", "fri"].map(nameOf)).toEqual([
        "Jul 11th",
        "Sep 5th",
        "Private lesson, Nov 4th",
        "Nov 27th",
      ]);
    });

    it("dates a camp's undated session by its camp, and names a fleet's session by its season", () => {
      const s = snapshot([
        offering("gold", {
          product_id: "kpod",
          name: "Opti Gold Fleet",
          starts_on: null,
          ends_on: null,
          ...clubspot("cs-camp"),
        }),
        offering("green", {
          product_id: "kpod",
          name: "Opti Green Fleet",
          starts_on: null,
          ends_on: null,
          ...clubspot("cs-camp"),
        }),
      ]);
      s.sessions.push({ id: "cs-camp", camp_id: "spring24", name: null, start_date: null, end_date: null });
      s.camps!.push({
        id: "spring24",
        name: "Spring 2024 Opti Race Programs",
        start_date: "2024-03-03",
        end_date: "2024-06-07",
      });
      const p = propose(s, NOW, ids);
      expect(p.sessions.find((x) => x.id === p.sessionOf.get("gold"))).toMatchObject({
        name: "Spring",
        starts_on: "2024-03-03",
        ends_on: "2024-06-07",
      });
      expect(p.sessionOf.get("green")).toBe(p.sessionOf.get("gold"));
      expect(p.toDecide).toEqual([]);
    });

    it("takes the maintainer's names for sessions the rules leave to decide", () => {
      const day = { camp_id: "hp", start_date: "2024-07-06", end_date: "2024-07-07" };
      const { p, nameOf } = named(
        [
          { id: "y8X8HRXFIu", name: "PSST July 4th 🇺🇸 Weekend (1-Day)", ...day },
          { id: "c2tvqfJClv", name: "PSST July 4th 🇺🇸 Weekend (2-Days)", ...day },
        ],
        [
          offering("one", {
            product_id: "teen",
            name: null,
            starts_on: "2024-07-06",
            ends_on: "2024-07-07",
            ...clubspot("y8X8HRXFIu"),
          }),
          offering("two", {
            product_id: "teen",
            name: null,
            starts_on: "2024-07-06",
            ends_on: "2024-07-07",
            ...clubspot("c2tvqfJClv"),
          }),
        ],
      );
      expect([nameOf("one"), nameOf("two")]).toEqual(["July 4th Weekend, 1 day", "July 4th Weekend, 2 days"]);
      expect(p.toDecide).toEqual([]);
    });

    it("drops only, and names all of a program's weekends, a run of months and the D22 regatta plainly", () => {
      const winter = { camp_id: "fsh", start_date: "2026-12-01", end_date: "2027-02-28" };
      const { nameOf } = named(
        [
          { id: "cs-wed", name: "Optimist Wednesdays Only", ...winter },
          {
            id: "cs-aug",
            name: "August Only Mondays and Wednesdays",
            ...winter,
            start_date: "2026-08-03",
            end_date: "2026-08-31",
          },
          { id: "cs-all5", name: "All 5 Weekends (excludes NWYRC weekends)", ...hp },
          { id: "cs-d22", name: "ILCA D22 REGATTA COACHING", ...hp, start_date: "2026-07-11", end_date: "2026-07-14" },
        ],
        [
          offering("wed", { product_id: "regional", name: null, ...clubspot("cs-wed") }),
          offering("aug", { product_id: "regional", name: null, ...clubspot("cs-aug") }),
          offering("all5", { product_id: "teen", name: null, ...clubspot("cs-all5") }),
          offering("d22", { product_id: "support", name: null, ...clubspot("cs-d22") }),
          offering("may", { product_id: "teen", name: "Weekend May", starts_on: "2026-05-01", ends_on: "2026-05-31" }),
          offering("junjul", { product_id: "teen", name: "Jun-Jul", starts_on: "2026-06-01", ends_on: "2026-07-31" }),
          offering("maysep", {
            product_id: "guppies",
            name: "May-Sep",
            starts_on: "2026-05-01",
            ends_on: "2026-09-30",
          }),
        ],
        [
          { id: "regional", name: "Opti Regional Race Team", kind: "program" },
          { id: "support", name: "ILCA Regatta Support", kind: "program" },
        ],
      );
      expect(["wed", "aug", "all5", "d22", "may", "junjul", "maysep"].map(nameOf)).toEqual([
        "Wednesdays",
        "August, Mondays & Wednesdays",
        "Full program",
        "WIND Regatta",
        "Weekends, May",
        "Summer",
        "Summer",
      ]);
    });
  });

  it("takes the dates off a name, since the session shows them", () => {
    expect(withoutDates("Weekdays, May 12th - 28th")).toBe("Weekdays");
    expect(withoutDates("Weekends, Sep 19th - Oct 4th")).toBe("Weekends");
    expect(withoutDates("Week 8")).toBe("Week 8");
    expect(withoutDates("Mondays and Wednesdays")).toBe("Mondays and Wednesdays");
  });

  it("does nothing new once every offering has its session", () => {
    const first = propose(snapshot([offering("g", clubspot("cs-w8"))]), NOW, ids);
    const again = propose(
      snapshot([offering("g", { ...clubspot("cs-w8"), session_id: first.sessionOf.get("g")! })]),
      NOW,
      () => first.sessions[0]!.id,
    );
    expect(again.operations.filter((o) => o.op === "update" || o.op === "updateMany")).toEqual([]);
  });
});
