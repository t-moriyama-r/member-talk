import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { evidence } from '../src/store.ts';
import { jpeg, kit, readyEnv } from './kit.ts';

// 別の担当の点検で見つかった穴と、壊してもどのテストも落ちなかった行
const use = { ...defaultConfig, talkUse: '使いやすさの改善' };
const talks = (k: Awaited<ReturnType<typeof kit>>) => k.q('SELECT * FROM messages').length;
const broken = (k: Awaited<ReturnType<typeof kit>>) => { k.over.files = { put: (a, b, c) => k.files.put(a, b, c), get: (a) => k.files.get(a), delete: async () => { throw new Error('KV'); } }; };

test('TC-140 画像の置き場所が不調でも、退会、強制退会、審査、定期処理は終わる。消せなかった画像は、直ったあとに消える', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('f'), a = await k.person('m', { upto: 'age' }), late = await k.person('f', { upto: 'age' }); for (const p of [f, m, g]) await k.photo(p); await f.req(`/u/${m.id}/report`, { category: 'その他' }); const id = await k.match(g, f).catch(() => ''); assert.ok(id !== undefined); broken(k);
  const rid = k.q('SELECT id FROM reports')[0].id; assert.equal((await k.adm(`/admin/reports/${rid}`, { do: 'ban' })).status, 303); assert.equal(m.row().status, 'left'); assert.equal((await g.req('/me/leave', { sure: '1' })).status, 200); assert.equal(g.row().status, 'left');
  await k.adm(`/admin/age/${k.checkId(a)}`, { do: 'no', reason: '画像が読み取れません' }); assert.equal(a.row().age_status, 'rejected'); assert.equal((await f.req('/me/photo/delete', {})).status, 303);
  k.tick(73 * 3600000); await housekeeping(k.deps()); assert.equal(late.row().age_status, 'none'); k.tick(8 * k.DAY); await housekeeping(k.deps()); assert.equal(m.row(), undefined, '置き場所が不調でも、7日で消える');
  assert.ok(k.files.m.size); delete k.over.files; await housekeeping(k.deps()); assert.equal(k.files.m.size, 0); assert.equal(k.q('SELECT * FROM file_drafts').length, 0);
});
test('TC-141 通報の処置が途中で失敗したら、通報は開いたまま残り、もう一度押せる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); const rid = k.q('SELECT id FROM reports')[0].id, db = k.deps().db;
  k.over.db = { prepare: (q: string) => { if (/status='left', left_at/.test(q)) throw new Error('D1'); return db.prepare(q); }, batch: (l: any) => db.batch(l) } as any; await k.adm(`/admin/reports/${rid}`, { do: 'ban' }); assert.equal(k.q('SELECT status FROM reports')[0].status, 'open');
  delete k.over.db; await k.adm(`/admin/reports/${rid}`, { do: 'ban' }); assert.equal(m.row().status, 'left'); assert.equal(k.q('SELECT status FROM reports')[0].status, 'closed'); assert.equal(k.q("SELECT * FROM audit_log WHERE action LIKE '通報を処理%'").length, 1);
});
test('TC-142 写真を送っている間に退会したら、写真は残らない', async () => {
  const k = await kit(), f = await k.person('f'); k.over.files = { get: (a) => k.files.get(a), delete: (a) => k.files.delete(a), put: async (a, b, c) => { await k.files.put(a, b, c); k.e.db.prepare("UPDATE users SET status='left' WHERE id=?").run(f.id); } };
  await f.req('/me/photo', { level: '3', clear: jpeg(), blur: jpeg(200) }); assert.equal(k.q('SELECT * FROM photos').length, 0); assert.equal(k.files.m.size, 0);
});
test('TC-143 会話の同意は、同意したときの目的だけに効く。利用停止中でも取り消せて、残していた会話はその場で消える', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); k.over.config = use; await f.req(`/talk/${id}`, { text: 'a' }); for (const p of [f, m]) await p.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); await f.req(`/talk/${id}/end`, {}); k.tick(8 * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 1);
  k.over.config = { ...use, talkUse: '別の目的' }; assert.ok(!/name="talk_ok"[^>]*checked/.test((await f.req('/me/privacy')).text), '目的が変わったら外れる'); k.over.config = use; assert.match((await f.req('/me/privacy')).text, /name="talk_ok"[^>]*checked/);
  await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); assert.match((await m.req('/start/status')).text, /同意を見直す/); assert.equal((await m.req('/me/privacy')).status, 200); await m.req('/me/privacy', {}); assert.equal(talks(k), 0, '次の処理を待たない');
  const g = await k.person('f'), n = await k.person('m'), i2 = await k.match(g, n); await g.req(`/talk/${i2}`, { text: 'a' }); for (const p of [g, n]) await p.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); await g.req(`/talk/${i2}/end`, {}); k.tick(8 * k.DAY); k.over.config = { ...use, talkUse: '別の目的' }; await housekeeping(k.deps()); assert.equal(talks(k), 0, '別の目的では残さない');
});
test('TC-144 残した会話から、ブロックや通報をたどって相手を知ることはできない。通報された会話は残さない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('f'), h = await k.person('f'), ids = [await k.match(f, m), await k.match(g, m), await k.match(h, m)]; k.over.config = use; for (const [p, id] of [[f, ids[0]], [g, ids[1]], [h, ids[2]]] as const) { await p.req(`/talk/${id}`, { text: 'a' }); await p.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); } await m.req('/me/privacy', { talk_ok: k.deps().config.talkUse });
  await f.req(`/u/${m.id}/block`, {}); await f.req(`/u/${m.id}/report`, { category: 'その他', attach: '0' }); await g.req(`/u/${m.id}/report`, { category: 'その他', attach: '20' }); await m.req('/me/leave', { sure: '1' }); k.tick(8 * k.DAY); await housekeeping(k.deps());
  assert.deepEqual(k.q('SELECT id FROM matches').map((x) => x.id), [ids[2]], 'ブロックした会話と、通報した会話は残さない'); assert.equal(k.q('SELECT to_id FROM blocks')[0].to_id, null); assert.ok(k.q('SELECT target_id FROM reports').every((r) => r.target_id === null)); assert.match((await f.req('/me/blocks')).text, /会員/);
});
test('TC-145 登録し直した人との会話も、前の登録をブロックすると終わる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await k.match(f, m); await m.req('/me/leave', { sure: '1' }); const n = await k.login(m.email); k.e.db.prepare("UPDATE users SET gender='m', birth_year=1988, privacy_at=1, age_status='approved', admitted_at=1 WHERE id=?").run(n.id); k.e.db.prepare("INSERT INTO profiles (user_id,nickname,area,style) VALUES (?,'もどった人','23区 西部','まずはメッセージから')").run(n.id);
  const id = await k.match(f, n); await f.req(`/u/${m.id}/block`, {}); assert.ok(k.q('SELECT ended_at FROM matches WHERE id=?', id)[0].ended_at);
});
test('TC-146 「知人に見せない」は続いている会話には効かず、登録しているのがだれかを知る手がかりにならない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); const before = (await f.req('/talk')).text; await f.req('/me/contacts', { email: m.email }); assert.equal((await f.req('/talk')).text, before); assert.equal((await m.req(`/talk/${id}`)).status, 200); await f.req(`/talk/${id}/end`, {}); assert.equal((await m.req(`/u/${f.id}`)).status, 403, '会話が終われば見えない'); assert.match((await m.req('/talk')).text, /終わった会話/);
});
test('TC-147 新着: ちょうど30件でも未読の印が消える。別の端末で読んだあとでも、もう一方の端末に届く', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); for (let i = 0; i < 30; i++) { k.tick(1000); await m.req(`/talk/${id}`, { text: `t${i}` }); }
  const r = await f.req(`/talk/${id}/new?after=0`), last = [...r.text.matchAll(/data-seq="(\d+)"/g)].at(-1)![1]!; assert.equal(r.headers.get('x-more'), '1'); assert.equal((await f.req(`/talk/${id}/new?after=${last}`)).status, 204); const x = k.q('SELECT * FROM matches')[0]; assert.equal(x.a_id === f.id ? x.a_read_at : x.b_read_at, x.last_at);
  k.tick(1000); await m.req(`/talk/${id}`, { text: 'あとから' }); await f.req(`/talk/${id}`); assert.match((await f.req(`/talk/${id}/new?after=${last}`)).text, /あとから/);
});
test('TC-148 会話を終えると、写真の許可は消え、相手は「さがす」に出なくなる。許可していても、確認前の写真は見えない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.photo(f); await f.req(`/talk/${id}/photo`, { show: 'on' }); assert.equal((await m.req(`/photo/${f.id}`)).status, 200); k.e.db.exec("UPDATE photos SET status='pending'"); assert.equal((await m.req(`/photo/${f.id}`)).status, 404); k.e.db.exec("UPDATE photos SET status='approved'");
  await f.req(`/talk/${id}/end`, {}); assert.equal(k.q('SELECT * FROM photo_grants').length, 0); assert.ok(!(await f.req('/search')).text.includes(m.id)); assert.ok((await k.person('f')).id && (await (await k.person('f')).req('/search')).text.includes(m.id));
});
test('TC-149 退会すると、自己紹介と、自分がしたブロックは、すぐに消える', async () => {
  const k = await kit(), f = await k.person('f', { about: 'ひみつの自己紹介' }), m = await k.person('m'); await f.req(`/u/${m.id}/block`, {}); await f.req('/me/leave', { sure: '1' }); assert.ok(!JSON.stringify(k.q('SELECT * FROM profiles')).includes('ひみつ')); assert.equal(k.q('SELECT * FROM blocks').length, 0);
});
test('TC-150 通報に写す会話に、ほかの会話は混ざらない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), o = await k.person('m'), a = await k.match(f, m), b = await k.match(f, o); await f.req(`/talk/${a}`, { text: 'a' }); await f.req(`/talk/${b}`, { text: 'b' }); await f.req(`/talk/${a}`, { text: 'c' });
  const other = k.q('SELECT seq FROM messages WHERE match_id=?', b)[0].seq, e = await evidence(k.deps(), f.id, a, 200, other); assert.equal(e.list.length, 2); for (const x of e.list) await k.keys.open('msg:' + a, x.body);
});
test('TC-151 新着のお知らせは、いま見えない人からのいいねやメッセージでは送らない', async () => {
  for (const [name, hide] of [['停止', (k: any, f: any, m: any) => k.adm(`/admin/member/${m.no}`, { do: 'suspend' })], ['ブロック', (k: any, f: any, m: any) => { k.e.db.prepare("INSERT INTO blocks (id,from_id,to_hash,label,at) SELECT 'x',?,email_hash,'a',1 FROM users WHERE id=?").run(f.id, m.id); }]] as const) for (const talk of [false, true]) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'); if (talk) { const id = await k.match(f, m); await k.pay(m); await m.req(`/talk/${id}`, { text: 'a' }); } else await m.req(`/u/${f.id}/like`, {}); k.tick(k.DAY); await hide(k, f, m); k.mails.length = 0; await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.to === f.email).length, 0, name + talk);
  }
});
test('TC-152 公開版: 確認コードは応答を返したあとに送る。使用量が95%を超えたら、定期処理も止める', async () => {
  const k = await kit(), { default: w } = await import('../src/worker.ts'), db = k.deps().db, wait: Promise<unknown>[] = [], day = new Date().toISOString().slice(0, 10), real = globalThis.fetch; let sent = 0, open = () => {}; const gate = new Promise<void>((r) => { open = r; });
  const env = { DB: db, FILES: { put: async () => {}, get: async () => null, delete: async () => {} }, ...readyEnv } as any, ctx = { waitUntil: (p: Promise<unknown>) => { wait.push(p); }, passThroughOnException: () => {} } as any;
  globalThis.fetch = (async (u: any) => { if (String(u).includes('turnstile')) return Response.json({ success: true, hostname: 'app.test', action: 'login' }); await gate; sent++; return Response.json({}); }) as any;
  try {
    const b = new FormData(); b.set('email', 'a@example.test'); b.set('cf-turnstile-response', 'x'); const r = await w.fetch!(new Request('https://app.test/login', { method: 'POST', body: b, headers: { origin: 'https://app.test', 'cf-connecting-ip': '192.0.2.1' } }) as any, env, ctx); assert.equal(r.status, 200); assert.equal(sent, 0, '送り終わるのを待たない'); open(); await Promise.all(wait); assert.equal(sent, 1);
  } finally { globalThis.fetch = real; }
  k.e.db.prepare('INSERT INTO usage (day,read) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET read=excluded.read').run(day, 4_400_000); k.e.db.exec("INSERT INTO sessions SELECT 'old',id,1 FROM users LIMIT 1"); const f = await k.person('f'); k.e.db.prepare("INSERT INTO sessions VALUES ('old2',?,1)").run(f.id);
  const w2 = (await import('../src/worker.ts?again' as string)) as typeof import('../src/worker.ts'); await w2.default.scheduled!({} as any, env); assert.equal(k.q("SELECT * FROM sessions WHERE token_hash='old2'").length, 1);
});
test('TC-153 会員が退会していても、入金の記録だけで動く。期間の付け先がないので、利用中にはならない', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); const id = k.q('SELECT id FROM payments')[0].id; await m.req('/me/leave', { sure: '1' }); await k.adm(`/admin/payments/${id}/confirm`, { amount: '10000', day: '2027-02-10' }); assert.equal(m.row().paid_until, null);
});
