import { createApp } from './app.tsx';
import { alertOwner, Budget, Burst, MemberBudget, meter, meterFiles } from './budget.ts';
import { verifyAccess } from './access-jwt.ts';
import { defaultConfig, LIMITS, type Config } from './config.ts';
import { housekeeping } from './cron.ts';
import { Keys } from './crypto.ts';
import { bankTransfer, type Deps } from './deps.ts';
import { netOf } from './util.ts';
import { cookieSession, kvFiles, resendMailer, sameOrigin, turnstile } from './platform.ts';
import { isOpen, missingSettings, type Secrets } from './ready.ts';

// 公開環境の入口。試作用のデータ、開発用の管理者、コンソールへのメールは、ここから参照しない。
interface Env extends Secrets {
  DB: D1Database; FILES: KVNamespace;
  CONFIG_JSON?: string; // 振込先や運営者の連絡先
}
let keys: Promise<Keys> | null = null;
const budget = new Budget(), burst = new Burst(), members = new MemberBudget(LIMITS.memberRowsPerDay);
const config = (e: Env): Config => {
  const o = (e.CONFIG_JSON ? JSON.parse(e.CONFIG_JSON) : {}) as Partial<Config>;
  return { ...defaultConfig, ...o, bank: { ...defaultConfig.bank, ...o.bank }, operator: { ...defaultConfig.operator, ...o.operator }, done: { ...defaultConfig.done, ...o.done } };
};
const owner = (e: Env, req: Request) => verifyAccess(req.headers.get('cf-access-jwt-assertion') ?? undefined, e.ACCESS_TEAM_DOMAIN, e.ACCESS_AUD, Date.now());
const plain = (text: string, status: number, more: Record<string, string> = {}) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...more } });

async function build(e: Env, later?: Deps['later']): Promise<Deps> {
  const mine = { read: 0, written: 0 }, db = meter(e.DB, (r, w) => { budget.add(r, w); mine.read += r; mine.written += w; });
  const cf = config(e);
  return {
    db, level: await budget.level(e.DB, Date.now()), fileLevel: await budget.fileLevel(e.DB, Date.now()), files: meterFiles(kvFiles(e.FILES), budget.addFiles), keys: await (keys ??= Keys.from(e.APP_SECRET ?? '')), config: cf, session: cookieSession, payment: bankTransfer,
    mailer: resendMailer(e.RESEND_API_KEY, e.MAIL_FROM, cf.mailFromName), now: () => Date.now(), ...(later && { later }),
    admin: (c) => owner(e, c.req.raw), human: turnstile(e.TURNSTILE_SECRET), missing: missingSettings(e, cf), open: isOpen(e, cf),
    owner: e.ALERT_MAIL,
    quota: { over: (id) => members.over(db, id, Date.now()), done: (id) => members.add(e.DB, id, mine, Date.now()) },
  };
}
const app = createApp((c) => build(c.env as Env, (p) => c.executionCtx.waitUntil(p)));

export default {
  fetch: async (req, env, ctx) => {
    if (!sameOrigin(req)) return new Response('forbidden', { status: 403 });
    const path = new URL(req.url).pathname;
    // 同じ回線からの回数と、同じ画面からの回数を別に数える。Cookieの中身を変えても、回線の上限は変わらない
    // 管理画面は、続けて審査できるように上限を上げる(入れるのは Access を通った人だけ)
    const ip = netOf(req.headers.get('cf-connecting-ip') ?? ''), adm = /^\/admin(\/|$)/.test(path), at = Date.now();
    if (!burst.ok('ip:' + ip, at, 600) || (!adm && !burst.ok(`${ip}:${(req.headers.get('cookie') ?? '').slice(-100)}`, at))) return plain('操作の回数が多すぎます。少し待ってください。', 429, { 'Retry-After': '60' });
    // 準備中は、Access を通った運営者だけが入れる。設定の入れ忘れがあるうちは公開されない
    let ready = false; try { ready = isOpen(env, config(env)); } catch { console.error('CONFIG_JSON is not valid JSON'); return plain('準備中です。', 503); }
    if (!ready && !(await owner(env, req))) return plain('準備中です。', 503);
    // 通報や入金に対応できるよう、管理画面だけは止めない(入れるのは Access を通った人だけ)
    if (!adm && (await budget.level(env.DB, Date.now())) === 2) return plain('ただいま混み合っています。朝9時以降に、もう一度お試しください。', 503);
    const res = await app.fetch(req, env, ctx);
    ctx.waitUntil(budget.flush(env.DB, Date.now()).catch(() => console.error('usage not written')));
    return res;
  },
  scheduled: async (_e, env) => {
    const d = await build(env);
    if (d.level < 2) await housekeeping(d);
    await alertOwner(d);
    await budget.flush(env.DB, Date.now(), true);
  },
} satisfies ExportedHandler<Env>;
