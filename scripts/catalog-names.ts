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
    return boat === undefined
      ? {
          name: "Regatta Coaching",
          rule: "Regatta coaching.",
          undecided: "Its names carry no boat, for Opti or ILCA Regatta Support.",
        }
      : { name: `${boat} Regatta Support`, rule: `Regatta coaching, named as the 2026 programs are${fromSession}.` };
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
    const words = bare.replace(/\s+sailing$/i, "");
    return { name: words.split(" ").length > 1 ? words : bare, rule: "A summer camp, with no boat." };
  }
  if (/^race team$/i.test(className.trim())) {
    const team = campName.replace(/^(spring|summer|fall|winter)?\s*20\d\d\s+/i, "").trim();
    return {
      name: team,
      rule: "A race team, named for its camp.",
      undecided: "Named for its camp, which says Laser, not ILCA.",
    };
  }
  return undefined;
}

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

export interface OfferingNameInput {
  sessionName: string;
  startsOn: string;
  programName: string;
  /** Its week of the summer's camps, from 1, if it's a camp week. */
  campWeek?: number;
  raceTeam: boolean;
  clinic: boolean;
  coaches: Set<string>;
}

/**
 * An offering's name as the 2026 cleanup has them: "Week N" for a camp week, the season for a race team, and
 * otherwise the session's own name. Each keeps a real distinguishing option, such as "Women Only" or a regatta,
 * and never repeats its program's name or the year.
 */
export function offeringName(o: OfferingNameInput): string {
  const programWords = o.clinic
    ? ["Opti", "Optimist", "ILCA", "Laser", "HP", "High[- ]Perf(?:ormance)?", "Clinics?"]
    : [];
  const base = cleanName(o.sessionName, o.coaches, [escape(o.programName), ...programWords]);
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
  return base === "" ? o.startsOn : base;
}

/** Acronyms left in a name, such as NWYRC, for the maintainer to spell out or keep. Boats' names don't count. */
export function acronymsIn(name: string): string[] {
  return [...name.matchAll(/\b[A-Z]{2,}\b/g)].map((m) => m[0]).filter((w) => !["ILCA", "RS", "FJ"].includes(w));
}
