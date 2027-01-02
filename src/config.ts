// 名前や振込先など、公開前に決める値はここと環境変数にまとめる。
export interface Config {
  serviceName: string;      // 仮称
  tabTitle: string;         // ブラウザのタブと履歴に出る文字。用途が分からない言葉にする
  mailFromName: string;     // メールの差出人名
  price: number;
  periodDays: number;
  bank: { name: string; branch: string; type: string; number: string; holder: string };
  operator: { name: string; address: string; tel: string; mail: string };
  /** ログイン画面で、人の操作かを確かめる部品(Turnstile)の公開の鍵。空なら出さない(公開版では必須) */
  turnstileSiteKey: string;
  /** 会話を残して使う目的。会員に見せる文で書く。空の間は同意の画面を出さず、会話は7日を超えて残さない。
   *  使い方や使うもの(views/ui.tsx の TalkUse)を変えるときも、ここの文を変える。変えると、前の同意は効かなくなる */
  talkUse: string;
  /** 公開前に済ませること。済んだ日を YYYY-MM-DD で入れる */
  done: { legalReview: string; policeFiling: string; telecomFiling: string };
}

export const defaultConfig: Config = {
  serviceName: 'ひといき',
  tabTitle: 'マイページ',
  mailFromName: 'sandbox',
  price: 10000,
  periodDays: 30,
  bank: { name: 'PayPay銀行', branch: '(開設後に入れる)', type: '普通', number: '(開設後に入れる)', holder: 'sandbox (代表者名)' },
  operator: { name: '(公開前に入れる)', address: '(公開前に入れる)', tel: '(公開前に入れる)', mail: '(公開前に入れる)' },
  turnstileSiteKey: '',
  talkUse: 'サービスの改善と、利用の統計',
  done: { legalReview: '', policeFiling: '', telecomFiling: '' },
};

export const DAY = 86400000;
export const LIMITS = {
  likesPerDay: { m: 10, f: 50 },
  messageLength: 1000,
  messagesPerPage: 30,  // 一度に開く数。暗号を解く時間を抑える
  ageImageHours: 72,
  paymentWaitDays: 7,
  recheckDays: 30,       // 書類の出し直しで使えなかった日数を、期間に足す上限(仮)
  ledgerDays: 8 * 365,   // 支払いの記録を残す日数。帳簿の保存は、申告の期限の翌日から最長7年
  refundFormDays: 30,    // 返金先を書く画面を開ける日数(仮)
  refundKeepDays: 60,    // 返金先を受け取ってから、返金が済まなくても消すまでの日数(仮)
  reportHours: 24,
  evidenceDays: 90,
  openReportDays: 180,
  endedTalkDays: 7,
  keptTalkDays: 365,     // 二人とも同意した会話を残す日数(仮)。会話が終わってから数える
  talksPerRun: 5,        // 1回の定期処理で数える会話の数(仮)
  statsMinTalks: 20,     // メッセージのあった会話がこれより少ない月は、管理画面に出さない(仮)
  statsMinPart: 5,       // 割合の元になる会話がこれより少ないときも出さない(仮)
  statsWaitDays: 10,     // 月が終わってから出すまでの日数。通報に備える7日と、数える時間(仮)
  paceWeeks: 4,          // 連絡のペースを数える期間(仮)
  paceWaitDays: 14,      // 同意してから目安を出すまでの日数(仮)
  paceMinTalks: 3,       // 目安を出すのに要る会話の数(仮)
  paceMinTrips: 5,       // 1件の会話に要る往復の数(仮)
  paceTalks: 30,         // 1人について読む会話の数。最近やり取りした順(仮)
  paceMessages: 1000,    // 目安の計算で、1件の会話から読むメッセージの数。新しいほうから(仮)
  paceOwnMessages: 10_000, // 本人が開く記録で、1件の会話から読む数。4週間で1日350通ほど(仮)
  pacesPerRun: 5,        // 1回の定期処理で計算し直す人数(仮)。1日に720人まで進む
  ownerNoticeMinutes: 10, // 通報の知らせを続けて送る間隔(仮)
  ownerReportsPerDay: { urgent: 5, other: 3 }, // 1日に送る、通報の知らせの数。急ぐもの(18歳未満など)は別に数える。超えた分は、まとめの知らせに入る(仮)
  ownerDigestHours: [9, 18], // 書類や入金の知らせをまとめて送る時刻(日本時間、仮)
  // メールは1日100通までの無料枠を、用途ごとに分けて使う(仮)。残りの14通は運営への知らせに使う。会員のログインの分は、ほかの用途に使わせない
  mailsPerDay: 86,
  mailsForMembers: 50,   // 会員の確認コードのためにとっておく数
  againPerDay: 20,       // そのうち、初めて見る端末から、その日の2通目以降を頼まれた分
  againPerMember: 5,     // そのうち、1人あてに送る分
  netsPerDay: 3,         // 会員の枠を使える、1人あたりの回線の数
  newCodesPerDay: 30,    // 新しく登録する人への確認コード
  newCodesKept: 10,      // お知らせが多い日でも、新しく登録する人のために残す数
  newsPerDay: 15,        // 新着のお知らせ
  // 会員1人が1日に使えるデータベースの行数(仮)。全体の枠を1人で使い切れないようにする
  memberRowsPerDay: { read: 150_000, written: 3_000 },
  banDays: 365,
  sessionDays: 14,
  codeMinutes: 10,
  hiddenContacts: 10,
  menPerWoman: 0.5,     // 案内する男性は、女性の人数の半分まで(戦略書の仮の数字)
  pageSize: 12,
  ageImageBytes: 600_000,
  clearPhotoBytes: 200_000,
  blurPhotoBytes: 8_000,
  // KVの無料枠は1GB。合計が800MBになったら新しい写真を止める(請求は出さない)
  photoTotalBytes: 800_000_000,
  // 無料枠のCPUは1回10ミリ秒まで。定期処理は少しずつ、こまめに動かす
  mailsPerRun: 10,
  admitPerRun: 20,
  reportEvidence: [20, 200], // 通報に添える件数。大量に送りつけられても、前の会話まで届くように選べる
  reportAround: 50,      // 選んだメッセージの前後に添える件数
} as const;

export const AREAS = ['都心(千代田・中央・港)', '23区 東部', '23区 西部', '23区 南部', '23区 北部', '多摩 東部', '多摩 西部'] as const;
export const TOPICS = ['雑談', 'ごはん・お酒', '映画・本', '音楽', '旅行', '運動', 'ゲーム', '仕事の話', '子育ての話', '夫婦の悩み'] as const;
export const STYLES = ['メッセージだけがいい', 'まずはメッセージから', 'お茶や食事もしてみたい'] as const;
/** 希望する連絡のペース。本人が選ぶ。最後の1つは、選んでいない人にも使う */
export const WISHES = ['毎日少しずつ', '2〜3日に1回', '週に1回くらい', '決めていない'] as const;
export const NO_WISH = WISHES[3];
/** 連絡のペースの目安。並び順が paces の番号になる */
export const PACE_TALK = ['1日に3往復以上', '1日に1〜2往復', '2〜3日に1往復', '週に1往復くらい'] as const;
export const PACE_REPLY = ['その日のうち', '次の日まで', '2〜3日', 'ゆっくり(4日以上)'] as const;
/** 連絡のペースの同意の文(views/ui.tsx の PaceUse と PaceTerms)の番号。文の中身を変えたら1つ上げる。上げると、前の同意は効かなくなる */
export const PACE_TERMS = 1;
export const TIMES = ['平日の昼', '平日の夜', '週末の昼', '週末の夜'] as const;
export const DOC_TYPES = ['運転免許証', 'マイナンバーカード(表面)', 'パスポート', '在留カード', '健康保険の資格確認書'] as const;
/** 性別が書かれている書類。女性は無料なので、女性として登録する人だけ、この中から出してもらう */
export const GENDER_DOC_TYPES = ['マイナンバーカード(表面)', '健康保険の資格確認書', 'パスポート', '在留カード'] as const;
export const docTypesFor = (gender: 'f' | 'm' | null): readonly string[] => (gender === 'f' ? GENDER_DOC_TYPES : DOC_TYPES);
export const AGE_REJECT = ['画像が読み取れません', '生年月日が写っていません', '書類の名前か発行元が写っていません', '氏名・住所・顔・番号が隠れていません', '性別が写っていません', '書類の性別が、登録した性別と違います', '生まれた年が、登録した年と違います'] as const;
/** あとから変えられない項目の違い。退会してから登録し直してもらう */
export const FIXED_MISMATCH: readonly string[] = [AGE_REJECT[5], AGE_REJECT[6]];
export const REPORT_CATEGORIES = [
  '18歳未満と思われる', '勧誘・営業・投資の話', 'お金のやり取りを求められた', '性別や年齢、既婚かどうかが違う',
  'しつこい・こわい・失礼', '写真やプロフィールの内容が不適切', 'その他',
] as const;
