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
      for (const w of [m[1], m[2], m[3]])
        // "with September 13-14 Overnight" names no coach.
        if (w !== undefined && w.length > 1 && !new RegExp(`^${MONTH}$`, "i").test(w)) found.add(w.toLowerCase());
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
/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
const monthDay = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${ordinal(Number(date.slice(8, 10)))}`;

/** Dates in short form, as the maintainer writes them: "Jul 11th", "Jun 9th - 10th", or "Aug 31st - Sep 2nd". */
export function shortDates(start: string, end: string): string {
  if (start === end) return monthDay(start);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${monthDay(start)} - ${ordinal(Number(end.slice(8, 10)))}`;
  return `${monthDay(start)} - ${monthDay(end)}`;
}

const MONTH_NUMBER = (word: string) => MONTHS.findIndex((m) => word.toLowerCase().startsWith(m.toLowerCase())) + 1;
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Dates in a name written as the maintainer writes them: "Aug 1" is "Aug 1st", "July 11" is "Jul 11th", and
 * "Aug 7-9" is "Aug 7th - 9th". The year doesn't matter to the words.
 */
export function ordinalDates(name: string): string {
  const day = "(\\d{1,2})(?:st|nd|rd|th)?\\b(?!-day)";
  return name
    .replace(
      new RegExp(`\\b(${MONTH})\\.?\\s+${day}\\s*[-–]\\s*(${MONTH})\\.?\\s+${day}`, "gi"),
      (_, m1: string, d1: string, m2: string, d2: string) =>
        shortDates(`2000-${pad(MONTH_NUMBER(m1))}-${pad(+d1)}`, `2000-${pad(MONTH_NUMBER(m2))}-${pad(+d2)}`),
    )
    .replace(
      new RegExp(`\\b(${MONTH})\\.?\\s+${day}(?:\\s*[-–]\\s*${day})?`, "gi"),
      (_, m: string, d1: string, d2: string | undefined) =>
        shortDates(`2000-${pad(MONTH_NUMBER(m))}-${pad(+d1)}`, `2000-${pad(MONTH_NUMBER(m))}-${pad(+(d2 ?? d1))}`),
    );
}

/** A short month name standing alone, such as "Jun" in "Weekday Jun", written out; one in a date stays short. */
export function fullMonths(name: string): string {
  return name.replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?(?!\s*\d)/g, (m, short: string) => {
    const i = MONTHS.findIndex((x) => short.startsWith(x));
    return i < 0 ? m : FULL_MONTHS[i]!;
  });
}

/** The season most of the days fall in, so May to September is Summer. */
export function mainSeason(start: string, end: string): string {
  const counts = new Map<string, number>();
  for (let t = Date.parse(start); t <= Date.parse(end); t += DAY_MS) {
    const season = seasonOf(new Date(t).toISOString());
    counts.set(season, (counts.get(season) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? seasonOf(start);
}

/** A name for dates: a season if they span one, a month if they fill most of one, and otherwise the dates. */
export function datedName(start: string, end: string): string {
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (days >= 42) return mainSeason(start, end);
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
  [/bellingham/i, "Bellingham Youth Regatta"],
  [/usoda|northwest (opti )?champ/i, "USODA Northwest Championship"],
  [/pumpkin bowl/i, "Pumpkin Bowl"],
  [/turkey bowl/i, "Turkey Bowl"],
  [/\bPSSC\b/i, "PSSC Small Boat"],
  // The maintainer's: ILCA's District 22 Championship is the WIND Regatta.
  [/\bD22\b|district 22|\bWIND regatta\b/i, "WIND Regatta"],
];

/**
 * A regatta's offering's name: the regatta's short common name, with no dates, place, or series numbering. A pack
 * of regattas says what's in it.
 */
export function regattaName(name: string): string {
  const pack = name.match(/(?:(\d+)-pack|regatta pack)\s*:?\s*(.*)$/i);
  if (pack !== null) {
    const parts = pack[2]!.split(/\s*(?:\+|,|&|\band\b)\s*/).filter((p) => p !== "");
    return `${pack[1] ?? parts.length}-Pack: ${parts.map((p) => REGATTAS.find(([re]) => re.test(p))?.[1] ?? p).join(", ")}`;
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

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKDAY = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?/gi;

/** The days in a name, as plain words: "Tuesdays & Thursdays", or "Tuesdays, Wednesdays or Thursdays" for a choice. */
export function dayChoice(name: string): string | undefined {
  const days = [...name.matchAll(WEEKDAY)].map(
    (m) => `${WEEKDAYS.find((d) => d.toLowerCase().startsWith(m[1]!.toLowerCase()))!}s`,
  );
  if (days.length === 0) return undefined;
  if (days.length === 1) return days[0];
  const joiner = /\bor\b/i.test(name) ? " or " : " & ";
  return `${days.slice(0, -1).join(", ")}${joiner}${days.at(-1)}`;
}

/**
 * A choice within a season in plain words: "Full program", "Weekends only", "Drop-in", "Weekdays", "Wednesdays only",
 * or its days. None when the name says no such choice.
 */
export function optionName(name: string): string | undefined {
  const s = name.replace(/\([^)]*\)/g, " ");
  if (/entire program|full program|full summer|\ball \d+ weekends\b/i.test(name)) return "Full program";
  if (/full week/i.test(name)) return "Full week";
  // Only months, such as "July + August": the whole season.
  const months = s.match(new RegExp(`\\b${MONTH}\\b`, "gi")) ?? [];
  if (months.length >= 2 && s.replace(new RegExp(`\\b${MONTH}\\b|\\+|&|,|\\band\\b`, "gi"), "").trim() === "")
    return "Full program";
  // A dated day, such as "Saturday 15th Only", is its date, not a choice of days.
  if (/\b\d{1,2}(?:st|nd|rd|th)\b/i.test(s) && !/drop-?in/i.test(s)) return undefined;
  if (/weekends? only/i.test(s)) return "Weekends only";
  if (/drop-?ins?/i.test(s)) {
    const day = dayChoice(s.replace(/drop-?ins?/gi, ""));
    return day ? `${day.replace(/s$/, "")} drop-in` : "Drop-in";
  }
  if (/a-?la-?cart/i.test(s) && /weekdays/i.test(s)) return "Weekdays";
  const month = s.match(new RegExp(`\\b(${MONTH})\\s+only\\b`, "i"));
  if (month) {
    // "Only" is filler: "August Only Mondays and Wednesdays" is "August, Mondays & Wednesdays".
    const only = fullMonths(month[1]![0]!.toUpperCase() + month[1]!.slice(1, 3).toLowerCase());
    const days = dayChoice(s.replace(month[0], ""));
    return days ? `${only}, ${days}` : only;
  }
  // Days in parentheses count, as in "Spring Race Season (Mon+Wed)".
  const days = dayChoice(name);
  if (days) return days;
  return undefined;
}

/** Acronyms a session's name may keep: boats, and regattas' own names. */
const KEPT_ACRONYMS = new Set(["ILCA", "RS", "FJ", "JAM", "PSSC", "USODA", "WIND"]);

/**
 * Why a session's name breaks the maintainer's rules (cyc-seattle/platform#413, #430), or nothing if it keeps them:
 * no parentheses or cut-off text, no coach, acronym, place, year, filler word or program name, and a month written
 * out unless it's in a date.
 */
export function nameProblem(name: string, programName: string, coaches: Set<string>): string | undefined {
  if (name.trim() === "") return "it's empty";
  if (/\s[:;,]|,\s*,|[,:;&-]\s*$|\band\s*$|^[\s\W]/i.test(name)) return "stray punctuation or cut-off text";
  if (/\b(Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)\b\.?/.test(name)) return "a short day name";
  if (new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}\\b(?!st|nd|rd|th)`, "i").test(name)) return "a date without its ordinal";
  if (/\d\s*\/\s*\d/.test(name)) return "a fraction or series number";
  if (new RegExp(`[A-Za-z0-9]\\s+${MONTH}\\.?\\s+\\d`, "i").test(name)) return "words run into a date";
  if (/\b[A-Za-z]+\s+\d+\s*:/.test(name)) return "a series number";
  if (/\b(Ilca|Opti)\b(?!mist)/.test(name) && /\bIlca\b/.test(name)) return "a boat name in the wrong case";
  if (/[()[\]]/.test(name)) return "a parenthesis";
  if (/@/.test(name)) return "a place";
  if (/\b20\d\d\b/.test(name) && !/^20\d\d$/.test(name)) return "a year";
  if (/\b(sessions?|deposit|wk|hp|psst|nwyrc|a-?la-?cart)\b|\b1[- ](?:1|on 1)\b/i.test(name))
    return "a filler word or abbreviation";
  if (/\b\d{1,2}(?::\d{2})?\s*[ap]m\b|\b\d{1,2}-\d{1,2}\s*[ap]m\b/i.test(name)) return "a time";
  const acronyms = acronymsIn(name).filter((a) => !KEPT_ACRONYMS.has(a));
  if (acronyms.length > 0) return `an acronym (${acronyms.join(", ")})`;
  if (/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b(?!\s*\d)/.test(name)) return "a short month outside a date";
  for (const coach of coaches) if (new RegExp(`\\b${escape(coach)}\\b`, "i").test(name)) return "a coach's name";
  if (programName !== "" && name.toLowerCase().includes(programName.toLowerCase())) return "the program's name";
  return undefined;
}

const TIMES =
  /\b\d{1,2}(?::\d{2})?\s*(?:[ap]m)?\s*[-–]\s*\d{1,2}(?::\d{2})?\s*[ap]m\b|\b\d{1,2}(?::\d{2})?\s*[ap]m\b|\b\d{1,2}:\d{2}\b/gi;

/**
 * Whether a name is for one day, such as "Saturday - Sept 5th" or "1 on 1 Nov 4th 2:30pm-4:30pm": one date and no
 * range. Clubspot's end dates for such sessions are sometimes wrong, so the name's day is the one to name.
 */
export function namesOneDay(name: string): boolean {
  const s = name.replace(TIMES, " ").replace(/\b1\s*(?:on|-)\s*1\b/gi, " ");
  if (/\bweek of\b/i.test(s)) return false;
  if (/\d\s*(?:st|nd|rd|th)?\s*[-–&]\s*(?:[a-z]{3,9}\.?\s+)?\d/i.test(s)) return false;
  // "July 4th Weekend" is a holiday, not a day.
  const dates = s.match(
    new RegExp(
      `\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?![^a-z0-9]*weekend)|\\b\\d{1,2}(?:st|nd|rd|th)\\b(?![^a-z0-9]*weekend)`,
      "gi",
    ),
  );
  return dates?.length === 1;
}
