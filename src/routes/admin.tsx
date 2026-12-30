import { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { addReceipt, askRefund, confirmFromReceipts, confirmPayment, giveBack, locked, recheck, recordRefund, resume, suspend, type Payment, type Receipt, type Refund } from '../billing.ts';
import { AGE_REJECT, DAY, LIMITS, REPORT_CATEGORIES } from '../config.ts';
import type { AppEnv, C, User } from '../deps.ts';
import { talked, talkStats, type Month } from '../stats.ts';
import * as S from '../store.ts';
import { ageBand, dateTimeLabel, dayLabel, jstDay, pick, yen } from '../util.ts';
import { Empty, Flash, Page, Rows } from '../views/ui.tsx';

// 会話を読む画面、いいねや足あとや会員を作る機能、会員数を書き換える設定は、ここには置かない。
export const admin = new Hono<AppEnv>();

admin.use('*', async (c, next) => {
  const who = await c.get('deps').admin(c);
  if (!who) return (await S.sessionUser(c.get('deps'), c.get('deps').session.read(c))) ? c.notFound() : c.redirect('/login', 303); // ほかの知らないアドレスと同じ応答にする
  c.set('admin', who);
  await next();
});

const MENU = [['/admin', 'やること'], ['/admin/age', '年齢確認'], ['/admin/photos', '写真'], ['/admin/payments', '入金'], ['/admin/queue', '順番待ち'], ['/admin/reports', '通報'], ['/admin/member', '会員'], ['/admin/stats', '統計'], ['/admin/settings', '設定'], ['/admin/log', '記録']] as const;
const Shell = (c: C, on: string, title: string, body: Child, bad?: string | null) => c.html(
  <Page config={c.get('deps').config} wide cls="adm"><header class="admhead"><b>管理</b><nav>{MENU.map(([h, t]) => <a href={h} class={on === h ? 'on' : ''}>{t}</a>)}</nav></header><main class="pad"><h1>{title}</h1><Flash text={bad} bad />{body}</main></Page>, bad ? 400 : 200);
const back = (c: C, to: string) => c.redirect(to, 303);
const waited = (c: C, at: number) => { const h = Math.floor((c.get('deps').now() - at) / 3600000); return h < 1 ? '1時間以内' : `${h}時間前`; };

admin.get('/', async (c) => {
  const d = c.get('deps'), now = d.now();
  const n = (await S.one<Record<'age' | 'photo' | 'pay' | 'report' | 'late', number>>(d, `SELECT (SELECT COUNT(*) FROM age_checks WHERE status='pending') AS age, (SELECT COUNT(*) FROM photos WHERE status='pending') AS photo,
    (SELECT COUNT(*) FROM payments WHERE status='waiting') AS pay, (SELECT COUNT(*) FROM reports WHERE status='open') AS report, (SELECT COUNT(*) FROM reports WHERE status='open' AND created_at<?) AS late`, now - LIMITS.reportHours * 3600000))!;
  const k = await S.counts(d), [signups, messaging] = [await S.setting(d, 'signups_open'), await S.setting(d, 'messaging_open')];
  const m = (await S.one<{ paying: number; month: number }>(d, `SELECT (SELECT COUNT(*) FROM users WHERE gender='m' AND paid_until>?1) AS paying, (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='confirmed' AND received_day>=?2) AS month`, now, jstDay(now).slice(0, 8) + '01'))!;
  const todo = ([['/admin/reports', '通報', n.report, '24時間以内に確認'], ['/admin/age', '年齢確認', n.age, '72時間で画像が消えます'], ['/admin/payments', '入金の確認', n.pay, '24時間以内に確認'], ['/admin/photos', '写真の確認', n.photo, ''], ['/admin/queue', '案内できる男性', k.slots, `順番待ち ${k.queue}人`]] as const);
  return Shell(c, '/admin', 'やること', <>
    {d.missing?.length ? <div class="flash bad"><b>まだ公開されていません。次の{d.missing.length}つを入れてください。</b><ul>{d.missing.map((x) => <li>{x}</li>)}</ul></div> : d.open === false ? <p class="flash">公開の準備ができています。OPEN を 1 にすると、だれでも開けるようになります。</p> : null}
    {n.late ? <p class="flash bad">24時間を過ぎた通報が{n.late}件あります。対応できない間は、<a href="/admin/settings">新しい登録とメッセージを止めてください</a>。</p> : null}
    {signups !== '1' || messaging !== '1' ? <p class="flash">{[signups !== '1' && '新しい登録', messaging !== '1' && 'メッセージの送信'].filter(Boolean).join('と')}を止めています。<a href="/admin/settings">設定を開く</a></p> : null}
    {d.level ? <p class="flash bad">今日の使用量が上限の80%を超えたため、新しい登録と写真の追加を止めています。朝9時に再開します。</p> : null}
    {d.fileLevel ? <p class="flash bad">画像の置き場所の使用量が上限に近いため、{d.fileLevel === 2 ? '写真と書類' : '写真'}の受け付けを止めています。朝9時に再開します。</p> : null}
    <ul class="todo">{todo.map(([h, t, v, s]) => <li><a href={h} class={v ? 'has' : ''}><b>{v}</b><span>{t}<small>{s}</small></span></a></li>)}</ul>
    <h2>いまの人数</h2><Rows rows={[['女性(年齢確認済み)', `${k.women}人`], ['男性(案内済み)', `${k.men}人`], ['男性(順番待ち)', `${k.queue}人`], ['お支払い中の男性', `${m.paying}人`], ['今月の入金', yen(m.month)]]} /></>);
});

// ---- 年齢確認 ----
admin.get('/age', async (c) => {
  const d = c.get('deps'), rows = await S.all<{ id: string; doc_type: string; submitted_at: number; gender: string; birth_year: number; member_no: string }>(d,
    `SELECT a.id,a.doc_type,a.submitted_at,u.gender,u.birth_year,u.member_no FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.status='pending' ORDER BY a.submitted_at LIMIT 20`);
  return Shell(c, '/admin/age', '年齢確認', rows.length ? <><p>生年月日、書類の名前、発行元の3つが見えるかを確かめます。女性は、性別も見ます。承認か却下を押すと、画像はすぐに消えます。</p>{rows.map((r) => <article class="case">
    <img class="doc" src={`/admin/age/${r.id}/image`} alt="提出された書類の画像" />
    <div><Rows rows={[['会員番号', r.member_no], ['申告', `${r.birth_year}年生まれ・${r.gender === 'f' ? '女性' : '男性'}`], ['書類', r.doc_type], ['届いた時刻', `${dateTimeLabel(r.submitted_at)}(${waited(c, r.submitted_at)})`]]} />
      <form method="post" action={`/admin/age/${r.id}`} class="form"><label for={`d-${r.id}`}>画像の生年月日</label><input id={`d-${r.id}`} name="birth" type="date" required max={jstDay(d.now())} /><p class="note">18歳以上かと、申告の年と合うかを自動で照合します。日付は保存しません。</p>{r.gender === 'f' ? <label class="agree"><input type="checkbox" name="female" value="1" required /><span>書類の性別が女性になっている</span></label> : null}<button class="btn" name="do" value="ok">{r.gender === 'f' ? '18歳以上の女性と確認した' : '18歳以上と確認した'}</button></form>
      <form method="post" action={`/admin/age/${r.id}`} class="form inline"><select name="reason" aria-label="却下の理由">{AGE_REJECT.map((x) => <option>{x}</option>)}</select><button class="btn line" name="do" value="no">却下する</button></form>
      <form method="post" action={`/admin/age/${r.id}`} data-confirm="18歳未満として登録を消し、同じメールアドレスでの再登録を1年間止めます。"><button class="btn danger small" name="do" value="minor">18歳未満だった</button></form></div></article>)}</>
    : <Empty title="確認待ちはありません" />, c.req.query('e') === '4' ? '画像を開けないため、承認できません。「画像が読み取れません」で却下すると、もう一度送ってもらえます。' : c.req.query('e') === '3' ? '書類の性別が女性になっているかを見て、印を付けてください。写っていないか、違うときは却下してください。' : c.req.query('e') === '2' ? 'その生年月日では、まだ18歳になっていません。日付を見直し、正しければ「18歳未満だった」を押してください。' : c.req.query('e') ? '画像の生年月日が、申告された年と合いません。却下するか、日付を見直してください。' : null);
});
admin.get('/age/:id/image', async (c) => {
  const d = c.get('deps'), a = await S.one<{ file_key: string | null; member_no: string }>(d, "SELECT a.file_key,u.member_no FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.id=? AND a.status='pending'", c.req.param('id'));
  const sealed = a?.file_key ? await d.files.get(a.file_key) : null;
  if (!a || !sealed) return c.notFound();
  await S.audit(d, c.get('admin'), '書類の画像を開いた', a.member_no);
  return c.body(await d.keys.openBytes(a.file_key!, sealed), 200, { 'Content-Type': 'image/jpeg' });
});
const canOpen = async (d: C['var']['deps'], k: string) => { try { const x = await d.files.get(k); return !!x && (await d.keys.openBytes(k, x)).length > 0; } catch { return false; } };
const isAdult = (birth: string, today: string) => { const [y, m, dd] = birth.split('-') as [string, string, string]; return `${Number(y) + 18}-${m}-${dd}` <= today; };
admin.post('/age/:id', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), id = c.req.param('id'), now = d.now(), today = jstDay(now);
  const a = await S.one<{ file_key: string | null; user_id: string; birth_year: number; gender: string; member_no: string; email_hash: string }>(d,
    "SELECT a.file_key,a.user_id,u.birth_year,u.gender,u.member_no,u.email_hash FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.id=? AND a.status='pending'", id);
  if (!a) return back(c, '/admin/age');
  const birth = String(f.birth ?? '');
  const minor = f.do === 'minor'; // 日付の打ち間違いで消さないよう、登録を消すのは専用のボタンだけ
  if (f.do === 'ok' && (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || Number(birth.slice(0, 4)) !== a.birth_year)) return back(c, '/admin/age?e=1');
  if (f.do === 'ok' && !isAdult(birth, today)) return back(c, '/admin/age?e=2');
  if (f.do === 'ok' && a.gender === 'f' && !f.female) return back(c, '/admin/age?e=3');
  if (!minor && f.do !== 'ok' && f.do !== 'no') return back(c, '/admin/age');
  // 画像を開けないまま承認させない
  if (f.do === 'ok' && !(a.file_key && (await canOpen(d, a.file_key)))) return back(c, '/admin/age?e=4');
  if (minor) {
    await S.ban(d, a.email_hash);
    // 書類の出し直しで分かったときは、会話の相手が通報できるように、ふつうの退会と同じ消し方をする
    await ((await S.one(d, 'SELECT 1 FROM matches WHERE a_id=?1 OR b_id=?1', a.user_id)) ? S.leaveUser(d, a.user_id) : S.eraseUser(d, a.user_id));
    await S.audit(d, c.get('admin'), '18歳未満のため登録を消した', a.member_no);
    return back(c, '/admin/age');
  }
  const ok = f.do === 'ok', reason = ok ? null : (pick(AGE_REJECT, f.reason) ?? AGE_REJECT[0]);
  // 判断と一緒に、画像を消す控えを書く。置き場所の不調で消せなくても、定期処理がもう一度消す。二度押しは、2回目が「審査待ち」でなくなるので何もしない
  const u = await locked<User | null>(d, a.user_id, async (u) => !(await S.one(d, "SELECT 1 FROM age_checks WHERE id=? AND status='pending'", id)) ? { list: [], out: null } : { out: u, list: [
    ...(a.file_key ? [S.dropLater(d, a.file_key)] : []),
    d.db.prepare('UPDATE age_checks SET status=?, reason=?, file_key=NULL, decided_at=? WHERE id=?').bind(ok ? 'approved' : 'rejected', reason, now, id),
    ok ? d.db.prepare("UPDATE users SET age_status='approved', age_checked_day=?, queued_at=CASE WHEN gender='m' THEN COALESCE(queued_at,?) END WHERE id=?").bind(today, now, a.user_id)
      : d.db.prepare("UPDATE users SET age_status='rejected' WHERE id=?").bind(a.user_id),
    ...(ok ? await giveBack(d, u) : []),
  ] });
  if (!u) return back(c, '/admin/age');
  await S.dropFiles(d, [a.file_key]);
  await S.audit(d, c.get('admin'), ok ? '年齢確認を承認した' : `年齢確認を却下した: ${reason}`, a.member_no);
  await S.notifyMail(d, u, ok ? '確認が終わりました' : 'お手続きのお願い');
  return back(c, '/admin/age');
});

// ---- 写真 ----
admin.get('/photos', async (c) => {
  const d = c.get('deps'), rows = await S.all<{ user_id: string; member_no: string; blur: string; level: number; clear_key: string }>(d, "SELECT f.user_id,f.blur,f.level,f.clear_key,u.member_no FROM photos f JOIN users u ON u.id=f.user_id WHERE f.status='pending' ORDER BY f.created_at LIMIT 12");
  return Shell(c, '/admin/photos', '写真の確認', rows.length ? <><p>裸や下着、18歳未満に見える人、他人や有名人、連絡先が写っているものは使えません。ぼかした写真で本人が分からないかも見ます。</p><div class="photos">{rows.map((r) => <article class="case col"><div class="two"><img src={`/admin/photos/${r.user_id}?k=${encodeURIComponent(r.clear_key)}`} alt="はっきりした写真" /><img src={`data:image/jpeg;base64,${r.blur}`} alt="ぼかした写真" /></div><p>会員番号 {r.member_no}・ぼかし {r.level}</p><form method="post" action={`/admin/photos/${r.user_id}`} class="inline"><input type="hidden" name="seen" value={r.clear_key} /><button class="btn small" name="do" value="ok">使える</button><button class="btn line small" name="do" value="no">使えない</button></form></article>)}</div></> : <Empty title="確認待ちの写真はありません" />);
});
admin.get('/photos/:id', async (c) => {
  const d = c.get('deps'), p = await S.one<{ clear_key: string }>(d, "SELECT clear_key FROM photos WHERE user_id=? AND clear_key=? AND status='pending'", c.req.param('id'), c.req.query('k') ?? ''), sealed = p && (await d.files.get(p.clear_key));
  if (sealed) await S.audit(d, c.get('admin'), '写真を開いた', (await S.userById(d, c.req.param('id')))?.member_no);
  return sealed ? c.body(await d.keys.openBytes(p.clear_key, sealed), 200, { 'Content-Type': 'image/jpeg' }) : c.notFound();
});
admin.post('/photos/:id', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), ok = f.do === 'ok', id = c.req.param('id');
  const p = await S.one<{ clear_key: string }>(d, "UPDATE photos SET status=? WHERE user_id=? AND clear_key=? AND status='pending' RETURNING clear_key", ok ? 'approved' : 'rejected', id, String(f.seen ?? '')); // 見た写真だけを通す
  if (p) { if (!ok) await S.dropFiles(d, [p.clear_key]); await S.audit(d, c.get('admin'), ok ? '写真を承認した' : '写真を却下した', (await S.userById(d, id))?.member_no); }
  return back(c, '/admin/photos');
});

// ---- 入金 ----
const PAY: Record<Payment['status'], string> = { waiting: '入金待ち', confirmed: '確認済み', expired: '期限切れ', cancelled: '取り消し', refunding: '返金待ち', refunded: '返金済み' };
const Payments = async (c: C, bad?: string, again?: { id: string; amount: number; day: string; no?: string; memo?: string }) => {
  const d = c.get('deps'), q = (c.req.query('no') ?? '').replace(/\D/g, '').slice(0, 8), today = jstDay(d.now());
  const open = await S.all<Payment>(d, "SELECT * FROM payments WHERE (status IN ('waiting','expired') OR (status='cancelled' AND (user_id IS NULL OR ?1<>''))) AND (?1='' OR member_no=?1) AND requested_at>?2 OR id=?3 ORDER BY id=?3 DESC, status DESC, requested_at LIMIT 50", q, d.now() - 60 * DAY, again?.id ?? '');
  const done = await S.all<Payment>(d, "SELECT * FROM payments WHERE status IN ('confirmed','refunding','refunded') AND (?1='' OR member_no=?1) ORDER BY confirmed_at DESC LIMIT 30", q);
  const odd = await S.all<Receipt>(d, "SELECT * FROM receipts WHERE (?1='' OR member_no=?1) ORDER BY status<>'open', created_at DESC LIMIT 30", q);
  const asks = await S.all<Refund>(d, "SELECT * FROM refunds WHERE done_at IS NULL AND (?1='' OR member_no=?1) ORDER BY sent_at IS NULL, sent_at, created_at LIMIT 50", q);
  const state = (x: Refund | undefined) => x && (x.sent_at ? '返金先が届いています' : '返金先を待っています');
  const Ask = (p: { to: string; max: number }) => <form method="post" action={p.to} class="inline"><input name="amount" inputmode="numeric" required size={7} value={String(p.max)} aria-label="返金する金額" /><button class="btn line small" name="do" value="ask">返金先を聞く</button><button class="btn line small" name="do" value="done" data-confirm="銀行で返金を済ませてから記録してください。使っていない期間は消えます。">返金を記録する</button></form>;
  return Shell(c, '/admin/payments', '入金の確認', <>
    <p>銀行の入金明細の依頼人名(会員番号)と金額を見て、確定します。確定すると{d.config.periodDays}日分が使えるようになり、本人にメールが届きます。</p>
    <form method="get" action="/admin/payments" class="inline"><input name="no" inputmode="numeric" value={q} placeholder="会員番号でさがす" aria-label="会員番号" /><button class="btn line small">さがす</button></form>
    {open.length ? <div class="scroll"><table><thead><tr><th>会員番号</th><th>申込み</th><th>状態</th><th>受け取った金額と日付</th></tr></thead><tbody>{open.map((p) => { const a = again?.id === p.id ? again : null; return <tr><td class="no">{p.member_no}</td><td>{dayLabel(p.requested_at)}</td><td>{p.user_id ? PAY[p.status] : '退会済み'}</td><td>{!p.user_id ? <><Ask to={`/admin/payments/${p.id}/refund`} max={p.amount} />{state(asks.find((x) => x.payment_id === p.id))}</> : <form method="post" action={`/admin/payments/${p.id}/confirm`} class="inline"><input name="amount" inputmode="numeric" required size={7} aria-label="受け取った金額" placeholder={String(p.amount)} value={a ? String(a.amount) : undefined} /><input name="day" type="date" required value={a?.day ?? today} max={today} aria-label="入金日" />{a ? <input type="hidden" name="again" value="1" /> : null}<button class="btn small">{a ? '別の入金として確定する' : '確定する'}</button></form>}</td></tr>; })}</tbody></table></div> : <Empty title="入金待ちの申込みはありません" />}
    {asks.length ? <><h2>返金</h2><ul class="plain">{asks.map((x) => <li><a href={`/admin/refunds/${x.id}`}><span><b>{yen(x.amount)}</b><small>{x.member_no ? `会員番号 ${x.member_no}・` : ''}{dayLabel(x.created_at)}に依頼</small></span></a><em class={x.sent_at ? 'chip warn' : 'chip'}>{state(x)}</em></li>)}</ul></> : null}
    <h2>合わない入金</h2><p>会員番号が分からない入金、金額が違う入金、払いすぎた分を記録します。依頼人の名前は書かないでください。会員番号が分かった分は、差額が届いたときに合わせて確定できます。</p>
    <form method="post" action="/admin/receipts" class="inline"><input name="day" type="date" required value={again?.id === '' ? again.day : today} max={today} aria-label="入金日" /><input name="amount" inputmode="numeric" required size={7} placeholder="金額" aria-label="受け取った金額" value={again?.id === '' ? String(again.amount) : undefined} /><input name="no" inputmode="numeric" size={9} placeholder="会員番号" aria-label="会員番号(分かるとき)" value={again?.id === '' ? again.no : undefined} /><input name="memo" maxlength={40} placeholder="メモ" aria-label="メモ" value={again?.id === '' ? again.memo : undefined} />{again?.id === '' ? <input type="hidden" name="again" value="1" /> : null}<button class="btn line small">{again?.id === '' ? '別の入金として記録する' : '記録する'}</button></form>
    {odd.length ? <div class="scroll"><table><thead><tr><th>入金日</th><th>金額</th><th>会員番号</th><th>メモ</th><th>扱い</th></tr></thead><tbody>{odd.map((r) => <tr><td>{r.day}</td><td>{yen(r.amount)}</td><td class="no">{r.member_no ?? (r.status === 'open' ? <form method="post" action={`/admin/receipts/${r.id}/member`} class="inline"><input name="no" inputmode="numeric" required size={9} aria-label="会員番号" /><button class="btn line small">入れる</button></form> : '')}</td><td>{r.memo}</td><td>{r.status === 'open' && r.member_no ? <form method="post" action={`/admin/receipts/${r.id}/confirm`} class="inline" data-confirm="この番号の記録の合計で、申込みを確定します。"><button class="btn small">この記録で確定する</button></form> : null}{r.status === 'used' ? '確定に使いました' : r.status === 'refunded' ? `${yen(r.refund_amount!)} 返金済み` : <><Ask to={`/admin/receipts/${r.id}/refund`} max={r.amount} />{state(asks.find((x) => x.receipt_id === r.id))}</>}</td></tr>)}</tbody></table></div> : null}
    <h2>確定した入金</h2>{done.length ? <div class="scroll"><table><thead><tr><th>会員番号</th><th>入金日</th><th>金額</th><th>期間</th><th>返金</th></tr></thead><tbody>{done.map((p) => <tr><td class="no">{p.member_no}</td><td>{p.received_day}</td><td>{yen(p.amount)}</td><td>{p.status === 'refunding' ? '始まる前に取りやめ' : p.period_start ? `${dayLabel(p.period_start)}〜${dayLabel(p.period_end!)}` : ''}</td><td>{p.status === 'refunded' ? `${yen(p.refund_amount!)} 返金済み` : <><Ask to={`/admin/payments/${p.id}/refund`} max={p.amount} />{state(asks.find((x) => x.payment_id === p.id))}</>}</td></tr>)}</tbody></table></div> : <p>まだありません。</p>}</>, bad);
};
const money = (v: unknown) => Number(String(v ?? '').normalize('NFKC').replace(/[,円\s]/g, '') || NaN);
const memberNo = (v: unknown) => String(v ?? '').normalize('NFKC').replace(/\D/g, '').slice(0, 8);
admin.get('/payments', (c) => Payments(c));
admin.post('/payments/:id/confirm', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), id = c.req.param('id'), n = money(f.amount), day = String(f.day ?? ''), r = await confirmPayment(d, id, n, day, !!f.again);
  if (!r.ok) return Payments(c, r.reason, r.again ? { id, amount: n, day } : undefined);
  await S.audit(d, c.get('admin'), `入金を確定した: ${yen(n)}`, (await S.one<Payment>(d, 'SELECT * FROM payments WHERE id=?', id))?.member_no);
  return back(c, '/admin/payments');
});
admin.post('/:kind{payments|receipts}/:id/refund', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), id = c.req.param('id'), pay = c.req.param('kind') === 'payments', src = pay ? { payment: id } : { receipt: id }, n = money(f.amount);
  const no = (await S.one<{ member_no: string | null }>(d, `SELECT member_no FROM ${pay ? 'payments' : 'receipts'} WHERE id=?`, id))?.member_no ?? null;
  if (f.do === 'ask') { const r = await askRefund(d, src, n); if (!r.ok) return Payments(c, r.reason); await S.audit(d, c.get('admin'), `返金先を聞いた: ${yen(n)}`, no); return back(c, `/admin/refunds/${r.id}`); }
  const r = await recordRefund(d, src, n); if (!r.ok) return Payments(c, r.reason);
  await S.audit(d, c.get('admin'), `返金を記録した: ${yen(n)}`, no); return back(c, '/admin/payments');
});
admin.post('/receipts', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), n = money(f.amount), day = String(f.day ?? ''), no = memberNo(f.no), memo = String(f.memo ?? '').trim();
  if (no && !(await S.one(d, 'SELECT 1 FROM users WHERE member_no=?1 UNION SELECT 1 FROM payments WHERE member_no=?1', no))) return Payments(c, 'この会員番号は見つかりません。分からないときは、空のままにしてください。');
  const r = await addReceipt(d, day, n, no || null, memo, !!f.again);
  if (!r.ok) return Payments(c, r.reason, r.again ? { id: '', amount: n, day, no, memo } : undefined);
  await S.audit(d, c.get('admin'), `合わない入金を記録した: ${yen(n)}`, no || null); return back(c, '/admin/payments');
});
admin.post('/receipts/:id/confirm', async (c) => {
  const d = c.get('deps'), x = await S.one<Receipt>(d, "SELECT * FROM receipts WHERE id=? AND status='open'", c.req.param('id')); if (!x?.member_no) return back(c, '/admin/payments');
  const r = await confirmFromReceipts(d, x.member_no); if (!r.ok) return Payments(c, r.reason);
  await S.audit(d, c.get('admin'), '合わない入金の記録で、入金を確定した', x.member_no); return back(c, '/admin/payments');
});
admin.post('/receipts/:id/member', async (c) => {
  const d = c.get('deps'), no = memberNo((await c.req.parseBody()).no);
  if (!(await S.run(d, "UPDATE receipts SET member_no=?1 WHERE id=?2 AND status='open' AND member_no IS NULL AND EXISTS (SELECT 1 FROM users WHERE member_no=?1 AND status<>'left')", no, c.req.param('id')))) return Payments(c, 'この会員番号は見つかりません。');
  await S.audit(d, c.get('admin'), '合わない入金に会員番号を入れた', no); return back(c, '/admin/payments');
});
admin.get('/refunds/:id', async (c) => {
  const d = c.get('deps'), r = await S.one<Refund>(d, 'SELECT * FROM refunds WHERE id=? AND done_at IS NULL', c.req.param('id')); if (!r) return back(c, '/admin/payments');
  const bank = r.bank_enc ? (JSON.parse(await d.keys.open('refund:' + r.id, r.bank_enc)) as string[]) : null; if (bank) await S.audit(d, c.get('admin'), '返金先を開いた', r.member_no);
  const p = r.payment_id ? await S.one<Payment>(d, 'SELECT * FROM payments WHERE id=?', r.payment_id) : null, now = d.now();
  const when = !p?.period_start ? null : p.status === 'refunding' || p.period_start > now ? '始まる前' : p.period_end! > now ? `${dayLabel(p.period_start)}に始まっています` : '使い終わっています';
  const src = r.payment_id ? `/admin/payments/${r.payment_id}/refund` : `/admin/receipts/${r.receipt_id}/refund`;
  return Shell(c, '/admin/payments', '返金', <><Rows rows={[['会員番号', r.member_no ?? '不明'], ['返金する金額', yen(r.amount)], ...(when ? [['期間', when] as [string, string]] : []), ...(bank ? (['銀行', '支店', '種類', '口座番号', '口座名義'].map((k, i) => [k, bank[i]]) as [string, string][]) : [])]} />
    {bank ? <p>銀行の画面で返金を済ませてから、記録してください。記録すると、口座の情報は消えます。</p> : r.user_id ? <p>会員にメールで知らせました。返金先が届くと、ここに出ます。</p> : <><p>会員番号が分からないか、退会しているため、メールでは知らせていません。問い合わせのメールへの返信に、次の番地を書いて送ってください。{LIMITS.refundFormDays}日使えます。</p><p class="no">{new URL(`/refund/${r.id}`, c.req.url).href}</p></>}
    <form method="post" action={src} class="actions"><input type="hidden" name="amount" value={String(r.amount)} /><button class="btn" name="do" value="done" data-confirm="銀行で返金を済ませてから記録してください。">返金を記録する</button><button class="btn line" name="do" value="ask">聞き直す</button></form></>);
});

// ---- 順番待ち ----
admin.get('/queue', async (c) => {
  const d = c.get('deps'), k = await S.counts(d);
  return Shell(c, '/admin/queue', '順番待ち', <>
    <p>年齢確認を終えた女性が{k.gate}人になるまで、男性は案内できません。そのあとも、案内できるのは女性の人数の半分までです。</p>
    <Rows rows={[['女性', `${k.women}人(案内を始める人数 ${k.gate}人)`], ['案内済みの男性', `${k.men}人`], ['順番待ちの男性', `${k.queue}人`], ['いま案内できる人数', `${k.slots}人`]]} />
    {k.slots ? <form method="post" action="/admin/queue" class="inline"><input name="n" type="number" min="1" max={Math.min(k.slots, LIMITS.admitPerRun)} value={Math.min(k.slots, 10)} aria-label="人数" /><button class="btn">人を、早い順に案内する</button></form> : <p class="flash">いま案内できる男性はいません。</p>}</>);
});
admin.post('/queue', async (c) => { const d = c.get('deps'), n = await S.admitMen(d, Number((await c.req.parseBody()).n)); if (n) await S.audit(d, c.get('admin'), `男性を${n}人案内した`); return back(c, '/admin/queue'); });

// ---- 通報 ----
interface Report { id: string; reporter_id: string | null; target_id: string | null; target_no: string; target_hash: string | null; category: string; detail_enc: string | null; evidence: string | null; status: string; action: string | null; created_at: number; closed_at: number | null }
admin.get('/reports', async (c) => {
  const d = c.get('deps'), rows = await S.all<Report>(d, "SELECT * FROM reports ORDER BY status='closed', CASE WHEN status='open' THEN (category<>?) END, CASE WHEN status='open' THEN created_at END, closed_at DESC LIMIT 50", REPORT_CATEGORIES[0]);
  return Shell(c, '/admin/reports', '通報', rows.length ? <ul class="plain">{rows.map((r) => <li class={r.status}><a href={`/admin/reports/${r.id}`}><span><b>{r.category}</b><small>会員番号 {r.target_no}・{dateTimeLabel(r.created_at)}</small></span></a><em class={r.status === 'open' ? 'chip warn' : 'chip'}>{r.status === 'open' ? `未対応・${waited(c, r.created_at)}` : r.action}</em></li>)}</ul> : <Empty title="通報はありません" />);
});
admin.get('/reports/:id', async (c) => {
  const d = c.get('deps'), r = await S.one<Report>(d, 'SELECT * FROM reports WHERE id=?', c.req.param('id'));
  if (!r) return c.notFound();
  const detail = r.detail_enc ? await d.keys.open('report:' + r.id, r.detail_enc) : null, all = r.evidence ? (JSON.parse(r.evidence) as S.Evidence) : null;
  // 暗号を解くのは1ページ分だけ。新しいほうから出す
  const per = LIMITS.messagesPerPage, pages = all ? Math.ceil(all.list.length / per) : 0, page = Math.min(Math.max(1, Number(c.req.query('p')) || 1), pages || 1), end = all ? all.list.length - (page - 1) * per : 0;
  const ev = all && (await Promise.all(all.list.slice(Math.max(0, end - per), end).map(async (m) => ({ by: m.by, at: m.at, text: await d.keys.open('msg:' + all.match, m.body) }))));
  await S.audit(d, c.get('admin'), ev ? '通報に添えられた会話を開いた' : '通報を開いた', r.target_no);
  const past = (await S.one<{ n: number }>(d, 'SELECT COUNT(*) AS n FROM reports WHERE target_no=? AND id<>?', r.target_no, r.id))!.n;
  return Shell(c, '/admin/reports', r.category, <>
    <Rows rows={[['通報された会員', <a href={`/admin/member?no=${r.target_no}`}>{r.target_no}</a>], ['ほかの通報', `${past}件`], ['届いた時刻', dateTimeLabel(r.created_at)], ['くわしい内容', detail ?? 'なし'], ['状態', r.status === 'open' ? '未対応' : `${r.action}(${dayLabel(r.closed_at!)})`]]} />
    <h2>添えられた会話</h2>{ev ? <><ul class="evidence">{ev.map((m) => <li class={m.by === '相手' ? 'target' : ''}><small>{m.by}・{dateTimeLabel(m.at)}</small><p>{m.text}</p></li>)}</ul>{pages > 1 ? <p class="pager">{page < pages ? <a href={`/admin/reports/${r.id}?p=${page + 1}`}>前の会話</a> : <span />}<span>{page} / {pages}</span>{page > 1 ? <a href={`/admin/reports/${r.id}?p=${page - 1}`}>新しい会話</a> : null}</p> : null}</> : <p>通報した人は会話を添えていません。会話を読むことはできません。</p>}
    {r.status === 'open' ? <form method="post" action={`/admin/reports/${r.id}`} class="actions"><button class="btn line" name="do" value="none">問題なしとして閉じる</button><button class="btn line" name="do" value="warn">警告を送る</button><button class="btn line" name="do" value="recheck">書類をもう一度出してもらう</button><button class="btn line" name="do" value="suspend">利用を停止する</button><button class="btn danger" name="do" value="ban">強制退会にする</button></form> : null}
    <p class="note">強制退会は、相手の情報を消し、同じメールアドレスでの再登録を1年間止めます。18歳未満が関わる場合や犯罪のおそれがある場合は、消す前に警察へ相談してください。</p></>, c.req.query('e') ? '相手は退会していて、警告や書類の出し直しは届きません。登録し直しを止めるときは「利用を停止する」か「強制退会にする」を押してください。' : null);
});
const ACTION: Record<string, string> = { none: '問題なし', warn: '警告', suspend: '利用停止', recheck: '書類の再確認', ban: '強制退会' };
admin.post('/reports/:id', async (c) => {
  const d = c.get('deps'), act = String((await c.req.parseBody()).do), label = ACTION[act], now = d.now();
  if (!label) return back(c, '/admin/reports');
  const r = await S.one<Report>(d, "SELECT * FROM reports WHERE id=? AND status='open'", c.req.param('id'));
  if (!r) return back(c, '/admin/reports');
  // 退会して登録し直していても、同じアドレスのいまの登録に効かせる
  const t = r.target_hash ? await S.one<User>(d, 'SELECT * FROM users WHERE email_hash=?', r.target_hash) : null;
  if (act === 'suspend' && t) await suspend(d, t.id);
  if ((act === 'recheck' || act === 'warn') && !t) return back(c, `/admin/reports/${r.id}?e=1`); // 相手が退会していて届かない。処置したことにしない
  if (act === 'recheck' && t) await recheck(d, t.id);
  // 停止や強制退会の前に退会していたら、登録し直しを止める
  if ((act === 'ban' || (act === 'suspend' && !t)) && r.target_hash) await S.ban(d, r.target_hash);
  if (act === 'ban' && t) await S.leaveUser(d, t.id);
  // 処置が済んでから閉じる。途中で失敗したら通報は開いたまま残り、もう一度押せる(停止と強制退会は、2回動いても同じ結果になる)
  if (!(await S.run(d, "UPDATE reports SET status='closed', action=?, closed_at=? WHERE id=? AND status='open'", label, now, r.id))) return back(c, '/admin/reports');
  if (act === 'warn' && t) await S.notifyMail(d, t, '大切なお知らせ', '利用規約に反するおそれのある行為について、ほかの方からお知らせがありました。規約をもう一度ご確認ください。続く場合は、ご利用を停止します。');
  await S.audit(d, c.get('admin'), `通報を処理した: ${label}`, r.target_no);
  return back(c, '/admin/reports');
});

// ---- 会員 ----
admin.get('/member', async (c) => {
  const d = c.get('deps'), no = (c.req.query('no') ?? '').normalize('NFKC').replace(/\D/g, '').slice(0, 8), found = no ? await S.userByNo(d, no) : null, u = found?.status === 'left' ? null : found, stage = u ? S.stageOf(u) : null;
  const S_LABEL: Record<S.Stage, string> = { basic: '登録の途中', profile: '登録の途中', privacy: '登録の途中', age: '年齢確認の前', age_pending: '年齢確認の審査中', waiting: '順番待ち', suspended: '利用停止中', ready: '利用中' };
  return Shell(c, '/admin/member', '会員', <><form method="get" action="/admin/member" class="inline"><input name="no" inputmode="numeric" value={no} placeholder="会員番号" aria-label="会員番号" /><button class="btn">さがす</button></form>
    {no && !u ? <p>この番号の会員はいません。退会した可能性があります。</p> : null}
    {u ? <><Rows rows={[['状態', S_LABEL[stage!]], ['申告', u.gender ? `${u.gender === 'f' ? '女性' : '男性'}・${ageBand(u.birth_year!, d.now())}` : '未入力'], ['登録した日', dayLabel(u.created_at)], ['最後に使った日', u.seen_day ?? 'なし'], ['利用期限', u.gender === 'm' ? (u.paid_until ? dateTimeLabel(u.paid_until) : '支払いなし') : '女性のため無料']]} />
      <form method="post" action={`/admin/member/${u.member_no}`} class="actions">{u.status === 'active' ? <>{u.age_status === 'approved' ? <button class="btn line" name="do" value="recheck">書類をもう一度出してもらう</button> : null}<button class="btn danger" name="do" value="suspend">利用を停止する</button></> : <><button class="btn" name="do" value="resume">違反はなかったので再開する</button><button class="btn line" name="do" value="warned">違反があったが再開する</button></>}</form>{u.status === 'suspended' && u.gender === 'm' ? <p class="note">違反がなかったときは、止めていた日数を期間に足します。</p> : null}<p class="note">メールアドレス、いいね、会話の相手と内容は、この画面には出ません。</p></> : null}</>);
});
admin.post('/member/:no', async (c) => {
  const d = c.get('deps'), no = c.req.param('no'), act = (await c.req.parseBody()).do, u = await S.userByNo(d, no);
  if (u && act === 'suspend' && (await suspend(d, u.id))) await S.audit(d, c.get('admin'), '利用を停止した', no);
  if (u && act === 'recheck' && (await recheck(d, u.id))) await S.audit(d, c.get('admin'), '書類の出し直しを頼んだ', no);
  if (u && (act === 'resume' || act === 'warned') && (await resume(d, u.id, act === 'resume'))) await S.audit(d, c.get('admin'), act === 'resume' ? '利用を再開した(違反なし)' : '利用を再開した(違反あり)', no);
  return back(c, `/admin/member?no=${no}`);
});

// ---- 統計。会話の本文と、会員が分かるものは出さない ----
const share = (n = 0, all = 0) => (all >= LIMITS.statsMinPart ? `${Math.round((n / all) * 100)}%` : '-');
const STATS: [string, [string, (v: Month['v']) => string][]][] = [
  ['会話', [['数えた会話', (v) => `${v.talks ?? 0}件`], ['メッセージがなかった', (v) => share(v.empty, v.talks)], ['返事があった', (v) => share(v.replied, talked(v))]]],
  ['1件のメッセージの数', [['1〜9通', 'n0'], ['10〜49通', 'n1'], ['50通以上', 'n2']].map(([t, k]) => [t!, (v) => share(v[k!], talked(v))])],
  ['続いた日数', [['1日未満', 'd0'], ['1〜6日', 'd1'], ['7〜29日', 'd2'], ['30日以上', 'd3']].map(([t, k]) => [t!, (v) => share(v[k!], talked(v))])],
  ['最初の1通と、返事があった割合', [['20字まで', 'len0'], ['21〜100字', 'len1'], ['101字以上', 'len2'], ['質問あり', 'ask1'], ['質問なし', 'ask0']].map(([t, k]) => [t!, (v) => share(v[k + 'r'], v[k!])])],
  ['送った時間', [['0〜5時', 'h0'], ['6〜11時', 'h1'], ['12〜17時', 'h2'], ['18〜23時', 'h3']].map(([t, k]) => [t!, (v) => share(v[k!], v.messages)])],
];
admin.get('/stats', async (c) => {
  const d = c.get('deps'), { months, few } = await talkStats(d);
  return Shell(c, '/admin/stats', '統計', <><p>二人とも同意した会話を、終わって{LIMITS.endedTalkDays}日たってから機械で数えています。会話の本文は見られません。月は、会話が終わった月です。月が終わって{LIMITS.statsWaitDays}日たってから出します。</p>
    {!d.config.talkUse ? <p class="flash">会話のデータを使う目的が空のため、同意の欄を出していません。新しく数えることもありません。</p> : null}
    {few ? <p class="flash">メッセージのあった会話が{LIMITS.statsMinTalks}件より少ない月は、だれのことか分かるおそれがあるため出していません。</p> : null}
    {months.length ? <p class="note">「-」は、元になる会話が{LIMITS.statsMinPart}件より少ないところです。</p> : null}
    {months.length ? <div class="scroll"><table class="stats"><thead><tr><th>項目</th>{months.map((m) => <th>{m.month.replace('-', '/')}</th>)}</tr></thead>{STATS.map(([title, rows]) => <tbody><tr><th colspan={months.length + 1}>{title}</th></tr>{rows.map(([t, f]) => <tr><td>{t}</td>{months.map((m) => <td>{f(m.v)}</td>)}</tr>)}</tbody>)}</table></div> : <Empty title="出せる数字はまだありません" />}</>);
});

// ---- 設定と記録 ----
admin.get('/settings', async (c) => {
  const d = c.get('deps'), v = Object.fromEntries((await S.all<{ k: string; v: string }>(d, 'SELECT k,v FROM settings')).map((r) => [r.k, r.v]));
  const sw = (k: string, t: string, s: string) => <label class="switch"><span><b>{t}</b><small>{s}</small></span><input type="checkbox" name={k} value="1" checked={v[k] === '1'} /></label>;
  return Shell(c, '/admin/settings', '設定', <form method="post" action="/admin/settings" class="form box">
    {sw('signups_open', '新しい登録を受け付ける', '通報や年齢確認を見られない日は外します')}{sw('messaging_open', 'メッセージの送信を受け付ける', '外すと、読むことだけできます')}{sw('show_counts', 'トップページに会員数を出す', '年齢確認を終えた実際の人数を出します。数字は書き換えられません')}
    <label for="notice">会員へのお知らせ(規約の変更やサービスの終了など。空なら出しません)</label><textarea id="notice" name="notice" maxlength={300} rows={3}>{v.notice}</textarea>
    <label for="women_gate">男性の案内を始める女性の人数</label><input id="women_gate" name="women_gate" type="number" min="1" max="1000" value={v.women_gate} /><button class="btn">保存する</button></form>);
});
admin.post('/settings', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody();
  for (const k of ['signups_open', 'messaging_open', 'show_counts']) await S.setSetting(d, k, f[k] ? '1' : '0');
  await S.setSetting(d, 'notice', String(f.notice ?? '').trim().slice(0, 300));
  const g = Math.floor(Number(f.women_gate)); if (g >= 1 && g <= 1000) await S.setSetting(d, 'women_gate', String(g));
  await S.audit(d, c.get('admin'), '設定を変えた');
  return back(c, '/admin/settings');
});
admin.get('/log', async (c) => {
  const rows = await S.all<{ actor: string; action: string; target: string | null; at: number }>(c.get('deps'), 'SELECT * FROM audit_log ORDER BY seq DESC LIMIT 100');
  return Shell(c, '/admin/log', '操作の記録', rows.length ? <div class="scroll"><table><thead><tr><th>時刻</th><th>操作</th><th>会員番号</th><th>操作した人</th></tr></thead><tbody>{rows.map((r) => <tr><td>{dateTimeLabel(r.at)}</td><td>{r.action}</td><td class="no">{r.target}</td><td>{r.actor}</td></tr>)}</tbody></table></div> : <Empty title="まだ記録はありません" />);
});
