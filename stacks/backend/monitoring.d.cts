export interface MonitoringConfig {
  /** The Google Cloud project whose uptime checks it reads. */
  project: string;
  /** The account that may read all this (stacks/bootstrap/monitoring.ts). */
  serviceAccount: string;
  /** The log view of the website's failed requests. */
  logView: string;
  /** The website's domain, then each that redirects to it. */
  domains: string[];
}

export interface Problem {
  /** The page's path. */
  page: string;
  /** `not-found` a 404, `status` any other error, and the rest what a page reported from the visitor's browser. */
  kind: "not-found" | "status" | "script" | "file" | "blocked";
  /** The status, or the script's error. */
  message: string;
  /** The file that failed, or the address that was blocked. */
  source: string;
  /** The page that linked to it, if the browser said. */
  referrer: string;
  times: number;
  last_seen: string;
}

export interface WebsiteMonitoring {
  problems: Problem[] | null;
  /** By week, each from its Monday, the oldest first. */
  visitors: { week: string; visitors: number; views: number }[] | null;
  /** By day, the oldest first, for a range of 4 weeks. Null for a longer one. */
  visitors_by_day: { day: string; visitors: number; views: number }[] | null;
  pages: { path: string; title: string; views: number }[] | null;
  referrers: { source: string; visitors: number }[] | null;
  /** Visits by where they came from and the page they started on, the most first. */
  visits: {
    pages: { source: string; page: string; title: string; visits: number }[];
    /** Those that followed a link to another site, by its domain. */
    links: { source: string; page: string; domain: string; visits: number }[];
  } | null;
  domains: {
    domain: string;
    /** Null when there's no recent uptime check. */
    working: boolean | null;
    visitors: number | null;
    last_visitor: string | null;
    renews: string | null;
  }[];
}

export interface LogEntry {
  timestamp: string;
  httpRequest?: { requestUrl?: string; status?: number; referer?: string };
}
interface Report {
  rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
}
interface Series {
  resource?: { labels?: { host?: string } };
  points?: { value: { boolValue?: boolean } }[];
}

export const BOTS: string;
export const PROBES: string;
export function firstDay(weeks: number, now: number): string;
export function mondayOf(isoWeek: string): string;
export function problemsOf(entries: LogEntry[]): Problem[];
export function pagesOf(report: Report): NonNullable<WebsiteMonitoring["pages"]>;
export function visitsOf(landings: Report, clicks: Report, titles: Report): NonNullable<WebsiteMonitoring["visits"]>;
export function visitorsOf(report: Report, start: string, now: number): NonNullable<WebsiteMonitoring["visitors"]>;
export function visitorsByDayOf(
  report: Report,
  start: string,
  now: number,
): NonNullable<WebsiteMonitoring["visitors_by_day"]>;
export function uptimeOf(series: Series[]): Map<string, boolean>;

interface Request {
  accountability?: { admin?: boolean; user?: string | null } | null;
  query: Record<string, unknown>;
}
interface Response {
  status(code: number): Response;
  set(header: string, value: string): void;
  json(body: unknown): void;
}
/** The router for `config`, null where there's no Google to ask. `request` is `fetch`, and `mayRead` lets in a non-admin. */
export function routes(
  router: { get(path: string, handler: (req: Request, res: Response) => Promise<void>): void },
  config: MonitoringConfig | null,
  request: (url: string, init?: RequestInit) => Promise<globalThis.Response>,
  logger: { error(error: unknown, message: string): void },
  mayRead: (user: string) => Promise<boolean>,
  now?: () => number,
): void;
