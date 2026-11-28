/** Each category that becomes a group: its slug, its group's name, the group's address, its parent category, and sort. */
export const CATEGORIES: [string, string, string, string | null, number][];
/** The race team categories, whose pages are now the race teams' own, and the address each sends to. */
export const DROPPED_CATEGORIES: [string, string][];
/** Where the website's text and menu can link to a page, which this points at its new address. */
export const TEXT: [string, string][];
/** Pages whose address changes: the old slug and the new. */
export const SLUGS: [string, string][];
/** Programs renamed so their names read as the page titles they now are. */
export const RENAMES: [string, string][];
export const SQL: string;
export function up(knex: { raw(sql: string): Promise<unknown> }): Promise<void>;
export function down(): Promise<void>;
