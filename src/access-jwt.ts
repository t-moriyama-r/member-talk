// Cloudflare Access(管理画面の二段階認証)が付ける署名を確かめる。設定がなければ誰も通さない。
const dec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (s: string) => JSON.parse(new TextDecoder().decode(dec(s)));
type Jwk = JsonWebKey & { kid: string };
let cache: { at: number; keys: Jwk[] } | null = null;

export async function verifyAccess(token: string | undefined, team: string | undefined, aud: string | undefined, now: number,
  load: (url: string) => Promise<{ keys: Jwk[] }> = async (u) => (await fetch(u)).json()): Promise<string | null> {
  if (!token || !team || !aud || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)) return null;
  try {
    const [h, p, s] = token.split('.') as [string, string, string], head = json(h), body = json(p);
    if (head.alg !== 'RS256' || body.iss !== `https://${team}` || ![body.aud].flat().some((x) => aud.split(',').map((y) => y.trim()).includes(x)) || !(body.exp * 1000 > now) || body.nbf * 1000 > now + 60000) return null;
    if (!cache || now - cache.at > 3600000 || !cache.keys.some((k) => k.kid === head.kid)) cache = { at: now, keys: (await load(`https://${team}/cdn-cgi/access/certs`)).keys };
    const jwk = cache.keys.find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, dec(s), new TextEncoder().encode(`${h}.${p}`));
    return ok && typeof body.email === 'string' ? body.email : null;
  } catch { return null; }
}
