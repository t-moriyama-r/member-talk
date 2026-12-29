import { DAY, LIMITS } from './config.ts';
import { randomId } from './crypto.ts';
import type { Deps, User } from './deps.ts';
import { all, notifyMail, one, run, userById } from './store.ts';
import { dayLabel, jstDay, yen } from './util.ts';

export interface Payment {
  id: string; user_id: string | null; member_no: string; provider: string; amount: number;
  status: 'waiting' | 'confirmed' | 'expired' | 'cancelled' | 'refunded';
  requested_at: number; expires_at: number; received_day: string | null; confirmed_at: number | null;
  period_start: number | null; period_end: number | null; refunded_at: number | null; refund_amount: number | null;
}
export const openPayment = (d: Deps, userId: string) =>
  one<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status='waiting' AND expires_at>?", userId, d.now());

/** まだ始まっていない、支払い済みの分。先に払えるのは次の1回分まで。始まる前なら、本人が全額の返金を頼める。 */
export const nextPayment = (d: Deps, userId: string) => one<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status='confirmed' AND period_start>? ORDER BY period_start LIMIT 1", userId, d.now());

/** 申込み。すでに申込み中ならそれを返す。戻り値の redirect は、カード決済に替えたときに使う。 */
export async function requestPayment(d: Deps, u: User): Promise<{ payment: Payment; redirect: string | null } | null> {
  if (await nextPayment(d, u.id)) return null;
  await run(d, "UPDATE payments SET status='expired' WHERE user_id=? AND status='waiting' AND expires_at<=?", u.id, d.now());
  await run(d, `INSERT OR IGNORE INTO payments (id,user_id,member_no,provider,amount,requested_at,expires_at) VALUES (?,?,?,?,?,?,?)`,
    randomId(), u.id, u.member_no, d.payment.id, d.config.price, d.now(), d.now() + LIMITS.paymentWaitDays * DAY);
  const payment = (await openPayment(d, u.id))!;
  const r = await d.payment.start({ paymentId: payment.id, memberNo: u.member_no, amount: payment.amount });
  return { payment, redirect: r.kind === 'redirect' ? r.url : null };
}

/** again: 同じ入金をもう記録しているかもしれない。別の入金だと確かめてから、もう一度送る */
export type Confirm = { ok: true } | { ok: false; reason: string; again?: boolean };
/** 同じ日、同じ金額、同じ番号の記録がもうあるか。 */
const twin = (d: Deps, day: string, amount: number, no: string | null) => one(d, `SELECT 1 FROM payments WHERE received_day=?1 AND member_no=?3
  UNION ALL SELECT 1 FROM receipts WHERE day=?1 AND amount=?2 AND member_no IS ?3 LIMIT 1`, day, amount, no);
const realDay = (d: Deps, day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day + 'T00:00:00Z').toJSON()?.slice(0, 10) === day && day <= jstDay(d.now());
/** 入金の確認。二度押しても期間は一度しか延びない。残りがあるうちの更新は、その続きから数える。 */
export async function confirmPayment(d: Deps, id: string, received: number, day: string, again = false): Promise<Confirm> {
  const p = await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id);
  if (!p) return { ok: false, reason: '申込みが見つかりません。' };
  // 先に記録した足りない入金があれば、合わせて数える
  const parts = await all<{ id: string; amount: number }>(d, "SELECT id,amount FROM receipts WHERE member_no=? AND status='open' AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.receipt_id=receipts.id AND f.done_at IS NULL)", p.member_no), had = parts.reduce((n, x) => n + x.amount, 0);
  const whole = received === p.amount, sum = !whole && had > 0 && received + had === p.amount;
  if (!whole && !sum) return { ok: false, reason: `申込みは${yen(p.amount)}です。金額が違うときは確定できません。「合わない入金」に記録し、差額を受け取ってから確定するか、返金してください。${had ? `この番号には、先に記録した${yen(had)}があります。` : ''}` };
  if (!realDay(d, day)) return { ok: false, reason: '入金日を入れてください。先の日付や、ない日付は使えません。' };
  if (p.user_id && p.status !== 'confirmed' && (await nextPayment(d, p.user_id))) return { ok: false, reason: '次の1回分まで支払い済みのため、確定できません。「合わない入金」に記録して返金してください。' };
  if (!again && ['waiting', 'expired', 'cancelled'].includes(p.status) && (await twin(d, day, received, p.member_no))) return { ok: false, again: true, reason: `会員番号${p.member_no}には、同じ日の入金の記録がもうあります。銀行の明細に2件あることを確かめてから、もう一度押してください。` };
  const now = d.now(), len = d.config.periodDays * DAY;
  // 期限切れのあとに振り込まれた分も確定できる
  const [res] = await d.db.batch([
    d.db.prepare(`UPDATE payments SET status='confirmed', received_day=?2, confirmed_at=?3,
        period_start=MAX(?3, COALESCE((SELECT paid_until FROM users WHERE id=payments.user_id),0)),
        period_end=MAX(?3, COALESCE((SELECT paid_until FROM users WHERE id=payments.user_id),0))+?4
      WHERE id=?1 AND status IN ('waiting','expired','cancelled') AND user_id IS NOT NULL`).bind(id, day, now, len),
    d.db.prepare(`UPDATE users SET paid_until=MAX(COALESCE(paid_until,0),(SELECT period_end FROM payments WHERE id=?1))
      WHERE id=(SELECT user_id FROM payments WHERE id=?1 AND status='confirmed' AND confirmed_at=?2)`).bind(id, now),
    ...(sum ? parts : []).map((x) => d.db.prepare("UPDATE receipts SET status='used', payment_id=?2, closed_at=?3 WHERE id=?1 AND status='open' AND EXISTS (SELECT 1 FROM payments WHERE id=?2 AND confirmed_at=?3)").bind(x.id, id, now)),
  ]);
  if (!res!.meta.changes) return { ok: false, reason: 'この申込みは、もう処理が終わっています。' };
  const u = await userById(d, p.user_id!), done = (await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id))!;
  if (u) {
    const o = d.config.operator;
    // 入金からすぐに使えるときは、運営者の住所を載せない。使い始めが先になるとき(前倒しの更新)は、特定商取引法13条の通知にあたるので載せる
    const who = done.period_start! > now ? `氏名: ${o.name}\n住所: ${o.address}\n電話: ${o.tel}` : `運営者の氏名、住所、電話番号は、ご請求があればお知らせします。\n${o.mail}`;
    await notifyMail(d, u, 'お支払いを確認しました', `お支払いを確認しました。\n\n受け取った金額: ${yen(p.amount)}\n受け取った日: ${day}\nご利用できる期間: ${dayLabel(done.period_start!)}から${dayLabel(done.period_end!)}まで\n自動更新はありません。\n\n${d.config.mailFromName}\n${who}`);
  }
  return { ok: true };
}

// ---- 期間の計算 ----
/**
 * まだ使っていない分を、残っている支払いから並べ直す。from は残りを数え始める時刻(利用を止めている人は、止めた時刻)。
 * to を渡すと、残りの全部をその時刻から始める(利用を再開するとき)。
 */
async function replan(d: Deps, userId: string, from: number, drop: string | null, to = from) {
  const rows = await all<{ id: string; period_start: number; period_end: number }>(d, "SELECT id,period_start,period_end FROM payments WHERE user_id=? AND status='confirmed' AND period_end>? ORDER BY period_start, id", userId, from);
  if (!rows.length) return [];
  const list: D1PreparedStatement[] = []; let end = to;
  for (const p of rows) {
    if (p.id === drop) continue;
    const started = p.period_start <= from, start = started ? p.period_start : end, stop = end + p.period_end - Math.max(from, p.period_start);
    list.push(d.db.prepare('UPDATE payments SET period_start=?2, period_end=?3, reminded=CASE WHEN period_end=?3 THEN reminded ELSE 0 END WHERE id=?1').bind(p.id, start, stop)); end = stop;
  }
  // 期限が変わったので、送り直しを待っている古い期限の案内は送らない
  return [...list, d.db.prepare('UPDATE users SET paid_until=? WHERE id=?').bind(end, userId), d.db.prepare('DELETE FROM outbox WHERE user_id=? AND subject=?').bind(userId, DUE)];
}
export const DUE = 'ご利用期限のお知らせ';

/** 利用を止める。 */
export const suspend = (d: Deps, userId: string) => run(d, "UPDATE users SET status='suspended', suspended_at=COALESCE(suspended_at,?) WHERE id=? AND status='active'", d.now(), userId);
/** 再開する。違反がなかったときは、止めていた日数を期間に足す。 */
export async function resume(d: Deps, u: User, clean: boolean): Promise<boolean> {
  if (u.status !== 'suspended') return false;
  const plan = clean && u.suspended_at ? await replan(d, u.id, u.suspended_at, null, d.now()) : [];
  await d.db.batch([...plan, d.db.prepare("UPDATE users SET status='active', suspended_at=CASE WHEN age_status IN ('approved') THEN NULL WHEN paid_until IS NOT NULL THEN ?2 END WHERE id=?1 AND status='suspended'").bind(u.id, d.now())]); // 書類の出し直しが残っていれば、続けて数える
  const v = await userById(d, u.id);
  await notifyMail(d, u, 'お手続きが終わりました', `確認が終わり、また使えるようになりました。ご不便をおかけしました。${plan.length && v?.paid_until ? `\n止めていた日数を足し、ご利用期限は${jstDay(v.paid_until).replaceAll('-', '/')}になりました。` : ''}`);
  return true;
}

/** 書類をもう一度出してもらう。確認が終わるまで、ほかの会員に見えず、使えない。その日数は、確認が終わったときに期間に足す。 */
export async function recheck(d: Deps, u: User): Promise<boolean> {
  if (!(await run(d, "UPDATE users SET age_status='none', suspended_at=COALESCE(suspended_at,?) WHERE id=? AND age_status='approved' AND status<>'left'", d.now(), u.id))) return false;
  await notifyMail(d, u, 'お手続きのお願い'); return true;
}
/** 出し直しの確認が終わったときに、使えなかった日数を足す SQL。 */
export const giveBack = async (d: Deps, u: { id: string; status: string; suspended_at: number | null }) =>
  u.status === 'active' && u.suspended_at ? [...(await replan(d, u.id, u.suspended_at, null, d.now())), d.db.prepare('UPDATE users SET suspended_at=NULL WHERE id=?').bind(u.id)] : [];

// ---- 返金と、合わない入金 ----
export interface Receipt { id: string; day: string; amount: number; member_no: string | null; memo: string; status: 'open' | 'used' | 'refunded'; payment_id: string | null; refund_amount: number | null; created_at: number }
export interface Refund { id: string; payment_id: string | null; receipt_id: string | null; user_id: string | null; member_no: string | null; amount: number; bank_enc: string | null; created_at: number; sent_at: number | null; done_at: number | null }

export async function addReceipt(d: Deps, day: string, amount: number, no: string | null, memo: string, again = false): Promise<Confirm> {
  if (!realDay(d, day)) return { ok: false, reason: '入金日を入れてください。先の日付や、ない日付は使えません。' };
  if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000) return { ok: false, reason: '受け取った金額を入れてください。' };
  if (!again && (await twin(d, day, amount, no))) return { ok: false, again: true, reason: '同じ日の、同じ入金の記録がもうあります。銀行の明細に2件あることを確かめてから、もう一度押してください。' };
  await run(d, 'INSERT INTO receipts (id,day,amount,member_no,memo,created_at) VALUES (?,?,?,?,?,?)', randomId(), day, amount, no, memo.slice(0, 40), d.now());
  return { ok: true };
}

type Source = { payment: string } | { receipt: string };
/** 返金のもとになる入金。受け取った額と、いまの持ち主を返す。 */
async function sourceOf(d: Deps, s: Source): Promise<{ amount: number; member_no: string | null; user_id: string | null; p: Payment | null } | null> {
  if ('payment' in s) { const p = await one<Payment>(d, "SELECT * FROM payments WHERE id=? AND status<>'refunded'", s.payment); return p && { amount: p.amount, member_no: p.member_no, user_id: p.user_id, p }; }
  return one(d, "SELECT r.amount, r.member_no, u.id AS user_id, NULL AS p FROM receipts r LEFT JOIN users u ON u.member_no=r.member_no AND u.status<>'left' WHERE r.id=? AND r.status='open'", s.receipt);
}
const badAmount = (n: number, max: number) => (!Number.isInteger(n) || n <= 0 ? '返金する金額を入れてください。' : n > max ? `返金は、受け取った${yen(max)}までです。` : null);
const key = (s: Source) => ('payment' in s ? [s.payment, null] : [null, s.receipt]) as [string | null, string | null];

/** 返金先を聞く。会員にはメールで知らせ、退会した人には、口座を書く画面の番地を運営が返信で伝える。 */
export async function askRefund(d: Deps, s: Source, amount: number, tell = true): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const x = await sourceOf(d, s), bad = x ? badAmount(amount, x.amount) : '返金できる記録がありません。';
  if (!x || bad) return { ok: false, reason: bad! };
  const [pid, rid] = key(s), now = d.now();
  // 前に聞いた分があれば、新しい番地に替える。古い番地は使えなくなる
  await d.db.batch([d.db.prepare('DELETE FROM refunds WHERE done_at IS NULL AND (payment_id=?1 OR receipt_id=?2)').bind(pid, rid),
    d.db.prepare('INSERT INTO refunds (id,payment_id,receipt_id,user_id,member_no,amount,created_at) VALUES (?,?,?,?,?,?,?)').bind(randomId(), pid, rid, x.user_id, x.member_no, amount, now)]);
  const f = (await one<{ id: string }>(d, 'SELECT id FROM refunds WHERE done_at IS NULL AND (payment_id=?1 OR receipt_id=?2)', pid, rid))!;
  const u = x.user_id && tell ? await userById(d, x.user_id) : null;
  if (u) await notifyMail(d, u, 'お手続きのお願い', '返金の手続きがあります。ログインして「お支払い」の画面から、返金先を送ってください。');
  return { ok: true, id: f.id };
}
/** 口座を書く画面。開けるのは、まだ書かれていないものだけ。 */
export const openRefund = (d: Deps, id: string) => one<Refund>(d, 'SELECT * FROM refunds WHERE id=? AND sent_at IS NULL AND done_at IS NULL AND created_at>?', id, d.now() - LIMITS.refundFormDays * DAY);
export async function sendBank(d: Deps, id: string, bank: string[]): Promise<boolean> {
  return !!(await run(d, 'UPDATE refunds SET bank_enc=?2, sent_at=?3 WHERE id=?1 AND sent_at IS NULL AND done_at IS NULL', id, await d.keys.seal('refund:' + id, JSON.stringify(bank)), d.now()));
}

/** 返金を記録する。お金を送る操作は銀行の画面で行う。確認済みの分なら、残りの期間を取り消し、ほかの支払いの分を前に詰める。口座は消す。 */
export async function recordRefund(d: Deps, s: Source, amount: number): Promise<Confirm> {
  const x = await sourceOf(d, s), bad = x ? badAmount(amount, x.amount) : '返金できる記録がありません。';
  if (!x || bad) return { ok: false, reason: bad! };
  const now = d.now(), [pid, rid] = key(s), u = x.user_id ? await userById(d, x.user_id) : null;
  await d.db.batch([
    ...(x.p?.status === 'confirmed' && u ? await replan(d, u.id, u.suspended_at ?? now, x.p.id) : []),
    x.p ? d.db.prepare("UPDATE payments SET status='refunded', refunded_at=?2, refund_amount=?3 WHERE id=?1 AND status<>'refunded'").bind(pid, now, amount)
      : d.db.prepare("UPDATE receipts SET status='refunded', closed_at=?2, refund_amount=?3 WHERE id=?1 AND status='open'").bind(rid, now, amount),
    d.db.prepare('UPDATE refunds SET bank_enc=NULL, done_at=?3 WHERE done_at IS NULL AND (payment_id=?1 OR receipt_id=?2)').bind(pid, rid, now),
  ]);
  if (u) await notifyMail(d, u, 'お手続きが終わりました', `返金の手続きをしました。\n\n金額: ${yen(amount)}\n\n口座に入る日は、銀行によって変わります。お預かりした口座の情報は消しました。`);
  return { ok: true };
}
