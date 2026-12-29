// 公開のリポジトリに入れてはいけないものを探す。CIで毎回流す。見つけたら、中身は出さずに場所だけを出す。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RULES = [
  ['鍵の形をした文字', /\b(re_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|0x4[A-Za-z0-9_-]{30,}|xox[abprs]-[\w-]{10,})/],
  ['秘密鍵', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  // 見本に使ってよいのは、だれのものでもない .test と .example、example.com だけ
  ['メールアドレス', /[\w.+-]+@(?!(?:[\w-]+\.)*(?:test|example|invalid)\b|example\.(?:com|net|org)\b|users\.noreply\.github\.com\b|v\d)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i],
  ['電話番号', /(?<![\d-])0[5789]0-?(?!1234-?5678|0000-?0000)\d{4}-?\d{4}(?![\d-])/],
  ['住所', /[\p{Script=Han}\p{Script=Hiragana}]{1,6}[区市][\p{Script=Han}\p{Script=Hiragana}]{1,8}\d{1,2}(?:-|丁目)\d{1,3}/u],
  ['非公開のページ', /https:\/\/claude\.(?:ai|site)\/(?:artifact|chat|share|project)/],
];
const SKIP = /^(package-lock\.json|scripts\/check-secrets\.mjs|test\/secrets\.test\.ts)$|\.(jpe?g|png|webp|ico)$/;
/** 試験の道具の文: 判定のテストで使う、だれのものでもない見本 */
const ALLOW = /a\.b@mail\.com|onerror/;

export const scan = (name, text) => text.split('\n').flatMap((line, i) => RULES.filter(([, re]) => re.test(line) && !(name.startsWith('test/') && ALLOW.test(line))).map(([what]) => `${name}:${i + 1} ${what}`));
export const badName = (n) => /(^|\/)(\.dev\.vars|\.env[^/]*|config\.json|filing\.md)$/.test(n);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString().split('\0').filter(Boolean);
  const hits = files.flatMap((f) => (badName(f) ? [`${f} 入れない約束のファイル`] : SKIP.test(f) ? [] : scan(f, readFileSync(f, 'utf8'))));
  if (hits.length) { console.error('公開できないものが混ざっています:\n' + hits.join('\n')); process.exit(1); }
  console.log(`確かめたファイル: ${files.length}。混ざりものはありません`);
}
