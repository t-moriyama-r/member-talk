import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { defaultConfig, LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { missingSettings } from '../src/ready.ts';
import { kit, readyEnv } from './kit.ts';

// 仕様に書いてあるのに、確かめるテストがなかった決まり
const D = 86400000;

test('TC-180 公開前の検査: ない日付、先の日付、当日の警察への届出を断る', () => {
  const now = Date.parse('2027-03-10T03:00:00Z'), full = JSON.parse(readyEnv.CONFIG_JSON), n = (done: any) => missingSettings(readyEnv, { ...defaultConfig, ...full, bank: { ...defaultConfig.bank, ...full.bank }, done: { ...full.done, ...done } }, now).length;
  assert.equal(n({}), 0); for (const v of ['2027-02-30', '2027-13-01', '2027-3-1', '2027-03-11', '2099-01-01', '']) for (const k of ['policeFiling', 'telecomFiling', 'legalReview']) assert.equal(n({ [k]: v }), 1, k + v);
  assert.equal(n({ policeFiling: '2027-03-10' }), 1, '届出は、始める前日まで'); assert.equal(n({ policeFiling: '2027-03-09', telecomFiling: '2027-03-10' }), 0);
});
test('TC-181 見送った相手からのいいねは、数にも、お知らせにも入らない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await m.req(`/u/${f.id}/like`, {}); assert.match((await f.req('/search')).text, /class="badge"|<i>1<\/i>|>1</); const before = (await f.req('/search')).text.match(/<nav[\s\S]*?<\/nav>/)![0]; await f.req(`/u/${m.id}/pass`, {}); const after = (await f.req('/search')).text.match(/<nav[\s\S]*?<\/nav>/)![0]; assert.notEqual(before, after); assert.ok(!(await f.req('/likes')).text.includes(m.id));
  k.tick(D); k.mails.length = 0; await housekeeping(k.deps()); assert.equal(k.mails.filter((x) => x.to === f.email).length, 0);
});
test('TC-182 会話のない通報を開いたことも、記録に残る', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`); assert.equal(k.q("SELECT target FROM audit_log WHERE action='通報を開いた'")[0].target, m.no);
});
test('TC-183 メッセージを機械で判定することには、規約とは別に同意してもらう。最初は外れている', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'basic' }), t = (await p.req('/start/basic')).text; assert.match(t, /name="scan"/); assert.ok(!/type="checkbox"[^>]*checked/.test(t)); const v = { gender: '女性', birth_year: '1990', adult: '1', married: '1', terms: '1' }; assert.equal((await p.req('/start/basic', v)).status, 400); assert.equal(p.row().gender, null); assert.equal((await p.req('/start/basic', { ...v, scan: '1' })).status, 303);
});
test('TC-184 会員数: 止めているうちは出ない。出すときは、年齢確認を終えた実際の人数だけ', async () => {
  const k = await kit(), on = async () => (await (await k.person('f', { upto: 'basic' }) && k.adm('/'))).text; await k.person('f'); await k.person('f', { upto: 'age' }); await k.person('m', { upto: 'approved' }); await housekeeping(k.deps()); assert.ok(!(await on()).includes('いまの会員数')); k.e.db.exec("UPDATE settings SET v='1' WHERE k='show_counts'"); assert.match(await on(), /女性1人、男性0人/);
});
test('TC-185 検索は、最近ログインした順に並ぶ。ログインの時刻、足あと、既読は、相手に見せない', async () => {
  const k = await kit(), m = await k.person('m'), a = await k.person('f', { nickname: 'さき' }), b = await k.person('f', { nickname: 'あと' }); k.tick(3 * D); await a.req('/search'); const t = (await m.req('/search')).text; assert.ok(t.indexOf(a.id) < t.indexOf(b.id)); await m.req(`/u/${a.id}`); assert.ok(!(await a.req('/me')).text.includes('足あと')); assert.deepEqual(k.q("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%visit%' OR name LIKE '%foot%')"), []);
  const id = await k.match(a, m); await a.req(`/talk/${id}`, { text: 'a' }); await k.pay(m); await m.req(`/talk/${id}`); assert.ok(!(await a.req(`/talk/${id}`)).text.includes('既読'));
});
test('TC-186 「知人に見せない」は10件まで。1日に10回まで', async () => {
  const k = await kit(), f = await k.person('f'); for (let i = 0; i < 12; i++) await f.req('/me/contacts', { email: `x${i}@example.test` }); assert.equal(k.q('SELECT * FROM hidden_contacts').length, LIMITS.hiddenContacts); assert.ok(!JSON.stringify(k.q('SELECT * FROM hidden_contacts')).includes('x1@example'));
});
test('TC-187 プロフィールに連絡先やURLを書けない。メッセージでは送れる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); for (const about of ['LINE:abc', 'https://example.com', '090-1234-5678', 'abc@example.com']) assert.equal((await f.req('/me/edit', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから', about })).status, 400, about); await f.req(`/talk/${id}`, { text: 'LINE:abc' }); assert.equal(k.q('SELECT * FROM messages').length, 1);
});
test('TC-188 IPアドレスと、確認コードの中身は、どの表にもそのまま残らない', async () => {
  const k = await kit(), b = new FormData(); b.set('email', 'zz@example.test'); await k.app.request('https://app.test/login', { method: 'POST', body: b, headers: { 'cf-connecting-ip': '203.0.113.77' } }); const code = k.codeOf('zz@example.test');
  for (const { name } of k.q("SELECT name FROM sqlite_master WHERE type='table'")) { const s = JSON.stringify(k.q(`SELECT * FROM ${name}`)); for (const x of ['203.0.113', 'zz@example', `"${code}"`]) assert.ok(!s.includes(x), `${name}: ${x}`); }
});
test('TC-189 規約などの文面が、実際の作りと合う。書いてある日数は、設定の値から出る', async () => {
  const k = await kit(), get = async (p: string) => (await k.adm(p)).text, pr = await get('/privacy'), te = await get('/terms'), sa = await get('/safety'), la = await get('/law');
  for (const w of ['Cloudflare, Inc.', 'Plus Five Five, Inc.', 'アメリカ', `解決から${LIMITS.evidenceDays}日`, `受け取ってから${LIMITS.refundKeepDays}日`, '操作の記録', '180日', '30日間', '記録から8年', '画面からはすぐに消えます']) assert.ok(pr.includes(w), w); assert.ok(!pr.includes('二人とも同意した会話'));
  for (const w of ['性別も書類で確認', '次の1回分まで', '使えなかった日数を期間に足します', '故意または重大な過失']) assert.ok(te.includes(w), w); assert.ok(!te.includes('一切の責任')); assert.match(sa, /性別も書類で確認/); for (const w of ['申込みの取り消し', '動作環境', '自動更新', '返金']) assert.ok(la.includes(w), w);
  const m = await k.person('m'), pay = (await m.req('/me/pay')).text; for (const w of ['30日間', '10,000円', '取り消し', '返金', '始まる日', '支払い方法']) assert.ok(pay.includes(w), w); k.over.config = { ...k.deps().config, talkUse: '使いやすさの改善' }; assert.match(await get('/privacy'), /二人とも同意した会話[\s\S]*使いやすさの改善/);
});
test('TC-190 すべてのテストが、決まりとの対応表に載っている', () => {
  const listed = new Set<number>(); for (const cell of readFileSync('docs/acceptance.md', 'utf8').match(/TC-[\d、〜]+/g) ?? []) for (const x of cell.slice(3).split('、')) { const [a, b = a] = x.split('〜').map(Number); for (let i = a!; i <= b!; i++) listed.add(i); }
  const all = readdirSync('test').filter((f) => f.endsWith('.test.ts')).flatMap((f) => [...readFileSync(`test/${f}`, 'utf8').matchAll(/^test\('TC-(\d+)/gm)].map((m) => Number(m[1]))); assert.ok(all.length > 100); assert.deepEqual(all.filter((n) => !listed.has(n)), []);
});
