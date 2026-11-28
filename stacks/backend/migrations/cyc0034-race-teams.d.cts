/** Each team: its name, its Google Group, the group it's part of, and its sort. */
export const TEAMS: [string, string, string | null, number][];
export const SQL: string;
export function up(knex: { raw(sql: string): Promise<unknown> }): Promise<void>;
export function down(): Promise<void>;
