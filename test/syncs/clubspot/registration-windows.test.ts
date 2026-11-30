import { describe, expect, it } from "vitest";
import {
  type CampWindowRow,
  type ClassWindowRow,
  type RegistrationRule,
  type WindowCamp,
  planRegistrationWindows,
  planSessionClassFees,
} from "../../../src/syncs/clubspot/registration-windows.ts";

// Clubspot's scheduled registration (cyc-seattle/platform#430), as clubspot-sync works out each camp's and class's
// window and whether it takes registrations now. Every date is made up.

const now = new Date("2027-03-01T12:00:00Z");
const camp = (id: string, fields: Partial<WindowCamp> = {}): WindowCamp => ({
  id,
  registration_status: "scheduled",
  registration_closed: false,
  ...fields,
});
const rule = (id: string, fields: Partial<RegistrationRule> = {}): RegistrationRule => ({
  id,
  campId: "summer",
  isDefault: false,
  classIds: [],
  startsAt: "2027-02-23T20:00:00.000Z",
  endsAt: "2027-09-01T07:00:00.000Z",
  createdAt: "2027-01-01T00:00:00.000Z",
  ...fields,
});
const campRow = (id: string, fields: Partial<CampWindowRow> = {}): CampWindowRow => ({
  id,
  registration_status: null,
  registration_opens_at: null,
  registration_closes_at: null,
  registration_open: false,
  ...fields,
});
const classRow = (id: string, fields: Partial<ClassWindowRow> = {}): ClassWindowRow => ({
  id,
  camp_id: "summer",
  registration_opens_at: null,
  registration_closes_at: null,
  registration_open: false,
  ...fields,
});

const plan = (
  camps: WindowCamp[],
  rules: RegistrationRule[],
  existingClasses: ClassWindowRow[] = [classRow("guppies")],
  existingCamps: CampWindowRow[] = [campRow("summer")],
) => planRegistrationWindows({ camps, rules, existingCamps, existingClasses, now });

describe("registration windows", () => {
  it("opens a scheduled camp and its classes within its default rule's window", () => {
    expect(plan([camp("summer")], [rule("default", { isDefault: true })])).toEqual({
      camps: [
        {
          id: "summer",
          patch: {
            registration_status: "scheduled",
            registration_opens_at: "2027-02-23T20:00:00.000Z",
            registration_closes_at: "2027-09-01T07:00:00.000Z",
            registration_open: true,
          },
        },
      ],
      // A class with no rule of its own has no window of its own: it follows the camp's.
      classes: [{ id: "guppies", patch: { registration_open: true } }],
      conflicts: [],
    });
  });

  it("keeps a scheduled camp shut before its window opens and after it closes", () => {
    for (const window of [
      { startsAt: "2027-03-02T00:00:00.000Z", endsAt: null },
      { startsAt: null, endsAt: "2027-03-01T12:00:00.000Z" },
    ]) {
      const { camps, classes } = plan([camp("summer")], [rule("default", { isDefault: true, ...window })]);
      expect(camps[0]!.patch.registration_open ?? false).toBe(false);
      expect(classes).toEqual([]);
    }
  });

  it("gives a class with a rule of its own that window, and opens its camp while it's open", () => {
    const { camps, classes } = plan(
      [camp("summer")],
      [
        rule("default", { isDefault: true, startsAt: "2027-04-01T00:00:00.000Z" }),
        rule("opti", { classIds: ["opti"], startsAt: "2027-02-01T00:00:00.000Z", endsAt: null }),
      ],
      [classRow("guppies"), classRow("opti")],
    );
    expect(classes).toEqual([
      {
        id: "opti",
        patch: { registration_opens_at: "2027-02-01T00:00:00.000Z", registration_open: true },
      },
    ]);
    expect(camps[0]!.patch).toMatchObject({
      registration_opens_at: "2027-04-01T00:00:00.000Z",
      registration_open: true,
    });
  });

  it("follows an open or closed camp, and ignores its rules", () => {
    const rules = [rule("default", { isDefault: true, startsAt: "2027-04-01T00:00:00.000Z" })];
    expect(plan([camp("summer", { registration_status: "open" })], rules).classes).toEqual([
      { id: "guppies", patch: { registration_open: true } },
    ]);
    const closed = plan(
      [camp("summer", { registration_status: "closed" })],
      rules,
      [classRow("guppies", { registration_open: true })],
      [campRow("summer", { registration_open: true })],
    );
    expect(closed.classes).toEqual([{ id: "guppies", patch: { registration_open: false } }]);
    expect(closed.camps[0]!.patch).toMatchObject({ registration_status: "closed", registration_open: false });
  });

  it("follows registration_closed on a camp from before Clubspot had a status", () => {
    expect(plan([camp("summer", { registration_status: null })], []).classes).toEqual([
      { id: "guppies", patch: { registration_open: true } },
    ]);
    expect(plan([camp("summer", { registration_status: null, registration_closed: true })], []).classes).toEqual([]);
  });

  it("keeps a scheduled camp with no rule shut", () => {
    expect(plan([camp("summer")], []).camps[0]!.patch).toEqual({ registration_status: "scheduled" });
  });

  it("shuts a camp discovery no longer finds, and its classes, and keeps their windows", () => {
    const opens = "2027-02-23T20:00:00.000Z";
    expect(
      plan(
        [],
        [],
        [classRow("guppies", { registration_open: true, registration_opens_at: opens })],
        [campRow("summer", { registration_open: true, registration_opens_at: opens })],
      ),
    ).toEqual({
      camps: [{ id: "summer", patch: { registration_open: false } }],
      classes: [{ id: "guppies", patch: { registration_open: false } }],
      conflicts: [],
    });
  });

  it("writes nothing when nothing changed, whatever format Directus gives a time in", () => {
    const rules = [rule("default", { isDefault: true })];
    const stored = {
      registration_opens_at: "2027-02-23T20:00:00+00:00",
      registration_closes_at: "2027-09-01T07:00:00Z",
      registration_open: true,
    };
    expect(
      plan(
        [camp("summer", { registration_status: "scheduled" })],
        rules,
        [classRow("guppies", { registration_open: true })],
        [campRow("summer", { registration_status: "scheduled", ...stored })],
      ),
    ).toEqual({ camps: [], classes: [], conflicts: [] });
  });

  it("gives a class in two rules the newer one's window, and reports it", () => {
    const { classes, conflicts } = plan(
      [camp("summer")],
      [
        rule("old", { classIds: ["guppies"], startsAt: "2027-01-01T00:00:00.000Z" }),
        rule("new", { classIds: ["guppies"], startsAt: "2027-02-01T00:00:00.000Z", createdAt: "2027-01-02T00:00:00Z" }),
      ],
    );
    expect(classes[0]!.patch).toMatchObject({ registration_opens_at: "2027-02-01T00:00:00.000Z" });
    expect(conflicts).toEqual([{ classId: "guppies", ruleIds: ["old", "new"] }]);
  });
});

describe("prices", () => {
  const fee = (classId: string, sessionId: string | null, feeCents: number, createdAt = "2026-01-01T00:00:00Z") => ({
    classId,
    sessionId,
    feeCents,
    createdAt,
  });
  const row = (id: string, class_id: string, session_id: string, fee_cents: number | null = null) => ({
    id,
    class_id,
    session_id,
    fee_cents,
  });

  it("gives a class in a session its fee for the session, else its fee with no session", () => {
    expect(
      planSessionClassFees(
        ["teen", "guppies"],
        [fee("teen", "week-1", 65000), fee("teen", null, 55000)],
        [row("a", "teen", "week-1", 62500), row("b", "teen", "week-2"), row("c", "guppies", "week-1")],
      ),
    ).toEqual({
      updates: [
        { id: "a", fee_cents: 65000 },
        { id: "b", fee_cents: 55000 },
      ],
      conflicts: [],
    });
  });

  it("clears the price of a class with no live fee left, and keeps one discovery didn't find", () => {
    expect(
      planSessionClassFees(["teen"], [], [row("a", "teen", "week-1", 65000), row("b", "old", "week-1", 40000)]),
    ).toEqual({ updates: [{ id: "a", fee_cents: null }], conflicts: [] });
  });

  it("takes the newest of two live fees for one session, and reports it", () => {
    expect(
      planSessionClassFees(
        ["teen"],
        [fee("teen", "week-1", 65000, "2026-02-01T00:00:00Z"), fee("teen", "week-1", 62500)],
        [row("a", "teen", "week-1")],
      ),
    ).toEqual({ updates: [{ id: "a", fee_cents: 65000 }], conflicts: [{ classId: "teen", sessionId: "week-1" }] });
  });
});
