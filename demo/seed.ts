import { DAY, PACE_TERMS } from '../src/config.ts';
import { b64, randomId, unb64 } from '../src/crypto.ts';
import type { Deps } from '../src/deps.ts';
import { countPaces, weekStart } from '../src/pace.ts';
import { evidence, like, run, sendMessage, startSession, userById, visibleCard } from '../src/store.ts';
import { jstDay } from '../src/util.ts';

// 架空の人物だけを入れる。demo/ の外からは読み込まない(scripts/check-release.mjs が確かめる)。
export interface Pic { clear: string; blur: string }
export interface Pics { people: Record<string, Pic>; idcard: string; sample: string; idcardF: string; sampleF: string }
type P = [nick: string, year: number, area: number, topics: string[], style: number, times: string[], about: string, pic: string | null, ago: number];
import { AREAS, STYLES, WISHES } from '../src/config.ts';

const W: P[] = [
  ['みさき', 1988, 2, ['ごはん・お酒', '映画・本'], 1, ['平日の昼', '平日の夜'], '共働きで、下の子がやっと小学生になりました。平日のお昼に少しだけ話せる方がうれしいです。', 'w1', 0],
  ['ゆう', 1985, 0, ['仕事の話', '旅行'], 1, ['平日の夜'], '都内で事務の仕事をしています。旅行の計画を立てるのが好きで、次は金沢に行きたいです。', 'w2', 0],
  ['なつこ', 1979, 3, ['音楽', '雑談'], 0, ['平日の昼'], '家ではあまり会話がなくて、その日にあったことを聞いてもらえるだけで十分です。', 'cup', 0],
  ['ひとみ', 1990, 2, ['運動', 'ごはん・お酒'], 2, ['週末の昼'], '週に2回走っています。皇居のまわりが多いです。', 'w3', 1],
  ['あや', 1983, 4, ['映画・本'], 1, ['平日の夜', '週末の夜'], '夜、家族が寝たあとに映画を見る時間が好きです。最近見た作品の話をしませんか。', null, 1],
  ['まりこ', 1976, 5, ['夫婦の悩み', '雑談'], 0, ['平日の昼'], '子どもが独立して、夫と二人の生活になりました。同じ年代の方と話してみたいです。', 'sea', 2],
  ['りえ', 1992, 1, ['子育ての話', 'ごはん・お酒'], 1, ['平日の夜'], '', 'w4', 0],
  ['ちはる', 1987, 3, ['ゲーム', '音楽'], 0, ['週末の夜'], '通話は苦手なので、メッセージだけでお願いします。', 'dog', 3],
  ['かおり', 1981, 2, ['旅行', '雑談'], 1, ['平日の昼'], '温泉が好きで、年に2回ほど行きます。', null, 4],
  ['ともみ', 1984, 0, ['仕事の話', 'ごはん・お酒'], 1, ['平日の夜'], '在宅で仕事をしています。お昼休みに話せるとうれしいです。', null, 5],
  ['さちこ', 1980, 1, ['ごはん・お酒', '雑談'], 0, ['平日の夜'], '食べ歩きが好きです。', null, 6],
  ['えみ', 1986, 4, ['映画・本', '旅行'], 1, ['週末の昼'], '月に1回は美術館に行きます。', null, 6],
];
const M: P[] = [
  ['けんじ', 1984, 2, ['ごはん・お酒', '旅行'], 1, ['平日の夜'], '営業の仕事をしています。聞き役のほうが得意です。', 'm1', 0],
  ['たくや', 1981, 0, ['仕事の話', '映画・本'], 1, ['平日の夜', '週末の夜'], '本を読むのが好きで、月に5冊ほど読みます。', 'book', 0],
  ['ひろ', 1978, 4, ['音楽', 'ごはん・お酒'], 2, ['平日の夜'], '学生のころにバンドをしていました。', 'm2', 0],
  ['しんじ', 1986, 1, ['運動', '雑談'], 1, ['週末の昼'], '週末は自転車に乗っています。', 'hill', 1],
  ['だいすけ', 1983, 3, ['旅行', '雑談'], 1, ['平日の昼'], '在宅の日が多いので、お昼に話せる方がうれしいです。', null, 0],
];
/** 希望する連絡のペース。W と M の順 */
const WISH = { f: [0, 1, 0, 1, 0, 2, 1, 3, 2, 1, 3, 1], m: [1, 0, 1, 3, 0] };
/** みさきさんとだいすけさんの会話。古い分は、くり返しで入れる */
const LINES = [['おはようございます。今日は在宅です。', 'おはようございます。こちらは出勤です。電車が空いていました。'], ['お昼は何にしましたか？', '近くのお蕎麦屋さんに行きました。温かいのがおいしい季節ですね。'], ['いいですね。こちらは昨日の残りのカレーです。', '2日目のカレーは、いちばんおいしいと思います。'],
  ['下の子が、朝から靴下が片方ないと大さわぎでした。', 'うちも毎朝です。洗濯機の裏から3足分出てきたことがあります。'], ['週末はどこか行かれますか？', '天気がよければ、川沿いを少し歩くつもりです。'], ['梅が咲きはじめたと聞きました。', 'うちの近くも咲いています。毎年、いちばん早い木があるんです。'],
  ['旅行は最近行けていません。', '日帰りでも気分が変わりますよ。秋に行った秩父がよかったです。'], ['秩父、行ったことがないです。何がおすすめですか？', '駅前の温泉と、くるみのお蕎麦です。'], ['お昼、外に出られました。風が冷たかったです。', 'おつかれさまです。温かいものを飲んでくださいね。']] as const;

export interface Seeded { tokens: Record<'misaki' | 'kenji' | 's_basic' | 's_profile' | 's_privacy' | 's_age' | 's_status' | 's_wait', string>; match: string; match2: string; ids: Record<string, string> }
export async function seed(d: Deps, pics: Pics): Promise<Seeded> {
  const now = d.now(), ids: Record<string, string> = {};
  let no = 48210000;
  const add = async (key: string, g: 'f' | 'm' | null, p: P | null, age: 'none' | 'pending' | 'approved', admitted: boolean, daysAgo = 12) => {
    const id = randomId(), email = `${key}@example.com`; ids[key] = id; no += 137;
    await run(d, `INSERT INTO users (id,member_no,email_hash,email_enc,gender,birth_year,age_status,age_checked_day,queued_at,admitted_at,seen_day,created_at,privacy_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, String(no), await d.keys.hash('email', email), await d.keys.seal('email:' + id, email), g, p?.[1] ?? null, age, age === 'approved' ? jstDay(now - daysAgo * DAY) : null,
      g === 'm' && age === 'approved' ? now - daysAgo * DAY : null, admitted ? now - (daysAgo - 1) * DAY : null, jstDay(now - (p?.[8] ?? 0) * DAY), now - daysAgo * DAY, p && key !== 's_privacy' ? now : null);
    if (p) await run(d, 'INSERT INTO profiles (user_id,nickname,area,topics,style,times,about) VALUES (?,?,?,?,?,?,?)', id, p[0], AREAS[p[2]]!, JSON.stringify(p[3]), STYLES[p[4]]!, JSON.stringify(p[5]), p[6]);
    return id;
  };
  const photo = async (id: string, pic: string, status: string) => {
    const x = pics.people[pic]!, key = 'photo/' + randomId(), raw = unb64(x.clear);
    await d.files.put(key, await d.keys.sealBytes(key, raw));
    await run(d, 'INSERT INTO photos (user_id,clear_key,blur,bytes,level,status,created_at) VALUES (?,?,?,?,3,?,?)', id, key, x.blur, raw.length, status, now);
  };
  for (const [g, list] of [['f', W], ['m', M]] as const) for (const [i, p] of list.entries()) {
    const id = await add(i === 0 ? (g === 'f' ? 'misaki' : 'kenji') : `${g}${i}`, g, p, 'approved', g === 'm', 20 - i);
    if (p[7]) await photo(id, p[7], g === 'f' && i === 6 ? 'pending' : 'approved');
  }
  for (const g of ['f', 'm'] as const) for (const [i, w] of WISH[g].entries()) await run(d, 'UPDATE profiles SET wish=? WHERE user_id=?', WISHES[w]!, ids[i === 0 ? (g === 'f' ? 'misaki' : 'kenji') : `${g}${i}`]!);
  // 途中の段階の人
  await add('s_basic', null, null, 'none', false, 0);
  await add('s_profile', 'f', ['', 1989, 0, [], 0, [], '', null, 0], 'none', false, 0); await run(d, 'DELETE FROM profiles WHERE user_id=?', ids.s_profile!);
  await add('s_privacy', 'f', ['ともみ', 1986, 1, ['雑談'], 0, [], '', null, 0], 'none', false, 0);
  await add('s_age', 'f', ['さとみ', 1989, 2, ['雑談'], 0, [], '', null, 0], 'none', false, 0);
  for (const [k, g, n, y, h] of [['s_status', 'f', 'えり', 1991, 3], ['a2', 'm', 'だいき', 1980, 9]] as const) {
    await add(k, g, [n, y, 2, ['雑談'], 1, [], '', null, 0], 'pending', false, 1);
    const id = randomId(), key = 'age/' + id; await d.files.put(key, await d.keys.sealBytes(key, unb64(g === 'f' ? pics.idcardF : pics.idcard)));
    await run(d, 'INSERT INTO age_checks (id,user_id,doc_type,file_key,submitted_at) VALUES (?,?,?,?,?)', id, ids[k]!, g === 'f' ? '健康保険の資格確認書' : '運転免許証', key, now - h * 3600000);
  }
  await add('q1', 'm', ['まさと', 1982, 3, ['旅行'], 1, [], '', null, 0], 'approved', false, 5);
  await add('s_wait', 'm', ['こうた', 1987, 1, ['ゲーム'], 1, [], '', null, 0], 'approved', false, 4);
  await add('q3', 'm', ['りょう', 1975, 5, ['音楽'], 1, [], '', null, 0], 'approved', false, 3);
  await run(d, "UPDATE settings SET v='6' WHERE k='women_gate'");

  const doLike = async (a: string, b: string) => { const r = await like(d, (await userById(d, ids[a]!))!, (await visibleCard(d, ids[a]!, ids[b]!))!); return r.ok ? r.matchId : null; };
  await doLike('m1', 'misaki'); await doLike('m2', 'misaki'); await doLike('f1', 'kenji'); await doLike('f3', 'kenji');
  await doLike('kenji', 'misaki'); const match = (await doLike('misaki', 'kenji'))!;
  await doLike('m3', 'f2'); const m2 = (await doLike('f2', 'm3'))!;
  const back = d.now; let t = now - 26 * 3600000; d.now = () => t;
  for (const [who, text] of [['misaki', 'はじめまして。いいねをありがとうございます。'], ['misaki', 'プロフィールに旅行が好きとあったので、お話ししてみたいと思いました。最近どこか行かれましたか？']] as const) { await sendMessage(d, ids[who]!, match, text); t += 120000; }
  for (const [who, text] of [['m3', 'よかったら投資の勉強会に来ませんか'], ['f2', 'そういうお話は遠慮します'], ['m3', '一度だけでいいので。会場は新宿です']] as const) { await sendMessage(d, ids[who]!, m2, text); t += 300000; }
  d.now = back;
  // 連絡のペースの見本。数え方は公開版と同じで、週ごとの往復の数だけをここで決める。x で始まる人は、数を足すためだけにいて、画面には出ない
  for (const k of ['xf1', 'xf2', 'xf3', 'xm1', 'xm2', 'xm3']) await add(k, k[1] as 'f' | 'm', null, 'approved', k[1] === 'm', 40);
  for (const k of ['misaki', 'kenji', 'f1', 'f4', 'f7', 'm1', 'm2', 'm4', 'xf1', 'xf2', 'xf3', 'xm1', 'xm2', 'xm3']) await run(d, 'UPDATE users SET pace_ok=?, pace_at=? WHERE id=?', PACE_TERMS, now - 40 * DAY, ids[k]!);
  const wake = (t: number) => { const h = (t + 9 * 3600000) % DAY; return Math.round(t - h + 8 * 3600000 + (h * 14) / 24); }; // 夜中にならないよう、8時から22時に寄せる
  const weeks = async (me: string, you: string, counts: number[], waitDays: number, lines?: readonly (readonly [string, string])[]) => {
    const id = randomId(), [a, b] = [ids[me]!, ids[you]!].sort() as [string, string], first = weekStart(now) - (counts.length - 1) * 7 * DAY; let last = 0, n = 0;
    await run(d, 'INSERT INTO matches (id,a_id,b_id,created_at,last_at) VALUES (?,?,?,?,?)', id, a, b, now - 41 * DAY, now); const plain = await d.keys.seal('msg:' + id, 'こんにちは'), list = [];
    for (const [w, c] of counts.entries()) for (let i = 0; i < c; i++, n++) for (const mine of [0, 1]) {
      const t = wake(first + w * 7 * DAY + ((i + 0.3) / c) * 7 * DAY + mine * waitDays * DAY); if (t > now - 600000) continue;
      list.push(d.db.prepare('INSERT INTO messages (match_id,sender_id,body_enc,created_at) VALUES (?,?,?,?)').bind(id, ids[mine ? me : you]!, lines ? await d.keys.seal('msg:' + id, lines[n % lines.length]![mine]!) : plain, t)); last = Math.max(last, t);
    }
    await d.db.batch([...list, d.db.prepare('UPDATE matches SET last_at=?1, last_sender=?2, a_read_at=?1, b_read_at=?1 WHERE id=?3').bind(last, ids[you]!, id)]); return id;
  };
  const match2 = await weeks('misaki', 'm4', [7, 6, 9, 10, 9], 0.06, LINES);
  for (const x of ['xm1', 'xm2']) await weeks('misaki', x, [8, 9, 10, 11, 9], 0.1);
  for (const [who, g, counts, wait] of [['f1', 'm', [21, 22, 21, 23, 21], 0.05], ['f4', 'm', [8, 9, 8, 8, 7], 0.7], ['f7', 'm', [2, 1, 2, 2, 1], 2.4], ['m1', 'f', [10, 9, 10, 11, 9], 0.1], ['m2', 'f', [4, 3, 4, 4, 3], 1]] as const) for (const i of [1, 2, 3]) await weeks(who, `x${g}${i}`, [...counts], wait);
  for (let i = 0; i < 5; i++) await countPaces(d);
  // 統計の画面の見本。試作版だけの架空の数字
  const lastMonths = [1, 2].map((i) => { const x = new Date(now + 9 * 3600000); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() - i, 1)).toISOString().slice(0, 7); });
  for (const [i, v] of [{ talks: 42, empty: 6, replied: 24, n0: 17, n1: 13, n2: 6, d0: 9, d1: 12, d2: 11, d3: 4, len0: 12, len0r: 5, len1: 19, len1r: 15, len2: 5, len2r: 4, ask0: 15, ask0r: 7, ask1: 21, ask1r: 17, messages: 930, h0: 60, h1: 170, h2: 300, h3: 400 },
    { talks: 31, empty: 5, replied: 16, n0: 14, n1: 9, n2: 3, d0: 8, d1: 9, d2: 7, d3: 2, len0: 10, len0r: 4, len1: 13, len1r: 10, len2: 3, len2r: 2, ask0: 12, ask0r: 5, ask1: 14, ask1r: 11, messages: 610, h0: 45, h1: 110, h2: 195, h3: 260 }].entries()) for (const [k, n] of Object.entries(v)) await run(d, 'INSERT INTO talk_stats (month,k,n) VALUES (?,?,?)', lastMonths[i]!, k, n);
  // 通報と、入金待ちの申込み
  const rid = randomId(), target = (await userById(d, ids.m3!))!;
  await run(d, 'INSERT INTO reports (id,reporter_id,target_id,target_no,target_hash,category,detail_enc,evidence,created_at) VALUES (?,?,?,?,?,?,?,?,?)', rid, ids.f2!, target.id, target.member_no, target.email_hash, '勧誘・営業・投資の話',
    await d.keys.seal('report:' + rid, '断っても勧誘が続いて困っています。'), JSON.stringify(await evidence(d, ids.f2!, m2, 20)), now - 5 * 3600000);
  const taku = (await userById(d, ids.m1!))!; await run(d, 'INSERT INTO payments (id,user_id,member_no,provider,amount,requested_at,expires_at) VALUES (?,?,?,?,?,?,?)', randomId(), taku.id, taku.member_no, 'bank', d.config.price, now - DAY, now + 6 * DAY);
  const hiro = (await userById(d, ids.m2!))!, s = now - 24 * DAY; await run(d, "INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at,received_day,confirmed_at,period_start,period_end) VALUES (?,?,?,?,?,'confirmed',?,?,?,?,?,?)", randomId(), hiro.id, hiro.member_no, 'bank', d.config.price, s - DAY, s + 6 * DAY, jstDay(s), s, s, s + 30 * DAY); await run(d, 'UPDATE users SET paid_until=? WHERE id=?', s + 30 * DAY, hiro.id);

  const tokens = {} as Seeded['tokens'];
  for (const k of ['misaki', 'kenji', 's_basic', 's_profile', 's_privacy', 's_age', 's_status', 's_wait'] as const) tokens[k] = await startSession(d, ids[k]!);
  return { tokens, match, match2, ids };
}
void b64;
