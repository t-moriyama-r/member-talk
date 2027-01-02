import { DAY, LIMITS, PACE_TERMS, REPORT_CATEGORIES } from './config.ts';
import { randomDigits, randomId } from './crypto.ts';
import type { Deps, User } from './deps.ts';
import { jstDay } from './util.ts';

type P = (string | number | null)[];
export const one = <T>(d: Deps, sql: string, ...p: P) => d.db.prepare(sql).bind(...p).first<T>();
export const all = async <T>(d: Deps, sql: string, ...p: P) => (await d.db.prepare(sql).bind(...p).all<T>()).results;
export const run = async (d: Deps, sql: string, ...p: P) => (await d.db.prepare(sql).bind(...p).run()).meta.changes ?? 0;

export const setting = async (d: Deps, k: string) => (await one<{ v: string }>(d, 'SELECT v FROM settings WHERE k=?', k))?.v ?? '';
export const setSetting = (d: Deps, k: string, v: string) =>
  run(d, 'INSERT INTO settings (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);
export const audit = (d: Deps, actor: string, action: string, target: string | null = null) =>
  run(d, 'INSERT INTO audit_log (actor,action,target,at) VALUES (?,?,?,?)', actor, action, target, d.now());

const USER = 'SELECT u.*, p.nickname, p.wish FROM users u LEFT JOIN profiles p ON p.user_id=u.id';
export const userById = (d: Deps, id: string) => one<User>(d, `${USER} WHERE u.id=?`, id);
export const userByNo = (d: Deps, no: string) => one<User>(d, `${USER} WHERE u.member_no=?`, no);

export async function rateLimit(d: Deps, key: string, max: number, windowMs: number): Promise<boolean> {
  const now = d.now();
  const r = await one<{ n: number }>(d,
    `INSERT INTO rate_limits (k,n,expires_at) VALUES (?1,1,?2)
     ON CONFLICT(k) DO UPDATE SET n=CASE WHEN expires_at<?3 THEN 1 ELSE n+1 END, expires_at=CASE WHEN expires_at<?3 THEN ?2 ELSE expires_at END
     RETURNING n`, key, now + windowMs, now);
  return (r?.n ?? 1) <= max;
}

// ---- ログイン ----
// メールは1日の数に限りがある。会員がログインするための分をとっておき、残りをほかの用途で分ける
export type MailKind = 'member' | 'again' | 'fresh' | 'news' | 'other' | 'owner' | 'urgent' | 'usage';
const REST = LIMITS.mailsPerDay - LIMITS.mailsForMembers, ALL = `member+again+fresh+news+other<${LIMITS.mailsPerDay}`, INFO = `news+other<${REST - LIMITS.newCodesKept} AND fresh+news+other<${REST} AND ${ALL}`;
const MAIL_ROOM: Record<MailKind, string> = {
  member: ALL,
  again: `again<${LIMITS.againPerDay} AND ${ALL}`, // 同じ人への依頼がくり返されても、ほかの会員の1通目を残す
  fresh: `fresh<${LIMITS.newCodesPerDay} AND fresh+news+other<${REST} AND ${ALL}`,
  news: `news<${LIMITS.newsPerDay} AND ${INFO}`,
  other: INFO,
  // 運営への知らせ。上の数とは別に14通まで。ふつう、急ぐ通報、使用量を分けて数え、どれかが多い日もほかの知らせを必ず送れるようにする
  owner: 'owner<5',
  urgent: 'urgent<5',
  usage: 'usage<4',
};
/** 1通分の枠を取る。取れなければ送らない。 */
export async function takeMail(d: Deps, kind: MailKind): Promise<boolean> {
  const day = new Date(d.now()).toISOString().slice(0, 10);
  const [, r] = await d.db.batch([
    d.db.prepare('INSERT OR IGNORE INTO mail_days (day) VALUES (?)').bind(day),
    d.db.prepare(`UPDATE mail_days SET ${kind}=${kind}+1 WHERE day=? AND ${MAIL_ROOM[kind]}`).bind(day),
  ]);
  return !!r!.meta.changes;
}

/**
 * 返す値は、コードを頼んだ画面の印。コードは画面ごとに別に持つので、ほかの人が同じアドレスで頼んでも、本人に届いたコードは使える。
 * 送るのは応答を返したあと。枠が足りないとき、送るのに失敗したときも、応答とかかる時間は変えない(会員かどうかを調べる手がかりにしない)。
 * mine は、前にそのアドレスでログインした端末からの依頼かどうか。net は回線(鍵つきハッシュ)。
 * 会員の枠は、その日にその回線から初めて頼まれた分に使う(1人につき3回線まで)。ほかの人が先に頼んでいても、本人の1通目は届く。
 */
export async function issueCode(d: Deps, email: string, mine = false, net = ''): Promise<{ ticket: string; send: () => Promise<void> }> {
  const h = await d.keys.hash('email', email);
  const code = randomDigits(6), ticket = randomId(), th = await d.keys.hash('ticket', ticket);
  // 会員の枠を使えるのは、年齢確認を終えた人だけ。登録だけをくり返して会員の枠を減らすことはできない
  const known = await one(d, "SELECT 1 FROM users WHERE email_hash=? AND age_status='approved'", h);
  await run(d, 'INSERT INTO login_codes (ticket_hash,email_hash,code_hash,expires_at,sent_at) VALUES (?,?,?,?,?)',
    th, h, await d.keys.hash('code', th + code), d.now() + LIMITS.codeMinutes * 60000, d.now());
  const day = new Date(d.now()).toISOString().slice(0, 10);
  const first = (await rateLimit(d, `net:${day}:${net}:${h}`, 1, DAY)) && (await rateLimit(d, `first:${day}:${h}`, LIMITS.netsPerDay, DAY));
  // 1人あての依頼がくり返されても、ほかの会員の分を減らさない
  const more = mine || first || (await rateLimit(d, `again:${day}:${h}`, LIMITS.againPerMember, DAY));
  const room = more && (await takeMail(d, !known ? 'fresh' : mine || first ? 'member' : 'again'));
  const send = async () => {
    if (!room) return console.error('mail quota: code not sent');
    try { await d.mailer.send({
    to: email, subject: '確認コードのお知らせ',
    text: `確認コード: ${code}\n\n${LIMITS.codeMinutes}分以内に、開いている画面へ入力してください。\n心当たりがない場合は、このメールを消してください。`,
    }); } catch { console.error('login mail failed'); }
  };
  return { ticket, send };
}
export type LoginResult = { ok: true; user: User } | { ok: false; reason: string };
export async function verifyCode(d: Deps, email: string, code: string, ticket: string): Promise<LoginResult> {
  const h = await d.keys.hash('email', email), th = await d.keys.hash('ticket', ticket);
  // 先に回数を増やしてから照合する(同時に試されても上限を超えない)
  const row = await one<{ code_hash: string; attempts: number }>(d,
    'UPDATE login_codes SET attempts=attempts+1 WHERE email_hash=? AND ticket_hash=? AND expires_at>? AND attempts<5 RETURNING code_hash, attempts', h, th, d.now());
  if (!row || row.code_hash !== (await d.keys.hash('code', th + code))) return { ok: false, reason: 'コードが違うか、期限が切れています。5回まちがえたときは、もう一度送ってください。' };
  await run(d, 'DELETE FROM login_codes WHERE email_hash=?', h);
  if (await one(d, 'SELECT 1 FROM banned WHERE email_hash=? AND until>?', h, d.now())) return { ok: false, reason: 'このメールアドレスでは利用できません。' };
  const found = await one<User>(d, `${USER} WHERE u.email_hash=?`, h);
  if (found) return { ok: true, user: found };
  if (d.level || (await setting(d, 'signups_open')) !== '1') return { ok: false, reason: 'いまは新しい登録を止めています。時間をおいてお試しください。' };
  const id = randomId();
  await run(d, 'INSERT INTO users (id,member_no,email_hash,email_enc,created_at) VALUES (?,?,?,?,?)',
    id, await freshMemberNo(d), h, await d.keys.seal('email:' + id, email), d.now());
  return { ok: true, user: (await userById(d, id))! };
}
async function freshMemberNo(d: Deps): Promise<string> {
  for (;;) {
    const no = randomDigits(8);
    if (!(await one(d, 'SELECT 1 FROM users WHERE member_no=? UNION SELECT 1 FROM payments WHERE member_no=?', no, no))) return no;
  }
}
export async function startSession(d: Deps, userId: string): Promise<string> {
  const token = randomId(32);
  await run(d, 'INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', await d.keys.hash('session', token), userId, d.now() + LIMITS.sessionDays * DAY);
  return token;
}
export async function sessionUser(d: Deps, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  return one<User>(d, `SELECT u.*, p.nickname, p.wish FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.status<>'left'`,
    await d.keys.hash('session', token), d.now());
}
export const emailOf = (d: Deps, u: { id: string; email_enc: string }) => d.keys.open('email:' + u.id, u.email_enc);

// ---- 利用できる段階 ----
export type Stage = 'basic' | 'profile' | 'privacy' | 'age' | 'age_pending' | 'waiting' | 'suspended' | 'ready';
export function stageOf(u: User): Stage {
  if (u.status === 'suspended') return 'suspended';
  if (!u.gender) return 'basic';
  if (!u.nickname) return 'profile';
  if (!u.privacy_at) return 'privacy';
  if (u.age_status === 'none' || u.age_status === 'rejected') return 'age';
  if (u.age_status === 'pending') return 'age_pending';
  if (u.gender === 'm' && !u.admitted_at) return 'waiting';
  return 'ready';
}
export const hasPaid = (d: Deps, u: User) => u.gender === 'f' || (u.paid_until ?? 0) > d.now();

/** SQL: 会員として表に出てよい人 */
const READY = `u.status='active' AND u.privacy_at IS NOT NULL AND u.age_status='approved' AND p.user_id IS NOT NULL AND (u.gender='f' OR u.admitted_at IS NOT NULL)`;

/** SQL: ?1 と u の会話が続いているか。「知人に見せない」は、続いている会話には効かない(消えた相手から、登録しているのがだれかを知られないため) */
const TALKING = 'EXISTS (SELECT 1 FROM matches m WHERE m.ended_at IS NULL AND m.a_id=MIN(?1,u.id) AND m.b_id=MAX(?1,u.id))';

/** SQL: 見る人 ?1 から u が見えてよいか。いいね・検索・プロフィール・写真のすべてで同じ条件を使う。 */
export const VISIBLE = `${READY} AND u.id<>?1
  AND u.gender<>(SELECT gender FROM users WHERE id=?1)
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.from_id=?1 AND b.to_hash=u.email_hash) OR (b.from_id=u.id AND b.to_hash=(SELECT email_hash FROM users WHERE id=?1)))
  AND (NOT EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.user_id=u.id AND h.email_hash=(SELECT email_hash FROM users WHERE id=?1)) OR ${TALKING})
  AND (u.hidden=0 OR EXISTS (SELECT 1 FROM likes l WHERE l.from_id=u.id AND l.to_id=?1)
        OR ${TALKING})`;

export interface Card {
  id: string; gender: 'f' | 'm'; birth_year: number; seen_day: string | null; created_at: number;
  nickname: string; area: string; topics: string; style: string; times: string; about: string;
  wish: string; /** 目安の番号2つ('1-0' の形)。出せないときは、わけを問わず null */ pace: string | null;
  blur: string | null; clear_ok: number; liked: number; likes_me: number; match_id: string | null;
}
/**
 * SQL: 見る人 ?1 に出してよい、u の連絡のペースの目安。二人とも、いまの文で同意しているときだけ出す。会話が始まった相手には出さない。
 * 会話を終えた相手にも出さない。終えた二人の組(parted)で決め、いいねし直しても、ブロックを取り消しても戻さない。
 * 会員どうしの画面に目安を出す場所は、ここを通る CARD だけにする。
 */
const PACE = `(SELECT e.talk||'-'||e.reply FROM paces e JOIN users v ON v.id=?1 WHERE e.user_id=u.id AND u.pace_ok=${PACE_TERMS} AND v.pace_ok=${PACE_TERMS}
    AND NOT ${TALKING} AND NOT EXISTS (SELECT 1 FROM parted z WHERE z.a_id=MIN(?1,u.id) AND z.b_id=MAX(?1,u.id)))`;
export const CARD = `u.id, u.gender, u.birth_year, u.seen_day, u.created_at, p.nickname, p.area, p.topics, p.style, p.times, p.about, p.wish, ${PACE} AS pace,
  (SELECT f.blur FROM photos f WHERE f.user_id=u.id AND f.status='approved') AS blur,
  EXISTS (SELECT 1 FROM photo_grants g WHERE g.owner_id=u.id AND g.viewer_id=?1) AS clear_ok,
  EXISTS (SELECT 1 FROM likes l WHERE l.from_id=?1 AND l.to_id=u.id) AS liked,
  EXISTS (SELECT 1 FROM likes l WHERE l.from_id=u.id AND l.to_id=?1) AS likes_me,
  (SELECT m.id FROM matches m WHERE m.ended_at IS NULL AND m.a_id=MIN(?1,u.id) AND m.b_id=MAX(?1,u.id)) AS match_id`;
export const FROM = 'FROM users u LEFT JOIN profiles p ON p.user_id=u.id';

export const visibleCard = (d: Deps, me: string, other: string) =>
  one<Card>(d, `SELECT ${CARD} ${FROM} WHERE ${VISIBLE} AND u.id=?2`, me, other);

// ---- いいねとマッチ ----
export type LikeResult = { ok: true; matchId: string | null } | { ok: false; reason: string };
export async function like(d: Deps, me: User, other: Card): Promise<LikeResult> {
  if (other.match_id) return { ok: true, matchId: other.match_id };
  const now = d.now(), day = jstDay(now), max = LIMITS.likesPerDay[me.gender!];
  if (!other.liked) {
    // 相手からのいいねに返すときは1日の上限に数えない
    const added = other.likes_me
      ? await run(d, 'INSERT OR IGNORE INTO likes (from_id,to_id,day,created_at) VALUES (?,?,?,?)', me.id, other.id, '', now)
      : await run(d, `INSERT OR IGNORE INTO likes (from_id,to_id,day,created_at) SELECT ?1,?2,?3,?4 WHERE (SELECT COUNT(*) FROM likes WHERE from_id=?1 AND day=?3)<?5`, me.id, other.id, day, now, max);
    if (!added && !(await one(d, 'SELECT 1 FROM likes WHERE from_id=? AND to_id=?', me.id, other.id)))
      return { ok: false, reason: `今日のいいねは${max}人までです。日付が変わると、また送れます。` };
    await run(d, 'DELETE FROM passes WHERE from_id=? AND to_id=?', me.id, other.id);
  }
  if (!(await one(d, 'SELECT 1 FROM likes WHERE from_id=? AND to_id=?', other.id, me.id))) return { ok: true, matchId: null };
  const [a, b] = me.id < other.id ? [me.id, other.id] : [other.id, me.id];
  await run(d, 'INSERT OR IGNORE INTO matches (id,a_id,b_id,created_at,last_at,no_use) VALUES (?1,?2,?3,?4,?4,COALESCE((SELECT no_use FROM parted WHERE a_id=?2 AND b_id=?3),0))', randomId(), a, b, now);
  const m = await one<{ id: string }>(d, 'SELECT id FROM matches WHERE a_id=? AND b_id=? AND ended_at IS NULL', a, b);
  return { ok: true, matchId: m!.id };
}

export interface MatchRow { id: string; other: string; read_at: number; created_at: number; last_at: number; last_sender: string | null; /** 1: ふたりのペースを出してよい。二人とも同意していて、通報がない */ pace: number }
/** 自分が入っていて、相手がまだ見える会話だけを返す。 */
export const matchFor = (d: Deps, me: string, id: string) => one<MatchRow>(d,
  `SELECT m.id, u.id AS other, CASE WHEN m.a_id=?1 THEN m.a_read_at ELSE m.b_read_at END AS read_at, m.created_at, m.last_at, m.last_sender,
     (u.pace_ok IS ${PACE_TERMS} AND (SELECT pace_ok FROM users WHERE id=?1) IS ${PACE_TERMS} AND m.no_use=0) AS pace
   FROM matches m JOIN users u ON u.id=CASE WHEN m.a_id=?1 THEN m.b_id ELSE m.a_id END LEFT JOIN profiles p ON p.user_id=u.id
   WHERE m.id=?2 AND m.ended_at IS NULL AND (m.a_id=?1 OR m.b_id=?1) AND ${VISIBLE}`, me, id);
/** 既読は「読み込んだ時点の最後のメッセージ」まで。読む間に届いた分は未読のまま残る。 */
export const markRead = (d: Deps, me: string, id: string, upTo: number) => run(d,
  'UPDATE matches SET a_read_at=CASE WHEN a_id=?1 THEN ?2 ELSE a_read_at END, b_read_at=CASE WHEN b_id=?1 THEN ?2 ELSE b_read_at END WHERE id=?3 AND (a_id=?1 OR b_id=?1)', me, upTo, id);

export interface Msg { seq: number; mine: boolean; text: string; at: number }
export async function messages(d: Deps, me: string, matchId: string, after = -1, limit: number = LIMITS.messagesPerPage, before = Number.MAX_SAFE_INTEGER): Promise<Msg[]> {
  // 続きを読むときは古い順に取る。一度に多く届いても、間を飛ばさない
  const rows = await all<{ seq: number; sender_id: string; body_enc: string; created_at: number }>(d,
    `SELECT * FROM (SELECT seq,sender_id,body_enc,created_at FROM messages WHERE match_id=? AND seq>? AND seq<? ORDER BY seq ${after >= 0 ? 'ASC' : 'DESC'} LIMIT ?) ORDER BY seq`, matchId, after, before, limit);
  return Promise.all(rows.map(async (r) => ({ seq: r.seq, mine: r.sender_id === me, text: await d.keys.open('msg:' + matchId, r.body_enc), at: r.created_at })));
}
export async function sendMessage(d: Deps, me: string, matchId: string, text: string): Promise<void> {
  const now = d.now();
  await d.db.batch([
    d.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)').bind(matchId, me, await d.keys.seal('msg:' + matchId, text), now),
    d.db.prepare('UPDATE matches SET last_at=?, last_sender=? WHERE id=?').bind(now, me, matchId),
  ]);
}

export async function badges(d: Deps, u: User): Promise<{ likes: number; talk: number }> {
  const r = await one<{ likes: number; talk: number }>(d, `SELECT
    (SELECT COUNT(*) FROM likes l JOIN users u ON u.id=l.from_id LEFT JOIN profiles p ON p.user_id=u.id WHERE l.to_id=?1 AND l.created_at>?2
       AND NOT EXISTS (SELECT 1 FROM likes k WHERE k.from_id=?1 AND k.to_id=u.id) AND NOT EXISTS (SELECT 1 FROM passes x WHERE x.from_id=?1 AND x.to_id=u.id) AND ${VISIBLE}) AS likes,
    (SELECT COUNT(*) FROM matches m JOIN users u ON u.id=CASE WHEN m.a_id=?1 THEN m.b_id ELSE m.a_id END LEFT JOIN profiles p ON p.user_id=u.id
       WHERE m.ended_at IS NULL AND (m.a_id=?1 OR m.b_id=?1) AND ${VISIBLE}
       AND m.last_sender<>?1 AND m.last_at>CASE WHEN m.a_id=?1 THEN m.a_read_at ELSE m.b_read_at END) AS talk`,
    u.id, u.likes_seen_at);
  return r ?? { likes: 0, talk: 0 };
}

// ---- 人数と案内 ----
/** men は、いま表に出ている男性。held は、案内済みの男性の全員(利用を止めている人と、書類を出し直している人も席を使っている)。 */
export interface Counts { women: number; men: number; held: number; queue: number; gate: number; slots: number }
export async function counts(d: Deps): Promise<Counts> {
  const c = await one<{ women: number; men: number; held: number; queue: number }>(d, `SELECT
    COALESCE(SUM(u.gender='f' AND u.status='active' AND u.age_status='approved'),0) AS women,
    COALESCE(SUM(u.gender='m' AND u.status='active' AND u.age_status='approved' AND u.admitted_at IS NOT NULL),0) AS men,
    COALESCE(SUM(u.gender='m' AND u.admitted_at IS NOT NULL),0) AS held,
    COALESCE(SUM(u.gender='m' AND u.status='active' AND u.age_status='approved' AND u.admitted_at IS NULL),0) AS queue
    FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.status<>'left'`);
  const gate = Number(await setting(d, 'women_gate')) || 0;
  const { women, men, held, queue } = c!;
  return { women, men, held, queue, gate, slots: women >= gate ? Math.max(0, Math.min(queue, Math.floor(women * LIMITS.menPerWoman) - held)) : 0 };
}
/** 登録の早い順に男性を案内する。女性の人数の半分を超えて入れることはない。 */
export async function admitMen(d: Deps, n: number): Promise<number> {
  const { slots } = await counts(d);
  const take = Math.min(Math.max(0, Math.floor(n) || 0), slots, LIMITS.admitPerRun);
  if (!take) return 0;
  const rows = await all<User>(d, `SELECT u.* FROM users u JOIN profiles p ON p.user_id=u.id
    WHERE u.gender='m' AND u.status='active' AND u.age_status='approved' AND u.admitted_at IS NULL ORDER BY u.queued_at, u.created_at LIMIT ?`, take);
  for (const u of rows) {
    if (await run(d, 'UPDATE users SET admitted_at=? WHERE id=? AND admitted_at IS NULL', d.now(), u.id)) await notifyMail(d, u, 'ご案内の準備ができました');
  }
  return rows.length;
}

// ---- メール(用途が分かる言葉を入れない) ----
const NEWS = '新しいお知らせがあります。ログインしてご確認ください。';
/** 送れなかったものは控えに入れ、定期処理で送り直す(新着のお知らせだけは、次の日にまた作るので控えない)。 */
export async function notifyMail(d: Deps, u: { id: string; email_enc: string }, subject: string, body = NEWS, kind: 'news' | 'other' = 'other'): Promise<'sent' | 'full' | 'failed'> {
  try { // 知らせる途中の失敗で、済んだ手続きをやり直させない
    const r = await trySend(d, u, subject, body, kind);
    if (r !== 'sent' && kind === 'other') { const id = randomId(); await run(d, 'INSERT INTO outbox (id,user_id,subject,body_enc,next_at,at) SELECT ?1,id,?3,?4,?5,?5 FROM users WHERE id=?2', id, u.id, subject, await d.keys.seal('outbox:' + id, body), d.now()); }
    return r;
  } catch { console.error('notice not recorded'); return 'failed'; }
}
export async function trySend(d: Deps, u: { id: string; email_enc: string }, subject: string, body: string, kind: 'news' | 'other'): Promise<'sent' | 'full' | 'failed'> {
  if (!(await takeMail(d, kind))) return 'full';
  try { await d.mailer.send({ to: await emailOf(d, u), subject, text: body }); return 'sent'; } catch { console.error('mail failed'); return 'failed'; } // 宛先は記録しない
}

/** 運営に知らせる。会員番号や中身は書かない。送れなかった分は、枠に数えない。 */
export async function tellOwner(d: Deps, subject: string, text: string, kind: 'owner' | 'urgent' | 'usage' = 'owner'): Promise<boolean> {
  if (!d.owner || !(await takeMail(d, kind))) return false;
  try { await d.mailer.send({ to: d.owner, subject, text }); return true; } catch {
    console.error('owner mail failed'); await run(d, `UPDATE mail_days SET ${kind}=${kind}-1 WHERE day=? AND ${kind}>0`, new Date(d.now()).toISOString().slice(0, 10)); return false;
  }
}
const used = async (d: Deps, k: string) => (await one<{ n: number }>(d, 'SELECT n FROM rate_limits WHERE k=? AND expires_at>=?', k, d.now()))?.n ?? 0;
/**
 * まだ知らせていない通報があれば知らせる。通報を受けたときと、定期処理で呼ぶ。続けて届いても、間をあけて1通にまとめる。
 * 18歳未満の通報は間をあけず、数も別に数える。1人が続けて通報しても、すぐに知らせるのは1日に種類ごとに1件目だけにし、ほかの人の通報が埋もれないようにする。
 */
export async function tellReports(d: Deps): Promise<void> {
  // 同時に届いた通報で、知らせが何通も出ないように、1つずつ行う。待たずに帰った分は、定期処理が知らせる
  if (!d.owner || !(await rateLimit(d, 'owner:lock', 1, 30000))) return;
  try { await tellNow(d); } finally { await run(d, "DELETE FROM rate_limits WHERE k='owner:lock'"); }
}
async function tellNow(d: Deps): Promise<void> {
  const now = d.now(), rows = await all<{ category: string; quiet: number }>(d, `SELECT r.category, EXISTS (SELECT 1 FROM reports q WHERE q.reporter_id=r.reporter_id AND q.told=1 AND q.created_at>?1 AND (q.category=?2)=(r.category=?2)) AS quiet
    FROM reports r WHERE r.status='open' AND r.told=0 AND r.created_at<=?3`, now - DAY, REPORT_CATEGORIES[0], now), loud = rows.filter((r) => !r.quiet);
  if (!loud.length) return;
  const kind = loud.some((r) => r.category === REPORT_CATEGORIES[0]) ? 'urgent' : 'other', key = `owner:${kind}:${jstDay(now)}`;
  if ((kind === 'other' && (await used(d, 'owner:report'))) || (await used(d, key)) >= LIMITS.ownerReportsPerDay[kind]) return;
  if (!(await tellOwner(d, kind === 'urgent' ? '至急の確認のお願い' : '確認のお願い', `新しい通報が${rows.length}件届きました。管理画面で確認してください。`, kind === 'urgent' ? 'urgent' : 'owner'))) return;
  await run(d, "UPDATE reports SET told=1 WHERE status='open' AND told=0 AND created_at<=?", now);
  await rateLimit(d, key, 1, DAY); await rateLimit(d, 'owner:report', 1, LIMITS.ownerNoticeMinutes * 60000 - 1000);
}
/** 待っている仕事を、1日2回まとめて知らせる。何もなければ送らない。 */
export async function tellDigest(d: Deps): Promise<void> {
  const h = new Date(d.now() + 9 * 3600000).getUTCHours(), slot = `${jstDay(d.now())}:${h}`;
  if (!d.owner || !(LIMITS.ownerDigestHours as readonly number[]).includes(h) || (await setting(d, 'digest')) === slot) return;
  const at = d.now() - 1; // 数えている間に届いた通報は、知らせていないものとして残す
  const n = (await one<Record<string, number>>(d, `SELECT (SELECT COUNT(*) FROM reports WHERE status='open') AS 通報, (SELECT COUNT(*) FROM age_checks WHERE status='pending') AS 年齢確認,
    (SELECT COUNT(*) FROM photos WHERE status='pending') AS 写真, (SELECT COUNT(*) FROM payments WHERE status='waiting') AS 入金の申込み, (SELECT COUNT(*) FROM refunds WHERE sent_at IS NOT NULL AND done_at IS NULL) AS 返金, (SELECT COUNT(*) FROM receipts WHERE status='open') AS 合わない入金`))!;
  const list = Object.entries(n).filter(([, v]) => v);
  if (!list.length || (await tellOwner(d, '確認のお願い', `待っている仕事があります。\n\n${list.map(([k, v]) => `${k}: ${v}件`).join('\n')}\n\n管理画面で確認してください。`))) await d.db.batch([d.db.prepare("UPDATE reports SET told=1 WHERE status='open' AND created_at<=?").bind(at), d.db.prepare('INSERT INTO settings (k,v) VALUES (?1,?2) ON CONFLICT(k) DO UPDATE SET v=?2').bind('digest', slot)]);
}

// ---- 会話の終わりと、通報できる相手 ----
/** 会話を終える。終わった印を付けて画面から消し、行は残す(論理削除)。いつまで残すかは housekeeping が決める。 */
export const endStatements = (d: Deps, me: string, other: string) => [
  d.db.prepare(`INSERT INTO parted (a_id,b_id,no_use) SELECT a_id,b_id,MAX(no_use) FROM matches WHERE a_id=MIN(?1,?2) AND b_id=MAX(?1,?2) AND NOT EXISTS (SELECT 1 FROM users WHERE id IN (?1,?2) AND status='left') GROUP BY a_id,b_id
    ON CONFLICT(a_id,b_id) DO UPDATE SET no_use=MAX(no_use,excluded.no_use)`).bind(me, other),
  d.db.prepare('UPDATE matches SET ended_at=?3 WHERE ended_at IS NULL AND a_id=MIN(?1,?2) AND b_id=MAX(?1,?2)').bind(me, other, d.now()),
  d.db.prepare('DELETE FROM likes WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1)').bind(me, other),
  d.db.prepare('DELETE FROM photo_grants WHERE (owner_id=?1 AND viewer_id=?2) OR (owner_id=?2 AND viewer_id=?1)').bind(me, other),
];
/** 相手が登録し直していて、いまの登録と会話が続いているときは、それも終える。 */
/** 通報やブロックがあった二人の会話に、「データとして使わない」印を付ける。あとでブロックを外しても、通報の記録が消えても、印は残る。どちらかが登録し直していても、同じアドレスなら両方の会話に付ける。 */
export const noUse = (d: Deps, me: string, hash: string) => ['matches', 'parted'].map((t) => d.db.prepare(`WITH me AS (SELECT id FROM users WHERE id=?1 OR left_hash=(SELECT email_hash FROM users WHERE id=?1)),
  you AS (SELECT id FROM users WHERE email_hash=?2 OR left_hash=?2)
  UPDATE ${t} SET no_use=1 WHERE (a_id IN (SELECT id FROM me) AND b_id IN (SELECT id FROM you)) OR (a_id IN (SELECT id FROM you) AND b_id IN (SELECT id FROM me))`).bind(me, hash));
export const block = async (d: Deps, me: string, r: Reportable) => { const now = await one<{ id: string }>(d, 'SELECT id FROM users WHERE email_hash=? AND id<>?', r.email_hash, r.id); return d.db.batch([...(now ? endStatements(d, me, now.id) : []), d.db.prepare('INSERT OR IGNORE INTO blocks (id,from_id,to_hash,to_id,label,at) VALUES (?,?,?,?,?,?)').bind(randomId(), me, r.email_hash, r.id, r.nickname, d.now()), ...endStatements(d, me, r.id), ...noUse(d, me, r.email_hash)]); };

/** 会話を残すことへの同意を取り消した人の、7日を過ぎた会話を消す。 */
export const dropKept = (d: Deps, me: string) => d.db.prepare('DELETE FROM matches WHERE (a_id=?1 OR b_id=?1) AND ended_at<?2').bind(me, d.now() - LIMITS.endedTalkDays * DAY);

export interface Reportable { id: string; nickname: string; member_no: string; email_hash: string; match_id: string | null }
/** 通報とブロックができる相手: いま見える人、会話が終わって7日以内の人、自分がブロックした人。先にブロックされても、相手が退会しても通報できる。 */
export async function reportable(d: Deps, me: string, other: string): Promise<Reportable | null> {
  const r = await one<Reportable & { known: number }>(d, `SELECT u.id, p.nickname, u.member_no, COALESCE(u.left_hash,u.email_hash) AS email_hash,
      (SELECT m.id FROM matches m WHERE m.a_id=MIN(?1,u.id) AND m.b_id=MAX(?1,u.id) AND (m.ended_at IS NULL OR m.ended_at>?3) ORDER BY m.ended_at IS NOT NULL, m.last_at DESC LIMIT 1) AS match_id,
      EXISTS (SELECT 1 FROM blocks b WHERE b.from_id=?1 AND b.to_id=u.id) AS known
    FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.id=?2 AND u.id<>?1`, me, other, d.now() - LIMITS.endedTalkDays * DAY);
  return r && (r.match_id || r.known || (await visibleCard(d, me, other))) ? r : null;
}
export const endedTalks = (d: Deps, me: string) => all<{ id: string; nickname: string; ended_at: number }>(d, `SELECT u.id, p.nickname, MAX(m.ended_at) AS ended_at FROM matches m JOIN users u ON u.id=CASE WHEN m.a_id=?1 THEN m.b_id ELSE m.a_id END
  JOIN profiles p ON p.user_id=u.id WHERE m.ended_at>?2 AND (m.a_id=?1 OR m.b_id=?1) GROUP BY u.id ORDER BY 3 DESC LIMIT 20`, me, d.now() - LIMITS.endedTalkDays * DAY);

/** 通報に添える会話。暗号を解かずに写すので、件数が多くても計算は増えない。 */
export interface Evidence { match: string; list: { by: '通報した人' | '相手'; at: number; body: string }[] }
export async function evidence(d: Deps, me: string, matchId: string, last: number, near = 0): Promise<Evidence> {
  const rows = await all<{ sender_id: string; body_enc: string; created_at: number }>(d, `SELECT sender_id,body_enc,created_at FROM messages WHERE match_id=?1 AND (
      seq IN (SELECT seq FROM messages WHERE match_id=?1 ORDER BY seq DESC LIMIT ?2)
      OR (?3>0 AND (seq IN (SELECT seq FROM messages WHERE match_id=?1 AND seq<=?3 ORDER BY seq DESC LIMIT ?4) OR seq IN (SELECT seq FROM messages WHERE match_id=?1 AND seq>?3 ORDER BY seq LIMIT ?4)))) ORDER BY seq`, matchId, last, near, LIMITS.reportAround);
  return { match: matchId, list: rows.map((r) => ({ by: r.sender_id === me ? '通報した人' : '相手', at: r.created_at, body: r.body_enc })) };
}

// ---- 画像の置き場所 ----
/** 置く前に控えを書く。done を呼ぶ前に失敗したら画像を消す。処理ごと落ちても housekeeping が控えを見て消す。 */
export async function putFile(d: Deps, key: string, bytes: Uint8Array<ArrayBuffer>, ttl: number | undefined, save: () => Promise<boolean>): Promise<boolean> {
  await run(d, 'INSERT INTO file_drafts (k,at) VALUES (?,?)', key, d.now());
  let ok = false;
  try { await d.files.put(key, await d.keys.sealBytes(key, bytes), ttl); ok = await save(); } catch { console.error('file save failed'); }
  if (ok) await run(d, 'DELETE FROM file_drafts WHERE k=?', key);
  else await dropFiles(d, [key]);
  return ok;
}
/** 消す画像の控え。表の書き換えと同じ batch に入れ、そのあとで dropFiles を呼ぶ。at=0 は、すぐに消してよい印。 */
export const dropLater = (d: Deps, key: string) => d.db.prepare('INSERT INTO file_drafts (k,at) VALUES (?,0) ON CONFLICT(k) DO UPDATE SET at=0').bind(key);
/** 画像を消す。置き場所の不調で消せなくても、済んだ手続きは止めない。控えが残り、housekeeping がもう一度消す。 */
export async function dropFiles(d: Deps, keys: (string | null | undefined)[]): Promise<void> {
  const ks = keys.filter((k): k is string => !!k);
  if (!ks.length) return;
  await d.db.batch(ks.map((k) => dropLater(d, k)));
  try { await d.files.delete(ks); } catch { return console.error('file delete failed; will retry'); }
  await d.db.batch(ks.map((k) => d.db.prepare('DELETE FROM file_drafts WHERE k=?').bind(k)));
}

// ---- 退会 ----
/** 登録し直しを止める。その人の会話は、ほかの相手との分も、データとして使わない。退会の文より前に入れる */
export const banning = (d: Deps, emailHash: string) => [d.db.prepare('INSERT OR REPLACE INTO banned (email_hash,until) VALUES (?,?)').bind(emailHash, d.now() + LIMITS.banDays * DAY),
  d.db.prepare('UPDATE matches SET no_use=1 WHERE a_id IN (SELECT id FROM users WHERE email_hash=?1 OR left_hash=?1) OR b_id IN (SELECT id FROM users WHERE email_hash=?1 OR left_hash=?1)').bind(emailHash)];
/** 運営の判断で登録を止める(18歳未満、強制退会など) */
export const ban = (d: Deps, emailHash: string) => d.db.batch(banning(d, emailHash));
const filesOf = async (d: Deps, id: string) => (await all<{ k: string }>(d, `SELECT file_key AS k FROM age_checks WHERE user_id=?1 AND file_key IS NOT NULL
    UNION SELECT clear_key FROM photos WHERE user_id=?1`, id)).map((f) => f.k);
const clean = (d: Deps, id: string, files: string[]) => [
    ...files.map((k) => dropLater(d, k)),
    d.db.prepare("UPDATE payments SET status='cancelled' WHERE user_id=? AND status='waiting'").bind(id),
    d.db.prepare('DELETE FROM login_codes WHERE email_hash=(SELECT email_hash FROM users WHERE id=?)').bind(id),
    // 回数の記録は、最後の「:」のあとに会員の番号かアドレスの照合用の値が付く
    d.db.prepare("DELETE FROM rate_limits WHERE substr(k,-1-length(?1))=':'||?1 OR substr(k,-44)=':'||(SELECT email_hash FROM users WHERE id=?1)").bind(id),
];
/**
 * 退会。本人の情報はすぐに消す。会話の行だけは、印を付けて残す(論理削除)。
 * 残った人が通報できるように、番号、ニックネーム、照合用の値を7日だけ残し、housekeeping が消す。
 */
export async function leaveUser(d: Deps, id: string): Promise<void> { const { list, files } = await leaving(d, id); await d.db.batch(list); await dropFiles(d, files); }
/** 退会の文。ほかの操作と同じ batch に入れるときに使う。終わったら files を消す。 */
export async function leaving(d: Deps, id: string): Promise<{ list: D1PreparedStatement[]; files: string[] }> {
  const now = d.now(), files = await filesOf(d, id);
  return { files, list: [
    ...clean(d, id, files),
    ...['payments', 'refunds'].map((t) => d.db.prepare(`UPDATE ${t} SET user_id=NULL WHERE user_id=?`).bind(id)),
    d.db.prepare('UPDATE matches SET ended_at=?2 WHERE ended_at IS NULL AND (a_id=?1 OR b_id=?1)').bind(id, now),
    ...['sessions', 'age_checks', 'photos', 'hidden_contacts', 'member_usage', 'outbox', 'paces'].map((t) => d.db.prepare(`DELETE FROM ${t} WHERE user_id=?`).bind(id)),
    ...['likes', 'passes'].map((t) => d.db.prepare(`DELETE FROM ${t} WHERE from_id=?1 OR to_id=?1`).bind(id)),
    d.db.prepare('DELETE FROM photo_grants WHERE owner_id=?1 OR viewer_id=?1').bind(id),
    d.db.prepare('DELETE FROM parted WHERE a_id=?1 OR b_id=?1').bind(id),
    d.db.prepare('DELETE FROM blocks WHERE from_id=?').bind(id),
    d.db.prepare("UPDATE profiles SET area='', topics='[]', style='', times='[]', about='', wish='' WHERE user_id=?").bind(id),
    d.db.prepare(`UPDATE users SET status='left', left_at=?2, left_hash=email_hash, email_hash='left:'||id, email_enc='', gender=NULL, birth_year=NULL, age_status='none', age_checked_day=NULL,
      queued_at=NULL, admitted_at=NULL, paid_until=NULL, suspended_at=NULL, money_op='left', hidden=0, notify=0, likes_seen_at=0, created_at=?2, seen_day=NULL, notified_day=NULL, terms_at=NULL, privacy_at=NULL, pace_ok=NULL, pace_at=NULL WHERE id=?1 AND status<>'left'`).bind(id, now),
  ] };
}
/** 登録ごと、すぐに消す。18歳未満だった人に使う(会話はまだ始まっていない)。 */
export async function eraseUser(d: Deps, id: string): Promise<void> {
  const files = await filesOf(d, id);
  await d.db.batch([...clean(d, id, files), d.db.prepare('DELETE FROM users WHERE id=?').bind(id)]); // ほかの表は外部キーで一緒に消える
  await dropFiles(d, files);
}
