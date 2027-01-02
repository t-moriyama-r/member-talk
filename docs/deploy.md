# 公開までの手順

まだ何も公開していません。契約もしていません。★は運営者が行うものです。サービス名「ひといき」は仮で、警察へ届け出る前に決めれば間に合います。

| 順 | すること | 費用 | 先に要るもの |
|---|---|---|---|
| 1 | ★[Cloudflare](https://www.cloudflare.com/)のアカウントを作る | 0円 | なし |
| 2 | ★ドメインを買う | `.com` は年11.17ドル(12/29に確認) | 1 |
| 3 | ★メール送信会社に、使えるかを問い合わせる | 0円 | なし |
| 4 | ★サービス名を最終決定する | 0円 | なし |
| 5 | 「準備中」のまま配置する。ドメインなしでも、運営者だけで試せる | 0円 | 1 |
| 6 | ★PayPay銀行の口座を開く | 口座開設の条件で確かめる | なし |
| 7 | ★警察署へ届け出る | 手数料0円、証明書700円 | 2、4 |
| 8 | ★総務省の総合通信局へ届け出る | 証明書300円と郵送代。手数料の記載は見つからなかった | なし |
| 9 | ★規約などを専門家に確認してもらう | 依頼先による | なし |
| 10 | 値をすべて入れ、本物の環境で確かめる | 0円 | 3から9まで |
| 11 | ★このリポジトリを非公開に戻すかを決める | 0円 | 10 |
| 12 | ★公開する | 0円から | 11 |

## 2と4. ドメインと名前

- 警察への届出書に、サービスの呼び名とサイトのURLを書きます。
- ドメインは、サービス名と関係のない、用途の分からない名前にします。名前を変えても、そのまま使えます。
- ドメインはいまは作りません。警察への届出と公開の前に要るので、そのときに決めます。
- サービス名は `CONFIG_JSON` の `serviceName` の1か所で変えられます。
- 名前を最終決定するときに、商標を弁理士などに確かめます。
- Cloudflareのドメインは、[登録元の価格のまま](https://www.cloudflare.com/application-services/solutions/low-cost-domain-names/)売られています。[自動更新は最初から有効](https://developers.cloudflare.com/registrar/get-started/register-domain/)なので、要らなければ切ります。
- 登録者の住所や電話番号は、ドメインの管理元が認める範囲で伏せられます。

## 3. メール送信会社

- 第一候補は[Resend](https://resend.com/pricing)です。無料で[1日100通、月3,000通](https://resend.com/docs/knowledge-base/account-quotas-and-limits)まで送れます。
- [禁止事項](https://resend.com/legal/acceptable-use)に出会い系の名指しはありません。ただし、「高リスク」と判断した業種を断れると書かれています。登録の前に、既婚者向けであることを伝えて確かめます。問い合わせ文の下書きは、このリポジトリの外に置いています。
- 断られたときの候補は[Cloudflare Email Service](https://developers.cloudflare.com/email-service/platform/pricing/)です。会員に送るには月5ドルの有料プランが要ります。月3,000通までは追加の費用がかかりません。超えた分は1,000通ごとに0.35ドルです。
- 会社を替えるときは、`src/platform.ts` の送信の部分だけを書き換えます。

## 5. 「準備中」のまま配置する

値が1つでも足りないか、`OPEN` が `1` でないうちは、運営者以外には「準備中です。」とだけ表示します。足りないものは、管理画面の「やること」に出ます。

1. D1とKVを作り、`wrangler.jsonc` の `TODO` を置き換える
2. `npx wrangler d1 migrations apply DB --remote`
3. 秘密の値を `npx wrangler secret put 名前` で入れる(下の表)
4. `npm run build:client`、`npm test`、`npm run check:release` の順に通してから、`npx wrangler deploy`

| 値 | 中身 |
|---|---|
| `APP_SECRET` | 32文字以上の乱数。なくすとメールアドレスとメッセージを開けなくなる |
| `RESEND_API_KEY`、`MAIL_FROM` | メール送信の鍵と差出人のアドレス |
| `ALERT_MAIL` | 運営への知らせ(通報、書類、入金、使用量)を受け取るアドレス |
| `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD` | 管理画面の入口。`ACCESS_AUD` はカンマで2つまで並べられる |
| `TURNSTILE_SECRET` | ログイン画面のいたずら対策の鍵 |
| `CONFIG_JSON` | `config.example.json` を写して埋めたもの。口座名義に、かっこは使えない(未記入とみなすため) |

### Cloudflareの画面で設定するもの

| 設定 | 内容 |
|---|---|
| Access(サイト全体) | 準備中だけ使う。運営者のアドレスに絞ると、会員の画面も運営者だけが試せる |
| Access(`/admin`) | 公開後も残す。運営者のアドレスに絞り、二段階認証を必須にする |
| Turnstile | 種類は「管理対象」。[無料で、回数の上限はない](https://developers.cloudflare.com/turnstile/plans/) |
| WAFのカスタムルール(無料は5つまで) | 日本以外からのアクセスを止める |
| レート制限(無料は1つ、10秒単位、IPごと) | すべてのパスを対象に、10秒で100回を目安にする。アプリの側で断っても、その呼び出しは[1日10万回の無料枠](https://developers.cloudflare.com/workers/platform/limits/)に数えられるため、手前で止める。`/login` は、アプリの回数の上限とTurnstileでも守る |
| DDoS対策 | 標準で有効 |
| 通知 | 使用量の知らせを有効にする |

Accessは無料プランでも、登録のときに[支払い方法の入力が要ります](https://developers.cloudflare.com/cloudflare-one/setup/)。請求はされないと書かれています。

### ドメインを買う前に、運営者だけで試すとき

Cloudflareのアカウントがあれば、Cloudflareが用意する `workers.dev` の番地で試せます。会員は入れず、`OPEN` も入れません。

1. `wrangler.jsonc` の `workers_dev` を `true` に変える(試すあいだだけ)
2. 試し用のD1とKVを、公開用とは別に作って配置する
3. Workerの設定で、`workers.dev` の番地に[Accessを付ける](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)。運営者のアドレスだけを通す
4. Turnstileに、`workers.dev` の番地を登録する
5. メールは、Resendの試し用の差出人(`resend.dev`)を使う。[自分のアドレスにだけ送れる](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)
6. 「10. 本物の環境で確かめること」を試す
7. 終わったら `workers_dev` を `false` に戻し、試し用のD1とKVを消す

自分のドメインに付けたWAFのルールは、`workers.dev` の番地には効きません。Accessを外さないでください。

## 7. 警察への届出

届出書の下書きは、このリポジトリには入れません。公開より前に済ませます。

出会い系サイト規制法の「インターネット異性紹介事業」の届出です。

- **期限:** [事業を始める前日まで](https://www.keishicho.metro.tokyo.lg.jp/tetsuzuki/other/internet_iseisyokai/steps.html)。手数料は不要。
- **出す先:** 事務所の所在地を受け持つ警察署の少年係。公安委員会あてに届く。
- **[個人の書類](https://www.keishicho.metro.tokyo.lg.jp/tetsuzuki/other/internet_iseisyokai/kaishi.html):** 事業開始届出書、本籍の入った住民票の写し、身分証明書(本籍地の市区町村が出すもの)、URLを使う権限を示す資料、誓約書。
- **年齢確認の書き方:** 施行規則では、生年月日、書類の名前、発行元の3つが写った[画像を受け取る方法](https://www.police.pref.osaka.lg.jp/tetsuduki/kyoninka/2/4964.html)が認められています。このアプリはこの3つを見て確かめます。氏名と顔を隠すことの明記は見つからなかったので、窓口で確かめます。
- **変わったとき:** 届け出た内容の変更は、14日以内に届け出ます。

「18歳未満は利用できません」の表示も義務です。最初の画面と、規約などの各ページの下に入れてあります。サービスを宣伝するメールを送るときは、[件名にも「18禁」などが要ります](https://www.npa.go.jp/laws/notification/R8_deaikeikaishaku.pdf)。このアプリは宣伝のメールを送りません。

## 8. 総務省への届出

電気通信事業の届出です。総務省の資料は、[マッチングサイト・アプリを「登録又は届出が必要」](https://www.soumu.go.jp/main_content/000477428.pdf)としています。

- **期限:** [事業を始める前](https://www.soumu.go.jp/menu_seisaku/ictseisaku/denkitsushin_suishin/tetsuzuki/kokunaihoujin.html)。
- **出す先:** 住所を受け持つ総合通信局(東京は関東総合通信局)。e-Govでも出せる。
- **個人の書類:** 届出書(様式第8)、ネットワーク構成図(様式第3)、提供する役務の書類(様式第4)、住民票の写し(原本)。

## 9. 専門家に確かめてもらうこと

規約、プライバシーポリシー、特定商取引法の表示、同意の文の全体を見てもらいます。連絡のペースについては、次の4つも確かめます。

- メッセージの日時と件数を数えて見せることに、一人の同意で足りるか、二人とも要るか(いまは厳しいほうに合わせ、二人とも)
- 「自分も見せている人だけが見られる」仕組みで、同意が任意と言えるか
- 4段階に直した目安も、通信の秘密として扱うのか
- 目安が出る会員が少ない時期に「ペースが分かる」と案内すると、誤解を招く表示にならないか

## 10. 本物の環境で確かめること

- Turnstileが表示され、コードが届く(手元では、断る動きまで確かめた)
- 1回の計算時間が10ミリ秒に収まる。超えるときは有料プランにする
- 管理画面に、運営者以外が入れない
- 月曜の計算(連絡のペース)で読む行の数が、1日の枠に収まる
- 登録から退会まで通して動く。終わったら試しの会員を消す

## 有料プラン(月5ドル)にするとき

- [上限設定](https://developers.cloudflare.com/billing/manage/spend-management/)が対象にするのはWorkersとDurable Objectsだけです。KVとR2は対象外と書かれていて、D1も含まれません。止まるまでに時間差もあります。D1とKVは、アプリの側の上限で止めます。
- `wrangler.jsonc` の `limits` の行を有効にし、1回あたりの計算時間を抑えます。
- 料金ページには「Workerに届いたリクエストだけが、上限と請求の対象になる」とあります。WAFなどで手前で止めた分は、対象外と読めます。ただし、WAFを名指しした説明は見つかりませんでした。

Cloudflareの[利用規約](https://www.cloudflare.com/terms/)と[開発者向けの条件](https://www.cloudflare.com/service-specific-terms-developer-platform/)に、出会い系を名指しで禁じる文はありません(2026年12月29日に確認)。
