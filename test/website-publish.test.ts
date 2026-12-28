import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appJwt,
  debounced,
  dispatch,
  latestRuns,
  listen,
  watcher,
  type WorkflowRun,
} from "../stacks/backend/website-publish.cjs";
import { publishFailure } from "../stacks/infra/website-publish-log.ts";

const config = {
  collections: ["website_pages", "website_settings"],
  watched: { clubspot_camps: ["id", "registration_closed", "public"] },
  folder: "website-folder",
  repository: "cyc-seattle/csc-website",
  workflow: "publish.yml",
  ref: "main",
  appId: "12345",
};
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

describe("the website-publish hook's App token", () => {
  it("names the App, lasts under GitHub's ten minutes, and is signed with its key", () => {
    const now = Date.UTC(2026, 0, 1);
    const [header, claims, signature] = appJwt("12345", pem, now).split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      iss: "12345",
      iat: now / 1000 - 60,
      exp: now / 1000 + 540,
    });
    expect(
      crypto.verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature!, "base64url")),
    ).toBe(true);
  });
});

describe("the website-publish hook's dispatch", () => {
  it("starts the publish workflow with a token narrowed to the repo's workflows", async () => {
    const calls: { url: string; method: string; token: string; body: unknown }[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        token: headers["authorization"]!,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      if (String(url).endsWith("/installation")) return Response.json({ id: 77 });
      if (String(url).endsWith("/access_tokens"))
        return Response.json({ token: "installation-token" }, { status: 201 });
      return new Response(null, { status: 204 });
    });
    await dispatch(config, pem, fetchFn);
    expect(calls.map(({ url, method, body }) => ({ url, method, body }))).toEqual([
      { url: "https://api.github.com/repos/cyc-seattle/csc-website/installation", method: "GET", body: undefined },
      {
        url: "https://api.github.com/app/installations/77/access_tokens",
        method: "POST",
        body: { repositories: ["csc-website"], permissions: { actions: "write" } },
      },
      {
        url: "https://api.github.com/repos/cyc-seattle/csc-website/actions/workflows/publish.yml/dispatches",
        method: "POST",
        body: { ref: "main" },
      },
    ]);
    expect(calls[2]!.token).toBe("Bearer installation-token");
  });

  it("fails when GitHub refuses", async () => {
    const fetchFn = vi.fn(async () => new Response("no", { status: 404 }));
    await expect(dispatch(config, pem, fetchFn)).rejects.toThrow(
      "GitHub answered 404 to /repos/cyc-seattle/csc-website/installation",
    );
  });
});

describe("the website-publish hook's watch", () => {
  const start = Date.UTC(2026, 0, 1, 12);
  const minutes = (n: number) => new Date(start + n * 60_000).toISOString();
  const run = (id: number, conclusion: string | null, ended: number, started = ended - 2): WorkflowRun => ({
    id,
    run_attempt: 1,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    run_started_at: minutes(started),
    updated_at: minutes(ended),
    html_url: `https://github.com/cyc-seattle/csc-website/actions/runs/${id}`,
  });

  function watching() {
    let time = start;
    let runs: WorkflowRun[] | Error = [];
    const logger = { error: vi.fn(), warn: vi.fn() };
    const check = watcher(
      async () => {
        if (runs instanceof Error) throw runs;
        return runs;
      },
      logger,
      () => time,
    );
    const at = async (minute: number, now: WorkflowRun[] | Error) => {
      time = start + minute * 60_000;
      runs = now;
      await check();
      return logger.error.mock.calls.flat();
    };
    return { at, logger };
  }

  it("reports a failed run once, with its address", async () => {
    const { at } = watching();
    const message =
      "website-publish: the website's publish failed: https://github.com/cyc-seattle/csc-website/actions/runs/1";
    expect(await at(5, [run(1, "failure", 4)])).toEqual([message]);
    expect(await at(10, [run(1, "failure", 4)])).toEqual([message]);
  });

  it("reports a run that timed out or never got going, and one that fails again when it's run again", async () => {
    const { at } = watching();
    expect(await at(5, [run(1, "timed_out", 4), run(2, "startup_failure", 4)])).toHaveLength(2);
    expect(await at(10, [{ ...run(1, "failure", 9), run_attempt: 2 }])).toHaveLength(3);
  });

  it("says nothing of a run that worked, or one a newer run replaced", async () => {
    const { at } = watching();
    expect(await at(5, [run(1, "success", 4), run(2, "cancelled", 4)])).toEqual([]);
  });

  it("reports a run that failed while Directus restarted, and none from before", async () => {
    const { at } = watching();
    expect(await at(5, [run(2, "failure", -10), run(1, "failure", -20)])).toEqual([
      expect.stringMatching(/failed: .*\/runs\/2$/),
    ]);
  });

  it("reports a run still going after 30 minutes, and not before", async () => {
    const { at } = watching();
    expect(await at(25, [run(1, null, 0, 0)])).toEqual([]);
    expect(await at(35, [run(1, null, 0, 0)])).toEqual([expect.stringMatching(/is stuck: .*\/runs\/1$/)]);
  });

  it("only warns when GitHub doesn't answer, and reports the failure it missed at the next check", async () => {
    const { at, logger } = watching();
    expect(await at(5, new Error("GitHub answered 502"))).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(await at(30, [run(1, "failure", 4)])).toHaveLength(1);
  });

  it("reads the workflow's runs with a token that can't start one", async () => {
    const bodies: unknown[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.body !== undefined) bodies.push(JSON.parse(String(init.body)));
      if (String(url).endsWith("/installation")) return Response.json({ id: 77 });
      if (String(url).endsWith("/access_tokens")) return Response.json({ token: "installation-token" });
      return Response.json({ workflow_runs: [run(1, "success", 0)] });
    });
    expect(await latestRuns(config, pem, fetchFn)).toEqual([run(1, "success", 0)]);
    expect(bodies).toEqual([{ repositories: ["csc-website"], permissions: { actions: "read" } }]);
    expect(fetchFn).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cyc-seattle/csc-website/actions/workflows/publish.yml/runs?per_page=30",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("logs what the alert matches", async () => {
    const { at } = watching();
    const [failed, stuck] = await at(35, [run(1, "failure", 4), run(2, null, 0, 0)]);
    // Directus prints an error as `[21:48:01.336] ERROR: <message>`.
    for (const message of [failed, stuck, "website-publish: couldn't start the website's publish workflow"])
      expect(`[21:48:01.336] ERROR: ${message}`).toMatch(new RegExp(publishFailure));
  });
});

describe("the website-publish hook's wait", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("publishes once, after a burst of edits goes quiet", () => {
    const run = vi.fn();
    const publish = debounced(run, 30_000, 300_000);
    for (let edit = 0; edit < 5; edit++) {
      publish();
      vi.advanceTimersByTime(10_000);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20_000);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(600_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("publishes during steady editing, and again for the edits after", () => {
    const run = vi.fn();
    const publish = debounced(run, 30_000, 300_000);
    for (let edit = 0; edit < 31; edit++) {
      publish();
      vi.advanceTimersByTime(10_000);
    }
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("the website-publish hook's events", () => {
  type Handler = (...args: unknown[]) => unknown;

  function listening(inFolder: string[] | Error) {
    const handlers = new Map<string, Handler>();
    const on = (event: string, handler: Handler) => handlers.set(event, handler);
    const publish = vi.fn();
    const logger = { error: vi.fn() };
    // Answers as knex does for `database("directus_files").whereIn("id", keys).where({ folder }).first("id")`.
    const database = () => ({
      whereIn: (_column: string, keys: string[]) => ({
        where: () => ({
          first: async () => {
            if (inFolder instanceof Error) throw inFolder;
            const id = keys.find((key) => inFolder.includes(key));
            return id === undefined ? undefined : { id };
          },
        }),
      }),
    });
    listen({ filter: on, action: on }, { database, logger }, config, publish);
    return { handlers, publish, logger };
  }

  it("publishes after any write to a website collection, and to no other", () => {
    const { handlers, publish } = listening([]);
    const items = [...handlers.keys()].filter((event) => event.includes(".items.") && event.startsWith("website_"));
    expect(items.sort()).toEqual(
      ["website_pages", "website_settings"]
        .flatMap((collection) => ["create", "delete", "sort", "update"].map((event) => `${collection}.items.${event}`))
        .sort(),
    );
    handlers.get("website_pages.items.update")!({ keys: ["1"], payload: {} });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("publishes when a row the site reads part of comes or goes, or one of the fields it reads changes", () => {
    const { handlers, publish } = listening([]);
    handlers.get("clubspot_camps.items.update")!({ keys: ["1"], payload: { synced_through: "now", quiet_runs: 2 } });
    expect(publish).not.toHaveBeenCalled();
    handlers.get("clubspot_camps.items.update")!({ keys: ["1"], payload: { public: true } });
    handlers.get("clubspot_camps.items.create")!({ key: "2", payload: {} });
    handlers.get("clubspot_camps.items.delete")!({ keys: ["2"] });
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it("publishes for a file uploaded to the Website folder, or over one in it", async () => {
    const { handlers, publish } = listening(["old"]);
    await handlers.get("files.upload")!({ key: "new", payload: { folder: "website-folder" } });
    await handlers.get("files.upload")!({ key: "old", payload: {} });
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("publishes when a file in the Website folder changes, moves in, moves out, or is deleted", async () => {
    const { handlers, publish } = listening(["in"]);
    const edited = { title: "A boat" };
    expect(await handlers.get("files.update")!(edited, { keys: ["in"] })).toBe(edited);
    await handlers.get("files.update")!({ folder: "website-folder" }, { keys: ["out"] });
    await handlers.get("files.update")!({ folder: null }, { keys: ["in"] });
    const keys = ["in"];
    expect(await handlers.get("files.delete")!(keys)).toBe(keys);
    expect(publish).toHaveBeenCalledTimes(4);
  });

  it("ignores files outside the Website folder", async () => {
    const { handlers, publish } = listening(["in"]);
    await handlers.get("files.upload")!({ key: "out", payload: { folder: "elsewhere" } });
    await handlers.get("files.update")!({ title: "A receipt" }, { keys: ["out"] });
    await handlers.get("files.delete")!(["out"]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("lets the write through when it can't check the folder", async () => {
    const { handlers, publish, logger } = listening(new Error("no database"));
    const payload = { title: "A boat" };
    expect(await handlers.get("files.update")!(payload, { keys: ["in"] })).toBe(payload);
    expect(publish).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
});
