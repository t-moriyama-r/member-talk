import { DAY } from './config.ts';

export const jstDay = (ms: number) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
export const jstYear = (ms: number) => Number(jstDay(ms).slice(0, 4));
export const dayLabel = (ms: number) => { const [, m, d] = jstDay(ms).split('-').map(Number); return `${m}月${d}日`; };
export const timeLabel = (ms: number) => new Date(ms + 9 * 3600000).toISOString().slice(11, 16);
export const dateTimeLabel = (ms: number) => `${dayLabel(ms)} ${timeLabel(ms)}`;
export const yen = (n: number) => n.toLocaleString('ja-JP') + '円';

/** 生年しか持たないので、年代の前半・後半までを表示する。 */
export function ageBand(birthYear: number, now: number): string {
  const age = Math.max(18, jstYear(now) - birthYear);
  if (age >= 70) return '70代以上';
  const ten = Math.floor(age / 10) * 10;
  return ten < 20 ? '10代(18歳以上)' : `${ten}代${age % 10 < 5 ? '前半' : '後半'}`;
}
export function seenLabel(day: string | null, now: number): string {
  if (!day) return '';
  const diff = Math.round((Date.parse(jstDay(now)) - Date.parse(day)) / DAY);
  if (diff <= 0) return '今日ログイン';
  if (diff <= 3) return '3日以内にログイン';
  if (diff <= 7) return '1週間以内にログイン';
  return '1週間以上前にログイン';
}
export const parseList = (json: string): string[] => { try { const v = JSON.parse(json); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
export const pick = <T extends string>(all: readonly T[], v: unknown): T | null => all.find((x) => x === v) ?? null;
export const pickMany = <T extends string>(all: readonly T[], v: unknown, max: number): T[] => {
  const got = Array.isArray(v) ? v : v == null ? [] : [v];
  return all.filter((x) => got.includes(x)).slice(0, max);
};
export const normalizeEmail = (v: unknown): string | null => {
  const s = String(v ?? '').normalize('NFKC').trim().toLowerCase();
  return s.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(s) ? s : null;
};
export const maskEmail = (e: string) => { const [a, b] = e.split('@') as [string, string]; return `${a[0]}***@${b[0]}***`; };

/** IPv6は1つの契約で多数のアドレスを使えるので、前半(/64)でまとめて数える。 */
export function netOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [l = '', r = ''] = ip.split('::'), x = l.split(':').filter(Boolean), y = r.split(':').filter(Boolean);
  return [...x, ...Array(Math.max(0, 8 - x.length - y.length)).fill('0'), ...y].slice(0, 4).join(':');
}
