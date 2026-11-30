import { describe, expect, it } from "vitest";
import {
  acronymsIn,
  datedName,
  cleanName,
  clinicRename,
  coachNames,
  offeringName,
  programName,
  regattaName,
} from "../src/syncs/clubspot/catalog-names.ts";

const coaches = coachNames([
  "Optimist HP Clinics with Claire",
  "Nov 15-16 ILCA HP Clinic with Andrew Holdsworth @CYC",
  "NWYRC Regatta Coaching with Mateo & Ramiro (per event, 3+ discount)",
  "August HP Clinic with Mateo Individual Days (subject to availability)",
  "2024 WIND Regatta with Jack Barton",
]);
const name = (className: string, campName: string, sessions: string[] = []) =>
  programName(className, campName, sessions)?.name;

describe("a program's name", () => {
  it("is {BOAT} Performance Clinics for a clinic, with no acronym or coach", () => {
    expect(name("ILCA HP Clinics with Mateo", "2024 High Performance Clinics")).toBe("ILCA Performance Clinics");
    expect(name("Optimist HP Clinics with Claire", "2024 High Performance Clinics")).toBe("Opti Performance Clinics");
    expect(name("June 5-Day Opti High-Perf Clinic with Mateo", "Summer 2025 PSST Opti High-Perf Programs")).toBe(
      "Opti Performance Clinics",
    );
    expect(name("5 Wekends ILCA Summer Program with Mateo", "Summer 2025 PSST ILCA High-Perf Programs")).toBe(
      "ILCA Performance Clinics",
    );
    expect(name("Team Race Clinics", "2024 High Performance Clinics", ["Opti Team Racing Aug 7-9"])).toBe(
      "Opti Performance Clinics",
    );
  });
  it("is one Regatta Support for regatta coaching, whatever the boat", () => {
    expect(name("Opti Regattas Coaching", "Summer 2024 Opti Race Team & Regattas")).toBe("Regatta Support");
    expect(programName("Regatta Coaching", "Fall 2025 Regatta Coaching", ["Turkey Bowl @ CYC"])).toEqual({
      name: "Regatta Support",
      rule: expect.any(String),
    });
  });
  it("carries no boat for a summer camp", () => {
    expect(name("Youth Advanced (Opti) Sailing", "2024 Summer Sailing School")).toBe("Youth Advanced");
    expect(name("Youth Intermediate (Opti) Sailing", "2025 Summer Sailing Camp")).toBe("Youth Intermediate");
    expect(name("Teen Sailing", "2025 Summer Sailing Camp")).toBe("Teen Sailing");
  });
  it("is Open Boating for 2025's boats, and private lessons for one-on-ones", () => {
    expect(name("RS Feva", "2025 Open Boating")).toBe("Open Boating");
    expect(name("2 HOUR 1-1 SESSIONS WITH MATEO", "Summer 2025 PSST Opti High-Perf Programs")).toBe(
      "Singlehanded Private Lessons",
    );
  });
  it("follows the maintainer's names for 2024's camps and teams", () => {
    expect(name("Adventure Sailing", "2024 Summer Sailing School")).toBe("Teen Adventure");
    expect(name("Race Team", "Summer 2024 C420/FJ/Laser Race Team")).toBe("Teen Race Team");
    expect(programName("Laser Race Team", "Fall 2024 FJ Race Program", [])).toMatchObject({
      name: "ILCA Race Team",
      mirror: "Opti Race Team",
    });
  });
  it("comes from no rule for a race team with its own name", () => {
    expect(name("Varsity Race Team", "Spring 2024 Varsity Race Program")).toBeUndefined();
  });
  it("renames an existing clinic program to the rule", () => {
    expect(clinicRename("Opti Clinics")).toBe("Opti Performance Clinics");
    expect(clinicRename("ILCA Performance Clinics")).toBeUndefined();
    expect(clinicRename("Guppies")).toBeUndefined();
  });
});

describe("an offering's name", () => {
  const base = { startsOn: "2024-08-12", raceTeam: false, clinic: false, coaches };
  it("is Week N for a camp week, with what sets it apart", () => {
    expect(
      offeringName({
        ...base,
        sessionName: "July 1 - July 5 (camp on July 4)",
        programName: "Teen Sailing",
        campWeek: 3,
      }),
    ).toBe("Week 3");
    expect(
      offeringName({
        ...base,
        sessionName: "Women Only August 12 - August 16",
        programName: "Teen Intermediate",
        campWeek: 9,
      }),
    ).toBe("Week 9, Women Only");
  });
  it("is the season for a race team", () => {
    const team = { ...base, raceTeam: true, programName: "Varsity Race Team" };
    expect(offeringName({ ...team, startsOn: "2024-03-04", sessionName: "Spring Race Season 2024" })).toBe("Spring");
    expect(offeringName({ ...team, startsOn: "2024-07-02", sessionName: "July Only Tuesdays and Thursdays" })).toBe(
      "Summer, July Only",
    );
    expect(offeringName({ ...team, startsOn: "2025-06-24", sessionName: "Early Summer" })).toBe("Early Summer");
  });
  it("is the session's own name, without coaches, emoji, the year, or the program's name", () => {
    const clinic = { ...base, clinic: true, programName: "Opti Performance Clinics" };
    expect(offeringName({ ...clinic, sessionName: "PSST July 4th 🇺🇸 Weekend (2-Days)" })).toBe("July 4th Weekend");
    expect(
      offeringName({ ...base, programName: "After School Sailing", sessionName: "Wednesday Session (spring)" }),
    ).toBe("Wednesday Session");
  });
  it("is the season, month, or short dates for one that only says when", () => {
    const when = (sessionName: string, startsOn: string, endsOn: string) =>
      offeringName({ ...base, clinic: true, programName: "Opti Performance Clinics", sessionName, startsOn, endsOn });
    expect(when("June Mateo HP Clinic - Mon, 16th", "2025-06-16", "2025-06-16")).toBe("Jun 16th");
    expect(when("ILCA HP Aug 31 - Sep 2", "2024-08-31", "2024-09-02")).toBe("Aug 31st - Sep 2nd");
    expect(when("PSST Clinic with Claire Aug 3rd & 4th (2-Days)", "2024-08-03", "2024-08-04")).toBe("Aug 3rd - 4th");
    expect(when("Weekend 4/5: Jul 26th - 27th (former Aug 9th - 10th)", "2025-07-26", "2025-07-27")).toBe(
      "Jul 26th - 27th",
    );
    expect(
      offeringName({
        ...base,
        programName: "Singlehanded Private Lessons",
        sessionName: "FRI JULY 25 5pm-7pm",
        startsOn: "2025-07-25",
      }),
    ).toBe("Jul 25th");
    expect(datedName("2024-03-27", "2024-06-05")).toBe("Spring");
    expect(datedName("2024-07-01", "2024-07-30")).toBe("July");
  });
  it("is the regatta's short common name for regatta coaching", () => {
    const regatta = { ...base, regatta: true, programName: "Opti Regatta Support" };
    const named = (sessionName: string) => offeringName({ ...regatta, sessionName });
    expect(named("NWYRC (1/4) Bellingham Youth Regatta with Claire")).toBe("Bellingham Youth Regatta");
    expect(named("2024 WIND Regatta with Jack Barton")).toBe("WIND Regatta");
    expect(named("Johnny Adams Memorial Regatta")).toBe("JAM Regatta");
    expect(named("NWYRC (3/4) NW Junior Olympics with Mateo")).toBe("Junior Olympics");
    expect(named("2025 Oktoberfest @SSP")).toBe("Octoberfest");
    expect(named("Pumpkin Bowl @ WVYC")).toBe("Pumpkin Bowl");
    expect(regattaName("NWYRC 3-Pack: JAM + JO + Octoberfest")).toBe(
      "3-Pack: JAM Regatta, Junior Olympics, Octoberfest",
    );
  });
});

it("finds coaches by their with, and acronyms to spell out", () => {
  expect([...coaches].sort()).toEqual(["andrew", "barton", "claire", "holdsworth", "jack", "mateo", "ramiro"]);
  expect(cleanName("Nov 15-16 ILCA HP Clinic with Andrew Holdsworth @CYC", coaches)).toBe("Nov 15-16 ILCA HP Clinic");
  expect(acronymsIn("NWYRC (1/4) Bellingham Youth Regatta")).toEqual(["NWYRC"]);
  expect(acronymsIn("ILCA Performance Clinics")).toEqual([]);
});
