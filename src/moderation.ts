// 送る前に機械で判定し、だめなら本人に理由を返す。止めた文を人が読むことも、保存することもしない。
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200f\u2060\ufeff・.。、,_\-ー~〜*]/g, '');

const MONEY = /(援助交際|援交|円光|パパ活|ママ活|割り切り|わりきり|割切り|ホ別|ゴム有|苺\d|諭吉|サポ希望|お手当|有償で会)/;
const SALES = /(仮想通貨|暗号資産|fx|バイナリー|投資|副業|ネットワークビジネス|権利収入|不労所得).{0,20}(紹介|教え|稼|儲|始め|興味|案内|セミナー|グループ|招待)|(必ず|絶対).{0,6}(儲か|稼げ)/;
const MINOR = /(jk|jc|js|未成年|(17|16|15|14|13)歳).{0,12}(会|遊|好き|探|募集|紹介)|(私|わたし|僕|俺|自分)(は|、)?(高校生|中学生|小学生|(17|16|15|14|13)歳)/;
const CONTACT = /(https?:\/\/|www\.|@[a-z0-9_]{3,}|[a-z0-9._%+]{2,}@[a-z0-9]{2,}|0[5-9]0\d{8}|line(id)?[::]|カカオ|telegram|テレグラム|インスタ[::]|instagram)/;

export type Verdict = { ok: true } | { ok: false; reason: string };
const no = (reason: string): Verdict => ({ ok: false, reason });

export function checkMessage(text: string): Verdict {
  const s = norm(text);
  if (MINOR.test(s)) return no('18歳未満に関わる内容は送れません。');
  if (MONEY.test(s)) return no('お金と引きかえに会う話は送れません。');
  if (SALES.test(s)) return no('投資や副業の紹介、営業は送れません。');
  return { ok: true };
}
/** プロフィールは会員みんなに見えるので、連絡先も止める。 */
export function checkProfile(text: string): Verdict {
  const m = checkMessage(text);
  if (!m.ok) return m;
  const s = text.normalize('NFKC').toLowerCase().replace(/[\s-]/g, '');
  if (CONTACT.test(s)) return no('連絡先やURLはプロフィールに書けません。マッチした相手とのメッセージで伝えてください。');
  return { ok: true };
}
