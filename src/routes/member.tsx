import { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { cancelNext, leave, nextPayment, openPayment, requestPayment, type Payment, type Refund } from '../billing.ts';
import { AREAS, docTypesFor, FIXED_MISMATCH, LIMITS, NO_WISH, PACE_TERMS, REPORT_CATEGORIES, STYLES, TIMES, TOPICS, WISHES } from '../config.ts';
import { b64, randomId } from '../crypto.ts';
import type { AppEnv, C, Deps, User } from '../deps.ts';
import { checkJpeg } from '../images.ts';
import { checkMessage, checkProfile } from '../moderation.ts';
import { myPace, myRecord, paceAgreed, pairRecord, setPace, weekStart } from '../pace.ts';
import * as S from '../store.ts';
import { ageBand, dateTimeLabel, dayLabel, jstDay, jstYear, maskEmail, normalizeEmail, parseList, pick, pickMany, seenLabel, timeLabel, yen } from '../util.ts';
import { Checks, Empty, Face, Flash, Head, Icon, LinkRow, Options, PaceBars, PaceBox, paceOf, PaceTerms, PaceUse, Page, PersonCard, Rows, Tabs, TalkUse } from '../views/ui.tsx';

export const member = new Hono<AppEnv>();

/** 段階ごとに開ける場所。ここに無い場所は、最後の段階(ready)の人だけが使える。 */
const ALWAYS = /^\/(home|logout|me\/leave|start\/status)$/;
const STEP: Record<S.Stage, RegExp> = {
  basic: /^\/start\/basic$/, profile: /^\/start\/profile$/, privacy: /^\/start\/privacy$/, age: /^\/(start\/(age|pace)|me\/(pay(\/.*)?|privacy|pace|contacts(\/.*)?))$/,
  age_pending: /^\/(start\/status|me\/(photo(\/delete)?|pay(\/.*)?|privacy|pace|contacts(\/.*)?))$/, waiting: /^\/(start\/status|me\/(photo(\/delete)?|edit|privacy|pace|contacts(\/.*)?))$/, suspended: /^\/(start\/status|me\/(pay(\/.*)?|privacy|pace|contacts(\/.*)?))$/, ready: /^/,
};
const HOME: Record<S.Stage, string> = {
  basic: '/start/basic', profile: '/start/profile', privacy: '/start/privacy', age: '/start/age', age_pending: '/start/status', waiting: '/start/status', suspended: '/start/status', ready: '/search',
};

member.use('*', async (c, next) => {
  const d = c.get('deps'), u = await S.sessionUser(d, d.session.read(c));
  if (!u) return c.redirect('/login', 303);
  const stage = S.stageOf(u), path = c.req.path;
  if (!ALWAYS.test(path) && !STEP[stage].test(path)) return c.redirect(HOME[stage], 303);
  if (stage === 'ready' && path.startsWith('/start/')) return c.redirect('/search', 303);
  const today = jstDay(d.now());
  if (u.seen_day !== today) { // 1日1回だけ書く。使っている間はログインの期限も延びる
    await S.run(d, 'UPDATE users SET seen_day=? WHERE id=?', today, u.id);
    const t = d.session.read(c)!;
    await S.run(d, 'UPDATE sessions SET expires_at=? WHERE token_hash=?', d.now() + LIMITS.sessionDays * 86400000, await d.keys.hash('session', t));
    d.session.write(c, t, LIMITS.sessionDays * 86400);
  }
  c.set('user', u);
  // 1人の使いすぎで、全員のサービスが止まらないようにする。退会とログアウトは、上限のあとでもできる
  if (d.quota && !/^\/(logout|me\/leave)$/.test(path) && (await d.quota.over(u.id)))
    return c.html(<Page config={d.config}><Head title="今日はここまで" /><main class="pad"><Empty title="今日の利用の上限に達しました"><p>朝9時を過ぎると、また使えます。</p><p><a class="sub" href="/me/leave">退会する</a></p></Empty></main></Page>, 429);
  try { await next(); } finally { await d.quota?.done(u.id).catch(() => console.error('usage not written')); }
});

const cfg = (c: C) => c.get('deps').config;
const Bare = (c: C, title: string, body: Child, opt: { back?: string; status?: 200 | 400 | 403 | 409 } = {}) =>
  c.html(<Page config={cfg(c)}><Head title={title} back={opt.back} /><main class="pad">{body}</main></Page>, opt.status ?? 200);
async function Main(c: C, on: string, title: Child, body: Child, opt: { back?: string; right?: Child; pad?: boolean; status?: 200 | 400 } = {}) {
  const b = await S.badges(c.get('deps'), c.get('user'));
  return c.html(<Page config={cfg(c)} cls="tabbed"><Head title={title} back={opt.back} right={opt.right} /><main class={opt.pad === false ? '' : 'pad'}>{body}</main><Tabs on={on} likes={on === '/likes' ? 0 : b.likes} talk={b.talk} /></Page>, opt.status ?? 200);
}
const back = (c: C, to: string) => c.redirect(to, 303);

member.get('/home', (c) => back(c, HOME[S.stageOf(c.get('user'))]));
member.post('/logout', async (c) => {
  const d = c.get('deps'), t = d.session.read(c);
  if (t) await S.run(d, 'DELETE FROM sessions WHERE token_hash=?', await d.keys.hash('session', t));
  d.session.clear(c);
  return back(c, '/');
});

// ---- 登録 ----
const Steps = ({ n }: { n: number }) => <ol class="prog" aria-label={`全4段階の${n}番目`}>{['基本の情報', 'プロフィール', '公開範囲', '年齢確認'].map((t, i) => <li class={i + 1 < n ? 'done' : i + 1 === n ? 'on' : ''}>{t}</li>)}</ol>;

const BasicForm = (c: C, bad?: string) => {
  const y = jstYear(c.get('deps').now()), cf = cfg(c);
  return Bare(c, '基本の情報', <><Steps n={1} /><Flash text={bad} bad />
    <form method="post" action="/start/basic" class="form">
      <fieldset><legend>性別</legend><Checks name="gender" type="radio" all={['女性', '男性']} value={[]} /><p class="note">あとから変えられません。女性は無料、男性はメッセージから{cf.periodDays}日間{yen(cf.price)}です。</p></fieldset>
      <label for="birth_year">生まれた年</label>
      <select id="birth_year" name="birth_year" required><option value="">選んでください</option>{Array.from({ length: 63 }, (_, i) => y - 18 - i).map((v) => <option value={v}>{v}年</option>)}</select>
      <p class="note">ほかの会員には「30代後半」のように見えます。月日は聞きません。</p>
      <label class="agree"><input type="checkbox" name="adult" value="1" required /><span>18歳以上です</span></label>
      <label class="agree"><input type="checkbox" name="married" value="1" required /><span>結婚していて、東京で暮らしています</span></label>
      <label class="agree"><input type="checkbox" name="terms" value="1" required /><span><a href="/terms">利用規約</a>と<a href="/privacy">プライバシーポリシー</a>に同意します</span></label>
      <label class="agree"><input type="checkbox" name="scan" value="1" required /><span>メッセージを送るときに、禁止する内容がないかを機械で判定することに同意します。人が読むことはなく、止めた文は保存しません</span></label>
      <button class="btn wide">次へ</button>
    </form></>, { status: bad ? 400 : 200 });
};
member.get('/start/basic', (c) => BasicForm(c));
member.post('/start/basic', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), y = Number(f.birth_year), now = jstYear(d.now());
  const g = f.gender === '女性' ? 'f' : f.gender === '男性' ? 'm' : null;
  if (!g || !Number.isInteger(y) || y > now - 18 || y < now - 100) return BasicForm(c, '性別と、生まれた年を選んでください。');
  if (!f.adult || !f.married || !f.terms || !f.scan) return BasicForm(c, '4つの項目を確認してください。');
  await S.run(d, 'UPDATE users SET gender=?, birth_year=?, terms_at=? WHERE id=? AND gender IS NULL', g, y, d.now(), c.get('user').id);
  return back(c, '/start/profile');
});

interface Prof { nickname: string; area: string; topics: string; style: string; times: string; about: string; wish: string }
const ProfileFields = ({ p }: { p: Partial<Prof> }) => <>
  <label for="nickname">ニックネーム</label><input id="nickname" name="nickname" maxlength={12} required value={p.nickname} /><p class="note">本名や、ほかのSNSと同じ名前は避けてください。</p>
  <label for="area">暮らしている地域</label><Options name="area" all={AREAS} value={p.area} />
  <fieldset><legend>話したいこと(3つまで)</legend><Checks name="topics" all={TOPICS} value={parseList(p.topics ?? '[]')} /></fieldset>
  <fieldset><legend>希望するやり取り</legend><Checks name="style" type="radio" all={STYLES} value={[p.style ?? '']} /></fieldset>
  <fieldset><legend>希望する連絡のペース</legend><Checks name="wish" type="radio" all={WISHES} value={[p.wish || NO_WISH]} /><p class="note">プロフィールに出ます。いつでも変えられます。</p></fieldset>
  <fieldset><legend>返事をしやすい時間</legend><Checks name="times" all={TIMES} value={parseList(p.times ?? '[]')} /></fieldset>
  <label for="about">自己紹介(300字まで)</label><textarea id="about" name="about" rows={5} maxlength={300}>{p.about}</textarea><p class="note">勤務先、住んでいる町、家族の名前は書かないでください。</p>
</>;
async function readProfile(c: C): Promise<{ p: Prof; bad: string | null }> {
  const f = await c.req.parseBody({ all: true }), topics = pickMany(TOPICS, f.topics, 99);
  const p: Prof = {
    nickname: String(f.nickname ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 12), area: pick(AREAS, f.area) ?? '',
    topics: JSON.stringify(topics), style: pick(STYLES, f.style) ?? '', times: JSON.stringify(pickMany(TIMES, f.times, 4)), about: String(f.about ?? '').replace(/\r\n/g, '\n').trim().slice(0, 300),
    wish: pick(WISHES, f.wish) ?? NO_WISH,
  };
  const v = checkProfile(p.nickname + '\n' + p.about);
  return { p, bad: !p.nickname || !p.area || !p.style ? 'ニックネーム、地域、希望するやり取りを入れてください。' : topics.length > 3 ? '話したいことは3つまで選べます。' : v.ok ? null : v.reason };
}
const saveProfile = (c: C, p: Prof) => S.run(c.get('deps'), `INSERT INTO profiles (user_id,nickname,area,topics,style,times,about,wish) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
  ON CONFLICT(user_id) DO UPDATE SET nickname=?2, area=?3, topics=?4, style=?5, times=?6, about=?7, wish=?8`, c.get('user').id, p.nickname, p.area, p.topics, p.style, p.times, p.about, p.wish);

const StartProfile = (c: C, p: Partial<Prof>, bad?: string) => Bare(c, 'プロフィール', <><Steps n={2} /><Flash text={bad} bad /><form method="post" action="/start/profile" class="form"><ProfileFields p={p} /><button class="btn wide">次へ</button></form></>, { status: bad ? 400 : 200 });
member.get('/start/profile', (c) => StartProfile(c, {}));
member.post('/start/profile', async (c) => { const { p, bad } = await readProfile(c); if (bad) return StartProfile(c, p, bad); await saveProfile(c, p); return back(c, '/start/privacy'); });

// 公開範囲は、ほかの会員に見え始める前に決めてもらう
const StartPrivacy = (c: C, f: { hidden?: boolean; emails?: string[]; talk?: boolean } = {}, bad?: string) => Bare(c, '公開範囲', <><Steps n={3} /><Flash text={bad} bad />
  <form method="post" action="/start/privacy" class="form">
    <p>年齢確認が終わると、ほかの会員にプロフィールが見えます。その前に、見せる範囲を決めます。あとから変えられます。</p>
    <label class="switch"><span><b>いいねした相手にだけ表示する</b><small>検索に出なくなります。いいねした相手と、マッチした相手だけが見られます</small></span><input type="checkbox" name="hidden" value="1" checked={f.hidden} /></label>
    <fieldset><legend>知人に見せない(任意)</legend><p class="note">知っている人のメールアドレスを入れておくと、その人が登録しても、あなたのことは表示されません。別のアドレスで登録した場合は見えます。アドレスは元に戻せない形に変えて保存します。</p>
      {[0, 1, 2].map((i) => <input name="emails" type="email" autocomplete="off" aria-label={`知人のメールアドレス ${i + 1}`} placeholder="知人のメールアドレス" value={f.emails?.[i]} />)}</fieldset>
    <TalkUse use={c.get('deps').config.talkUse} on={f.talk} />
    <button class="btn wide">次へ</button></form></>, { status: bad ? 400 : 200 });
member.get('/start/privacy', (c) => StartPrivacy(c));
member.post('/start/privacy', async (c) => {
  const d = c.get('deps'), u = c.get('user'), f = await c.req.parseBody({ all: true }), raw = [f.emails ?? []].flat().map(String).filter((x) => x.trim()).slice(0, 3), list = raw.map((x) => normalizeEmail(x));
  if (list.some((x) => !x)) return StartPrivacy(c, { hidden: !!f.hidden, emails: raw, talk: !!talkOk(d, f.talk_ok) }, 'メールアドレスの形が正しくないものがあります。');
  for (const e of list) await addContact(d, u.id, e!);
  await S.run(d, 'UPDATE users SET hidden=?, talk_ok=?, privacy_at=? WHERE id=?', f.hidden ? 1 : 0, talkOk(d, f.talk_ok), d.now(), u.id);
  return back(c, '/start/pace');
});
// 連絡のペースを見せることへの同意。任意なので、ここを開かずに年齢確認へ進んでもよい
member.get('/start/pace', (c) => Bare(c, '連絡のペースを見せる', <><Steps n={3} /><form method="post" action="/start/pace" class="form"><PaceUse on={c.get('user').pace_ok === PACE_TERMS} contact={cfg(c).operator.mail} /><button class="btn wide">この内容で保存する</button></form></>));
member.post('/start/pace', async (c) => { await setPace(c.get('deps'), c.get('user').id, paceAgreed((await c.req.parseBody()).pace_ok)); return back(c, '/start/age'); });
/** 画面に出ていた「使う目的」が、いまの目的と同じときだけ同意にする。古い画面から送られた同意は受け取らない */
const talkOk = (d: Deps, shown: unknown) => (d.config.talkUse && shown === d.config.talkUse ? d.config.talkUse : null);
const addContact = async (d: Deps, me: string, email: string) => S.run(d, 'INSERT OR IGNORE INTO hidden_contacts (id,user_id,email_hash,hint) VALUES (?,?,?,?)', randomId(), me, await d.keys.hash('email', email), maskEmail(email));

member.get('/start/age', async (c) => {
  const d = c.get('deps'), f = c.get('user').gender === 'f', last = await S.one<{ status: string; reason: string | null }>(d, 'SELECT status,reason FROM age_checks WHERE user_id=? ORDER BY submitted_at DESC LIMIT 1', c.get('user').id);
  return Bare(c, '年齢確認', <><Steps n={4} /><Flash text={await S.setting(d, 'notice')} />
    <Flash bad text={last?.status === 'rejected' ? `前回の画像では確認できませんでした。理由: ${last.reason}` : last?.status === 'approved' ? '確認のため、書類の画像をもう一度送ってください。確認が終わるまで、ほかの会員には表示されません。使えなかった日数は、30日分まで、ご利用期間に足します。' : last?.status === 'expired' ? '72時間以内に確認できず、画像を消しました。お手数ですが、もう一度送ってください。' : null} />
    {last?.status === 'rejected' && FIXED_MISMATCH.includes(last.reason ?? '') ? <p class="flash">性別と生まれた年は、あとから変えられません。選び間違えたときは、<a href="/me/leave">退会</a>してから登録し直してください。</p> : null}
    <p>18歳以上であることを、書類の画像で確認します。{f ? '女性は無料でご利用いただけるため、性別も書類で確認します。' : null}</p>
    <div class="docguide"><div><h3>見えるようにする</h3><ul><li>生年月日</li><li>書類の名前</li><li>発行元</li>{f ? <li>性別</li> : null}</ul></div><div><h3>隠す</h3><ul><li>氏名と住所</li><li>顔写真</li><li>書類の番号</li></ul></div></div>
    <form class="form" data-mask="/start/age">
      <label for="doc_type">書類の種類</label><Options name="doc_type" all={docTypesFor(c.get('user').gender)} />
      {f ? <p class="note">運転免許証には性別が書かれていないため、使えません。マイナンバーカードは、透明なケースから出して撮ってください。ケースに入れたままだと性別が隠れます。</p> : null}
      <label class="btn line wide filebtn" for="doc_file"><Icon n="camera" />画像を選ぶ<input id="doc_file" type="file" accept="image/*" /></label>
      <div class="maskbox" hidden><p><b>隠すところを指でなぞって、四角で囲んでください。</b></p><canvas></canvas><button type="button" class="btn line small" data-undo>1つ戻す</button></div>
      <label class="agree"><input type="checkbox" name="covered" value="1" required /><span>氏名、住所、顔、番号を隠しました</span></label>
      <p class="flash bad" data-error hidden></p>
      <button class="btn wide" disabled>この画像を送る</button>
      <p class="note">隠した部分は、この端末の中で塗りつぶしてから送ります。元の画像は送られません。確認が終わるとすぐに消し、最長でも72時間で消えます。</p>
    </form>{last ? <Held u={c.get('user')} /> : null}</>);
});
member.post('/start/age', async (c) => {
  const d = c.get('deps'), u = c.get('user'), f = await c.req.parseBody(), doc = pick(docTypesFor(u.gender), f.doc_type);
  if (!doc || !f.covered || !(f.image instanceof File)) return c.json({ error: '書類の種類と画像を確認してください。' }, 400);
  if (d.fileLevel === 2) return c.json({ error: 'いまは画像を受け取れません。朝9時を過ぎてから、もう一度お試しください。' }, 503);
  if (f.image.size > LIMITS.ageImageBytes) return c.json({ error: '画像が大きすぎます。' }, 400);
  const bytes = new Uint8Array(await f.image.arrayBuffer()), bad = checkJpeg(bytes, LIMITS.ageImageBytes);
  if (bad) return c.json({ error: bad }, 400);
  if (!(await S.rateLimit(d, 'age:' + u.id, 5, 86400000))) return c.json({ error: '今日はもう送れません。明日お試しください。' }, 429);
  const id = randomId(), key = 'age/' + id;
  // 審査待ちは1人1件(表の決まり)。二重に送られた2枚目は登録に失敗し、画像も消える
  const ok = await S.putFile(d, key, bytes, LIMITS.ageImageHours * 3600, async () => { const [r] = await d.db.batch([
    d.db.prepare("INSERT INTO age_checks (id,user_id,doc_type,file_key,submitted_at) SELECT ?1,id,?3,?4,?5 FROM users WHERE id=?2 AND status='active' AND age_status IN ('none','rejected')").bind(id, u.id, doc, key, d.now()),
    d.db.prepare("UPDATE users SET age_status='pending' WHERE id=? AND age_status IN ('none','rejected')").bind(u.id)]); return !!r!.meta.changes; });
  if (!ok && (await S.userById(d, u.id))?.age_status !== 'pending') return c.json({ error: '画像を受け取れませんでした。少し時間をおいてお試しください。' }, 500);
  return c.json({ to: '/start/status' });
});

member.get('/start/status', async (c) => {
  const d = c.get('deps'), u = c.get('user'), stage = S.stageOf(u), notice = <Flash text={await S.setting(d, 'notice')} />;
  if (stage === 'suspended') return Bare(c, 'ご利用の停止', <>{notice}<Empty title="現在、ご利用を停止しています"><p>利用規約に関わる確認を行っています。お問い合わせは{cfg(c).operator.mail}へお願いします。</p><Held u={u} /><Leave /></Empty></>);
  if (stage === 'waiting') {
    const n = (await S.one<{ n: number }>(d, `SELECT COUNT(*) AS n FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.gender='m' AND u.status='active' AND u.age_status='approved' AND u.admitted_at IS NULL AND u.queued_at<=?`, u.queued_at))!.n;
    return Bare(c, '順番待ち', <>{notice}<Empty title={`あなたの順番は${n}番目です`}><p>年齢確認は終わっています。男女の人数をそろえるため、女性の会員が増えたら、登録の早い順にご案内します。準備ができたらメールでお知らせします。</p><p>お待ちの間、料金はかかりません。</p>
      <LinkRow href="/me/edit" label="プロフィールを直す" /><LinkRow href="/me/photo" label="写真を用意する" /><Held u={u} /><Leave /></Empty></>);
  }
  if (stage !== 'age_pending') return back(c, HOME[stage]);
  return Bare(c, '確認中', <>{notice}<Empty title="書類の画像を受け取りました"><p>通常24時間以内に確認し、終わったらメールでお知らせします。画像は確認のあとすぐに消します。</p><LinkRow href="/me/photo" label="待っている間に写真を用意する" /><Held u={u} /><Leave /></Empty></>);
});
/** 使えない間も、返金と同意の取り消しはできるようにする。 */
const Held = ({ u }: { u: User }) => <>{u.gender === 'm' && u.admitted_at ? <LinkRow href="/me/pay" label="お支払いと返金" /> : null}{u.talk_ok ? <LinkRow href="/me/privacy" label="会話のデータを使うことへの同意を見直す" /> : null}{u.pace_ok ? <LinkRow href="/me/pace" label="連絡のペースを見せることへの同意を見直す" /> : null}</>;
const Leave = () => <p class="subs"><a class="sub" href="/me/leave">退会する</a></p>;

// ---- さがす ----
const AGE_FILTER = ['20代', '30代', '40代', '50代', '60代以上'] as const;
member.get('/search', async (c) => {
  const d = c.get('deps'), u = c.get('user'), q = c.req.query(), y = jstYear(d.now());
  const area = pick(AREAS, q.area), age = pick(AGE_FILTER, q.age), topic = pick(TOPICS, q.topic), page = Math.min(50, Math.max(0, Number(q.p) || 0)) | 0;
  // 希望が近い人: 自分と同じか、1つ隣の希望を選んだ人。使うのは本人が選んだ希望だけで、数えた目安では絞らない
  const at = WISHES.indexOf((u.wish ?? NO_WISH) as (typeof WISHES)[number]), wish = at >= 0 && at < 3, near = wish && q.near === '1';
  const from = age ? Number(age.slice(0, 2)) : 0, to = age ? (from === 60 ? 199 : from + 9) : 199;
  const rows = await S.all<S.Card>(d, `SELECT ${S.CARD} ${S.FROM} WHERE u.gender=?2 AND ${S.VISIBLE}
      AND NOT EXISTS (SELECT 1 FROM passes x WHERE x.from_id=?1 AND x.to_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.ended_at IS NULL AND m.a_id=MIN(?1,u.id) AND m.b_id=MAX(?1,u.id))
      AND (?3='' OR p.area=?3) AND (?4='' OR instr(p.topics, ?4)>0) AND u.birth_year BETWEEN ?5 AND ?6 AND (?9='' OR instr(?9, p.wish)>0)
    ORDER BY u.seen_day DESC, u.id LIMIT ?7 OFFSET ?8`,
    u.id, u.gender === 'f' ? 'm' : 'f', area ?? '', topic ? JSON.stringify(topic) : '', y - to, y - from, LIMITS.pageSize + 1, page * LIMITS.pageSize, near ? WISHES.slice(Math.max(0, at - 1), Math.min(3, at + 2)).join('/') : '');
  const qs = (p: number, n = near) => '/search?' + new URLSearchParams({ ...(age && { age }), ...(area && { area }), ...(topic && { topic }), ...(n && { near: '1' }), p: String(p) });
  const on = [age, area?.replace(/\(.*/, ''), topic].filter(Boolean).join('・');
  return Main(c, '/search', 'さがす', <>
    <div class="filters"><details class="filter"><summary><Icon n="filter" />{on || '条件をえらぶ'}</summary>
      <form method="get" action="/search" class="form"><label for="age">年代</label><Options name="age" all={AGE_FILTER} value={age} empty="指定しない" /><label for="area">地域</label><Options name="area" all={AREAS} value={area} empty="指定しない" /><label for="topic">話したいこと</label><Options name="topic" all={TOPICS} value={topic} empty="指定しない" />{near ? <input type="hidden" name="near" value="1" /> : null}<button class="btn wide">この条件でさがす</button></form>
    </details>{wish ? <a class={near ? 'near on' : 'near'} href={qs(0, !near)}>希望のペースが近い人{near ? <i class="vh">だけを表示中。押すと外します</i> : null}</a> : null}</div>
    {rows.length ? <div class="grid">{rows.slice(0, LIMITS.pageSize).map((r) => <PersonCard c={r} now={d.now()} />)}</div>
      : <Empty title="条件に合う方が見つかりませんでした"><p>{on || near ? '条件を減らすと見つかりやすくなります。' : '新しい会員が増えると、ここに表示されます。'}</p>{on || near ? <a class="btn line" href="/search">条件をはずす</a> : null}</Empty>}
    <div class="pager">{page ? <a href={qs(page - 1)}>前へ</a> : <span />}{rows.length > LIMITS.pageSize ? <a href={qs(page + 1)}>次へ</a> : null}</div>
  </>, { pad: false });
});

// ---- 相手のプロフィール ----
const Gone = (c: C) => Bare(c, '表示できません', <Empty title="この方のプロフィールは表示できません"><p>退会したか、公開の範囲が変わった可能性があります。</p><a class="btn line" href="/search">さがすに戻る</a></Empty>, { back: '/search', status: 403 });

async function Profile(c: C, r: S.Card, bad?: string) {
  const d = c.get('deps'), now = d.now(), times = parseList(r.times);
  return c.html(<Page config={cfg(c)} cls="tabbed">
    <Head title={r.nickname} back={r.match_id ? `/talk/${r.match_id}` : '/search'} right={<a class="iconbtn" href={`/u/${r.id}/report`} aria-label="通報・ブロック"><Icon n="dots" /></a>} />
    <main>
      <div class="bigpic"><Face c={r} clear={!!r.clear_ok} />{r.blur && !r.clear_ok ? <span class="picnote">ぼかした写真です</span> : null}</div>
      <div class="pad">
        <Flash text={bad} bad />
        <h2 class="who">{ageBand(r.birth_year, now)}<small>{r.area}</small></h2>
        <p class="marks"><span class="ok"><Icon n="check" />年齢確認済み</span><span>{seenLabel(r.seen_day, now)}</span></p>
        <PaceBox wish={r.wish} pace={paceOf(r.pace)} times={times.length ? times.join('、') : '未回答'} />
        <h3>自己紹介</h3><p class="about">{r.about || 'まだ書かれていません。'}</p>
        <h3>話したいこと</h3><p class="tags">{parseList(r.topics).map((t) => <span>{t}</span>)}</p>
        <Rows rows={[['希望するやり取り', r.style]]} />
        <p class="subs"><a class="sub" href={`/u/${r.id}/report`}>この方を通報・ブロックする</a></p>
      </div>
    </main>
    <div class="actbar">
      {r.match_id ? <a class="btn wide" href={`/talk/${r.match_id}`}><Icon n="talk" />メッセージを開く</a>
        : r.liked ? <p class="sent"><Icon n="heart" fill />いいねを送りました</p>
        : <><form method="post" action={`/u/${r.id}/pass`}><button class="btn line">見送る</button></form><form method="post" action={`/u/${r.id}/like`} class="grow"><button class="btn likebtn wide"><Icon n="heart" fill />{r.likes_me ? 'いいねを返す' : 'いいね'}</button></form></>}
    </div>
  </Page>, bad ? 409 : 200);
}
member.get('/u/:id', async (c) => { const r = await S.visibleCard(c.get('deps'), c.get('user').id, c.req.param('id')); return r ? Profile(c, r) : Gone(c); });
member.post('/u/:id/like', async (c) => {
  const d = c.get('deps'), u = c.get('user'), r = await S.visibleCard(d, u.id, c.req.param('id'));
  if (!r) return Gone(c);
  const got = await S.like(d, u, r);
  if (!got.ok) return Profile(c, r, got.reason);
  return back(c, got.matchId ? `/talk/${got.matchId}` : `/u/${r.id}`);
});
member.post('/u/:id/pass', async (c) => {
  const d = c.get('deps'), u = c.get('user'), r = await S.visibleCard(d, u.id, c.req.param('id'));
  if (r && !r.match_id) await S.run(d, 'INSERT OR IGNORE INTO passes (from_id,to_id) VALUES (?,?)', u.id, r.id);
  return back(c, r?.likes_me ? '/likes' : '/search');
});

// ---- はっきりした写真(本人と、許可した相手だけ) ----
member.get('/photo/:id', async (c) => {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id');
  if (id !== u.id) { const r = await S.visibleCard(d, u.id, id); if (!r?.clear_ok || !r.blur) return c.notFound(); }
  const p = await S.one<{ clear_key: string }>(d, 'SELECT clear_key FROM photos WHERE user_id=?', id);
  const sealed = p && (await d.files.get(p.clear_key));
  if (!sealed) return c.notFound();
  return c.body(await d.keys.openBytes(p.clear_key, sealed), 200, { 'Content-Type': 'image/jpeg' });
});

// ---- 通報とブロック ----
const ReportForm = (c: C, r: S.Reportable, bad?: string, near = Number(c.req.query('m')) || 0) => Bare(c, '通報・ブロック', <><Flash text={bad} bad />
  <form method="post" action={`/u/${r.id}/block`} class="form box" data-confirm={`${r.nickname}さんをブロックします。お互いに見えなくなり、メッセージも送れなくなります。`}><h2>ブロックする</h2><p>お互いのプロフィールとメッセージが見えなくなります。相手には知らせません。マイページから取り消せますが、これまでの会話は戻りません。</p><button class="btn line wide">ブロックする</button></form>
  <form method="post" action={`/u/${r.id}/report`} class="form box"><h2>通報する</h2><p>運営が24時間以内に確認します。通報したことは相手に伝わりません。「ふたりのペース」を見ていた相手とは、お互いの画面からその表示が消えます。相手には、あなたが見せるのをやめたときと同じように見えます。</p>
    <label for="category">理由</label><Options name="category" all={REPORT_CATEGORIES} />
    <label for="detail">くわしい内容(任意)</label><textarea id="detail" name="detail" rows={4} maxlength={500}></textarea>
    {r.match_id ? <fieldset><legend>運営に見せる会話</legend>
      <label class="agree"><input type="radio" name="attach" value="0" checked={!near} /><span>見せない</span></label>
      {LIMITS.reportEvidence.map((n) => <label class="agree"><input type="radio" name="attach" value={n} checked={!!near && n === LIMITS.reportEvidence[0]} /><span>新しいほうから{n}件</span></label>)}
      {near ? <><input type="hidden" name="near" value={near} /><p class="note">選んだメッセージの前後{LIMITS.reportAround}件も一緒に見せます。</p></> : null}
      <p class="note">運営が会話を読めるのは、ここで見せると選んだ分だけです。前のほうの会話を見せたいときは、そのページの「このあたりの会話を通報する」から進んでください。</p></fieldset> : null}
    <label class="agree"><input type="checkbox" name="block" value="1" checked /><span>一緒にブロックする</span></label>
    <button class="btn danger wide">通報する</button></form>
  <p class="note">危険を感じるときは110番へ。相談は警察相談専用電話 #9110 へつながります。</p></>, { back: r.match_id ? '/talk' : `/u/${r.id}`, status: bad ? 400 : 200 });
member.get('/u/:id/report', async (c) => { const r = await S.reportable(c.get('deps'), c.get('user').id, c.req.param('id')); return r ? ReportForm(c, r) : Gone(c); });
member.post('/u/:id/report', async (c) => {
  const d = c.get('deps'), u = c.get('user'), r = await S.reportable(d, u.id, c.req.param('id')), f = await c.req.parseBody(), cat = pick(REPORT_CATEGORIES, f.category);
  if (!r) return Gone(c);
  if (!cat) return ReportForm(c, r, '理由を選んでください。');
  if (!(await S.rateLimit(d, 'report:' + u.id, 10, 86400000))) return ReportForm(c, r, '今日の通報の上限に達しました。急ぐときは警察相談専用電話 #9110 へご相談ください。');
  const id = randomId(), detail = String(f.detail ?? '').trim().slice(0, 500);
  const last = LIMITS.reportEvidence.find((n) => String(n) === f.attach), talk = last && r.match_id ? await S.evidence(d, u.id, r.match_id, last, Number(f.near) || 0) : null;
  await d.db.batch([...S.noUse(d, u.id, r.email_hash), d.db.prepare('INSERT INTO reports (id,reporter_id,target_id,target_no,target_hash,category,detail_enc,evidence,match_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(
    id, u.id, r.id, r.member_no, r.email_hash, cat, detail ? await d.keys.seal('report:' + id, detail) : null, talk ? JSON.stringify(talk) : null, talk ? r.match_id : null, d.now())]);
  if (f.block) await S.block(d, u.id, r);
  const tell = S.tellReports(d).catch(() => console.error('report notice failed')); // 送れなければ、定期処理がもう一度送る
  if (d.later) d.later(tell); else await tell;
  return Bare(c, '通報しました', <Empty title="通報を受け付けました"><p>24時間以内に確認します。ご協力ありがとうございます。</p><a class="btn line" href="/search">さがすに戻る</a></Empty>);
});
member.post('/u/:id/block', async (c) => {
  const d = c.get('deps'), u = c.get('user'), r = await S.reportable(d, u.id, c.req.param('id'));
  if (!r) return Gone(c);
  await S.block(d, u.id, r);
  return Bare(c, 'ブロックしました', <Empty title={`${r.nickname}さんをブロックしました`}><p>お互いのプロフィールとメッセージは、もう見えません。相手が登録し直しても、同じメールアドレスなら見えないままです。</p><a class="btn line" href="/search">さがすに戻る</a></Empty>);
});

// ---- お相手から ----
member.get('/likes', async (c) => {
  const d = c.get('deps'), u = c.get('user'), sent = c.req.query('t') === 'sent';
  const rows = sent
    ? await S.all<S.Card>(d, `SELECT ${S.CARD} ${S.FROM} JOIN likes y ON y.to_id=u.id AND y.from_id=?1 WHERE ${S.VISIBLE} ORDER BY y.created_at DESC LIMIT 50`, u.id)
    : await S.all<S.Card>(d, `SELECT ${S.CARD} ${S.FROM} JOIN likes y ON y.from_id=u.id AND y.to_id=?1 WHERE ${S.VISIBLE}
        AND NOT EXISTS (SELECT 1 FROM likes k WHERE k.from_id=?1 AND k.to_id=u.id) AND NOT EXISTS (SELECT 1 FROM passes x WHERE x.from_id=?1 AND x.to_id=u.id) ORDER BY y.created_at DESC LIMIT 50`, u.id);
  if (!sent) await S.run(d, 'UPDATE users SET likes_seen_at=?1 WHERE id=?2 AND EXISTS (SELECT 1 FROM likes WHERE to_id=?2 AND created_at>users.likes_seen_at)', d.now(), u.id);
  return Main(c, '/likes', 'お相手から', <>
    <div class="seg"><a href="/likes" class={sent ? '' : 'on'}>届いたいいね</a><a href="/likes?t=sent" class={sent ? 'on' : ''}>送ったいいね</a></div>
    {rows.length ? <div class="grid">{rows.map((r) => <PersonCard c={r} now={d.now()} />)}</div> : <Empty title={sent ? 'まだいいねを送っていません' : 'まだいいねは届いていません'}><p>気になる方にいいねを送ると、お互いのことを知るきっかけになります。</p><a class="btn line" href="/search">さがす</a></Empty>}
  </>, { pad: false });
});

// ---- メッセージ ----
member.get('/talk', async (c) => {
  const d = c.get('deps'), u = c.get('user');
  const rows = await S.all<S.Card & { mid: string; last_at: number; unread: number; started: number }>(d, `SELECT ${S.CARD}, y.id AS mid, y.last_at, y.last_sender IS NOT NULL AS started,
      (y.last_sender<>?1 AND y.last_at>CASE WHEN y.a_id=?1 THEN y.a_read_at ELSE y.b_read_at END) AS unread
    FROM matches y JOIN users u ON u.id=CASE WHEN y.a_id=?1 THEN y.b_id ELSE y.a_id END LEFT JOIN profiles p ON p.user_id=u.id WHERE y.ended_at IS NULL AND (y.a_id=?1 OR y.b_id=?1) AND ${S.VISIBLE} ORDER BY y.last_at DESC LIMIT 50`, u.id);
  const ended = await S.endedTalks(d, u.id);
  return Main(c, '/talk', 'メッセージ', <>{rows.length ? <ul class="talks">{rows.map((r) => <li><a href={`/talk/${r.mid}`} class={r.unread ? 'unread' : ''}>
      <span class="ava"><Face c={r} /></span><span class="tx"><b>{r.nickname}</b><small>{ageBand(r.birth_year, d.now())}・{r.area.replace(/\(.*/, '')}</small><span>{r.unread ? '新しいメッセージがあります' : r.started ? 'やり取り中' : 'マッチしました。最初のメッセージを送りましょう'}</span></span><time>{jstDay(r.last_at) === jstDay(d.now()) ? timeLabel(r.last_at) : dayLabel(r.last_at)}</time></a></li>)}</ul>
    : <Empty title="まだマッチした方はいません"><p>お互いにいいねをすると、ここでメッセージを送れます。</p><a class="btn line" href="/search">さがす</a></Empty>}
    {ended.length ? <section class="ended"><h2>終わった会話</h2><p class="note">会話はもう表示できません。困ったことがあった場合は、終わってから{LIMITS.endedTalkDays}日以内なら、会話を添えて通報できます。</p><ul class="plain">{ended.map((e) => <li><span>{e.nickname}<small>{dayLabel(e.ended_at)}に終了</small></span><a class="btn line small" href={`/u/${e.id}/report`}>通報する</a></li>)}</ul></section> : null}</>, { pad: false });
});

const Bubble = ({ m }: { m: S.Msg }) => <li class={m.mine ? 'mine' : ''} data-seq={m.seq}><p>{m.text}</p><time>{timeLabel(m.at)}</time></li>;
const Bubbles = ({ list, prev }: { list: S.Msg[]; prev?: string }) => { let day = prev ?? ''; return <>{list.map((m) => { const k = jstDay(m.at), h = k !== day; day = k; return <>{h ? <li class="day" data-day={k}>{dayLabel(m.at)}</li> : null}<Bubble m={m} /></>; })}</>; };

async function Room(c: C, mid: string, bad?: string, draft?: string) {
  const d = c.get('deps'), u = c.get('user'), m = await S.matchFor(d, u.id, mid), r = m && (await S.visibleCard(d, u.id, m.other));
  if (!m || !r) return Gone(c);
  const paid = S.hasPaid(d, u), open = (await S.setting(d, 'messaging_open')) === '1';
  const before = Number(c.req.query('before')) || undefined, list = paid ? await S.messages(d, u.id, mid, -1, LIMITS.messagesPerPage, before) : [];
  if (paid && !before && m.last_at > m.read_at) await S.markRead(d, u.id, mid, m.last_at);
  // 二人の記録は、開いたときだけ数える(会話を開くたびに数えると、データベースの1日の枠を多く使う)
  const pair = !!m.pace && paid, weeks = pair && c.req.query('pace') === '1' ? await pairRecord(d, u.id, mid) : null;
  const grant = !!(await S.one(d, 'SELECT 1 FROM photo_grants WHERE owner_id=? AND viewer_id=?', u.id, r.id)), mine = !!(await S.one(d, 'SELECT 1 FROM photos WHERE user_id=?', u.id));
  return c.html(<Page config={cfg(c)} cls="room">
    <Head title={<a href={`/u/${r.id}`}>{r.nickname}</a>} back="/talk" right={<a class="iconbtn" href={`/u/${r.id}/report`} aria-label="通報・ブロック"><Icon n="dots" /></a>} />
    <main>
      <details class="roomtools"><summary><span class="ava"><Face c={r} clear={!!r.clear_ok} /></span><span>{ageBand(r.birth_year, d.now())}・{r.area.replace(/\(.*/, '')}</span><small>写真の許可・会話を終える</small></summary>
        <form method="post" action={`/talk/${mid}/photo`}><p>{mine ? (grant ? '相手に、はっきりした写真を見せています。' : '相手には、ぼかした写真だけが見えています。') : '写真はまだ登録していません。'}</p>{mine ? <button class="btn line small" name="show" value={grant ? 'off' : 'on'}>{grant ? 'ぼかしに戻す' : 'はっきりした写真を見せる'}</button> : <a class="btn line small" href="/me/photo">写真を登録する</a>}</form>
        <form method="post" action={`/talk/${mid}/end`} data-confirm="会話を終えます。お互いの画面からメッセージが消え、元に戻せません。"><p>会話を終えると、お互いの画面からメッセージが消えます。通報に備えて{LIMITS.endedTalkDays}日だけ保管し、そのあと消します。{u.talk_ok && u.talk_ok === d.config.talkUse ? `会話のデータを使うことに同意しているため、相手も同意しているときは、画面に出さずに${LIMITS.keptTalkDays}日まで残します。通報やブロックがあった会話は、${LIMITS.endedTalkDays}日で消します。` : null}</p><button class="btn line small">会話を終える</button></form></details>
      {weeks ? <section class="pair" data-stay><h3>ふたりのペース<a href={`/talk/${mid}`}>閉じる</a></h3><p class="note">1週間のやり取り(往復)</p><PaceBars weeks={weeks} /><p class="note">この画面は、ふたりにだけ見えます。どちらの返事が遅いかは出しません。</p></section>
        : pair ? <a class="pair" href={`/talk/${mid}?pace=1`}>ふたりのペース<small>1週間ごとのやり取りを見る</small></a> : null}
      {paid && (before || list.length === LIMITS.messagesPerPage) ? <p class="older">{list.length === LIMITS.messagesPerPage ? <a href={`/talk/${mid}?before=${list[0]!.seq}`}>前のメッセージ</a> : <span />}{before ? <a href={`/talk/${mid}`}>最新に戻る</a> : null}</p> : null}
      {before && list.length ? <p class="older"><a href={`/u/${r.id}/report?m=${list[Math.floor(list.length / 2)]!.seq}`}>このあたりの会話を通報する</a></p> : null}
      {paid ? <ol class="msgs" data-chat={before ? undefined : `/talk/${mid}/new`}>{list.length ? <Bubbles list={list} /> : <li class="day">マッチしました。最初のメッセージを送りましょう</li>}</ol>
        : <Empty title={m.last_sender && m.last_sender !== u.id ? 'メッセージが届いています' : 'マッチしました'}><p>メッセージを読む、送るには、{cfg(c).periodDays}日間{yen(cfg(c).price)}のお支払いが必要です。自動更新はありません。</p><a class="btn" href="/me/pay">お支払いの方法を見る</a></Empty>}
    </main>
    {!paid ? null : !open ? <div class="composer"><p class="note">いまはメッセージの送信を止めています。再開までお待ちください。</p></div>
      : <form class="composer" method="post" action={`/talk/${mid}`}><Flash text={bad} bad /><textarea id="msg" name="text" rows={1} maxlength={LIMITS.messageLength} required placeholder="メッセージを書く" aria-label="メッセージ">{draft}</textarea><button class="sendbtn" aria-label="送る"><Icon n="send" fill /></button></form>}
  </Page>, bad ? 400 : 200);
}
member.get('/talk/:mid', (c) => Room(c, c.req.param('mid')));
member.get('/talk/:mid/new', async (c) => {
  const d = c.get('deps'), u = c.get('user'), mid = c.req.param('mid'), m = await S.matchFor(d, u.id, mid);
  if (!m || !S.hasPaid(d, u)) return c.body(null, 403);
  const list = await S.messages(d, u.id, mid, Number(c.req.query('after')) || 0);
  if (!list.length) { if (m.last_at > m.read_at) await S.markRead(d, u.id, mid, m.last_at); return c.body(null, 204); }
  // 一度に読み切れないときは、読んだところまでを既読にし、続きがあることを画面に伝える
  const more = list.length === LIMITS.messagesPerPage;
  await S.markRead(d, u.id, mid, more ? Math.min(m.last_at - 1, list.at(-1)!.at) : m.last_at);
  return c.html(<Bubbles list={list} prev={c.req.query('day')} />, 200, more ? { 'X-More': '1' } : {});
});
member.post('/talk/:mid', async (c) => {
  const d = c.get('deps'), u = c.get('user'), mid = c.req.param('mid'), text = String((await c.req.parseBody()).text ?? '').replace(/\r\n/g, '\n').trim();
  if (!(await S.matchFor(d, u.id, mid))) return Gone(c);
  if (!S.hasPaid(d, u)) return back(c, '/me/pay');
  if ((await S.setting(d, 'messaging_open')) !== '1') return Room(c, mid);
  if (!text) return back(c, `/talk/${mid}`);
  if (text.length > LIMITS.messageLength) return Room(c, mid, `${LIMITS.messageLength}字までで書いてください。`, text.slice(0, LIMITS.messageLength));
  const v = checkMessage(text);
  if (!v.ok) return Room(c, mid, v.reason, text);
  if (!(await S.rateLimit(d, 'msg:' + u.id, 60, 600000))) return Room(c, mid, '短い時間に多く送りすぎています。少し待ってください。', text);
  await S.sendMessage(d, u.id, mid, text);
  return back(c, `/talk/${mid}`);
});
member.post('/talk/:mid/photo', async (c) => {
  const d = c.get('deps'), u = c.get('user'), mid = c.req.param('mid'), m = await S.matchFor(d, u.id, mid);
  if (!m) return Gone(c);
  // 押した回数ではなく、選んだ状態にそろえる(二度押しで逆にならない)
  if ((await c.req.parseBody()).show !== 'on') await S.run(d, 'DELETE FROM photo_grants WHERE owner_id=? AND viewer_id=?', u.id, m.other);
  else await S.run(d, 'INSERT OR IGNORE INTO photo_grants (owner_id,viewer_id) SELECT user_id,?2 FROM photos WHERE user_id=?1', u.id, m.other);
  return back(c, `/talk/${mid}`);
});
member.post('/talk/:mid/end', async (c) => {
  const d = c.get('deps'), u = c.get('user'), m = await S.matchFor(d, u.id, c.req.param('mid'));
  if (m) await d.db.batch([
    ...S.endStatements(d, u.id, m.other),
    d.db.prepare('INSERT OR IGNORE INTO passes (from_id,to_id) VALUES (?1,?2),(?2,?1)').bind(u.id, m.other),
  ]);
  return back(c, '/talk');
});

// ---- マイページ ----
const getProfile = (c: C) => S.one<Prof>(c.get('deps'), 'SELECT * FROM profiles WHERE user_id=?', c.get('user').id);
const myPhoto = (c: C) => S.one<{ level: number; status: string; blur: string }>(c.get('deps'), 'SELECT level,status,blur FROM photos WHERE user_id=?', c.get('user').id);
const PHOTO_STATUS: Record<string, string> = { pending: '確認中', approved: '公開中(ぼかし)', rejected: '使えませんでした' };

member.get('/me', async (c) => {
  const d = c.get('deps'), u = c.get('user'), p = (await getProfile(c))!, f = await myPhoto(c), paid = (u.paid_until ?? 0) > d.now();
  return Main(c, '/me', 'マイページ', <>
    <Flash text={await S.setting(d, 'notice')} />
    <div class="mecard"><span class="ava big"><Face c={{ id: u.id, blur: f?.blur ?? null, nickname: p.nickname }} /></span><div><b>{p.nickname}</b><small>{ageBand(u.birth_year!, d.now())}・{p.area.replace(/\(.*/, '')}</small></div></div>
    {u.gender === 'm' ? <a class={`plan ${paid ? 'on' : ''}`} href="/me/pay"><b>{paid ? `${dayLabel(u.paid_until!)}までメッセージを使えます` : 'メッセージを使うにはお支払いが必要です'}</b><small>{paid ? '自動更新はありません' : `${d.config.periodDays}日間 ${yen(d.config.price)}`}</small></a> : null}
    <div class="list"><LinkRow href="/me/edit" label="プロフィール" /><LinkRow href="/me/photo" label="写真" note={f ? PHOTO_STATUS[f.status] : '未登録'} />{u.gender === 'm' ? <LinkRow href="/me/pay" label="お支払い" /> : null}<LinkRow href="/me/privacy" label="公開範囲とお知らせ" note={u.hidden ? 'いいねした相手だけ' : null} /><LinkRow href="/me/pace" label="連絡のペース" note={u.pace_ok === PACE_TERMS ? '見せています' : '見せていません'} /><LinkRow href="/me/blocks" label="ブロックした方" /><LinkRow href="/safety" label="安全への取り組み" /><LinkRow href="/terms" label="利用規約" /></div>
    <form method="post" action="/logout"><button class="btn line wide">ログアウト</button></form><Leave /></>, { pad: false });
});
const EditPage = (c: C, p: Partial<Prof>, bad?: string) => Bare(c, 'プロフィール', <><Flash text={bad} bad /><form method="post" action="/me/edit" class="form"><ProfileFields p={p} /><button class="btn wide">保存する</button></form></>, { back: '/home', status: bad ? 400 : 200 });
member.get('/me/edit', async (c) => EditPage(c, (await getProfile(c)) ?? {}));
member.post('/me/edit', async (c) => { const { p, bad } = await readProfile(c); if (bad) return EditPage(c, p, bad); await saveProfile(c, p); return back(c, S.stageOf(c.get('user')) === 'ready' ? '/me' : '/start/status'); });

member.get('/me/photo', async (c) => {
  const f = await myPhoto(c);
  return Bare(c, '写真', <><p>写真は任意です。ほかの会員には、ぼかした写真だけが見えます。はっきりした写真は、メッセージの画面で許可した相手にだけ見えます。</p>
    {f ? <div class="box photo-now"><span class="ava big"><Face c={{ id: c.get('user').id, blur: f.blur, nickname: 'あなた' }} /></span><div><b>{PHOTO_STATUS[f.status]}</b><small>{f.status === 'pending' ? '通常24時間以内に確認します' : f.status === 'rejected' ? '別の写真を選んでください' : `ぼかしの強さ ${f.level}`}</small><form method="post" action="/me/photo/delete" data-confirm="写真を消します。許可した相手からも見えなくなります。"><button class="btn line small">写真を消す</button></form></div></div> : null}
    <form class="form" data-photo="/me/photo">
      <label class="btn line wide filebtn" for="photo_file"><Icon n="camera" />{f ? '別の写真を選ぶ' : '写真を選ぶ'}<input id="photo_file" type="file" accept="image/*" /></label>
      <div class="blurbox" hidden><div class="two"><figure><canvas data-blur></canvas><figcaption>みんなに見える写真</figcaption></figure><figure><canvas data-clear></canvas><figcaption>許可した相手に見える写真</figcaption></figure></div><label for="level">ぼかしの強さ</label><input id="level" name="level" type="range" min="1" max="5" value="3" /></div>
      <p class="flash bad" data-error hidden></p><button class="btn wide" disabled>この写真を使う</button>
      <p class="note">本人が写った写真か、風景や持ち物の写真を使ってください。家族や知人が写った写真は使えません。撮影場所の情報は、送る前に消えます。</p>
    </form></>, { back: '/home' });
});
member.post('/me/photo', async (c) => {
  const d = c.get('deps'), u = c.get('user'), f = await c.req.parseBody(), level = Number(f.level);
  if (!(f.clear instanceof File) || !(f.blur instanceof File) || !(level >= 1 && level <= 5)) return c.json({ error: '写真を選んでください。' }, 400);
  if (f.clear.size > LIMITS.clearPhotoBytes || f.blur.size > LIMITS.blurPhotoBytes) return c.json({ error: '写真が大きすぎます。' }, 400);
  if (d.level || d.fileLevel) return c.json({ error: 'いまは新しい写真の受け付けを止めています。' }, 503);
  const clear = new Uint8Array(await f.clear.arrayBuffer()), blur = new Uint8Array(await f.blur.arrayBuffer());
  const bad = checkJpeg(clear, LIMITS.clearPhotoBytes) ?? checkJpeg(blur, LIMITS.blurPhotoBytes);
  if (bad) return c.json({ error: bad }, 400);
  if (!(await S.rateLimit(d, 'photo:' + u.id, 5, 86400000)) || !(await S.rateLimit(d, 'photo:all', 300, 86400000))) return c.json({ error: '今日はもう写真を変えられません。明日お試しください。' }, 429);
  const used = (await S.one<{ n: number }>(d, 'SELECT COALESCE(SUM(bytes),0) AS n FROM photos'))!.n;
  if (used + clear.length > LIMITS.photoTotalBytes) return c.json({ error: 'いまは新しい写真の受け付けを止めています。' }, 507);
  const old = await S.one<{ clear_key: string }>(d, 'SELECT clear_key FROM photos WHERE user_id=?', u.id), key = 'photo/' + randomId();
  // 読んだときの写真のままなら差し替える。同時に2枚送られたら、負けたほうは登録されず、画像も消える
  const ok = await S.putFile(d, key, clear, undefined, async () => {
    const [r] = await d.db.batch([
      d.db.prepare(`INSERT INTO photos (user_id,clear_key,blur,bytes,level,status,created_at) SELECT id,?2,?3,?4,?5,'pending',?6 FROM users WHERE id=?1 AND status='active'
        ON CONFLICT(user_id) DO UPDATE SET clear_key=?2, blur=?3, bytes=?4, level=?5, status='pending', created_at=?6 WHERE photos.clear_key=?7`).bind(u.id, key, b64(blur).replace(/-/g, '+').replace(/_/g, '/'), clear.length, Math.round(level), d.now(), old?.clear_key ?? ''),
      d.db.prepare('DELETE FROM photo_grants WHERE owner_id=?').bind(u.id), // 写真を替えたら、許可もやり直す
    ]);
    return !!r!.meta.changes;
  });
  if (!ok) return c.json({ error: '写真を保存できませんでした。画面を読み込み直してお試しください。' }, 409);
  await S.dropFiles(d, [old?.clear_key]);
  return c.json({ to: '/me/photo' });
});
member.post('/me/photo/delete', async (c) => {
  const d = c.get('deps'), u = c.get('user'), p = await S.one<{ clear_key: string }>(d, 'DELETE FROM photos WHERE user_id=? RETURNING clear_key', u.id);
  await S.run(d, 'DELETE FROM photo_grants WHERE owner_id=?', u.id);
  await S.dropFiles(d, [p?.clear_key]);
  return back(c, '/me/photo');
});

const PrivacyPage = async (c: C, bad?: string) => {
  const d = c.get('deps'), u = (await S.userById(d, c.get('user').id))!, list = await S.all<{ id: string; hint: string }>(c.get('deps'), 'SELECT id,hint FROM hidden_contacts WHERE user_id=?', u.id);
  return Bare(c, '公開範囲とお知らせ', <><Flash text={bad} bad />
    <form method="post" action="/me/privacy" class="form box">
      <label class="switch"><span><b>いいねした相手にだけ表示する</b><small>検索に出なくなります。いいねした相手と、マッチした相手だけが見られます</small></span><input type="checkbox" name="hidden" value="1" checked={!!u.hidden} /></label>
      <label class="switch"><span><b>お知らせをメールで受け取る</b><small>1日1通までです。件名は「お知らせがあります」で、内容は書きません</small></span><input type="checkbox" name="notify" value="1" checked={!!u.notify} /></label>
      <TalkUse use={d.config.talkUse} on={u.talk_ok === d.config.talkUse} />
      <button class="btn wide">保存する</button></form>
    <div class="box"><h2>知人に見せない</h2><p>知っている人のメールアドレスを入れておくと、その人が登録していても、あなたのことは表示されません。その人が登録しているかどうかは、お知らせしません。すでにマッチしている方には効きません。見せたくないときは、会話を終えるかブロックしてください。アドレスは元に戻せない形に変えて保存します。</p>
      <form method="post" action="/me/contacts" class="form"><label for="email">知人のメールアドレス</label><input id="email" name="email" type="email" required autocomplete="off" /><button class="btn line wide">追加する</button></form>
      {list.length ? <ul class="plain">{list.map((x) => <li><span>{x.hint}</span><form method="post" action={`/me/contacts/${x.id}/delete`}><button class="btn line small">外す</button></form></li>)}</ul> : null}</div></>, { back: '/me', status: bad ? 400 : 200 });
};
member.get('/me/privacy', (c) => PrivacyPage(c));
member.post('/me/privacy', async (c) => {
  const f = await c.req.parseBody(), d = c.get('deps'), u = c.get('user'), ok = talkOk(d, f.talk_ok);
  await d.db.batch([
    d.db.prepare('UPDATE users SET hidden=?1, notify=?2, talk_ok=?3 WHERE id=?4').bind(f.hidden ? 1 : 0, f.notify ? 1 : 0, ok, u.id),
    ...(ok ? [] : [S.dropKept(d, u.id)]), // 取り消したら、残していた会話をその場で消す
  ]);
  return back(c, '/me');
});
// ---- 連絡のペース ----
const waitLabel = (ms: number) => (ms < 3600000 ? '1時間以内' : ms < 86400000 ? `約${Math.round(ms / 3600000)}時間` : `約${Math.round(ms / 86400000)}日`);
member.get('/me/pace', async (c) => {
  const d = c.get('deps'), u = c.get('user'), on = u.pace_ok === PACE_TERMS, contact = cfg(c).operator.mail;
  if (!on) return Bare(c, '連絡のペースを見せる', <><Flash text={c.req.query('off') ? '見せるのをやめました。表示と、計算した値は消えました。' : null} /><form method="post" action="/me/pace" class="form"><PaceUse contact={contact} /><button class="btn wide">この内容で保存する</button></form></>, { back: '/home' });
  const now = d.now(), monday = weekStart(now), e = await myPace(d, u.id), rec = await myRecord(d, u.id), done = e?.day === jstDay(monday) || u.pace_at! >= monday;
  const mine = e && e.talk !== null && e.reply !== null ? paceOf(`${e.talk}-${e.reply}`) : null;
  return Bare(c, '連絡のペース', <>
    <form method="post" action="/me/pace" class="box form"><label class="switch"><span><b>ほかの会員に見せる</b><small>外すと、表示はすぐに消えます。もう一度入れると、そこから数え直します</small></span><input type="checkbox" name="pace_ok" value={String(PACE_TERMS)} checked /></label><button class="btn line wide">保存する</button></form>
    <PaceBox title="相手からの見え方" wish={u.wish} pace={mine} note={<>次に新しくなる日 {dayLabel(done ? monday + 7 * 86400000 : now)}{done ? '(月)' : null}{mine ? null : <><br />目安は、見せ始めてから{LIMITS.paceWaitDays / 7}週間がたち、{LIMITS.paceMinTrips}往復以上の会話が{LIMITS.paceMinTalks}件以上あると出ます。相手が見せるのをやめたときなど、会話があっても数えられないことがあります。</>}</>} />
    <section class="pace"><h3>自分だけに見える記録</h3><p class="note">1週間のやり取り(往復、続いている会話の合計)</p><PaceBars weeks={rec.weeks} /><Rows rows={[['返事までの時間', rec.wait === null ? 'まだありません' : `真ん中の値で${waitLabel(rec.wait)}`]]} /></section>
    <p class="note">数えるのは、相手も同意している会話だけです。ブロックした相手や、通報のあった会話は数えません。</p>
    <details class="more"><summary>同意した内容を見る</summary><PaceTerms contact={contact} /></details></>, { back: '/home' });
});
member.post('/me/pace', async (c) => { const on = paceAgreed((await c.req.parseBody()).pace_ok); await setPace(c.get('deps'), c.get('user').id, on); return back(c, on || !c.get('user').pace_ok ? '/me/pace' : '/me/pace?off=1'); });
member.post('/me/contacts', async (c) => {
  const d = c.get('deps'), u = c.get('user'), e = normalizeEmail((await c.req.parseBody()).email);
  if (!e) return PrivacyPage(c, 'メールアドレスの形が正しくありません。');
  const n = (await S.one<{ n: number }>(d, 'SELECT COUNT(*) AS n FROM hidden_contacts WHERE user_id=?', u.id))!.n;
  if (n >= LIMITS.hiddenContacts || !(await S.rateLimit(d, 'contact:' + u.id, 10, 86400000))) return PrivacyPage(c, `登録できるのは${LIMITS.hiddenContacts}件まで、1日10回までです。`);
  await addContact(d, u.id, e);
  return back(c, '/me/privacy');
});
member.post('/me/contacts/:id/delete', async (c) => { await S.run(c.get('deps'), 'DELETE FROM hidden_contacts WHERE id=? AND user_id=?', c.req.param('id'), c.get('user').id); return back(c, '/me/privacy'); });

member.get('/me/blocks', async (c) => {
  const rows = await S.all<{ id: string; label: string; to_id: string | null }>(c.get('deps'), 'SELECT b.id, b.label, p.user_id AS to_id FROM blocks b LEFT JOIN profiles p ON p.user_id=b.to_id WHERE b.from_id=? ORDER BY b.at DESC', c.get('user').id);
  return Bare(c, 'ブロックした方', rows.length ? <ul class="plain">{rows.map((r) => <li><span>{r.label}</span>{r.to_id ? <a class="sub" href={`/u/${r.to_id}/report`}>通報する</a> : null}<form method="post" action={`/me/blocks/${r.id}/delete`}><button class="btn line small">取り消す</button></form></li>)}</ul> : <Empty title="ブロックした方はいません" />, { back: '/me' });
});
member.post('/me/blocks/:id/delete', async (c) => { await S.run(c.get('deps'), 'DELETE FROM blocks WHERE from_id=? AND id=?', c.get('user').id, c.req.param('id')); return back(c, '/me/blocks'); });

// ---- お支払い ----
member.use('/me/pay', async (c, next) => (c.get('user').gender === 'm' ? next() : back(c, '/me')));
member.use('/me/pay/*', async (c, next) => (c.get('user').gender === 'm' ? next() : back(c, '/me')));
member.get('/me/pay', async (c) => {
  const d = c.get('deps'), u = c.get('user'), cf = d.config, open = await openPayment(d, u.id), next = await nextPayment(d, u), paid = (u.paid_until ?? 0) > d.now(), ready = S.stageOf(u) === 'ready';
  const asks = await S.all<Refund>(d, 'SELECT * FROM refunds WHERE user_id=? AND done_at IS NULL', u.id);
  const past = await S.all<Payment>(d, "SELECT * FROM payments WHERE user_id=? AND status IN ('confirmed','refunding','refunded') ORDER BY requested_at DESC LIMIT 12", u.id);
  return Bare(c, 'お支払い', <>
    {paid ? <p class="flash">{dayLabel(u.paid_until!)}までメッセージを使えます。{next || open ? null : '続ける場合は、いま申し込むと残りの日数に足されます。'}</p> : null}
    {asks.map((x) => x.sent_at ? <p class="flash">{yen(x.amount)}の返金先を受け取りました。返金が終わったらメールでお知らせします。</p> : <p class="flash">{yen(x.amount)}の返金があります。<a href={`/refund/${x.id}`}>返金先を送る</a></p>)}
    {open ? <><h2>振込のご案内</h2><p class="amount">{yen(open.amount)}</p>
      <Rows rows={[['振込先', `${cf.bank.name} ${cf.bank.branch}`], ['口座', `${cf.bank.type} ${cf.bank.number}`], ['口座名義', cf.bank.holder], ['依頼人名', <b class="no">{u.member_no}</b>], ['期限', `${dayLabel(open.expires_at)}まで`]]} />
      <p class="flash">振込の依頼人名を、お名前から会員番号 <b>{u.member_no}</b> に変えてください。どなたの入金かが分かり、こちらにお名前が残りません。</p>
      <ul class="notes"><li>入金を確認したら、24時間以内に使えるようにし、メールでお知らせします。</li><li>通帳や明細には、口座名義が残ります。家族と共有している口座からの振込にはご注意ください。</li><li>振込手数料はご負担ください。</li></ul>
      <form method="post" action="/me/pay/cancel" data-confirm="申込みを取り消します。すでに振り込んだ場合は、取り消さずにお待ちください。"><button class="btn line wide">申込みを取り消す</button></form></>
      : next ? <><h2>次の期間</h2><p>{dayLabel(next.period_start!)}から{dayLabel(next.period_end!)}までの分も支払い済みです。先に払えるのは、次の1回分までです。</p><form method="post" action="/me/pay/refund" data-confirm="始まっていない分を取りやめ、全額の返金を頼みます。取りやめた分は、すぐに使えなくなります。"><button class="btn line wide">始まっていない分の返金を頼む</button></form></>
      : !ready ? <p>いまは新しい申込みができません。確認が終わると申し込めます。</p>
      : <><div class="offer"><b>{yen(cf.price)}</b><span>{cf.periodDays}日間・税込</span></div><Rows rows={[['できること', 'マッチした相手とのメッセージ'], ['支払い方法', `銀行振込の前払い(申込みから${LIMITS.paymentWaitDays}日以内)`], ['自動更新', 'なし。期限が来ると終わります'], ['始まる日', '入金を確認した日。残りがあるときは、その続きから'], ['取り消し', '振り込む前なら、この画面からいつでもできます'], ['返金', '始まる前は全額。運営の都合で終えるときは残りの日数分。ご都合による途中の終了と、違反による強制退会では返金しません']]} />
        <form method="post" action="/me/pay"><button class="btn wide">{yen(cf.price)}で申し込む</button></form><p class="note">申し込むと、振込先を表示します。まだ支払いは発生しません。<a href="/law">特定商取引法に基づく表示</a></p></>}
    {past.length ? <><h2>これまでのお支払い</h2><ul class="plain">{past.map((p) => <li><span>{p.received_day?.replaceAll('-', '/')}<small>{p.status === 'refunded' ? '返金済み' : p.status === 'refunding' ? '返金の手続き中' : `${dayLabel(p.period_start!)}〜${dayLabel(p.period_end!)}`}</small></span><b>{yen(p.amount)}</b></li>)}</ul></> : null}</>, { back: '/me' });
});
member.post('/me/pay', async (c) => { if (S.stageOf(c.get('user')) !== 'ready') return back(c, '/me/pay'); const r = await requestPayment(c.get('deps'), c.get('user')); return back(c, r?.redirect ?? '/me/pay'); });
member.post('/me/pay/refund', async (c) => {
  const id = await cancelNext(c.get('deps'), c.get('user').id);
  return back(c, id ? `/refund/${id}` : '/me/pay');
});
member.post('/me/pay/cancel', async (c) => { await S.run(c.get('deps'), "UPDATE payments SET status='cancelled' WHERE user_id=? AND status='waiting'", c.get('user').id); return back(c, '/me/pay'); });

// ---- 退会 ----
member.get('/me/leave', async (c) => {
  const d = c.get('deps'), u = c.get('user'), next = await nextPayment(d, u), open = await openPayment(d, u.id), paid = u.gender === 'm' && (u.paid_until ?? 0) > d.now();
  return Bare(c, '退会', <><h2>退会すると、すぐに消えるもの</h2><ul class="notes"><li>プロフィールと写真</li><li>いいねとマッチ</li><li>メールアドレス</li></ul>
    <h2>{LIMITS.endedTalkDays}日後に消えるもの</h2><p>メッセージは、お互いの画面からすぐに消えます。相手が通報できるように、会員番号、ニックネーム、アドレスの照合用の値と一緒に{LIMITS.endedTalkDays}日だけ残し、そのあと消します。{u.talk_ok && u.talk_ok === d.config.talkUse ? `会話のデータを使うことに同意しているため、相手も同意している会話は${LIMITS.keptTalkDays}日まで残ります。残したくないときは、先に「公開範囲とお知らせ」で同意を外してください。` : null}</p>
    <p>障害に備えた控えも、消してから最長30日でなくなります。通報を受けている場合は、その記録だけが解決から90日残ります。{u.gender === 'm' ? '支払いの記録は、会員番号と金額と日付だけを残します。' : ''}元に戻すことはできません。</p>
    {paid ? <p class="flash bad">{dayLabel(next ? next.period_start! : u.paid_until!)}まで利用できます。いま退会しても、使い始めた期間の残りは返金しません。</p> : null}
    {next ? <p class="flash bad">{dayLabel(next.period_start!)}からの分は、始まる前なので全額を返金します。退会のあとに、返金先を書く画面を案内します。</p> : null}
    {open ? <p class="flash bad">振込の申込みがあります。もう振り込んだ場合は、確認が終わるまで退会しないでください。退会のあとに届いた入金は、お問い合わせをもらってから返金します。</p> : null}
    <form method="post" action="/me/leave" class="form"><label class="agree"><input type="checkbox" name="sure" value="1" required /><span>元に戻せないことを確認しました</span></label><button class="btn danger wide">退会する</button></form></>, { back: '/home' });
});
member.post('/me/leave', async (c) => {
  const d = c.get('deps');
  if (!(await c.req.parseBody()).sure) return back(c, '/me/leave');
  const u = c.get('user'), link = (id: string) => new URL(`/refund/${id}`, c.req.url).href;
  const { asks, mailed } = await leave(d, u, link);
  d.session.clear(c); d.session.remember?.(c, null);
  return c.html(<Page config={cfg(c)}><Head title="退会しました" /><main class="pad"><Empty title="退会の手続きが終わりました"><p>プロフィール、写真、メールアドレスを消しました。ご利用ありがとうございました。</p>{asks.length ? <><p>返金があります。退会したので、この画面を閉じる前に返金先を送ってください。{mailed ? '同じ番地をメールでも送りました。' : 'メールが届かないことがあるので、あとで送るときは次の番地を控えてください。'}</p>{asks.map((x) => <p><a class="btn" href={`/refund/${x.id}`}>{yen(x.amount)}の返金先を送る</a>{mailed ? null : <small class="no">{link(x.id)}</small>}</p>)}</> : null}</Empty></main></Page>);
});
