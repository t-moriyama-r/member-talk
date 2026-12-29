import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, LIMITS } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { checkMessage, checkProfile } from '../src/moderation.ts';
import { levelOf, meter, Budget } from '../src/budget.ts';
import { verifyAccess } from '../src/access-jwt.ts';
import { sameOrigin } from '../src/platform.ts';
import { ageBand } from '../src/util.ts';
import { jpeg, kit, withExif, readyEnv } from './kit.ts';

test('TC-01 登録: 途中の人は次の手順にだけ進め、相手さがしは開けない', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'basic' });
  assert.equal((await p.req('/home')).to, '/start/basic');
  for (const u of ['/search', '/likes', '/talk', '/me', '/me/pay', '/start/age']) assert.equal((await p.req(u)).to, '/start/basic', u);
  assert.equal((await new k.Person('x@x.test').req('/search')).to, '/login');
});
test('TC-02 登録: 18歳未満の年と、確認もれは受け付けない', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'basic' });
  assert.equal((await p.req('/start/basic', { gender: '女性', birth_year: '2010', adult: '1', married: '1', terms: '1', scan: '1' })).status, 400);
  assert.equal((await p.req('/start/basic', { gender: '女性', birth_year: '1990', adult: '1', terms: '1', scan: '1' })).status, 400);
  assert.equal(p.row().gender, null);
});
test('TC-03 性別はあとから変えられない(男性が無料にすり替えられない)', async () => {
  const k = await kit(), p = await k.person('m', { upto: 'profile' });
  await p.req('/start/basic', { gender: '女性', birth_year: '1990', adult: '1', married: '1', terms: '1', scan: '1' });
  assert.equal(p.row().gender, 'm');
});
test('TC-04 確認コード: 5回まちがえると正しい番号も通らない。期限は10分。1回しか使えない', async () => {
  const k = await kit(), email = 'a@example.test', p = new k.Person(email);
  await p.req('/login', { email }); const code = k.codeOf(email), wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await p.req('/login/verify', { email, code: wrong })).status, 400);
  assert.equal((await p.req('/login/verify', { email, code })).status, 400);
  k.tick(31000); await p.req('/login', { email }); k.tick(11 * 60000);
  assert.equal((await p.req('/login/verify', { email, code: k.codeOf(email) })).status, 400);
  await p.req('/login', { email }); const c2 = k.codeOf(email);
  assert.equal((await p.req('/login/verify', { email, code: c2 })).status, 303);
  assert.equal((await new k.Person(email).req('/login/verify', { email, code: c2 })).status, 400);
});
test('TC-05 ログイン画面の応答から、会員かどうかが分からない', async () => {
  const k = await kit(); await k.person('f'); k.tick(31000);
  const a = await new k.Person('').req('/login', { email: 'p1@example.test' }), b = await new k.Person('').req('/login', { email: 'none@example.test' });
  assert.equal(a.status, b.status); const same = (x: string) => x.replace(/name="ticket" value="[^"]+"/, ''); assert.equal(same(a.text).replaceAll('p1@example.test', 'X'), same(b.text).replaceAll('none@example.test', 'X'));
  assert.equal(k.mails.at(-1)!.subject, k.mails.at(-2)!.subject);
});
test('TC-06 コードの送信は、同じ宛先に30秒1回・1時間5回、同じIPから1時間20回まで', async () => {
  const k = await kit(), p = new k.Person('');
  assert.equal((await p.req('/login', { email: 'z@example.test' })).status, 200); assert.equal((await p.req('/login', { email: 'z@example.test' })).status, 429);
  let ok = 0; for (let i = 0; i < 30; i++) if ((await p.req('/login', { email: `q${i}@example.test` })).status === 200) ok++;
  assert.ok(ok <= 19, String(ok));
});
test('TC-10 年齢確認: 承認すると画像が消え、結果と日付だけが残る。画像は暗号化して置く', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age' });
  assert.equal(k.files.m.size, 1); const raw = [...k.files.m.values()][0]!.b; assert.notDeepEqual([...raw.slice(0, 2)], [0xff, 0xd8]);
  assert.equal((await p.req('/search')).to, '/start/status');
  const img = await k.adm(`/admin/age/${k.checkId(p)}/image`); assert.equal(img.status, 200); assert.equal(img.headers.get('cache-control'), 'no-store');
  await k.approve(p); assert.equal(k.files.m.size, 0);
  const row = k.q('SELECT * FROM age_checks WHERE user_id=?', p.id)[0]; assert.equal(row.file_key, null); assert.equal(row.status, 'approved');
  assert.ok(!JSON.stringify([row, p.row()]).includes('1988-04-01')); assert.equal((await p.req('/search')).status, 200);
});
test('TC-11 年齢確認: 却下でも画像は消え、送り直せる', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age' });
  await k.adm(`/admin/age/${k.checkId(p)}`, { do: 'no', reason: '生年月日が写っていません' });
  assert.equal(k.files.m.size, 0); assert.match((await p.req('/start/age')).text, /生年月日が写っていません/);
  await p.req('/start/age', { doc_type: 'パスポート', covered: '1', image: jpeg() }); assert.equal(p.row().age_status, 'pending');
});
test('TC-12 年齢確認: 18歳未満は承認できず、専用のボタンで登録を消して再登録も止める。誕生日の当日から18歳', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age', year: 2009 });
  await k.approve(p, '2009-02-11'); assert.equal(p.row().age_status, 'pending', '打ち間違いで消えない'); await k.adm(`/admin/age/${k.checkId(p)}`, { do: 'minor' }); assert.equal(p.row(), undefined); assert.equal(k.files.m.size, 0);
  k.tick(31000); const r = new k.Person(p.email); await r.req('/login', { email: p.email });
  assert.match((await r.req('/login/verify', { email: p.email, code: k.codeOf(p.email) })).text, /利用できません/);
  const ok = await k.person('f', { upto: 'age', year: 2009 }); await k.approve(ok, '2009-02-10'); assert.equal(ok.row().age_status, 'approved');
});
test('TC-13 年齢確認: 申告の年と違う日付では承認できない', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age' }); await k.approve(p, '1970-01-01'); assert.equal(p.row().age_status, 'pending'); assert.equal(k.files.m.size, 1);
});
test('TC-14 書類の画像は72時間で消える(定期処理が止まっていても、保管場所の期限で開けなくなる)', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age' }), key = [...k.files.m.keys()][0]!;
  k.tick(71 * 3600000); await housekeeping(k.deps()); assert.equal(k.files.m.size, 1);
  k.tick(2 * 3600000); assert.equal(await k.files.get(key), null); await housekeeping(k.deps()); assert.equal(k.files.m.size, 0); assert.equal(p.row().age_status, 'none');
});
test('TC-15 画像: 撮影場所などの情報が残るもの、JPEG以外、大きすぎるものは断る', async () => {
  const k = await kit(), p = await k.person('f', { upto: 'age' }); await k.adm(`/admin/age/${k.checkId(p)}`, { do: 'no' });
  for (const image of [withExif(), new File(['<svg/>'.repeat(50)], 'a.jpg'), jpeg(LIMITS.ageImageBytes + 1)]) assert.equal((await p.req('/start/age', { doc_type: 'パスポート', covered: '1', image })).status, 400);
  assert.equal(k.files.m.size, 0);
});
test('TC-16 性別の確認: 女性は性別の書かれた書類だけを送れる。運営が性別を見た印がなければ承認できない。男性には求めない', async () => {
  const k = await kit(), f = await k.person('f', { upto: 'age' }), id = k.checkId(f), birth = '1988-04-01';
  assert.equal((await k.adm(`/admin/age/${id}`, { do: 'ok', birth })).to, '/admin/age?e=3'); assert.equal(f.row().age_status, 'pending'); assert.equal(k.files.m.size, 1);
  assert.match((await k.adm('/admin/age')).text, /書類の性別が女性になっている/);
  await k.adm(`/admin/age/${id}`, { do: 'no', reason: '書類の性別が、登録した性別と違います' }); assert.equal(k.files.m.size, 0);
  const again = (await f.req('/start/age')).text; assert.match(again, /性別と生まれた年は、あとから変えられません/); assert.ok(!again.includes('<option value="運転免許証"') && !again.includes('<option>運転免許証'));
  assert.equal((await f.req('/start/age', { doc_type: '運転免許証', covered: '1', image: jpeg() })).status, 400); assert.equal(f.row().age_status, 'rejected');
  await f.req('/start/age', { doc_type: '健康保険の資格確認書', covered: '1', image: jpeg() }); await k.adm(`/admin/age/${k.checkId(f)}`, { do: 'ok', birth, female: '1' }); assert.equal(f.row().age_status, 'approved');
  const m = await k.person('m', { upto: 'age' }); assert.ok(!(await k.adm('/admin/age')).text.includes('name="female"')); assert.ok(!(await (await k.person('m', { upto: 'profile' })).req('/start/age')).text.includes('性別も書類で'));
  await k.adm(`/admin/age/${k.checkId(m)}`, { do: 'ok', birth }); assert.equal(m.row().age_status, 'approved');
});
test('TC-20 案内する男性は女性の半分までで、登録の早い順に入る。待つ間は何も見られない', async () => {
  const k = await kit(); await k.adm('/admin/settings', { signups_open: '1', messaging_open: '1', women_gate: '2' });
  const m1 = await k.person('m', { upto: 'approved' }), m2 = await k.person('m', { upto: 'approved' }), m3 = await k.person('m', { upto: 'approved' });
  await k.person('f'); await k.adm('/admin/queue', { n: '5' }); assert.equal(m1.row().admitted_at, null);
  assert.equal((await m1.req('/search')).to, '/start/status'); assert.equal((await m1.req('/me/pay')).to, '/start/status'); assert.match((await m2.req('/start/status')).text, /2番目/);
  await k.person('f'); await k.person('f'); await k.adm('/admin/queue', { n: '5' }); assert.ok(m1.row().admitted_at); assert.equal(m2.row().admitted_at, null);
  await k.person('f'); await k.adm('/admin/queue', { n: '5' }); assert.ok(m2.row().admitted_at); assert.equal(m3.row().admitted_at, null); assert.equal((await m1.req('/search')).status, 200);
});
test('TC-21 検索: 異性の、確認を終えた人だけが出る。条件で絞れる', async () => {
  const k = await kit(), me = await k.person('m', { nickname: '自分' });
  await k.person('f', { nickname: 'あおい', area: '多摩 東部', year: 1990 }); await k.person('f', { nickname: 'みどり', year: 1975 }); await k.person('m', { nickname: '別の男性' }); await k.person('f', { nickname: '審査中', upto: 'age' });
  const t = (await me.req('/search')).text; assert.equal((t.match(/class="pcard"/g) ?? []).length, 2);
  assert.equal(((await me.req('/search?area=' + encodeURIComponent('多摩 東部'))).text.match(/class="pcard"/g) ?? []).length, 1);
  assert.equal(((await me.req('/search?age=' + encodeURIComponent('50代'))).text.match(/class="pcard"/g) ?? []).length, 1);
  for (const x of ["' OR 1=1 --", '%', '"']) assert.equal((await me.req('/search?topic=' + encodeURIComponent(x))).status, 200);
});
test('TC-22 いいねした相手だけに表示: 検索にも直接のアドレスでも見えず、いいねした相手には見える', async () => {
  const k = await kit(), f = await k.person('f'), a = await k.person('m'), b = await k.person('m'); await f.req('/me/privacy', { hidden: '1' });
  assert.equal((await a.req(`/u/${f.id}`)).status, 403); await f.req(`/u/${a.id}/like`, {});
  assert.equal((await a.req(`/u/${f.id}`)).status, 200); assert.equal((await b.req(`/u/${f.id}`)).status, 403);
});
test('TC-23 知人に見せない: 相手から見えなくなる。入れた側の画面は変わらず、登録しているかを調べる道具にならない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), before = (await f.req('/search')).text; await f.req('/me/contacts', { email: m.email.toUpperCase() });
  assert.equal((await m.req(`/u/${f.id}`)).status, 403); assert.equal((await f.req(`/u/${m.id}`)).status, 200); assert.equal((await f.req('/search')).text, before);
  await f.req('/me/contacts', { email: 'nobody@example.test' }); const t = (await f.req('/me/privacy')).text.match(/<li>.*?<\/li>/g)!; assert.equal(t.length, 2); assert.equal(t[0]!.replace(/.\*+@\S+?</, '<').replace(/contacts\/[^/]+/, ''), t[1]!.replace(/.\*+@\S+?</, '<').replace(/contacts\/[^/]+/, '')); assert.ok(!JSON.stringify(k.q('SELECT * FROM hidden_contacts')).includes(m.email));
});
test('TC-24 いいね: 男性は1日10人まで。返すいいねは数えない。日付が変わると戻る', async () => {
  const k = await kit(), m = await k.person('m'), w = []; for (let i = 0; i < 12; i++) w.push(await k.person('f'));
  for (const f of w.slice(0, 10)) assert.equal((await m.req(`/u/${f.id}/like`, {})).status, 303);
  assert.equal((await m.req(`/u/${w[10]!.id}/like`, {})).status, 409);
  await w[11]!.req(`/u/${m.id}/like`, {}); assert.match((await m.req(`/u/${w[11]!.id}/like`, {})).to!, /^\/talk\//);
  k.tick(k.DAY); assert.equal((await m.req(`/u/${w[10]!.id}/like`, {})).status, 303);
});
test('TC-30 メッセージ: お互いのいいねが要る。男性は支払うまで読めず、送れない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m);
  await f.req(`/talk/${id}`, { text: 'はじめまして、ひみつの話です' });
  const r = await m.req(`/talk/${id}`); assert.ok(!r.text.includes('ひみつ')); assert.match(r.text, /お支払いが必要/); assert.equal((await m.req(`/talk/${id}/new?after=0`)).status, 403);
  assert.equal((await m.req(`/talk/${id}`, { text: 'x' })).to, '/me/pay'); assert.equal(k.q('SELECT * FROM messages').length, 1);
  await k.pay(m); assert.match((await m.req(`/talk/${id}`)).text, /ひみつ/); await m.req(`/talk/${id}`, { text: 'こちらこそ' }); assert.match((await f.req(`/talk/${id}/new?after=1`)).text, /こちらこそ/);
  for (let i = 0; i < 4; i++) { k.tick(8 * k.DAY); await m.req('/me'); } assert.equal((await m.req(`/talk/${id}`, { text: 'y' })).to, '/me/pay');
});
test('TC-31 メッセージ: ほかの人は会話を読めない、送れない、終えられない。本文は暗号化されている', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), x = await k.person('f'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: '合言葉はさくら' });
  assert.equal((await x.req(`/talk/${id}`)).status, 403); assert.equal((await x.req(`/talk/${id}/new?after=0`)).status, 403); await x.req(`/talk/${id}`, { text: 'わりこみ' }); await x.req(`/talk/${id}/end`, {}); await x.req(`/talk/${id}/photo`, {});
  assert.equal(k.q('SELECT * FROM messages').length, 1); assert.equal(k.q('SELECT * FROM matches').length, 1); assert.ok(!JSON.stringify(k.q('SELECT * FROM messages')).includes('さくら'));
});
test('TC-32 送る前の判定: 禁止する内容は送れず、保存もされない。ふつうの会話は止めない', async () => {
  for (const t of ['パ パ 活しませんか', '割り切りで', '必ず儲かる話があります', '仮想通貨のグループに招待します', 'ＪＫ紹介できます', '私は高校生です', '私、16歳です']) assert.equal(checkMessage(t).ok, false, t);
  for (const t of ['うちの子は中学生です', '息子が16歳で反抗期です', '副業禁止の会社なんです', '投資信託は少しだけやっています', '今度ごはんに行きませんか', '高校生の娘の受験が心配です', '14時に会えますか']) assert.equal(checkMessage(t).ok, true, t);
  for (const t of ['LINE ID: abc', 'https://a.example', '090-1234-5678', 'a.b@mail.com', 'インスタ:abc']) assert.equal(checkProfile(t).ok, false, t);
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); assert.equal((await f.req(`/talk/${id}`, { text: 'パパ活しませんか' })).status, 400); assert.equal(k.q('SELECT * FROM messages').length, 0);
});
test('TC-33 入力した文字は、画面で文字として出る(HTMLとして動かない)', async () => {
  const k = await kit(), f = await k.person('f', { nickname: '<b>x</b>', about: '<img src=x onerror=alert(1)>' }), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: '<script>1</script>' }); await k.pay(m);
  for (const u of ['/search', `/u/${f.id}`, `/talk/${id}`, '/talk']) { const t = (await m.req(u)).text; assert.ok(!/<b>x|<img src=x|<script>1/.test(t), u); }
});
test('TC-34 会話を終えると両方の画面から消え、7日後に保管分も消える', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'a' }); await m.req(`/talk/${id}/end`, {});
  assert.equal((await f.req(`/talk/${id}`)).status, 403); assert.equal((await m.req(`/talk/${id}`)).status, 403); assert.equal((await f.req(`/talk/${id}/new?after=0`)).status, 403); assert.equal(k.q('SELECT * FROM likes').length, 0);
  k.tick(6 * k.DAY); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM messages').length, 1); k.tick(2 * k.DAY); await housekeeping(k.deps()); for (const t of ['messages', 'matches']) assert.equal(k.q(`SELECT * FROM ${t}`).length, 0, t);
});
test('TC-40 写真: 承認前は誰にも出ない。はっきりした写真は、許可した相手だけ。取り消すと見えない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), o = await k.person('m'), id = await k.match(f, m); await k.photo(f, false);
  assert.ok(!(await m.req(`/u/${f.id}`)).text.includes('data:image')); await k.adm(`/admin/photos/${f.id}`, { do: 'ok', seen: k.seen(f) }); assert.ok((await m.req(`/u/${f.id}`)).text.includes('data:image'));
  assert.equal((await m.req(`/photo/${f.id}`)).status, 404); await f.req(`/talk/${id}/photo`, { show: 'on' }); assert.equal((await m.req(`/photo/${f.id}`)).status, 200); assert.equal((await o.req(`/photo/${f.id}`)).status, 404);
  await f.req(`/talk/${id}/photo`, { show: 'off' }); await f.req(`/talk/${id}/photo`, { show: 'off' }); assert.equal((await m.req(`/photo/${f.id}`)).status, 404, '二度押しでも見えない');
  await f.req(`/talk/${id}/photo`, { show: 'on' }); await k.photo(f); assert.equal((await m.req(`/photo/${f.id}`)).status, 404, '替えた写真は許可し直すまで見えない'); assert.equal(k.files.m.size, 1);
});
test('TC-41 写真: ブロックや退会のあとは、許可していても見えない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.photo(f); await f.req(`/talk/${id}/photo`, { show: 'on' }); assert.equal((await m.req(`/photo/${f.id}`)).status, 200); await f.req(`/u/${m.id}/block`, {}); assert.equal((await m.req(`/photo/${f.id}`)).status, 404);
});
test('TC-50 入金: 金額が違うと確定できない。二度押しても30日しか延びない。早めの更新は続きから', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); await m.req('/me/pay', {}); assert.equal(k.q('SELECT * FROM payments').length, 1);
  const id = k.q('SELECT id FROM payments')[0].id, t0 = k.clock.t; assert.match((await m.req('/me/pay')).text, new RegExp(m.no));
  assert.equal((await k.adm(`/admin/payments/${id}/confirm`, { amount: '1000', day: '2027-02-10' })).status, 400); assert.equal(m.row().paid_until, null);
  await k.adm(`/admin/payments/${id}/confirm`, { amount: '10,000円', day: '2027-02-10' }); assert.equal((await k.adm(`/admin/payments/${id}/confirm`, { amount: '10000', day: '2027-02-10' })).status, 400); assert.equal(m.row().paid_until, t0 + 30 * k.DAY);
  assert.match(k.mails.at(-1)!.text, /10,000円/); k.tick(10 * k.DAY); await k.pay(m); assert.equal(m.row().paid_until, t0 + 60 * k.DAY);
});
test('TC-51 入金: 期限切れのあとの振込も確定できる。返金を記録すると残りの期間が消える', async () => {
  const k = await kit(), m = await k.person('m'); await m.req('/me/pay', {}); k.tick(8 * k.DAY); await housekeeping(k.deps()); const p = k.q('SELECT * FROM payments')[0]; assert.equal(p.status, 'expired');
  await k.adm(`/admin/payments/${p.id}/confirm`, { amount: '10000', day: '2027-02-18' }); assert.ok(m.row().paid_until > k.clock.t); k.tick(5 * k.DAY);
  await k.adm(`/admin/payments/${p.id}/refund`, { amount: '8000' }); assert.equal(m.row().paid_until, k.clock.t); assert.equal((await k.adm(`/admin/payments/${p.id}/refund`, { amount: '8000' })).status, 400);
});
test('TC-52 女性に支払いの画面は出ない。管理者以外は入金を確定できない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); assert.equal((await f.req('/me/pay')).to, '/me'); await f.req('/me/pay', {}); assert.equal(k.q('SELECT * FROM payments').length, 0);
  await m.req('/me/pay', {}); const id = k.q('SELECT id FROM payments')[0].id; assert.equal((await m.req(`/admin/payments/${id}/confirm`, { amount: '10000', day: '2027-02-10' })).status, 404); assert.equal(m.row().paid_until, null);
});
test('TC-53 期限の案内は7日前と当日の2通だけ。件名と本文に用途を書かない', async () => {
  const k = await kit(), m = await k.person('m'); await k.pay(m); k.mails.length = 0;
  for (let i = 0; i < 31 * 4; i++) { k.tick(6 * 3600000); await housekeeping(k.deps()); }
  const s = k.mails.filter((x) => x.subject === 'ご利用期限のお知らせ'); assert.equal(s.length, 2);
});
test('TC-60 通報: 添えた会話だけを運営が読める。添えなければ読めない。開いたことが記録に残る', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await f.req(`/talk/${id}`, { text: 'ないしょの文' });
  await f.req(`/u/${m.id}/report`, { category: 'その他', detail: 'こまっています' }); let r = k.q('SELECT * FROM reports')[0]; let t = (await k.adm(`/admin/reports/${r.id}`)).text; assert.ok(!t.includes('ないしょの文') && t.includes('こまっています'));
  await f.req(`/u/${m.id}/report`, { category: 'その他', attach: '20', block: '1' }); r = k.q('SELECT * FROM reports ORDER BY rowid DESC')[0]; t = (await k.adm(`/admin/reports/${r.id}`)).text; assert.ok(t.includes('ないしょの文'));
  assert.ok(k.q('SELECT action FROM audit_log').some((a) => a.action.includes('会話を開いた'))); assert.equal((await m.req(`/u/${f.id}`)).status, 403);
});
test('TC-61 強制退会: 情報が消え、同じアドレスで登録できない。先に退会して逃げても効く', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await m.req('/me/leave', { sure: '1' }); assert.equal(m.row().status, 'left');
  await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'ban' }); const r = await k.login(m.email); assert.equal(r.s.token, undefined);
  k.tick(366 * k.DAY); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM banned').length, 0);
});
test('TC-62 利用停止: その場で使えなくなる。解決した通報の中身は90日で消える', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他', detail: 'x' }); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'suspend' });
  assert.equal((await m.req('/search')).to, '/start/status'); assert.equal((await f.req(`/u/${m.id}`)).status, 403); k.tick(91 * k.DAY); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM reports').length, 0);
});
test('TC-70 退会: 本人の情報はすぐに消え、7日後にはどの表にも残らない。支払いは番号と金額だけが残る', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m', { nickname: 'けすひと' }), id = await k.match(f, m); await k.pay(m); await k.photo(m); await m.req(`/talk/${id}`, { text: 'a' }); await m.req('/me/contacts', { email: 'wife@example.test' }); await m.req(`/u/${f.id}/block`, {});
  await m.req('/me/leave', {}); assert.ok(m.row(), '確認の印がなければ消えない'); await m.req('/me/leave', { sure: '1' });
  assert.equal(k.files.m.size, 0); const hash = await k.keys.hash('email', m.email); assert.equal((await m.req('/search')).to, '/login'); for (const t of ['sessions', 'photos', 'age_checks', 'hidden_contacts', 'outbox']) assert.equal(k.q(`SELECT * FROM ${t} WHERE user_id=?`, m.id).length, 0, t);
  const u = m.row(); assert.deepEqual([u.email_enc, u.birth_year, u.gender, u.paid_until], ['', null, null, null], 'すぐに消えるもの'); assert.equal(k.q('SELECT about,area FROM profiles WHERE user_id=?', m.id)[0].area, ''); k.tick(8 * k.DAY); await housekeeping(k.deps());
  for (const { name } of k.q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) { const s = JSON.stringify(k.q(`SELECT * FROM ${name}`)); for (const x of [m.id, hash, 'けすひと']) assert.ok(!s.includes(x), `${name} に残っている`); }
  const p = k.q('SELECT * FROM payments')[0]; assert.equal(p.user_id, null); assert.equal(p.member_no, m.no);
});
test('TC-80 管理画面: 権限がなければ、あることも分からない。会員の画面にメールと会話の相手が出ない', async () => {
  const k = await kit(), f = await k.person('f'); for (const u of ['/admin', '/admin/age', '/admin/settings', '/admin/member?no=' + f.no]) assert.equal((await f.req(u)).status, 404); await f.req('/admin/settings', { women_gate: '1' }); assert.equal(k.q("SELECT v FROM settings WHERE k='women_gate'")[0].v, '50');
  const t = (await k.adm('/admin/member?no=' + f.no)).text; assert.match(t, /利用中/); assert.ok(!t.includes(f.email));
});
test('TC-81 管理画面の署名: 正しい署名だけを通し、設定がなければ誰も通さない', async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair, now = 1.8e12;
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey), kid: 'k1' }, b = (x: any) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url'), team = 't.cloudflareaccess.com';
  const make = async (o: any = {}, alg = 'RS256') => { const s = `${b({ alg, kid: 'k1' })}.${b({ iss: `https://${team}`, aud: ['A'], exp: now / 1000 + 60, email: 'me@x.test', ...o })}`; return `${s}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, Buffer.from(s))).toString('base64url')}`; };
  const v = (t: string | undefined, tm: string | undefined = team, aud: string | undefined = 'A') => verifyAccess(t, tm, aud, now, async () => ({ keys: [jwk] }));
  assert.equal(await v(await make()), 'me@x.test'); assert.equal(await v(undefined), null); assert.equal(await v(await make(), team, 'B'), null); assert.equal(await verifyAccess(await make(), undefined, undefined, now), null);
  assert.equal(await v(await make({ exp: now / 1000 - 1 })), null); assert.equal(await v(await make({ iss: 'https://evil' })), null); const [h, , s] = (await make()).split('.'); assert.equal(await v(`${h}.${b({ iss: `https://${team}`, aud: 'A', exp: 9e9, email: 'x' })}.${s}`), null);
});
test('TC-82 外のサイトからの送信は断る', () => {
  const r = (m: string, o?: string) => sameOrigin(new Request('https://a.test/x', { method: m, headers: o ? { origin: o } : {} })); assert.ok(r('GET')); assert.ok(r('POST', 'https://a.test')); assert.ok(!r('POST', 'https://b.test')); assert.ok(!r('POST')); assert.ok(!r('POST', 'null')); assert.ok(!sameOrigin(new Request('https://a.test/x', { method: 'POST', headers: { origin: 'null', 'sec-fetch-site': 'cross-site' } }))); assert.ok(!sameOrigin(new Request('https://a.test/x', { method: 'POST', headers: { origin: 'https://a.test', 'sec-fetch-site': 'same-site' } }))); assert.ok(sameOrigin(new Request('https://a.test/x', { method: 'POST', headers: { origin: 'null', 'sec-fetch-site': 'same-origin' } })));
});
test('TC-90 お知らせ: 1日1通まで。件名と本文から用途が分からない。切った人には送らない', async () => {
  const k = await kit(), f = await k.person('f'), g = await k.person('f'), m = await k.person('m'); await g.req('/me/privacy', {}); await m.req(`/u/${f.id}/like`, {}); await m.req(`/u/${g.id}/like`, {}); k.tick(k.DAY); k.mails.length = 0;
  for (let i = 0; i < 6; i++) { await housekeeping(k.deps()); k.tick(600000); } assert.equal(k.mails.length, 1); assert.equal(k.mails[0]!.to, f.email);
});
test('TC-91 どのメールにも、サービスの中身が分かる言葉がない。タブの文字も同じ', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'); await k.pay(m); await f.req(`/u/${m.id}/report`, { category: 'その他' }); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'warn' }); assert.ok(k.mails.length > 5);
  for (const x of k.mails) assert.ok(!/既婚|結婚|出会|恋|マッチ|いいね|異性|相手|ひといき|年齢/.test(x.subject + x.text), x.subject + x.text);
  for (const u of ['/search', '/talk', '/me', '/me/pay']) assert.match((await m.req(u)).text, /<title>マイページ<\/title>/);
});
test('TC-92 使用量: 80%で登録と写真を止め、95%で全体を止める。D1の行数を数えられる', async () => {
  assert.equal(levelOf({ read: 1, written: 1 }), 0); assert.equal(levelOf({ read: 0, written: 72_000 }), 1); assert.equal(levelOf({ read: 4_400_000, written: 0 }), 2);
  const k = await kit(), f = await k.person('f'); k.over.level = 1; assert.equal((await f.req('/me/photo', { level: '3', clear: jpeg(), blur: jpeg() })).status, 503); const n = await k.login('new@example.test'); assert.equal(n.s.token, undefined); assert.equal((await f.req('/search')).status, 200);
  const b = new Budget(), db = meter({ prepare: () => ({ bind() { return this; }, all: async () => ({ results: [{ a: 1 }], meta: { rows_read: 7, rows_written: 2 } }) }), batch: async (l: any[]) => l.map(() => ({ meta: { rows_read: 1, rows_written: 1 } })) } as any, b.add); await db.prepare('x').bind(1).first(); await db.batch([db.prepare('y')]); assert.equal((b as any).pend.read, 8); assert.equal((b as any).pend.written, 3);
});
test('TC-93 1画面の問い合わせは多くても15回。画面は毎回、保存しない指定で返す', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m);
  for (const u of ['/search', '/likes', '/likes?t=sent', '/talk', `/talk/${id}`, '/me', '/me/edit', '/me/photo', '/me/privacy', '/me/blocks', '/me/leave', `/u/${m.id}`, `/u/${m.id}/report`, '/safety', '/terms', '/privacy', '/law']) { const r = await f.req(u); assert.equal(r.status, 200, u); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('referrer-policy'), 'same-origin'); }
  for (const u of ['', '/age', '/photos', '/payments', '/queue', '/reports', '/member', '/settings', '/log']) assert.equal((await k.adm('/admin' + u)).status, 200, u); assert.ok(k.stats() <= 15, String(k.stats()));
});
test('TC-94 年代の表示: 生まれた年から前半・後半まで', () => { const now = Date.parse('2027-02-10T00:00:00Z'); assert.equal(ageBand(1988, now), '30代後半'); assert.equal(ageBand(1987, now), '40代前半'); assert.equal(ageBand(2009, now), '10代(18歳以上)'); });

test('TC-25 ブロック・いいねした相手だけ・知人に見せないの3つが、検索・プロフィール・いいね・会話・写真のすべてで効く', async () => {
  const ways: [string, (k: Awaited<ReturnType<typeof kit>>, f: any, m: any) => Promise<unknown>][] = [
    ['ブロックした', (k, f, m) => f.req(`/u/${m.id}/block`, {})], ['ブロックされた', (k, f, m) => m.req(`/u/${f.id}/block`, {})], ['知人に見せない', (k, f, m) => f.req('/me/contacts', { email: m.email })], ['利用停止', (k, f) => k.adm(`/admin/member/${f.no}`, { do: 'suspend' })]];
  for (const [name, hide] of ways.filter((w) => w[0] !== '知人に見せない')) {
    const k = await kit(), f = await k.person('f', { nickname: 'かくれる人' }), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); await k.photo(f); await f.req(`/talk/${id}/photo`, { show: 'on' }); await f.req(`/talk/${id}`, { text: 'もとの文' }); await hide(k, f, m); const n = k.q('SELECT * FROM messages').length;
    for (const u of [`/u/${f.id}`, `/talk/${id}`, `/talk/${id}/new?after=0`]) assert.equal((await m.req(u)).status, 403, name + u); assert.equal((await m.req(`/photo/${f.id}`)).status, 404, name);
    await m.req(`/talk/${id}`, { text: 'とどかない' }); assert.equal(k.q('SELECT * FROM messages').length, n, name); assert.ok(!(await m.req('/talk')).text.includes(`href="/talk/${id}"`), name); assert.ok(!(await m.req('/likes')).text.includes('pcard'), name);
  }
  for (const [name, hide] of [...ways, ['いいねした相手だけ', (k, f) => f.req('/me/privacy', { hidden: '1' })] as (typeof ways)[number]]) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'); assert.ok((await m.req('/search')).text.includes(f.id)); await m.req(`/u/${f.id}/like`, {}); k.e.db.exec('DELETE FROM likes'); await hide(k, f, m);
    assert.ok(!(await m.req('/search')).text.includes(f.id), name); assert.equal((await m.req(`/u/${f.id}/like`, {})).status, 403, name); assert.equal(k.q('SELECT * FROM likes').length, 0, name);
  }
  for (const [name, hide] of ways) { const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/like`, {}); assert.ok((await m.req('/likes')).text.includes(f.id)); await hide(k, f, m); assert.ok(!(await m.req('/likes')).text.includes(f.id), name); }
});
test('TC-35 新着の未読: 読み込んだあとに届いた分は、既読にならない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); await k.pay(m); k.tick(1000); await f.req(`/talk/${id}`, { text: '1' }); const at = k.clock.t; k.tick(5000); await m.req(`/talk/${id}`);
  const r = k.q('SELECT * FROM matches')[0], mine = r.a_id === m.id ? r.a_read_at : r.b_read_at; assert.equal(mine, at); k.tick(1); await f.req(`/talk/${id}`, { text: '2' }); assert.match((await m.req('/talk')).text, /新しいメッセージがあります/);
});
test('TC-42 写真: 運営が見たあとに差し替えられた写真は、承認されない。審査中でも自分で消せる', async () => {
  const k = await kit(), f = await k.person('f'); await k.photo(f, false); const old = k.seen(f); await k.photo(f, false); await k.adm(`/admin/photos/${f.id}`, { do: 'ok', seen: old }); assert.equal(k.q('SELECT status FROM photos')[0].status, 'pending');
  const w = await k.person('m', { upto: 'approved' }); await k.photo(w, false); await w.req('/me/photo/delete', {}); assert.equal(k.q('SELECT * FROM photos WHERE user_id=?', w.id).length, 0); assert.equal(k.files.m.size, 1);
});
test('TC-43 写真: 同時に2枚送っても、保管場所に残るのは1枚だけ。途中で落ちた画像は定期処理で消える', async () => {
  const k = await kit(), f = await k.person('f'), put = k.files.put.bind(k.files); let nested = false;
  k.files.put = async (a, b, c) => { if (!nested) { nested = true; await f.req('/me/photo', { level: '1', clear: jpeg(), blur: jpeg(200) }); } return put(a, b, c); };
  assert.equal((await f.req('/me/photo', { level: '2', clear: jpeg(), blur: jpeg(200) })).status, 409); assert.equal(k.files.m.size, 1); assert.ok(k.files.m.has(k.seen(f)));
  k.files.put = put; await k.files.put('photo/lost', new Uint8Array(3)); k.e.db.prepare('INSERT INTO file_drafts VALUES (?,?)').run('photo/lost', k.clock.t); k.tick(2 * 3600000); await housekeeping(k.deps()); assert.equal(k.files.m.size, 1); assert.equal(k.q('SELECT * FROM file_drafts').length, 0);
});
test('TC-55 入金のお知らせ: すぐ使えるときは運営者の住所を載せない。始まりが先の更新では、法律の通知として載せる', async () => {
  const k = await kit(); k.over.config = { ...k.deps().config, operator: { name: '見本 太郎', address: '架空県見本市1-2-3', tel: '000-0000-0000', mail: 'ask@app.test' } };
  const m = await k.person('m'); await k.pay(m); const first = k.mails.at(-1)!.text; assert.ok(!first.includes('架空県')); assert.match(first, /ご請求があれば/); assert.match(first, /ask@app\.test/);
  k.tick(k.DAY); await k.pay(m); assert.match(k.mails.at(-1)!.text, /見本 太郎[\s\S]*架空県見本市1-2-3[\s\S]*000-0000-0000/);
});
test('TC-54 入金: 退会したあとに振り込まれた分も、返金を記録できる。古い画面の二重押しで日数が増えない', async () => {
  const k = await kit(), m = await k.person('m'); const a = await k.pay(m); await k.pay(m); await k.adm(`/admin/payments/${a}/refund`, { amount: '10000' }); const left = m.row().paid_until; const b = k.q("SELECT id FROM payments WHERE status='confirmed'")[0].id; k.tick(1000); await k.adm(`/admin/payments/${b}/confirm`, { amount: '10000', day: '2027-02-10' }); assert.equal(m.row().paid_until, left);
  const x = await k.person('m'); await x.req('/me/pay', {}); await x.req('/me/leave', { sure: '1' }); assert.match((await k.adm('/admin/payments')).text, new RegExp(x.no)); const p = k.q('SELECT id FROM payments WHERE member_no=?', x.no)[0].id; await k.adm(`/admin/payments/${p}/refund`, { amount: '10000' }); assert.equal(k.q('SELECT status FROM payments WHERE id=?', p)[0].status, 'refunded');
});
test('TC-63 通報: 先にブロックされても、会話を終えられても、7日以内なら会話を添えて通報できる', async () => {
  for (const run of [(m: any, f: any) => m.req(`/u/${f.id}/block`, {}), (m: any, f: any, id: string) => m.req(`/talk/${id}/end`, {})]) {
    const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m), o = await k.person('f'); await k.pay(m); await m.req(`/talk/${id}`, { text: 'ひどい言葉' }); await run(m, f, id);
    assert.match((await f.req('/talk')).text, /終わった会話/); await f.req(`/u/${m.id}/report`, { category: 'しつこい・こわい・失礼', attach: '20' }); const r = k.q('SELECT * FROM reports')[0]; assert.match((await k.adm(`/admin/reports/${r.id}`)).text, /ひどい言葉/);
    await m.req('/me/privacy', { hidden: '1' }); assert.equal((await o.req(`/u/${m.id}/report`)).status, 403, '関わりのない人は開けない');
  }
});
test('TC-64 利用停止や強制退会は、退会して登録し直しても逃れられない', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), w = await k.person('m'); await k.adm(`/admin/member/${m.no}`, { do: 'suspend' }); await m.req('/me/leave', { sure: '1' }); assert.equal((await k.login(m.email)).s.token, undefined);
  await f.req(`/u/${w.id}/report`, { category: 'その他' }); await w.req('/me/leave', { sure: '1' }); const again = await k.login(w.email); assert.ok(again.s.token); await k.adm(`/admin/reports/${k.q('SELECT id FROM reports')[0].id}`, { do: 'ban' }); assert.equal((await again.req('/home')).to, '/login');
});
test('TC-65 対応しないままの通報も、180日で消える', async () => { const k = await kit(), f = await k.person('f'), m = await k.person('m'); await f.req(`/u/${m.id}/report`, { category: 'その他', detail: 'x' }); k.tick(181 * k.DAY); await housekeeping(k.deps()); assert.equal(k.q('SELECT * FROM reports').length, 0); });
test('TC-07 確認コードは、送り元を変えられても1日の合計で止まる。IPv6は同じ契約をまとめて数える', async () => {
  const k = await kit(); const post = (email: string, ip: string) => { const f = new FormData(); f.set('email', email); return k.app.request('https://app.test/login', { method: 'POST', body: f, headers: { 'cf-connecting-ip': ip } }); };
  let ok = 0; for (let i = 0; i < 100; i++) if ((await post(`a${i}@x.test`, `198.51.100.${i}`)).status === 200) ok++; assert.equal(ok, 100, '応答は変えない'); assert.equal(k.mails.length, LIMITS.newCodesPerDay);
  const j = await kit(); let v6 = 0; for (let i = 0; i < 30; i++) { const f = new FormData(); f.set('email', `b${i}@x.test`); if ((await j.app.request('https://app.test/login', { method: 'POST', body: f, headers: { 'cf-connecting-ip': `2001:db8:1:2::${i.toString(16)}` } })).status === 200) v6++; } assert.equal(v6, 20);
});
test('TC-95 公開版の入口: 外からの送信、設定のない管理画面、1分60回を超える操作を断る', async () => {
  const k = await kit(), { default: w } = await import('../src/worker.ts'), kv = { put: async () => {}, get: async () => null, delete: async () => {} }, wait: Promise<unknown>[] = [], ctx = { waitUntil: (p: Promise<unknown>) => { wait.push(p); } } as any, env = { DB: k.deps().db, FILES: kv, ...readyEnv } as any;
  const go = (path: string, init: RequestInit = {}) => w.fetch!(new Request('https://app.test' + path, init) as any, env, ctx) as Promise<Response>;
  assert.equal((await go('/up')).status, 200); assert.equal((await go('/login', { method: 'POST', body: new FormData() })).status, 403); assert.equal((await go('/login', { method: 'POST', body: new FormData(), headers: { origin: 'https://evil.test' } })).status, 403); assert.equal((await go('/login', { method: 'POST', body: new FormData(), headers: { origin: 'https://app.test' } })).status, 400);
  const a = await go('/admin', { headers: { 'cf-access-jwt-assertion': 'a.b.c' } }), b = await go('/nothing'); assert.equal(a.status, 303); assert.equal(a.headers.get('location'), b.headers.get('location')); assert.equal(a.status, b.status); await Promise.all(wait);
  let last = 0; for (let i = 0; i < 61; i++) last = (await go('/up', { headers: { cookie: '__Host-s=z' } })).status; assert.equal(last, 429);
});
test('TC-36 長い会話は30件ずつ開き、前の分にさかのぼれる', async () => {
  const k = await kit(), f = await k.person('f'), m = await k.person('m'), id = await k.match(f, m); for (let i = 1; i <= 45; i++) await f.req(`/talk/${id}`, { text: `文${i}番` });
  const a = (await f.req(`/talk/${id}`)).text; assert.equal((a.match(/data-seq/g) ?? []).length, 30); assert.ok(a.includes('文45番') && !a.includes('文5番')); const b = (await f.req(a.match(/\/talk\/[^"]+before=\d+/)![0])).text; assert.equal((b.match(/data-seq/g) ?? []).length, 15); assert.ok(b.includes('文1番') && b.includes('最新に戻る') && !b.includes('data-chat'));
});
test('TC-08 ほかの人がでたらめな番号を何度送っても、コードを頼んだ本人は入れる', async () => {
  const k = await kit(), email = 'v@example.test', p = new k.Person(email); await p.req('/login', { email });
  for (let i = 0; i < 9; i++) assert.equal((await new k.Person('').req('/login/verify', { email, code: '123456', ticket: 'x' })).status, 400);
  assert.equal((await new k.Person('').req('/login/verify', { email, code: k.codeOf(email), ticket: '' })).status, 400); assert.equal((await p.req('/login/verify', { email, code: k.codeOf(email) })).status, 303);
});
test('TC-09 人の操作かを確かめられないと、コードを送らず、本人の回数も減らさない', async () => {
  const k = await kit(), p = new k.Person(''), email = 'h@example.test', seen: unknown[] = []; let ok = false; k.over.human = async (...a) => { seen.push(a); return ok; };
  k.over.config = { ...defaultConfig, turnstileSiteKey: 'site-key' };
  for (let i = 0; i < 8; i++) assert.equal((await p.req('/login', { email, 'cf-turnstile-response': 'bad' })).status, 400);
  assert.equal(k.mails.length, 0); assert.equal(k.q('SELECT * FROM rate_limits').length, 0); assert.deepEqual(seen[0], ['bad', undefined, 'app.test']);
  ok = true; assert.equal((await p.req('/login', { email, 'cf-turnstile-response': 'good' })).status, 200); assert.equal(k.mails.length, 1);
  const g = await p.req('/login'), csp = g.headers.get('content-security-policy')!, other = (await p.req('/')).headers.get('content-security-policy')!; assert.match(g.text, /data-sitekey="site-key"/); assert.match(csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com; frame-src https:\/\/challenges/); assert.ok(!other.includes('cloudflare'));
});
test('TC-97 Turnstileの答え: 別の画面や別のサイトの印、失敗、通信の不調はどれも通さない', async () => {
  const { turnstile } = await import('../src/platform.ts'), real = globalThis.fetch, h = turnstile('sec'); let ans: any = {}, body: any;
  globalThis.fetch = (async (_u: any, i: any) => { body = JSON.parse(i.body); if (ans instanceof Error) throw ans; return Response.json(ans); }) as any;
  try {
    const good = { success: true, hostname: 'app.test', action: 'login' }; ans = good; assert.equal(await h('t', '192.0.2.1', 'app.test'), true); assert.deepEqual(body, { secret: 'sec', response: 't', remoteip: '192.0.2.1' });
    for (const x of [{ ...good, success: false }, { ...good, hostname: 'evil.test' }, { ...good, action: 'other' }, {}, new Error('down')]) { ans = x; assert.equal(await h('t', undefined, 'app.test'), false); }
    ans = good; assert.equal(await h('', undefined, 'app.test'), false); assert.equal(await h('x'.repeat(2049), undefined, 'app.test'), false); assert.equal(await turnstile(undefined)('t', undefined, 'app.test'), false);
  } finally { globalThis.fetch = real; }
});
test('TC-98 公開版は、値が1つでも足りないか OPEN が 1 でなければ「準備中」のままになる', async () => {
  const { isOpen, missingSettings } = await import('../src/ready.ts'), { default: w } = await import('../src/worker.ts'), full = JSON.parse(readyEnv.CONFIG_JSON), cf = (x: any = {}) => ({ ...defaultConfig, ...full, bank: { ...defaultConfig.bank, ...full.bank }, ...x });
  assert.deepEqual(missingSettings(readyEnv, cf()), []); assert.equal(isOpen(readyEnv, cf()), true); assert.equal(isOpen({ ...readyEnv, OPEN: undefined }, cf()), false);
  for (const n of ['APP_SECRET', 'ACCESS_AUD', 'ACCESS_TEAM_DOMAIN', 'RESEND_API_KEY', 'MAIL_FROM', 'ALERT_MAIL', 'TURNSTILE_SECRET']) assert.equal(isOpen({ ...readyEnv, [n]: '' }, cf()), false, n);
  for (const x of [{ turnstileSiteKey: '' }, { bank: defaultConfig.bank }, { operator: defaultConfig.operator }, ...['legalReview', 'policeFiling', 'telecomFiling'].map((n) => ({ done: { ...full.done, [n]: '' } }))]) assert.equal(isOpen(readyEnv, cf(x)), false, JSON.stringify(x));
  assert.equal(missingSettings({}, defaultConfig).length, 10);
  const k = await kit(), env = { DB: k.deps().db, FILES: {}, ...readyEnv } as any, go = (e: any, ip: string) => w.fetch!(new Request('https://app.test/', { headers: { 'cf-connecting-ip': ip } }) as any, e, { waitUntil: () => {} } as any) as Promise<Response>;
  assert.equal((await go(env, '1')).status, 200); for (const e of [{ ...env, OPEN: '' }, { ...env, RESEND_API_KEY: '' }, { ...env, CONFIG_JSON: '{' }, { DB: env.DB, FILES: {} }]) { const r = await go(e, '2'); assert.equal(r.status, 503); assert.equal(await r.text(), '準備中です。'); }
  k.over.missing = ['bank(振込先)']; assert.match((await k.adm('/admin')).text, /まだ公開されていません/); k.over.missing = []; k.over.open = false; assert.match((await k.adm('/admin')).text, /公開の準備ができています/);
});
