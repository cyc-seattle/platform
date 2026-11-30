// Names catalog sessions by the maintainer's rules (cyc-seattle/platform#413, #430), for the session backfill
// (scripts/catalog-sessions.ts) and for the sessions clubspot-sync makes.
import {
  coachNames,
  datedName,
  dayChoice,
  fullMonths,
  isDateish,
  isSummerCamp,
  mainSeason,
  nameProblem,
  namesOneDay,
  offeringName,
  optionName,
  ordinalDates,
  seasonOf,
  shortDates,
} from "./catalog-names.ts";

export interface NamingClubspotSession {
  id: string;
  camp_id: string;
  name: string | null;
  start_date: string | null;
  end_date: string | null;
}
export interface NamingOffering {
  id: string;
  product_id: string;
  name: string | null;
}
export interface NamingProduct {
  name: string;
}
/** What the rules read: Clubspot's sessions and camps, the offerings and their programs, and the race teams. */
export interface NamingSnapshot {
  sessions: NamingClubspotSession[];
  offerings: NamingOffering[];
  /** Clubspot's camps, which say whether a session is a summer camp week. */
  camps?: { id: string; name: string }[];
  /** Each program's group, and the groups that are race teams, which name their sessions by season. */
  programs?: { product_id: string; program_group_id: string | null }[];
  raceTeamGroups?: string[];
}
/** A session to name. `nameSessions` sets its `name`. */
export interface NamedSession {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  registration_form_id: string | null;
  clubspot_session_id: string | null;
}
/** A session no rule names cleanly: the name given for now, and the names tried. */
export interface SessionToDecide<S extends NamedSession = NamedSession> {
  session: S;
  tried: string[];
  why?: string;
}

/** The name most of them share, the first on a tie, or "" for none. */
export function commonName(names: (string | null)[]): string {
  const counts = new Map<string, number>();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return best?.[0] ?? "";
}

/** Names the maintainer chose, by Clubspot session id, where the rules leave a session to decide. */
const NAMED: Record<string, string> = {
  // Four private lessons on one day: one name for all four.
  "3OQqCwbQ1H": "Private lesson, Jun 12th",
  tOcHQ3dJh0: "Private lesson, Jun 12th",
  bDFibExd9d: "Private lesson, Jun 12th",
  "9xPDgDqRcJ": "Private lesson, Jun 12th",
  muBKYTNDQ6: "Early Summer",
  VBEWcC9L9g: "Mid Summer",
  // Octoberfest 2026's Opti and ILCA sessions.
  "5RNwBFpjGj": "Octoberfest",
  McdzWEbVLX: "Octoberfest",
  y8X8HRXFIu: "July 4th Weekend, 1 day",
  c2tvqfJClv: "July 4th Weekend, 2 days",
  HUbskqKGA1: "Weekdays, by the session",
  cIkOIqnBLK: "Nov 15th - 16th",
};

/**
 * Names each session by the rules the catalog's offerings follow (catalog-names.ts): "Week N" for a camp week,
 * the season for a race team, the regatta's own name, a choice in plain words, and otherwise the name its offerings
 * share or its dates. Sessions on one form with one name are told apart by their choice, then their dates. A session
 * no rule names cleanly is listed to decide. `sessionOf` maps an offering's ID to its session's.
 */
export function nameSessions<S extends NamedSession>(
  s: NamingSnapshot,
  sessions: S[],
  sessionOf: ReadonlyMap<string, string>,
  clubspotSessions: ReadonlyMap<string, NamingClubspotSession>,
  products: ReadonlyMap<string, NamingProduct>,
): { sourceOf: Map<string, string>; toDecide: SessionToDecide<S>[] } {
  const camps = new Map((s.camps ?? []).map((c) => [c.id, c]));
  const raceGroups = new Set(s.raceTeamGroups ?? []);
  const raceProducts = new Set(
    (s.programs ?? []).filter((p) => p.program_group_id && raceGroups.has(p.program_group_id)).map((p) => p.product_id),
  );
  const offeringsIn = new Map<string, NamingOffering[]>();
  for (const o of s.offerings) {
    const id = sessionOf.get(o.id);
    if (id !== undefined) offeringsIn.set(id, [...(offeringsIn.get(id) ?? []), o]);
  }
  const coaches = coachNames([...s.sessions.map((c) => c.name ?? ""), ...s.offerings.map((o) => o.name ?? "")]);
  // A summer's camp weeks count from its first.
  const isWeek = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000 <= 6;
  const firstWeek = new Map<string, string>();
  for (const c of s.sessions) {
    const camp = camps.get(c.camp_id);
    if (!camp || !isSummerCamp(camp.name) || !c.start_date || !c.end_date || !isWeek(c.start_date, c.end_date))
      continue;
    const year = c.start_date.slice(0, 4);
    if (c.start_date < (firstWeek.get(year) ?? "9")) firstWeek.set(year, c.start_date);
  }

  const sourceOf = new Map<string, string>();
  const lessons = new Set<string>();
  const raceTeams = new Set<string>();
  const tried = new Map<string, string[]>();
  const toDecide = new Set<string>();
  /** Why a session is left to decide, where it isn't a clash. */
  const why = new Map<string, string>();
  for (const session of sessions) {
    const c = session.clubspot_session_id ? clubspotSessions.get(session.clubspot_session_id) : undefined;
    const offerings = offeringsIn.get(session.id) ?? [];
    const product = products.get(offerings[0]?.product_id ?? "");
    const programName = product?.name ?? "";
    const raw = c?.name ?? commonName(offerings.map((o) => o.name)) ?? "";
    sourceOf.set(session.id, raw || session.name);
    const start = session.starts_on;
    // A name for one day names that day, whatever Clubspot's end date says.
    const end = namesOneDay(raw) ? start : session.ends_on;
    if (/private lesson/i.test(programName) || /\b1[- ]?(?:on|-)[- ]?1\b|\bbday\b/i.test(raw)) {
      lessons.add(session.id);
      session.name =
        start === end ? `Private lesson, ${shortDates(start, end)}` : `Private lessons, ${datedName(start, end)}`;
      continue;
    }
    const camp = c ? camps.get(c.camp_id) : undefined;
    const first = firstWeek.get(start.slice(0, 4));
    const campWeek =
      camp && isSummerCamp(camp.name) && first && isWeek(start, end)
        ? Math.round((Date.parse(start) - Date.parse(first)) / (7 * 86_400_000)) + 1
        : undefined;
    const regatta =
      offerings.some((o) => /regatta (support|coaching)$/i.test(products.get(o.product_id)?.name ?? "")) ||
      /regatta|nwyrc|\bbowl\b|o[ck]tober ?fest|junior olympics|champs?\b/i.test(raw);
    const raceTeam =
      !regatta && (offerings.some((o) => raceProducts.has(o.product_id)) || /race team|varsity/i.test(programName));
    const option = optionName(raw);
    const ruled = offeringName({
      sessionName: raw,
      startsOn: start,
      endsOn: end,
      regatta,
      programName,
      ...(campWeek !== undefined && { campWeek }),
      raceTeam,
      clinic: /performance clinics$/i.test(programName),
      coaches,
    });
    const given = commonName(offerings.map((o) => o.name));
    // Camp weeks, race teams and regattas are named by their rules; anything else keeps a clean name staff gave it.
    const byRule = campWeek !== undefined || raceTeam || regatta;
    // Adult Learn to Sail's runs of a few weeks: "Weekdays, May 12th - 28th". Any other choice of days keeps its days.
    const days = dayChoice(raw);
    const weeks = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    const learnToSail = offerings.some((o) => /learn to sail/i.test(products.get(o.product_id)?.name ?? ""));
    const run =
      !byRule && learnToSail && days !== undefined && option === days && weeks >= 6 && weeks < 42
        ? `${/^(Saturdays|Sundays)( & (Saturdays|Sundays))?$/.test(days) ? "Weekends" : /&|,| or /.test(days) ? "Weekdays" : days}${`, ${shortDates(start, end)}`}`
        : undefined;
    // A race team's season says what's left of its name, such as "Winter, Opti Green Fleet": a fleet or team is its
    // program's, so it goes, and anything else is for someone to decide.
    const season = seasonOf(start);
    const extra = raceTeam && ruled.startsWith(`${season}, `) ? ruled.slice(season.length + 2) : undefined;
    // A fleet, such as "Opti Gold Fleet", is the program, so its session is the season.
    const fleet = extra !== undefined && /\b(?:fleet|team)\b/i.test(extra);
    const teamName = fleet ? mainSeason(start, end) : ruled;
    // A single day is its date, as the Thursdays of the FJ scrimmage and a Thanksgiving clinic's Friday are.
    const oneDay =
      start === end && !regatta && (raceTeam || isDateish(raw) || (days !== undefined && option === days))
        ? shortDates(start, start)
        : undefined;
    const candidates = [
      oneDay,
      // A whole season is the season for a race team, and "Full program" otherwise; another choice, such as Weekends
      // only, says so; a race team's plain choice of days waits for a clash with another session on its form.
      option === "Full program" ? (raceTeam ? mainSeason(start, end) : option) : undefined,
      option && option !== "Full program" && (option !== days || /\bonly\b/i.test(raw)) ? option : undefined,
      run,
      // A dated name, such as "Weekend 2: Fri, Jul 3 - 4", is for its dates, not a choice of days.
      days !== undefined && option === days && !/[a-z]{3}\.?\s+\d|\d(?:st|nd|rd|th)\b/i.test(raw) ? days : undefined,
      byRule ? plainGiven(teamName) : plainGiven(given),
      byRule ? plainGiven(given) : plainGiven(ruled),
      // One month named on its own, such as "Mid-Week: June (5 Sessions)", when its dates say less.
      singleMonth(raw),
      datedName(start, end),
    ]
      .filter((n): n is string => !!n)
      .map((n) =>
        ordinalDates(fullMonths(n.trim()))
          .replace(/(?<=\S\s+)Only\b/g, "only")
          // "Weekday Aug" is "Weekdays, August", as Adult Learn to Sail's are.
          .replace(/^(Weekday|Weekend)s?,?\s+([A-Z][a-z]+)$/, "$1s, $2")
          // "Saturday - Sep 5th" is "Sep 5th".
          .replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\s*[-–,]\s*(?=[A-Z][a-z]{2} \d)/i, "")
          // A holiday, not a date.
          .replace(/\bJul 4th Weekend\b/, "July 4th Weekend"),
      );
    tried.set(session.id, candidates);
    if (raceTeam) raceTeams.add(session.id);
    const clean = candidates.find((n) => nameProblem(n, programName, coaches) === undefined);
    // A regatta its rule can't name, such as "ILCA D22 REGATTA COACHING", isn't named by its dates.
    if (
      clean === undefined ||
      (/regatta|nwyrc/i.test(raw) && !isDateish(raw) && nameProblem(ruled, programName, coaches) !== undefined)
    )
      toDecide.add(session.id);
    session.name = clean ?? candidates[0] ?? session.name;
    if (
      raceTeam &&
      session.name === plainGiven(teamName) &&
      ((extra !== undefined && !fleet) || /^(?:early|mid|late)\s*summer$/i.test(ruled))
    )
      why.set(session.id, "a race team's session named for more than its season");
    // A bare choice says nothing a family can pick by.
    if (/^(?:weekends?|weekdays?)$/i.test(session.name)) why.set(session.id, "a bare choice");
    if (why.has(session.id)) toDecide.add(session.id);
  }

  // Two sessions on one form, selling a program in common, with one name: each takes its choice, then its dates if
  // that isn't enough. Sessions on different forms, or on none, keep their names; on none, two alike in name and
  // dates are left to decide.
  const programsOf = (x: S) => new Set((offeringsIn.get(x.id) ?? []).map((o) => o.product_id));
  const sharesProgram = (group: S[]) =>
    group.some((x, i) => group.slice(i + 1).some((y) => [...programsOf(x)].some((p) => programsOf(y).has(p))));
  const groups = new Map<string, S[]>();
  for (const session of sessions) {
    const key = `${session.registration_form_id ?? ""}|${session.name.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), session]);
  }
  for (const group of groups.values()) {
    if (group.length < 2 || !sharesProgram(group)) continue;
    if (group[0]!.registration_form_id === null) {
      const dates = new Map<string, S[]>();
      for (const x of group)
        dates.set(`${x.starts_on}|${x.ends_on}`, [...(dates.get(`${x.starts_on}|${x.ends_on}`) ?? []), x]);
      for (const same of dates.values())
        if (same.length > 1 && sharesProgram(same)) for (const x of same) toDecide.add(x.id);
      continue;
    }
    // One regatta on different weekends, such as the two Pumpkin Bowls, keeps its name: its dates tell them apart.
    if (new Set(group.map((x) => `${x.starts_on}|${x.ends_on}`)).size === group.length && group.every(isRegatta))
      continue;
    for (const session of group) {
      // Two lessons on one day are two people's: someone decides how to tell them apart.
      if (lessons.has(session.id)) continue;
      // A single day is its date, such as the Friday of a Thanksgiving clinic.
      if (session.starts_on === session.ends_on) {
        session.name = shortDates(session.starts_on, session.ends_on);
        continue;
      }
      const source = sourceOf.get(session.id) ?? "";
      const option = optionName(source);
      // Plain days tell a race team's choices apart; for anything else they'd lose what it is.
      if (option && option !== "Full program" && (option !== dayChoice(source) || raceTeams.has(session.id)))
        session.name = option;
      // "Tuesday and Thursday (Half)" is half a season.
      if (/\(\s*half\s*\)/i.test(source)) session.name = `${session.name}, half season`;
    }
    const left = new Map<string, S[]>();
    for (const session of group)
      left.set(session.name.toLowerCase(), [...(left.get(session.name.toLowerCase()) ?? []), session]);
    for (const same of left.values()) {
      if (same.length < 2 || !sharesProgram(same)) continue;
      const distinct = new Set(same.map((x) => `${x.starts_on}|${x.ends_on}`)).size === same.length;
      for (const session of same) {
        if (lessons.has(session.id)) toDecide.add(session.id);
        else if (distinct) session.name = `${session.name}, ${shortDates(session.starts_on, session.ends_on)}`;
        else toDecide.add(session.id);
      }
    }
  }
  // The maintainer's names for sessions no rule names (cyc-seattle/platform#430), by Clubspot session.
  for (const session of sessions) {
    const name = session.clubspot_session_id === null ? undefined : NAMED[session.clubspot_session_id];
    if (name === undefined) continue;
    session.name = name;
    toDecide.delete(session.id);
  }
  function isRegatta(session: S): boolean {
    return (offeringsIn.get(session.id) ?? []).some((o) =>
      /regatta (support|coaching)$/i.test(products.get(o.product_id)?.name ?? ""),
    );
  }
  return {
    sourceOf,
    toDecide: sessions
      .filter((x) => toDecide.has(x.id))
      .map((session) => ({
        session,
        tried: tried.get(session.id) ?? [],
        ...(why.has(session.id) && { why: why.get(session.id)! }),
      })),
  };
}

const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** A name staff gave, unless it's only a run of months, such as "Jun-Jul", which its dates name better. */
function plainGiven(name: string): string {
  return new RegExp(`^\\s*${MONTH_WORD}\\s*[-–]\\s*${MONTH_WORD}\\s*$`, "i").test(name) ? "" : name;
}
const MONTH_WORD = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";

/** The one month a name says, written out, if it says one and no day of it. */
function singleMonth(raw: string): string | undefined {
  const s = raw.replace(/\([^)]*\)/g, "");
  if (/\d/.test(s)) return undefined;
  const found = FULL_MONTHS.filter((m) => new RegExp(`\\b${m.slice(0, 3)}(?:${m.slice(3)})?\\b`, "i").test(s));
  return found.length === 1 ? found[0] : undefined;
}
