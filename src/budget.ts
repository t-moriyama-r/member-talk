import type { Deps } from './deps.ts';

/** 無料枠の1日は、世界時の0時(日本の朝9時)で区切られる。 */
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Cloudflareの上限設定は Workers にしか効かない。D1とKVは、アプリの側で1日の使用量を数えて止める。
export interface Usage { read: number; written: number }
export type Level = 0 | 1 | 2; // 0:ふつう 1:80%を超えた(登録と写真を止める) 2:95%を超えた(全体を止める)

/** 1日の上限。無料プランの枠(読み500万行、書き10万行)より少し下。有料にしても、月の基本料に含まれる量に収まる。 */
export const DAILY: Usage = { read: 4_500_000, written: 90_000 };
export const levelOf = (u: Usage, max: Usage = DAILY): Level => { const r = Math.max(u.read / max.read, u.written / max.written); return r >= 0.95 ? 2 : r >= 0.8 ? 1 : 0; };

/** D1の応答に付いてくる読み書きの行数を足していく。 */
export function meter(db: D1Database, add: (read: number, written: number) => void): D1Database {
  const count = <T>(r: D1Result<T>) => { add(r.meta.rows_read ?? 0, r.meta.rows_written ?? 0); return r; };
  const raw = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...p: unknown[]) => wrap(s.bind(...p)),
      all: async () => count(await s.all()),
      run: async () => count(await s.run()),
      first: async (col?: string) => { const row = count(await s.all<Record<string, unknown>>()).results[0]; return row ? (col ? row[col] : row) : null; },
    } as unknown as D1PreparedStatement;
    raw.set(w, s);
    return w;
  };
  return { prepare: (q: string) => wrap(db.prepare(q)), batch: async (list: D1PreparedStatement[]) => (await db.batch(list.map((s) => raw.get(s) ?? s))).map(count) } as unknown as D1Database;
}

/** 使用量をまとめて書く。毎回書くと、それ自体が書き込みの枠を使うため。 */
export class Budget {
  private pend: Usage = { read: 0, written: 0 };
  private day = ''; private total: Usage = { read: 0, written: 0 }; private readAt = 0;
  add = (read: number, written: number) => { this.pend.read += read; this.pend.written += written; };
  private get heavy() { return this.pend.read >= 5000 || this.pend.written >= 50; }

  async level(db: D1Database, now: number): Promise<Level> {
    const day = utcDay(now);
    if (day !== this.day || now - this.readAt > 60000) {
      const r = await db.prepare('SELECT read, written FROM usage WHERE day=?').bind(day).first<Usage>();
      this.day = day; this.total = r ?? { read: 0, written: 0 }; this.readAt = now;
    }
    return levelOf({ read: this.total.read + this.pend.read, written: this.total.written + this.pend.written });
  }
  async flush(db: D1Database, now: number, force = false): Promise<void> {
    if (!force && !this.heavy) return;
    const p = this.pend; this.pend = { read: 0, written: 0 };
    if (!p.read && !p.written) return;
    await db.prepare('INSERT INTO usage (day,read,written) VALUES (?1,?2,?3) ON CONFLICT(day) DO UPDATE SET read=read+?2, written=written+?3').bind(utcDay(now), p.read, p.written + 1).run();
    this.total.read += p.read; this.total.written += p.written + 1;
  }
}

/** 段階が上がったら、運営に1日1回だけ知らせる。 */
export async function alertOwner(d: Deps, level: Level, to: string | undefined): Promise<void> {
  if (!level || !to) return;
  const day = utcDay(d.now());
  const r = await d.db.prepare('UPDATE usage SET alerted=?1 WHERE day=?2 AND alerted<?1').bind(level, day).run();
  if (!r.meta.changes) return;
  try { await d.mailer.send({ to, subject: '使用量のお知らせ', text: level === 2 ? '今日の使用量が上限の95%を超えたため、全体を止めました。朝9時に再開します。' : '今日の使用量が上限の80%を超えたため、新しい登録と写真の追加を止めました。' }); } catch { console.error('mail failed'); }
}

/** 1人が1分に60回を超えて開いたら断る。DBを使わず、その場の記憶だけで数える(正確な上限はCloudflareのレート制限で補う)。 */
export class Burst {
  private m = new Map<string, { n: number; until: number }>();
  ok(who: string, now: number, max = 60): boolean {
    if (this.m.size > 5000) for (const [k, v] of this.m) if (v.until <= now) this.m.delete(k);
    if (this.m.size > 20000) this.m.clear();
    const v = this.m.get(who);
    if (!v || v.until <= now) { this.m.set(who, { n: 1, until: now + 60000 }); return true; }
    return ++v.n <= max;
  }
}
