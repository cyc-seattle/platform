/** A connection inside one transaction: `query` returns rows, `exec` runs one statement. */
interface Db {
  query(sql: string): Promise<Record<string, unknown>[]>;
  exec(sql: string): Promise<unknown>;
}

/** Installs the catalog's rules on the offerings, sessions, terms and Clubspot tables, and returns what it added. */
export function installCatalogRules(db: Db): Promise<{ missing: string[]; installed: string[] }>;

/** Directus's error for a write a catalog trigger refused, or `error` as it is. */
export function databaseError(error: unknown): unknown;

/** Which of the catalog's rules are in place, by name, and the installed rules' fingerprint. */
export function catalogRulesStatus(db: Db): Promise<{ fingerprint: string | null; rules: Record<string, boolean> }>;

/** The fingerprint an install of these rules records. */
export function fingerprint(): string;
