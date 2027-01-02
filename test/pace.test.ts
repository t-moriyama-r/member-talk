import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS, PACE_REPLY, PACE_TALK, PACE_TERMS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { countPaces, levelsOf, median, talksOf, weekStart, weeksOf, type Talk } from '../src/pace.ts';
import { kit, type Kit } from './kit.ts';

type P = Awaited<ReturnType<Kit['person']>>;
const H = 3600000, D = 86400000, MON = Date.parse('2027-02-28T15:00:00Z'); // 日本時間の3月1日(月)0時。kit の時計は2月10日(水)
const ONLY = '本人の希望だけを表示しています。', agree = { pace_ok: String(PACE_TERMS) };
const show = async (...ps: P[]) => { for (const p of ps) await p.req('/me/pace', agree); };
const at = (k: Kit, t: number) => { k.clock.t = t; k.e.db.exec('UPDATE sessions SET expires_at=9000000000000000'); };
const run = async (k: Kit) => { for (let i = 0; i < 8; i++) await countPaces(k.deps()); };
const sealed = new Map<string, string>(), body = async (k: Kit, id: string) => { sealed.set(id, await k.keys.seal('msg:' + id, 'こんにちは')); };
const say = (k: Kit, id: string, who: { id: string }, t: number) => k.e.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)').run(id, who.id, sealed.get(id) ?? 'こわれた本文', t);
/** n日の間、1日に per 往復ずつ。相手が送り、late 時間あとに本人が返す */
const talk = (k: Kit, id: string, me: P, you: P, { from = MON - 18 * D, days = 18, per = 1, late = 2 } = {}) => { for (let i = 0; i < days; i++) for (let j = 0; j < per; j++) { const t = from + i * D + 9 * H + j * 3 * H; say(k, id, you, t); say(k, id, me, t + late * H); } };
/** 女性1人が、男性 n 人と話している。全員が2月10日に同意する。最後に、だれとも話していない男性が見る */
async function world(n = 3, o: Parameters<typeof talk>[4] = {}, consent = true) {
  const k = await kit(), f = await k.person('f', { nickname: 'みな' }), men: P[] = [], ids: string[] = [], v = await k.person('m', { nickname: 'みるひと' });
  for (let i = 0; i < n; i++) { men.push(await k.person('m')); ids.push(await k.match(f, men[i]!)); }
  for (const id of ids) await body(k, id);
  k.clock.t += 1000; if (consent) await show(f, v, ...men); for (const [i, m] of men.entries()) talk(k, ids[i]!, f, m, o); at(k, MON + H);
  const look = async (p = v) => (await p.req(`/u/${f.id}`)).text; return { k, f, men, ids, v, look };
}
const boxOf = (t: string) => t.match(/<section class="pace">[\s\S]*?<\/section>/)![0];
const estimates = [...PACE_TALK, ...PACE_REPLY.filter((x) => x !== '2〜3日')].map((x) => `<b>${x}</b>`).concat(PACE_TALK.map((x) => `ふだん ${x}`));
const none = (t: string, why: string) => { for (const x of estimates) assert.ok(!t.includes(x), `${why}: ${x}`); };

test('TC-248 連絡のペースを見せることへの同意は、規約とも会話のデータとも別で、任意。最初は外れていて、8つの説明がある', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'profile' }); await f.req('/start/profile', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから' });
  assert.equal((await f.req('/start/privacy', { talk_ok: defaultConfig.talkUse })).to, '/start/pace'); assert.equal(f.row().pace_ok, null, 'ほかの同意では入らない');
  const t = (await f.req('/start/pace')).text; assert.match(t, /name="pace_ok"/); assert.ok(!/name="pace_ok"[^>]*checked/.test(t));
  for (const w of ['同意しなくても、さがす、いいね、メッセージは同じように使えます', '数えるもの', '本文は開きません', '使う会話', '相手も同意している会話だけ', '見せるもの', '4段階', '見せる相手', '自分のペースも見せている異性の会員', '見せないもの', '送った時刻、件数、話している人数、返信率', '期間', '直近4週間', 'やめるとき', 'いつでも外せます', '問い合わせ', defaultConfig.operator.mail]) assert.ok(t.includes(w), w);
  for (const x of ['1 ', 'on', String(PACE_TERMS + 1), '']) { await f.req('/start/pace', { pace_ok: x }); assert.equal(f.row().pace_ok, null, `見せていない文への同意は受け取らない: ${x}`); }
  assert.equal((await f.req('/start/pace', {})).to, '/start/age'); assert.equal(f.row().pace_ok, null); await f.req('/start/pace', agree); assert.equal(f.row().pace_ok, PACE_TERMS); assert.equal(f.row().pace_at, k.clock.t);
  const g = await k.person('f'); assert.equal(g.row().pace_ok, null, '飛ばしても登録できる'); assert.equal((await g.req('/search')).status, 200); assert.ok(!/name="pace_ok"[^>]*checked/.test((await g.req('/me/pace')).text));
});
test('TC-249 二人とも同意した会話の、同意したあとの分だけを数える', async () => {
  const a = await world(); await run(a.k); const t = await a.look(); assert.ok(t.includes(`<b>${PACE_TALK[1]}</b>`)); assert.ok(t.includes(`<b>${PACE_REPLY[0]}</b>`)); assert.ok(!t.includes(ONLY));
  const b = await world(); b.k.e.db.prepare('UPDATE users SET pace_ok=NULL, pace_at=NULL WHERE id=?').run(b.men[0]!.id); await run(b.k); assert.ok((await b.look()).includes(ONLY), '相手の1人が同意していなければ、その会話は数えない');
  const c = await world(3, {}, false); c.k.clock.t = MON - 14 * D; await show(c.f, c.v, ...c.men); c.k.e.db.prepare('DELETE FROM messages WHERE created_at>?').run(MON - 14 * D); at(c.k, MON + H); await run(c.k); assert.ok((await c.look()).includes(ONLY), '同意する前の分は数えない');
  const e = await world(); e.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 2 * D, e.men[0]!.id); await run(e.k); assert.ok((await e.look()).includes(ONLY), '相手の同意より前の分も数えない');
  const g = await world(); g.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 14 * D + 1, g.f.id); await run(g.k); assert.ok((await g.look()).includes(ONLY), '同意から2週間たつまで出さない'); g.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 14 * D, g.f.id); g.k.e.db.exec("DELETE FROM paces; DELETE FROM settings WHERE k='pace'"); await run(g.k); assert.ok(!(await g.look()).includes(ONLY));
});
test('TC-250 本文を一度も開かずに数える。本文のある行も読まない', async () => {
  const { k, f, men, look } = await world(), sql: string[] = [], db = k.deps().db; k.e.db.exec("UPDATE messages SET body_enc='こわれた本文'"); await k.pay(men[0]!); let opened = 0; const open = k.keys.open.bind(k.keys);
  k.keys.open = async (...x) => { opened++; return open(...x); }; k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { sql.push(s); return t.prepare(s); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) });
  await run(k); await f.req('/me/pace'); sql.push('--'); assert.ok(!(await look()).includes(ONLY)); assert.equal(opened, 0);
  const mine = sql.filter((s) => /\bmessages\b/.test(s)); assert.ok(mine.length >= 2); for (const s of mine) { assert.ok(!/body_enc|\*/.test(s)); const plan = k.q('EXPLAIN QUERY PLAN ' + s, f.id, 0, k.clock.t).map((r) => r.detail).filter((x) => /\bx\b/.test(x)); assert.ok(plan.length && plan.every((x) => /COVERING INDEX messages_time/.test(x)), plan.join()); }
});
test('TC-251 会話が足りない人、同意していない人、やめた人、相手が見せていない人は、どれも同じ表示になる', async () => {
  const pages: string[] = [], line = (t: string) => t.match(/<span class="pline">[^<]*<\/span>/)![0], lines: string[] = [];
  for (const how of ['会話が2件', '往復が4回', '同意なし', 'やめた', '2週間たたない']) {
    const w = await world(how === '会話が2件' ? 2 : 3, how === '往復が4回' ? { days: 4 } : {}); if (how === '同意なし') w.k.e.db.prepare('UPDATE users SET pace_ok=NULL, pace_at=NULL WHERE id=?').run(w.f.id); if (how === '2週間たたない') w.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 13 * D, w.f.id);
    await run(w.k); if (how === 'やめた') { assert.ok(!(await w.look()).includes(ONLY)); await w.f.req('/me/pace', {}); } pages.push(boxOf(await w.look())); lines.push(line((await w.v.req('/search')).text));
  }
  assert.ok(pages[0]!.includes(ONLY)); none(pages[0]!, '目安'); assert.equal(new Set(pages).size, 1); assert.equal(new Set(lines).size, 1); assert.equal(lines[0], '<span class="pline">希望 決めていない</span>');
});
test('TC-252 同意をやめると、目安と計算した値がその場で消える。入れ直すと、そこから数え直す。退会しても残らない', async () => {
  const { k, f, look, men } = await world(); await run(k); assert.equal(k.q('SELECT * FROM paces WHERE user_id=? AND talk IS NOT NULL', f.id).length, 1); assert.deepEqual(Object.keys(k.q('SELECT * FROM paces')[0]).sort(), ['day', 'reply', 'talk', 'user_id'], '会員ごとに持つのは、段階2つと日だけ');
  const r = await f.req('/me/pace', {}); assert.equal(k.q('SELECT * FROM paces WHERE user_id=?', f.id).length, 0); assert.equal(f.row().pace_ok, null); assert.equal(f.row().pace_at, null); assert.ok((await look()).includes(ONLY)); assert.match((await f.req(r.to!)).text, /見せるのをやめました/);
  await show(f); assert.equal(f.row().pace_at, k.clock.t); assert.ok((await look()).includes(ONLY)); at(k, MON + 7 * D + H); await run(k); assert.ok((await look()).includes(ONLY), '前の同意の分は使わない');
  const t = men[0]!.row().pace_at; await show(men[0]!); assert.equal(men[0]!.row().pace_at, t, '入れたまま保存しても、数え直しにならない'); await men[0]!.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT * FROM paces WHERE user_id=?', men[0]!.id).length, 0); assert.deepEqual([men[0]!.row().pace_ok, men[0]!.row().pace_at], [null, null]);
});
test('TC-253 自分が見せていない人、前の文にだけ同意した人の画面には、ほかの人の目安が届かない', async () => {
  const { k, f, v, look } = await world(); await run(k); const g = await k.person('m'); assert.ok(!(await look()).includes(ONLY)); assert.ok((await v.req('/search')).text.includes(`ふだん ${PACE_TALK[1]}`));
  for (const [who, set] of [['同意なし', 'NULL'], ['前の文', String(PACE_TERMS - 1)], ['先の文', String(PACE_TERMS + 1)]]) { k.e.db.exec(`UPDATE users SET pace_ok=${set} WHERE id='${g.id}'`); for (const u of ['/search', `/u/${f.id}`]) none((await g.req(u)).text, who + u); }
  await f.req(`/u/${g.id}/like`, {}); none((await g.req('/likes')).text, 'お相手から'); await show(g); assert.ok((await g.req('/likes')).text.includes(`ふだん ${PACE_TALK[1]}`));
  k.e.db.prepare('UPDATE users SET pace_ok=? WHERE id=?').run(PACE_TERMS + 1, f.id); for (const u of ['/likes', `/u/${f.id}`]) none((await g.req(u)).text, '見せる側の同意が前の文'); k.e.db.exec("DELETE FROM settings WHERE k='pace'"); await run(k); assert.equal(k.q('SELECT * FROM paces WHERE user_id=?', f.id).length, 0, '前の同意の分は、次の計算で消す');
});
test('TC-254 会話が始まった相手の目安は、どの画面にも出ない。会話が終わったあとも同じ', async () => {
  const { k, f, men, ids } = await world(4), m = men[0]!; await k.pay(m); await run(k); const urls = ['/search', '/likes', '/likes?t=sent', '/talk', `/talk/${ids[0]}`, `/talk/${ids[0]}?pace=1`, `/u/${f.id}`, '/home', '/me'];
  for (const u of urls) { const r = await m.req(u); none(r.text, u); } assert.ok((await m.req(`/u/${f.id}`)).text.includes(ONLY)); const other = await k.person('m'); await show(other); assert.ok((await other.req(`/u/${f.id}`)).text.includes(`<b>${PACE_TALK[1]}</b>`));
  await m.req(`/talk/${ids[0]}/end`, {}); await run(k); for (const u of urls) none((await m.req(u)).text, '終わったあと ' + u);
});
test('TC-255 ほかの会員に届くデータに、時刻、件数、話している人数が入らない。段階が同じなら、画面はまったく同じになる', async () => {
  const body = async (n: number, o: Parameters<typeof talk>[4]) => { const w = await world(n, o); await run(w.k); const t = await w.look(), s = (await w.v.req('/search')).text; assert.ok(!t.includes(ONLY)); return [t, s].map((x) => x.replaceAll(w.f.id, 'ID')); };
  const a = await body(3, { per: 1, late: 2 }), b = await body(6, { per: 2, late: 1, days: 17 }); assert.deepEqual(a, b);
});
test('TC-256 同じ人が続けて送っても、往復は増えない', async () => {
  const { k, f, men, ids, look } = await world(3, { days: 6 }); for (const [i, m] of men.entries()) for (let j = 0; j < 200; j++) say(k, ids[i]!, m, MON - 3 * D + j * 60000); for (let j = 0; j < 100; j++) say(k, ids[0]!, f, MON - 2 * D + j * 60000); await run(k); assert.ok((await look()).includes(`<b>${PACE_TALK[2]}</b>`), '18日で6往復');
  assert.deepEqual(talksOf([{ start: 0, log: '+1-2-2+3-4+5' }, { start: 0, log: null }]), [{ start: 0, trips: [2, 4], waits: [{ days: 0, ms: 1 }, { days: 0, ms: 1 }] }]);
});
test('TC-257 ほかの会員に見せる目安は、週の途中では変わらない。次の月曜に新しくなる', async () => {
  const { k, f, men, ids, look } = await world(); await run(k); const first = boxOf(await look()); assert.ok(first.includes(PACE_TALK[1]!)); for (const [i, m] of men.entries()) talk(k, ids[i]!, f, m, { from: MON, days: 7, per: 4 });
  for (let i = 0; i < 6; i++) { at(k, MON + i * D + 20 * H); await run(k); assert.equal(boxOf(await look()), first, `${i}日目`); assert.equal(k.q('SELECT day FROM paces WHERE user_id=?', f.id)[0].day, '2027-03-01'); }
  for (const [i, m] of men.entries()) talk(k, ids[i]!, f, m, { from: MON + 7 * D, days: 14, per: 4 }); at(k, MON + 21 * D + 60000); await run(k); assert.ok((await look()).includes(`<b>${PACE_TALK[0]}</b>`)); assert.equal(k.q('SELECT day FROM paces WHERE user_id=?', f.id)[0].day, '2027-03-22');
});
test('TC-258 通報やブロックのあった会話は、目安に使わない。通報されたことは、記録の数字から相手に伝わらない', async () => {
  for (const how of ['report', 'block']) for (const by of ['f', 'm']) { const w = await world(); await (by === 'f' ? w.f : w.men[0]!).req(`/u/${by === 'f' ? w.men[0]!.id : w.f.id}/${how}`, how === 'block' ? {} : { category: 'その他' }); await run(w.k); assert.ok((await w.look()).includes(ONLY), how + by); }
  const { k, f, men, ids } = await world(), m = men[0]!; await k.pay(m); const mine = async () => (await m.req('/me/pace')).text.match(/自分だけに見える記録[\s\S]*<\/section>/)![0], pair = async (p: P) => (await p.req(`/talk/${ids[0]}?pace=1`)).text.match(/<section class="pair"[\s\S]*?<\/section>/)![0];
  const before = [await mine(), await pair(m)]; await f.req(`/u/${m.id}/report`, { category: 'その他' }); assert.deepEqual([await mine(), await pair(m)], before, '通報された人の画面は変わらない'); assert.match(await pair(f), /通報した相手との記録は出しません/); assert.ok(!(await pair(f)).includes('class="bars"'));
  const sum = (t: string) => [...t.matchAll(/<b>(\d+)<\/b>/g)].reduce((a, x) => a + Number(x[1]), 0); assert.equal(sum((await f.req('/me/pace')).text), 36, '通報した人の記録からは外す'); assert.equal(sum(before[0]!), 18);
});
test('TC-259 メールと管理画面に、連絡のペースのことを出さない', async () => {
  const { k, f, v } = await world(); for (let i = 0; i < 9; i++) { k.clock.t += H; await housekeeping(k.deps()); } assert.equal(k.q('SELECT COUNT(*) AS n FROM paces WHERE talk IS NOT NULL')[0].n, 1, '定期処理で計算する'); assert.ok(k.mails.length); for (const m of k.mails) assert.ok(!/ペース|往復|目安/.test(m.subject + m.text), m.subject);
  for (const u of ['/admin', `/admin/member/${f.no}`, `/admin/member/${v.no}`, '/admin/reports', '/admin/stats', '/admin/log']) { const t = (await k.adm(u)).text; none(t, u); assert.ok(!/連絡のペース|pace/.test(t), u); }
});
test('TC-260 数え方: 段階の境目、真ん中の値、始まったばかりの会話、日本時間の月曜', () => {
  const mk = (n: number, days = 0, start = 0): Talk => ({ start, trips: Array(n).fill(1), waits: [{ days, ms: 1 }] }), lv = (...t: Talk[]) => levelsOf(t, 0, 28 * D);
  for (const [n, want] of [[70, 0], [69, 1], [21, 1], [20, 2], [9, 2], [8, 3], [5, 3]] as const) assert.equal(lv(mk(n), mk(n), mk(n))!.talk, want, `4週間で${n}往復`);
  for (const [x, want] of [[0, 0], [1, 1], [2, 2], [3, 2], [4, 3], [20, 3]] as const) assert.equal(lv(mk(9, x), mk(9, x), mk(9, x))!.reply, want, `${x}日あと`);
  assert.equal(lv(mk(9, 0), mk(9, 0), mk(9, 1), mk(9, 1))!.reply, 1, '間のときは遅いほう'); assert.deepEqual([median([3, 1, 2]), median([4, 1, 3, 2])], [2, 2.5]);
  assert.equal(lv(mk(100), mk(100), mk(4)), null, '5往復に足りない会話は数えない'); assert.equal(lv(mk(5), mk(21), mk(70))!.talk, 1, '1件だけ多くても引っぱられない');
  assert.equal(levelsOf([1, 2, 3].map(() => mk(14, 0, 21 * D)), 0, 28 * D)!.talk, 1, '始まって7日の会話は、7日で割る'); assert.equal(levelsOf([1, 2, 3].map(() => mk(5, 0, 27 * D)), 0, 28 * D)!.talk, 2, '1日の会話も、7日で割る');
  for (const [t, want] of [['2027-02-28T14:59:59Z', '2027-02-21T15:00:00Z'], ['2027-02-28T15:00:00Z', '2027-02-28T15:00:00Z'], ['2027-03-07T14:59:59Z', '2027-02-28T15:00:00Z']] as const) assert.equal(weekStart(Date.parse(t)), Date.parse(want), t);
  assert.deepEqual(weeksOf([{ start: 0, waits: [], trips: [MON - 21 * D - 1, MON - 21 * D, MON - 1, MON, MON + D] }], MON + 2 * D), [1, 0, 1, 2]);
});
test('TC-261 ふたりのペースは、二人とも同意した会話で、その二人にだけ見える。最初の週から出す。お支払いの前は出さない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('m'), id = await k.match(f, m), u = `/talk/${id}?pace=1`; await body(k, id); k.tick(1000); await show(f); assert.ok(!(await f.req(u)).text.includes('ふたりのペース'), '片方だけ');
  await show(m, g); k.tick(1000); const t0 = k.clock.t; for (let i = 0; i < 3; i++) { say(k, id, f, t0 + i * H); say(k, id, m, t0 + i * H + 1); } k.tick(5 * H);
  const shut = (await f.req(`/talk/${id}`)).text; assert.ok(shut.includes(`href="/talk/${id}?pace=1"`)); assert.ok(!shut.includes('class="bars"'), '開くまで数えない'); const t = (await f.req(u)).text; assert.deepEqual([...t.matchAll(/<li><b>(\d+)<\/b>/g)].map((x) => x[1]), ['0', '0', '0', '3']); assert.match(t, /ふたりにだけ見えます。どちらの返事が遅いかは出しません/); for (const x of ['3週前', '2週前', '先週', '今週']) assert.ok(t.includes(x));
  assert.ok(!(await m.req(u)).text.includes('ふたりのペース')); await k.pay(m); assert.ok((await m.req(u)).text.includes('ふたりのペース')); assert.equal((await g.req(u)).status, 403); await m.req('/me/pace', {}); assert.ok(!(await f.req(u)).text.includes('ふたりのペース'), 'やめたらすぐに消える');
});
test('TC-262 希望する連絡のペースは本人が選び、登録した日から見える。「希望のペースが近い人」は、同じ希望の人だけにする', async () => {
  const k = await kit(), f = await k.person('f'), a = await k.person('m', { nickname: 'あ' }), b = await k.person('m', { nickname: 'い' }), set = (p: P, wish: string) => p.req('/me/edit', { nickname: p === a ? 'あさん' : p === b ? 'いさん' : 'みな', area: '23区 西部', style: 'まずはメッセージから', wish });
  assert.match((await f.req('/me/edit')).text, /value="決めていない" checked/); assert.ok(!(await f.req('/search')).text.includes('希望のペースが近い人'), '決めていない人には出さない'); await set(a, '毎日少しずつ'); await set(b, '週に1回くらい'); await set(f, '毎日少しずつ');
  const all = (await f.req('/search')).text, near = (await f.req('/search?near=1')).text; assert.ok(all.includes('希望 毎日少しずつ') && all.includes('希望 週に1回くらい') && all.includes('希望のペースが近い人')); assert.ok(near.includes(a.id) && !near.includes(b.id)); assert.ok((await f.req(`/u/${a.id}`)).text.includes('<dd>毎日少しずつ</dd>'));
  await set(b, 'でたらめ'); assert.equal(k.q('SELECT wish FROM profiles WHERE user_id=?', b.id)[0].wish, '決めていない'); await set(f, '決めていない'); assert.ok((await f.req('/search?near=1')).text.includes(b.id), '決めていない人の絞り込みは効かない');
  await a.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT wish FROM profiles WHERE user_id=?', a.id)[0].wish, '');
});
test('TC-263 マイページの「連絡のペース」: 相手からの見え方、次に新しくなる日、自分だけに見える記録', async () => {
  const { k, f, v } = await world(3, { late: 5 }), t0 = (await f.req('/me/pace')).text; assert.match(t0, /次に新しくなる日 3月1日(?!\(月\))/, '月曜の計算がまだのとき'); await run(k); const t = (await f.req('/me/pace')).text;
  assert.match(t, /次に新しくなる日 3月8日\(月\)/); assert.ok(t.includes(`<b>${PACE_TALK[1]}</b>`)); assert.match(t, /真ん中の値で約5時間/); assert.deepEqual([...t.matchAll(/<li><b>(\d+)<\/b>/g)].map((x) => Number(x[1])), [12, 21, 21, 0]); assert.match((await f.req('/me')).text, /連絡のペース<\/span><small>見せています/);
  const n = (await v.req('/me/pace')).text; assert.ok(n.includes(ONLY)); assert.match(n, /2週間がたち、5往復以上の会話が3件以上/); assert.match(n, /まだありません/);
  const w = await k.person('m', { upto: 'approved' }); await show(w); assert.match((await w.req('/start/status')).text, /href="\/me\/pace"/, '順番待ちの人も取り消せる'); await w.req('/me/pace', {}); assert.equal(w.row().pace_ok, null);
});
test('TC-264 計算は少しずつ進め、終わったらその週は読まない。数えている間に同意が外れたら書かない', async () => {
  const { k } = await world(7); assert.equal(LIMITS.pacesPerRun, 5); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 5); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 9); assert.equal(k.q("SELECT v FROM settings WHERE k='pace'")[0].v, '2027-03-01');
  k.e.db.exec('DELETE FROM paces'); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 0, '同じ週には動かない');
  for (const how of ['やめた', '入れ直した']) { const w = await world(), db = w.k.deps().db; w.k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { if (/^INSERT INTO paces/.test(s)) w.k.e.db.exec(how === 'やめた' ? 'UPDATE users SET pace_ok=NULL, pace_at=NULL' : `UPDATE users SET pace_at=${MON + 1}`); return t.prepare(s); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) }); await countPaces(w.k.deps()); assert.equal(w.k.q('SELECT * FROM paces').length, 0, how); }
});
test('TC-267 1人の会話がとても多くても、読むのは最近の30件まで', async () => {
  const { k, f } = await world(0); for (let i = 0; i < LIMITS.paceTalks + 2; i++) { const id = `zz${i}`, [a, b] = [f.id, id].sort(); k.e.db.prepare("INSERT INTO users (id,member_no,email_hash,email_enc,gender,age_status,pace_ok,pace_at,created_at) VALUES (?1,?1,?1,'','m','approved',?2,?3,0)").run(id, PACE_TERMS, MON - 20 * D);
    k.e.db.prepare('INSERT INTO matches (id,a_id,b_id,created_at,last_at) VALUES (?,?,?,0,?)').run('t' + id, a!, b!, i); say(k, 't' + id, { id }, MON - D); say(k, 't' + id, f, MON - D + H); }
  assert.deepEqual([...(await f.req('/me/pace')).text.matchAll(/<li><b>(\d+)<\/b>/g)].map((x) => Number(x[1])), [0, 0, LIMITS.paceTalks, 0]); assert.equal(LIMITS.paceTalks, 30);
});
test('TC-265 最初の画面、規約、プライバシーポリシー、安全への取り組みの文が、連絡のペースの作りと合う', async () => {
  const k = await kit(), get = async (p: string) => (await k.adm(p)).text, top = await get('/'), pr = await get('/privacy'), te = await get('/terms'), sa = await get('/safety');
  for (const w of ['いいねの前に、ペースが分かる', '送った時刻は見せません', '返事をせかしません', '見せることに同意した会員どうしで、会話がたまると出ます']) assert.ok(top.includes(w), w); for (const w of ['同意する前の分は含みません', 'やり取りと返事の目安(4段階)と、計算した日', '数えた回数や時間は保存しません', '自分も見せている異性の会員に見えます']) assert.ok(pr.includes(w), w);
  assert.match(te, /連絡のペースは、見せることに二人とも別に同意した会話だけ[\s\S]*本文は開きません[\s\S]*いつでも取り消せます/); assert.match(sa, /送った時刻、件数、話している人数、返信率、既読は見せません/);
});
test('TC-266 同意の文を変えたら、番号も上げる。上げ忘れると、このテストが落ちる', async () => {
  const k = await kit(), f = await k.person('f'), t = (await f.req('/me/pace')).text.match(/<div class="talkuse">[\s\S]*?<\/dl>/)![0].replace(/<[^>]+>/g, '|').replaceAll(defaultConfig.operator.mail, ''); let h = 0; for (const ch of t) h = (Math.imul(h, 31) + ch.codePointAt(0)!) | 0;
  assert.deepEqual([PACE_TERMS, h], [1, 633399595]);
});
