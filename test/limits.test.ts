import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Budget, Burst, fileLevelOf, MemberBudget, meterFiles } from '../src/budget.ts';
import { LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { notifyMail, takeMail, userById } from '../src/store.ts';
import { netOf } from '../src/util.ts';
import { jpeg, kit, readyEnv } from './kit.ts';

test('TC-100 メールの枠: 新しい登録がどれだけ来ても、年齢確認を終えた会員のコードは届く。応答は同じ', async () => {
  const k = await kit(), f = await k.person('f'), half = await k.person('f', { upto: 'profile' }), at = (email: string, i: number) => { const b = new FormData(); b.set('email', email); return k.app.request('https://app.test/login', { method: 'POST', body: b, headers: { 'cf-connecting-ip': `198.51.100.${i}` } }); };
  k.tick(k.DAY); k.mails.length = 0; for (let i = 0; i < 60; i++) await at(`a${i}@x.test`, i);
  assert.equal(k.mails.length, LIMITS.newCodesPerDay);
  const other = await at('b@x.test', 200), before = k.mails.length; assert.equal(k.mails.length, before);
  const me = await at(f.email, 201); assert.equal(k.mails.at(-1)!.to, f.email);
  const same = async (r: Response, e: string) => (await r.text()).replace(/name="ticket" value="[^"]+"/, '').replaceAll(e, 'X'); assert.equal(await same(me, f.email), await same(other, 'b@x.test'));
  await at(half.email, 202); assert.equal(k.mails.at(-1)!.to, f.email, '登録の途中の人は、新しい登録の枠を使う');
});
test('TC-101 メールの枠: お知らせを使い切っても、会員のコードの分が残る。日付が変わると戻る', async () => {
  const k = await kit(), d = k.deps(); let news = 0, other = 0, fresh = 0, member = 0;
  for (let i = 0; i < 120; i++) { if (await takeMail(d, 'news')) news++; if (await takeMail(d, 'other')) other++; if (await takeMail(d, 'fresh')) fresh++; }
  assert.equal(news + other + fresh, LIMITS.mailsPerDay - LIMITS.mailsForMembers); assert.ok(news <= LIMITS.newsPerDay && fresh <= LIMITS.newCodesPerDay);
  for (let i = 0; i < 120; i++) if (await takeMail(d, 'member')) member++; assert.equal(member, LIMITS.mailsForMembers);
  assert.equal(await takeMail(d, 'owner'), true); k.tick(k.DAY); assert.equal(await takeMail(k.deps(), 'news'), true);
});
test('TC-102 確認コードは画面ごと: ほかの人が同じアドレスで頼んでも、本人に届いたコードが使える。ほかの画面のコードは使えない', async () => {
  const k = await kit(), email = 'a@example.test', p = new k.Person(email), x = new k.Person(email);
  await p.req('/login', { email }); const code = k.codeOf(email), ticket = k.tickets[email]!; k.tick(31000);
  await x.req('/login', { email }); const code2 = k.codeOf(email), ticket2 = k.tickets[email]!; assert.notEqual(ticket, ticket2);
  if (code !== code2) assert.equal((await x.req('/login/verify', { email, code, ticket: ticket2 })).status, 400);
  assert.equal((await p.req('/login/verify', { email, code, ticket })).status, 303); assert.equal(k.q('SELECT * FROM login_codes').length, 0, '入れたら、残りのコードも使えなくなる');
});
test('TC-103 送れなかったお知らせは控えに残り、次の定期処理で1回だけ届く。届かない人がいても、ほかの人の分は止まらない', async () => {
  const k = await kit(), f = await k.person('f'), g = await k.person('f'), send = { send: async (m: any) => { if (m.to === g.email) throw new Error('x'); k.mails.push(m); } };
  k.over.mailer = { send: async () => { throw new Error('down'); } }; for (const p of [g, f]) await notifyMail(k.deps(), (await userById(k.deps(), p.id))!, '大切なお知らせ', 'ないしょの本文');
  assert.equal(k.q('SELECT * FROM outbox').length, 2); assert.ok(!JSON.stringify(k.q('SELECT * FROM outbox')).includes('ないしょ'));
  k.over.mailer = send; k.mails.length = 0; for (let i = 0; i < 5; i++) { await housekeeping(k.deps()); k.tick(600000); }
  assert.deepEqual(k.mails.filter((m) => m.subject === '大切なお知らせ').map((m) => [m.to, m.text]), [[f.email, 'ないしょの本文']]); assert.equal(k.q('SELECT * FROM outbox').length, 0);
});
test('TC-104 会員ごとの上限: 使いすぎた人だけが止まり、ほかの人は使える。止まっても退会とログアウトはできる', async () => {
  const k = await kit(), a = await k.person('f'), b = await k.person('f'), q = new MemberBudget({ read: 1000, written: 100 }), db = k.deps().db;
  let cost = { read: 100, written: 0 }; k.over.quota = { over: (id) => q.over(db, id, k.clock.t), done: (id) => q.add(db, id, cost, k.clock.t) };
  let ok = 0; for (let i = 0; i < 20; i++) if ((await a.req('/search')).status === 200) ok++; assert.equal(ok, 10); assert.equal((await b.req('/search')).status, 200);
  const q2 = new MemberBudget({ read: 1000, written: 100 }); assert.equal(await q2.over(db, a.id, k.clock.t), true, '別の場所で動いていても、書いた分は効く'); assert.equal(await q2.over(db, b.id, k.clock.t), false);
  k.tick(k.DAY); assert.equal((await a.req('/search')).status, 200); cost = { read: 0, written: 200 }; await a.req('/search'); assert.equal((await a.req('/search')).status, 429);
  assert.equal((await a.req('/me/leave')).status, 200); await a.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT * FROM member_usage WHERE user_id=?', a.id).length, 0);
});
test('TC-105 操作の回数: Cookieの中身を変え続けても、同じ回線の上限で止まる。管理画面は続けて審査できる', async () => {
  const b = new Burst(); let n = 0; for (let i = 0; i < 1000; i++) if (b.ok('ip:1', 1000, 600) && b.ok(`1:${i}`, 1000)) n++; assert.equal(n, 600);
  const k = await kit(), { default: w } = await import('../src/worker.ts'), kv = { put: async () => {}, get: async () => null, delete: async () => {} }, env = { DB: k.deps().db, FILES: kv, ...readyEnv } as any;
  const go = async (path: string, i: number, ip: string) => (await w.fetch!(new Request('https://app.test' + path, { headers: { cookie: `x=${i}`, 'cf-connecting-ip': ip } }) as any, env, { waitUntil: () => {} } as any)).status;
  const count = async (path: string, ip: string, same: boolean) => { let ok = 0; for (let i = 0; i < 650; i++) if ((await go(path, same ? 0 : i, ip)) !== 429) ok++; return ok; };
  assert.equal(await count('/up', '203.0.113.1', false), 600); assert.equal(await count('/up', '203.0.113.2', true), 60); assert.equal(await count('/admin/age', '203.0.113.3', true), 600);
  assert.equal(netOf('2001:db8:1:2::9'), netOf('2001:db8:1:2:ffff::1')); assert.notEqual(netOf('2001:db8:1:2::9'), netOf('2001:db8:1:3::9'));
});
test('TC-106 画像の置き場所: 使った回数を数える。80%で写真を、95%で書類の受け付けも止め、会話などは止めない', async () => {
  assert.equal(fileLevelOf({ f_read: 0, f_put: 700, f_del: 0 }), 0); assert.equal(fileLevelOf({ f_read: 0, f_put: 720, f_del: 0 }), 1); assert.equal(fileLevelOf({ f_read: 0, f_put: 0, f_del: 855 }), 2);
  const k = await kit(), b = new Budget(), db = k.deps().db, files = meterFiles(k.files, b.addFiles); await files.put('a', new Uint8Array(1)); await files.get('a'); await files.delete(['a', 'b']); await b.flush(db, k.clock.t);
  const u = k.q('SELECT * FROM usage')[0]; assert.deepEqual([u.f_put, u.f_read, u.f_del], [1, 1, 2]);
  const f = await k.person('f'), g = await k.person('f', { upto: 'profile' }); k.over.fileLevel = 1; assert.equal((await f.req('/me/photo', { level: '3', clear: jpeg(), blur: jpeg() })).status, 503); assert.equal((await f.req('/search')).status, 200);
  await g.req('/start/profile', { nickname: 'g', area: '23区 西部', style: 'まずはメッセージから' }); const send = () => g.req('/start/age', { doc_type: 'パスポート', covered: '1', image: jpeg() }); k.over.fileLevel = 2; assert.equal((await send()).status, 503); k.over.fileLevel = 1; assert.equal((await send()).status, 200);
});
test('TC-107 使用量: 少しずつでも30秒ごとに書く。書けなかった分は失わない', async () => {
  const k = await kit(), b = new Budget(), db = k.deps().db, t = k.clock.t; b.add(5, 0); await b.flush(db, t); b.add(5, 0); await b.flush(db, t + 1000); assert.equal(k.q('SELECT read FROM usage')[0].read, 5); await b.flush(db, t + 31000); assert.equal(k.q('SELECT read FROM usage')[0].read, 10);
  b.add(7, 0); await assert.rejects(b.flush({ prepare: () => ({ bind: () => ({ run: async () => { throw new Error('x'); } }) }) } as any, t + 62000)); await b.flush(db, t + 63000, true); assert.equal(k.q('SELECT read FROM usage')[0].read, 17);
});
