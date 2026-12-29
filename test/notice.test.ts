import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { jpeg, kit, type Kit } from './kit.ts';

const D = 86400000, H = 3600000, OWNER = 'owner@app.test';
const own = (k: Kit) => k.mails.filter((x) => x.to === OWNER);
const mine = async () => { const k = await kit(); k.over.owner = OWNER; return k; };

test('TC-170 画像を開けないときは、年齢確認を承認できない。却下はできる', async () => {
  for (const how of ['ない', '壊れている']) {
    const k = await kit(), f = await k.person('f', { upto: 'age' }), id = k.checkId(f), key = [...k.files.m.keys()][0]!; if (how === 'ない') k.files.m.delete(key); else await k.files.put(key, new Uint8Array(40));
    assert.equal((await k.approve(f)).to, '/admin/age?e=4', how); assert.equal(f.row().age_status, 'pending'); assert.match((await k.adm('/admin/age?e=4')).text, /画像を開けない/); await k.adm(`/admin/age/${id}`, { do: 'no', reason: '画像が読み取れません' }); assert.equal(f.row().age_status, 'rejected');
  }
});
test('TC-171 生まれた年が違うときの却下の理由を選べて、本人に登録し直しの案内が出る', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'age' }); assert.match((await k.adm('/admin/age')).text, /生まれた年が、登録した年と違います/); await k.adm(`/admin/age/${k.checkId(f)}`, { do: 'no', reason: '生まれた年が、登録した年と違います' }); const t = (await f.req('/start/age')).text; assert.match(t, /生まれた年が、登録した年と違います/); assert.match(t, /登録し直してください/);
});
test('TC-172 通報は、受けたときに運営へ知らせる。続けて届いたらまとめ、送れなければ送り直す。中身は書かない', async () => {
  const k = await mine(), ms: any[] = [], fs: any[] = []; for (let i = 0; i < 4; i++) { ms.push(await k.person('m')); fs.push(await k.person('f')); } const rep = (m: any) => fs[ms.indexOf(m)].req(`/u/${m.id}/report`, { category: 'その他', detail: 'ひみつ' });
  await rep(ms[0]); assert.equal(own(k).length, 1); assert.match(own(k)[0]!.text, /1件/); assert.ok(!/ひみつ|その他/.test(own(k)[0]!.text) && !own(k)[0]!.text.includes(ms[0]!.no)); await rep(ms[1]); await rep(ms[2]); assert.equal(own(k).length, 1); k.tick(LIMITS.ownerNoticeMinutes * 60000); await housekeeping(k.deps()); assert.equal(own(k).length, 2); assert.match(own(k)[1]!.text, /2件/);
  k.over.mailer = { send: async () => { throw new Error('down'); } }; k.tick(H); assert.equal((await rep(ms[3])).status, 200); delete k.over.mailer; k.tick(H); await housekeeping(k.deps()); assert.match(own(k).at(-1)!.text, /新しい通報が1件/); const n = own(k).length; k.tick(H); await housekeeping(k.deps()); assert.equal(own(k).length, n, '同じ通報を2回は知らせない');
});
test('TC-173 通報が続いても、運営への知らせで無料枠を超えない。残りはまとめの知らせに入る', async () => {
  const k = await mine(), f = await k.person('f'), m = await k.person('m'), at = k.clock.t; for (let i = 0; i < 30; i++) { k.e.db.prepare("INSERT INTO reports (id,reporter_id,target_id,target_no,category,created_at) VALUES (?,?,?,?,'その他',?)").run('r' + i, i % 2 ? f.id : null, m.id, m.no, k.clock.t); await housekeeping(k.deps()); k.tick(1200000); }
  const day = own(k).filter((x) => x.text.startsWith('新しい通報')); assert.ok(day.length <= LIMITS.ownerReportsPerDay.other, String(day.length)); assert.ok(LIMITS.mailsPerDay + 14 <= 100); assert.ok(Math.max(...k.q('SELECT owner FROM mail_days').map((r) => r.owner)) <= 10); assert.ok(k.clock.t - at < D); assert.match(own(k).find((x) => x.text.startsWith('待っている'))!.text, /通報: \d+件/);
});
test('TC-174 書類、写真、入金の申込み、返金は、1日2回まとめて知らせる。何もなければ送らない', async () => {
  const k = await mine(), run = async (h: number) => { for (let i = 0; i < h * 6; i++) { await housekeeping(k.deps()); k.tick(600000); } }; await run(24); assert.equal(own(k).length, 0);
  await k.person('f', { upto: 'age' }); const m = await k.person('m'); await m.req('/me/pay', {}); await k.photo(m, false); await run(24); assert.equal(own(k).length, 2); for (const w of ['年齢確認: 1件', '写真: 1件', '入金の申込み: 1件']) assert.ok(own(k)[0]!.text.includes(w), w); assert.ok(!own(k)[0]!.text.includes('通報'));
});
test('TC-175 書類の出し直し: 確認が終わるまで使えず、ほかの会員に見えない。終わると、使えなかった日数を足す', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await k.pay(m); const t0 = m.row().paid_until; await f.req(`/u/${m.id}/report`, { category: 'その他' }); k.tick(5 * D); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'recheck' });
  assert.equal((await f.req(`/u/${m.id}`)).status, 403); assert.equal((await m.req('/search')).to, '/start/age'); assert.match((await m.req('/start/age')).text, /もう一度送ってください/); k.tick(2 * D); await k.adm(`/admin/member/${m.no}`, { do: 'recheck' }); await m.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); k.tick(D); await k.approve(m);
  assert.equal(m.row().paid_until, t0 + 3 * D); assert.equal(m.row().suspended_at, null); assert.equal((await f.req(`/u/${m.id}`)).status, 200); assert.equal(k.q('SELECT period_end FROM payments')[0].period_end, t0 + 3 * D);
});
test('TC-176 書類の出し直しの間に止めても、再開と確認の両方が終わってから使える。日数は重ねて足さない', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); const t0 = m.row().paid_until; await k.adm(`/admin/member/${m.no}`, { do: 'recheck' }); k.tick(D); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); k.tick(D); await k.adm(`/admin/member/${m.no}`, { do: 'resume' }); assert.equal((await m.req('/search')).to, '/start/age'); k.tick(D);
  await m.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); await k.approve(m); assert.equal(m.row().paid_until, t0 + 3 * D); assert.equal((await m.req('/search')).status, 200);
});
