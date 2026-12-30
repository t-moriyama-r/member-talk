import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { kit } from './kit.ts';

const use = { ...defaultConfig, talkUse: '使いやすさの改善' }, off = { ...defaultConfig, talkUse: '' };
const talks = (k: Awaited<ReturnType<typeof kit>>) => k.q('SELECT * FROM messages').length;

test('TC-120 論理削除: 会話を終えると両方の画面から消え、行は印を付けて残る。同意がなければ7日で消える', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await f.req(`/talk/${id}/end`, {});
  assert.equal((await f.req(`/talk/${id}`)).status, 403); assert.ok(k.q('SELECT ended_at FROM matches')[0].ended_at); assert.equal(talks(k), 1); k.tick(8 * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 0);
});
test('TC-121 会話を残すのは、二人とも別に同意した分だけ。同意は最初は外れていて、目的が決まるまで画面に出ない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), g = await k.person('f'), ids = [await k.match(f, m), await k.match(g, m)]; for (const [p, id] of [[f, ids[0]], [g, ids[1]]] as const) await p.req(`/talk/${id}`, { text: 'a' });
  k.over.config = off; assert.ok(!(await f.req('/me/privacy')).text.includes('talk_ok')); await f.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); assert.equal(f.row().talk_ok, null, '目的がないうちは、送られても同意にしない');
  k.over.config = use; const t = (await f.req('/me/privacy')).text; assert.match(t, /使いやすさの改善/); assert.ok(!/name="talk_ok"[^>]*checked/.test(t));
  await f.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); await m.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); for (const [p, id] of [[f, ids[0]], [g, ids[1]]] as const) await p.req(`/talk/${id}/end`, {}); k.tick(8 * k.DAY); await housekeeping(k.deps());
  assert.deepEqual(k.q('SELECT id FROM matches').map((x) => x.id), [ids[0]], '片方だけの同意では残さない'); assert.equal((await f.req(`/talk/${ids[0]}`)).status, 403, '残していても、画面には出ない');
  k.over.config = off; k.tick(3600000); await housekeeping(k.deps()); assert.equal(talks(k), 0, '目的を取り下げたら残さない');
});
test('TC-122 会話の同意を取り消すと、残していた会話も消える。期限が来ても消える', async () => {
  for (const how of ['取り消し', '期限']) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); k.over.config = use; await f.req(`/talk/${id}`, { text: 'a' }); for (const p of [f, m]) await p.req('/me/privacy', { talk_ok: k.deps().config.talkUse }); await f.req(`/talk/${id}/end`, {}); k.tick(8 * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 1);
    if (how === '取り消し') { const s = await k.login(m.email); await s.req('/me/privacy', {}); await housekeeping(k.deps()); assert.equal(talks(k), 0, how); }
    else { k.tick((LIMITS.keptTalkDays - 9) * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 1); k.tick(2 * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 0, how); }
  }
});
test('TC-123 退会した人の会話を残すとき、7日を過ぎたら、だれの会話かを示すものは残らない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m', { nickname: 'けすひと' }), id = await k.match(f, m), hash = await k.keys.hash('email', m.email); k.over.config = use; await f.req(`/talk/${id}`, { text: 'a' }); for (const p of [f, m]) await p.req('/me/privacy', { talk_ok: k.deps().config.talkUse });
  await m.req('/me/leave', { sure: '1' }); k.tick(8 * k.DAY); await housekeeping(k.deps()); assert.equal(talks(k), 1); for (const { name } of k.q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) { const s = JSON.stringify(k.q(`SELECT * FROM ${name}`)); for (const x of [hash, 'けすひと']) assert.ok(!s.includes(x), `${name} に残っている`); } assert.ok(!JSON.stringify(k.q('SELECT * FROM users')).includes(m.no), '操作の記録の会員番号から、会話へたどれない');
});
test('TC-124 相手が退会しても、7日以内なら会話を添えて通報でき、強制退会で登録し直しも止まる。8日目からは通報できない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); await m.req(`/talk/${id}`, { text: 'ひどい言葉' }); await m.req('/me/leave', { sure: '1' });
  assert.equal((await f.req(`/u/${m.id}`)).status, 403); assert.match((await f.req('/talk')).text, /終わった会話/); k.tick(6 * k.DAY); await housekeeping(k.deps()); await f.req(`/u/${m.id}/report`, { category: 'その他', attach: '20' });
  const r = k.q('SELECT * FROM reports')[0]; assert.match((await k.adm(`/admin/reports/${r.id}`)).text, /ひどい言葉/); await k.adm(`/admin/reports/${r.id}`, { do: 'ban' }); assert.equal((await k.login(m.email)).s.token, undefined);
  const g = await k.person('f'), x = await k.person('m'); await k.match(g, x); await x.req('/me/leave', { sure: '1' }); k.tick(7 * k.DAY + 1000); assert.equal((await g.req(`/u/${x.id}/report`)).status, 403, '定期処理の前でも開けない'); assert.ok(!(await g.req('/talk')).text.includes('終わった会話'));
});
test('TC-125 ブロックは、相手が退会して登録し直しても続く。登録し直したことも分からない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m', { nickname: 'もとの名前' }); await f.req(`/u/${m.id}/block`, {}); await m.req('/me/leave', { sure: '1' }); k.tick(8 * k.DAY); await housekeeping(k.deps()); const list = (await f.req('/me/blocks')).text; assert.match(list, /もとの名前/);
  const n = await k.login(m.email); await n.req('/start/basic', { gender: '男性', birth_year: '1988', adult: '1', married: '1', terms: '1', scan: '1' }); await n.req('/start/profile', { nickname: '新しい名前', area: '23区 西部', style: 'まずはメッセージから' }); await n.req('/start/privacy', {}); k.e.db.prepare("UPDATE users SET age_status='approved', admitted_at=1 WHERE id=?").run(n.id); assert.notEqual(n.id, m.id);
  assert.equal((await n.req(`/u/${f.id}`)).status, 403); assert.equal((await f.req(`/u/${n.id}`)).status, 403); assert.ok(!(await n.req('/search')).text.includes(f.id)); assert.equal((await f.req('/me/blocks')).text, list);
  await f.req(`/me/blocks/${k.q('SELECT id FROM blocks')[0].id}/delete`, {}); assert.equal((await n.req(`/u/${f.id}`)).status, 200, '取り消すと見える');
});
test('TC-126 ブロック: 相手が非表示でも、会話のあとなら記録される。できないときは、できなかったと分かる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), o = await k.person('m'), id = await k.match(f, m); await m.req(`/talk/${id}/end`, {}); await m.req('/me/privacy', { hidden: '1' }); assert.equal((await f.req(`/u/${m.id}`)).status, 403);
  assert.match((await f.req(`/u/${m.id}/block`, {})).text, /ブロックしました/); assert.equal(k.q('SELECT * FROM blocks').length, 1); await o.req('/me/privacy', { hidden: '1' }); assert.equal((await f.req(`/u/${o.id}/block`, {})).status, 403);
});
test('TC-127 停止と警告は、登録し直した人にも効く。退会して戻っていない人は、登録し直しを止める', async () => {
  for (const back of [true, false]) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await m.req('/me/leave', { sure: '1' }); const n = back ? await k.login(m.email) : null; const rid = k.q('SELECT id FROM reports')[0].id;
    await k.adm(`/admin/reports/${rid}`, { do: 'suspend' }); if (n) assert.equal(n.row().status, 'suspended'); else assert.equal((await k.login(m.email)).s.token, undefined);
  }
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await m.req('/me/leave', { sure: '1' }); await k.login(m.email); k.mails.length = 0; await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'warn' }); assert.equal(k.mails.at(-1)?.to, m.email);
});
test('TC-128 通報に添える会話の範囲を選べる。大量に送られても、前の会話を見せられる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); const put = k.e.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)'); const add = async (n: number, t: string) => { for (let i = 0; i < n; i++) put.run(id, m.id, await k.keys.seal('msg:' + id, `${t}${i}。`), k.clock.t); };
  await add(60, 'まえ'); await add(1, 'ひどい言葉'); const seq = k.q('SELECT MAX(seq) AS s FROM messages')[0].s; await add(260, 'うめ草'); const report = async (o: any) => { await f.req(`/u/${m.id}/report`, { category: 'その他', ...o }); return k.q('SELECT * FROM reports ORDER BY rowid DESC')[0]; };
  const n = (r: any) => (r.evidence ? JSON.parse(r.evidence).list.length : 0); assert.equal(n(await report({ attach: '0' })), 0); assert.equal(n(await report({ attach: '9999' })), 0, '決めた件数だけを選べる'); assert.equal(n(await report({ attach: '200' })), 200);
  const r = await report({ attach: '20', near: String(seq) }); assert.equal(n(r), 120); assert.ok(!r.evidence.includes('ひどい言葉'), '暗号化したまま写す'); let all = ''; for (let p = 1; p <= 4; p++) all += (await k.adm(`/admin/reports/${r.id}?p=${p}`)).text; assert.match(all, /ひどい言葉/); assert.match(all, /うめ草259/); assert.ok(!all.includes('うめ草100。'), '選んでいない分は見えない');
  assert.match((await f.req(`/talk/${id}?before=${seq + 5}`)).text, /このあたりの会話を通報する/); assert.match((await f.req(`/u/${m.id}/report?m=${seq}`)).text, /前後50件/);
});
test('TC-129 一度に30件を超えて届いても、間が抜けない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); const got: number[] = []; for (let i = 0; i < 70; i++) { k.tick(1000); if (i === 50) k.tick(700000); await m.req(`/talk/${id}`, { text: `t${i}` }); }
  let after = 0, more = true; while (more) { const r = await f.req(`/talk/${id}/new?after=${after}`); assert.equal(r.status, 200); const s = [...r.text.matchAll(/data-seq="(\d+)"/g)].map((x) => Number(x[1])); got.push(...s); after = s.at(-1)!; more = r.headers.get('x-more') === '1'; }
  assert.equal(got.length, 70); assert.equal(new Set(got).size, 70); assert.equal((await f.req(`/talk/${id}/new?after=${after}`)).status, 204);
});
test('TC-130 公開範囲を決めるまで、ほかの会員に見えない。登録の途中で、知人を外せる', async () => {
  const k = await kit(), m = await k.person('m'), f = await k.person('f', { upto: 'profile' }); await f.req('/start/profile', { nickname: 'みな', area: '23区 西部', style: 'まずはメッセージから' }); assert.equal((await f.req('/start/age')).to, '/start/privacy'); k.e.db.prepare("UPDATE users SET age_status='approved' WHERE id=?").run(f.id); assert.equal((await m.req(`/u/${f.id}`)).status, 403);
  assert.equal((await f.req('/start/privacy', { emails: ['こわれた', m.email] })).status, 400); assert.equal(f.row().privacy_at, null); await f.req('/start/privacy', { emails: [m.email.toUpperCase(), ''] }); assert.ok(f.row().privacy_at); assert.equal((await m.req(`/u/${f.id}`)).status, 403); assert.equal((await (await k.person('m')).req(`/u/${f.id}`)).status, 200);
});
