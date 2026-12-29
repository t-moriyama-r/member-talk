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
  assert.deepEqual(k.mails.filter((m) => m.subject === '大切なお知らせ').map((m) => [m.to, m.text]), [[f.email, 'ないしょの本文']]); k.tick(3 * k.DAY); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM outbox').length, 0);
});
test('TC-104 会員ごとの上限: 使いすぎた人だけが止まり、ほかの人は使える。止まっても退会とログアウトはできる', async () => {
  const k = await kit(), a = await k.person('f'), b = await k.person('f'), q = new MemberBudget({ read: 1000, written: 100 }), db = k.deps().db;
  let cost = { read: 100, written: 0 }; k.over.quota = { over: (id) => q.over(db, id, k.clock.t), done: (id) => q.add(db, id, cost, k.clock.t) };
  let ok = 0; for (let i = 0; i < 20; i++) if ((await a.req('/search')).status === 200) ok++; assert.equal(ok, 10); assert.equal((await b.req('/search')).status, 200);
  const q2 = new MemberBudget({ read: 1000, written: 100 }); assert.equal(await q2.over(db, a.id, k.clock.t), true, '別の場所で動いていても、書いた分は効く'); assert.equal(await q2.over(db, b.id, k.clock.t), false);
  k.tick(k.DAY); assert.equal((await a.req('/search')).status, 200); cost = { read: 0, written: 200 }; await a.req('/search'); assert.equal((await a.req('/search')).status, 429);
  assert.equal((await a.req('/me/leave')).status, 200); await a.req('/me/leave', { sure: '1' }); assert.equal(a.row().status, 'left'); assert.equal(k.q('SELECT * FROM member_usage WHERE user_id=?', a.id).length, 0);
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
  await g.req('/start/profile', { nickname: 'g', area: '23区 西部', style: 'まずはメッセージから' }); await g.req('/start/privacy', {}); const send = () => g.req('/start/age', { doc_type: 'パスポート', covered: '1', image: jpeg() }); k.over.fileLevel = 2; assert.equal((await send()).status, 503); k.over.fileLevel = 1; assert.equal((await send()).status, 200);
});
test('TC-107 使用量: 少しずつでも30秒ごとに書く。書けなかった分は失わない', async () => {
  const k = await kit(), b = new Budget(), db = k.deps().db, t = k.clock.t; b.add(5, 0); await b.flush(db, t); b.add(5, 0); await b.flush(db, t + 1000); assert.equal(k.q('SELECT read FROM usage')[0].read, 5); await b.flush(db, t + 31000); assert.equal(k.q('SELECT read FROM usage')[0].read, 10);
  b.add(7, 0); await assert.rejects(b.flush({ prepare: () => ({ bind: () => ({ run: async () => { throw new Error('x'); } }) }) } as any, t + 62000)); await b.flush(db, t + 63000, true); assert.equal(k.q('SELECT read FROM usage')[0].read, 17);
});
test('TC-108 会員かどうかが、待ち時間と応答の番号から分からない(枠が埋まった日も、送信会社が止まった日も)', async () => {
  const k = await kit(), f = await k.person('f'), late: Promise<unknown>[] = []; k.tick(k.DAY); for (let i = 0; i < 60; i++) await takeMail(k.deps(), 'fresh');
  let done = 0; k.over.later = (p) => { late.push(p); }; k.over.mailer = { send: async () => { await new Promise((r) => setTimeout(r, 30)); done++; throw new Error('down'); } };
  const at = (email: string, i: number) => { const b = new FormData(); b.set('email', email); return k.app.request('https://app.test/login', { method: 'POST', body: b, headers: { 'cf-connecting-ip': `198.51.100.${i}` } }); };
  const a = await at(f.email, 1); assert.equal(done, 0, '送り終わるのを待たずに応答する'); const b = await at('none@x.test', 2); await Promise.all(late); assert.equal(done, 1);
  const same = async (r: Response, e: string) => (await r.text()).replace(/name="ticket" value="[^"]+"/, '').replaceAll(e, 'X'); assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(await same(a, f.email), await same(b, 'none@x.test'));
});
test('TC-109 メールの枠: どの順に使っても合計は1日90通まで。お知らせが多い日も、新しい登録の分が残る', async () => {
  for (const order of [['member', 'other', 'news', 'fresh', 'again'], ['other', 'news', 'fresh', 'member'], ['again', 'fresh', 'member', 'other']] as const) {
    const k = await kit(), n: Record<string, number> = {}; for (const o of order) for (let i = 0; i < 120; i++) if (await takeMail(k.deps(), o)) n[o] = (n[o] ?? 0) + 1;
    assert.equal(Object.values(n).reduce((a, b) => a + b, 0), LIMITS.mailsPerDay, order.join()); if (order[0] === 'other') assert.equal(n.fresh, LIMITS.newCodesKept);
  }
});
test('TC-110 ほかの人が頼み続けても、前にログインした端末からは入れる。ほかの会員の1通目も残る', async () => {
  const k = await kit(), people: Awaited<ReturnType<typeof k.person>>[] = []; for (let i = 0; i < 7; i++) people.push(await k.person('f')); k.tick(k.DAY); k.mails.length = 0; let mark: string | undefined; k.over.session = { ...k.deps().session, known: () => mark };
  let ip = 0; const at = (email: string) => { const b = new FormData(); b.set('email', email); return k.app.request('https://app.test/login', { method: 'POST', body: b, headers: { 'cf-connecting-ip': `198.51.100.${++ip}` } }); };
  for (let i = 0; i < 60; i++) { await takeMail(k.deps(), 'fresh'); await takeMail(k.deps(), 'other'); } for (const p of people.slice(0, 6)) for (let i = 0; i < 42; i++) await at(p.email);
  const got = () => k.mails.filter((x) => x.to === people[0]!.email).length; assert.equal(got(), LIMITS.netsPerDay + LIMITS.againPerMember, '1人あての数に上限がある'); assert.equal((await at(people[0]!.email)).status, 200); assert.equal(got(), LIMITS.netsPerDay + LIMITS.againPerMember, '応答は同じで、送らない'); mark = await k.keys.hash('device', await k.keys.hash('email', people[0]!.email)); assert.equal((await at(people[0]!.email)).status, 200); assert.equal(k.mails.at(-1)!.to, people[0]!.email);
  const n1 = k.mails.length; await at(people[1]!.email); assert.equal(k.mails.length, n1, 'ほかの人の印では送らない'); mark = undefined; await at(people[6]!.email); assert.equal(k.mails.at(-1)!.to, people[6]!.email);
  await at(people[6]!.email); assert.equal(k.mails.filter((x) => x.to === people[6]!.email).length, 2, '先にほかの人が頼んでいても、別の回線の本人にも届く');
});
test('TC-111 新着のお知らせ: 届かない人が1人いても、ほかの人には届く。手続きのお知らせは、送信会社が半日止まっても失われない', async () => {
  const k = await kit(), w = [await k.person('f'), await k.person('f'), await k.person('f')], m = await k.person('m'); for (const f of w) await m.req(`/u/${f.id}/like`, {}); k.tick(k.DAY); k.mails.length = 0;
  k.over.mailer = { send: async (x) => { if (x.to === w[0]!.email) throw new Error('x'); k.mails.push(x); } }; for (let i = 0; i < 3; i++) { await housekeeping(k.deps()); k.tick(600000); } assert.deepEqual(k.mails.map((x) => x.to).sort(), [w[1]!.email, w[2]!.email].sort());
  k.over.mailer = { send: async () => { throw new Error('down'); } }; await notifyMail(k.deps(), (await userById(k.deps(), m.id))!, '大切なお知らせ', 'a'); for (let i = 0; i < 72; i++) { await housekeeping(k.deps()); k.tick(600000); }
  k.over.mailer = { send: async (x) => { k.mails.push(x); } }; for (let i = 0; i < 144; i++) { await housekeeping(k.deps()); k.tick(600000); } assert.equal(k.mails.filter((x) => x.subject === '大切なお知らせ').length, 1);
});
test('TC-112 知らせる途中で失敗しても、済んだ手続きは済んだままにする。退会は、照合用の値がどんな形でもできる', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const id = k.q('SELECT id FROM payments')[0].id, db = k.deps().db;
  k.over.db = { prepare: (q: string) => { if (/mail_days/.test(q)) throw new Error('D1'); return db.prepare(q); }, batch: (l: any) => db.batch(l) } as any; assert.equal((await k.adm(`/admin/payments/${id}/confirm`, { amount: '10000', day: '2027-02-10' })).status, 303); assert.equal(k.q("SELECT * FROM audit_log WHERE action LIKE '入金%'").length, 1);
  delete k.over.db; const odd = '_'.repeat(43); k.e.db.prepare('UPDATE users SET email_hash=? WHERE id=?').run(odd, m.id); k.e.db.prepare('INSERT INTO rate_limits VALUES (?,1,9e15)').run('mail:ip:' + odd); await m.req('/me/leave', { sure: '1' }); assert.equal(m.row().status, 'left'); assert.ok(!JSON.stringify(k.q('SELECT k FROM rate_limits')).includes(odd));
});
test('TC-113 公開版の入口で、会員ごとの上限、画像の置き場所の数え方、置き場所の上限が効いている', async () => {
  const k = await kit(), { default: w } = await import('../src/worker.ts'), { Keys } = await import('../src/crypto.ts'), db = k.deps().db, wait: Promise<unknown>[] = [], day = new Date().toISOString().slice(0, 10);
  const env = { DB: db, FILES: { put: async () => {}, get: async () => null, delete: async () => {} }, ...readyEnv } as any, keys = await Keys.from(readyEnv.APP_SECRET), a = await k.person('f'), b = await k.person('f');
  for (const p of [a, b]) k.e.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(await keys.hash('session', 'tok-' + p.id), p.id, Date.now() + 1e9);
  const go = (p: typeof a, path: string, body?: FormData) => w.fetch!(new Request('https://app.test' + path, { headers: { cookie: '__Host-s=tok-' + p.id, 'cf-connecting-ip': '203.0.113.9', 'sec-fetch-site': 'same-origin' }, ...(body && { method: 'POST', body }) }) as any, env, { waitUntil: (x: any) => wait.push(x) } as any) as Promise<Response>;
  k.e.db.prepare('INSERT INTO member_usage VALUES (?,?,?,0)').run(a.id, day, LIMITS.memberRowsPerDay.read - 1); assert.equal((await go(a, '/search')).status, 200); assert.equal((await go(a, '/search')).status, 429); assert.equal((await go(b, '/search')).status, 200);
  const photo = () => { const f = new FormData(); f.set('level', '3'); f.set('clear', jpeg()); f.set('blur', jpeg()); return f; }; assert.equal((await go(b, '/me/photo', photo())).status, 200); await Promise.all(wait); assert.equal(k.q('SELECT f_put FROM usage')[0].f_put, 1);
  assert.ok(LIMITS.memberRowsPerDay.read * 20 <= 4_500_000 && LIMITS.memberRowsPerDay.written * 20 <= 90_000, '20人が使い切っても、全体は止まらない');
});
