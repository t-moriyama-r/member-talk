import schema from '../migrations/0001_init.sql';
import { createApp } from '../src/app.tsx';
import { defaultConfig, DAY } from '../src/config.ts';
import { Keys } from '../src/crypto.ts';
import { bankTransfer, type Deps, type Mail } from '../src/deps.ts';
import { d1, MemoryFiles } from '../dev/db-shim.ts';
import { nodeEngine } from '../dev/engine-node.ts';

/** 画像の代わり。JPEGの頭と、画素の始まりの印だけを持つ */
export const jpeg = (size = 400) => { const b = new Uint8Array(size); b.set([0xff, 0xd8, 0xff, 0xdb, 0, 4, 0, 0, 0xff, 0xda]); return new File([b], 'a.jpg', { type: 'image/jpeg' }); };
export const withExif = () => { const b = new Uint8Array(400); b.set([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xda]); return new File([b], 'a.jpg', { type: 'image/jpeg' }); };

export async function kit() {
  const e = nodeEngine(schema), mails: Mail[] = [], clock = { t: Date.parse('2027-02-10T03:00:00Z') }, files = new MemoryFiles(() => clock.t);
  const keys = await Keys.from('test-secret-test-secret-test-secret');
  const over: Partial<Deps> = {};
  const tickets: Record<string, string> = {}; // コードを頼んだ画面の印。画面の隠し項目と同じように、確認の送信へ付ける
  let sess: { token?: string } = {}, isAdmin = false, queries = 0, maxQueries = 0;
  const db = d1({ ...e, exec: (s, p) => { queries++; return e.exec(s, p); } });
  const deps = (): Deps => ({ db, files, keys, config: defaultConfig, payment: bankTransfer, level: 0, now: () => clock.t, mailer: { send: async (m) => { mails.push(m); } },
    session: { read: () => sess.token, write: (_c, t) => { sess.token = t; }, clear: () => { delete sess.token; } }, admin: async () => (isAdmin ? 'owner@test' : null), ...over });
  const app = createApp(deps);
  const call = async (path: string, form?: Record<string, string | string[] | File>) => {
    queries = 0;
    let init: RequestInit = {};
    if (form) { const f = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of [v].flat()) f.append(k, x as string); init = { method: 'POST', body: f }; }
    const r = await app.request('https://app.test' + path, init); const text = r.headers.get('content-type')?.startsWith('image/') ? '' : await r.text();
    maxQueries = Math.max(maxQueries, queries);
    return { status: r.status, to: r.headers.get('location'), text, headers: r.headers };
  };
  class Person {
    s: { token?: string } = {}; id = ''; no = '';
    constructor(public email: string) {}
    async req(path: string, form?: Record<string, any>) {
      sess = this.s; isAdmin = false; if (path === '/login/verify') form = { ticket: tickets[form!.email] ?? '', ...form };
      const r = await call(path, form), t = path === '/login' && r.text.match(/name="ticket" value="([^"]+)"/); if (t) tickets[form!.email] = t[1]!; return r;
    }
    row() { return e.db.prepare('SELECT * FROM users WHERE id=?').get(this.id) as any; }
  }
  const adm = async (path: string, form?: Record<string, any>) => { sess = {}; isAdmin = true; const r = await call(path, form); isAdmin = false; return r; };
  const q = (sql: string, ...p: any[]) => e.db.prepare(sql).all(...p) as any[];
  const codeOf = (email: string) => mails.findLast((m) => m.to === email)!.text.match(/\d{6}/)![0];
  let n = 0;
  async function login(email: string) { const p = new Person(email); clock.t += 31000; await p.req('/login', { email }); await p.req('/login/verify', { email, code: codeOf(email) }); const u = q('SELECT id,member_no FROM users ORDER BY created_at DESC, rowid DESC').find(Boolean); const row = q('SELECT id,member_no FROM users WHERE email_hash=?', await keys.hash('email', email))[0] ?? u; p.id = row?.id; p.no = row?.member_no; return p; }
  async function person(g: 'f' | 'm', o: { nickname?: string; area?: string; year?: number; upto?: 'basic' | 'profile' | 'privacy' | 'age' | 'approved' | 'ready'; about?: string } = {}) {
    const i = ++n, p = await login(`p${i}@example.test`), upto = o.upto ?? 'ready';
    if (upto === 'basic') return p;
    await p.req('/start/basic', { gender: g === 'f' ? '女性' : '男性', birth_year: String(o.year ?? 1988), adult: '1', married: '1', terms: '1', scan: '1' }); if (upto === 'profile') return p;
    await p.req('/start/profile', { nickname: o.nickname ?? `会員${i}`, area: o.area ?? '23区 西部', style: 'まずはメッセージから', topics: ['雑談'], about: o.about ?? 'よろしくお願いします' });
    await p.req('/start/privacy', {}); if (upto === 'privacy') return p;
    await p.req('/start/age', { doc_type: g === 'f' ? 'マイナンバーカード(表面)' : '運転免許証', covered: '1', image: jpeg() }); if (upto === 'age') return p;
    await approve(p, `${o.year ?? 1988}-04-01`); if (upto === 'approved' || g === 'f') return p;
    e.db.prepare('UPDATE users SET admitted_at=? WHERE id=?').run(clock.t, p.id); return p;
  }
  const checkId = (p: Person) => q("SELECT id FROM age_checks WHERE user_id=? AND status='pending'", p.id)[0]?.id as string;
  const approve = (p: Person, birth = '1988-04-01') => adm(`/admin/age/${checkId(p)}`, { do: 'ok', birth, female: '1' });
  async function pay(p: Person) { await p.req('/me/pay', {}); const id = q("SELECT id FROM payments WHERE user_id=? AND status='waiting'", p.id)[0].id; await adm(`/admin/payments/${id}/confirm`, { amount: '10000', day: '2027-02-10', again: '1' }); return id as string; }
  async function match(a: Person, b: Person) { await a.req(`/u/${b.id}/like`, {}); const r = await b.req(`/u/${a.id}/like`, {}); return r.to!.split('/')[2]!; }
  const seen = (p: Person) => q('SELECT clear_key FROM photos WHERE user_id=?', p.id)[0]?.clear_key as string;
  const photo = async (p: Person, ok = true) => { const r = await p.req('/me/photo', { level: '3', clear: jpeg(), blur: jpeg(200) }); if (ok) await adm(`/admin/photos/${p.id}`, { do: 'ok', seen: seen(p) }); return r; };
  return { e, tickets, mails, clock, files, keys, over, deps, app, adm, q, codeOf, login, person, approve, checkId, pay, match, photo, seen, Person, tick: (ms: number) => { clock.t += ms; }, DAY, stats: () => maxQueries };
}
export type Kit = Awaited<ReturnType<typeof kit>>;

/** 公開版の入口を開くのに要る値。どれか1つを欠くと「準備中」になる */
export const readyEnv = { APP_SECRET: 'x'.repeat(40), ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'aud1', RESEND_API_KEY: 'k', MAIL_FROM: 'no-reply@app.test', ALERT_MAIL: 'owner@app.test', TURNSTILE_SECRET: 's', OPEN: '1',
  CONFIG_JSON: JSON.stringify({ turnstileSiteKey: 'site', bank: { branch: '本店', number: '0000000', holder: 'サンドボックス' }, operator: { name: '見本 太郎', address: '架空県見本市1-2-3', tel: '000-0000-0000', mail: 'owner@app.test' }, done: { legalReview: '2026-12-01', policeFiling: '2026-12-01', telecomFiling: '2026-12-01' } }) };
