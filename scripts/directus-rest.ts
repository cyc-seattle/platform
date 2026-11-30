// The REST client and the reviewed-plan apply that the hand-run catalog scripts share (cyc-seattle/platform#430).
import fs from "node:fs";

export type Operation =
  | { op: "create"; collection: string; row: Record<string, unknown> & { id: string } }
  | { op: "update"; collection: string; id: string; patch: Record<string, unknown> }
  | { op: "updateMany"; collection: string; ids: string[]; patch: Record<string, unknown> }
  | { op: "delete"; collection: string; id: string }
  | { op: "unfreeze"; id: string }
  | { op: "refreeze"; id: string };

export async function directus(): Promise<{
  get: <T>(collection: string, fields: string[], filter?: object) => Promise<T[]>;
  send: (method: string, path: string, body?: unknown) => Promise<Response>;
}> {
  const base = process.env["DIRECTUS_URL"];
  const token = process.env["DIRECTUS_TOKEN"];
  if (!base || !token) throw new Error("Set DIRECTUS_URL and DIRECTUS_TOKEN.");
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const get = async <T>(collection: string, fields: string[], filter?: object): Promise<T[]> => {
    const query = `limit=-1&fields=${fields.join(",")}${filter ? `&filter=${encodeURIComponent(JSON.stringify(filter))}` : ""}`;
    const response = await send("GET", `/items/${collection}?${query}`);
    if (!response.ok) throw new Error(`GET ${collection}: ${response.status} ${await response.text()}`);
    return ((await response.json()) as { data: T[] }).data;
  };
  return { get, send };
}

/** Applies a reviewed plan in order. A row that exists is skipped; a Financial Plan already a draft stays one. */
export async function apply(file: string): Promise<void> {
  const { operations } = JSON.parse(fs.readFileSync(file, "utf8")) as { operations: Operation[] };
  const { send: raw } = await directus();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  // Directus answers 502 to 504 while it's busy; wait and send it again. A second between writes keeps it calm.
  const send = async (method: string, path: string, body?: unknown) => {
    for (let wait = 2000; ; wait *= 2) {
      const r = await raw(method, path, body);
      if (![502, 503, 504].includes(r.status) || wait > 64000) {
        if (method !== "GET") await sleep(1000);
        return r;
      }
      process.stdout.write(`${method} ${path}: ${r.status}, trying again in ${wait / 1000}s\n`);
      await sleep(wait);
    }
  };
  const must = async (what: string, response: Promise<Response>) => {
    const r = await response;
    if (!r.ok) throw new Error(`${what}: ${r.status} ${await r.text()}`);
    return r;
  };
  for (const o of operations) {
    if (o.op === "create") {
      if ((await send("GET", `/items/${o.collection}/${o.row.id}?fields=id`)).ok) continue;
      await must(`create ${o.collection} ${o.row.id}`, send("POST", `/items/${o.collection}`, o.row));
    } else if (o.op === "updateMany") {
      await must(
        `update ${o.collection} ×${o.ids.length}`,
        send("PATCH", `/items/${o.collection}`, { keys: o.ids, data: o.patch }),
      );
    } else if (o.op === "update") {
      await must(`update ${o.collection} ${o.id}`, send("PATCH", `/items/${o.collection}/${o.id}`, o.patch));
    } else if (o.op === "delete") {
      if (!(await send("GET", `/items/${o.collection}/${o.id}?fields=id`)).ok) continue;
      await must(`delete ${o.collection} ${o.id}`, send("DELETE", `/items/${o.collection}/${o.id}`));
    } else {
      const r = await must(`read ${o.id}`, send("GET", `/items/financial_plans/${o.id}?fields=status`));
      const { status } = ((await r.json()) as { data: { status: string } }).data;
      const want = o.op === "unfreeze" ? "draft" : "frozen";
      if (status !== want)
        await must(`${o.op} ${o.id}`, send("PATCH", `/items/financial_plans/${o.id}`, { status: want }));
    }
  }
  process.stdout.write(`Applied ${operations.length} operations.\n`);
}
