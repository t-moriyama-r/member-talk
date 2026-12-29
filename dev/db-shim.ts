// D1と同じ呼び方で、手元のSQLiteを動かす。テストと試作版だけで使う。
export interface Engine { exec(sql: string, params: (string | number | null)[]): { rows: Record<string, unknown>[]; changes: number }; begin(): void; commit(): void; rollback(): void }
class Stmt {
  constructor(private e: Engine, public sql: string, public params: (string | number | null)[] = []) {}
  bind(...p: any[]) { for (const v of p) if (v === undefined) throw new Error('undefined は渡せません: ' + this.sql.slice(0, 80)); return new Stmt(this.e, this.sql, p); }
  runSync() {
    // ?1 の形は番号で、? だけの形は順番で値を渡す
    const numbered = /\?\d/.test(this.sql);
    const max = numbered ? Math.max(...[...this.sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]))) : (this.sql.match(/\?/g) ?? []).length;
    if (max !== this.params.length) throw new Error(`値の数が合いません(${max} と ${this.params.length}): ${this.sql.slice(0, 90)}`);
    const r = this.e.exec(this.sql, this.params);
    return { success: true as const, results: r.rows, meta: { changes: r.changes, rows_read: r.rows.length, rows_written: r.changes } as any };
  }
  async all() { return this.runSync(); }
  async run() { return this.runSync(); }
  async first(col?: string) { const r = this.runSync().results[0]; return r ? (col ? r[col] : r) : null; }
}
export function d1(e: Engine): D1Database {
  return {
    prepare: (sql: string) => new Stmt(e, sql),
    batch: async (list: Stmt[]) => { e.begin(); try { const out = list.map((s) => s.runSync()); e.commit(); return out; } catch (x) { e.rollback(); throw x; } },
  } as unknown as D1Database;
}
export class MemoryFiles { m = new Map<string, { b: Uint8Array<ArrayBuffer>; until: number }>(); constructor(private now = () => Date.now()) {}
  async put(k: string, b: Uint8Array<ArrayBuffer>, ttl?: number) { this.m.set(k, { b, until: ttl ? this.now() + ttl * 1000 : Infinity }); }
  async get(k: string) { const v = this.m.get(k); if (!v || v.until <= this.now()) return null; return v.b; }
  async delete(ks: string[]) { ks.forEach((k) => this.m.delete(k)); } }
