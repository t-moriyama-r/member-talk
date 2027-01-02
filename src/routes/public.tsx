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
  const notice = await setting(d, 'notice'), saved = (await setting(d, 'show_counts')) === '1' ? await setting(d, 'counts') : '';
  const show = saved ? (JSON.parse(saved) as { women: number; men: number; at: number }) : null;
  return c.html(
    <Page config={cf} title={cf.serviceName} cls="lp">
      <header class="lphead"><b class="mark">{cf.serviceName}</b><a href="/login">ログイン</a></header>
      <Flash text={notice} />
      <section class="hero">
        <h1><span>連絡のペースが</span><span>合う人と話せる</span></h1>
        <p>毎日話したい人も、週に1回がいい人も。東京で暮らす、結婚している方のためのサービスです。</p>
        <a class="btn" href="/login">無料で登録する</a>
        <small>18歳未満は利用できません</small>
      </section>
      <section class="feat">
        <div><Icon n="talk" /><h2>いいねの前に、ペースが分かる</h2><p>相手が望むペースと、ふだんのやり取りの目安を見られます。目安は、見せることに同意した会員どうしで、会話がたまると出ます。</p></div>
        <div><Icon n="lock" /><h2>送った時刻は見せません</h2><p>ほかの人とやり取りした時刻や件数は、だれにも見せません。見せるのは大まかな目安だけで、見せるかどうかは自分で決められます。</p></div>
        <div><Icon n="heart" /><h2>返事をせかしません</h2><p>返信率や既読は表示しません。</p></div>
      </section>
      <section class="feat">
        <div><Icon n="shield" /><h2>全員の年齢を確認します</h2><p>公的な書類で年齢を確かめた人だけが、プロフィールを見たり、やり取りしたりできます。</p></div>
        <div><Icon n="camera" /><h2>写真は最初からぼかします</h2><p>はっきりした写真は、あなたが許可した相手にだけ見えます。写真なしでも使えます。</p></div>
        <div><Icon n="lock" /><h2>氏名と住所を隠して確認します</h2><p>書類の画像は、氏名や顔を隠してから送ります。確認が終わったらすぐに消します。</p></div>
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
  const ok = (await rateLimit(d, 'ip:' + ip, 20, 3600000)) && (await rateLimit(d, `mail1:${ip}:${h}`, 1, 30000)) && (await rateLimit(d, `mail:${ip}:${h}`, 5, 3600000)) && (await rateLimit(d, mine ? 'mine:' + h : `day:${ip}:${h}`, mine ? 12 : 6, 86400000));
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
  return (await sendBank(d, r.id, v)) ? RefundEnd(c, '返金先を受け取りました', '返金が終わったら、メールでお知らせします。退会した方にはお知らせを送れないため、2週間たっても入金がないときはお問い合わせください。') : gone(c);
});

const Doc = (c: C, title: string, body: any) => c.html(
  <Page config={c.get('deps').config} title={title}>
    <Head title={title} back="/" /><main class="pad doc">{c.get('deps').config.done.legalReview ? null : <p class="flash">下書きです。公開前に、弁護士などの確認を受けて確定します。</p>}{body}</main><Foot />
  </Page>);

pub.get('/safety', (c) => Doc(c, '安全への取り組み', <>
  <h2>年齢と性別の確認</h2><p>全員に公的な書類で年齢を確認します。18歳未満は利用できません。女性は無料で利用できるため、性別も書類で確認します。</p><p>氏名、男性の性別、既婚かどうか、暮らしている地域は、本人の申告によるものです。書類が本人のものかどうかまでは確かめられません。疑わしいときは通報してください。書類をもう一度出してもらうことがあります。</p>
  <h2>書類の画像</h2><p>氏名、住所、顔、番号は、隠してから送ってもらいます。隠れていない画像が届いたときは、却下して消します。審査が終わるとすぐに消し、終わらない場合も72時間で消します。</p>
  <h2>写真</h2><p>写真は任意です。ほかの会員にはぼかした写真が見え、はっきりした写真は、あなたが許可した相手にだけ見えます。許可はいつでも取り消せます。画面の撮影は技術的に防げないため、顔や場所が分かる写真を許可するときはご注意ください。</p>
  <h2>通報とブロック</h2><p>利用中の会員はだれでも、プロフィールとメッセージの画面から通報とブロックができます。会話が終わったり、相手が退会したりしたあとも、{LIMITS.endedTalkDays}日以内なら会話を添えて通報できます。通報は{LIMITS.reportHours}時間以内に確認します。</p><p>ブロックは、相手が退会して登録し直しても、同じメールアドレスなら続きます。別のアドレスで登録した人は見分けられません。</p>
  <h2>連絡のペース</h2><p>ほかの会員に見せるのは、本人が選んだ希望と、同意した方の大まかな目安だけです。ほかの人との会話の、送った時刻、件数、話している人数は見せません。返信率と既読は、会話の相手にも見せません。会話が始まった相手には、目安を出しません。二人とも同意しているときだけ、ふたりの1週間ごとの往復の数を、その二人に見せます。目安を見せるのをやめると、表示はすぐに消えます。ただし、画面の撮影や、見た人の記憶までは消せません。</p>
  <h2>サクラについて</h2><p>運営が作った会員や、人のふりをするAIはいません。</p>
  <h2>困ったとき</h2><p>危険を感じるときは110番へ。相談は警察相談専用電話 #9110、配偶者からの暴力は #8008 へつながります。</p></>));

pub.get('/terms', (c) => { const cf = c.get('deps').config; return Doc(c, '利用規約', <>
  <h2>1. 利用できる人</h2><p>東京で暮らす、18歳以上の既婚の方が利用できます。登録は1人1つまでです。年齢は、全員に書類で確認します。女性は無料のため、性別も書類で確認します。必要なときは、書類をもう一度出していただきます。</p>
  <h2>2. 禁止すること</h2><ul><li>18歳未満の利用と、18歳未満との交際や性的な行為を求める書き込み</li><li>お金や物と引きかえに会うこと、その誘い</li><li>営業、勧誘、投資や副業の紹介</li><li>年齢、性別、既婚かどうかを偽ること、他人の写真や書類を使うこと</li><li>相手の情報や写真、やり取りを、許可なく外に出すこと</li><li>つきまとい、脅し、いやがらせ</li><li>停止や強制退会のあとに、登録し直すこと</li><li>たくさんの操作を続けて送るなど、サービスの動きを妨げること</li></ul>
  <h2>3. メッセージの扱い</h2><p>登録のときの同意に基づき、送信のときに、禁止する内容が含まれていないかを機械で判定します。該当すると送れません。止めた文は保存しません。運営が会話を読むのは、会話に参加している方が通報に添えたときだけです。</p>{cf.talkUse ? <p>会話のデータを使うことに別に同意した方の会話は、二人とも同意しているときだけ、終わったあとも残し、機械で数えます。同意は任意で、「公開範囲とお知らせ」からいつでも取り消せます。</p> : null}<p>連絡のペースは、見せることに二人とも別に同意した会話だけを使います。メッセージの日時と件数を機械で数え、やり取りの目安をほかの会員に、二人の記録を会話の相手に見せます。本文は開きません。同意は任意で、マイページの「連絡のペース」からいつでも取り消せます。</p>
  <h2>4. 料金</h2><p>女性は無料です。男性は、メッセージのやり取りに{cf.periodDays}日間{yen(cf.price)}(税込)がかかります。銀行振込の前払いで、自動更新はありません。振込手数料はご負担ください。</p><p>期間は、入金を確認したときから数えます。残りがあるうちに支払った分は、その続きから数えます。先に支払えるのは、次の1回分までです。</p>
  <h2>5. 返金</h2><ul><li>始まる前の期間は、全額を返金します。「お支払い」の画面から取りやめられます。取りやめた分は、すぐに使えなくなります。</li><li>運営の都合でサービスを終えるときや、長く使えないときは、残りの日数分を返金します。</li><li>始まった期間を、ご都合で途中で終えるときは返金しません。</li><li>違反による強制退会のときは、返金しません。</li><li>払いすぎた分は返金します。</li></ul><p>法律で返金が必要なときは、この決まりにかかわらず返金します。</p>
  <h2>6. 利用の停止</h2><p>禁止することに当たると判断したときや、その確認が必要なときは、警告、一時停止、書類の再確認、強制退会を行います。確認の結果、違反がなかったときは、使えなかった日数を期間に足します。書類の出し直しで足すのは、{LIMITS.recheckDays}日までです。</p>
  <h2>7. 退会</h2><p>いつでも画面から退会できます。消える情報と時期は、<a href="/privacy">プライバシーポリシー</a>に書いています。</p>
  <h2>8. サービスの変更と終了</h2><p>点検や障害、使用量の上限のために、一時的に止めることがあります。サービスを終えるときは、30日前までに、最初の画面とマイページでお知らせします。</p>
  <h2>9. 責任の範囲</h2><p>配偶者のある方の交際は、慰謝料の請求や離婚の理由になる場合があります。会うかどうかは、ご自身で判断してください。</p><p>会員どうしのやり取りから生じた損害について、運営は、運営に責任がある場合を除いて責任を負いません。運営に責任がある場合の賠償は、故意または重大な過失があるときを除き、通常生じる損害に限り、その方がこれまでに支払った料金の額を上限とします。</p>
  <h2>10. 規約の変更</h2><p>規約を変えるときは、変える内容と始まる日を、始まる30日前までに、最初の画面とマイページでお知らせします。会員に不利な変更は、法律で認められる範囲で行います。</p>
  <h2>11. 法律</h2><p>この規約には日本の法律を使います。</p></>); });

pub.get('/privacy', (c) => { const cf = c.get('deps').config, o = cf.operator; return Doc(c, 'プライバシーポリシー', <>
  <h2>お預かりする情報</h2><table><thead><tr><th>情報</th><th>使いみち</th><th>消す時期</th></tr></thead><tbody>
    <tr><td>メールアドレス</td><td>ログイン、お知らせ</td><td>退会したとき。照合用の値は7日後。通報を受けているときは、その記録と一緒に消す</td></tr>
    <tr><td>生まれた年、性別、プロフィール、写真</td><td>会員どうしの表示</td><td>退会したとき。ニックネームは7日後</td></tr>
    <tr><td>会員番号</td><td>入金と通報の確認</td><td>退会から7日後。支払い、通報、操作の記録に残る分は、その記録と一緒に消す</td></tr>
    <tr><td>登録した日、最後に使った日</td><td>検索の並び順。最後に使った日は、「今日ログイン」のように、ほかの会員にも見えます</td><td>退会したとき</td></tr>
    <tr><td>規約に同意した時刻、公開範囲とお知らせの設定、順番待ちに入った時刻</td><td>同意の確認、設定どおりの表示、案内の順番</td><td>退会したとき</td></tr>
    <tr><td>年齢確認の書類の画像</td><td>年齢の確認。女性は性別の確認も</td><td>審査の直後。最長72時間。書類の種類、確認した日、結果と却下の理由は、退会したとき</td></tr>
    <tr><td>いいね、見送り、写真の許可</td><td>会員どうしのやり取り</td><td>会話を終えたとき、退会したとき。見送りは退会したとき</td></tr>
    <tr><td>メッセージと、どこまで読んだか</td><td>会員どうしのやり取り、新着のお知らせ</td><td>会話を終えるか退会すると、画面からはすぐに消えます。メッセージは通報に備えて残し、7日後に消します{cf.talkUse ? '。次の行の会話は、もっと長く残します' : null}</td></tr>
    {cf.talkUse ? <><tr><td>会話のデータを使うことに、二人とも同意した会話(本文、時刻、件数)</td><td>{cf.talkUse}。機械で数え、まとめた数字だけを使います。AIの学習と広告には使いません</td><td>会話が終わってから{LIMITS.keptTalkDays}日。その前に、どちらかが同意を取り消したとき</td></tr>
      <tr><td>会話のデータを使うことへの同意</td><td>同意した会話だけを使うため</td><td>取り消したとき。退会した方の分は、残した会話と一緒に消す</td></tr>
      <tr><td>会話を数えた月ごとの合計。だれの会話かを示すものは含みません</td><td>{cf.talkUse}</td><td>消す時期を決めずに残します</td></tr></> : null}
    <tr><td>会話を終えた二人の組と、通報かブロックがあったかどうか</td><td>終えた相手に、連絡のペースの目安を見せないため。またマッチしたときも、通報やブロックのあった相手との会話を数えないため</td><td>どちらかが退会したとき</td></tr>
    <tr><td>続いている会話の、メッセージの日時と件数(連絡のペースを見せることに、二人とも同意した分。同意する前の分は含みません)</td><td>やり取りと返事の目安、ふたりのペース、自分だけに見える記録を作るため。機械で数え、本文は開きません</td><td>メッセージと同じ。数えた回数や時間は保存しません</td></tr>
    <tr><td>やり取りと返事の目安(4段階)と、計算した日</td><td>自分も見せている異性の会員への表示</td><td>同意を取り消したとき、退会したとき</td></tr>
    <tr><td>連絡のペースを見せることへの同意と、その時刻</td><td>同意した会話の、同意したあとの分だけを数えるため</td><td>取り消したとき、退会したとき</td></tr>
    <tr><td>「知人に見せない」に入れたアドレスの照合用の値と、伏せ字にした表示</td><td>その方に表示しないため</td><td>入れた方が外したとき、退会したとき</td></tr>
    <tr><td>ブロックした方のメールアドレスの照合用の値と、ニックネーム</td><td>登録し直した方にも、ブロックを続けるため</td><td>ブロックした方が取り消すか、退会したとき</td></tr>
    <tr><td>通報の内容と、添えられた会話、通報した方とされた方の会員番号</td><td>安全の確認</td><td>解決から{LIMITS.evidenceDays}日。長くても受付から{LIMITS.openReportDays}日</td></tr>
    <tr><td>支払いと返金の記録(会員番号、金額、日付、運営のメモ)</td><td>帳簿、期間の計算</td><td>記録から8年。入金のなかった申込みは1年</td></tr>
    <tr><td>返金先の口座</td><td>返金</td><td>返金を終えたとき。長くても受け取ってから{LIMITS.refundKeepDays}日</td></tr>
    <tr><td>強制退会になった方、18歳未満だった方、利用停止の前後に退会した方の、メールアドレスの照合用の値</td><td>再登録の防止</td><td>1年</td></tr>
    <tr><td>運営の操作の記録(会員番号、操作の内容、時刻)</td><td>運営の不正や間違いの確認</td><td>1年</td></tr>
    <tr><td>IPアドレスとメールアドレスの照合用の値、操作の回数</td><td>いたずらの防止</td><td>最長で1日ほど</td></tr>
    <tr><td>ログインの印の照合用の値、確認コードの照合用の値</td><td>ログイン</td><td>ログインの印は14日、確認コードは10分</td></tr>
    <tr><td>送れなかったお知らせの文</td><td>送り直し</td><td>送れたとき。長くても3日</td></tr>
    <tr><td>会員ごとの、データベースの使用量</td><td>使いすぎの防止</td><td>最長で3日</td></tr></tbody></table>
  <p>「照合用の値」は、元のアドレスに戻せない形に変えた値です。メールアドレス、書類、はっきりした写真、メッセージ、通報に書かれた内容、返金先の口座は、暗号化して保存します。</p>
  <h2>受け取らない情報</h2><p>住所、電話番号、勤務先、配偶者の情報、カード番号、位置情報は受け取りません。氏名は、返金先の口座名義と、銀行の振込の明細で受け取ることがあります。写真に残る撮影場所の情報は、送る前に消えます。</p>
  <h2>控えのデータ</h2><p>障害に備えた控えにも、消した情報が最長で30日間残ります。書類の画像と、はっきりした写真は、この控えに入りません。</p>
  <h2>端末に保存するもの</h2><p>ログインを続けるための印を{LIMITS.sessionDays}日、前にログインした端末を見分けるための印を180日、ブラウザに保存します。退会の操作をした端末では、どちらも退会したときに消えます。ほかの端末では期限まで残りますが、退会した方のログインには使えません。広告や行動の分析には使いません。</p>
  <h2>外部のサービス</h2><p>次の会社に、情報の保存や送信を任せています。どちらもアメリカの会社です。保存先のサーバーがある国は、各社が決めるため、1つに特定できません。</p>
  <table><thead><tr><th>会社</th><th>任せること</th><th>渡る情報</th></tr></thead><tbody>
    <tr><td>Cloudflare, Inc.</td><td>サーバー、データの保存、機械による操作の防止</td><td>お預かりする情報のすべて。メールアドレスなどは、暗号化した形で保存します</td></tr>
    <tr><td>Plus Five Five, Inc.(Resend)</td><td>メールの送信</td><td>メールアドレス、件名、本文</td></tr></tbody></table>
  <p>ログイン画面では、Cloudflareの「Turnstile」が、IPアドレスとブラウザの種類などの情報を同社に送り、機械による操作かどうかを確かめます。広告や行動の分析のためのサービスは使っていません。</p>
  <h2>安全に扱うための対策</h2><ul><li>情報を扱うのは運営者1人だけです。管理画面は、二段階の認証で守ります。</li><li>管理画面からは、会員のメールアドレスと会話を見られません。通報に添えられた会話だけを読め、開いた記録が残ります。</li><li>大切な情報は暗号化して保存します。通信も暗号化します。</li><li>情報が外に漏れたときは、法律に従って、本人と個人情報保護委員会に知らせます。</li></ul>
  <h2>第三者への提供</h2><p>法律に基づく場合を除き、ご本人の同意なく外部に渡しません。連絡のペースを見せることに同意した方の目安は、自分も見せている異性の会員に見えます。ふたりの1週間ごとの往復の数は、二人とも同意している会話の相手に見えます。</p>
  <h2>見せてほしい、直してほしい、消してほしいとき</h2><p>プロフィールと写真は、画面からいつでも直せます。ほかの情報は、登録したメールアドレスから下の連絡先へお知らせください。ご本人かを確かめてから対応します。手数料はかかりません。</p>
  <h2>事業者と連絡先</h2><p>{cf.mailFromName}(個人事業)。氏名と住所は、ご請求があれば遅滞なくお知らせします。苦情とご相談も、こちらで受け付けます。{o.mail}</p></>); });

pub.get('/law', (c) => { const cf = c.get('deps').config, o = cf.operator; return Doc(c, '特定商取引法に基づく表示', <dl class="rows">
  <dt>販売事業者</dt><dd>{cf.mailFromName}</dd><dt>氏名・住所・電話番号</dt><dd>ご請求があれば、遅滞なくお知らせします。</dd><dt>連絡先</dt><dd>{o.mail}</dd>
  <dt>料金</dt><dd>男性 {cf.periodDays}日間 {yen(cf.price)}(税込)、女性 無料</dd><dt>料金以外の負担</dt><dd>振込手数料、通信料</dd><dt>支払方法と時期</dt><dd>銀行振込の前払い。申込みから{LIMITS.paymentWaitDays}日以内</dd>
  <dt>提供の時期</dt><dd>入金を確認したあと。原則24時間以内。残りの期間があるときは、その続きから</dd><dt>自動更新</dt><dd>ありません。期限が来ると終わります</dd><dt>申込みの取り消し</dt><dd>振り込む前なら、「お支払い」の画面からいつでも取り消せます</dd>
  <dt>返金</dt><dd>始まる前の期間は全額を返金します。運営の都合で終えるときは、残りの日数分を返金します。ご都合による途中の終了と、違反による強制退会では返金しません</dd><dt>動作環境</dt><dd>新しい版のSafari、Chrome、Edge</dd></dl>); });
