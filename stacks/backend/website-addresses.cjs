// A Directus hook extension, mounted into Directus as-is: CommonJS, with no imports, since an
// extension's folder has no node_modules of its own.
//
// Keeps `website_addresses`, every address the public website is known by, and checks that each still works. Each
// build of the site publishes a list of its pages, calendar feeds and redirects, with the time it was built. When that
// time changes, the site has been published: this updates the rows from the list, then requests every address that
// isn't archived. `infra`'s website-addresses.ts emails an alert for the errors logged here as `website-addresses:`.

const CHECK_CRON = "*/5 * * * *";
const TIMEOUT_MS = 20_000;
// Hosting can take a moment to serve a new release everywhere, so only a second failure counts.
const RECHECK_MS = 60_000;
const AT_ONCE = 8;
const MAX_HOPS = 5;
// An alert's email names this many, and counts the rest.
const NAMED = 10;
// platform's monitoring knows a bot by a name with `bot/` in it.
const HEADERS = { "user-agent": "cyc-website-check-bot/1.0" };

const get = (fetchFn, url, redirect) =>
  fetchFn(url, { headers: HEADERS, redirect, signal: AbortSignal.timeout(TIMEOUT_MS) });

/** The site's own list, or null where the site doesn't publish one yet. */
async function siteList(siteUrl, fetchFn = fetch) {
  const response = await get(fetchFn, `${siteUrl}/addresses.json`, "follow");
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw new Error(`the site answered ${response.status} for its list of addresses`);
  const list = await response.json();
  // An empty list would mark every page gone.
  if (!list.built_at || !list.pages?.length) throw new Error("the site's list of addresses has no pages");
  return list;
}

/** What to write so the rows match the site's list. Rows added by hand keep their address and target. */
function plan(rows, list, now) {
  const listed = new Map([
    ...list.pages.map(({ url, title }) => [url, { kind: "page", title, target: null }]),
    ...list.feeds.map(({ url }) => [url, { kind: "feed", title: null, target: null }]),
    // Last, since Hosting answers an address that's both with its redirect.
    ...list.redirects.map(({ url, target }) => [url, { kind: "redirect", title: null, target }]),
  ]);
  const today = now.toISOString().slice(0, 10);
  const known = new Set(rows.map(({ url }) => url));
  const create = [...listed]
    .filter(([url]) => !known.has(url))
    .map(([url, fields]) => ({ url, ...fields, source: "site", first_seen: today }));
  const update = [];
  for (const row of rows) {
    const fields = {};
    if (!row.first_seen) fields.first_seen = today;
    if (row.source === "site") {
      const found = listed.get(row.url);
      if (found) {
        // Back on the site, so it's checked again even if someone had said it could go.
        Object.assign(fields, found, row.gone_at && { gone_at: null, archived_at: null });
      } else if (!row.gone_at) {
        fields.gone_at = now.toISOString();
      }
    }
    const changed = Object.entries(fields).filter(([field, value]) => (row[field] ?? null) !== value);
    if (changed.length > 0) update.push({ id: row.id, ...Object.fromEntries(changed) });
  }
  return { create, update };
}

/** Whether `url` is where `target` says, ignoring a last slash, and any query `target` doesn't mention. */
function isAt(url, target) {
  const [here, there] = [new URL(url), new URL(target)];
  const path = ({ pathname }) => pathname.replace(/\/$/, "");
  return (
    here.host === there.host &&
    path(here) === path(there) &&
    [...there.searchParams].every(([name, value]) => here.searchParams.get(name) === value)
  );
}

/** What's wrong with an address, or undefined when it works. */
async function problemWith(row, siteUrl, fetchFn = fetch) {
  const site = new URL(siteUrl).host;
  const target = row.kind === "redirect" ? row.target : null;
  try {
    let url = row.url;
    let arrived = !target;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (target && hop > 0 && isAt(url, target)) {
        arrived = true;
        // Another site may turn robots away, or ask for a login. Leading there is all this can promise.
        if (new URL(url).host !== site) return undefined;
      }
      const response = await get(fetchFn, url, "manual");
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        url = new URL(location, url).href;
        continue;
      }
      if (!response.ok)
        return hop === 0 ? `answers ${response.status}` : `leads to ${url}, which answers ${response.status}`;
      return arrived ? undefined : `leads to ${url}, not ${target}`;
    }
    return "redirects too many times";
  } catch (error) {
    return `doesn't answer (${error.cause?.code ?? error.name})`;
  }
}

/** Every row that doesn't work, each with its problem. */
async function broken(rows, siteUrl, fetchFn = fetch) {
  const found = [];
  const queue = [...rows];
  const work = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      const problem = await problemWith(row, siteUrl, fetchFn);
      if (problem) found.push({ row, problem });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return found;
}

/** Returns a check that does its work once after each publish. */
function checker({ siteUrl, store, logger, fetchFn = fetch, now = () => new Date(), wait }) {
  const pause = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastBuilt;
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const list = await siteList(siteUrl, fetchFn);
      if (list === null || list.built_at === lastBuilt) return;
      await store.write(plan(await store.read(), list, now()));
      const rows = (await store.read()).filter((row) => !row.archived_at);
      let failed = await broken(rows, siteUrl, fetchFn);
      if (failed.length > 0) {
        await pause(RECHECK_MS);
        failed = await broken(
          failed.map(({ row }) => row),
          siteUrl,
          fetchFn,
        );
      }
      lastBuilt = list.built_at;
      if (failed.length === 0) {
        logger.info(`website-addresses: all ${rows.length} addresses work`);
        return;
      }
      const named = failed.slice(0, NAMED).map(({ row, problem }) => `${row.url} ${problem}`);
      const more = failed.length > NAMED ? `; and ${failed.length - NAMED} more` : "";
      logger.error(`website-addresses: ${failed.length} of ${rows.length} are broken: ${named.join("; ")}${more}`);
    } catch (error) {
      // The next run tries again. The uptime check alerts when the site is down.
      logger.warn(error, "website-addresses: couldn't check the website's addresses");
    } finally {
      running = false;
    }
  };
}

function register({ schedule }, { services, database, getSchema, logger }) {
  // Written beside this file by `backend`, from ./extensions.ts.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
  const { siteUrl } = require("./config.json");
  if (!siteUrl) return;
  const items = async () =>
    new services.ItemsService("website_addresses", { schema: await getSchema(), knex: database });
  const store = {
    read: async () => (await items()).readByQuery({ limit: -1 }),
    write: async ({ create, update }) => {
      const service = await items();
      if (create.length > 0) await service.createMany(create);
      for (const { id, ...fields } of update) await service.updateOne(id, fields);
    },
  };
  schedule(CHECK_CRON, checker({ siteUrl, store, logger }));
}

module.exports = register;
module.exports.checker = checker;
module.exports.isAt = isAt;
module.exports.plan = plan;
module.exports.problemWith = problemWith;
module.exports.siteList = siteList;
