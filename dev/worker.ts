import { createApp } from '../src/app.tsx';
import { Budget, meter } from '../src/budget.ts';
import { defaultConfig } from '../src/config.ts';
import { Keys } from '../src/crypto.ts';
import { bankTransfer } from '../src/deps.ts';
import { cookieSession, kvFiles, sameOrigin } from '../src/platform.ts';

// 手元だけの入口。localhost 以外では動かない。
interface Env { DB: D1Database; FILES: KVNamespace }
let keys: Promise<Keys> | null = null; let rows = { read: 0, written: 0, max: 0 }; const mails: { to: string; subject: string; text: string }[] = [];
const app = createApp(async (c) => {
  const e = c.env as Env;
  return { db: meter(e.DB, (r, w) => { rows.read += r; rows.written += w; }), files: kvFiles(e.FILES), keys: await (keys ??= Keys.from('local-only-secret-local-only-secret')), config: defaultConfig, session: cookieSession, payment: bankTransfer, level: 0, now: () => Date.now(),
    mailer: { send: async (m) => { mails.push(m); console.log(`[mail] ${m.to} ${m.subject}\n${m.text}`); } }, admin: async () => 'dev' };
});
export default { async fetch(req: Request, env: Env, ctx: ExecutionContext) {
  const u = new URL(req.url); if (!['localhost', '127.0.0.1'].includes(u.hostname)) return new Response('local only', { status: 403 });
  if (u.pathname === '/__mails') return Response.json(mails);
  if (u.pathname === '/__rows') { const r = rows; rows = { read: 0, written: 0, max: 0 }; return Response.json(r); }
  return sameOrigin(req) ? app.fetch(req, env, ctx) : new Response('forbidden', { status: 403 });
} };
void Budget;
