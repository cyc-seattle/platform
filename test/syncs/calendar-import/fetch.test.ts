import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchFeed, MAX_FEED_BYTES } from "../../../src/syncs/calendar-import/run.ts";

// A local server stands in for a feed's host. The sync's own check that a feed URL is https:// is the schema's.
let server: http.Server;
let base: string;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/feed.ics") res.end("BEGIN:VCALENDAR\r\nEND:VCALENDAR");
    else if (req.url === "/moved") res.writeHead(302, { Location: "/feed.ics" }).end();
    else if (req.url === "/huge") res.end(Buffer.alloc(MAX_FEED_BYTES + 1, "a"));
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("fetchFeed", () => {
  it("returns a feed's text", async () => {
    expect(await fetchFeed(`${base}/feed.ics`)).toBe("BEGIN:VCALENDAR\r\nEND:VCALENDAR");
  });

  it("refuses a redirect", async () => {
    await expect(fetchFeed(`${base}/moved`)).rejects.toThrow();
  });

  it("refuses a feed past the size cap", async () => {
    await expect(fetchFeed(`${base}/huge`)).rejects.toThrow(`more than ${MAX_FEED_BYTES} bytes`);
  });

  it("refuses an error status", async () => {
    await expect(fetchFeed(`${base}/missing`)).rejects.toThrow("404");
  });
});
