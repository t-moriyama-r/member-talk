import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS, PACE_REPLY, PACE_TALK, PACE_TERMS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { countPaces, levelsOf, median, pairRecord, talksOf, weekStart, weeksOf, type Talk } from '../src/pace.ts';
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

test('TC-248 連絡のペースを見せることへの同意は、規約とも会話のデータとも別で、任意。最初は外れていて、目的からやめ方までの説明がある', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'profile' }); await f.req('/start/profile', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから' });
  assert.equal((await f.req('/start/privacy', { talk_ok: defaultConfig.talkUse })).to, '/start/pace'); assert.equal(f.row().pace_ok, null, 'ほかの同意では入らない');
  const t = (await f.req('/start/pace')).text; assert.match(t, /name="pace_ok"/); assert.ok(!/name="pace_ok"[^>]*checked/.test(t));
  for (const w of ['同意しなくても、さがす、いいね、メッセージは同じように使えます', '連絡のペースが合う相手をさがすため', '数えるもの', '二人とも同意したあとに送った', '同意しないとき', 'ふたりの記録は見られません', '最長30日', '次の月曜に計算し直します', '本文は開きません', '使う会話', '相手も同意している、続いている会話だけ', '見せるもの', '4段階', '見せる相手', '自分のペースも見せている異性の会員', '見せないもの', 'ほかの人との会話の、送った時刻、件数、話している人数、返信率', '期間', '直近4週間', 'やめるとき', 'いつでも外せます', '問い合わせ', defaultConfig.operator.mail]) assert.ok(t.includes(w), w);
  for (const x of ['1 ', 'on', String(PACE_TERMS + 1), '']) { await f.req('/start/pace', { pace_ok: x }); assert.equal(f.row().pace_ok, null, `見せていない文への同意は受け取らない: ${x}`); }
  assert.equal((await f.req('/start/pace', {})).to, '/start/age'); assert.equal(f.row().pace_ok, null); await f.req('/start/pace', agree); assert.equal(f.row().pace_ok, PACE_TERMS); assert.equal(f.row().pace_at, k.clock.t);
  const g = await k.person('f'); assert.equal(g.row().pace_ok, null, '飛ばしても登録できる'); assert.equal((await g.req('/search')).status, 200); assert.ok(!/name="pace_ok"[^>]*checked/.test((await g.req('/me/pace')).text));
});
test('TC-249 二人とも同意した会話の、同意したあとの分だけを数える', async () => {
  const a = await world(); await run(a.k); const t = await a.look(); assert.ok(t.includes(`<b>${PACE_TALK[1]}</b>`)); assert.ok(t.includes(`<b>${PACE_REPLY[0]}</b>`)); assert.ok(!t.includes(ONLY));
  const b = await world(); b.k.e.db.prepare('UPDATE users SET pace_ok=NULL, pace_at=NULL WHERE id=?').run(b.men[0]!.id); await run(b.k); assert.ok((await b.look()).includes(ONLY), '相手の1人が同意していなければ、その会話は数えない');
  const c = await world(3, {}, false); c.k.clock.t = MON - 14 * D; await show(c.f, c.v, ...c.men); c.k.e.db.prepare('DELETE FROM messages WHERE created_at>?').run(MON - 14 * D); at(c.k, MON + H); await run(c.k); assert.ok((await c.look()).includes(ONLY), '同意する前の分は数えない');
  for (const side of ['a_id', 'b_id']) { // 同意の時刻も、文の番号も、IDの並びのどちら側でも効く
    for (const [who, set] of [['相手', `pace_at=${MON - 2 * D}`], ['相手', `pace_ok=${PACE_TERMS + 1}`]] as const) { const e = await world(), id = e.men[0]!.id, want = side === 'a_id' ? '0' : 'zzzz'; e.k.e.db.exec(`PRAGMA foreign_keys=OFF; UPDATE messages SET sender_id='${want}' WHERE sender_id='${id}'; UPDATE users SET id='${want}', ${set} WHERE id='${id}'; UPDATE OR REPLACE matches SET a_id=MIN('${want}','${e.f.id}'), b_id=MAX('${want}','${e.f.id}') WHERE a_id='${id}' OR b_id='${id}'`); assert.equal(e.k.q(`SELECT COUNT(*) AS n FROM matches WHERE ${side}=?`, want)[0].n, 1); await run(e.k); assert.ok((await e.look()).includes(ONLY), who + side + set); }
  }
  const g = await world(); g.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 14 * D + 1, g.f.id); await run(g.k); assert.ok((await g.look()).includes(ONLY), '同意から2週間たつまで出さない'); g.k.e.db.prepare('UPDATE users SET pace_at=? WHERE id=?').run(MON - 14 * D, g.f.id); g.k.e.db.exec("DELETE FROM paces; DELETE FROM settings WHERE k='pace'"); await run(g.k); assert.ok(!(await g.look()).includes(ONLY));
  const h = await world(); h.k.e.db.prepare('UPDATE matches SET ended_at=? WHERE id=?').run(MON, h.ids[0]!); await run(h.k); assert.ok((await h.look()).includes(ONLY), '終わった会話は数えない');
});
test('TC-250 本文を一度も開かずに数える。本文のある行も読まない', async () => {
  const { k, f, men, ids, look } = await world(), sql: string[] = [], db = k.deps().db; k.e.db.exec("UPDATE messages SET body_enc='こわれた本文'"); await k.pay(men[0]!); let opened = 0; const open = k.keys.open.bind(k.keys);
  k.keys.open = async (...x) => { opened++; return open(...x); }; k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { sql.push(s); return t.prepare(s); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) });
  await run(k); await f.req('/me/pace'); await pairRecord(k.deps(), f.id, ids[0]!); sql.push('--'); assert.ok(!(await look()).includes(ONLY)); assert.equal(opened, 0);
  const mine = sql.filter((s) => /\bmessages\b/.test(s)); assert.equal(new Set(mine).size, 3); for (const s of mine) { assert.ok(!/body_enc|\*/.test(s)); const plan = k.q('EXPLAIN QUERY PLAN ' + s, f.id, 0, k.clock.t, ...(s.includes('?4') ? [ids[0]!] : [])).map((r) => r.detail).filter((x) => /\bx\b/.test(x)); assert.ok(plan.length && plan.every((x) => /COVERING INDEX messages_time/.test(x)), plan.join()); }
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
  const t = men[0]!.row().pace_at; await show(men[0]!); assert.equal(men[0]!.row().pace_at, t, '入れたまま保存しても、数え直しにならない'); k.e.db.prepare('UPDATE users SET pace_ok=? WHERE id=?').run(PACE_TERMS - 1, men[1]!.id); k.e.db.prepare("UPDATE paces SET talk=0, reply=0 WHERE user_id=?").run(men[1]!.id); await show(men[1]!); assert.equal(men[1]!.row().pace_at, k.clock.t, '文が変わったあとの同意は、その時刻から'); assert.equal(k.q('SELECT * FROM paces WHERE user_id=?', men[1]!.id).length, 0, '前の同意で出した目安は使わない');
  const never = await k.person('f'); assert.equal((await never.req('/me/pace', {})).to, '/me/pace', '同意していない人に「やめました」と出さない'); await men[0]!.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT * FROM paces WHERE user_id=?', men[0]!.id).length, 0); assert.deepEqual([men[0]!.row().pace_ok, men[0]!.row().pace_at], [null, null]);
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
  k.e.db.exec('DELETE FROM matches WHERE ended_at IS NOT NULL'); assert.ok((await m.req(`/u/${f.id}`)).text.includes(ONLY), '会話の行が消える時期(会話のデータへの同意で変わる)で、表示が変わらない'); assert.ok((await f.req(`/u/${m.id}`)).text.includes(ONLY));
  await m.req(`/u/${f.id}/like`, {}); for (const u of [`/u/${f.id}`, '/likes?t=sent']) { const r = await m.req(u); assert.ok(r.text.includes(f.id)); none(r.text, 'いいねし直したあと ' + u); }
  const b = men[1]!; await b.req(`/u/${f.id}/block`, {}); await b.req(`/me/blocks/${k.q('SELECT id FROM blocks')[0].id}/delete`, {}); await run(k); for (const u of ['/search', `/u/${f.id}`]) { const r = await b.req(u); assert.ok(r.text.includes(f.id)); none(r.text, 'ブロックを取り消したあと ' + u); }
  assert.equal(k.q('SELECT * FROM parted').length, 2); await m.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT * FROM parted').length, 1, '退会したら消える'); const g = men[2]!; await g.req('/me/leave', { sure: '1' }); assert.equal((await f.req(`/u/${g.id}/block`, {})).status, 200); assert.equal(k.q('SELECT * FROM parted').length, 1, '退会した相手をあとからブロックしても、組を残さない');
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
test('TC-268 数える期間の境目: 4週前の月曜0時ちょうどから、今週の月曜0時の直前まで。同意と同じ時刻の分は数えない', async () => {
  for (const [first, last, ok] of [[-28 * D, -1, true], [-28 * D - 1, -1, false], [-28 * D, 0, false]] as const) {
    const w = await world(3, { days: 0 }); w.k.e.db.prepare('UPDATE users SET pace_at=0'); w.k.e.db.exec('UPDATE users SET pace_at=0 WHERE pace_ok IS NOT NULL; UPDATE matches SET created_at=0'); for (const [i, m] of w.men.entries()) for (let j = 0; j < 10; j++) say(w.k, w.ids[i]!, j % 2 ? w.f : m, MON + (j === 0 ? first : j === 9 ? last : -14 * D + j)); await run(w.k); assert.equal(!(await w.look()).includes(ONLY), ok, `${first} ${last}`);
  }
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m), t = k.clock.t; await show(f, m); say(k, id, m, t); say(k, id, f, t + 1); assert.deepEqual(await pairRecord(k.deps(), f.id, id), [0, 0, 0, 0]); say(k, id, m, t + 2); say(k, id, f, t + 3); k.tick(10); assert.deepEqual(await pairRecord(k.deps(), f.id, id), [0, 0, 0, 1]);
});
test('TC-258 通報やブロックのあった会話は、どの数字にも使わない。通報された人から見ると、相手が見せるのをやめたときと同じになる', async () => {
  for (const by of ['f', 'm']) { const w = await world(); await (by === 'f' ? w.f : w.men[0]!).req(`/u/${by === 'f' ? w.men[0]!.id : w.f.id}/block`, {}); await run(w.k); assert.ok((await w.look()).includes(ONLY), by); }
  const view = async (how: '通報' | 'やめた' | 'なし') => { // 男性の1人が通報するか、見せるのをやめたとき、女性の画面に出るもの
    const w = await world(), m = w.men[0]!, out: string[] = []; if (how === '通報') await m.req(`/u/${w.f.id}/report`, { category: 'その他' }); if (how === 'やめた') await m.req('/me/pace', {});
    const look = async () => { out.push((await w.f.req('/me/pace')).text); for (const id of w.ids) out.push((await w.f.req(`/talk/${id}?pace=1`)).text.match(/<main>[\s\S]*<\/main>/)![0]); }; await look(); await run(w.k); await look();
    await w.f.req(`/talk/${w.ids[0]}/end`, {}); w.k.e.db.prepare('UPDATE paces SET talk=1, reply=0 WHERE user_id=?').run(m.id); await w.f.req(`/u/${m.id}/like`, {}); out.push(boxOf((await w.f.req(`/u/${m.id}`)).text)); // 終えてからいいねし直しても、見分けられない
    w.k.e.db.exec('DELETE FROM matches WHERE ended_at IS NOT NULL'); const to = (await m.req(`/u/${w.f.id}/like`, {})).to!; assert.match(to, /^\/talk\//); out.push((await w.f.req(to)).text.match(/<main>[\s\S]*<\/main>/)![0]); // またマッチしても、見分けられない
    let n = 0; const ids = new Map<string, string>(); return out.map((t) => t.replace(/[\w-]{22}/g, (x) => ids.get(x) ?? (ids.set(x, `ID${n++}`), ids.get(x)!)));
  };
  const told = await view('通報'), quit = await view('やめた'), calm = await view('なし'); assert.deepEqual(told, quit); assert.notDeepEqual(told, calm); assert.ok(!told[1]!.includes('ふたりのペース') && told[2]!.includes('ふたりのペース')); assert.ok(told[4]!.includes(ONLY) && !calm[4]!.includes(ONLY));
  const w = await world(), m = w.men[0]!; await w.k.pay(m); assert.match((await m.req(`/talk/${w.ids[0]}?pace=1`)).text, /ふたりのペース/); assert.match((await m.req(`/u/${w.f.id}/report`)).text, /見せるのをやめたときと同じように見えます/); await m.req(`/u/${w.f.id}/report`, { category: 'その他' }); assert.ok(!(await m.req(`/talk/${w.ids[0]}?pace=1`)).text.includes('ふたりのペース'), '通報した人の画面からも消える');
  const z = await world(1), y = z.men[0]!; await z.f.req(`/talk/${z.ids[0]}/end`, {}); assert.equal(z.k.q('SELECT no_use FROM parted')[0].no_use, 0); await y.req(`/u/${z.f.id}/report`, { category: 'その他' }); assert.equal(z.k.q('SELECT no_use FROM parted')[0].no_use, 1, '会話が終わったあとの通報も、次の会話に引き継ぐ');
});
test('TC-259 メールと管理画面に、連絡のペースのことを出さない', async () => {
  const { k, f, v, ids } = await world(); k.e.db.exec("UPDATE users SET seen_day='2027-02-20'"); k.e.db.prepare('UPDATE matches SET last_at=?, last_sender=? WHERE id=?').run(MON, f.id, ids[0]!); for (let i = 0; i < 12; i++) { k.clock.t += H; await housekeeping(k.deps()); } assert.equal(k.q('SELECT COUNT(*) AS n FROM paces WHERE talk IS NOT NULL')[0].n, 1, '定期処理で計算する'); assert.ok(k.mails.some((m) => m.subject === 'お知らせがあります'), '新着のお知らせも見る'); for (const m of k.mails) assert.ok(!/ペース|往復|目安/.test(m.subject + m.text), m.subject);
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
  const shut = (await f.req(`/talk/${id}`)).text; assert.ok(shut.includes(`href="/talk/${id}?pace=1"`)); assert.ok(!shut.includes('class="bars"'), '開くまで数えない'); const t = (await f.req(u)).text; assert.deepEqual([...t.matchAll(/<\/i>(\d+)<i class="vh">往復/g)].map((x) => x[1]), ['0', '0', '0', '3']); assert.match(t, /ふたりにだけ見えます。どちらの返事が遅いかは出しません/); for (const x of ['3週前', '2週前', '先週', '今週']) assert.ok(t.includes(x));
  assert.ok(!(await m.req(u)).text.includes('ふたりのペース')); await k.pay(m); k.e.db.prepare('UPDATE users SET pace_ok=? WHERE id=?').run(PACE_TERMS + 1, m.id); assert.ok(!(await m.req(u)).text.includes('ふたりのペース'), '自分の同意が前の文'); k.e.db.prepare('UPDATE users SET pace_ok=? WHERE id=?').run(PACE_TERMS, m.id); assert.ok((await m.req(u)).text.includes('ふたりのペース')); assert.equal((await g.req(u)).status, 403); await m.req('/me/pace', {}); assert.ok(!(await f.req(u)).text.includes('ふたりのペース'), 'やめたらすぐに消える');
});
test('TC-262 希望する連絡のペースは本人が選び、登録した日から見える。「希望のペースが近い人」は、同じか1つ隣の希望の人だけにする', async () => {
  const k = await kit(), f = await k.person('f'), a = await k.person('m', { nickname: 'あ' }), b = await k.person('m', { nickname: 'い' }), set = (p: P, wish: string) => p.req('/me/edit', { nickname: p === a ? 'あさん' : p === b ? 'いさん' : 'みな', area: '23区 西部', style: 'まずはメッセージから', wish });
  assert.match((await f.req('/me/edit')).text, /value="決めていない" checked/); assert.ok(!(await f.req('/search')).text.includes('希望のペースが近い人'), '決めていない人には出さない'); await set(a, '毎日少しずつ'); await set(b, '週に1回くらい'); await set(f, '毎日少しずつ');
  const all = (await f.req('/search')).text, near = (await f.req('/search?near=1')).text; assert.ok(all.includes('希望 毎日少しずつ') && all.includes('希望 週に1回くらい') && all.includes('希望のペースが近い人')); assert.ok(near.includes(a.id) && !near.includes(b.id)); assert.ok((await f.req(`/u/${a.id}`)).text.includes('<dd>毎日少しずつ</dd>'));
  await set(b, 'でたらめ'); assert.equal(k.q('SELECT wish FROM profiles WHERE user_id=?', b.id)[0].wish, '決めていない'); await set(f, '決めていない'); assert.ok((await f.req('/search?near=1')).text.includes(b.id), '決めていない人の絞り込みは効かない');
  await set(f, '2〜3日に1回'); const mid = (await f.req('/search?near=1')).text; assert.ok(mid.includes(a.id) && !mid.includes(b.id), '隣は入り、決めていない人は入らない'); await a.req('/me/leave', { sure: '1' }); assert.equal(k.q('SELECT wish FROM profiles WHERE user_id=?', a.id)[0].wish, '');
});
test('TC-263 マイページの「連絡のペース」: 相手からの見え方、次に新しくなる日、自分だけに見える記録', async () => {
  const { k, f, v } = await world(3, { late: 5 }), t0 = (await f.req('/me/pace')).text; assert.match(t0, /次に新しくなる日 3月1日(?!\(月\))/, '月曜の計算がまだのとき'); await run(k); const t = (await f.req('/me/pace')).text;
  assert.match(t, /次に新しくなる日 3月8日\(月\)/); assert.ok(t.includes(`<b>${PACE_TALK[1]}</b>`)); assert.match(t, /真ん中の値で約5時間/); assert.deepEqual([...t.matchAll(/<\/i>(\d+)<i class="vh">往復/g)].map((x) => Number(x[1])), [12, 21, 21, 0]); assert.match((await f.req('/me')).text, /連絡のペース<\/span><small>見せています/);
  const n = (await v.req('/me/pace')).text; assert.ok(n.includes(ONLY)); assert.match(n, /2週間がたち、5往復以上の会話が3件以上/); assert.match(n, /まだありません/);
  const w = await k.person('m', { upto: 'approved' }); await show(w); assert.match((await w.req('/start/status')).text, /href="\/me\/pace"/, '順番待ちの人も取り消せる'); await w.req('/me/pace', {}); assert.equal(w.row().pace_ok, null);
});
test('TC-264 計算は少しずつ進め、終わったらその週は読まない。数えている間に同意が外れたら書かない', async () => {
  const { k } = await world(7); assert.equal(LIMITS.pacesPerRun, 5); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 5); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 9); assert.equal(k.q("SELECT v FROM settings WHERE k='pace'")[0].v, '2027-03-01');
  k.e.db.exec('DELETE FROM paces'); await countPaces(k.deps()); assert.equal(k.q('SELECT * FROM paces').length, 0, '同じ週には動かない');
  const hook = (w: Awaited<ReturnType<typeof world>>, when: RegExp, act: () => void) => { const db = w.k.deps().db; w.k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { if (when.test(s)) act(); return t.prepare(s); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) }); };
  for (const how of ['やめた', '入れ直した']) for (const when of [/^INSERT INTO paces/, /^UPDATE paces SET talk/]) { const w = await world(); hook(w, when, () => w.k.e.db.exec(how === 'やめた' ? 'UPDATE users SET pace_ok=NULL, pace_at=NULL' : `UPDATE users SET pace_at=${MON + 1}`)); await countPaces(w.k.deps()); assert.equal(w.k.q('SELECT * FROM paces WHERE talk IS NOT NULL').length, 0, how); }
  const w = await world(7); let bad = 0; hook(w, /group_concat/, () => { if (bad++ === 0) throw new Error('読めない'); }); await run(w.k); w.k.clock.t += H; await run(w.k); assert.equal(w.k.q('SELECT * FROM paces').length, 9, '1人の計算に失敗しても、ほかの人は進む'); assert.ok(bad >= 10); assert.equal(w.k.q('SELECT * FROM paces WHERE talk IS NOT NULL').length, 1, '失敗した人は、あとの回でやり直す'); assert.equal(w.k.q("SELECT * FROM paces WHERE day='2027-03-01'").length, 9);
  for (const n of [4, 7]) { const w = await world(n); let once = true; hook(w, /group_concat/, () => { if (once && w.k.q("SELECT COUNT(*) AS n FROM paces")[0].n >= n + 2) { once = false; throw new Error('読めない'); } }); await run(w.k); assert.equal(once, false); assert.equal(w.k.q("SELECT * FROM paces WHERE day<'2027-03-01'").length, 1, '最後の回で失敗した人'); w.k.clock.t += H; await run(w.k); assert.equal(w.k.q("SELECT * FROM paces WHERE day<'2027-03-01'").length, 0, '次の時間にやり直す'); assert.ok(!(await w.look()).includes(ONLY)); assert.equal(w.k.q("SELECT v FROM settings WHERE k='pace'")[0].v, '2027-03-01'); }
  const q = await world(0); q.k.e.db.exec("UPDATE users SET pace_ok=NULL"); for (let i = 0; i < 20; i++) q.k.e.db.prepare("INSERT INTO users (id,member_no,email_hash,email_enc,pace_ok,pace_at,created_at) VALUES (?1,?1,?1,'',?2,0,0)").run(`u${i}`, PACE_TERMS);
  for (let wk = 0; wk < 2; wk++) { at(q.k, MON + wk * 7 * D + H); await countPaces(q.k.deps()); await countPaces(q.k.deps()); } assert.equal(q.k.q('SELECT * FROM paces').length, 20, '1週間で回り切らなくても、後回しの人から進む');
});
test('TC-267 1人の会話がとても多くても、読むのは最近の30件まで', async () => {
  const { k, f } = await world(0); for (let i = 0; i < LIMITS.paceTalks + 2; i++) { const id = `zz${i}`, [a, b] = [f.id, id].sort(); k.e.db.prepare("INSERT INTO users (id,member_no,email_hash,email_enc,gender,age_status,pace_ok,pace_at,created_at) VALUES (?1,?1,?1,'','m','approved',?2,?3,0)").run(id, PACE_TERMS, MON - 20 * D);
    k.e.db.prepare('INSERT INTO matches (id,a_id,b_id,created_at,last_at) VALUES (?,?,?,0,?)').run('t' + id, a!, b!, i); if (i < 2) for (let j = 0; j < 50; j++) say(k, 't' + id, j % 2 ? f : { id }, MON - D + j); say(k, 't' + id, { id }, MON - D); say(k, 't' + id, f, MON - D + H); }
  assert.deepEqual([...(await f.req('/me/pace')).text.matchAll(/<\/i>(\d+)<i class="vh">往復/g)].map((x) => Number(x[1])), [0, 0, LIMITS.paceTalks, 0]); assert.equal(LIMITS.paceTalks, 30);
  const n = LIMITS.paceMessages, all = talksOf([{ start: 0, log: Array.from({ length: n }, (_, i) => `${i % 2 ? '+' : '-'}${MON - 2 * D + i}`).join('') }])[0]!; assert.equal(all.start, MON - 2 * D, '上限まで読んだときは、読めたところから割る'); assert.equal(all.trips.length, n / 2);
  const w = await world(1, { days: 0 }), id = w.ids[0]!, put = w.k.e.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)'); w.k.e.db.exec('BEGIN'); for (let i = 0; i < n + 10; i++) put.run(id, i % 2 ? w.f.id : w.men[0]!.id, '', i < 10 ? MON - 10 * D + i : MON - D + i); w.k.e.db.exec('COMMIT'); assert.deepEqual(await pairRecord(w.k.deps(), w.f.id, id), [0, 5, n / 2, 0], '本人が開く記録は、1,000通で切らない'); const seen: number[] = [], db = w.k.deps().db; w.k.over.db = new Proxy(db, { get: (t, p) => (p === 'prepare' ? (s: string) => { const st = t.prepare(s); return /group_concat/.test(s) ? { bind: (...a: any[]) => ({ all: async () => { const r = await st.bind(...a).all<{ start: number; log: string }>(); seen.push(talksOf(r.results)[0]!.start); return r; } }) } : st; } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) }); w.k.e.db.prepare('UPDATE users SET pace_at=pace_at WHERE id=?').run(w.f.id); await countPaces(w.k.deps()); assert.ok(seen.length >= 2 && seen.every((x) => x === MON - D + 10), '目安の計算では、古いほうから捨てる');
});
test('TC-265 最初の画面、規約、プライバシーポリシー、安全への取り組みの文が、連絡のペースの作りと合う', async () => {
  const k = await kit(), get = async (p: string) => (await k.adm(p)).text, top = await get('/'), pr = await get('/privacy'), te = await get('/terms'), sa = await get('/safety');
  for (const w of ['いいねの前に、ペースが分かる', '送った時刻は見せません', '返事をせかしません', '見せることに同意した会員どうしで、会話がたまると出ます']) assert.ok(top.includes(w), w); for (const w of ['同意する前の分は含みません', 'やり取りと返事の目安(4段階)と、計算した日', '数えた回数や時間は保存しません', '自分も見せている異性の会員に見えます']) assert.ok(pr.includes(w), w);
  assert.match(te, /連絡のペースは、見せることに二人とも別に同意した会話だけ[\s\S]*本文は開きません[\s\S]*いつでも取り消せます/); assert.match(sa, /ほかの人との会話の、送った時刻、件数、話している人数は見せません。返信率と既読は、会話の相手にも見せません/);
});
test('TC-266 同意の文を変えたら、番号も上げる。上げ忘れると、このテストが落ちる', async () => {
  const k = await kit(), f = await k.person('f'), t = (await f.req('/me/pace')).text.match(/<div class="talkuse">[\s\S]*?<\/dl>/)![0].replace(/<[^>]+>/g, '|').replaceAll(defaultConfig.operator.mail, ''); let h = 0; for (const ch of t) h = (Math.imul(h, 31) + ch.codePointAt(0)!) | 0;
  assert.deepEqual([PACE_TERMS, h], [1, 359167466]);
});
