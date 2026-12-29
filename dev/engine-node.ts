import { DatabaseSync } from 'node:sqlite';
import type { Engine } from './db-shim.ts';
export function nodeEngine(schema: string): Engine & { db: DatabaseSync } {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON'); db.exec(schema);
  return { db, begin: () => db.exec('BEGIN'), commit: () => db.exec('COMMIT'), rollback: () => db.exec('ROLLBACK'),
    exec(sql, params) {
      const s = db.prepare(sql), before = Number((db.prepare('SELECT total_changes() AS n').get() as any).n);
      const args = /\?\d/.test(sql) ? [Object.fromEntries(params.map((v, i) => [`?${i + 1}`, v]))] : params;
      const rows = (s.all as any)(...args) as Record<string, unknown>[];
      const direct = Number((db.prepare('SELECT changes() AS n').get() as any).n), after = Number((db.prepare('SELECT total_changes() AS n').get() as any).n);
      return { rows: rows.map((r) => ({ ...r })), changes: after === before ? 0 : direct };
    } };
}
