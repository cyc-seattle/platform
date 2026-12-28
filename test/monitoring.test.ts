import { describe, expect, it } from "vitest";
import {
  BOTS,
  firstDay,
  mondayOf,
  pagesOf,
  PROBES,
  problemsOf,
  routes,
  uptimeOf,
  visitorsByDayOf,
  visitorsOf,
  visitsOf,
  type MonitoringConfig,
} from "../stacks/backend/monitoring.cjs";

const site = "https://example.org";
const config: MonitoringConfig = {
  project: "example-project",
  serviceAccount: "website-monitor@example.com",
  logView: "projects/example-project/locations/global/buckets/website-problems/views/_AllLogs",
  domains: ["example.org", "example.com"],
};
// A Wednesday.
const start = Date.parse("2027-02-24T18:00:00Z");
const row = (dimensions: string[], ...metrics: number[]) => ({
  dimensionValues: dimensions.map((value) => ({ value })),
  metricValues: metrics.map((n) => ({ value: String(n) })),
});

describe("weeks", () => {
  it("start on Monday, and count this one", () => {
    expect(firstDay(1, start)).toBe("2027-02-22");
    expect(firstDay(8, start)).toBe("2027-01-04");
    expect(firstDay(1, Date.parse("2027-02-28T12:00:00Z"))).toBe("2027-02-22");
  });

  it.each([
    ["202701", "2027-01-04"],
    ["202653", "2026-12-28"],
    ["202501", "2024-12-30"],
  ])("reads ISO week %s as the week of %s", (week, monday) => {
    expect(mondayOf(week)).toBe(monday);
  });

  it("show a week with no visitors as 0", () => {
    const report = { rows: [row(["202706"], 5, 12), row(["202708"], 7, 20)] };
    expect(visitorsOf(report, "2027-02-08", start)).toEqual([
      { week: "2027-02-08", visitors: 5, views: 12 },
      { week: "2027-02-15", visitors: 0, views: 0 },
      { week: "2027-02-22", visitors: 7, views: 20 },
    ]);
  });
});

describe("days", () => {
  it("show one with no visitors as 0, up to today in Seattle", () => {
    const report = { rows: [row(["20270224"], 7, 20), row(["20270222"], 5, 12)] };
    // Still Wednesday in Seattle, and Thursday in UTC.
    expect(visitorsByDayOf(report, "2027-02-22", Date.parse("2027-02-25T04:00:00Z"))).toEqual([
      { day: "2027-02-22", visitors: 5, views: 12 },
      { day: "2027-02-23", visitors: 0, views: 0 },
      { day: "2027-02-24", visitors: 7, views: 20 },
    ]);
  });
});

describe("problems", () => {
  const entry = (requestUrl: string, status: number, timestamp: string, referer?: string) => ({
    timestamp,
    httpRequest: { requestUrl, status, ...(referer && { referer }) },
  });

  const notFound = (page: string, referrer: string) =>
    `${site}/client-error.txt?${new URLSearchParams({ kind: "not-found", page, referrer })}`;

  it("leave out a 404 in the log, since only the 404 page knows a visitor saw it", () => {
    expect(problemsOf([entry(`${site}/settings.json`, 404, "2027-02-24T10:00:00Z")])).toEqual([]);
  });

  it("take a missing page's referrer only when it's a web address", () => {
    const at = "2027-02-24T10:00:00Z";
    expect(problemsOf([entry(notFound("/learn-to-row", "javascript:alert(1)"), 200, at)])).toMatchObject([
      { page: "/learn-to-row", kind: "not-found", referrer: "" },
    ]);
  });

  it("count the same one once, from the latest", () => {
    const from = `${site}/adult-sailing`;
    expect(
      problemsOf([
        entry(notFound("/learn-to-row", from), 200, "2027-02-23T10:00:00Z"),
        entry(notFound("/learn-to-row", from), 200, "2027-02-24T10:00:00Z"),
        entry(`${site}/donate`, 500, "2027-02-24T11:00:00Z"),
      ]),
    ).toEqual([
      {
        page: "/donate",
        kind: "status",
        message: "500",
        source: "",
        referrer: "",
        times: 1,
        last_seen: "2027-02-24T11:00:00Z",
      },
      {
        page: "/learn-to-row",
        kind: "not-found",
        message: "",
        source: "",
        referrer: from,
        times: 2,
        last_seen: "2027-02-24T10:00:00Z",
      },
    ]);
  });

  it("read what a page reported from a visitor's browser", () => {
    const report = new URLSearchParams({
      kind: "blocked",
      page: "/summer-camps",
      message: "script-src-elem",
      source: "https://example.com/a.js",
    });
    expect(problemsOf([entry(`${site}/client-error.txt?${report}`, 200, "2027-02-24T10:00:00Z")])).toMatchObject([
      { page: "/summer-camps", kind: "blocked", message: "", source: "https://example.com/a.js" },
    ]);
  });

  it("leave out a report the site's script didn't send, and an entry with no address", () => {
    const at = "2027-02-24T10:00:00Z";
    expect(
      problemsOf([
        entry(`${site}/client-error.txt?kind=other&page=/`, 200, at),
        entry(`${site}/client-error.txt?kind=file&page=/&source=/_astro/dock.webp`, 200, at),
        entry(`${site}/client-error.txt?kind=script&page=javascript:alert(1)`, 200, at),
        { timestamp: at },
      ]),
    ).toEqual([]);
  });

  it.each(["/wp-login.php", "/blog/wp-includes/a.xml", "/.env", "/old/.git/config", "/admin.php?x=1", "/backup.zip"])(
    "leave out %s, which only a bot asks for",
    (path) => expect(`${site}${path}`).toMatch(new RegExp(PROBES)),
  );

  it.each([
    "/donate",
    "/event-details/spring-social",
    "/_astro/dock.webp",
    "/calendar.ics",
    "/client-error.txt?kind=a",
  ])("keep %s", (path) => expect(`${site}${path}`).not.toMatch(new RegExp(PROBES)));
});

describe("browser error reports", () => {
  const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)";

  it.each([
    "Claude-User",
    `${chrome} HeadlessChrome/159.0.0.0 Safari/537.36`,
    `${chrome} Chrome/159.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1)`,
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  ])("from %s don't count", (agent) => expect(agent).toMatch(new RegExp(BOTS)));

  it.each([
    `${chrome} Chrome/159.0.0.0 Safari/537.36`,
    "Mozilla/5.0 (iPhone; CPU iPhone OS 20_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/20.1 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0",
  ])("from %s count", (agent) => expect(agent).not.toMatch(new RegExp(BOTS)));
});

it("a page whose title changed is one page", () => {
  expect(
    pagesOf({ rows: [row(["/", "Home"], 9), row(["/donate", "Donate"], 8), row(["/donate", "Give"], 3)] }),
  ).toEqual([
    { path: "/donate", title: "Donate", views: 11 },
    { path: "/", title: "Home", views: 9 },
  ]);
});

it("visits name each page by its title, and a missing address by itself", () => {
  const title = (name: string) => `${name} | CYC Community Sailing Center`;
  expect(
    visitsOf(
      { rows: [row(["google", "/donate"], 9), row(["(direct)", "/old"], 2)] },
      { rows: [row(["google", "/donate", "www.paypal.com"], 4), row(["google", "/donate", ""], 1)] },
      {
        rows: [
          row(["/donate", title("Donate")], 12),
          row(["/donate", title("Give")], 3),
          row(["/old", title("Page Not Found")], 2),
        ],
      },
    ),
  ).toEqual({
    pages: [
      { source: "google", page: "/donate", title: "Donate", visits: 9 },
      { source: "(direct)", page: "/old", title: "", visits: 2 },
    ],
    links: [{ source: "google", page: "/donate", domain: "www.paypal.com", visits: 4 }],
  });
});

it("a domain is down when 2 regions can't reach it, not 1", () => {
  const check = (host: string, boolValue: boolean) => ({
    resource: { labels: { host } },
    points: [{ value: { boolValue } }, { value: { boolValue: !boolValue } }],
  });
  const uptime = uptimeOf([
    check("example.org", false),
    check("example.org", true),
    check("example.com", false),
    check("example.com", false),
  ]);
  expect(Object.fromEntries(uptime)).toEqual({ "example.org": true, "example.com": false });
});

/** Answers as Google would, and records each request. `down` names a host that answers 500. */
function harness({ settings = config, down = "" }: { settings?: MonitoringConfig | null; down?: string } = {}) {
  const requests: { url: string; authorization: string | undefined; body: any }[] = [];
  const errors: string[] = [];
  let now = start;
  const request = async (address: string, init: RequestInit = {}) => {
    const url = new URL(address);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url: address, authorization: (init.headers as any)?.authorization, body });
    if (url.host === down) return new Response("no", { status: 500 });
    const answers: Record<string, () => unknown> = {
      "metadata.google.internal": () => ({ access_token: "pod" }),
      "iamcredentials.googleapis.com": () => ({
        accessToken: "monitor",
        expireTime: new Date(now + 60 * 60 * 1000).toISOString(),
      }),
      "analyticsadmin.googleapis.com": () => ({
        accountSummaries: [{ propertySummaries: [{ property: "properties/1" }] }],
      }),
      "analyticsdata.googleapis.com": () => ({
        reports: body.requests.some((r: any) => r.dimensions?.[1]?.name === "landingPage")
          ? [
              { rows: [row(["google", "/"], 5)] },
              { rows: [row(["google", "/", "www.instagram.com"], 2)] },
              { rows: [row(["/", "Home"], 20)] },
            ]
          : body.requests.length === 5
            ? [
                { rows: [row(["202708"], 7, 20)] },
                { rows: [row(["/", "Home"], 20)] },
                { rows: [row(["google"], 4)] },
                { rows: [row(["example.com"], 2)] },
                { rows: [row([], 6)] },
              ]
            : [
                { rows: [row(["20270224"], 1)] },
                { rows: [row(["example.com", "20270221"], 1), row(["example.com", "20270102"], 1)] },
                ...(body.requests.length === 3 ? [{ rows: [row(["20270224"], 3, 9)] }] : []),
              ],
      }),
      "logging.googleapis.com": () => ({
        entries: [
          {
            timestamp: "2027-02-24T10:00:00Z",
            httpRequest: { requestUrl: `${site}/client-error.txt?kind=not-found&page=/learn-to-row`, status: 200 },
          },
        ],
      }),
      "monitoring.googleapis.com": () => ({
        timeSeries: [{ resource: { labels: { host: "example.org" } }, points: [{ value: { boolValue: true } }] }],
      }),
    };
    const registry = () => ({ events: [{ eventAction: "expiration", eventDate: "2027-08-17T19:04:08Z" }] });
    return Response.json((answers[url.host] ?? registry)());
  };
  let handler: ((req: any, res: any) => Promise<void>) | undefined;
  routes(
    { get: (_path, h) => (handler = h) },
    settings,
    request,
    { error: (_e, m) => errors.push(m) },
    async (user) => user === "reader",
    () => now,
  );
  const get = async (admin: boolean, query: Record<string, string> = {}, user = "someone") => {
    const answer = { status: 200, body: undefined as any };
    const res = {
      status: (code: number) => ((answer.status = code), res),
      set: () => {},
      json: (body: unknown) => void (answer.body = body),
    };
    await handler!({ accountability: { admin, user }, query }, res);
    return answer;
  };
  return { get, requests, errors, later: (ms: number) => (now += ms) };
}

describe("/monitoring/website", () => {
  it("answers an admin with every section", async () => {
    const { status, body } = await harness().get(true);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      problems: [{ page: "/learn-to-row", kind: "not-found", times: 1 }],
      pages: [{ path: "/", title: "Home", views: 20 }],
      referrers: [{ source: "google", visitors: 4 }],
      visits: {
        pages: [{ source: "google", page: "/", title: "Home", visits: 5 }],
        links: [{ source: "google", page: "/", domain: "www.instagram.com", visits: 2 }],
      },
      domains: [
        { domain: "example.org", working: true, visitors: 6, last_visitor: "2027-02-24", renews: "2027-08-17" },
        { domain: "example.com", working: null, visitors: 2, last_visitor: "2027-02-21", renews: "2027-08-17" },
      ],
    });
    expect(body.data.visitors).toHaveLength(8);
  });

  it("answers someone whose policy lets them read it", async () => {
    expect((await harness().get(false, {}, "reader")).status).toBe(200);
  });

  it("gives each day's visitors for 4 weeks, and only each week's for longer", async () => {
    const { data } = (await harness().get(true, { weeks: "4" })).body;
    expect(data.visitors_by_day).toHaveLength(24);
    expect(data.visitors_by_day.at(-1)).toEqual({ day: "2027-02-24", visitors: 3, views: 9 });
    expect((await harness().get(true, { weeks: "8" })).body.data.visitors_by_day).toBeNull();
  });

  it("refuses anyone else, and asks Google nothing", async () => {
    const { get, requests } = harness();
    expect((await get(false)).status).toBe(403);
    expect(requests).toEqual([]);
  });

  it("refuses a range the page doesn't offer", async () => {
    expect((await harness().get(true, { weeks: "500" })).status).toBe(400);
  });

  it("says it isn't set up where there's no Google", async () => {
    expect((await harness({ settings: null }).get(true)).status).toBe(503);
  });

  it("reads only the website's problems, as the account that may", async () => {
    const { get, requests } = harness();
    await get(true, { weeks: "4" });
    const logs = requests.filter(({ url }) => url.includes("logging.googleapis.com"));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ authorization: "Bearer monitor", body: { resourceNames: [config.logView] } });
    expect(logs[0]!.body.filter).toContain('timestamp>="2027-02-01T00:00:00Z"');
    expect(requests.filter(({ url }) => url.includes("generateAccessToken"))).toHaveLength(1);
  });

  it("asks again only after 5 minutes", async () => {
    const { get, requests, later } = harness();
    await get(true);
    const once = requests.length;
    later(4 * 60 * 1000);
    await get(true);
    expect(requests).toHaveLength(once);
    later(2 * 60 * 1000);
    await get(true);
    expect(requests.length).toBeGreaterThan(once);
  });

  it("still shows the rest when Google Analytics doesn't answer, and tries it again next time", async () => {
    const { get, errors, requests } = harness({ down: "analyticsdata.googleapis.com" });
    const { status, body } = await get(true);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ visitors: null, pages: null, referrers: null, visits: null, problems: [{}] });
    expect(body.data.domains[0]).toMatchObject({ working: true, visitors: null });
    expect(errors.sort()).toEqual([
      "monitoring: couldn't read Google Analytics",
      "monitoring: couldn't read visits by source",
    ]);
    const once = requests.length;
    await get(true);
    expect(requests.length).toBeGreaterThan(once);
  });
});
