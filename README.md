# member-talk

会員どうしが1対1で話すWebアプリです。開発中で、公開していません。画面に出る「ひといき」は仮の名前です。

| 読むもの | 中身 |
|---|---|
| [docs/design.md](docs/design.md) | 決めたことと、進め方の決まり |
| [docs/spec.md](docs/spec.md) | 機能、画面、保存する情報 |
| [docs/deploy.md](docs/deploy.md) | 公開するときの手順 |
| [docs/acceptance.md](docs/acceptance.md) | 取り込んでよい条件、テストとの対応 |
| [docs/decisions.md](docs/decisions.md) | 決めたことと、その理由 |

変更は、課題ごとにPRを作り、自動テストと別の担当の点検に通ってから取り込みます。

## 動かす

```bash
npm install
npm test               # 自動テスト
npm run dev            # 手元で動かす(http://localhost:8787)。メールは画面の代わりにコンソールへ出る
npm run build:demo     # サーバーなしで動く試作版を dist-demo/ に作る
npm run check:release  # 公開版に架空のデータが混ざっていないかを確かめる
```

`src/` がアプリ本体、`migrations/` がデータベースの表、`demo/` と `dev/` は手元で試すためのものです。
