import { DAY, LIMITS } from './config.ts';
import { randomId } from './crypto.ts';
import type { Deps, User } from './deps.ts';
import { all, banning, dropFiles, leaving, notifyMail, one, run, trySend, userById } from './store.ts';
import { dayLabel, jstDay, yen } from './util.ts';

export interface Payment {
  id: string; user_id: string | null; member_no: string; provider: string; amount: number;
  status: 'waiting' | 'confirmed' | 'expired' | 'cancelled' | 'refunding' | 'refunded'; // refunding: 始まる前に取りやめ、返金を待っている
  requested_at: number; expires_at: number; received_day: string | null; confirmed_at: number | null;
  period_start: number | null; period_end: number | null; refunded_at: number | null; refund_amount: number | null;
}
export const openPayment = (d: Deps, userId: string) =>
  one<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status='waiting' AND expires_at>?", userId, d.now());

/** まだ始まっていない、支払い済みの分。先に払えるのは次の1回分まで。利用を止めている人は、止めた時刻で見る。 */
export const nextPayment = (d: Deps, u: Pick<User, 'id' | 'suspended_at'>) => one<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status='confirmed' AND period_start>? ORDER BY period_start LIMIT 1", u.id, u.suspended_at ?? d.now());

/** 申込み。すでに申込み中ならそれを返す。戻り値の redirect は、カード決済に替えたときに使う。 */
export async function requestPayment(d: Deps, u: User): Promise<{ payment: Payment; redirect: string | null } | null> {
  if (await nextPayment(d, u)) return null;
  await run(d, "UPDATE payments SET status='expired' WHERE user_id=? AND status='waiting' AND expires_at<=?", u.id, d.now());
  await run(d, `INSERT OR IGNORE INTO payments (id,user_id,member_no,provider,amount,requested_at,expires_at) SELECT ?1,id,?3,?4,?5,?6,?7 FROM users WHERE id=?2 AND status='active'`,
    randomId(), u.id, u.member_no, d.payment.id, d.config.price, d.now(), d.now() + LIMITS.paymentWaitDays * DAY);
  const payment = await openPayment(d, u.id); if (!payment) return null; // 申込みの途中で退会したか、取り消した
  const r = await d.payment.start({ paymentId: payment.id, memberNo: u.member_no, amount: payment.amount });
  return { payment, redirect: r.kind === 'redirect' ? r.url : null };
}

/**
 * 同じ会員の、お金と状態の操作を1つずつ行う。読んだあとに別の操作が入っていたら、全部を取り消して読み直す。
 * 二度押しや、2つの画面からの操作で、日数が二重に増えたり消えたりしないようにするため。
 */
export async function locked<T>(d: Deps, userId: string, work: (u: User) => Promise<{ list: D1PreparedStatement[]; out: T }>): Promise<T | null> {
  for (let i = 0; ; i++) {
    const u = await userById(d, userId); if (!u || u.status === 'left') return null;
    const { list, out } = await work(u); if (!list.length) return out;
    // money_op は空にできない列。読んだときと違えば、この文が失敗し、batch 全体が取り消される
    const op = randomId();
    try { await d.db.batch([d.db.prepare('UPDATE users SET money_op=CASE WHEN money_op=?2 THEN ?3 END WHERE id=?1').bind(u.id, u.money_op, op), ...list]); return out; } catch (e) {
      const v = await userById(d, userId);
      if (v?.money_op === op) return out; // 書き込みは終わっていて、答えだけが届かなかった
      if (i >= 4 || v?.money_op === u.money_op) throw e; // ほかの操作が入ったせいでなければ、そのまま伝える
    }
  }
}

/** again: 同じ入金をもう記録しているかもしれない。別の入金だと確かめてから、もう一度送る */
export type Confirm = { ok: true } | { ok: false; reason: string; again?: boolean };
const no = (reason: string, again?: boolean): { list: []; out: Confirm } => ({ list: [], out: { ok: false, reason, ...(again && { again }) } });
/** 同じ日の、同じ入金の記録がもうあるか。番号の分からない入金とも比べる。 */
const twin = (d: Deps, day: string, amount: number, who: string | null) => one(d, `SELECT 1 FROM payments WHERE received_day=?1 AND (member_no=?3 OR (?3 IS NULL AND amount=?2))
  UNION ALL SELECT 1 FROM receipts WHERE day=?1 AND amount=?2 AND (member_no IS NULL OR ?3 IS NULL OR member_no=?3) LIMIT 1`, day, amount, who);
const realDay = (d: Deps, day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day + 'T00:00:00Z').toJSON()?.slice(0, 10) === day && day <= jstDay(d.now());
const partsOf = (d: Deps, memberNo: string) => all<{ id: string; day: string; amount: number }>(d, "SELECT id,day,amount FROM receipts WHERE member_no=? AND status='open' AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.receipt_id=receipts.id AND f.done_at IS NULL)", memberNo);

/** 入金の確認。二度押しても期間は一度しか延びない。残りがあるうちの更新は、その続きから数える。received が 0 なら、「合わない入金」の記録だけで確定する。 */
export async function confirmPayment(d: Deps, id: string, received: number, day: string, again = false): Promise<Confirm> {
  const owner = (await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id))?.user_id, now = d.now();
  if (!owner) return { ok: false, reason: '申込みが見つからないか、退会しています。' };
  let mail: (() => Promise<unknown>) | null = null;
  const r = await locked<Confirm>(d, owner, async (u) => {
    mail = null;
    const p = (await one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id))!;
    // 期限切れや取り消しのあとに振り込まれた分も確定できる
    if (!['waiting', 'expired', 'cancelled'].includes(p.status)) return no('この申込みは、もう処理が終わっています。');
    // 先に記録した足りない入金があれば、合わせて数える
    const parts = await partsOf(d, p.member_no), had = parts.reduce((n, x) => n + x.amount, 0), sum = received !== p.amount && had > 0 && received + had === p.amount;
    if (received !== p.amount && !sum) return no(`申込みは${yen(p.amount)}です。金額が違うときは確定できません。「合わない入金」に記録し、差額を受け取ってから確定するか、返金してください。${had ? `この番号には、先に記録した${yen(had)}があります。` : ''}`);
    if (!realDay(d, day)) return no('入金日を入れてください。先の日付や、ない日付は使えません。');
    if (await nextPayment(d, u)) return no('次の1回分まで支払い済みのため、確定できません。「合わない入金」に記録して返金してください。');
    if (received && !again && (await twin(d, day, received, p.member_no))) return no(`同じ日の、同じ入金かもしれない記録がもうあります(会員番号${p.member_no}か、番号の分からない「合わない入金」)。「合わない入金」にあるのが今回の分なら、そちらに会員番号を入れて確定してください。銀行の明細に2件あるときだけ、もう一度押してください。`, true);
    const start = Math.max(now, u.paid_until ?? 0), end = start + d.config.periodDays * DAY, o = d.config.operator;
    // 入金からすぐに使えるときは、運営者の住所を載せない。使い始めが先になるとき(前倒しの更新)は、特定商取引法13条の通知にあたるので載せる
    const who = start > now ? `氏名: ${o.name}\n住所: ${o.address}\n電話: ${o.tel}` : `運営者の氏名、住所、電話番号は、ご請求があればお知らせします。\n${o.mail}`;
    mail = () => notifyMail(d, u, 'お支払いを確認しました', `お支払いを確認しました。\n\n受け取った金額: ${yen(p.amount)}\n受け取った日: ${day}\nご利用できる期間: ${dayLabel(start)}から${dayLabel(end)}まで\n自動更新はありません。\n\n${d.config.mailFromName}\n${who}`);
    return { out: { ok: true }, list: [
      d.db.prepare("UPDATE payments SET status='confirmed', received_day=?2, confirmed_at=?3, period_start=?4, period_end=?5 WHERE id=?1").bind(id, day, now, start, end),
      d.db.prepare('UPDATE users SET paid_until=?2 WHERE id=?1').bind(u.id, end),
      ...(sum ? parts : []).map((x) => d.db.prepare("UPDATE receipts SET status='used', payment_id=?2, closed_at=?3 WHERE id=?1").bind(x.id, id, now)),
    ] };
  });
  if (mail) await (mail as () => Promise<unknown>)();
  return r ?? { ok: false, reason: 'この会員は退会しています。' };
}
/** 「合わない入金」の記録だけで、申込みを確定する。 */
export async function confirmFromReceipts(d: Deps, memberNo: string): Promise<Confirm> {
  const p = await one<Payment>(d, "SELECT * FROM payments WHERE member_no=? AND user_id IS NOT NULL AND status IN ('waiting','expired','cancelled') ORDER BY status='waiting' DESC, requested_at DESC LIMIT 1", memberNo);
  if (!p) return { ok: false, reason: 'この会員番号の申込みがありません。申し込んでもらうか、返金してください。' };
  return confirmPayment(d, p.id, 0, (await partsOf(d, memberNo)).map((x) => x.day).sort().at(-1) ?? '');
}

// ---- 期間の計算 ----
/**
 * まだ使っていない分を、残っている支払いから並べ直す。from は残りを数え始める時刻。
 * to を渡すと、残りの全部をその時刻から始める(止めていた日数を足すとき)。
 */
async function replan(d: Deps, userId: string, from: number, drop: string | null, to = from): Promise<{ list: D1PreparedStatement[]; end: number | null }> {
  const rows = await all<{ id: string; period_start: number; period_end: number }>(d, "SELECT id,period_start,period_end FROM payments WHERE user_id=? AND status='confirmed' AND period_end>? ORDER BY period_start, id", userId, from);
  if (!rows.length) return { list: [], end: null };
  const list: D1PreparedStatement[] = []; let end = to;
  for (const p of rows) {
    if (p.id === drop) continue;
    const start = p.period_start <= from ? p.period_start : end, stop = end + p.period_end - Math.max(from, p.period_start);
    list.push(d.db.prepare('UPDATE payments SET period_start=?2, period_end=?3, reminded=CASE WHEN period_end=?3 THEN reminded ELSE 0 END WHERE id=?1').bind(p.id, start, stop)); end = stop;
  }
  return { list: [...list, d.db.prepare('UPDATE users SET paid_until=? WHERE id=?').bind(end, userId)], end };
}
export const DUE = 'ご利用期限のお知らせ';

/** 利用を止める。 */
export const suspend = async (d: Deps, userId: string): Promise<boolean> => !!(await locked(d, userId, async (u) => (u.status !== 'active' ? { list: [], out: false }
  : { out: true, list: [d.db.prepare("UPDATE users SET status='suspended', suspended_at=COALESCE(suspended_at,?) WHERE id=?").bind(d.now(), u.id)] })));
/** 再開する。違反がなかったときは、止めていた日数を期間に足す。 */
export async function resume(d: Deps, userId: string, clean: boolean): Promise<boolean> {
  const now = d.now();
  const r = await locked<{ u: User; end: number | null } | null>(d, userId, async (u) => {
    if (u.status !== 'suspended') return { list: [], out: null };
    const { list, end } = clean && u.suspended_at ? await replan(d, u.id, u.suspended_at, null, now) : { list: [], end: null };
    // 書類の出し直しが残っていれば、終わるまで続けて数える
    return { out: { u, end }, list: [...list, d.db.prepare("UPDATE users SET status='active', suspended_at=CASE WHEN age_status='approved' THEN NULL ELSE ?2 END WHERE id=?1").bind(u.id, now)] };
  });
  if (!r) return false;
  await notifyMail(d, r.u, 'お手続きが終わりました', `確認が終わり、また使えるようになりました。ご不便をおかけしました。${r.end ? `\n止めていた日数を足し、ご利用期限は${jstDay(r.end).replaceAll('-', '/')}になりました。` : ''}`);
  return true;
}

/** 書類をもう一度出してもらう。確認が終わるまで、ほかの会員に見えず、使えない。その日数は、確認が終わったときに期間に足す。 */
export async function recheck(d: Deps, userId: string): Promise<boolean> {
  const u = await locked<User | null>(d, userId, async (u) => (u.age_status !== 'approved' ? { list: [], out: null }
    : { out: u, list: [d.db.prepare("UPDATE users SET age_status='none', suspended_at=COALESCE(suspended_at,?) WHERE id=?").bind(d.now(), u.id)] }));
  if (u) await notifyMail(d, u, 'お手続きのお願い');
  return !!u;
}
/** 出し直しの確認が終わったとき、使えなかった日数を足す文。出さないまま期間を延ばし続けられないように、足すのは決めた日数まで。 */
export const giveBack = async (d: Deps, u: User): Promise<D1PreparedStatement[]> => {
  if (u.status !== 'active' || !u.suspended_at) return []; // 止めている人の分は、再開するときに足す
  const now = d.now();
  return [...(await replan(d, u.id, Math.max(u.suspended_at, now - LIMITS.recheckDays * DAY), null, now)).list, d.db.prepare('UPDATE users SET suspended_at=NULL WHERE id=?').bind(u.id)];
};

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
  if ('payment' in s) { const p = await one<Payment>(d, "SELECT * FROM payments WHERE id=? AND (status IN ('confirmed','refunding') OR (user_id IS NULL AND status<>'refunded'))", s.payment); return p && { amount: p.amount, member_no: p.member_no, user_id: p.user_id, p }; }
  return one(d, "SELECT r.amount, r.member_no, u.id AS user_id, NULL AS p FROM receipts r LEFT JOIN users u ON u.member_no=r.member_no AND u.status<>'left' WHERE r.id=? AND r.status='open'", s.receipt);
}
const badAmount = (n: number, max: number) => (!Number.isInteger(n) || n <= 0 ? '返金する金額を入れてください。' : n > max ? `返金は、受け取った${yen(max)}までです。` : null);
const key = (s: Source) => ('payment' in s ? [s.payment, null] : [null, s.receipt]) as [string | null, string | null];

/** 返金の依頼を作る文。まだ始まっていない分なら、その場で使えなくする(使ってから全額を返すことにならないように)。前の依頼があれば、番地を新しくする。 */
async function claim(d: Deps, u: User | null, p: Payment | null, rid: string | null, no: string | null, amount: number): Promise<{ id: string; list: D1PreparedStatement[] }> {
  const id = randomId(), cut = u && p?.status === 'confirmed' && p.period_start! > (u.suspended_at ?? d.now());
  return { id, list: [
    ...(cut ? [...(await replan(d, u.id, d.now(), p.id)).list, d.db.prepare("UPDATE payments SET status='refunding' WHERE id=?").bind(p.id)] : []),
    d.db.prepare('DELETE FROM refunds WHERE done_at IS NULL AND (payment_id=?1 OR receipt_id=?2)').bind(p?.id ?? null, rid),
    d.db.prepare('INSERT INTO refunds (id,payment_id,receipt_id,user_id,member_no,amount,created_at) VALUES (?,?,?,?,?,?,?)').bind(id, p?.id ?? null, rid, u?.id ?? null, no, amount, d.now()),
  ] };
}
/** 返金先を聞く。会員にはメールで知らせ、退会した人には、口座を書く画面の番地を運営が返信で伝える。 */
export async function askRefund(d: Deps, s: Source, amount: number): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  type R = { ok: true; id: string } | { ok: false; reason: string };
  const work = async (u: User | null): Promise<{ list: D1PreparedStatement[]; out: R }> => {
    const x = await sourceOf(d, s), bad = x ? badAmount(amount, x.amount) : '返金できる記録がありません。'; if (!x || bad) return { list: [], out: { ok: false, reason: bad! } };
    const { id, list } = await claim(d, u, x.p, key(s)[1], x.member_no, amount); return { list, out: { ok: true, id } };
  };
  const owner = (await sourceOf(d, s))?.user_id; let r = owner ? await locked(d, owner, work) : null;
  if (!r) { const w = await work(null); if (w.list.length) await d.db.batch(w.list); r = w.out; }
  const u = r.ok && owner ? await userById(d, owner) : null;
  if (u && u.status !== 'left') await notifyMail(d, u, 'お手続きのお願い', ASK);
  return r;
}
export const ASK = '返金の手続きがあります。ログインして「お支払い」の画面から、返金先を送ってください。';
/** 本人が、始まる前の分を取りやめる。全額の返金を待つ。返すのは、口座を書く画面の番地。 */
export const cancelNext = (d: Deps, userId: string) => locked<string | null>(d, userId, async (u) => {
  const p = await nextPayment(d, u); if (!p) return { list: [], out: null };
  const { id, list } = await claim(d, u, p, null, u.member_no, p.amount); return { list, out: id };
});
/**
 * 本人の退会。始まる前の分と、まだ使っていない「合わない入金」は、同じ処理の中で返金の手続きに移す。利用を止めている人は、登録し直しも止める。
 * 返すのは、返金先をまだ書いていない依頼の番地と、それをメールで送れたかどうか。
 */
export async function leave(d: Deps, me: User, link: (id: string) => string): Promise<{ asks: { id: string; amount: number }[]; mailed: boolean }> {
  const r = await locked(d, me.id, async (u) => {
    const p = await nextPayment(d, u), claims = [...(p ? [await claim(d, u, p, null, u.member_no, p.amount)] : [])];
    for (const x of await partsOf(d, u.member_no)) claims.push(await claim(d, u, null, x.id, u.member_no, x.amount));
    const { list, files } = await leaving(d, u.id);
    return { out: { u, files }, list: [...claims.flatMap((c) => c.list), ...(u.status === 'suspended' ? [banning(d, u.email_hash)] : []), ...list] };
  });
  // 二度押しや、答えだけが届かなかったときも、番地は必ず画面に出す
  const asks = await all<{ id: string; amount: number }>(d, 'SELECT id,amount FROM refunds WHERE member_no=? AND sent_at IS NULL AND done_at IS NULL ORDER BY created_at, id', me.member_no);
  if (!r) return { asks, mailed: false };
  await dropFiles(d, r.files);
  // 退会したあとは送り直せないので、送れたかどうかを画面で伝える
  const mailed = !!asks.length && (await trySend(d, r.u, 'お手続きのお願い', `返金の手続きがあります。次の画面から、返金先を送ってください。\n\n${asks.map((x) => `${yen(x.amount)}\n${link(x.id)}`).join('\n\n')}`, 'other')) === 'sent';
  return { asks, mailed };
}
/** 口座を書く画面。開けるのは、まだ書かれていないものだけ。本人が取りやめた分は、返金が済むまで期限をつけない。 */
export const openRefund = (d: Deps, id: string) => one<Refund>(d, 'SELECT * FROM refunds WHERE id=? AND sent_at IS NULL AND done_at IS NULL AND (created_at>? OR payment_id IN (SELECT id FROM payments WHERE status=\'refunding\'))', id, d.now() - LIMITS.refundFormDays * DAY);
export async function sendBank(d: Deps, id: string, bank: string[]): Promise<boolean> {
  return !!(await run(d, 'UPDATE refunds SET bank_enc=?2, sent_at=?3 WHERE id=?1 AND sent_at IS NULL AND done_at IS NULL', id, await d.keys.seal('refund:' + id, JSON.stringify(bank)), d.now()));
}

/** 返金を記録する。お金を送る操作は銀行の画面で行う。確認済みの分なら、残りの期間を取り消し、ほかの支払いの分を前に詰める。口座は消す。 */
export async function recordRefund(d: Deps, s: Source, amount: number): Promise<Confirm> {
  const now = d.now(), [pid, rid] = key(s), first = await sourceOf(d, s); if (!first) return { ok: false, reason: '返金できる記録がありません。' };
  const work = async (u: User | null): Promise<{ list: D1PreparedStatement[]; out: Confirm }> => {
    const x = await sourceOf(d, s), bad = x ? badAmount(amount, x.amount) : '返金できる記録がありません。'; if (!x || bad) return no(bad!);
    return { out: { ok: true }, list: [
      ...(x.p?.status === 'confirmed' && u ? (await replan(d, u.id, now, x.p.id)).list : []),
      x.p ? d.db.prepare("UPDATE payments SET status='refunded', refunded_at=?2, refund_amount=?3 WHERE id=?1 AND status<>'refunded'").bind(pid, now, amount)
        : d.db.prepare("UPDATE receipts SET status='refunded', closed_at=?2, refund_amount=?3 WHERE id=?1 AND status='open'").bind(rid, now, amount),
      d.db.prepare('UPDATE refunds SET bank_enc=NULL, done_at=?3 WHERE done_at IS NULL AND (payment_id=?1 OR receipt_id=?2)').bind(pid, rid, now),
    ] };
  };
  let r = first.user_id ? await locked(d, first.user_id, work) : null;
  if (!r) { const w = await work(null); if (w.list.length) await d.db.batch(w.list); r = w.out; } // 退会した人の分
  const u = r.ok && first.user_id ? await userById(d, first.user_id) : null;
  if (u && u.status !== 'left') await notifyMail(d, u, 'お手続きが終わりました', `返金の手続きをしました。\n\n金額: ${yen(amount)}\n\n口座に入る日は、銀行によって変わります。お預かりした口座の情報は消しました。`);
  return r;
}
