import type { Child } from 'hono/jsx';
import { LIMITS, type Config } from '../config.ts';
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
