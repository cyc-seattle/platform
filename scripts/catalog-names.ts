// The catalog's naming rules, as the maintainer set them for the backfill (cyc-seattle/platform#413), applied to
// Clubspot's class and session names. A rule that can't decide says why, for the review's "what's left".

/** Each boat a name can carry, and its name in the catalog. */
const BOATS: [RegExp, string][] = [
  [/\b(optimist|opti)s?\b/i, "Opti"],
  [/\b(ilca|laser)s?\b/i, "ILCA"],
];

/** The one boat a name carries, if it carries exactly one. */
export function boatIn(name: string): string | undefined {
  const found = BOATS.filter(([re]) => re.test(name)).map(([, boat]) => boat);
  return found.length === 1 ? found[0] : undefined;
}

/** The first boat any of `names` carries, in order. */
const firstBoat = (names: string[]) => names.map(boatIn).find((b) => b !== undefined);

export const isSummerCamp = (campName: string) => /summer sailing (school|camps?)\b/i.test(campName);
const isClinic = (name: string) => /clinic|\bHP\b|high[- ]?perf/i.test(name);

export interface ProgramName {
  name: string;
  /** Which rule named it. */
  rule: string;
  /** Why the rule couldn't be sure, for the maintainer. */
  undecided?: string | undefined;
  /** A program a new one is set up like, in its own race team group, and kept running. */
  mirror?: string;
}

/**
 * The program a class belongs in by the naming rules, or none when no rule covers it. `sessions` are the class's
 * session names, the last place a boat is looked for.
 */
export function programName(className: string, campName: string, sessions: string[]): ProgramName | undefined {
  const boat = firstBoat([className, campName, ...sessions]);
  const fromSession =
    boat !== undefined && firstBoat([className, campName]) === undefined ? ", its boat from a session's name" : "";
  if (/open boating/i.test(campName)) return { name: "Open Boating", rule: "2025 Open Boating is one program." };
  if (/\b1[- ]?(on|-)[- ]?1\b|\bprivate\b/i.test(className))
    return { name: "Singlehanded Private Lessons", rule: "One-on-one sessions." };
  if (/regatta/i.test(className))
    return { name: "Regatta Support", rule: "The maintainer's: one Regatta Support, for every boat." };
  if (isClinic(className) || isClinic(campName))
    return boat === undefined
      ? {
          name: "Performance Clinics",
          rule: "A clinic.",
          undecided: "Its names carry no boat, for {BOAT} Performance Clinics.",
        }
      : { name: `${boat} Performance Clinics`, rule: `A clinic: {BOAT} Performance Clinics${fromSession}.` };
  if (isSummerCamp(campName)) {
    // Summer camps carry no boat, and drop "Sailing" when more than one word is left, as Youth Advanced does.
    const bare = className
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const known = SUMMER_CAMPS[bare.toLowerCase()];
    if (known !== undefined) return { name: known, rule: `The maintainer's: ${bare} is ${known}.` };
    const words = bare.replace(/\s+sailing$/i, "");
    return { name: words.split(" ").length > 1 ? words : bare, rule: "A summer camp, with no boat." };
  }
  // The 2024 C420/FJ/Laser camp's one class, which the maintainer calls the Teen Race Team, as 2025's is.
  if (/^race team$/i.test(className.trim()))
    return { name: "Teen Race Team", rule: "The maintainer's: the 2024 team is the Teen Race Team, as in 2025." };
  if (/\blaser race team\b/i.test(className))
    return {
      name: "ILCA Race Team",
      rule: "The maintainer's: Laser is ILCA, a running team like Opti Race Team.",
      mirror: "Opti Race Team",
    };
  return undefined;
}

/** Programs the maintainer merged into one, by name: the first that exists is kept, unless the merged one does. */
export const MERGES: { into: string; from: string[] }[] = [
  { into: "Regatta Support", from: ["Opti Regatta Support", "ILCA Regatta Support"] },
  // The Labor Day clinics, whose program named no boat.
  { into: "Opti Performance Clinics", from: ["HP Clinics"] },
];

/** Summer camps the maintainer named, by their class's name without its boat. */
const SUMMER_CAMPS: Record<string, string> = { "adventure sailing": "Teen Adventure" };

/** A clinic's name that carries no boat, such as HP Clinics, so the maintainer picks it. */
export const clinicWithoutBoat = (name: string) =>
  isClinic(name) && boatIn(name) === undefined && !/^\w+ Performance Clinics$/.test(name);

/** A program name that breaks the clinic rule, renamed to it, such as Opti Clinics to Opti Performance Clinics. */
export function clinicRename(name: string): string | undefined {
  if (!isClinic(name)) return undefined;
  const boat = boatIn(name);
  if (boat === undefined) return undefined;
  const wanted = `${boat} Performance Clinics`;
  return name === wanted ? undefined : wanted;
}

const WORD = "[A-Z][a-z]+";

/** Coaches' names, from "with Mateo", "with Mateo & Ramiro" or "with Andrew Holdsworth @CYC" in any name. */
export function coachNames(names: string[]): Set<string> {
  const found = new Set<string>();
  const re = new RegExp(
    `\\bwith\\s+(${WORD})(?:\\s+(${WORD})(?=\\s*(?:@|\\(|$)))?(?:\\s*(?:&|and)\\s*(${WORD}))?`,
    "gi",
  );
  for (const name of names)
    for (const m of name.matchAll(re))
      for (const w of [m[1], m[2], m[3]]) if (w !== undefined && w.length > 1) found.add(w.toLowerCase());
  return found;
}

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A name without coaches, emoji, years, our own club's tag, or what the program's name already says: `drop` are
 * the words to take out, as patterns. One in capitals throughout, but am or pm, is written as a name is.
 */
export function cleanName(name: string, coaches: Set<string>, drop: string[] = []): string {
  const cased = /[a-z]/.test(name.replace(/\d\s*[ap]m\b/gi, ""))
    ? name
    : name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  let s = cased
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|️/gu, "")
    .replace(/\(subject to availability\)/gi, "")
    .replace(/\bwith\s+/gi, " ")
    .replace(/@\s*CYC\b/gi, "")
    .replace(/\bPSST\b/g, "")
    .replace(/\b20\d\d\b/g, "");
  for (const coach of coaches) s = s.replace(new RegExp(`\\b${escape(coach)}\\b`, "gi"), "");
  for (const d of drop) s = s.replace(new RegExp(`\\b(?:${d})\\b`, "gi"), "");
  return s
    .replace(/\(\s*\)/g, "")
    .replace(/\s*&\s*(?=$|[-,:)])/g, "")
    .replace(/\s+([,)])/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–:,&]+|[\s\-–:,&]+$/g, "")
    .trim();
}

const SEASONS = [
  "Winter",
  "Winter",
  "Spring",
  "Spring",
  "Spring",
  "Summer",
  "Summer",
  "Summer",
  "Fall",
  "Fall",
  "Fall",
  "Winter",
];
export const seasonOf = (date: string) => SEASONS[Number(date.slice(5, 7)) - 1]!;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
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
const DAY_MS = 86_400_000;
const monthDay = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;

/** Dates in short form: "Jul 11", "Aug 3 - 4", or "Aug 31 - Sep 2". */
export function shortDates(start: string, end: string): string {
  if (start === end) return monthDay(start);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${monthDay(start)} - ${Number(end.slice(8, 10))}`;
  return `${monthDay(start)} - ${monthDay(end)}`;
}

/** A name for dates: a season if they span one, a month if they fill most of one, and otherwise the dates. */
export function datedName(start: string, end: string): string {
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (days >= 42) return seasonOf(start);
  if (start.slice(0, 7) === end.slice(0, 7) && days >= 14) return FULL_MONTHS[Number(start.slice(5, 7)) - 1]!;
  return shortDates(start, end);
}

/** Whether a name says only when, such as "June - Mon, 16th" or "Fri July 25 5pm-7pm". */
export function isDateish(name: string): boolean {
  const rest = name
    .replace(/\b\d{1,2}(?::\d{2})?\s*[ap]m\b/gi, "")
    .replace(new RegExp(`\\b${MONTH}\\b`, "gi"), "")
    .replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/gi, "")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\b/gi, "")
    .replace(/\b(only|to|and|through|thru)\b/gi, "")
    .replace(/[\s\-–&,:/.]+/g, "");
  return rest === "" && /\d/.test(name);
}

/** Regattas by their short common names, as the maintainer calls them. */
const REGATTAS: [RegExp, string][] = [
  [/johnny adams memorial|\bJAM\b/i, "JAM Regatta"],
  [/o[ck]tober ?fest/i, "Octoberfest"],
  [/junior olympics|\bJO\b/i, "Junior Olympics"],
];

/**
 * A regatta's offering's name: the regatta's short common name, with no dates, place, or series numbering. A pack
 * of regattas says what's in it.
 */
export function regattaName(name: string): string {
  const pack = name.match(/(\d+)-pack\s*:?\s*(.*)$/i);
  if (pack !== null) {
    const parts = pack[2]!.split(/\s*(?:\+|,|&|\band\b)\s*/).filter((p) => p !== "");
    return `${pack[1]}-Pack: ${parts.map((p) => REGATTAS.find(([re]) => re.test(p))?.[1] ?? p).join(", ")}`;
  }
  const s = name
    .replace(/\bNWYRC\b/gi, "")
    .replace(/\(\s*\d+\s*\/\s*\d+\s*\)/g, "")
    .replace(/\s*@.*$/, "")
    .replace(/\([^)]*\)/g, "")
    .replace(
      new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*[-–&]\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\b`, "gi"),
      "",
    )
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–:,]+|[\s\-–:,]+$/g, "")
    .trim();
  return REGATTAS.find(([re]) => re.test(s))?.[1] ?? s;
}

export interface OfferingNameInput {
  sessionName: string;
  startsOn: string;
  /** Its last day; its first, if not given. */
  endsOn?: string;
  /** It's coaching at a regatta, named for the regatta. */
  regatta?: boolean;
  programName: string;
  /** Its week of the summer's camps, from 1, if it's a camp week. */
  campWeek?: number;
  raceTeam: boolean;
  clinic: boolean;
  coaches: Set<string>;
}

/**
 * An offering's name as the 2026 cleanup has them: "Week N" for a camp week, the season for a race team, the
 * regatta for regatta coaching, and otherwise the session's own name, or for one that only says when, its season,
 * month or dates. Each keeps a real distinguishing option, such as "Women Only", and never repeats its program's
 * name or the year.
 */
export function offeringName(o: OfferingNameInput): string {
  const programWords = o.clinic
    ? ["Opti", "Optimist", "ILCA", "Laser", "HP", "High[- ]Perf(?:ormance)?", "Clinics?"]
    : [];
  // Parentheticals go everywhere, as the maintainer asked.
  const base = cleanName(o.sessionName.replace(/\([^)]*\)/g, ""), o.coaches, [escape(o.programName), ...programWords]);
  if (o.campWeek !== undefined) {
    const extra = base
      .replace(/\([^)]*\)/g, "")
      .replace(/\bweek\s*\d+\b/gi, "")
      .replace(new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, "gi"), "")
      .replace(/[-–]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return extra === "" ? `Week ${o.campWeek}` : `Week ${o.campWeek}, ${extra}`;
  }
  if (o.raceTeam) {
    const season = seasonOf(o.startsOn);
    const extra = base
      .replace(/\brace\b|\bseason\b/gi, "")
      .replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*(\s*(and|&|\+|\/)\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*)*\b/gi, "")
      .replace(/\(\s*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (extra === "" || extra.toLowerCase() === season.toLowerCase()) return season;
    return new RegExp(`\\b${season}\\b`, "i").test(extra) ? extra : `${season}, ${extra}`;
  }
  if (o.regatta) return regattaName(base) || datedName(o.startsOn, o.endsOn ?? o.startsOn);
  // Series numbering, such as "Weekend 4/5:", goes, so its dates name it.
  const own = base.replace(/^[A-Za-z]+\s+\d+\s*\/\s*\d+\s*:\s*/, "");
  return own === "" || isDateish(own) ? datedName(o.startsOn, o.endsOn ?? o.startsOn) : own;
}

/** Whether a name is only a season or a month, which two offerings of a program in a year can share. */
export const isSeasonOrMonth = (name: string) => ["Spring", "Summer", "Fall", "Winter", ...FULL_MONTHS].includes(name);

/** Acronyms left in a name, such as NWYRC, for the maintainer to spell out or keep. Boats' names don't count. */
export function acronymsIn(name: string): string[] {
  return [...name.matchAll(/\b[A-Z]{2,}\b/g)].map((m) => m[0]).filter((w) => !["ILCA", "RS", "FJ", "JAM"].includes(w));
}
