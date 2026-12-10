export const SQL: string;
export function up(knex: { raw(sql: string): Promise<unknown> }): Promise<void>;
export function down(): Promise<void>;
export const RESULTS: string[];
export const FROZEN_DIRECTORS: [string, string, number][];
