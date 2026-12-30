import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { countTalks } from '../src/stats.ts';
import { kit, type Kit } from './kit.ts';

type P = Awaited<ReturnType<Kit['person']>>;
const sums = (k: Kit) => Object.fromEntries(k.q('SELECT k,n FROM talk_stats').map((r) => [r.k, r.n]));
const agree = async (...ps: P[]) => { for (const p of ps) await p.req('/me/privacy', { talk_ok: '1' }); };
const run = async (k: Kit) => { for (let i = 0; i < 6; i++) await housekeeping(k.deps()); };

test('TC-234 会話のデータを使うことへの同意は任意。登録の途中でも最初は外れていて、使い方と、しないことを示す', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'profile' }); await f.req('/start/profile', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから', topics: ['雑談'] });
  const t = (await f.req('/start/privacy')).text; assert.match(t, /name="talk_ok"/); assert.ok(!/name="talk_ok"[^>]*checked/.test(t)); for (const w of [defaultConfig.talkUse, '同意しなくても', 'AIの学習', '本文を読むことはありません', `${LIMITS.keptTalkDays}日`, 'いつでも外せます', '同意する前に送った分も含みます']) assert.ok(t.includes(w), w);
  const bad = await f.req('/start/privacy', { emails: 'こわれた', talk_ok: '1' }); assert.equal(bad.status, 400); assert.match(bad.text, /name="talk_ok"[^>]*checked/); assert.equal(f.row().talk_ok, null);
  await f.req('/start/privacy', { talk_ok: '1' }); assert.equal(f.row().talk_ok, defaultConfig.talkUse); const g = await k.person('f'); assert.equal(g.row().talk_ok, null, '押さなければ同意にならない'); assert.equal((await g.req('/search')).status, 200);
});
test('TC-235 二人とも同意した会話を、1回だけ数える。残るのは月ごとの合計だけ', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); await agree(f, m);
  await f.req(`/talk/${id}`, { text: 'ひみつの旅行はどこへ行きましたか？' }); k.tick(2 * k.DAY); for (let i = 0; i < 10; i++) await m.req(`/talk/${id}`, { text: '金沢です' }); await f.req(`/talk/${id}/end`, {});
  k.tick(6 * k.DAY); await run(k); assert.deepEqual(sums(k), {}, '通報できる7日の間は数えない'); k.tick(2 * k.DAY); await run(k);
  assert.deepEqual(sums(k), { talks: 1, n1: 1, d1: 1, len0: 1, len0r: 1, ask1: 1, ask1r: 1, replied: 1, messages: 11, h2: 11 }); assert.deepEqual(k.q('SELECT DISTINCT month FROM talk_stats').map((r) => r.month), ['2027-02']);
  const s = JSON.stringify(k.q('SELECT * FROM talk_stats')); for (const x of [id, f.id, m.id, f.no, m.no, 'ひみつ', '金沢']) assert.ok(!s.includes(x), x);
});
test('TC-236 片方だけの同意、通報、ブロック、目的の変更があった会話は数えない', async () => {
  for (const how of ['片方', '通報', 'ブロック', '目的', '空']) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await agree(...(how === '片方' ? [f] : [f, m]));
    if (how === '通報') await f.req(`/u/${m.id}/report`, { category: 'その他', attach: '20' }); if (how === 'ブロック') await f.req(`/u/${m.id}/block`, {}); else await f.req(`/talk/${id}/end`, {});
    k.tick(8 * k.DAY); if (how === '目的' || how === '空') k.over.config = { ...defaultConfig, talkUse: how === '空' ? '' : '別の目的' }; await countTalks(k.deps()); assert.deepEqual(sums(k), {}, how); await run(k); assert.deepEqual(sums(k), {}, how); assert.equal(k.q('SELECT * FROM messages').length, 0, how);
  }
});
test('TC-237 数えている間に同意が外れたら足さない。同時に動いても二重に数えない', async () => {
  for (const how of ['取り消し', '同時']) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await agree(f, m); await f.req(`/talk/${id}/end`, {}); k.tick(8 * k.DAY);
    const db = k.deps().db, batch = db.batch.bind(db); let once = true; k.over.db = new Proxy(db, { get: (t, p) => (p === 'batch' ? async (x: any) => { if (once) { once = false; if (how === '取り消し') k.e.db.exec('UPDATE users SET talk_ok=NULL'); else { k.over.db = db; await countTalks(k.deps()); } } return batch(x); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) });
    await countTalks(k.deps()); assert.equal(once, false); assert.deepEqual(sums(k).talks, how === '取り消し' ? undefined : 1, how); assert.equal(sums(k).messages, how === '取り消し' ? undefined : 1, how);
  }
});
test('TC-238 管理画面の統計: 数えた会話が少ない月は出さない。会員だけの権限では開けない', async () => {
  const k = await kit(), add = (month: string, o: Record<string, number>) => { for (const [a, n] of Object.entries(o)) k.e.db.prepare('INSERT INTO talk_stats VALUES (?,?,?)').run(month, a, n); };
  assert.match((await k.adm('/admin/stats')).text, /出せる数字はまだありません/); add('2027-01', { talks: LIMITS.statsMinTalks - 1, n0: 7 }); add('2027-02', { talks: 25, empty: 5, replied: 15, n0: 10, len0: 8, len0r: 2, messages: 200, h3: 50 });
  const t = (await k.adm('/admin/stats')).text; assert.ok(t.includes('2027/02')); assert.ok(!t.includes('2027/01')); assert.match(t, /20件より少ない月は/); for (const [a, v] of [['数えた会話', '25件'], ['返事があった', '75%'], ['1〜9通', '50%'], ['20字まで', '25%'], ['18〜23時', '25%'], ['101字以上', '-']]) assert.ok(t.includes(`<td>${a}</td><td>${v}</td>`), a);
  const f = await k.person('f'); assert.equal((await f.req('/admin/stats')).status, 404);
});
test('TC-239 会話のデータの使い方が、規約とプライバシーポリシーに載る。目的が空なら載らない', async () => {
  const k = await kit(), get = async (p: string) => (await k.adm(p)).text; assert.match(await get('/privacy'), /二人とも同意した会話[\s\S]*サービスの改善と、利用の統計[\s\S]*AIの学習と広告には使いません[\s\S]*月ごとの合計/); assert.match(await get('/terms'), /別に同意した方の会話/);
  k.over.config = { ...defaultConfig, talkUse: '' }; assert.ok(!(await get('/privacy')).includes('二人とも同意した会話')); assert.ok(!(await get('/terms')).includes('別に同意した方の会話')); assert.ok(!(await (await k.person('f')).req('/me/privacy')).text.includes('talk_ok')); assert.match(await get('/admin/stats'), /目的が空のため/);
});
