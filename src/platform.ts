import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Deps, FileStore, Mailer, SessionTransport } from './deps.ts';

// Cloudflareに関わる部分。ほかの置き場所に移すときは、このファイルと worker.ts だけを差し替える。

/** 画像の置き場所はKV。無料プランでは上限で止まり、請求にならない(R2は上限を超えると請求になるので使わない)。 */
export const kvFiles = (kv: KVNamespace): FileStore => ({
  put: (k, b, ttl) => kv.put(k, b, ttl ? { expirationTtl: ttl } : {}),
  get: async (k) => { const v = await kv.get(k, 'arrayBuffer'); return v ? new Uint8Array(v) : null; },
  delete: async (ks) => { await Promise.all(ks.map((k) => kv.delete(k))); },
});

const NAME = '__Host-s', MARK = '__Host-d';
export const cookieSession: SessionTransport = {
  read: (c) => getCookie(c, NAME),
  write: (c, t, maxAge) => setCookie(c, NAME, t, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge }),
  clear: (c) => void deleteCookie(c, NAME, { path: '/', secure: true }),
  known: (c) => getCookie(c, MARK),
  remember: (c, m) => (m ? setCookie(c, MARK, m, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 180 * 86400 }) : void deleteCookie(c, MARK, { path: '/', secure: true })),
};

/** 外のサイトから勝手に送信させない。 */
export function sameOrigin(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const site = req.headers.get('sec-fetch-site'); // ブラウザが付ける印。ページの側からは書き換えられない
  return site ? site === 'same-origin' : req.headers.get('origin') === new URL(req.url).origin; // 印を送らない古いブラウザ向け
}

export const resendMailer = (apiKey: string | undefined, from: string | undefined, fromName: string): Mailer => ({
  async send(m) {
    if (!apiKey || !from) throw new Error('mail is not configured');
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: `${fromName} <${from}>`, to: [m.to], subject: m.subject, text: m.text }) });
    if (!r.ok) throw new Error(`mail ${r.status}`);
  },
});

/** Cloudflare Turnstile。確かめられないときは通さない。 */
export const turnstile = (secret: string | undefined): NonNullable<Deps['human']> => async (token, ip, host) => {
  if (!secret || !token || token.length > 2048) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }) });
    const j = (await r.json()) as { success?: boolean; hostname?: string; action?: string };
    return j.success === true && j.hostname === host && j.action === 'login'; // ほかの画面で取った印の使い回しを断る
  } catch { return false; }
};
