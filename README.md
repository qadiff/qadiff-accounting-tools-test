# 会計教材 Web のブラウザテスト

Playwright と Chromium で、日商簿記2級・3級の会計教材 Web を検証します。実際の ASP.NET Core アプリが Lean Core の実行ファイルを呼び出します。

## 実行

Node.js 24 以降、Accounting Tools の `global.json` が指定する .NET 10 SDK、隣接する `qadiff-accounting-tools` が必要です。既定の Core を使う場合は、隣接する `qadiff-accounting-core` と、初回のビルドに必要な `lake` が必要です。Lean のバージョンは Core の `lean-toolchain` に従います。

このリポジトリのルートで実行します。

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm test
```

テストは `127.0.0.1:45879` で Web を起動し、`/health` の応答後に Chromium を開きます。Core は既定で `../qadiff-accounting-core/.lake/build/bin/accounting-core` を使います。実行ファイルがなければ隣の Core リポジトリで `lake build accounting-core` を実行します。Core のソースを更新した場合は、そのリポジトリでビルドしてからテストを再実行してください。

別のポートやビルド済み Core を使う場合は、環境変数を指定します。

```sh
ACCOUNTING_E2E_PORT=45880 ACCOUNTING_CORE_BIN=/path/to/accounting-core npm test
```

画面を表示するには `npm run test:headed`、HTML レポートを開くには `npm run report` を実行します。失敗時のスクリーンショットとトレースは `test-results/` に保存されます。

## 検証範囲

- 6教材の財務3表の合計、損益計算書と貸借対照表の科目別残高、日商簿記の出典リンク。
- 期首残高の表示、仕訳の編集と追加、Core が返す貸借不一致の表示、修正後の再計算、初期仕訳へのリセット、キーボードでの財務諸表タブ移動。
- 現金・預金間の振替と区分の入力誤り、大きな整数金額の精度、桁区切りと全角数字の入力。
- 390px 幅における級での絞り込み、教材の選択、3表の切り替え、ページの横はみ出し。
