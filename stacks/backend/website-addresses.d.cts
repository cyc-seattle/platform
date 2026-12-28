/** What the hook reads from its config.json. Without a site, it does nothing. */
export interface WebsiteAddressesConfig {
  siteUrl: string | null;
}
/** A row of `website_addresses`, without its ID. */
export interface AddressFields {
  url: string;
  kind: "page" | "redirect" | "feed";
  source: "site" | "manual";
  title: string | null;
  target: string | null;
  first_seen: string | null;
  gone_at: string | null;
  archived_at: string | null;
}
export type AddressRow = AddressFields & { id: string };
/** The list each build of the site publishes at /addresses.json (cyc-seattle/csc-website). */
export interface SiteList {
  built_at: string;
  pages: { url: string; title: string }[];
  feeds: { url: string }[];
  redirects: { url: string; target: string }[];
}
export interface AddressPlan {
  create: Partial<AddressFields>[];
  update: (Partial<AddressFields> & { id: string })[];
}
/** The site's own list, or null where the site doesn't publish one yet. */
export function siteList(siteUrl: string, fetchFn?: typeof fetch): Promise<SiteList | null>;
/** What to write so the rows match the site's list. Rows added by hand keep their address and target. */
export function plan(rows: AddressRow[], list: SiteList, now: Date): AddressPlan;
/** Whether `url` is where `target` says, ignoring a last slash, and any query `target` doesn't mention. */
export function isAt(url: string, target: string): boolean;
/** What's wrong with an address, or undefined when it works. */
export function problemWith(
  row: Pick<AddressFields, "url" | "kind" | "target">,
  siteUrl: string,
  fetchFn?: typeof fetch,
): Promise<string | undefined>;
/** Returns a check that does its work once after each publish. */
export function checker(options: {
  siteUrl: string;
  store: { read(): Promise<AddressRow[]>; write(plan: AddressPlan): Promise<void> };
  logger: { info(message: string): void; warn(error: unknown, message: string): void; error(message: string): void };
  fetchFn?: typeof fetch;
  now?: () => Date;
  wait?: (ms: number) => Promise<void>;
}): () => Promise<void>;
