import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelNext, confirmPayment, leave, recheck, recordRefund, resume, suspend } from '../src/billing.ts';
import { LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import type { Deps } from '../src/deps.ts';
import { leaveUser, tellReports } from '../src/store.ts';
import { jpeg, kit, type Kit } from './kit.ts';

// 二度押しと、2つの画面からの操作。DBの応答に間を置き、2つの操作が重なるようにする
const D = 86400000, H = 3600000, day = '2027-02-10';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slow = (k: Kit, gap = 3): Deps => { const db = k.deps().db, wrap = (s: any): any => ({ raw: s, bind: (...p: any[]) => wrap(s.bind(...p)), all: async () => { await wait(gap); return s.all(); }, run: async () => { await wait(gap); return s.run(); }, first: async (c?: string) => { await wait(gap); return s.first(c); } });
  return { ...k.deps(), db: { prepare: (q: string) => wrap(db.prepare(q)), batch: async (l: any[]) => { await wait(gap); return db.batch(l.map((x) => x.raw)); } } as any }; };
const paid = (k: Kit, m: any) => { const r = k.q("SELECT MAX(period_end) AS e FROM payments WHERE user_id=? AND status='confirmed'", m.id)[0].e; assert.equal(m.row().paid_until, r, '期限と、最後の支払いの終わりが合う'); return r as number; };

test('TC-200 再開の二度押しでも、止めた日数は1回しか足さない', async () => {
  for (const gap of [0, 2, 7]) { const k = await kit(), m = await k.person('m'); await k.pay(m); const t = m.row().paid_until; k.tick(3 * D); await suspend(k.deps(), m.id); k.tick(4 * D); const d = slow(k), a = resume(d, m.id, true); await wait(gap); const r = await Promise.all([a, resume(d, m.id, true)]); assert.deepEqual(r.filter(Boolean).length, 1); assert.equal(paid(k, m), t + 4 * D); }
});
test('TC-201 年齢確認の承認の二度押しでも、日数は1回しか足さず、記録とメールも1つ', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); const t = m.row().paid_until; await recheck(k.deps(), m.id); k.tick(3 * D); await m.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); k.over.db = slow(k).db; const n = k.mails.length, id = k.checkId(m), go = () => k.adm(`/admin/age/${id}`, { do: 'ok', birth: '1988-04-01' });
  await Promise.all([go(), wait(4).then(go)]); delete k.over.db; assert.equal(paid(k, m), t + 3 * D); assert.equal(k.mails.length, n + 1); assert.equal(k.q("SELECT * FROM audit_log WHERE action='年齢確認を承認した' AND at=?", k.clock.t).length, 1);
});
test('TC-202 2つの画面から同時に返金や確定を記録しても、期限と支払いが食い違わない', async () => {
  for (const gap of [0, 3, 8]) {
    { const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.tick(10 * D); const b = await k.pay(m), d = slow(k); const x = recordRefund(d, { payment: a }, 10000); await wait(gap); await Promise.all([x, recordRefund(d, { payment: b }, 10000)]); assert.equal(m.row().paid_until, k.clock.t, '両方返したら、もう使えない'); assert.equal(k.q("SELECT * FROM payments WHERE status='refunded'").length, 2); }
    { const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.tick(10 * D); await m.req('/me/pay', {}); const b = k.q("SELECT id FROM payments WHERE status='waiting'")[0].id, d = slow(k); const x = recordRefund(d, { payment: a }, 10000); await wait(gap); const [, r] = await Promise.all([x, confirmPayment(d, b, 10000, '2027-02-20')]); assert.ok(r.ok); assert.equal(paid(k, m), k.clock.t + 30 * D); const n = k.mails.length; await Promise.all([recordRefund(d, { payment: b }, 1), recordRefund(d, { payment: b }, 1)]); assert.equal(k.mails.length, n + 1, '返金の知らせは1通'); }
    { const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT * FROM payments')[0]; k.e.db.prepare("INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at) VALUES ('x1',?,?,'bank',10000,'expired',1,2),('x2',?,?,'bank',10000,'expired',1,2)").run(m.id, m.no, m.id, m.no); const d = slow(k); const r = await Promise.all([p.id, 'x1', 'x2'].map((id) => confirmPayment(d, id, 10000, day, true))); assert.equal(r.filter((x) => x.ok).length, 2, '先払いは次の1回分まで'); assert.equal(paid(k, m), k.clock.t + 60 * D); }
  }
});
test('TC-203 止めている間に、終わった期間を返金しても、ほかの支払いは短くならない', async () => {
  const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.tick(10 * D); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); k.tick(30 * D); k.e.db.prepare("INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at) VALUES ('b',?,?,'bank',10000,'cancelled',1,2)").run(m.id, m.no); assert.ok((await confirmPayment(k.deps(), 'b', 10000, '2027-03-20', true)).ok); const end = paid(k, m); assert.equal(end, k.clock.t + 30 * D);
  await k.adm(`/admin/payments/${a}/refund`, { amount: '10000' }); await k.adm(`/admin/member/${m.no}`, { do: 'warned' }); assert.equal(paid(k, m), end);
});
test('TC-204 止めている間も、先払いは次の1回分まで', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(10 * D); await suspend(k.deps(), m.id); k.tick(30 * D); for (const id of ['b', 'c']) k.e.db.prepare("INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at) VALUES (?,?,?,'bank',10000,'cancelled',1,2)").run(id, m.id, m.no); assert.ok((await confirmPayment(k.deps(), 'b', 10000, '2027-03-20', true)).ok); k.tick(1000); assert.equal((await confirmPayment(k.deps(), 'c', 10000, '2027-03-20', true)).ok, false);
});
test('TC-205 始まる前の分を取りやめると、すぐに使えなくなる。使ってから全額を受け取ることはできない', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); const t = m.row().paid_until; k.tick(D); const b = await k.pay(m), to = (await m.req('/me/pay/refund', {})).to!; assert.equal(paid(k, m), t); assert.equal(k.q('SELECT status FROM payments WHERE id=?', b)[0].status, 'refunding'); assert.equal(k.q('SELECT amount FROM refunds')[0].amount, 10000); assert.match((await m.req('/me/pay')).text, /返金の手続き中/);
  k.tick(40 * D); await housekeeping(k.deps()); assert.equal((await m.req(to)).status, 200, '返金先は、期限なしで送れる'); await m.req(to, { bank: 'a', branch: 'b', type: '普通', number: '1234567', holder: 'ア' }); assert.match((await k.adm(`/admin/refunds/${to.split('/').at(-1)}`)).text, /始まる前/); await k.adm(`/admin/payments/${b}/refund`, { amount: '10000' }); assert.equal(k.q('SELECT status FROM payments WHERE id=?', b)[0].status, 'refunded'); assert.equal(m.row().paid_until, t); assert.equal(await cancelNext(k.deps(), m.id), null);
});
test('TC-206 退会するとき、始まる前の分は返金の手続きに移り、画面とメールで返金先を書く番地を伝える', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); const r = await m.req('/me/leave', { sure: '1' }), id = k.q('SELECT id FROM refunds')[0].id; assert.ok(r.text.includes(`/refund/${id}`)); assert.ok(k.mails.at(-1)!.text.includes(`/refund/${id}`)); assert.equal(k.mails.at(-1)!.to, m.email); assert.equal((await m.req(`/refund/${id}`)).status, 200);
  const x = await k.person('m'); await k.pay(x); assert.ok(!(await x.req('/me/leave', { sure: '1' })).text.includes('/refund/'), '始まった分だけなら出ない');
});
test('TC-207 使えない間も、返金と同意の取り消しはできる。新しい申込みはできない', async () => {
  for (const act of ['suspend', 'recheck']) { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); await k.adm(`/admin/member/${m.no}`, { do: act }); assert.equal((await m.req('/me/pay')).status, 200, act); assert.equal((await m.req('/me/privacy')).status, 200, act); assert.match((await m.req(act === 'suspend' ? '/start/status' : '/start/age')).text, /お支払いと返金/); assert.match((await m.req('/me/pay/refund', {})).to!, /^\/refund\//); const n = k.q('SELECT * FROM payments').length; await m.req('/me/pay', {}); assert.equal(k.q('SELECT * FROM payments').length, n); assert.ok(!(await m.req('/me/pay')).text.includes('で申し込む')); assert.notEqual((await m.req('/search')).status, 200); }
});
test('TC-208 合わない入金に記録した全額は、その記録で確定できる。同じ入金をもう一度数えない', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT id FROM payments')[0].id; await k.adm('/admin/receipts', { day, amount: '10000' }); const again = await k.adm(`/admin/payments/${p}/confirm`, { amount: '10000', day }); assert.equal(again.status, 400); assert.match(again.text, /番号の分からない/); const r = k.q('SELECT id FROM receipts')[0].id; assert.equal((await k.adm(`/admin/receipts/${r}/confirm`, {})).status, 303); assert.equal(m.row().paid_until, null, '番号がないうちは確定しない');
  await k.adm(`/admin/receipts/${r}/member`, { no: m.no }); assert.match((await k.adm('/admin/payments')).text, /この記録で確定する/); await k.adm(`/admin/receipts/${r}/confirm`, {}); assert.equal(paid(k, m), k.clock.t + 30 * D); assert.equal(k.q('SELECT status FROM receipts')[0].status, 'used'); assert.equal(k.q('SELECT received_day FROM payments')[0].received_day, day); assert.equal((await k.adm(`/admin/receipts/${r}/refund`, { amount: '10000' })).status, 400);
  const x = await k.person('m'); await x.req('/me/pay', {}); await k.adm('/admin/receipts', { day, amount: '4000', no: x.no }); const y = k.q("SELECT id FROM receipts WHERE status='open'")[0].id; await k.adm(`/admin/receipts/${y}/refund`, { do: 'ask', amount: '4000' }); assert.equal((await k.adm(`/admin/payments/${k.q("SELECT id FROM payments WHERE member_no=?", x.no)[0].id}/confirm`, { amount: '6000', day })).status, 400, '返金を頼んだ分は数えない');
});
test('TC-209 受け取っていない申込みに、返金は記録できない', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT id FROM payments')[0].id; for (const act of ['ask', 'done']) assert.equal((await k.adm(`/admin/payments/${p}/refund`, { do: act, amount: '10000' })).status, 400); assert.equal(k.q('SELECT status FROM payments')[0].status, 'waiting');
});
test('TC-210 書類の出し直しで足す日数には上限がある。出さないまま期間を延ばし続けられない', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); await recheck(k.deps(), m.id); const t = m.row().paid_until, n = 45; for (let i = 0; i < n; i++) { k.tick(D); } const s = await k.login(m.email); await s.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); const add = k.clock.t; await k.approve(s); assert.ok(m.row().paid_until - t <= LIMITS.recheckDays * D + H); assert.ok(m.row().paid_until > t); assert.ok(add); paid(k, m);
});
test('TC-211 支払いの前に止められた人も、確認の間に払った分は減らない', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT id FROM payments')[0].id; await recheck(k.deps(), m.id); await suspend(k.deps(), m.id); k.tick(D); await resume(k.deps(), m.id, true); k.tick(D); assert.ok((await confirmPayment(k.deps(), p, 10000, '2027-02-12')).ok); k.tick(4 * D); await m.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); await k.approve(m); assert.equal(paid(k, m), k.clock.t + 30 * D);
});
test('TC-212 書類を送っている間に退会したら、書類は残らない', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'privacy' }); k.over.files = { get: (a) => k.files.get(a), delete: (a) => k.files.delete(a), put: async (a, b, c) => { await k.files.put(a, b, c); k.e.db.prepare("UPDATE users SET status='left' WHERE id=?").run(f.id); } }; await f.req('/start/age', { doc_type: 'パスポート', covered: '1', image: jpeg() }); assert.equal(k.q('SELECT * FROM age_checks').length, 0); assert.equal(k.files.m.size, 0);
});
test('TC-213 出し直しで18歳未満と分かっても、会話の相手は7日以内なら通報できる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'こまる言葉' }); await recheck(k.deps(), f.id); await f.req('/start/age', { doc_type: 'パスポート', covered: '1', image: jpeg() }); await k.adm(`/admin/age/${k.checkId(f)}`, { do: 'minor' }); assert.equal(f.row().status, 'left'); assert.equal((await k.login(f.email)).s.token, undefined); await m.req(`/u/${f.id}/report`, { category: '18歳未満と思われる', attach: '20' }); assert.match((await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`)).text, /こまる言葉/);
});
test('TC-214 1人が続けて通報しても、ほかの人の通報と、18歳未満の通報はすぐに届く', async () => {
  const k = await kit(); k.over.owner = 'o@app.test'; const own = () => k.mails.filter((x) => x.to === 'o@app.test'), f = await k.person('f'), g = await k.person('f'), h = await k.person('f'), ms: any[] = []; for (let i = 0; i < 8; i++) ms.push(await k.person('m')); for (const m of ms.slice(0, 6)) { await f.req(`/u/${m.id}/report`, { category: 'その他' }); k.tick(11 * 60000); await housekeeping(k.deps()); } assert.equal(own().length, 1, '1人の分は、1日に1件目だけすぐに知らせる');
  await g.req(`/u/${ms[6].id}/report`, { category: 'その他' }); assert.equal(own().length, 2); await h.req(`/u/${ms[7].id}/report`, { category: '18歳未満と思われる' }); assert.equal(own().length, 3, '間をあけない'); assert.match(own().at(-1)!.subject, /至急/);
});
test('TC-215 運営への知らせは、送れなかった分を枠に数えない。使用量の知らせも、送れるまで試す', async () => {
  const k = await kit(), { alertOwner } = await import('../src/budget.ts'); k.over.owner = 'o@app.test'; k.over.mailer = { send: async () => { throw new Error('down'); } }; const f = await k.person('f').catch(() => null); delete k.over.mailer; const a = f ?? (await k.person('f')), m = await k.person('m'); await a.req(`/u/${m.id}/report`, { category: 'その他' }); k.e.db.exec('UPDATE reports SET told=0'); k.e.db.exec("DELETE FROM rate_limits WHERE k LIKE 'owner%'");
  k.e.db.prepare('INSERT INTO usage (day) VALUES (?)').run(new Date(k.clock.t).toISOString().slice(0, 10)); const before = k.q('SELECT SUM(owner+urgent+usage) AS n FROM mail_days')[0].n; k.over.mailer = { send: async () => { throw new Error('down'); } }; k.over.level = 1; for (let i = 0; i < 20; i++) { await housekeeping(k.deps()); await alertOwner(k.deps()); } assert.equal(k.q('SELECT SUM(owner+urgent+usage) AS n FROM mail_days')[0].n, before); delete k.over.mailer; k.mails.length = 0; await housekeeping(k.deps()); await alertOwner(k.deps()); await alertOwner(k.deps()); assert.deepEqual(k.mails.filter((x) => x.to === 'o@app.test').map((x) => x.subject).sort(), ['使用量のお知らせ', '確認のお願い'].sort());
});
test('TC-216 書類を出し直している人からの新着は知らせない。止めている人と出し直している人の席は、ほかの人に回さない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await m.req(`/u/${f.id}/like`, {}); await recheck(k.deps(), m.id); k.tick(D); k.mails.length = 0; await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.to === f.email).length, 0);
  k.e.db.exec("UPDATE settings SET v='1' WHERE k='women_gate'"); await k.person('f'); const w = await k.person('m', { upto: 'approved' }); await k.adm('/admin/queue', { n: '5' }); assert.equal(w.row().admitted_at, null, '女性2人なら男性は1人まで'); await suspend(k.deps(), m.id); await k.adm('/admin/queue', { n: '5' }); assert.equal(w.row().admitted_at, null);
});
test('TC-217 送り直しを待つ期限の案内は、更新や停止のあとには送らない', async () => {
  for (const act of ['更新', '停止']) { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(24 * D); const s = await k.login(m.email); k.over.mailer = { send: async () => { throw new Error('down'); } }; await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM outbox').length, 1); delete k.over.mailer; if (act === '更新') await k.pay(s); else await suspend(k.deps(), m.id); k.tick(H); await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.subject === 'ご利用期限のお知らせ').length, 0, act); assert.equal(k.q("SELECT * FROM outbox WHERE subject='ご利用期限のお知らせ'").length, 0); }
});
test('TC-218 退会した人への警告や出し直しは、処置したことにせず、知らせる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await m.req('/me/leave', { sure: '1' }); const id = k.q('SELECT id FROM reports')[0].id; for (const act of ['warn', 'recheck']) { assert.match((await k.adm(`/admin/reports/${id}`, { do: act })).to!, /e=1/); assert.equal(k.q('SELECT status FROM reports')[0].status, 'open'); } assert.match((await k.adm(`/admin/reports/${id}?e=1`)).text, /退会していて/);
});
test('TC-219 お金の記録は8年、入金のなかった申込みは1年で消える。会員へのお知らせは、最初の画面とマイページに出る', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); await k.adm('/admin/receipts', { day, amount: '1' }); const x = await k.person('m'); await x.req('/me/pay', {}); await x.req('/me/pay/cancel', {}); k.tick(366 * D); await housekeeping(k.deps()); assert.deepEqual(k.q('SELECT status FROM payments').map((r) => r.status), ['confirmed']); k.tick(LIMITS.ledgerDays * D); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM payments').length + k.q('SELECT * FROM receipts').length, 0);
  const f = await k.person('f'); await k.adm('/admin/settings', { signups_open: '1', messaging_open: '1', women_gate: '50', notice: '規約を変えます<b>' }); assert.match((await f.req('/me')).text, /規約を変えます&lt;b&gt;/); assert.match((await k.adm('/')).text, /規約を変えます/);
});
test('TC-220 1人が同時にたくさん通報しても、運営への知らせの枠を使い切らない。ほかの人の18歳未満の通報はすぐに届く', async () => {
  for (const cat of ['その他', '18歳未満と思われる']) { const k = await kit(); k.over.owner = 'o@app.test'; const f = await k.person('f'), h = await k.person('f'), ms: any[] = []; for (let i = 0; i < 9; i++) ms.push(await k.person('m')); const own = () => k.mails.filter((x) => x.to === 'o@app.test').length, db = slow(k, 1).db, real = k.over.mailer; k.over.db = db; k.over.mailer = { send: async (x) => { await wait(5); k.mails.push(x); } };
    await Promise.all(ms.slice(0, 8).map((m) => f.req(`/u/${m.id}/report`, { category: cat }))); assert.equal(own(), 1, cat); delete k.over.db; if (real) k.over.mailer = real; else delete k.over.mailer; k.tick(H); await h.req(`/u/${ms[8].id}/report`, { category: '18歳未満と思われる' }); assert.equal(own(), 2, cat); }
});
test('TC-221 18歳未満の通報を1件した人の、ほかの種類の通報もすぐに届く', async () => {
  const k = await kit(); k.over.owner = 'o@app.test'; const f = await k.person('f'), a = await k.person('m'), b = await k.person('m'); await f.req(`/u/${a.id}/report`, { category: 'その他' }); await f.req(`/u/${b.id}/report`, { category: '18歳未満と思われる' }); assert.equal(k.mails.filter((x) => x.to === 'o@app.test').length, 2);
  for (let i = 0; i < 30; i++) { k.e.db.prepare("INSERT INTO reports (id,target_no,category,created_at) VALUES (?,'1','その他',?)").run('n' + i, k.clock.t); k.tick(660000); await housekeeping(k.deps()); } assert.ok(k.q('SELECT MAX(owner) AS n FROM mail_days')[0].n <= 5, '急ぐ知らせの分を残す');
});
test('TC-222 退会のとき、返金が2つあれば2つとも番地を伝える。メールを送れなければ、送ったとは書かない', async () => {
  for (const down of [false, true]) { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); await k.adm('/admin/receipts', { day, amount: '3000', no: m.no, again: '1' }); await k.adm(`/admin/receipts/${k.q('SELECT id FROM receipts')[0].id}/refund`, { do: 'ask', amount: '3000' }); if (down) k.over.mailer = { send: async () => { throw new Error('down'); } };
    const t = (await m.req('/me/leave', { sure: '1' })).text, ids = k.q('SELECT id FROM refunds').map((r) => r.id); assert.equal(ids.length, 2); for (const id of ids) assert.ok(t.includes(`/refund/${id}`)); assert.equal(t.includes('メールでも送りました'), !down); if (down) assert.match(t, /https:\/\/app\.test\/refund\//); else for (const id of ids) assert.ok(k.mails.at(-1)!.text.includes(id)); assert.equal(m.row().email_enc, ''); }
});
test('TC-223 確定に使った入金を、もう一度記録しようとしたら知らせる', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT id FROM payments')[0].id; await k.adm('/admin/receipts', { day, amount: '4000', no: m.no }); k.tick(D); await k.adm(`/admin/payments/${p}/confirm`, { amount: '6000', day: '2027-02-11' }); assert.ok(m.row().paid_until); assert.equal((await k.adm('/admin/receipts', { day, amount: '4000', no: m.no })).status, 400); assert.equal((await k.adm('/admin/receipts', { day, amount: '4000' })).status, 400, '番号なしでも'); assert.equal((await k.adm('/admin/receipts', { day: '2027-02-11', amount: '10000' })).status, 400, '確定した入金と、番号なしの記録'); assert.equal(k.q('SELECT * FROM receipts').length, 1);
});
test('TC-224 退会と入金の確定が重なっても、支払った分が宙に浮かない', async () => {
  for (const gap of [0, 2, 4, 6, 9]) { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await m.req('/me/pay', {}); const p = k.q("SELECT id FROM payments WHERE status='waiting'")[0].id, d = slow(k), a = leave(d, m.row(), (x) => x); await wait(gap); const [r, c] = await Promise.all([a, confirmPayment(d, p, 10000, '2027-02-11', true)]); const q = k.q('SELECT status FROM payments WHERE id=?', p)[0].status; assert.equal(m.row().status, 'left'); if (c.ok) { assert.equal(q, 'refunding'); assert.equal(r.asks.length, 1); } else assert.equal(q, 'cancelled'); assert.equal(m.row().paid_until, null); }
});
test('TC-225 書き込みのあとに答えが届かなくても、済んだものとして扱う。本当の失敗は、そのまま伝える', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); const db = k.deps().db; let n = 0; k.over.db = { prepare: (q: string) => db.prepare(q), batch: async (l: any) => { const r = await db.batch(l); if (!n++) throw new Error('network'); return r; } } as any; assert.ok(await cancelNext(k.deps(), m.id)); assert.equal(k.q("SELECT * FROM payments WHERE status='refunding'").length, 1); n = 0; let tries = 0; k.over.db = { prepare: (q: string) => db.prepare(q), batch: async () => { tries++; throw new Error('D1 down'); } } as any; await assert.rejects(suspend(k.deps(), m.id), /D1 down/); assert.equal(tries, 1); delete k.over.db; assert.equal(m.row().status, 'active');
});
test('TC-226 運営が、始まる前の分の返金先を聞いたら、その分は使えなくなる', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); const t = m.row().paid_until; k.tick(D); const b = await k.pay(m); await k.adm(`/admin/payments/${b}/refund`, { do: 'ask', amount: '10000' }); assert.equal(paid(k, m), t); assert.equal(k.q('SELECT status FROM payments WHERE id=?', b)[0].status, 'refunding');
  const x = await k.person('m'), c = await k.pay(x), e = x.row().paid_until; await k.adm(`/admin/payments/${c}/refund`, { do: 'ask', amount: '5000' }); assert.equal(paid(k, x), e, '始まっている分は、返金を記録するまで使える');
});
test('TC-227 使えない間も、知人の設定とお知らせは見られる。止めている人へ期限の案内は送らず、その人のメッセージも知らせない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); await m.req(`/talk/${id}`, { text: 'a' }); await recheck(k.deps(), m.id); await k.adm('/admin/settings', { signups_open: '1', messaging_open: '1', women_gate: '50', notice: '終了のお知らせ' }); assert.match((await m.req('/start/age')).text, /終了のお知らせ/); await m.req('/me/contacts', { email: 'x@example.test' }); assert.equal(k.q('SELECT * FROM hidden_contacts').length, 1); k.mails.length = 0; k.tick(D); await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.to === f.email).length, 0); k.tick(24 * D); await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.subject === 'ご利用期限のお知らせ').length, 0);
  await suspend(k.deps(), m.id); assert.match((await (await k.login(m.email)).req('/start/status')).text, /終了のお知らせ/);
});
test('TC-228 強制退会と入金の確定が重なっても、退会した人の期限は作られない', async () => {
  for (const gap of [0, 2, 5, 8, 11, 14, 17]) { const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const p = k.q('SELECT id FROM payments')[0].id, c = confirmPayment(slow(k), p, 10000, day); await wait(gap); await leaveUser(k.deps(), m.id); const r = await c; assert.equal(m.row().paid_until, null); assert.equal(k.q('SELECT status FROM payments')[0].status, r.ok ? 'confirmed' : 'cancelled'); }
});
test('TC-229 退会の二度押しや、答えが届かなかったときも、返金先を書く番地が画面に出る。合わない入金も返金に移る', async () => {
  { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); const u = m.row(), d = slow(k), rs = await Promise.all([leave(d, u, (x) => x), wait(3).then(() => leave(d, u, (x) => x))]); for (const r of rs) assert.equal(r.asks.length, 1); assert.equal(rs.filter((r) => r.mailed).length, 1); assert.equal(k.q('SELECT * FROM refunds').length, 1); }
  { const k = await kit(), m = await k.person('m'); await k.pay(m); k.tick(D); await k.pay(m); const db = k.deps().db; let n = 0; k.over.db = { prepare: (q: string) => db.prepare(q), batch: async (l: any) => { const r = await db.batch(l); if (!n++) throw new Error('network'); return r; } } as any; const t = (await m.req('/me/leave', { sure: '1' })).text; assert.ok(t.includes(`/refund/${k.q('SELECT id FROM refunds')[0].id}`)); assert.ok(!t.includes('メールでも送りました')); }
  { const k = await kit(), m = await k.person('m'); await k.adm('/admin/receipts', { day, amount: '4000', no: m.no }); const t = (await m.req('/me/leave', { sure: '1' })).text; assert.match(t, /4,000円の返金先を送る/); assert.equal(k.q('SELECT receipt_id FROM refunds')[0].receipt_id, k.q('SELECT id FROM receipts')[0].id); }
});
test('TC-230 急ぐ知らせが多い日も、朝と夕方のまとめの知らせは届く', async () => {
  const k = await kit(); k.over.owner = 'o@app.test'; const add = (id: string, c: string) => k.e.db.prepare("INSERT INTO reports (id,target_no,category,created_at) VALUES (?,'1',?,?)").run(id, c, k.clock.t); let h = 0; const got: number[] = []; k.tick(21 * H); // 日本時間の朝9時
  for (let i = 0; i < 24 * 6; i++) { if (i % 6 === 0) { add('a' + h, 'その他'); add('b' + h++, '18歳未満と思われる'); } const n = k.mails.length; await housekeeping(k.deps()); if (k.mails.slice(n).some((x) => x.text.startsWith('待っている'))) got.push(new Date(k.clock.t + 9 * H).getUTCHours()); k.tick(600000); } assert.deepEqual(got, [9, 18]); for (const r of k.q('SELECT owner,urgent FROM mail_days')) assert.ok(r.owner <= 5 && r.urgent <= 5);
});
test('TC-231 退会の途中で止められても、登録し直しは止まる。退会と重なった申込みは残らない', async () => {
  const k = await kit(), m = await k.person('m'), old = m.row(); await suspend(k.deps(), m.id); await leave(k.deps(), old, (x) => x); assert.equal((await k.login(m.email)).s.token, undefined);
  const x = await k.person('m'), u = x.row(); await leave(k.deps(), u, (y) => y); const { requestPayment } = await import('../src/billing.ts'); assert.equal(await requestPayment(k.deps(), u), null); assert.equal(k.q("SELECT * FROM payments WHERE member_no=?", x.no).length, 0);
});
test('TC-232 取り消した申込みの確定で「もう一度」と出たら、押すボタンも出る', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); await m.req('/me/pay/cancel', {}); const p = k.q('SELECT id FROM payments')[0].id; await k.adm('/admin/receipts', { day, amount: '10000' }); const r = await k.adm(`/admin/payments/${p}/confirm`, { amount: '10000', day }); assert.match(r.text, /別の入金として確定する/);
});
test('TC-233 急ぐ通報が多い日も使用量の知らせは届き、使用量の知らせが多い日も急ぐ通報は届く', async () => {
  const { alertOwner } = await import('../src/budget.ts');
  for (const first of ['通報', '使用量']) { const k = await kit(); k.over.owner = 'o@app.test'; k.e.db.prepare('INSERT INTO usage (day) VALUES (?)').run(new Date(k.clock.t).toISOString().slice(0, 10)); const rep = async () => { for (let i = 0; i < 5; i++) { k.e.db.prepare("INSERT INTO reports (id,target_no,category,created_at) VALUES (?,'1','18歳未満と思われる',?)").run('u' + i, k.clock.t); await tellReports(k.deps()); k.tick(1000); } }, use = async () => { for (const n of [1, 2] as const) { k.over.level = n; k.over.fileLevel = n; await alertOwner(k.deps()); } };
    if (first === '通報') { await rep(); await use(); } else { await use(); await rep(); } const c = (s: string) => k.mails.filter((x) => x.subject === s).length; assert.equal(c('至急の確認のお願い'), 5, first); assert.equal(c('使用量のお知らせ'), 4, first); }
});
