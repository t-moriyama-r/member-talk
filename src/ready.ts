import { DAY, type Config } from './config.ts';
import { jstDay } from './util.ts';

// 公開前に入れる値がそろっているかを確かめる。1つでも足りなければ、公開版は「準備中」のままになる。
export interface Secrets {
  APP_SECRET?: string; ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string; RESEND_API_KEY?: string; MAIL_FROM?: string; ALERT_MAIL?: string;
  TURNSTILE_SECRET?: string; OPEN?: string;
}
const filled = (v: unknown) => typeof v === 'string' && v.trim() !== '' && !/[(（]/.test(v);
/** 実際にある、今日までの日付か。日付は日本時間で見る。 */
const day = (v: unknown, last: string) => typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && new Date(v + 'T00:00:00Z').toJSON()?.slice(0, 10) === v && v <= last;

export function missingSettings(e: Secrets, c: Config, now = Date.now()): string[] {
  const today = jstDay(now);
  const list: [boolean, string][] = [
    [(e.APP_SECRET ?? '').length >= 32, 'APP_SECRET(32文字以上の乱数)'],
    [filled(e.ACCESS_TEAM_DOMAIN) && filled(e.ACCESS_AUD), 'ACCESS_TEAM_DOMAIN と ACCESS_AUD(管理画面の入口)'],
    [filled(e.RESEND_API_KEY) && filled(e.MAIL_FROM), 'RESEND_API_KEY と MAIL_FROM(メールの送信)'],
    [filled(e.ALERT_MAIL), 'ALERT_MAIL(運営への知らせを受け取るアドレス)'],
    [filled(e.TURNSTILE_SECRET) && filled(c.turnstileSiteKey), 'TURNSTILE_SECRET と turnstileSiteKey(ログイン画面のいたずら対策)'],
    // 口座名義には「sandbox (代表者名)」のような仮の値が入っているので、かっこが残っていれば未記入とみなす
    [(['name', 'branch', 'type', 'number', 'holder'] as const).every((k) => filled(c.bank?.[k])), 'bank(振込先)'],
    [(['name', 'address', 'tel', 'mail'] as const).every((k) => filled(c.operator?.[k])), 'operator(運営者の氏名、住所、電話番号、連絡先のメール。メール以外は請求があったときに知らせる)'],
    [day(c.done?.policeFiling, jstDay(now - DAY)), 'done.policeFiling(警察への届出が済んだ日。届出は始める前日までなので、昨日までの日付)'],
    [day(c.done?.telecomFiling, today), 'done.telecomFiling(総務省への届出が済んだ日)'],
    [day(c.done?.legalReview, today), 'done.legalReview(規約などの確認が済んだ日)'],
  ];
  return list.filter(([ok]) => !ok).map(([, t]) => t);
}
/** 足りないものがなく、OPEN を 1 にしたときだけ公開する。 */
export const isOpen = (e: Secrets, c: Config) => e.OPEN === '1' && missingSettings(e, c).length === 0;
