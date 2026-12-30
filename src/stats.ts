import { DAY, LIMITS } from './config.ts';
import { randomId } from './crypto.ts';
import type { Deps } from './deps.ts';
import { all, one, run } from './store.ts';
import { jstDay } from './util.ts';

// 二人とも同意した会話を機械で数え、まとめた数字だけを残す。会員番号や会話の番号は、数字と一緒に残さない。
// 本文を開くのは、最初の1通の長さと、質問があるかを見るときだけ。開いた文は、保存も表示もしない。

/** SQL: 7日を超えて残し、数えてよい会話。use は、いまの「使う目的」の入る番号 */
export const consented = (use: string) => `(${use}<>'' AND no_use=0 AND (SELECT talk_ok FROM users WHERE id=a_id) IS ${use} AND (SELECT talk_ok FROM users WHERE id=b_id) IS ${use})`;

const step = (n: number, edges: readonly number[]) => edges.filter((e) => n >= e).length;
export const COUNT_EDGES = [10, 50] as const, DAY_EDGES = [1, 7, 30] as const, LENGTH_EDGES = [21, 101] as const;

/** 1件の会話を、数字の一覧にする。返すのは「項目: 足す数」だけ。本文を開けないときは null */
export async function measure(d: Deps, id: string): Promise<Record<string, number> | null> {
  const m = (await one<{ n: number; people: number; first: number | null; last: number | null } & Record<'h0' | 'h1' | 'h2' | 'h3', number>>(d,
    `SELECT COUNT(*) AS n, COUNT(DISTINCT sender_id) AS people, MIN(created_at) AS first, MAX(created_at) AS last, ${[0, 1, 2, 3].map((i) => `COALESCE(SUM((created_at/3600000+9)%24/6=${i}),0) AS h${i}`).join(', ')} FROM messages WHERE match_id=?`, id))!;
  if (!m.n) return { talks: 1, empty: 1 };
  const top = (await one<{ body_enc: string }>(d, 'SELECT body_enc FROM messages WHERE match_id=? ORDER BY seq LIMIT 1', id));
  const text = top ? await d.keys.open('msg:' + id, top.body_enc).catch(() => null) : null; if (text === null) return null;
  const len = `len${step([...text].length, LENGTH_EDGES)}`, ask = /[?？]/.test(text) ? 'ask1' : 'ask0', replied = m.people > 1;
  return { talks: 1, [`n${step(m.n, COUNT_EDGES)}`]: 1, [`d${step((m.last! - m.first!) / DAY, DAY_EDGES)}`]: 1, [len]: 1, [ask]: 1,
    ...(replied ? { replied: 1, [len + 'r']: 1, [ask + 'r']: 1 } : {}), messages: m.n, h0: m.h0, h1: m.h1, h2: m.h2, h3: m.h3 };
}

/** 終わって7日を過ぎた会話を、少しずつ数える。1件は1回だけ数える。数えている間に同意が外れたら、足さない。 */
export async function countTalks(d: Deps): Promise<void> {
  const use = d.config.talkUse, old = d.now() - LIMITS.endedTalkDays * DAY; if (!use) return;
  for (const t of await all<{ id: string; ended_at: number }>(d, `SELECT id, ended_at FROM matches INDEXED BY matches_uncounted WHERE ended_at IS NOT NULL AND ended_at<?1 AND counted IS NULL AND ${consented('?2')} ORDER BY ended_at LIMIT ?3`, old, use, LIMITS.talksPerRun)) {
    const mark = randomId(), v = await measure(d, t.id).catch(() => undefined);
    if (v === undefined) { console.error('talk count failed'); continue; } // データベースの不調。印を付けずに残し、次の回にやり直す
    // 本文が壊れた会話は、使えないので数えずに消す。ほかの会話は続けて数える
    if (!v) { await run(d, "UPDATE matches SET counted='skip', no_use=1 WHERE id=? AND counted IS NULL", t.id); continue; }
    await d.db.batch([
      d.db.prepare(`UPDATE matches SET counted=?3 WHERE id=?1 AND counted IS NULL AND ${consented('?2')}`).bind(t.id, use, mark),
      d.db.prepare(`INSERT INTO talk_stats (month,k,n) SELECT ?1, key, value FROM json_each(?2) WHERE value>0 AND EXISTS (SELECT 1 FROM matches WHERE id=?3 AND counted=?4) ON CONFLICT (month,k) DO UPDATE SET n=n+excluded.n`).bind(jstDay(t.ended_at).slice(0, 7), JSON.stringify(v), t.id, mark),
    ]);
  }
}

export interface Month { month: string; v: Record<string, number> }
/** メッセージのあった会話の数。割合の分母に使う */
export const talked = (v: Month['v']) => (v.talks ?? 0) - (v.empty ?? 0);
/** 管理画面に出す数字。会話が少ない月と、まだ数え終わっていない月は出さない。1件増えるたびの変化から、だれのことか分かるのを防ぐ */
export async function talkStats(d: Deps): Promise<{ months: Month[]; few: number }> {
  // まだ数えていない会話が残っている月と、それより後の月も出さない
  const use = d.config.talkUse, left = await one<{ at: number | null }>(d, `SELECT MIN(ended_at) AS at FROM matches INDEXED BY matches_uncounted WHERE ended_at IS NOT NULL AND ended_at<?1 AND counted IS NULL AND ${consented('?2')}`, d.now() - LIMITS.endedTalkDays * DAY, use);
  const upto = [jstDay(d.now() - LIMITS.statsWaitDays * DAY), ...(left?.at ? [jstDay(left.at)] : [])].sort()[0]!.slice(0, 7);
  const rows = await all<{ month: string; k: string; n: number }>(d, "SELECT month,k,n FROM talk_stats WHERE month IN (SELECT month FROM talk_stats WHERE k='talks' AND month<? ORDER BY month DESC LIMIT 12) ORDER BY month DESC", upto), by = new Map<string, Month>();
  for (const r of rows) { if (!by.has(r.month)) by.set(r.month, { month: r.month, v: {} }); by.get(r.month)!.v[r.k] = r.n; }
  const months = [...by.values()].filter((m) => talked(m.v) >= LIMITS.statsMinTalks);
  return { months, few: by.size - months.length };
}
