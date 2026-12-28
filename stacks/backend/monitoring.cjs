// A Directus endpoint extension, mounted into Directus as-is: CommonJS, with no imports but Node's,
// since an extension's folder has no node_modules of its own.
//
// What Sail Team's Website section shows, at /monitoring/website, for admins, Website Readers and Website Writers. It asks Google when someone opens the
// page and stores nothing but a few minutes' answers in memory: Google Analytics for visits, Cloud Logging for problems,
// Cloud Monitoring for uptime, and each domain's registry for when it renews (docs/website.md#the-monitoring-page).

const SCOPES = ["logging.read", "monitoring.read", "analytics.readonly"].map(
  (scope) => `https://www.googleapis.com/auth/${scope}`,
);
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 20_000;
/** The ranges the page offers, in weeks. */
const WEEKS = [4, 8, 26, 52];
const LOG_PAGE = 1000;
const LOG_PAGES = 5;
const MOST_PROBLEMS = 50;
/** The most rows of visits to read: far more than the site's sources times its pages have. */
const MOST_VISITS = "5000";
/** The title of csc-website's 404 page. */
const NOT_FOUND = "Page Not Found";
/** The longest range, in weeks, that shows each day's visitors. */
const WEEKS_BY_DAY = 4;

/**
 * Addresses only a bot looking for a way in asks for, such as /wp-login.php and /.env. Cloud Logging and JavaScript both
 * read it, so it uses only what RE2 has.
 */
const PROBES =
  "^https?://[^/]+(/[^?]*)?(/[.]|/wp-|/xmlrpc|/cgi-bin|/phpmyadmin|[.](php[0-9]?|aspx?|jsp|cgi|env|sql|bak|ini|ya?ml|zip|gz|tar|rar)([/?]|$))";

/**
 * Browsers that aren't a visitor's: crawlers, AI assistants reading a page for someone, and our own tests. Cloud Logging
 * and JavaScript both read it, as with `PROBES`.
 */
const BOTS =
  "[Bb]ot/|[Cc]rawler|[Ss]pider|[Ii]ndexer|HeadlessChrome|Claude-User|ChatGPT-User|Perplexity-User|facebookexternalhit";

/** The first Monday of the last `weeks` weeks, this one included, as YYYY-MM-DD. */
function firstDay(weeks, now) {
  const today = new Date(now);
  const sinceMonday = (today.getUTCDay() + 6) % 7;
  return new Date(now - (sinceMonday + 7 * (weeks - 1)) * DAY_MS).toISOString().slice(0, 10);
}

/** An ISO week, such as 202653, to its Monday, as YYYY-MM-DD. */
function mondayOf(isoWeek) {
  const year = Number(isoWeek.slice(0, 4));
  const week = Number(isoWeek.slice(4));
  // January 4 is always in week 1.
  const fourth = Date.UTC(year, 0, 4);
  const sinceMonday = (new Date(fourth).getUTCDay() + 6) % 7;
  return new Date(fourth + ((week - 1) * 7 - sinceMonday) * DAY_MS).toISOString().slice(0, 10);
}

/** What went wrong in one of Hosting's log entries: a request that failed, or an error a page reported. */
function problemOf(entry) {
  const request = entry.httpRequest ?? {};
  let url;
  try {
    url = new URL(request.requestUrl);
  } catch {
    return undefined;
  }
  if (url.pathname === "/client-error.txt") {
    const kind = url.searchParams.get("kind");
    const page = url.searchParams.get("page") ?? "";
    // Anyone can request that address, so it takes only what the site's own script sends. The script once sent `file`
    // too, for a file that didn't load. Those came from bots that skip the pictures, and the log keeps them for a year.
    if (!["script", "blocked", "not-found"].includes(kind) || !page.startsWith("/")) return undefined;
    const message = url.searchParams.get("message") ?? "";
    const source = url.searchParams.get("source") ?? "";
    const from = url.searchParams.get("referrer") ?? "";
    const referrer = kind === "not-found" && /^https?:[/][/]/.test(from) ? from : "";
    return { page, kind, message: kind === "script" ? message : "", source, referrer };
  }
  // Nearly every 404 in the log is a bot's. The 404 page reports the ones a visitor saw, above.
  const status = Number(request.status);
  if (status === 404) return undefined;
  return {
    page: url.pathname,
    kind: "status",
    message: String(status),
    source: "",
    referrer: request.referer ?? "",
  };
}

/** Each different problem once, with how many times it happened and when it last did, the latest first. */
function problemsOf(entries) {
  const byKey = new Map();
  for (const entry of entries) {
    const problem = problemOf(entry);
    if (!problem) continue;
    const key = JSON.stringify(problem);
    const known = byKey.get(key);
    if (!known) byKey.set(key, { ...problem, times: 1, last_seen: entry.timestamp });
    else {
      known.times += 1;
      if (entry.timestamp > known.last_seen) known.last_seen = entry.timestamp;
    }
  }
  return [...byKey.values()].sort((a, b) => b.last_seen.localeCompare(a.last_seen)).slice(0, MOST_PROBLEMS);
}

/** A Google Analytics report's rows, each its dimensions then its metrics. */
const rowsOf = (report) =>
  (report.rows ?? []).map((row) => [
    ...(row.dimensionValues ?? []).map(({ value }) => value),
    ...(row.metricValues ?? []).map(({ value }) => Number(value)),
  ]);

/** 20270221 to 2027-02-21. */
const dayOf = (date) => `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;

/** Every week from `start` to now, with none left out for having no visitors. */
function visitorsOf(report, start, now) {
  const byWeek = new Map(rowsOf(report).map(([week, visitors, views]) => [mondayOf(week), { visitors, views }]));
  const weeks = [];
  for (let day = Date.parse(start); day <= now; day += 7 * DAY_MS) {
    const week = new Date(day).toISOString().slice(0, 10);
    weeks.push({ week, ...(byWeek.get(week) ?? { visitors: 0, views: 0 }) });
  }
  return weeks;
}

/** The day it is in Seattle, as YYYY-MM-DD, as Google Analytics counts the club's days. */
const today = (now) => new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

/** Every day from `start` to today, with none left out for having no visitors. */
function visitorsByDayOf(report, start, now) {
  const byDay = new Map(rowsOf(report).map(([date, visitors, views]) => [dayOf(date), { visitors, views }]));
  const days = [];
  for (let at = Date.parse(start); at <= Date.parse(today(now)); at += DAY_MS) {
    const day = new Date(at).toISOString().slice(0, 10);
    days.push({ day, ...(byDay.get(day) ?? { visitors: 0, views: 0 }) });
  }
  return days;
}

/** Views by address. A page whose title changed has a row for each, so they're added up under the title seen most. */
function pagesOf(report) {
  const byPath = new Map();
  for (const [path, title, views] of rowsOf(report)) {
    const known = byPath.get(path);
    if (known) known.views += views;
    else byPath.set(path, { path, title, views });
  }
  return [...byPath.values()].sort((a, b) => b.views - a.views).slice(0, 10);
}

/**
 * Visits by where they came from and the page they started on, and those that followed a link to another site. Each row
 * is a visit counted once, so the app can add rows up. `titles` names the pages, by the title seen most.
 */
function visitsOf(landings, clicks, titles) {
  const titleOf = new Map();
  for (const [path, title] of rowsOf(titles)) {
    // Every missing address has the same title, so those go by their address.
    const name = title.split(" | ")[0];
    if (!titleOf.has(path)) titleOf.set(path, name === NOT_FOUND ? "" : name);
  }
  return {
    pages: rowsOf(landings).map(([source, page, visits]) => ({
      source,
      page,
      title: titleOf.get(page) ?? "",
      visits,
    })),
    links: rowsOf(clicks)
      .filter(([, , domain]) => domain)
      .map(([source, page, domain, visits]) => ({ source, page, domain, visits })),
  };
}

/** Whether each host answers: false when 2 or more regions' latest checks failed, as platform's alert counts it. */
function uptimeOf(series) {
  const failing = new Map();
  for (const { resource, points } of series) {
    const host = resource?.labels?.host;
    const latest = points?.[0]?.value?.boolValue;
    if (host && latest !== undefined) failing.set(host, (failing.get(host) ?? 0) + (latest ? 0 : 1));
  }
  return new Map([...failing].map(([host, count]) => [host, count < 2]));
}

/** Google's APIs and the registries, as `config.serviceAccount`. `request` is `fetch`. */
function google(config, request, now) {
  let token;

  async function json(url, init = {}) {
    const response = await request(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    // The host only: a body could hold a token.
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    return response.json();
  }
  const post = (url, bearer, body) =>
    json(url, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  // The pod's own token, swapped for a short one of the account that may read all this.
  async function newToken() {
    const pod = await json(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "metadata-flavor": "Google" } },
    );
    const { accessToken, expireTime } = await post(
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${config.serviceAccount}:generateAccessToken`,
      pod.access_token,
      { scope: SCOPES },
    );
    return { value: accessToken, until: Date.parse(expireTime) - 5 * 60 * 1000 };
  }
  async function bearer() {
    // Every section asks at once, so they share the one request.
    if (!token || (token.until !== undefined && token.until <= now())) {
      const pending = { promise: newToken() };
      token = pending;
      pending.promise.then(
        ({ until }) => (pending.until = until),
        () => {
          if (token === pending) token = undefined;
        },
      );
    }
    return (await token.promise).value;
  }

  let property;
  /** The one Google Analytics property the account was given, so no one has to look up its number. */
  async function analyticsProperty() {
    if (property) return property;
    const { accountSummaries = [] } = await json(
      "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
      { headers: { authorization: `Bearer ${await bearer()}` } },
    );
    const properties = accountSummaries.flatMap((a) => a.propertySummaries ?? []).map((p) => p.property);
    if (properties.length !== 1) {
      throw new Error(`${config.serviceAccount} can view ${properties.length} Google Analytics properties, not 1`);
    }
    return (property = properties[0]);
  }

  return {
    async reports(requests) {
      const url = `https://analyticsdata.googleapis.com/v1beta/${await analyticsProperty()}:batchRunReports`;
      return (await post(url, await bearer(), { requests })).reports;
    },
    async failures(start) {
      const entries = [];
      let pageToken;
      for (let page = 0; page < LOG_PAGES; page += 1) {
        const answer = await post("https://logging.googleapis.com/v2/entries:list", await bearer(), {
          resourceNames: [config.logView],
          filter: `timestamp>="${start}T00:00:00Z"\nNOT httpRequest.status=404\nNOT httpRequest.requestUrl=~"${PROBES}"\nNOT (httpRequest.requestUrl:"/client-error.txt?" AND httpRequest.userAgent=~"${BOTS}")`,
          orderBy: "timestamp desc",
          pageSize: LOG_PAGE,
          ...(pageToken && { pageToken }),
        });
        entries.push(...(answer.entries ?? []));
        pageToken = answer.nextPageToken;
        if (!pageToken) break;
      }
      return entries;
    },
    async uptime() {
      const query = new URLSearchParams({
        filter: 'metric.type="monitoring.googleapis.com/uptime_check/check_passed" AND resource.type="uptime_url"',
        "interval.startTime": new Date(now() - 15 * 60 * 1000).toISOString(),
        "interval.endTime": new Date(now()).toISOString(),
      });
      const { timeSeries = [] } = await json(
        `https://monitoring.googleapis.com/v3/projects/${config.project}/timeSeries?${query}`,
        { headers: { authorization: `Bearer ${await bearer()}` } },
      );
      return uptimeOf(timeSeries);
    },
    async renews(domain) {
      const registry = domain.endsWith(".com")
        ? "https://rdap.verisign.com/com/v1"
        : "https://rdap.publicinterestregistry.org/rdap";
      const { events = [] } = await json(`${registry}/domain/${domain}`);
      return events.find((e) => e.eventAction === "expiration")?.eventDate?.slice(0, 10) ?? null;
    },
  };
}

/** Keeps each key's answer for `ms`, and forgets one that failed. */
function cached(ms, now) {
  const kept = new Map();
  return (key, load) => {
    const known = kept.get(key);
    if (known && now() - known.at < ms) return known.answer;
    const answer = load();
    kept.set(key, { at: now(), answer });
    answer.catch(() => {
      if (kept.get(key)?.answer === answer) kept.delete(key);
    });
    return answer;
  };
}

/** The page's sections. One that Google didn't answer is null, so the rest still show. */
function website(config, api, logger, now) {
  const [main, ...others] = config.domains;
  const minutes = cached(CACHE_MS, now);
  const daily = cached(DAY_MS, now);

  const bySource = (dimensions, extra) => ({
    dimensions: dimensions.map((name) => ({ name })),
    metrics: [{ name: "activeUsers" }],
    dimensionFilter: { filter: { fieldName: "sessionSource", inListFilter: { values: others } } },
    ...extra,
  });

  async function visitors(weeks) {
    const start = firstDay(weeks, now());
    const dateRanges = [{ startDate: start, endDate: "today" }];
    // The earliest day Google Analytics takes, so a domain with no last visitor has never had one.
    const everRanges = [{ startDate: "2015-08-14", endDate: "today" }];
    const users = [{ name: "activeUsers" }];
    const byUsers = [{ metric: { metricName: "activeUsers" }, desc: true }];
    const byDate = [{ dimension: { dimensionName: "date" }, desc: true }];
    const [[byWeek, pages, referrers, domains, total], [last, lastBySource, byDay]] = await Promise.all([
      api.reports([
        {
          dateRanges,
          dimensions: [{ name: "isoYearIsoWeek" }],
          metrics: [...users, { name: "screenPageViews" }],
        },
        {
          dateRanges,
          dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
          metrics: [{ name: "screenPageViews" }],
          orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
          limit: "100",
        },
        { dateRanges, dimensions: [{ name: "sessionSource" }], metrics: users, orderBys: byUsers, limit: "10" },
        bySource(["sessionSource"], { dateRanges }),
        // With no dimension, Google counts each visitor once.
        { dateRanges, metrics: users },
      ]),
      api.reports([
        { dateRanges: everRanges, dimensions: [{ name: "date" }], metrics: users, orderBys: byDate, limit: "1" },
        bySource(["sessionSource", "date"], { dateRanges: everRanges, orderBys: byDate }),
        ...(weeks <= WEEKS_BY_DAY
          ? [{ dateRanges, dimensions: [{ name: "date" }], metrics: [...users, { name: "screenPageViews" }] }]
          : []),
      ]),
    ]);
    const byDomain = new Map(rowsOf(domains));
    byDomain.set(main, rowsOf(total)[0]?.[0] ?? 0);
    const lastVisit = new Map();
    for (const [source, date] of rowsOf(lastBySource)) if (!lastVisit.has(source)) lastVisit.set(source, dayOf(date));
    const lastMain = rowsOf(last)[0]?.[0];
    if (lastMain) lastVisit.set(main, dayOf(lastMain));
    return {
      visitors: visitorsOf(byWeek, start, now()),
      visitorsByDay: byDay ? visitorsByDayOf(byDay, start, now()) : null,
      pages: pagesOf(pages),
      referrers: rowsOf(referrers).map(([source, count]) => ({ source, visitors: count })),
      byDomain: { visitors: byDomain, lastVisit },
    };
  }

  async function visitsBySource(weeks) {
    const dateRanges = [{ startDate: firstDay(weeks, now()), endDate: "today" }];
    // Visits add up across sources and pages. Visitors don't: one who comes twice would count twice.
    const metrics = [{ name: "sessions" }];
    const orderBys = [{ metric: { metricName: "sessions" }, desc: true }];
    const [landings, clicks, titles] = await api.reports([
      {
        dateRanges,
        dimensions: [{ name: "sessionSource" }, { name: "landingPage" }],
        metrics,
        orderBys,
        limit: MOST_VISITS,
      },
      {
        dateRanges,
        dimensions: [{ name: "sessionSource" }, { name: "landingPage" }, { name: "linkDomain" }],
        metrics,
        // Google's own event for a link that leaves the site.
        dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: "click" } } },
        orderBys,
        limit: MOST_VISITS,
      },
      {
        dateRanges,
        dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
        metrics: [{ name: "screenPageViews" }],
        orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
        limit: MOST_VISITS,
      },
    ]);
    return visitsOf(landings, clicks, titles);
  }

  const orNull = (what, promise) =>
    promise.catch((error) => {
      logger.error(error, `monitoring: couldn't read ${what}`);
      return null;
    });

  return async (weeks) => {
    const [seen, visits, failures, uptime, renews] = await Promise.all([
      orNull(
        "Google Analytics",
        minutes(`visitors ${weeks}`, () => visitors(weeks)),
      ),
      orNull(
        "visits by source",
        minutes(`visits by source ${weeks}`, () => visitsBySource(weeks)),
      ),
      orNull(
        "the website's log",
        minutes(`failures ${weeks}`, () => api.failures(firstDay(weeks, now()))),
      ),
      orNull(
        "uptime",
        minutes("uptime", () => api.uptime()),
      ),
      Promise.all(
        config.domains.map((domain) =>
          orNull(
            `when ${domain} renews`,
            daily(domain, () => api.renews(domain)),
          ),
        ),
      ),
    ]);
    return {
      problems: failures && problemsOf(failures),
      visitors: seen && seen.visitors,
      visitors_by_day: seen && seen.visitorsByDay,
      pages: seen && seen.pages,
      referrers: seen && seen.referrers,
      visits,
      domains: config.domains.map((domain, i) => ({
        domain,
        working: uptime?.get(domain) ?? null,
        visitors: seen && (seen.byDomain.visitors.get(domain) ?? 0),
        last_visitor: seen && (seen.byDomain.lastVisit.get(domain) ?? null),
        renews: renews[i],
      })),
    };
  };
}

/** The policies that show the website's visitors and problems. A group gives them, so they're on the user's own login. */
const POLICIES = ["Website Reader", "Website Writer"];

/** Whether this user holds one of `POLICIES`, by the database. */
const holdsPolicy = (database) => async (user) => {
  const held = await database("directus_access")
    .join("directus_policies", "directus_policies.id", "directus_access.policy")
    .where("directus_access.user", user)
    .whereIn("directus_policies.name", POLICIES)
    .first("directus_access.id");
  return held !== undefined;
};

/**
 * The router for `config`, which is null where there's no Google to ask, such as CI. `mayRead` says whether a user who
 * isn't an admin may see it.
 */
function routes(router, config, request, logger, mayRead, now = Date.now) {
  const load = config && website(config, google(config, request, now), logger, now);
  router.get("/website", async (req, res) => {
    const refuse = (status, code, message) => res.status(status).json({ errors: [{ message, extensions: { code } }] });
    const { admin, user } = req.accountability ?? {};
    if (admin !== true && !(user && (await mayRead(user)))) {
      return refuse(403, "FORBIDDEN", "Only an admin, a Website Reader or a Website Writer can see monitoring.");
    }
    if (!load) return refuse(503, "SERVICE_UNAVAILABLE", "Monitoring isn't set up here.");
    const weeks = Number(req.query.weeks ?? 8);
    if (!WEEKS.includes(weeks)) {
      return refuse(400, "INVALID_QUERY", `"weeks" is one of ${WEEKS.join(", ")}.`);
    }
    // A visitor's own data never leaves the logs, but the figures aren't for a shared cache either.
    res.set("Cache-Control", "no-store");
    return res.json({ data: await load(weeks) });
  });
}

module.exports = {
  id: "monitoring",
  handler: (router, { logger, database }) => {
    // Written beside this file by `backend`, from its stack config.
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
    const config = require("./config.json");
    routes(router, config, (url, init) => fetch(url, init), logger, holdsPolicy(database));
  },
};
module.exports.BOTS = BOTS;
module.exports.PROBES = PROBES;
module.exports.firstDay = firstDay;
module.exports.mondayOf = mondayOf;
module.exports.problemsOf = problemsOf;
module.exports.pagesOf = pagesOf;
module.exports.visitsOf = visitsOf;
module.exports.visitorsOf = visitorsOf;
module.exports.visitorsByDayOf = visitorsByDayOf;
module.exports.uptimeOf = uptimeOf;
module.exports.routes = routes;
