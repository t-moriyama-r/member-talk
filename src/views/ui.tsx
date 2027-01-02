import type { Child } from 'hono/jsx';
import { LIMITS, NO_WISH, PACE_REPLY, PACE_TALK, PACE_TERMS, type Config } from '../config.ts';
import type { Card } from '../store.ts';
import { ageBand, parseList, seenLabel } from '../util.ts';

const ICONS: Record<string, string> = {
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm4.8 11.3L20.5 20.5',
  heart: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20Z',
  talk: 'M4 5.5h16v11H11l-4.5 3.5v-3.5H4z',
  me: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7.5 8c.6-4 3.6-6 7.500-6s6.900 2 7.500 6',
  back: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7',
  shield: 'M12 3.500l7 2.500v5.500c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6z', check: 'M5 12.500l4.500 4.500L19 7.500',
  filter: 'M4 7h16M7 12h10M10 17h4', send: 'M4 12l16-7.500-5 15-3.500-6z', camera: 'M4 8h3.500L9 5.500h6L16.500 8H20v11H4zM12 16.500a3.300 3.300 0 1 0 0-6.600 3.300 3.300 0 0 0 0 6.600Z',
  lock: 'M6.500 11h11v9h-11zM9 11V8a3 3 0 0 1 6 0v3', dots: 'M6 12h.01M12 12h.01M18 12h.01',
};
export const Icon = ({ n, fill }: { n: string; fill?: boolean }) => (
  <svg class={fill ? 'ic fill' : 'ic'} viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[n]} /></svg>
);

export const Page = (p: { config: Config; title?: string; wide?: boolean; cls?: string; children?: Child }) => (
  <html lang="ja">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1" />
      <title>{p.title ?? p.config.tabTitle}</title>
      <meta name="robots" content={p.title ? 'index' : 'noindex,nofollow'} />
      <link rel="icon" href="data:," />
      <link rel="stylesheet" href="/app.css" />
      <script type="module" src="/app.js"></script>
    </head>
    <body class={p.cls ?? ''}><div class={p.wide ? 'admin' : 'app'}>{p.children}</div></body>
  </html>
);

export const Head = (p: { title: Child; back?: string; right?: Child }) => (
  <header class="head">
    <div>{p.back ? <a class="iconbtn" href={p.back} aria-label="戻る"><Icon n="back" /></a> : null}</div>
    <h1>{p.title}</h1>
    <div>{p.right}</div>
  </header>
);

export const Tabs = (p: { on: string; likes: number; talk: number }) => {
  const t = (href: string, icon: string, label: string, n = 0) => (
    <a href={href} class={p.on === href ? 'on' : ''} aria-current={p.on === href ? 'page' : undefined}>
      <span class="ti"><Icon n={icon} fill={p.on === href} />{n ? <b class="badge">{n > 99 ? '99+' : n}</b> : null}</span>{label}
    </a>
  );
  return (
    <nav class="tabs" aria-label="メニュー">
      {t('/search', 'search', 'さがす')}{t('/likes', 'heart', 'お相手から', p.likes)}{t('/talk', 'talk', 'メッセージ', p.talk)}{t('/me', 'me', 'マイページ')}
    </nav>
  );
};

export const Flash = ({ text, bad }: { text?: string | null; bad?: boolean }) => (text ? <p class={bad ? 'flash bad' : 'flash'} role="status">{text}</p> : null);

/** 一覧はぼかした写真を画面に埋め込む(通信を増やさない)。はっきりした写真は許可がある相手の画面でだけ読む。 */
export const Face = ({ c, clear }: { c: Pick<Card, 'id' | 'blur' | 'nickname'>; clear?: boolean }) =>
  c.blur ? <img src={clear ? `/photo/${c.id}` : `data:image/jpeg;base64,${c.blur}`} alt={`${c.nickname}さんの写真${clear ? '' : '(ぼかし)'}`} /> : (
    <span class="noface" role="img" aria-label="写真なし"><svg viewBox="0 0 24 24"><path d="M12 13a4.200 4.200 0 1 0 0-8.400A4.200 4.200 0 0 0 12 13Zm-8 11c.4-5.500 3.700-8.500 8-8.500s7.600 3 8 8.500z" /></svg></span>
  );

export const PersonCard = ({ c, now }: { c: Card; now: number }) => (
  <a class="pcard" href={`/u/${c.id}`}>
    <span class="pic"><Face c={c} />{c.likes_me && !c.match_id ? <em class="chip like">いいねが届いています</em> : null}</span>
    <strong>{ageBand(c.birth_year, now)}<small>{c.area.replace(/\(.*/, '')}</small></strong>
    <span class="pline">{c.pace ? `ふだん ${paceOf(c.pace)!.talk}` : `希望 ${c.wish || NO_WISH}`}</span>
    <span class="one">{c.about || parseList(c.topics).join('、')}</span>
    <span class={`seen ${seenLabel(c.seen_day, now) === '今日ログイン' ? 'today' : ''}`}>{seenLabel(c.seen_day, now)}</span>
  </a>
);

export const Options = ({ name, all, value, empty }: { name: string; all: readonly string[]; value?: string | null; empty?: string }) => (
  <select name={name} id={name} required={!empty}>
    <option value="">{empty ?? '選んでください'}</option>
    {all.map((x) => <option value={x} selected={x === value}>{x}</option>)}
  </select>
);
export const Checks = ({ name, all, value, type = 'checkbox' }: { name: string; all: readonly string[]; value: string[]; type?: 'checkbox' | 'radio' }) => (
  <div class="pills">{all.map((x) => <label><input type={type} name={name} value={x} checked={value.includes(x)} /><span>{x}</span></label>)}</div>
);
export const Rows = ({ rows }: { rows: [string, Child][] }) => <dl class="rows">{rows.map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>;
export const Empty = ({ title, children }: { title: string; children?: Child }) => <div class="empty"><p><strong>{title}</strong></p>{children}</div>;
export const LinkRow = ({ href, label, note }: { href: string; label: string; note?: Child }) => (
  <a class="lrow" href={href}><span>{label}</span><small>{note}</small><Icon n="next" /></a>
);

/** 会話のデータを使うことへの同意。規約とは別にもらう。最初は外しておき、同意しなくても同じように使える */
export const TalkUse = ({ use, on }: { use: string; on?: boolean }) => (use ? <div class="talkuse">
  <label class="switch"><span><b>終わった会話のデータを使うことに同意する(任意)</b><small>同意しなくても、サービスは同じように使えます</small></span><input type="checkbox" name="talk_ok" value={use} checked={on} /></label>
  <Rows rows={[['使う目的', use], ['使う会話', `二人とも同意した会話だけです。終わってから${LIMITS.keptTalkDays}日まで残します。通報やブロックのあった会話と、強制退会になった人の会話は使いません`],
    ['使うもの', 'メッセージの本文、送った時刻、件数。同意する前に送った分も含みます'], ['使い方', '機械で数えます。運営が見るのは、多くの会話をまとめた数字だけです。このために本文を読むことはありません'],
    ['しないこと', 'AIの学習、広告、ほかの会社への提供'], ['やめるとき', `いつでも外せます。残していた会話はすぐに消え、障害に備えた控えからも最長30日でなくなります。終わって${LIMITS.endedTalkDays}日以内の会話は、通報に備えて${LIMITS.endedTalkDays}日目まで残ります。数え終わった合計の数字は、だれの会話か分からない形で残ります`]]} /></div> : null);

/** 目安の番号を言葉に直す */
export const paceOf = (v: string | null): { talk: string; reply: string } | null => { const [a, b] = (v ?? '').split('-'); return a && b ? { talk: PACE_TALK[Number(a)]!, reply: PACE_REPLY[Number(b)]! } : null; };
/** 連絡のペース。目安を出せないときは、わけを書かずにいつも同じ文にする(同意の有無や、話している人数を知られないため) */
export const PaceBox = ({ title = '連絡のペース', wish, pace, times, note }: { title?: string; wish: string | null; pace: { talk: string; reply: string } | null; times?: string; note?: Child }) => (
  <section class="pace"><h3>{title}</h3><Rows rows={[['本人の希望', wish || NO_WISH], ...(pace ? [['ふだんのやり取り', <b>{pace.talk}</b>], ['返事が来るまで', <b>{pace.reply}</b>]] as [string, Child][] : []), ...(times ? [['返事をしやすい時間', times]] as [string, Child][] : [])]} />
    <p class="note">{pace ? '続いている会話をもとにした目安です。週に1回、新しくなります。' : '本人の希望だけを表示しています。'}</p>{note ? <p class="note">{note}</p> : null}</section>
);
/** 1週間ごとの往復の数。style属性は使えないので、棒はSVGで描く */
export const PaceBars = ({ weeks }: { weeks: number[] }) => { const top = Math.max(1, ...weeks); return (
  <ol class="bars">{weeks.map((n, i) => { const name = ['今週', '先週', '2週前', '3週前'][weeks.length - 1 - i]; return <li><b><i class="vh">{name} </i>{n}<i class="vh">往復</i></b><svg viewBox="0 0 10 50" preserveAspectRatio="none" aria-hidden="true"><rect y={50 - (n / top) * 50} width="10" height={(n / top) * 50} /></svg><span aria-hidden="true">{name}</span></li>; })}</ol>
); };
/** 連絡のペースを数えて、ほかの会員に見せることへの同意。文の中身を変えたら、config.ts の PACE_TERMS を上げる */
export const PaceUse = ({ on, contact }: { on?: boolean; contact: string }) => <div class="talkuse">
  <label class="switch"><span><b>ふだんのペースを数えて、ほかの会員に見せることに同意する(任意)</b><small>同意しなくても、さがす、いいね、メッセージは同じように使えます</small></span><input type="checkbox" name="pace_ok" value={String(PACE_TERMS)} checked={on} /></label>
  <PaceTerms contact={contact} /></div>;
export const PaceTerms = ({ contact }: { contact: string }) => <Rows rows={[['目的', '連絡のペースが合う相手をさがすためと、ふたりの会話を振り返るため'], ['数えるもの', '二人とも同意したあとに送った、メッセージの日時と件数、どちらが送ったか。本文は開きません'], ['使う会話', '相手も同意している、続いている会話だけ。通報やブロックのあった会話は使いません'],
  ['見せるもの', 'ほかの会員には、やり取りの回数と返事までの目安(4段階)。会話の相手には、ふたりの1週間ごとの往復の数'], ['見せる相手', '年齢確認を終え、自分のペースも見せている異性の会員。会話が始まった相手には、目安を出しません'],
  ['見せないもの', 'ほかの人との会話の、送った時刻、件数、話している人数、返信率'], ['期間', `直近${LIMITS.paceWeeks}週間の分。ほかの会員に見せる目安は、週に1回、計算し直します。ふたりの記録と自分の記録は、開いたときに数えます`],
  ['同意しないとき', 'ほかの会員の目安と、ふたりの記録は見られません。本人の希望は見られます'],
  ['やめるとき', 'いつでも外せます。表示と計算した値はすぐに消え、障害に備えた控えからも最長30日でなくなります。あなたとの会話も数えて出した相手の目安は、次の月曜に計算し直します。もう一度入れると、そこから数え直します'], ['問い合わせ', contact]]} />;
