import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { countTalks, measure } from '../src/stats.ts';
import { jpeg, kit, type Kit } from './kit.ts';

type P = Awaited<ReturnType<Kit['person']>>;
const sums = (k: Kit) => Object.fromEntries(k.q('SELECT k,n FROM talk_stats').map((r) => [r.k, r.n]));
const agree = async (...ps: P[]) => { for (const p of ps) await p.req('/me/privacy', { talk_ok: defaultConfig.talkUse }); };
const run = async (k: Kit) => { for (let i = 0; i < 6; i++) await housekeeping(k.deps()); };

test('TC-234 会話のデータを使うことへの同意は任意。登録の途中でも最初は外れていて、使い方と、しないことを示す', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'profile' }); await f.req('/start/profile', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから', topics: ['雑談'] });
  const t = (await f.req('/start/privacy')).text; assert.match(t, /name="talk_ok"/); assert.ok(!/name="talk_ok"[^>]*checked/.test(t)); for (const w of [defaultConfig.talkUse, '同意しなくても', 'AIの学習', '本文を読むことはありません', `${LIMITS.keptTalkDays}日`, 'いつでも外せます', '同意する前に送った分も含みます']) assert.ok(t.includes(w), w);
  const bad = await f.req('/start/privacy', { emails: 'こわれた', talk_ok: k.deps().config.talkUse }); assert.equal(bad.status, 400); assert.match(bad.text, /name="talk_ok"[^>]*checked/); assert.equal(f.row().talk_ok, null);
  assert.ok(!/name="talk_ok"[^>]*checked/.test((await f.req('/start/privacy', { emails: 'こわれた', talk_ok: '前の目的' })).text), '見せていない目的に、印を付けて出し直さない');
  await f.req('/start/privacy', { talk_ok: k.deps().config.talkUse }); assert.equal(f.row().talk_ok, defaultConfig.talkUse); const g = await k.person('f'); assert.equal(g.row().talk_ok, null, '押さなければ同意にならない'); assert.equal((await g.req('/search')).status, 200);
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
  k.tick(2 * k.DAY); assert.match((await k.adm('/admin/stats')).text, /出せる数字はまだありません/); add('2026-12', { talks: LIMITS.statsMinTalks + 4, empty: 5, n0: 7 }); add('2027-01', { talks: 25, empty: 5, replied: 15, n0: 10, n1: 6, n2: 4, d0: 2, d1: 3, d2: 7, d3: 8, len0: 8, len0r: 2, len1: 5, len1r: 3, len2: 4, len2r: 4, ask0: 10, ask0r: 1, ask1: 10, ask1r: 9, messages: 200, h0: 10, h1: 30, h2: 110, h3: 50 }); add('2027-02', { talks: 90 });
  const t = (await k.adm('/admin/stats')).text; assert.ok(t.includes('2027/01')); assert.ok(!t.includes('2026/12'), 'メッセージのない会話は、件数の線に数えない'); assert.ok(!t.includes('2027/02'), '終わっていない月は出さない'); assert.match(t, /20件より少ない月は/); for (const [a, v] of [['数えた会話', '25件'], ['メッセージがなかった', '20%'], ['返事があった', '75%'], ['1〜9通', '50%'], ['10〜49通', '30%'], ['50通以上', '20%'], ['1日未満', '10%'], ['1〜6日', '15%'], ['7〜29日', '35%'], ['30日以上', '40%'], ['20字まで', '25%'], ['101字以上', '-'], ['21〜100字', '60%'], ['質問あり', '90%'], ['質問なし', '10%'], ['0〜5時', '5%'], ['6〜11時', '15%'], ['12〜17時', '55%'], ['18〜23時', '25%']]) assert.ok(t.includes(`<td>${a}</td><td>${v}</td>`), a);
  const x = await k.person('f'), y = await k.person('m'), z = await k.match(x, y); await agree(x, y); k.e.db.prepare('UPDATE matches SET ended_at=? WHERE id=?').run(Date.parse('2027-01-20T00:00:00Z'), z); assert.ok((await k.adm('/admin/stats')).text.includes('出せる数字はまだありません'), '数え残しがある月は出さない'); k.e.db.exec('DELETE FROM matches');
  k.e.db.exec("DELETE FROM talk_stats WHERE month<>'2027-01'"); k.e.db.prepare("UPDATE talk_stats SET n=? WHERE k='talks'").run(LIMITS.statsMinTalks + 5); assert.ok((await k.adm('/admin/stats')).text.includes('2027/01')); k.clock.t = Date.parse('2027-02-10T14:59:00Z'); assert.ok((await k.adm('/admin/stats')).text.includes('出せる数字はまだありません'), '月が終わって10日たつまでは出さない'); k.tick(120000);
  assert.ok((await k.adm('/admin/stats')).text.includes('2027/01')); const f = await k.person('f'); assert.equal((await f.req('/admin/stats')).status, 404);
});
test('TC-239 会話のデータの使い方が、規約とプライバシーポリシーに載る。目的が空なら載らない', async () => {
  const k = await kit(), get = async (p: string) => (await k.adm(p)).text; assert.match(await get('/privacy'), /二人とも同意した会話[\s\S]*サービスの改善と、利用の統計[\s\S]*AIの学習と広告には使いません[\s\S]*月ごとの合計/); assert.match(await get('/terms'), /別に同意した方の会話/);
  k.over.config = { ...defaultConfig, talkUse: '' }; assert.ok(!(await get('/privacy')).includes('二人とも同意した会話')); assert.ok(!(await get('/terms')).includes('別に同意した方の会話')); assert.ok(!(await (await k.person('f')).req('/me/privacy')).text.includes('talk_ok')); assert.match(await get('/admin/stats'), /目的が空のため/);
});
test('TC-240 通報やブロックがあった会話は、会話を添えない通報でも、ブロックを外しても、ブロックした人が退会しても使わない', async () => {
  for (const how of ['会話なしの通報', '外す', '退会', '逆から']) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m), [a, b] = how === '逆から' ? [m, f] : [f, m]; await f.req(`/talk/${id}`, { text: 'a' }); await agree(f, m);
    if (how === '会話なしの通報') { await a.req(`/u/${b.id}/report`, { category: 'その他' }); assert.equal(k.q('SELECT match_id FROM reports')[0].match_id, null); k.e.db.exec('DELETE FROM reports'); await a.req(`/talk/${id}/end`, {}); } else await a.req(`/u/${b.id}/block`, {});
    if (how === '外す') await a.req(`/me/blocks/${k.q('SELECT id FROM blocks')[0].id}/delete`, {}); if (how === '退会') await a.req('/me/leave', { sure: '1' }); if (how !== '逆から') assert.equal(k.q('SELECT * FROM blocks').length, 0, how);
    k.tick(8 * k.DAY); await run(k); assert.deepEqual(sums(k), {}, how); assert.equal(k.q('SELECT * FROM messages').length, 0, how);
  }
});
test('TC-241 読めない会話が1件あっても、ほかの会話の集計と、定期のお知らせは止まらない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('f'), ids = [await k.match(f, m), await k.match(g, m)]; await k.pay(m); for (const [p, id] of [[f, ids[0]], [g, ids[1]]] as const) { await p.req(`/talk/${id}`, { text: 'a' }); k.tick(1000); } await agree(f, g, m); for (const [p, id] of [[f, ids[0]], [g, ids[1]]] as const) { await p.req(`/talk/${id}/end`, {}); k.tick(1000); }
  k.e.db.prepare("UPDATE messages SET body_enc='こわれた' WHERE match_id=?").run(ids[0]!); k.tick(24 * k.DAY); await run(k); assert.equal(sums(k).talks, 1); k.tick(3600000); await run(k); assert.deepEqual(k.q('SELECT id FROM matches').map((x) => x.id), [ids[1]], '壊れた会話は残さない'); assert.ok(k.mails.some((x) => x.to === m.email && /期限/.test(x.text)));
});
test('TC-242 順番待ちの人も同意を取り消せる。古い画面からの同意は受け取らない', async () => {
  const k = await kit(), m = await k.person('m', { upto: 'approved' }); k.e.db.prepare('UPDATE users SET talk_ok=? WHERE id=?').run(defaultConfig.talkUse, m.id); assert.match((await m.req('/start/status')).text, /href="\/me\/privacy"/); assert.equal((await m.req('/me/privacy')).status, 200); await m.req('/me/privacy', {}); assert.equal(m.row().talk_ok, null);
  const f = await k.person('f'), t = (await f.req('/me/privacy')).text, shown = t.match(/name="talk_ok" value="([^"]+)"/)![1]!; k.over.config = { ...defaultConfig, talkUse: '別の目的' }; await f.req('/me/privacy', { talk_ok: shown }); assert.equal(f.row().talk_ok, null); await f.req('/me/privacy', { talk_ok: '1' }); assert.equal(f.row().talk_ok, null); await f.req('/me/privacy', { talk_ok: '別の目的' }); assert.equal(f.row().talk_ok, '別の目的');
});
test('TC-243 会話の数え方: 件数、日数、長さ、質問、時間の境目。同じ月の会話は足し合わせる', async () => {
  const k = await kit(), D = k.DAY, base = Date.parse('2027-01-31T15:00:00Z'); // 日本時間の2月1日0時
  const put = async (id: string, rows: [who: string, at: number][], text = 'a') => { k.e.db.exec('PRAGMA foreign_keys=OFF'); for (const [w, at] of rows) k.e.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)').run(id, w, await k.keys.seal('msg:' + id, text), at); return (await measure(k.deps(), id))!; };
  let i = 0; const next = () => `t${++i}`, many = (n: number) => Array.from({ length: n }, (_, j) => ['x', base + j] as [string, number]);
  assert.deepEqual(await measure(k.deps(), 'none'), { talks: 1, empty: 1 });
  for (const [n, key] of [[9, 'n0'], [10, 'n1'], [49, 'n1'], [50, 'n2']] as const) assert.equal((await put(next(), many(n)))[key], 1, `${n}通`);
  for (const [ms, key] of [[D - 1, 'd0'], [D, 'd1'], [7 * D - 1, 'd1'], [7 * D, 'd2'], [30 * D - 1, 'd2'], [30 * D, 'd3']] as const) assert.equal((await put(next(), [['x', base], ['x', base + ms]]))[key], 1, `${ms}`);
  for (const [n, key] of [[20, 'len0'], [21, 'len1'], [100, 'len1'], [101, 'len2']] as const) assert.equal((await put(next(), [['x', base]], '😀'.repeat(n)))[key], 1, `${n}字`);
  for (const [t, key] of [['どう?', 'ask1'], ['どう？', 'ask1'], ['どう', 'ask0']] as const) assert.equal((await put(next(), [['x', base]], t))[key], 1, t);
  for (const [h, key] of [[0, 'h0'], [5, 'h0'], [6, 'h1'], [11, 'h1'], [12, 'h2'], [17, 'h2'], [18, 'h3'], [23, 'h3']] as const) assert.equal((await put(next(), [['x', base + h * 3600000]]))[key], 1, `${h}時`);
  const one = await put(next(), [['x', base], ['x', base + 1]]), two = await put(next(), [['x', base], ['y', base + 1]]); assert.equal(one.replied, undefined); assert.equal(two.replied, 1); assert.equal(two.len0r, 1); assert.equal(two.ask0r, 1);
  const q = await kit(), f = await q.person('f'), m = await q.person('m'), g = await q.person('f'); await agree(f, m, g); q.clock.t = base + 60000; for (const p of [f, g]) { const id = await q.match(p, m); await p.req(`/talk/${id}`, { text: 'a' }); await p.req(`/talk/${id}/end`, {}); } q.tick(8 * D); await run(q); assert.equal(sums(q).talks, 2); assert.equal(sums(q).messages, 2); assert.equal(q.q('SELECT DISTINCT month FROM talk_stats')[0].month, '2027-02', '月は日本時間');
});
test('TC-244 同意は二人分そろったときだけ効く。どちらが外しても使わない。同意した人には、残る日数を画面で伝える', async () => {
  for (const off of [0, 1]) for (const swap of [false, true]) { const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await agree(f, m); await f.req(`/talk/${id}/end`, {}); const row = k.q('SELECT a_id,b_id FROM matches')[0]; k.e.db.prepare('UPDATE users SET talk_ok=NULL WHERE id=?').run((off ? !swap : swap) ? row.a_id : row.b_id); k.tick(8 * k.DAY); await countTalks(k.deps()); assert.deepEqual(sums(k), {}); }
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m), w = `${LIMITS.keptTalkDays}日まで残`; for (const p of [`/talk/${id}`, '/me/leave']) assert.ok(!(await f.req(p)).text.includes(w), p); await agree(f); for (const p of [`/talk/${id}`, '/me/leave']) assert.ok((await f.req(p)).text.includes(w), p);
});
test('TC-245 相手が登録し直していても、通報とブロックは、前の会話にも今の会話にも効く', async () => {
  for (const [act, on] of [['block', '今'], ['report', '今'], ['report', '前'], ['block', '自分'], ['report', '自分']] as const) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), old = await k.match(f, m); await agree(f, m); await f.req(`/talk/${old}`, { text: 'a' }); await m.req('/me/leave', { sure: '1' });
    const n = await k.login(m.email); await n.req('/start/basic', { gender: '男性', birth_year: '1988', adult: '1', married: '1', terms: '1', scan: '1' }); await n.req('/start/profile', { nickname: 'また', area: '23区 西部', style: 'まずはメッセージから', topics: ['雑談'] }); await n.req('/start/privacy', { talk_ok: defaultConfig.talkUse });
    k.e.db.prepare("UPDATE users SET age_status='approved', admitted_at=?, queued_at=? WHERE id=?").run(k.clock.t, k.clock.t, n.id); const now = await k.match(f, n); await f.req(`/talk/${now}`, { text: 'b' }); assert.notEqual(old, now);
    const s = await k.person('f'), other = await k.match(s, n); const r = await (on === '自分' ? n : f).req(`/u/${on === '自分' ? f.id : on === '今' ? n.id : m.id}/${act}`, act === 'block' ? {} : { category: 'その他' }); assert.equal(r.status, 200); assert.deepEqual(k.q('SELECT no_use FROM matches ORDER BY id=?', other).map((x) => x.no_use), [1, 1, 0], act + on);
  }
});
test('TC-246 18歳未満と分かった人、強制退会になった人、停止中に退会した人の会話は、ほかの相手との分も使わない', async () => {
  for (const how of ['18歳未満', '強制退会', '停止中の退会', '退会のあと']) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('f'), h = await k.person('m'), ids = [await k.match(f, m), await k.match(g, m), await k.match(g, h)]; await agree(f, m, g, h); for (const [p, i] of [[f, 0], [g, 1], [g, 2]] as const) await p.req(`/talk/${ids[i]}`, { text: 'a' });
    if (how === '18歳未満') { await k.adm(`/admin/member/${m.no}`, { do: 'recheck' }); await m.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() }); await k.adm(`/admin/age/${k.checkId(m)}`, { do: 'minor' }); }
    else if (how === '停止中の退会') { await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); await m.req('/me/leave', { sure: '1' }); }
    else { if (how === '退会のあと') await m.req('/me/leave', { sure: '1' }); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'ban' }); }
    assert.equal(m.row().status, 'left', how); await g.req(`/talk/${ids[2]}/end`, {}); k.tick(8 * k.DAY); await run(k); assert.deepEqual(k.q('SELECT id FROM matches').map((x) => x.id), [ids[2]], how); assert.equal(sums(k).talks, 1, how);
  }
});
test('TC-247 データベースの不調で数えられなかった会話は、次の回に数える。前の目的への同意では数えない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await agree(f, m); await f.req(`/talk/${id}/end`, {}); k.tick(8 * k.DAY); const db = k.deps().db;
  k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { if (s.includes('COUNT(DISTINCT sender_id)')) throw new Error('D1'); return t.prepare(s); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) }); await housekeeping(k.deps()); assert.deepEqual(sums(k), {}); assert.equal(k.q('SELECT counted FROM matches')[0].counted, null); k.over.db = db;
  const row = k.q('SELECT a_id,b_id FROM matches')[0]; for (const x of [row.a_id, row.b_id]) { k.e.db.prepare('UPDATE users SET talk_ok=? WHERE id=?').run('前の目的', x); await countTalks(k.deps()); assert.deepEqual(sums(k), {}); k.e.db.prepare('UPDATE users SET talk_ok=? WHERE id=?').run(defaultConfig.talkUse, x); } await housekeeping(k.deps()); assert.equal(sums(k).talks, 1);
});
