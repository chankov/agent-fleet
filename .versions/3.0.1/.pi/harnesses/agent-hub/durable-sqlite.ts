import { loadSQLite } from '../lib/sqlite.ts';

export const { DatabaseSync } = loadSQLite();
export type DatabaseSync = import('node:sqlite').DatabaseSync;
