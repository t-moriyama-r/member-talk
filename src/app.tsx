import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, Deps } from './deps.ts';
import { admin } from './routes/admin.tsx';
import { member } from './routes/member.tsx';
import { pub } from './routes/public.tsx';
import { Empty, Page } from './views/ui.tsx';

export function createApp(deps: (c: Context) => Deps | Promise<Deps>) {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', await deps(c));
    await next();
    const h = c.res.headers;
    // 共用の端末や中継の機器に、画面の写しを残さない
    h.set('Cache-Control', 'no-store');
    // ログイン画面だけ、人の操作かを確かめる部品(Turnstile)の読み込みを許す
    const ts = c.req.path === '/login' && c.get('deps').config.turnstileSiteKey ? ' https://challenges.cloudflare.com' : '';
    h.set('Content-Security-Policy', `default-src 'none'; script-src 'self'${ts}; ${ts ? `frame-src${ts}; ` : ''}style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    h.set('Referrer-Policy', 'same-origin'); // no-referrer にすると、ブラウザが送信元を null にして自分のフォームまで断ってしまう
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), interest-cohort=()');
    h.set('Strict-Transport-Security', 'max-age=31536000');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
  });
  const message = (c: Context<AppEnv>, title: string, text: string, status: 404 | 500) =>
    c.html(<Page config={c.get('deps').config}><main class="pad"><Empty title={title}><p>{text}</p><a class="btn line" href="/">最初の画面へ</a></Empty></main></Page>, status);
  app.notFound((c) => message(c, 'ページが見つかりません', 'アドレスが変わったか、表示できる期間が過ぎています。', 404));
  app.onError((e, c) => {
    console.error(`${c.req.method} ${c.req.path.replace(/[\w-]{20,}/g, ':id')} ${e.name}`); // 本文や会員の情報は記録しない
    if (!c.get('deps')) return c.text('error', 500);
    return message(c, '処理できませんでした', '少し時間をおいて、もう一度お試しください。', 500);
  });
  app.route('/', pub);
  app.route('/admin', admin);
  app.route('/', member);
  return app;
}
