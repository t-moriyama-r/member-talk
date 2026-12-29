import { DAY } from '../src/config.ts';
import { b64, randomId, unb64 } from '../src/crypto.ts';
import type { Deps } from '../src/deps.ts';
import { like, run, sendMessage, startSession, userById, visibleCard } from '../src/store.ts';
import { jstDay } from '../src/util.ts';

// 架空の人物だけを入れる。demo/ の外からは読み込まない(scripts/check-release.mjs が確かめる)。
export interface Pic { clear: string; blur: string }
export interface Pics { people: Record<string, Pic>; idcard: string; sample: string; idcardF: string; sampleF: string }
type P = [nick: string, year: number, area: number, topics: string[], style: number, times: string[], about: string, pic: string | null, ago: number];
import { AREAS, STYLES } from '../src/config.ts';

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
];
const M: P[] = [
  ['けんじ', 1984, 2, ['ごはん・お酒', '旅行'], 1, ['平日の夜'], '営業の仕事をしています。聞き役のほうが得意です。', 'm1', 0],
  ['たくや', 1981, 0, ['仕事の話', '映画・本'], 1, ['平日の夜', '週末の夜'], '本を読むのが好きで、月に5冊ほど読みます。', 'book', 0],
  ['ひろ', 1978, 4, ['音楽', 'ごはん・お酒'], 2, ['平日の夜'], '学生のころにバンドをしていました。', 'm2', 0],
  ['しんじ', 1986, 1, ['運動', '雑談'], 1, ['週末の昼'], '週末は自転車に乗っています。', 'hill', 1],
];

export interface Seeded { tokens: Record<'misaki' | 'kenji' | 's_basic' | 's_profile' | 's_age' | 's_status' | 's_wait', string>; match: string; ids: Record<string, string> }
export async function seed(d: Deps, pics: Pics): Promise<Seeded> {
  const now = d.now(), ids: Record<string, string> = {};
  let no = 48210000;
  const add = async (key: string, g: 'f' | 'm' | null, p: P | null, age: 'none' | 'pending' | 'approved', admitted: boolean, daysAgo = 12) => {
    const id = randomId(), email = `${key}@example.com`; ids[key] = id; no += 137;
    await run(d, `INSERT INTO users (id,member_no,email_hash,email_enc,gender,birth_year,age_status,age_checked_day,queued_at,admitted_at,seen_day,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, String(no), await d.keys.hash('email', email), await d.keys.seal('email:' + id, email), g, p?.[1] ?? null, age, age === 'approved' ? jstDay(now - daysAgo * DAY) : null,
      g === 'm' && age === 'approved' ? now - daysAgo * DAY : null, admitted ? now - (daysAgo - 1) * DAY : null, jstDay(now - (p?.[8] ?? 0) * DAY), now - daysAgo * DAY);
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
  // 途中の段階の人
  await add('s_basic', null, null, 'none', false, 0);
  await add('s_profile', 'f', ['', 1989, 0, [], 0, [], '', null, 0], 'none', false, 0); await run(d, 'DELETE FROM profiles WHERE user_id=?', ids.s_profile!);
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
  // 通報と、入金待ちの申込み
  const rid = randomId(), target = (await userById(d, ids.m3!))!;
  await run(d, 'INSERT INTO reports (id,reporter_id,target_id,target_no,target_hash,category,detail_enc,evidence_enc,created_at) VALUES (?,?,?,?,?,?,?,?,?)', rid, ids.f2!, target.id, target.member_no, target.email_hash, '勧誘・営業・投資の話',
    await d.keys.seal('report:' + rid, '断っても勧誘が続いて困っています。'), await d.keys.seal('evidence:' + rid, JSON.stringify([{ by: '相手', at: now - 90000000, text: 'よかったら投資の勉強会に来ませんか' }, { by: '通報した人', at: now - 89700000, text: 'そういうお話は遠慮します' }, { by: '相手', at: now - 89400000, text: '一度だけでいいので。会場は新宿です' }])), now - 5 * 3600000);
  const taku = (await userById(d, ids.m1!))!; await run(d, 'INSERT INTO payments (id,user_id,member_no,provider,amount,requested_at,expires_at) VALUES (?,?,?,?,?,?,?)', randomId(), taku.id, taku.member_no, 'bank', d.config.price, now - DAY, now + 6 * DAY);
  const hiro = (await userById(d, ids.m2!))!, s = now - 24 * DAY; await run(d, "INSERT INTO payments (id,user_id,member_no,provider,amount,status,requested_at,expires_at,received_day,confirmed_at,period_start,period_end) VALUES (?,?,?,?,?,'confirmed',?,?,?,?,?,?)", randomId(), hiro.id, hiro.member_no, 'bank', d.config.price, s - DAY, s + 6 * DAY, jstDay(s), s, s, s + 30 * DAY); await run(d, 'UPDATE users SET paid_until=? WHERE id=?', s + 30 * DAY, hiro.id);

  const tokens = {} as Seeded['tokens'];
  for (const k of ['misaki', 'kenji', 's_basic', 's_profile', 's_age', 's_status', 's_wait'] as const) tokens[k] = await startSession(d, ids[k]!);
  return { tokens, match, ids };
}
void b64;
