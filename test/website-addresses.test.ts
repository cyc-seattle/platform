import { describe, expect, it, vi } from "vitest";
import {
  checker,
  isAt,
  plan,
  problemWith,
  type AddressFields,
  type AddressPlan,
  type AddressRow,
  type SiteList,
} from "../stacks/backend/website-addresses.cjs";
import { addressFailure, checkBot } from "../stacks/infra/website-addresses-log.ts";

const site = "https://example.org";
const now = new Date("2026-03-01T12:00:00Z");
const list: SiteList = {
  built_at: "2026-03-01T11:55:00Z",
  pages: [
    { url: `${site}/`, title: "Home" },
    { url: `${site}/donate`, title: "Donate" },
  ],
  feeds: [{ url: `${site}/calendar.ics` }],
  redirects: [{ url: `${site}/donations`, target: `${site}/donate` }],
};
const row = (fields: Partial<AddressRow> & { url: string }): AddressRow => ({
  id: fields.url,
  kind: "page",
  source: "site",
  title: null,
  target: null,
  first_seen: "2026-01-01",
  gone_at: null,
  archived_at: null,
  ...fields,
});

/** A web of addresses: a number answers with that status, and a string redirects there. */
function web(answers: Record<string, number | string | SiteList>) {
  return vi.fn<typeof fetch>(async (input) => {
    const answer = answers[String(input)];
    if (answer === undefined) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (typeof answer === "number") return new Response(null, { status: answer });
    if (typeof answer === "string") return new Response(null, { status: 301, headers: { location: answer } });
    return Response.json(answer);
  });
}

describe("the website-addresses hook's rows", () => {
  it("start as the site's own list, dated today", () => {
    expect(plan([], list, now)).toEqual({
      create: [
        { url: `${site}/`, kind: "page", title: "Home", target: null },
        { url: `${site}/donate`, kind: "page", title: "Donate", target: null },
        { url: `${site}/calendar.ics`, kind: "feed", title: null, target: null },
        { url: `${site}/donations`, kind: "redirect", title: null, target: `${site}/donate` },
      ].map((fields) => ({ ...fields, source: "site", first_seen: "2026-03-01" })),
      update: [],
    });
  });

  it("change only where the site did", () => {
    const rows = plan([], list, now).create.map((fields) => row(fields as AddressFields));
    expect(plan(rows, list, now)).toEqual({ create: [], update: [] });
    const renamed = { ...list, pages: [list.pages[0]!, { url: `${site}/donate`, title: "Give" }] };
    expect(plan(rows, renamed, now).update).toEqual([{ id: `${site}/donate`, title: "Give" }]);
  });

  it("mark an address that dropped off the site, once", () => {
    const old = row({ url: `${site}/old` });
    expect(plan([old], list, now).update).toEqual([{ id: old.id, gone_at: now.toISOString() }]);
    expect(plan([{ ...old, gone_at: "2026-02-01T00:00:00Z" }], list, now).update).toEqual([]);
  });

  it("turn a page that's now a redirect into one", () => {
    const page = row({ url: `${site}/donations`, title: "Donations", gone_at: "2026-02-01T00:00:00Z" });
    expect(plan([page], list, now).update).toEqual([
      { id: page.id, kind: "redirect", title: null, target: `${site}/donate`, gone_at: null },
    ]);
  });

  it("check an archived address again once it's back on the site", () => {
    const back = row({
      url: `${site}/donate`,
      title: "Donate",
      gone_at: "2026-02-01T00:00:00Z",
      archived_at: "2026-02-02T00:00:00Z",
    });
    expect(plan([back], list, now).update).toEqual([{ id: back.id, gone_at: null, archived_at: null }]);
  });

  it("leave one added by hand alone, but for the day it was first seen", () => {
    const flyer = row({
      url: "https://go.example/flyer",
      kind: "redirect",
      source: "manual",
      target: `${site}/`,
      first_seen: null,
    });
    expect(plan([flyer], list, now).update).toEqual([{ id: flyer.id, first_seen: "2026-03-01" }]);
  });
});

describe("the website-addresses hook's check", () => {
  const problem = (fields: Partial<AddressRow> & { url: string }, answers: Parameters<typeof web>[0]) =>
    problemWith(row(fields), site, web(answers));
  const old = `${site}/old`;
  const redirect = { url: old, kind: "redirect", target: `${site}/new` } as const;

  it("passes a page that loads, or that leads to one that does", async () => {
    expect(await problem({ url: old }, { [old]: 200 })).toBeUndefined();
    expect(await problem({ url: old }, { [old]: "/new", [`${site}/new`]: 200 })).toBeUndefined();
  });

  it("reports a page that's missing, and a site that doesn't answer", async () => {
    expect(await problem({ url: old }, { [old]: 404 })).toBe("answers 404");
    expect(await problem({ url: old }, {})).toBe("doesn't answer (ENOTFOUND)");
  });

  it("passes a redirect that leads to its target, in one step or several", async () => {
    expect(await problem(redirect, { [old]: "/new?utm_source=a", [`${site}/new?utm_source=a`]: 200 })).toBeUndefined();
    expect(await problem(redirect, { [old]: "/mid", [`${site}/mid`]: "/new", [`${site}/new`]: 200 })).toBeUndefined();
  });

  it("reports a redirect that leads elsewhere, to a missing page, or nowhere", async () => {
    expect(await problem(redirect, { [old]: "/", [`${site}/`]: 200 })).toBe(`leads to ${site}/, not ${site}/new`);
    expect(await problem(redirect, { [old]: "/new", [`${site}/new`]: 404 })).toBe(
      `leads to ${site}/new, which answers 404`,
    );
    expect(await problem(redirect, { [old]: 200 })).toBe(`leads to ${old}, not ${site}/new`);
    expect(await problem(redirect, { [old]: "/old" })).toBe("redirects too many times");
  });

  it("doesn't request a target on another site", async () => {
    const other = { ...redirect, target: "https://other.example" };
    const fetchFn = web({ [old]: "https://other.example/" });
    expect(await problemWith(row(other), site, fetchFn)).toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("compares a query only when the target has one", () => {
    expect(isAt(`${site}/?utm_source=flyer&a=1`, site)).toBe(true);
    expect(isAt(`${site}/?utm_source=flyer&a=1`, `${site}/?utm_source=flyer`)).toBe(true);
    expect(isAt(`${site}/?utm_source=sign`, `${site}/?utm_source=flyer`)).toBe(false);
    expect(isAt(`https://other.example/`, site)).toBe(false);
  });
});

describe("the website-addresses hook's run", () => {
  function running(answers: Parameters<typeof web>[0], rows: AddressRow[] = []) {
    const store = {
      read: async () => rows,
      write: vi.fn(async ({ create, update }: AddressPlan) => {
        rows.push(...create.map((fields) => row(fields as AddressFields)));
        for (const { id, ...fields } of update)
          Object.assign(
            rows.find((r) => r.id === id)!,
            fields,
          );
      }),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const wait = vi.fn(async () => {});
    const fetchFn = web(answers);
    return {
      fetchFn,
      check: checker({ siteUrl: site, store, logger, fetchFn, now: () => now, wait }),
      logger,
      store,
      wait,
      rows,
    };
  }
  const working = {
    [`${site}/addresses.json`]: list,
    [`${site}/`]: 200,
    [`${site}/donate`]: 200,
    [`${site}/calendar.ics`]: 200,
    [`${site}/donations`]: "/donate",
  };

  it("checks once after each publish", async () => {
    const answers: Parameters<typeof web>[0] = { ...working };
    const { check, logger, store } = running(answers);
    await check();
    await check();
    expect(store.write).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls).toEqual([["website-addresses: all 4 addresses work"]]);
    answers[`${site}/addresses.json`] = { ...list, built_at: "2026-03-02T00:00:00Z" };
    await check();
    expect(store.write).toHaveBeenCalledTimes(2);
  });

  it("logs what the alert matches, naming each broken address", async () => {
    const { check, logger, wait } = running({ ...working, [`${site}/old`]: 404 }, [row({ url: `${site}/old` })]);
    await check();
    expect(wait).toHaveBeenCalledTimes(1);
    const [message] = logger.error.mock.calls[0]!;
    expect(message).toBe(`website-addresses: 1 of 5 are broken: ${site}/old answers 404`);
    expect(`[21:48:01.336] ERROR: ${message}`).toMatch(new RegExp(addressFailure));
  });

  it("says nothing of an address that works the second time", async () => {
    const answers: Parameters<typeof web>[0] = { ...working, [`${site}/donate`]: 503 };
    const { check, logger, wait } = running(answers);
    wait.mockImplementation(async () => {
      answers[`${site}/donate`] = 200;
    });
    await check();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("says who it is on every request, so the website's errors alert can leave it out", async () => {
    const { check, fetchFn } = running(working);
    await check();
    expect(fetchFn.mock.calls.length).toBeGreaterThan(4);
    for (const [, init] of fetchFn.mock.calls) {
      expect(new Headers(init?.headers).get("user-agent")).toContain(checkBot);
    }
  });

  it("skips an archived address", async () => {
    const { check, logger } = running(working, [
      row({ url: `${site}/old`, gone_at: "2026-02-01T00:00:00Z", archived_at: "2026-02-02T00:00:00Z" }),
    ]);
    await check();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("does nothing until the site publishes a list, and marks nothing gone when the list is empty", async () => {
    const none = running({ [`${site}/addresses.json`]: 404 });
    await none.check();
    expect(none.store.write).not.toHaveBeenCalled();
    expect(none.logger.warn).not.toHaveBeenCalled();
    const empty = running({ [`${site}/addresses.json`]: { ...list, pages: [] } }, [row({ url: `${site}/` })]);
    await empty.check();
    expect(empty.store.write).not.toHaveBeenCalled();
    expect(empty.logger.warn).toHaveBeenCalledTimes(1);
  });
});
