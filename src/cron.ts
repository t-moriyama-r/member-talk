import { DAY, LIMITS } from './config.ts';
import { ASK, DUE } from './billing.ts';
import { randomId } from './crypto.ts';
import type { Deps, User } from './deps.ts';
import { countPaces } from './pace.ts';
import { consented, countTalks } from './stats.ts';
import { all, counts, dropFiles, dropLater, notifyMail, run, setSetting, setting, tellDigest, tellReports, trySend } from './store.ts';
import { jstDay } from './util.ts';

/** SQL: 期限の案内を送ってよい人。?1 はいま、?2 は7日 */
const ENDING = "u.status='active' AND u.suspended_at IS NULL AND u.paid_until>?1 AND u.paid_until-?1<=?2";

/** 10分ごとに動かす。1回の仕事は小さくし、残りは次の回に回す。何度動いても結果は同じ。 */
export async function housekeeping(d: Deps): Promise<void> {
  const now = d.now(), today = jstDay(now);

  // 身分証の画像は、審査が終わらなくても72時間で消す
  const stale = await all<{ id: string; user_id: string; file_key: string | null; email_enc: string }>(d,
    `SELECT a.id, a.user_id, a.file_key, u.email_enc FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.status='pending' AND a.submitted_at<? ORDER BY a.submitted_at LIMIT 5`, now - LIMITS.ageImageHours * 3600000);
  for (const a of stale) {
    await d.db.batch([
      ...(a.file_key ? [dropLater(d, a.file_key)] : []),
      d.db.prepare("UPDATE age_checks SET status='expired', file_key=NULL, decided_at=? WHERE id=?").bind(now, a.id),
      d.db.prepare("UPDATE users SET age_status='none' WHERE id=? AND age_status='pending'").bind(a.user_id),
    ]);
    await dropFiles(d, [a.file_key]);
    await notifyMail(d, { id: a.user_id, email_enc: a.email_enc }, 'お手続きのお願い');
  }
  // 途中で失敗して、どの表からも使われていない画像を消す
  const drafts = await all<{ k: string }>(d, 'SELECT k FROM file_drafts WHERE at<? LIMIT 20', now - 3600000);
  if (drafts.length) {
    const used = new Set((await all<{ k: string }>(d, `SELECT clear_key AS k FROM photos WHERE clear_key IN (SELECT k FROM file_drafts) UNION SELECT file_key FROM age_checks WHERE file_key IN (SELECT k FROM file_drafts)`)).map((r) => r.k));
    for (const k of used) await run(d, 'DELETE FROM file_drafts WHERE k=?', k);
    await dropFiles(d, drafts.map((r) => r.k).filter((k) => !used.has(k))); // 消せなければ控えが残り、次の回にまた消す
  }

  // トップページの会員数は、開かれるたびに数えずここで数えておく
  // 会員の表を端から読む仕事は、1時間に1回だけにする
  const hourly = new Date(now).getUTCMinutes() < 10;
  if (hourly) { const c = await counts(d); await setSetting(d, 'counts', JSON.stringify({ women: c.women, men: c.men, at: now })); }

  // 残している会話の同意を1件ずつ見直すので、1時間に1回だけにする。同意の取り消しは、押したときにその場で消している
  const hourNo = String(Math.floor(now / 3600000)), sweep = (await setting(d, 'sweep')) !== hourNo;
  await d.db.batch([
    d.db.prepare("UPDATE payments SET status='expired' WHERE status='waiting' AND expires_at<=?").bind(now),
    d.db.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now),
    d.db.prepare('DELETE FROM login_codes WHERE expires_at<=?').bind(now),
    d.db.prepare('DELETE FROM rate_limits WHERE expires_at<=?').bind(now),
    d.db.prepare('DELETE FROM banned WHERE until<=?').bind(now),
    d.db.prepare("DELETE FROM reports WHERE (status='closed' AND closed_at<?1) OR created_at<?2").bind(now - LIMITS.evidenceDays * DAY, now - LIMITS.openReportDays * DAY),
    // 終わった会話。7日を超えて残すのは、使う目的を示して、二人とも別に同意した分だけ。通報された会話と、どちらかがブロックした会話は残さない(ブロックの一覧から相手をたどれるため)
    ...(sweep ? [d.db.prepare(`DELETE FROM matches WHERE ended_at<?1 AND NOT (ended_at>=?3 AND ${consented('?2')})`).bind(now - LIMITS.endedTalkDays * DAY, d.config.talkUse, now - LIMITS.keptTalkDays * DAY), d.db.prepare("INSERT INTO settings (k,v) VALUES ('sweep',?1) ON CONFLICT(k) DO UPDATE SET v=?1").bind(hourNo)] : []),
    // 退会した人の番号など。7日で消し、残す会話があれば、だれの会話か分からない行だけを残す
    d.db.prepare("DELETE FROM users WHERE status='left' AND left_at<?1 AND NOT EXISTS (SELECT 1 FROM matches WHERE a_id=users.id OR b_id=users.id)").bind(now - LIMITS.endedTalkDays * DAY),
    d.db.prepare("DELETE FROM profiles WHERE user_id IN (SELECT id FROM users WHERE status='left' AND left_at<?1)").bind(now - LIMITS.endedTalkDays * DAY),
    d.db.prepare("UPDATE users SET left_hash=NULL, member_no='left:'||id WHERE status='left' AND left_at<?1 AND left_hash IS NOT NULL").bind(now - LIMITS.endedTalkDays * DAY),
    // 残した会話から、ブロックの一覧や通報をたどって、だれかが分からないようにする
    d.db.prepare("UPDATE blocks SET to_id=NULL WHERE to_id IN (SELECT id FROM users WHERE status='left' AND left_at<?1)").bind(now - LIMITS.endedTalkDays * DAY),
    d.db.prepare("UPDATE reports SET target_id=NULL WHERE target_id IN (SELECT id FROM users WHERE status='left' AND left_at<?1)").bind(now - LIMITS.endedTalkDays * DAY),
    // 返金先は、返金が済まなくても決めた日数で消す
    d.db.prepare("DELETE FROM refunds WHERE ((sent_at IS NULL AND created_at<?1) OR (done_at IS NULL AND sent_at<?2) OR done_at<?3) AND NOT (done_at IS NULL AND payment_id IS NOT NULL AND payment_id IN (SELECT id FROM payments WHERE status='refunding'))").bind(now - LIMITS.refundFormDays * DAY, now - LIMITS.refundKeepDays * DAY, now - 365 * DAY),
    d.db.prepare('DELETE FROM outbox WHERE at<?').bind(now - 3 * DAY),
    d.db.prepare('DELETE FROM usage WHERE day<?').bind(jstDay(now - 60 * DAY)),
    d.db.prepare('DELETE FROM mail_days WHERE day<?').bind(jstDay(now - 60 * DAY)),
    d.db.prepare('DELETE FROM member_usage WHERE day<?').bind(jstDay(now - 2 * DAY)),
    d.db.prepare('DELETE FROM audit_log WHERE at<?').bind(now - 365 * DAY),
  ]);

  // 取りやめた分の返金先も、同じ日数で消す。返金はまだなので、もう一度書いてもらう
  for (const x of await all<{ id: string; user_id: string | null; email_enc: string | null }>(d, "SELECT r.id, r.user_id, u.email_enc FROM refunds r JOIN payments p ON p.id=r.payment_id AND p.status='refunding' LEFT JOIN users u ON u.id=r.user_id WHERE r.done_at IS NULL AND r.sent_at<? LIMIT 5", now - LIMITS.refundKeepDays * DAY)) {
    await run(d, 'UPDATE refunds SET id=?2, bank_enc=NULL, sent_at=NULL WHERE id=?1', x.id, x.user_id ? randomId() : x.id); // 退会した人には新しい番地を伝えられないので、前の番地のままにする
    if (x.user_id && x.email_enc) await notifyMail(d, { id: x.user_id, email_enc: x.email_enc }, 'お手続きのお願い', ASK);
  }
  // お金の記録は、帳簿の保存期間のあとに消す。入金のなかった申込みは1年で消す。表を端から読むので、1日に1回だけ行う
  if ((await setting(d, 'daily')) !== today) await d.db.batch([
    d.db.prepare("DELETE FROM payments WHERE requested_at<?1 OR (status IN ('expired','cancelled') AND requested_at<?2)").bind(now - LIMITS.ledgerDays * DAY, now - 365 * DAY),
    d.db.prepare('DELETE FROM receipts WHERE created_at<?').bind(now - LIMITS.ledgerDays * DAY),
    d.db.prepare("INSERT INTO settings (k,v) VALUES ('daily',?1) ON CONFLICT(k) DO UPDATE SET v=?1").bind(today),
  ]);

  await tellReports(d);
  await tellDigest(d);

  let budget: number = LIMITS.mailsPerRun;
  // 送れなかったお知らせを送り直す
  const late = await all<{ id: string; user_id: string; email_enc: string; subject: string; body_enc: string; stale: number }>(d, `SELECT o.*, u.email_enc, (o.subject='${DUE}' AND NOT (${ENDING})) AS stale FROM outbox o JOIN users u ON u.id=o.user_id WHERE o.next_at<=?1 ORDER BY o.next_at LIMIT ?3`, now, 7 * DAY, budget);
  for (const o of late) {
    if (o.stale) { await run(d, 'DELETE FROM outbox WHERE id=?', o.id); continue; } // 送り直しを待つ間に、期限や状態が変わった
    const r = await trySend(d, { id: o.user_id, email_enc: o.email_enc }, o.subject, await d.keys.open('outbox:' + o.id, o.body_enc), 'other');
    if (r === 'full') break;
    // 届かないアドレスが1つあっても、ほかの人の分を止めない。間をあけて送り直し、3日でやめる
    if (r === 'sent') await run(d, 'DELETE FROM outbox WHERE id=?', o.id);
    else await run(d, 'UPDATE outbox SET tries=tries+1, next_at=?2+1800000*(1<<MIN(tries,5)) WHERE id=?1', o.id, now);
    budget--;
  }
  // 利用期限の案内(7日前と当日)。続きを支払い済みの人、利用を止めている人、返金した人には送らない
  const due = await all<User & { pid: string; step: number }>(d, `SELECT u.*, y.id AS pid, CASE WHEN u.paid_until-?1<=?2 THEN 2 ELSE 1 END AS step
    FROM users u JOIN payments y ON y.user_id=u.id AND y.status='confirmed' AND y.period_end=u.paid_until
    WHERE ${ENDING.replaceAll('?2', '?3')} AND y.reminded<CASE WHEN u.paid_until-?1<=?2 THEN 2 ELSE 1 END LIMIT ?4`, now, DAY, 7 * DAY, budget);
  for (const u of due) {
    await run(d, 'UPDATE payments SET reminded=? WHERE id=?', u.step, u.pid);
    await notifyMail(d, u, DUE, `ご利用期限は${jstDay(u.paid_until!).replaceAll('-', '/')}です。\n自動更新はありません。続ける場合は、ログインしてお手続きください。`);
    budget--;
  }

  await countTalks(d).catch(() => console.error('talk count failed')); // 数えられなければ、次の回にやり直す

  await tellNews(d, hourly, budget);
  await countPaces(d).catch(() => console.error('pace count failed')); // 計算が重くなっても、お知らせを止めないように、最後に行う
}

async function tellNews(d: Deps, hourly: boolean, budget: number): Promise<void> {
  const now = d.now(), today = jstDay(now);
  // 新着のお知らせは1人1日1通まで。朝9時から夜9時の間だけ送る
  const hour = Number(new Date(now + 9 * 3600000).getUTCHours());
  if (!hourly || hour < 9 || hour >= 21 || budget <= 0) return;
  const people = await all<User>(d, `SELECT u.* FROM users u WHERE u.notify=1 AND u.status='active' AND u.age_status='approved'
    AND (u.gender='f' OR u.admitted_at IS NOT NULL) AND COALESCE(u.notified_day,'')<?1 AND COALESCE(u.seen_day,'')<?1
    AND (EXISTS (SELECT 1 FROM likes l JOIN users x ON x.id=l.from_id WHERE l.to_id=u.id AND l.created_at>u.likes_seen_at AND x.status='active' AND x.age_status='approved'
          AND NOT EXISTS (SELECT 1 FROM likes k WHERE k.from_id=u.id AND k.to_id=l.from_id) AND NOT EXISTS (SELECT 1 FROM passes z WHERE z.from_id=u.id AND z.to_id=l.from_id)
          AND NOT EXISTS (SELECT 1 FROM hidden_contacts h WHERE h.user_id=x.id AND h.email_hash=u.email_hash)
          AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.from_id=u.id AND b.to_hash=x.email_hash) OR (b.from_id=x.id AND b.to_hash=u.email_hash)))
      OR EXISTS (SELECT 1 FROM matches m JOIN users x ON x.id=m.last_sender
          WHERE m.ended_at IS NULL AND (m.a_id=u.id OR m.b_id=u.id) AND m.last_sender<>u.id
          AND x.status='active' AND x.age_status='approved'
          AND m.last_at>CASE WHEN m.a_id=u.id THEN m.a_read_at ELSE m.b_read_at END
          AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.from_id=u.id AND b.to_hash=x.email_hash) OR (b.from_id=x.id AND b.to_hash=u.email_hash))))
    LIMIT ?2`, today, budget);
  for (const u of people) {
    if ((await notifyMail(d, u, 'お知らせがあります', undefined, 'news')) === 'full') break; // 枠が足りなければ、次の日に送る。届かない人は今日の分を終えたことにし、ほかの人を待たせない
    await run(d, 'UPDATE users SET notified_day=? WHERE id=?', today, u.id);
  }
}
