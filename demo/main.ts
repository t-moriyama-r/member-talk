import schema from '../migrations/0001_init.sql';
import css from '../public/app.css';
import pics from './pics.json';
import { createApp } from '../src/app.tsx';
import { start } from '../src/client/index.ts';
import { DAY, defaultConfig } from '../src/config.ts';
import { housekeeping } from '../src/cron.ts';
import { Keys, randomId, unb64 } from '../src/crypto.ts';
import { bankTransfer, type Deps, type Mail } from '../src/deps.ts';
import { d1, MemoryFiles, type Engine } from '../dev/db-shim.ts';
import { seed, type Seeded } from './seed.ts';

// 公開版と同じアプリを、サーバーなしで画面の中に立ち上げる試作用の入れ物。
declare const initSqlJs: (o?: object) => Promise<{ Database: new () => any }>;
type Actor = 'misaki' | 'kenji' | 'new' | 'admin';
const sheet = css.replace(/:root/g, ':host').replace(/(^|[}\n,])body\{/g, '$1.body{').replace(/100d?vh/g, '100%') + '.body{min-height:100%;display:grid}.app{width:100%}.admin{width:100%}';
const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q)!;
let offset = 0, deps: Deps, info: Seeded, mails: (Mail & { at: number })[] = [], actor: Actor = 'misaki', stop = () => {};
const url: Record<Actor, string> = { misaki: '/search', kenji: '/search', new: '/', admin: '/admin' };
const sess: Record<string, { t?: string }> = {}, apps: Record<string, ReturnType<typeof createApp>> = {};
const host = $('#screen'), root = host.attachShadow({ mode: 'open' });

function engine(db: any): Engine {
  const cache = new Map<string, any>();
  return { begin: () => db.exec('BEGIN'), commit: () => db.exec('COMMIT'), rollback: () => db.exec('ROLLBACK'),
    exec(sql, p) {
      let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql)));
      s.reset(); s.bind(/\?\d/.test(sql) ? Object.fromEntries(p.map((v, i) => [`?${i + 1}`, v])) : p);
      const rows: any[] = []; while (s.step()) rows.push(s.getAsObject()); s.reset();
      return { rows, changes: db.getRowsModified() };
    } };
}
const appFor = (k: string, isAdmin: boolean) => (apps[k] ??= createApp(() => ({ ...deps, session: { read: () => sess[k]?.t, write: (_c, t) => { sess[k] = { t }; }, clear: () => { sess[k] = {}; } }, admin: async () => (isAdmin ? '運営(試作)' : null) })));
async function request(k: string, path: string, init?: RequestInit): Promise<{ r: Response; path: string }> {
  const app = appFor(k, k === 'admin'); let r = await app.request('https://demo.invalid' + path, init);
  for (let i = 0; i < 6 && r.status >= 300 && r.status < 400; i++) { path = r.headers.get('location')!; r = await app.request('https://demo.invalid' + path); }
  return { r, path };
}
async function paint(into: ShadowRoot, k: string, r: Response): Promise<HTMLElement> {
  const doc = new DOMParser().parseFromString(await r.text(), 'text/html'), body = document.createElement('div'); body.className = 'body ' + doc.body.className; for (const n of [...doc.body.childNodes]) body.appendChild(n);
  for (const i of body.querySelectorAll<HTMLImageElement>('img[src^="/"]')) { const p = i.getAttribute('src')!; i.removeAttribute('src'); void request(k, p).then(async (x) => { if (x.r.ok) i.src = URL.createObjectURL(await x.r.blob()); }); }
  const st = document.createElement('style'); st.textContent = sheet; into.replaceChildren(); into.appendChild(st); into.appendChild(body); return body;
}
async function show(path: string, init?: RequestInit) {
  const a = actor, got = await request(a, path, init); if (a !== actor) return;
  const post = !!init; url[a] = post && got.path === path ? url[a] : got.path;
  stop(); await paint(root, a, got.r); host.scrollTop = 0;
  stop = start(root, { post: async (u, body) => (await appFor(a, a === 'admin').request('https://demo.invalid' + u, { method: 'POST', body })), get: async (u) => appFor(a, a === 'admin').request('https://demo.invalid' + u), go: (u) => void show(u) });
  helpers(); bar();
}
root.addEventListener('click', (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href]'); if (!a) return; e.preventDefault(); const h = a.getAttribute('href')!; if (h.startsWith('/')) void show(h);
});
root.addEventListener('submit', (e) => {
  e.preventDefault(); const f = e.target as HTMLFormElement, by = (e as SubmitEvent).submitter as HTMLButtonElement | null, to = f.getAttribute('action')!, d = new FormData(f); if (by?.name) d.append(by.name, by.value);
  if (f.method === 'get') void show(to + '?' + new URLSearchParams([...d].filter(([, v]) => v !== '') as [string, string][])); else void show(to, { method: 'POST', body: d });
});
const file = (b: string, n: string) => new File([unb64(b)], n, { type: 'image/jpeg' });
/** 手元に画像がなくても試せるように、見本を入れるボタンを出す */
function helpers() {
  for (const [q, b, t] of [['#doc_file', root.textContent!.includes('性別も書類で') ? (pics as any).sampleF : (pics as any).sample, '見本の書類を使う'], ['#photo_file', (pics as any).people.cat.clear, '見本の写真を使う']] as const) {
    const i = root.querySelector<HTMLInputElement>(q); if (!i) continue; const x = document.createElement('button'); x.type = 'button'; x.className = 'btn line wide'; x.style.borderStyle = 'dashed'; x.textContent = `試作用: ${t}`;
    x.onclick = () => { const dt = new DataTransfer(); dt.items.add(file(b, 'sample.jpg')); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); }; { const l = i.closest('label')!; l.parentElement!.insertBefore(x, l.nextSibling); };
  }
}
const now = () => Date.now() + offset;
const WHO: Record<Actor, string> = { misaki: 'みさきさん(女性・無料)', kenji: 'けんじさん(男性・まだ支払っていない)', new: 'はじめて登録する人', admin: '運営者' };
const TIP: Record<Actor, string> = {
  misaki: '「お相手から」で、届いたいいねに返せます。「メッセージ」では、けんじさんと話せます。だいすけさんとの会話では「ふたりのペース」、マイページでは「連絡のペース」を見られます。', kenji: 'メッセージが届いていますが、支払うまで読めません。マイページの「お支払い」で申し込み、「運営者」に替えて入金を確定すると読めます。',
  new: '好きなメールアドレスで登録を試せます。メールは実際には送らず、確認コードはこの下に出ます。', admin: '年齢確認、写真、入金、順番待ち、通報を処理できます。',
};
function bar() {
  document.querySelectorAll<HTMLButtonElement>('[data-actor]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.actor === actor)));
  $('#tip').textContent = TIP[actor]; $('#stage').className = actor === 'admin' ? 'wide' : 'phone'; host.setAttribute('aria-label', WHO[actor] + 'の画面');
  $('#mailn').textContent = String(mails.length); const m = mails.at(-1), box = $('#code'), c = actor === 'new' && root.querySelector('#code') ? m?.text.match(/\d{6}/)?.[0] : null; box.hidden = !c; if (c) box.textContent = `届いたメールの確認コード: ${c}`;
  $('#date').textContent = new Date(now()).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Tokyo' });
}
async function boot() {
  const SQL = await initSqlJs(), db = new SQL.Database(); db.exec('PRAGMA foreign_keys=ON'); db.exec(schema); offset = 0; mails = [];
  for (const k in apps) delete apps[k]; for (const k in sess) delete sess[k];
  deps = { db: d1(engine(db)), files: new MemoryFiles(now), keys: await Keys.from(randomId(32)), config: defaultConfig, payment: bankTransfer, level: 0, now, session: null as any, admin: async () => null, mailer: { send: async (m) => { mails.push({ ...m, at: now() }); } } };
  info = await seed(deps, pics as any); mails = [];
  for (const [k, t] of Object.entries(info.tokens)) sess[k] = { t }; sess.new = {}; sess.admin = {};
  Object.assign(url, { misaki: '/search', kenji: '/search', new: '/', admin: '/admin' });
}
const LIST = (): [string, string, string][] => [['new', '/', '最初の画面'], ['new', '/login', 'ログイン・登録'], ['s_basic', '/start/basic', '基本の情報'], ['s_profile', '/start/profile', 'プロフィール'], ['s_privacy', '/start/privacy', '公開範囲'], ['s_age', '/start/pace', '連絡のペースを見せる'], ['s_age', '/start/age', '年齢確認'], ['s_status', '/start/status', '確認中'], ['s_wait', '/start/status', '男性の順番待ち'],
  ['misaki', '/search', 'さがす'], ['misaki', `/u/${info.ids.m1}`, '相手のプロフィール'], ['misaki', '/likes', 'お相手から'], ['misaki', '/talk', 'メッセージの一覧'], ['misaki', `/talk/${info.match}`, 'メッセージ'], ['misaki', `/talk/${info.match2}?pace=1`, 'ふたりのペース'], ['kenji', `/talk/${info.match}`, '男性が支払う前'], ['kenji', '/me/pay', 'お支払い'], ['misaki', '/me', 'マイページ'], ['misaki', '/me/pace', '連絡のペース'], ['misaki', '/me/photo', '写真'], ['misaki', '/me/privacy', '公開範囲とお知らせ'], ['misaki', `/u/${info.ids.m1}/report`, '通報・ブロック'], ['misaki', '/me/leave', '退会']];
async function gallery() {
  const g = $('#gallery'); g.replaceChildren();
  for (const [k, p, t] of LIST()) {
    const f = document.createElement('figure'), b = document.createElement('div'), c = document.createElement('figcaption'), s = b.attachShadow({ mode: 'open' }); b.className = 'mini'; b.inert = true; c.textContent = t; f.appendChild(c); f.appendChild(b); g.appendChild(f);
    await paint(s, k, (await request(k, p)).r);
  }
}
const view = (v: string) => { for (const id of ['play', 'list', 'mail']) $('#' + id).hidden = id !== v; document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v))); if (v === 'list') void gallery(); if (v === 'mail') inbox(); };
function inbox() {
  const u = $('#mails'); u.replaceChildren(); if (!mails.length) { const p = document.createElement('p'); p.textContent = 'まだメールはありません。登録や入金の確定をすると、ここに出ます。'; u.appendChild(p); }
  for (const m of [...mails].reverse()) { const a = document.createElement('article'), h = document.createElement('h3'), s = document.createElement('small'), p = document.createElement('p'); h.textContent = m.subject; s.textContent = `差出人 ${defaultConfig.mailFromName} ／ 宛先 ${m.to}`; p.textContent = m.text; for (const n of [h, s, p]) a.appendChild(n); u.appendChild(a); }
}
document.querySelectorAll<HTMLButtonElement>('[data-actor]').forEach((b) => (b.onclick = () => { actor = b.dataset.actor as Actor; view('play'); void show(url[actor]); }));
document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => (b.onclick = () => view(b.dataset.view!)));
$('#reset').onclick = async () => { await boot(); view('play'); await show(url[actor]); };
$('#week').onclick = async () => { for (let i = 0; i < 7; i++) { offset += DAY; await housekeeping({ ...deps, now: () => Math.floor(deps.now() / 3600000) * 3600000 }); } for (const k in info.tokens) await deps.db.prepare('UPDATE sessions SET expires_at=?').bind(now() + 14 * DAY).run(); view('play'); await show(url[actor]); };
boot().then(() => { $('#loading').hidden = true; view('play'); return show('/search'); }).catch((e) => { console.error(e); $('#loading').textContent = '試作版を始められませんでした。ページを読み込み直してください。'; });
