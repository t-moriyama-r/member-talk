import { DAY, LIMITS } from './config.ts';
import { randomId } from './crypto.ts';
import type { Deps, User } from './deps.ts';
import { emailOf, one, run, userById } from './store.ts';
import { dayLabel, yen } from './util.ts';

export interface Payment {
  id: string; user_id: string | null; member_no: string; provider: string; amount: number;
  status: 'waiting' | 'confirmed' | 'expired' | 'cancelled' | 'refunded';
  requested_at: number; expires_at: number; received_day: string | null; confirmed_at: number | null;
  period_start: number | null; period_end: number | null; refunded_at: number | null; refund_amount: number | null;
}
export const openPayment = (d: Deps, userId: string) =>
  one<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status='waiting' AND expires_at>?", userId, d.now());

/** 申込み。すでに申込み中ならそれを返す。戻り値の redirect は、カード決済に替えたときに使う。 */
export async function requestPayment(d: Deps, u: User): Promise<{ payment: Payment; redirect: string | null }> {
  await run(d, "UPDATE payments SET status='expired' WHERE user_id=? AND status='waiting' AND expires_at<=?", u.id, d.now());
  await run(d, `INSERT OR IGNORE INTO payments (id,user_id,member_no,provider,amount,requested_at,expires_at) VALUES (?,?,?,?,?,?,?)`,
    randomId(), u.id, u.member_no, d.payment.id, d.config.price, d.now(), d.now() + LIMITS.paymentWaitDays * DAY);
  const payment = (await openPayment(d, u.id))!;
  const r = await d.payment.start({ paymentId: payment.id, memberNo: u.member_no, amount: payment.amount });
  return { payment, redirect: r.kind === 'redirect' ? r.url : null };
}

export type Confirm = { ok: true } | { ok: false; reason: string };
/** 入金の確認。二度押しても期間は一度しか延びない。残りがあるうちの更新は、その続きから数える。 */
export async function confirmPayment(d: Deps, id: string, received: number, day: string): Promise<Confirm> {
  const p = await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id);
  if (!p) return { ok: false, reason: '申込みが見つかりません。' };
  if (received !== p.amount) return { ok: false, reason: `申込みは${yen(p.amount)}です。金額が違うときは確定できません。返金するか、差額を受け取ってから確定してください。` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, reason: '入金日を入れてください。' };
  const now = d.now(), len = d.config.periodDays * DAY;
  // 期限切れのあとに振り込まれた分も確定できる
  const [res] = await d.db.batch([
    d.db.prepare(`UPDATE payments SET status='confirmed', received_day=?2, confirmed_at=?3,
        period_start=MAX(?3, COALESCE((SELECT paid_until FROM users WHERE id=payments.user_id),0)),
        period_end=MAX(?3, COALESCE((SELECT paid_until FROM users WHERE id=payments.user_id),0))+?4
      WHERE id=?1 AND status IN ('waiting','expired','cancelled') AND user_id IS NOT NULL`).bind(id, day, now, len),
    d.db.prepare(`UPDATE users SET paid_until=MAX(COALESCE(paid_until,0),(SELECT period_end FROM payments WHERE id=?1))
      WHERE id=(SELECT user_id FROM payments WHERE id=?1 AND status='confirmed' AND confirmed_at=?2)`).bind(id, now),
  ]);
  if (!res!.meta.changes) return { ok: false, reason: 'この申込みは、もう処理が終わっています。' };
  const u = await userById(d, p.user_id!), done = (await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id))!;
  if (u) {
    const o = d.config.operator;
    // 入金からすぐに使えるときは、運営者の住所を載せない。使い始めが先になるとき(前倒しの更新)は、特定商取引法13条の通知にあたるので載せる
    const who = done.period_start! > now ? `氏名: ${o.name}\n住所: ${o.address}\n電話: ${o.tel}` : `運営者の氏名、住所、電話番号は、ご請求があればお知らせします。\n${o.mail}`;
    try {
      await d.mailer.send({
        to: await emailOf(d, u), subject: 'お支払いを確認しました',
        text: `お支払いを確認しました。\n\n受け取った金額: ${yen(p.amount)}\n受け取った日: ${day}\nご利用できる期間: ${dayLabel(done.period_start!)}から${dayLabel(done.period_end!)}まで\n自動更新はありません。\n\n${d.config.mailFromName}\n${who}`,
      });
    } catch { console.error('mail failed'); }
  }
  return { ok: true };
}

/** 返金を記録する。お金を送る操作は銀行の画面で行う。確認済みの分なら、その期間を取り消す。 */
export async function recordRefund(d: Deps, id: string, amount: number): Promise<Confirm> {
  const p = await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id);
  if (!p || p.status === 'refunded') return { ok: false, reason: '返金できる記録がありません。' };
  if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000) return { ok: false, reason: '返金した金額を入れてください。' };
  const now = d.now();
  // まだ使っていない分だけ期限を戻す
  const cut = p.status === 'confirmed' ? Math.max(0, p.period_end! - Math.max(now, p.period_start!)) : 0;
  await d.db.batch([
    d.db.prepare("UPDATE users SET paid_until=paid_until-?2 WHERE id=(SELECT user_id FROM payments WHERE id=?1 AND status='confirmed')").bind(id, cut),
    d.db.prepare("UPDATE payments SET status='refunded', refunded_at=?2, refund_amount=?3 WHERE id=?1 AND status<>'refunded'").bind(id, now, amount),
  ]);
  return { ok: true };
}
