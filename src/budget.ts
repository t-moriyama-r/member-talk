import type { Deps, FileStore } from './deps.ts';
import { takeMail } from './store.ts';

/** 無料枠の1日は、世界時の0時(日本の朝9時)で区切られる。 */
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Cloudflareの上限設定は Workers にしか効かない。D1とKVは、アプリの側で1日の使用量を数えて止める。
export interface Usage { read: number; written: number }
/** 画像の置き場所(KV)を使った回数。 */
export interface FileUse { f_read: number; f_put: number; f_del: number }
export type Level = 0 | 1 | 2; // 0:ふつう 1:80%を超えた(登録と写真を止める) 2:95%を超えた(全体を止める)

/** 1日の上限。無料プランの枠(読み500万行、書き10万行)より少し下。有料にしても、月の基本料に含まれる量に収まる。 */
export const DAILY: Usage = { read: 4_500_000, written: 90_000 };
/** KVの無料枠(1日に読み10万回、書き1,000回、消し1,000回)より下。ここに届いても会員のやり取りは止めず、画像だけを止める。 */
export const DAILY_FILES: FileUse = { f_read: 90_000, f_put: 900, f_del: 900 };
export const fileLevelOf = (u: FileUse): Level => step(Math.max(u.f_read / DAILY_FILES.f_read, u.f_put / DAILY_FILES.f_put, u.f_del / DAILY_FILES.f_del));
const step = (r: number): Level => (r >= 0.95 ? 2 : r >= 0.8 ? 1 : 0);
export const levelOf = (u: Usage, max: Usage = DAILY): Level => step(Math.max(u.read / max.read, u.written / max.written));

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

/** 画像の置き場所を使った回数を数える。 */
export const meterFiles = (f: FileStore, add: (u: Partial<FileUse>) => void): FileStore => ({
  put: (k, b, ttl) => { add({ f_put: 1 }); return f.put(k, b, ttl); },
  get: (k) => { add({ f_read: 1 }); return f.get(k); },
  delete: (ks) => { add({ f_del: ks.length }); return f.delete(ks); },
});

const none = (): Usage & FileUse => ({ read: 0, written: 0, f_read: 0, f_put: 0, f_del: 0 });
const KEYS = ['read', 'written', 'f_read', 'f_put', 'f_del'] as const;
/**
 * 使用量をまとめて書く。毎回書くと、それ自体が書き込みの枠を使うため。
 * 同じ仕組みがいくつも同時に動き、途中で消えることがあるので、たまる量を小さくし、30秒ごとにも書く。
 */
export class Budget {
  private pend = none(); private day = ''; private total = none(); private readAt = 0; private wroteAt = 0;
  add = (read: number, written: number) => { this.pend.read += read; this.pend.written += written; };
  addFiles = (u: Partial<FileUse>) => { this.pend.f_read += u.f_read ?? 0; this.pend.f_put += u.f_put ?? 0; this.pend.f_del += u.f_del ?? 0; };
  private get heavy() { const p = this.pend; return p.read >= 1000 || p.written >= 20 || p.f_put + p.f_del > 0 || p.f_read >= 50; }

  private async now(db: D1Database, now: number): Promise<Usage & FileUse> {
    const day = utcDay(now);
    if (day !== this.day || now - this.readAt > 30000) {
      const r = await db.prepare('SELECT read, written, f_read, f_put, f_del FROM usage WHERE day=?').bind(day).first<Usage & FileUse>();
      this.day = day; this.total = r ?? none(); this.readAt = now;
    }
    const s = none(); for (const k of KEYS) s[k] = this.total[k] + this.pend[k];
    return s;
  }
  async level(db: D1Database, now: number): Promise<Level> { return levelOf(await this.now(db, now)); }
  async fileLevel(db: D1Database, now: number): Promise<Level> { return fileLevelOf(await this.now(db, now)); }
  async flush(db: D1Database, now: number, force = false): Promise<void> {
    if (!force && !this.heavy && now - this.wroteAt < 30000) return;
    const p = this.pend; this.pend = none();
    if (!KEYS.some((k) => p[k])) return;
    this.wroteAt = now; p.written += 1;
    try {
      await db.prepare(`INSERT INTO usage (day,read,written,f_read,f_put,f_del) VALUES (?1,?2,?3,?4,?5,?6)
        ON CONFLICT(day) DO UPDATE SET read=read+?2, written=written+?3, f_read=f_read+?4, f_put=f_put+?5, f_del=f_del+?6`).bind(utcDay(now), ...KEYS.map((k) => p[k])).run();
    } catch (e) { for (const k of KEYS) this.pend[k] += p[k]; throw e; } // 書けなかった分は、次の回に数える
    for (const k of KEYS) this.total[k] += p[k];
  }
}

/** 会員1人の1日の使用量。1人が開き続けても、全体の枠を使い切れないようにする。たくさん使った人の分だけDBに書く。 */
export class MemberBudget {
  private m = new Map<string, { day: string; base: Usage; pend: Usage; at: number }>();
  constructor(private max: Usage) {}
  /** これ以上使えないなら true。 */
  async over(db: D1Database, id: string, now: number): Promise<boolean> {
    const day = utcDay(now); let v = this.m.get(id);
    if (!v || v.day !== day || now - v.at > 300000) {
      const r = await db.prepare('SELECT read, written FROM member_usage WHERE user_id=? AND day=?').bind(id, day).first<Usage>();
      v = { day, base: r ?? { read: 0, written: 0 }, pend: v?.day === day ? v.pend : { read: 0, written: 0 }, at: now };
      if (this.m.size > 5000) this.m.clear();
      this.m.set(id, v);
    }
    return v.base.read + v.pend.read >= this.max.read || v.base.written + v.pend.written >= this.max.written;
  }
  async add(db: D1Database, id: string, u: Usage, now: number): Promise<void> {
    const v = this.m.get(id);
    if (!v) return;
    v.pend.read += u.read; v.pend.written += u.written;
    // 上限の20分の1たまるごとに書く
    if (v.pend.read * 20 < this.max.read && v.pend.written * 20 < this.max.written) return;
    const p = v.pend; v.pend = { read: 0, written: 0 }; v.base = { read: v.base.read + p.read, written: v.base.written + p.written };
    // 退会した直後は、会員の行がないので書かない
    await db.prepare(`INSERT INTO member_usage (user_id,day,read,written) SELECT id,?2,?3,?4 FROM users WHERE id=?1 AND status<>'left'
      ON CONFLICT(user_id,day) DO UPDATE SET read=read+?3, written=written+?4`).bind(id, v.day, p.read, p.written).run();
  }
}

/** 段階が上がったら、運営に1日1回だけ知らせる。 */
export async function alertOwner(d: Deps, to: string | undefined): Promise<void> {
  const day = utcDay(d.now());
  const tell = async (col: 'alerted' | 'f_alerted', level: Level, text: string) => {
    if (!level || !to) return;
    const r = await d.db.prepare(`UPDATE usage SET ${col}=?1 WHERE day=?2 AND ${col}<?1`).bind(level, day).run();
    if (!r.meta.changes || !(await takeMail(d, 'owner'))) return;
    try { await d.mailer.send({ to, subject: '使用量のお知らせ', text }); } catch { console.error('mail failed'); }
  };
  await tell('alerted', d.level, d.level === 2 ? '今日の使用量が上限の95%を超えたため、全体を止めました。朝9時に再開します。' : '今日の使用量が上限の80%を超えたため、新しい登録と写真の追加を止めました。');
  const f = d.fileLevel ?? 0;
  await tell('f_alerted', f, f === 2 ? '画像の置き場所の使用量が上限の95%を超えたため、写真と書類の受け付けを止めました。朝9時に再開します。' : '画像の置き場所の使用量が上限の80%を超えたため、写真の受け付けを止めました。');
}

/** 1分あたりの回数を超えて開いたら断る。DBを使わず、その場の記憶だけで数える(正確な上限はCloudflareのレート制限で補う)。 */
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
