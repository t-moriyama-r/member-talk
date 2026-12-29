import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { kit, type Kit } from './kit.ts';

const D = 86400000, day = '2027-02-10';
const due = (k: Kit) => k.mails.filter((x) => x.subject === 'ご利用期限のお知らせ');
const apply = async (k: Kit, m: any) => { await m.req('/me/pay', {}); return k.q("SELECT id FROM payments WHERE user_id=? AND status='waiting'", m.id)[0]?.id as string; };
const bank = { bank: '見本銀行', branch: '本店', type: '普通', number: '1234567', holder: 'ミホン' };

test('TC-160 返金を記録しても、ほかの支払いの日数は減らない。記録する順番で結果が変わらない', async () => {
  for (const which of ['いまの分', '次の分'] as const) {
    const k = await kit(), m = await k.person('m'), a = await k.pay(m), t0 = k.clock.t; k.tick(10 * D); const b = await k.pay(m); assert.equal(m.row().paid_until, t0 + 60 * D); k.tick(5 * D);
    await k.adm(`/admin/payments/${which === 'いまの分' ? a : b}/refund`, { amount: '5000' }); const left = k.q("SELECT * FROM payments WHERE status='confirmed'")[0];
    assert.equal(m.row().paid_until, which === 'いまの分' ? k.clock.t + 30 * D : t0 + 30 * D, which); assert.equal(left.period_end, m.row().paid_until); if (which === 'いまの分') assert.equal(left.period_start, k.clock.t);
    await k.adm(`/admin/payments/${left.id}/refund`, { amount: '10000' }); assert.equal(m.row().paid_until, k.clock.t, '全部返せば、その時点で終わる');
  }
  const k = await kit(), m = await k.person('m'), a = await k.pay(m), t0 = k.clock.t; k.tick(40 * D); await k.pay(await k.login(m.email)); const p = m.row().paid_until; await k.adm(`/admin/payments/${a}/refund`, { amount: '10000' }); assert.equal(m.row().paid_until, p, '終わった期間の返金は、いまの期限に響かない'); assert.ok(p > t0);
});
test('TC-161 期限の案内は、いまの期限と状態に合う人にだけ届く', async () => {
  const run = async (k: Kit, days: number) => { for (let i = 0; i < days; i++) { k.tick(D); await housekeeping(k.deps()); } };
  { const k = await kit(), m = await k.person('m'), a = await k.pay(m); await run(k, 20); await k.adm(`/admin/payments/${a}/refund`, { amount: '3000' }); await run(k, 12); assert.equal(due(k).length, 0, '返金した人'); }
  { const k = await kit(), m = await k.person('m'); await k.pay(m); await run(k, 20); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); await run(k, 12); assert.equal(due(k).length, 0, '止めている人'); await k.adm(`/admin/member/${m.no}`, { do: 'resume' }); await run(k, 12); assert.equal(due(k).length, 2, '再開したあとの期限で届く'); }
  { const k = await kit(), m = await k.person('m'); await k.pay(m); await run(k, 20); await k.pay(await k.login(m.email)); await run(k, 12); assert.equal(due(k).length, 0, '続きを支払った人'); await run(k, 30); assert.equal(due(k).length, 2); }
  { const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.tick(24 * D); k.over.mailer = { send: async () => { throw new Error('down'); } }; await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM outbox').length, 1); delete k.over.mailer; await k.adm(`/admin/payments/${a}/refund`, { amount: '1000' }); k.tick(D); await housekeeping(k.deps()); assert.equal(due(k).length, 0, '送り直しを待っていた古い案内'); }
});
test('TC-162 返金先: 会員が送り、運営だけが読める。返金を記録すると消える。書いた画面からは読めない', async () => {
  const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.mails.length = 0; const to = (await k.adm(`/admin/payments/${a}/refund`, { do: 'ask', amount: '10000' })).to!, id = to.split('/').at(-1)!; assert.equal(k.mails.at(-1)!.to, m.email); assert.ok(!k.mails.at(-1)!.text.includes(id));
  assert.match((await m.req('/me/pay')).text, new RegExp(`/refund/${id}`)); assert.equal((await m.req(`/refund/${id}`, { ...bank, number: '12' })).status, 400); assert.equal((await m.req(`/refund/${id}`, bank)).status, 200); assert.ok(!JSON.stringify(k.q('SELECT * FROM refunds')).includes('1234567'), '暗号化して持つ');
  const again = await m.req(`/refund/${id}`); assert.equal(again.status, 404); assert.ok(!again.text.includes('1234567')); assert.equal((await m.req(`/refund/${id}`, { ...bank, number: '9999999' })).status, 404); assert.equal((await m.req(to)).status, 404, '会員は管理画面を開けない');
  assert.match((await k.adm(to)).text, /1234567/); assert.equal(k.q("SELECT * FROM audit_log WHERE action='返金先を開いた'").length, 1); await k.adm(`/admin/payments/${a}/refund`, { do: 'done', amount: '10000' }); assert.equal(k.q('SELECT bank_enc FROM refunds')[0].bank_enc, null); assert.match(k.mails.at(-1)!.text, /10,000円/);
});
test('TC-163 返金先は、退会した人も送れる。始まる前の分は本人が頼める。済まなくても、決めた日数で消える', async () => {
  const k = await kit(), m = await k.person('m'), a = await k.pay(m); assert.ok(!(await m.req('/me/pay')).text.includes('/me/pay/refund'), '始まった分は頼めない'); assert.equal((await m.req('/me/pay/refund', {})).to, '/me/pay'); assert.equal(k.q('SELECT * FROM refunds').length, 0);
  k.tick(D); const b = await k.pay(m); assert.match((await m.req('/me/leave')).text, /全額を返金します/); const to = (await m.req('/me/pay/refund', {})).to!; assert.equal(k.q('SELECT * FROM refunds')[0].payment_id, b); await m.req(to, bank); await m.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT user_id FROM refunds')[0].user_id, null);
  const x = `/admin/refunds/${to.split('/').at(-1)}`; assert.match((await k.adm(x)).text, /1234567/); k.tick((LIMITS.refundKeepDays + 1) * D); await housekeeping(k.deps()); assert.deepEqual(k.q('SELECT bank_enc,sent_at FROM refunds').map((r) => ({ ...r })), [{ bank_enc: null, sent_at: null }], '口座は消え、返金の依頼は残る'); assert.equal((await m.req(to)).status, 200, 'もう一度書ける'); assert.ok(a);
  const y = await k.person('m'), c = await apply(k, y); await y.req('/me/leave', { sure: '1' }); const t2 = (await k.adm(`/admin/payments/${c}/refund`, { do: 'ask', amount: '10000' })).to!, r2 = t2.replace('/admin/refunds', '/refund'), n = k.mails.length; assert.match((await k.adm(t2)).text, new RegExp(r2)); assert.equal(k.mails.length, n, '退会した人には送れない');
  assert.equal((await k.adm(`/admin/payments/${c}/refund`, { do: 'ask', amount: '10000' })).status, 303); assert.equal((await y.req(r2)).status, 404, '聞き直すと、前の番地は使えない'); const r3 = `/refund/${k.q('SELECT id FROM refunds WHERE member_no=?', y.no)[0].id}`; assert.equal((await y.req(r3)).status, 200); k.tick((LIMITS.refundFormDays + 1) * D); assert.equal((await y.req(r3, bank)).status, 404);
});
test('TC-164 合わない入金: 番号が分からない分を記録でき、差額が届いたら合わせて確定できる。返金もできる', async () => {
  const k = await kit(), m = await k.person('m'), id = await apply(k, m); assert.match((await k.adm(`/admin/payments/${id}/confirm`, { amount: '6000', day })).text, /合わない入金/); assert.equal((await k.adm('/admin/receipts', { day, amount: '6000', no: '00000000' })).status, 400); await k.adm('/admin/receipts', { day, amount: '6000', memo: '番号なし' });
  const r = k.q('SELECT * FROM receipts')[0]; assert.equal(r.member_no, null); await k.adm(`/admin/receipts/${r.id}/member`, { no: m.no }); assert.equal((await k.adm(`/admin/payments/${id}/confirm`, { amount: '3000', day })).status, 400); assert.equal(m.row().paid_until, null); k.tick(D); await k.adm(`/admin/payments/${id}/confirm`, { amount: '4,000円', day: '2027-02-11' }); assert.ok(m.row().paid_until); assert.equal(k.q('SELECT * FROM receipts')[0].status, 'used');
  await k.adm('/admin/receipts', { day, amount: '2000', no: m.no }); const e = k.q("SELECT * FROM receipts WHERE status='open'")[0]; assert.equal((await k.adm(`/admin/receipts/${e.id}/refund`, { do: 'done', amount: '2001' })).status, 400); const p = m.row().paid_until; await k.adm(`/admin/receipts/${e.id}/refund`, { do: 'done', amount: '2000' }); assert.equal(k.q('SELECT * FROM receipts WHERE id=?', e.id)[0].status, 'refunded'); assert.equal(m.row().paid_until, p, '払いすぎの返金で、期間は減らない');
  assert.equal((await k.adm(`/admin/receipts/${r.id}/refund`, { do: 'done', amount: '6000' })).status, 400, '確定に使った分は、別に返せない');
});
test('TC-165 同じ入金を2回記録しようとしたら知らせ、確かめてからでないと進まない', async () => {
  const k = await kit(), m = await k.person('m'), a = await apply(k, m); await k.adm(`/admin/payments/${a}/confirm`, { amount: '10000', day }); const t = m.row().paid_until; k.tick(1000); const b = await apply(k, m), r = await k.adm(`/admin/payments/${b}/confirm`, { amount: '10000', day }); assert.equal(r.status, 400); assert.match(r.text, /name="again"/); assert.match(r.text, /別の入金として確定する/); assert.equal(m.row().paid_until, t);
  await k.adm(`/admin/payments/${b}/confirm`, { amount: '10000', day, again: '1' }); assert.equal(m.row().paid_until, t + 30 * D);
  for (const [n, status] of [[1, 303], [1, 400], [2, 303]] as const) { const x = await k.adm('/admin/receipts', { day, amount: '500', memo: 'x', ...(n === 2 && { again: '1' }) }); assert.equal(x.status, status); } assert.equal(k.q('SELECT * FROM receipts').length, 2);
  assert.equal((await k.adm('/admin/receipts', { day: '2027-02-10', amount: '10000', no: m.no })).status, 400, '確定した入金とも比べる');
});
test('TC-166 返金は受け取った額まで。先に払えるのは次の1回分まで。ない日付や先の日付では記録できない', async () => {
  const k = await kit(), m = await k.person('m'), a = await apply(k, m); for (const d of ['2027-02-30', '2027-02-11', '', '2027-2-1']) assert.equal((await k.adm(`/admin/payments/${a}/confirm`, { amount: '10000', day: d })).status, 400, d); await k.adm(`/admin/payments/${a}/confirm`, { amount: '10000', day });
  for (const amount of ['10001', '0', '-1', '1.5', '']) for (const act of ['ask', 'done']) assert.equal((await k.adm(`/admin/payments/${a}/refund`, { do: act, amount })).status, 400, amount + act); assert.equal(k.q('SELECT * FROM refunds').length, 0);
  k.tick(D); await k.pay(m); assert.equal(await apply(k, m), undefined); assert.match((await m.req('/me/pay')).text, /次の1回分まで/);
  k.e.db.prepare("INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at) VALUES ('old',?,?,'bank',10000,'expired',1,2)").run(m.id, m.no); const t = m.row().paid_until; assert.equal((await k.adm('/admin/payments/old/confirm', { amount: '10000', day: '2027-02-11', again: '1' })).status, 400, '古い申込みからも足せない'); assert.equal(m.row().paid_until, t);
});
test('TC-167 違反なく止めた日数は期間に足す。違反があったときは足さない。二度押しても増えない', async () => {
  for (const act of ['resume', 'warned']) {
    const k = await kit(), m = await k.person('m'); await k.pay(m); const t0 = k.clock.t; k.tick(10 * D); await k.pay(m); k.tick(5 * D); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); k.tick(2 * D); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); k.tick(5 * D); await k.adm(`/admin/member/${m.no}`, { do: act }); await k.adm(`/admin/member/${m.no}`, { do: act });
    assert.equal(m.row().paid_until, t0 + (act === 'resume' ? 67 : 60) * D, act); assert.equal(m.row().status, 'active'); assert.equal(m.row().suspended_at, null); const [a, b] = k.q('SELECT * FROM payments ORDER BY period_start'); assert.equal(a.period_end, b.period_start); assert.equal(b.period_end, m.row().paid_until);
  }
  const k = await kit(), m = await k.person('m'), f = await k.person('f'); await k.pay(m); const t0 = k.clock.t; await f.req(`/u/${m.id}/report`, { category: 'その他' }); k.tick(29 * D); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'suspend' }); k.tick(20 * D); await housekeeping(k.deps()); await k.adm(`/admin/member/${m.no}`, { do: 'resume' }); assert.equal(m.row().paid_until, t0 + 50 * D, '止めている間に期限が過ぎても、残っていた1日が戻る');
  const z = await k.person('m'); await k.pay(z); k.tick(31 * D); await k.adm(`/admin/member/${z.no}`, { do: 'suspend' }); k.tick(D); const p = z.row().paid_until; await k.adm(`/admin/member/${z.no}`, { do: 'resume' }); assert.equal(z.row().paid_until, p, '期限が切れたあとに止めた人には足さない');
});
test('TC-168 利用を止めている間の返金と入金でも、再開したときの日数が合う', async () => {
  const k = await kit(), m = await k.person('m'), a = await k.pay(m); k.tick(10 * D); await k.pay(m); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); k.tick(3 * D); await k.adm(`/admin/payments/${a}/refund`, { amount: '10000' }); k.tick(4 * D); await k.adm(`/admin/member/${m.no}`, { do: 'resume' }); assert.equal(m.row().paid_until, k.clock.t + 30 * D);
});
