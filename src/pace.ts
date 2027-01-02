import { DAY, LIMITS, PACE_TERMS } from './config.ts';
import type { Deps } from './deps.ts';
import { all, one, run, setSetting, setting } from './store.ts';
import { jstDay } from './util.ts';

// 連絡のペース。二人とも同意した会話の、同意したあとの日時だけを読む。本文は開かない(messages の body_enc を、ここの文に書かない)。
// 会員ごとに残すのは、段階2つと計算した日だけ。ほかの会員に見せてよいかは store.ts の CARD が決める。

/** 日本時間の、その週の月曜0時 */
export const weekStart = (now: number) => { const days = Math.floor((now + 9 * 3600000) / DAY); return (days - ((days + 3) % 7)) * DAY - 9 * 3600000; };
const WEEK = 7 * DAY;

/** 1件の会話。log は「自分なら+、相手なら-、そのあとに時刻」を古い順につないだもの */
export interface Row { start: number; log: string | null }
/** 1件の会話から数えたもの。trips は往復が1つ終わった時刻、waits は自分が返事をするまでの長さ */
export interface Talk { start: number; trips: number[]; waits: { days: number; ms: number }[] }

/**
 * ?1 の人が入っている、続いている会話を読む。?2 から ?3 の前までの分だけ。
 * 読むのは索引(messages_time)だけ。会話ごとに1行の文字にまとめて受け取り、読む行とこちらの計算を減らす。
 * skip は、数えてよい会話の条件。m は会話。
 */
const logs = (skip: string) => `SELECT t.start, (SELECT group_concat(CASE WHEN x.sender_id=?1 THEN '+' ELSE '-' END||x.created_at, '') FROM messages x
      WHERE x.match_id=t.id AND x.created_at>MAX(t.start, ?2-1) AND x.created_at<?3) AS log
    FROM (SELECT m.id, MAX(m.created_at-1, a.pace_at, b.pace_at) AS start FROM matches m JOIN users a ON a.id=m.a_id JOIN users b ON b.id=m.b_id
      WHERE m.ended_at IS NULL AND (m.a_id=?1 OR m.b_id=?1) AND a.pace_ok=${PACE_TERMS} AND b.pace_ok=${PACE_TERMS} AND ${skip} ORDER BY m.last_at DESC LIMIT ${LIMITS.paceTalks}) t`;
/** ほかの会員に見せる目安には、通報やブロックがあった会話を使わない */
const CLEAN = 'm.no_use=0';
/**
 * 本人の画面では、自分が通報した会話だけを外す。相手から通報された会話まで外すと、数字が急に減って、通報されたことが相手に伝わる。
 * ブロックした会話は終わっているので、どちらにも入らない。
 */
const MINE = 'NOT EXISTS (SELECT 1 FROM reports r WHERE r.reporter_id=?1 AND r.target_id=CASE WHEN m.a_id=?1 THEN m.b_id ELSE m.a_id END)';

const dayNo = (ms: number) => Math.floor((ms + 9 * 3600000) / DAY);
/** 話し手が替わったところだけを残して数える。同じ人が続けて送った分は、最初の1通だけを使う */
export function talksOf(rows: Row[]): Talk[] {
  return rows.filter((r) => r.log).map((r) => {
    const all = r.log!.match(/[+-]\d+/g)!.map((s) => ({ mine: s[0] === '+', at: Number(s.slice(1)) })).sort((a, b) => a.at - b.at), g = all.filter((x, i) => !i || x.mine !== all[i - 1]!.mine);
    return { start: r.start, trips: g.filter((_, i) => i % 2).map((x) => x.at),
      waits: g.flatMap((x, i) => (i && x.mine ? [{ days: dayNo(x.at) - dayNo(g[i - 1]!.at), ms: x.at - g[i - 1]!.at }] : [])) };
  });
}
export function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b), i = s.length >> 1;
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
}

/** 段階の境目(仮)。ふだんのやり取りは1日の往復の数、返事は日付のずれ。ちょうど境目のときの返事は、遅いほうにする */
export const TRIP_EDGES = [2.5, 0.75, 0.3] as const, REPLY_EDGES = [0.5, 1.5, 3.5] as const;
export interface Levels { talk: number; reply: number }
/** 4段階に直す。会話が足りなければ null */
export function levelsOf(talks: Talk[], from: number, to: number): Levels | null {
  const use = talks.filter((t) => t.trips.length >= LIMITS.paceMinTrips);
  if (use.length < LIMITS.paceMinTalks) return null;
  // 始まったばかりの会話が多く見えないように、1週間より短いときは1週間で割る
  const rate = median(use.map((t) => t.trips.length / Math.max(7, (to - Math.max(from, t.start)) / DAY)));
  const wait = median(use.map((t) => median(t.waits.map((w) => w.days))));
  return { talk: TRIP_EDGES.filter((e) => rate < e).length, reply: REPLY_EDGES.filter((e) => wait >= e).length };
}

/** 毎週月曜に、少しずつ計算し直す。使うのは月曜0時より前の4週間なので、いつ動いても結果は同じ。 */
export async function countPaces(d: Deps): Promise<void> {
  const to = weekStart(d.now()), from = to - LIMITS.paceWeeks * WEEK, day = jstDay(to);
  if ((await setting(d, 'pace')) === day) return;
  const people = await all<{ id: string; pace_at: number }>(d, `SELECT u.id, u.pace_at FROM users u LEFT JOIN paces e ON e.user_id=u.id
    WHERE u.pace_ok=${PACE_TERMS} AND u.pace_at<?1 AND (e.day IS NULL OR e.day<?2) LIMIT ?3`, to, day, LIMITS.pacesPerRun);
  for (const u of people) {
    const ready = u.pace_at <= to - LIMITS.paceWaitDays * DAY;
    const v = ready ? levelsOf(talksOf(await all<Row>(d, logs(CLEAN), u.id, from, to)), from, to) : null;
    // 数えている間に同意が外れたら、書かない
    await run(d, `INSERT INTO paces (user_id,talk,reply,day) SELECT id,?2,?3,?4 FROM users WHERE id=?1 AND pace_ok=${PACE_TERMS} AND pace_at=?5
      ON CONFLICT(user_id) DO UPDATE SET talk=excluded.talk, reply=excluded.reply, day=excluded.day`, u.id, v?.talk ?? null, v?.reply ?? null, day, u.pace_at);
  }
  if (people.length === LIMITS.pacesPerRun) return; // 残りは次の回
  await run(d, `DELETE FROM paces WHERE user_id NOT IN (SELECT id FROM users WHERE pace_ok=${PACE_TERMS})`); // 同意の文を変えたとき、前の同意の分を消す
  await setSetting(d, 'pace', day);
}

/** 画面に出ていた同意の文が、いまの文と同じときだけ同意にする */
export const paceAgreed = (shown: unknown) => shown === String(PACE_TERMS);
/** 同意を入れる、外す。外したら、表示と計算した値をその場で消す。入れ直したら、その時刻から数え直す。 */
export const setPace = (d: Deps, id: string, on: boolean) => d.db.batch(on
  ? [d.db.prepare(`UPDATE users SET pace_at=CASE WHEN pace_ok=${PACE_TERMS} THEN pace_at ELSE ?2 END, pace_ok=${PACE_TERMS} WHERE id=?1 AND status<>'left'`).bind(id, d.now())]
  : [d.db.prepare('UPDATE users SET pace_ok=NULL, pace_at=NULL WHERE id=?').bind(id), d.db.prepare('DELETE FROM paces WHERE user_id=?').bind(id)]);

/** 本人の画面に出す、自分の段階 */
export const myPace = (d: Deps, id: string) => one<{ talk: number | null; reply: number | null; day: string }>(d, 'SELECT talk,reply,day FROM paces WHERE user_id=?', id);
/** 3週前、2週前、先週、今週の往復の数 */
export function weeksOf(talks: Talk[], now: number): number[] {
  const first = weekStart(now) - (LIMITS.paceWeeks - 1) * WEEK, n = Array<number>(LIMITS.paceWeeks).fill(0);
  for (const t of talks) for (const at of t.trips) { const i = Math.floor((at - first) / WEEK); if (i >= 0 && i < n.length) n[i]!++; }
  return n;
}
/** 自分だけに見える記録。続いている会話の合計と、返事までの時間の真ん中の値 */
export async function myRecord(d: Deps, me: string): Promise<{ weeks: number[]; wait: number | null }> {
  const now = d.now(), talks = talksOf(await all<Row>(d, logs(MINE), me, weekStart(now) - (LIMITS.paceWeeks - 1) * WEEK, now + 1)), waits = talks.flatMap((t) => t.waits.map((w) => w.ms));
  return { weeks: weeksOf(talks, now), wait: waits.length ? median(waits) : null };
}
/** 二人の記録。二人とも同意しているときだけ呼ぶ。自分が通報した相手の分は null */
export async function pairRecord(d: Deps, me: string, other: string, match: string): Promise<number[] | null> {
  if (await one(d, 'SELECT 1 FROM reports WHERE reporter_id=? AND target_id=?', me, other)) return null;
  const now = d.now();
  return weeksOf(talksOf(await all<Row>(d, logs('m.id=?4'), me, weekStart(now) - (LIMITS.paceWeeks - 1) * WEEK, now + 1, match)), now);
}
