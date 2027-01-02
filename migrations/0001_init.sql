-- 時刻はすべてUTCのミリ秒。日付(day)は日本時間の YYYY-MM-DD。
-- 氏名・住所・電話番号・身分証の番号・生年月日(月日)・IPアドレスは、どの表にも持たない。

CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,                 -- 推測できない乱数
  member_no TEXT NOT NULL UNIQUE,      -- 振込の依頼人名に使う会員番号
  email_hash TEXT NOT NULL UNIQUE,     -- 照合用(鍵つきハッシュ)
  email_enc TEXT NOT NULL,             -- 送信用(暗号化)
  gender TEXT CHECK (gender IN ('f','m')),
  birth_year INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','left')), -- left: 退会した人。会話の行が残る間だけ、番号だけを残す
  age_status TEXT NOT NULL DEFAULT 'none' CHECK (age_status IN ('none','pending','approved','rejected')),
  age_checked_day TEXT,
  queued_at INTEGER,                   -- 男性が順番待ちに入った時刻
  admitted_at INTEGER,                 -- 男性を案内した時刻
  paid_until INTEGER,
  suspended_at INTEGER,                -- 利用を止めた時刻か、書類の出し直しを頼んだ時刻。違反がなかったとき、使えなかった日数を期間に足す
  money_op TEXT NOT NULL DEFAULT '',   -- 最後に行った、お金か状態の操作の印。同時に動いた操作を見つけるために使う
  hidden INTEGER NOT NULL DEFAULT 0,   -- 1: いいねした相手とマッチした相手にだけ表示
  notify INTEGER NOT NULL DEFAULT 1,
  notified_day TEXT,
  seen_day TEXT,                       -- 最終ログインは日付だけ
  likes_seen_at INTEGER NOT NULL DEFAULT 0,
  terms_at INTEGER,
  privacy_at INTEGER,                  -- 公開範囲を決めた時刻。決めるまで、ほかの会員に見えない
  talk_ok TEXT,                        -- 会話を残して使うことに、別に同意したときの「使う目的」。目的が変わったら、同意していないものとして扱う。取り消すと NULL
  pace_ok INTEGER,                     -- 連絡のペースを数えて、ほかの会員に見せることに、別に同意したときの文の番号(config.ts の PACE_TERMS)。番号が変わったら、同意していないものとして扱う
  pace_at INTEGER,                     -- その同意の時刻。これより前のメッセージは数えない
  left_at INTEGER,
  left_hash TEXT,                      -- 退会した人の照合用の値。通報に備えて7日だけ残す
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS users_search ON users (gender, status, age_status, seen_day DESC, id);
CREATE INDEX IF NOT EXISTS users_left_hash ON users (left_hash) WHERE left_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  area TEXT NOT NULL,
  topics TEXT NOT NULL DEFAULT '[]',
  style TEXT NOT NULL,
  times TEXT NOT NULL DEFAULT '[]',
  about TEXT NOT NULL DEFAULT '',
  wish TEXT NOT NULL DEFAULT '決めていない' -- 希望する連絡のペース。本人が選ぶ
);

CREATE TABLE IF NOT EXISTS age_checks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  file_key TEXT,                       -- 審査が終わると NULL
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  reason TEXT,
  submitted_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS age_open ON age_checks (status, submitted_at);
CREATE UNIQUE INDEX IF NOT EXISTS age_one_open ON age_checks (user_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS photos (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  clear_key TEXT NOT NULL,             -- はっきりした写真(KV、暗号化)
  blur TEXT NOT NULL,                  -- ぼかした小さな写真。一覧の画面に埋め込み、通信を増やさない
  bytes INTEGER NOT NULL,
  level INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at INTEGER NOT NULL
);
-- 画像を置く前に書き、表に登録できたら消す。残っていれば、途中で失敗した画像として消す
CREATE TABLE IF NOT EXISTS file_drafts (k TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS photo_grants (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS login_codes (
  ticket_hash TEXT PRIMARY KEY,        -- コードを頼んだ画面の印。画面ごとに別のコードを持つ
  email_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_codes_email ON login_codes (email_hash);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS likes (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS likes_to ON likes (to_id, created_at);
CREATE TABLE IF NOT EXISTS passes (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (from_id, to_id)
);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  a_read_at INTEGER NOT NULL DEFAULT 0,
  b_read_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER,                    -- 終わった会話の印(論理削除)。画面からはすぐ消える。行は、通報に備えて7日、二人とも同意していればもっと長く残る
  created_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  last_sender TEXT,                    -- 未読の判定用。メッセージの表を読まずに済む
  counted TEXT,                        -- 統計に数え終えた印。本文が壊れた会話には 'skip' を入れる
  no_use INTEGER NOT NULL DEFAULT 0,   -- データとして使わず、7日で消す会話。通報かブロックがあったとき、どちらかが18歳未満か強制退会だったとき、本文が壊れているとき
  CHECK (a_id < b_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS matches_pair ON matches (a_id, b_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS matches_a ON matches (a_id);
CREATE INDEX IF NOT EXISTS matches_b ON matches (b_id);
CREATE INDEX IF NOT EXISTS matches_uncounted ON matches (ended_at) WHERE ended_at IS NOT NULL AND counted IS NULL;
-- 二人とも同意した会話を数えた、月ごとの合計。だれの会話かを示すものは持たない
CREATE TABLE IF NOT EXISTS talk_stats (month TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (month, k));
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,             -- 会話と一緒に消えるので、外部キーは付けない(会員を消すたびに、この表を端から読むことになる)
  body_enc TEXT NOT NULL,              -- 本文は暗号化。管理画面に読む機能はない
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_match ON messages (match_id, seq);
-- 連絡のペースは、この索引だけを読んで数える。本文のある行を開かずに済む
CREATE INDEX IF NOT EXISTS messages_time ON messages (match_id, created_at, sender_id);
-- 会話を終えた二人の組。いいねし直しても、ブロックを取り消しても残し、連絡のペースの目安を出さないために使う。会話の行は消える時期が同意で変わるので、行の有無では決めない
CREATE TABLE IF NOT EXISTS parted (
  a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  no_use INTEGER NOT NULL DEFAULT 0,   -- 1: 通報かブロックがあった。同じ二人がまたマッチしたときの会話にも引き継ぐ
  PRIMARY KEY (a_id, b_id)
);
CREATE INDEX IF NOT EXISTS parted_b ON parted (b_id);
-- 連絡のペースの目安。会員ごとに持つのは、4段階の番号2つと、計算した週の月曜だけ。会話が足りない人は NULL
CREATE TABLE IF NOT EXISTS paces (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  talk INTEGER, reply INTEGER, day TEXT NOT NULL
);

-- 相手はアドレスの照合用の値で持つ。相手が退会して登録し直しても、ブロックが続く
CREATE TABLE IF NOT EXISTS blocks (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_hash TEXT NOT NULL,
  to_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- ブロックしたときの登録。通報に使う
  label TEXT NOT NULL,                 -- ブロックしたときのニックネーム。登録し直しても変えない(登録し直したことが分からないように)
  at INTEGER NOT NULL,
  UNIQUE (from_id, to_hash)
);
CREATE INDEX IF NOT EXISTS blocks_to ON blocks (to_hash);
CREATE TABLE IF NOT EXISTS hidden_contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_hash TEXT NOT NULL,
  hint TEXT NOT NULL,                  -- 例 a***@g***
  UNIQUE (user_id, email_hash)
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_no TEXT NOT NULL,
  match_id TEXT,                       -- 会話を添えたときの会話。残して使う会話からは外す
  target_hash TEXT,                    -- 退会しても再登録を止められるように。解決から90日で行ごと消す
  category TEXT NOT NULL,
  detail_enc TEXT,
  evidence TEXT,                       -- 通報した人が添えると選んだ会話だけ。本文は暗号化したまま写す
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  action TEXT,
  told INTEGER NOT NULL DEFAULT 0,     -- 1: 運営にメールで知らせた
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS reports_open ON reports (status, created_at);
CREATE TABLE IF NOT EXISTS banned (email_hash TEXT PRIMARY KEY, until INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,  -- 退会後は番号と金額だけが残る
  member_no TEXT NOT NULL,
  provider TEXT NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','confirmed','expired','cancelled','refunding','refunded')),
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  received_day TEXT,
  confirmed_at INTEGER,
  period_start INTEGER,
  period_end INTEGER,
  reminded INTEGER NOT NULL DEFAULT 0, -- 0:なし 1:7日前 2:当日
  refunded_at INTEGER,
  refund_amount INTEGER
);
CREATE INDEX IF NOT EXISTS payments_status ON payments (status, requested_at);
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_open ON payments (user_id) WHERE status = 'waiting';

-- 申込みと合わない入金。名義と金額が合わないもの、払いすぎ、足りないもの。依頼人の名前は書かない
CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL, amount INTEGER NOT NULL,
  member_no TEXT,                      -- だれの入金かが分かったら入れる
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','used','refunded')),
  payment_id TEXT, refund_amount INTEGER, created_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS receipts_day ON receipts (day, amount);
-- 返金。口座は、返金が済んだら消す。id は推測できない乱数で、口座を書く画面の番地に使う(その画面から中身は読めない)
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  payment_id TEXT, receipt_id TEXT,    -- どちらか1つ
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  member_no TEXT,
  amount INTEGER NOT NULL,
  bank_enc TEXT,
  created_at INTEGER NOT NULL, sent_at INTEGER, done_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS refunds_payment ON refunds (payment_id) WHERE done_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS refunds_receipt ON refunds (receipt_id) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS refunds_user ON refunds (user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, at INTEGER NOT NULL
);

INSERT OR IGNORE INTO settings (k, v) VALUES
  ('signups_open','1'), ('messaging_open','1'), ('women_gate','50'), ('show_counts','0'), ('counts','');

-- 1日の読み書きの行数。費用がふくらむ前に、アプリの側で止めるために数える
CREATE TABLE IF NOT EXISTS usage (
  day TEXT PRIMARY KEY, read INTEGER NOT NULL DEFAULT 0, written INTEGER NOT NULL DEFAULT 0,
  f_read INTEGER NOT NULL DEFAULT 0, f_put INTEGER NOT NULL DEFAULT 0, f_del INTEGER NOT NULL DEFAULT 0, -- 画像の置き場所を使った回数
  alerted INTEGER NOT NULL DEFAULT 0, f_alerted INTEGER NOT NULL DEFAULT 0
);
-- 会員ごとの1日の使用量。たくさん使った人の分だけ書く
CREATE TABLE IF NOT EXISTS member_usage (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, read INTEGER NOT NULL, written INTEGER NOT NULL, PRIMARY KEY (user_id, day));
-- 1日に送ったメールの数。用途ごとに数える
CREATE TABLE IF NOT EXISTS mail_days (day TEXT PRIMARY KEY, member INTEGER NOT NULL DEFAULT 0, again INTEGER NOT NULL DEFAULT 0, fresh INTEGER NOT NULL DEFAULT 0, news INTEGER NOT NULL DEFAULT 0, other INTEGER NOT NULL DEFAULT 0, owner INTEGER NOT NULL DEFAULT 0, urgent INTEGER NOT NULL DEFAULT 0, usage INTEGER NOT NULL DEFAULT 0);
-- 枠が足りないか、送るのに失敗したお知らせ。次の定期処理で送り直し、3日で消す
CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, subject TEXT NOT NULL, body_enc TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, at INTEGER NOT NULL);

-- 会員や終わった会話を消すとき、表を端から読まないための索引
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_end ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS rate_end ON rate_limits (expires_at);
CREATE INDEX IF NOT EXISTS age_user ON age_checks (user_id);
CREATE INDEX IF NOT EXISTS grants_viewer ON photo_grants (viewer_id);
CREATE INDEX IF NOT EXISTS passes_to ON passes (to_id);
CREATE INDEX IF NOT EXISTS blocks_to_id ON blocks (to_id);
CREATE INDEX IF NOT EXISTS reports_from ON reports (reporter_id);
CREATE INDEX IF NOT EXISTS reports_target ON reports (target_id);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id);
CREATE INDEX IF NOT EXISTS reports_match ON reports (match_id);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log (at);
CREATE INDEX IF NOT EXISTS outbox_user ON outbox (user_id);
CREATE INDEX IF NOT EXISTS matches_ended ON matches (ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_left ON users (left_at) WHERE left_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_paid ON users (paid_until) WHERE paid_until IS NOT NULL;
