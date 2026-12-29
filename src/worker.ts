import { createApp } from './app.tsx';
import { alertOwner, Budget, Burst, meter } from './budget.ts';
import { verifyAccess } from './access-jwt.ts';
import { defaultConfig, type Config } from './config.ts';
import { housekeeping } from './cron.ts';
import { Keys } from './crypto.ts';
import { bankTransfer, type Deps } from './deps.ts';
import { cookieSession, kvFiles, resendMailer, sameOrigin, turnstile } from './platform.ts';
import { isOpen, missingSettings, type Secrets } from './ready.ts';

// 公開環境の入口。試作用のデータ、開発用の管理者、コンソールへのメールは、ここから参照しない。
interface Env extends Secrets {
  DB: D1Database; FILES: KVNamespace;
  CONFIG_JSON?: string; // 振込先や運営者の連絡先
}
let keys: Promise<Keys> | null = null;
const budget = new Budget(), burst = new Burst();
const config = (e: Env): Config => {
  const o = (e.CONFIG_JSON ? JSON.parse(e.CONFIG_JSON) : {}) as Partial<Config>;
  return { ...defaultConfig, ...o, bank: { ...defaultConfig.bank, ...o.bank }, operator: { ...defaultConfig.operator, ...o.operator }, done: { ...defaultConfig.done, ...o.done } };
};
const owner = (e: Env, req: Request) => verifyAccess(req.headers.get('cf-access-jwt-assertion') ?? undefined, e.ACCESS_TEAM_DOMAIN, e.ACCESS_AUD, Date.now());
const plain = (text: string, status: number, more: Record<string, string> = {}) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...more } });

async function build(e: Env): Promise<Deps> {
  const db = meter(e.DB, budget.add);
  const cf = config(e);
  return {
    db, level: await budget.level(e.DB, Date.now()), files: kvFiles(e.FILES), keys: await (keys ??= Keys.from(e.APP_SECRET ?? '')), config: cf, session: cookieSession, payment: bankTransfer,
    mailer: resendMailer(e.RESEND_API_KEY, e.MAIL_FROM, cf.mailFromName), now: () => Date.now(),
    admin: (c) => owner(e, c.req.raw), human: turnstile(e.TURNSTILE_SECRET), missing: missingSettings(e, cf), open: isOpen(e, cf),
  };
}
const app = createApp((c) => build(c.env as Env));

export default {
  fetch: async (req, env, ctx) => {
    if (!sameOrigin(req)) return new Response('forbidden', { status: 403 });
    const path = new URL(req.url).pathname;
    if (!burst.ok(req.headers.get('cookie') ?? req.headers.get('cf-connecting-ip') ?? '', Date.now())) return plain('操作の回数が多すぎます。少し待ってください。', 429, { 'Retry-After': '60' });
    // 準備中は、Access を通った運営者だけが入れる。設定の入れ忘れがあるうちは公開されない
    let ready = false; try { ready = isOpen(env, config(env)); } catch { console.error('CONFIG_JSON is not valid JSON'); return plain('準備中です。', 503); }
    if (!ready && !(await owner(env, req))) return plain('準備中です。', 503);
    // 通報や入金に対応できるよう、管理画面だけは止めない(入れるのは Access を通った人だけ)
    if (!/^\/admin(\/|$)/.test(path) && (await budget.level(env.DB, Date.now())) === 2) return plain('ただいま混み合っています。朝9時以降に、もう一度お試しください。', 503);
    const res = await app.fetch(req, env, ctx);
    ctx.waitUntil(budget.flush(env.DB, Date.now()));
    return res;
  },
  scheduled: async (_e, env) => {
    const d = await build(env);
    if (d.level < 2) await housekeeping(d);
    await alertOwner(d, d.level, env.ALERT_MAIL);
    await budget.flush(env.DB, Date.now(), true);
  },
} satisfies ExportedHandler<Env>;
