import { Hono } from 'hono';
import { openRefund, sendBank, type Refund } from '../billing.ts';
import { LIMITS } from '../config.ts';
import type { AppEnv, C } from '../deps.ts';
import { issueCode, rateLimit, sessionUser, setting, startSession, verifyCode } from '../store.ts';
import { dateTimeLabel, netOf, normalizeEmail, pick, yen } from '../util.ts';
import { Empty, Flash, Head, Icon, Options, Page } from '../views/ui.tsx';

export const pub = new Hono<AppEnv>();

const Foot = () => (
  <footer class="foot">
    <a href="/safety">安全への取り組み</a><a href="/terms">利用規約</a><a href="/privacy">プライバシーポリシー</a><a href="/law">特定商取引法に基づく表示</a>
    <p>18歳未満は利用できません</p>
  </footer>
);

pub.get('/up', (c) => c.text('ok'));

pub.get('/', async (c) => {
  const d = c.get('deps'), cf = d.config;
  if (await sessionUser(d, d.session.read(c))) return c.redirect('/home', 303);
  const saved = (await setting(d, 'show_counts')) === '1' ? await setting(d, 'counts') : '';
  const show = saved ? (JSON.parse(saved) as { women: number; men: number; at: number }) : null;
  return c.html(
    <Page config={cf} title={cf.serviceName} cls="lp">
      <header class="lphead"><b class="mark">{cf.serviceName}</b><a href="/login">ログイン</a></header>
      <section class="hero">
        <h1><span>結婚している人どうしで、</span><span>安心して話せる</span><span>相手をさがす</span></h1>
        <p>東京で暮らす既婚の方だけの、Webのマッチングサービスです。</p>
        <a class="btn" href="/login">無料で登録する</a>
        <small>18歳未満は利用できません</small>
      </section>
      <section class="feat">
        <div><Icon n="shield" /><h2>全員の年齢を確認します</h2><p>公的な書類で年齢を確かめた人だけが、プロフィールを見たり、やり取りしたりできます。</p></div>
        <div><Icon n="camera" /><h2>写真は最初からぼかします</h2><p>はっきりした写真は、あなたが許可した相手にだけ見えます。写真なしでも使えます。</p></div>
        <div><Icon n="lock" /><h2>氏名と住所は受け取りません</h2><p>書類の画像は、氏名や顔を隠してから送ります。確認が終わったらすぐに消します。</p></div>
      </section>
      <section class="steps">
        <h2>使い方</h2>
        <ol><li>メールアドレスで登録し、プロフィールを書く</li><li>書類の画像で年齢を確認する</li><li>気になる人にいいねを送る</li><li>お互いにいいねをしたら、メッセージを始める</li></ol>
      </section>
      <section class="price">
        <h2>料金</h2>
        <div class="plans"><div><h3>女性</h3><b>0円</b></div><div><h3>男性</h3><b>{yen(cf.price)}</b><small>{cf.periodDays}日間・税込</small></div></div>
        <p>男性は、登録、相手さがし、いいねまで無料です。メッセージのやり取りから有料になります。銀行振込の前払いで、自動更新はありません。</p>
        <p>男女の人数をそろえるため、男性は順番にご案内しています。ご案内の前に料金をいただくことはありません。</p>
      </section>
      {show ? <section class="now"><h2>いまの会員数</h2><p>年齢確認を終えた会員は、女性{show.women}人、男性{show.men}人です({dateTimeLabel(show.at)}時点)。</p></section> : null}
      <a class="btn wide" href="/login">無料で登録する</a>
      <Foot />
    </Page>);
});

const LoginPage = (c: C, p: { email?: string; bad?: string; code?: boolean; ticket?: string }, status: 200 | 400 | 429 = 200) => {
  const cf = c.get('deps').config;
  return c.html(
    <Page config={cf}>
      <Head title={p.code ? 'コードを入力' : 'ログイン・登録'} back={p.code ? '/login' : '/'} />
      <main class="pad">
        <Flash text={p.bad} bad />
        {p.code ? (
          <form method="post" action="/login/verify" class="form">
            <p><b>{p.email}</b> に6桁の確認コードを送りました。{LIMITS.codeMinutes}分以内に入力してください。</p>
            <p class="note">件名は「確認コードのお知らせ」です。はじめての方には、登録が多い日はコードを送れないことがあります。届かないときは、次の日にお試しください。</p>
            <input type="hidden" name="email" value={p.email} /><input type="hidden" name="ticket" value={p.ticket} />
            <label for="code">確認コード</label>
            <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength={6} required class="codebox" />
            <button class="btn wide">次へ</button>
            <a class="sub" href="/login">メールが届かないとき</a>
          </form>
        ) : (
          <form method="post" action="/login" class="form">
            <p>メールアドレスに確認コードを送ります。はじめての方も、ここから登録できます。</p>
            <label for="email">メールアドレス</label>
            <input id="email" name="email" type="email" autocomplete="email" required value={p.email} />
            {cf.turnstileSiteKey ? <><div class="cf-turnstile human" data-sitekey={cf.turnstileSiteKey} data-action="login" data-language="ja" data-theme="light" data-size="flexible" /><noscript><p class="flash bad">確認コードを送るには、ブラウザのJavaScriptを有効にしてください。</p></noscript><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></> : null}
            <button class="btn wide">確認コードを送る</button>
            <p class="note">家族と共有していないアドレスをおすすめします。メールの差出人は「{cf.mailFromName}」で、件名と本文にサービスの内容は書きません。</p>
          </form>
        )}
      </main>
    </Page>, status);
};
pub.get('/login', (c) => LoginPage(c, {}));
pub.post('/login', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), email = normalizeEmail(f.email);
  if (!email) return LoginPage(c, { email: String(f.email ?? ''), bad: 'メールアドレスの形が正しくありません。' }, 400);
  // IPアドレスそのものは残さず、鍵つきハッシュで回数だけ数える
  const addr = c.req.header('cf-connecting-ip') ?? 'local';
  // 回数を数えるより先に確かめる。機械からの送信で、本人の回数やメールの枠が減らないようにする
  if (d.human && !(await d.human(String(f['cf-turnstile-response'] ?? ''), c.req.header('cf-connecting-ip'), new URL(c.req.url).hostname))) return LoginPage(c, { email, bad: '人の操作かを確かめられませんでした。画面の確認が終わってから、もう一度押してください。' }, 400);
  const ip = await d.keys.hash('ip', netOf(addr)), h = await d.keys.hash('email', email);
  // 前にログインした端末は、別に数える。ほかの人が頼み続けても、本人は入れる
  const mine = d.session.known?.(c) === (await d.keys.hash('device', h));
  const ok = (await rateLimit(d, 'ip:' + ip, 20, 3600000)) && (await rateLimit(d, `mail1:${ip}:${h}`, 1, 30000)) && (await rateLimit(d, `mail:${ip}:${h}`, 5, 3600000)) && (await rateLimit(d, mine ? 'mine:' + h : `day:${ip}:${h}`, mine ? 12 : 6, 86400000)) && (mine || (await rateLimit(d, 'mail:' + h, 40, 86400000)));
  if (!ok) return LoginPage(c, { email, bad: '送信の回数が多すぎます。少し時間をおいてください。' }, 429);
  const { ticket, send } = await issueCode(d, email, mine, ip);
  if (d.later) d.later(send()); else await send();
  return LoginPage(c, { email, code: true, ticket });
});
pub.post('/login/verify', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), email = normalizeEmail(f.email), ticket = String(f.ticket ?? '');
  if (!email) return c.redirect('/login', 303);
  const r = await verifyCode(d, email, String(f.code ?? '').normalize('NFKC').trim(), ticket);
  if (!r.ok) return LoginPage(c, { email, code: true, ticket, bad: r.reason }, 400);
  d.session.write(c, await startSession(d, r.user.id), LIMITS.sessionDays * 86400);
  d.session.remember?.(c, await d.keys.hash('device', r.user.email_hash));
  return c.redirect('/home', 303);
});

// ---- 返金先を書く画面。退会した人も使うので、ログインは要らない。番地を知っていても、書いた中身は読めない ----
const RefundPage = (c: C, r: Refund, v: string[] = [], bad?: string) => c.html(<Page config={c.get('deps').config}><Head title="返金先" /><main class="pad"><Flash text={bad} bad />
  <p>{yen(r.amount)}を返金します。振込先の口座を書いてください。口座の情報は暗号化して保存し、返金が終わったら消します。</p>
  <form method="post" action={`/refund/${r.id}`} class="form">
    <label for="bank">銀行名</label><input id="bank" name="bank" required maxlength={30} value={v[0]} /><label for="branch">支店名</label><input id="branch" name="branch" required maxlength={30} value={v[1]} />
    <label for="type">種類</label><Options name="type" all={BANK_TYPES} value={v[2]} /><label for="number">口座番号</label><input id="number" name="number" inputmode="numeric" required maxlength={8} autocomplete="off" value={v[3]} />
    <label for="holder">口座名義(カナ)</label><input id="holder" name="holder" required maxlength={40} autocomplete="off" value={v[4]} /><button class="btn wide">送る</button><p class="note">暗証番号、カード番号、ネットバンキングのパスワードを聞くことはありません。</p></form></main></Page>, bad ? 400 : 200);
const RefundEnd = (c: C, title: string, text: string, status: 200 | 404 = 200) => c.html(<Page config={c.get('deps').config}><Head title="返金先" /><main class="pad"><Empty title={title}><p>{text}</p></Empty></main></Page>, status);
const BANK_TYPES = ['普通', '当座', '貯蓄'] as const;
const gone = (c: C) => RefundEnd(c, 'この画面は使えません', '送り終わったか、期限が切れています。書き直したいときは、お問い合わせください。', 404);
pub.get('/refund/:id', async (c) => { const r = await openRefund(c.get('deps'), c.req.param('id')); return r ? RefundPage(c, r) : gone(c); });
pub.post('/refund/:id', async (c) => {
  const d = c.get('deps'), r = await openRefund(d, c.req.param('id')); if (!r) return gone(c);
  const f = await c.req.parseBody(), t = (k: string, n: number) => String(f[k] ?? '').normalize('NFKC').trim().slice(0, n);
  const v = [t('bank', 30), t('branch', 30), pick(BANK_TYPES, f.type) ?? '', t('number', 8).replace(/\D/g, ''), t('holder', 40)];
  if (v.some((x) => !x) || v[3]!.length < 4) return RefundPage(c, r, v, '書いていないところがあるか、口座番号が正しくありません。');
  return (await sendBank(d, r.id, v)) ? RefundEnd(c, '返金先を受け取りました', '返金が終わったら、メールでお知らせします。退会した方には、お問い合わせのメールに返信します。') : gone(c);
});

const Doc = (c: C, title: string, body: any) => c.html(
  <Page config={c.get('deps').config} title={title}>
    <Head title={title} back="/" /><main class="pad doc">{c.get('deps').config.done.legalReview ? null : <p class="flash">下書きです。公開前に、弁護士などの確認を受けて確定します。</p>}{body}</main><Foot />
  </Page>);

pub.get('/safety', (c) => Doc(c, '安全への取り組み', <>
  <h2>年齢の確認</h2><p>全員に公的な書類で年齢を確認します。18歳未満は利用できません。確認しているのは年齢です。氏名、性別、既婚かどうかは、本人の申告によるものです。</p>
  <h2>書類の画像</h2><p>氏名、住所、顔、番号を隠した画像だけを受け取ります。審査が終わるとすぐに消し、終わらない場合も72時間で消します。</p>
  <h2>写真</h2><p>写真は任意です。ほかの会員にはぼかした写真が見え、はっきりした写真は、あなたが許可した相手にだけ見えます。許可はいつでも取り消せます。画面の撮影は技術的に防げないため、顔や場所が分かる写真を許可するときはご注意ください。</p>
  <h2>通報とブロック</h2><p>どの会員も、プロフィールとメッセージの画面から通報とブロックができます。通報は24時間以内に確認します。</p>
  <h2>サクラについて</h2><p>運営が作った会員や、人のふりをするAIはいません。</p>
  <h2>困ったとき</h2><p>危険を感じるときは110番へ。相談は警察相談専用電話 #9110、配偶者からの暴力は #8008 へつながります。</p></>));

pub.get('/terms', (c) => { const cf = c.get('deps').config; return Doc(c, '利用規約', <>
  <h2>1. 利用できる人</h2><p>東京で暮らす、18歳以上の既婚の方が利用できます。登録は1人1つまでです。</p>
  <h2>2. 禁止すること</h2><ul><li>18歳未満の利用と、18歳未満との交際や性的な行為を求める書き込み</li><li>お金や物と引きかえに会うこと、その誘い</li><li>営業、勧誘、投資や副業の紹介</li><li>年齢、性別、既婚かどうかを偽ること、他人の写真や書類を使うこと</li><li>相手の情報や写真、やり取りを、許可なく外に出すこと</li><li>つきまとい、脅し、いやがらせ</li></ul>
  <h2>3. メッセージの自動判定</h2><p>送信のときに、禁止する内容が含まれていないかを機械で判定します。該当すると送れません。止めた文は保存しません。運営が会話を読むのは、会話に参加している方が通報に添えたときだけです。</p>
  <h2>4. 料金</h2><p>女性は無料です。男性は、メッセージのやり取りに{cf.periodDays}日間{yen(cf.price)}(税込)がかかります。銀行振込の前払いで、自動更新はありません。</p>
  <h2>5. 返金</h2><p>利用開始の前は全額を返金します。運営の都合でサービスを止めたときは、残りの日数分を返金します。お客様の都合による途中の終了では返金しません。</p>
  <h2>6. 利用の停止</h2><p>禁止することに当たると判断したときは、警告、一時停止、強制退会を行います。</p>
  <h2>7. ご自身の責任</h2><p>配偶者のある方の交際は、慰謝料の請求や離婚の理由になる場合があります。ご自身の判断と責任でご利用ください。</p></>); });

pub.get('/privacy', (c) => Doc(c, 'プライバシーポリシー', <>
  <h2>お預かりする情報</h2><table><thead><tr><th>情報</th><th>使いみち</th><th>消す時期</th></tr></thead><tbody>
    <tr><td>メールアドレス</td><td>ログイン、お知らせ</td><td>退会したとき。照合用の値は7日後</td></tr>
    <tr><td>生まれた年、性別、プロフィール、写真</td><td>会員どうしの表示</td><td>退会したとき。ニックネームは7日後</td></tr>
    <tr><td>年齢確認の書類の画像</td><td>18歳以上かどうかの確認</td><td>審査の直後。最長72時間</td></tr>
    <tr><td>いいね、メッセージ</td><td>会員どうしのやり取り</td><td>会話を終えるか退会すると、画面からはすぐに消えます。通報に備えて残し、7日後に消します</td></tr>
    <tr><td>「知人に見せない」に入れたアドレスの照合用の値</td><td>その方に表示しないため</td><td>入れた方が外したとき、退会したとき</td></tr>
    <tr><td>通報の内容と、添えられた会話</td><td>安全の確認</td><td>解決から90日。長くても受付から180日</td></tr>
    <tr><td>ブロックした方のメールアドレスの照合用の値と、ニックネーム</td><td>登録し直した方にも、ブロックを続けるため</td><td>ブロックした方が取り消すか、退会したとき</td></tr>
    <tr><td>運営の操作の記録(会員番号、操作の内容、時刻)</td><td>運営の不正や間違いの確認</td><td>1年</td></tr>
    <tr><td>支払いの記録(会員番号、金額、日付)</td><td>帳簿</td><td>法律で決められた保存期間のあと</td></tr>
    <tr><td>強制退会になった方と、利用停止中に退会した方のメールアドレスの照合用の値</td><td>再登録の防止</td><td>1年</td></tr></tbody></table>
  <h2>受け取らない情報</h2><p>氏名、住所、電話番号、勤務先、配偶者の情報、カード番号、位置情報は受け取りません。写真に残る撮影場所の情報は、送る前に消えます。</p>
  <h2>控えのデータ</h2><p>障害に備えた控えにも、消した情報が最長で7日間残ります。書類の画像と、はっきりした写真は、この控えに入りません。</p>
  <h2>外部のサービスへの送信</h2><p>ログイン画面では、機械による操作を防ぐため、Cloudflare, Inc. の「Turnstile」を使います。このとき、IPアドレスとブラウザの種類などの情報が、同社に送られます。広告や行動の分析のためのサービスは使っていません。</p>
  <h2>第三者への提供</h2><p>法律に基づく場合を除き、ご本人の同意なく外部に渡しません。</p></>));

pub.get('/law', (c) => { const cf = c.get('deps').config, o = cf.operator; return Doc(c, '特定商取引法に基づく表示', <dl class="rows">
  <dt>販売事業者</dt><dd>{cf.mailFromName}</dd><dt>氏名・住所・電話番号</dt><dd>ご請求があれば、遅滞なくお知らせします。</dd><dt>連絡先</dt><dd>{o.mail}</dd>
  <dt>料金</dt><dd>男性 {cf.periodDays}日間 {yen(cf.price)}(税込)、女性 無料</dd><dt>料金以外の負担</dt><dd>振込手数料、通信料</dd><dt>支払方法と時期</dt><dd>銀行振込の前払い。申込みから{LIMITS.paymentWaitDays}日以内</dd>
  <dt>提供の時期</dt><dd>入金を確認したあと。原則24時間以内</dd><dt>自動更新</dt><dd>ありません。期限が来ると終わります</dd><dt>返金</dt><dd>利用開始の前は全額を返金します。運営の都合で止めたときは、残りの日数分を返金します。お客様の都合による途中の終了では返金しません</dd></dl>); });
