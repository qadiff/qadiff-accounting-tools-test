# 会計教材 Web のブラウザテスト

Playwright と Chromium で、2026年度の日商簿記2級・3級の会計教材 Web を検証します。実際の ASP.NET Core アプリが Lean Core の実行ファイルを呼び出します。[教材の対応範囲](../qadiff-accounting-tools/docs/curriculum-evidence.ja.md)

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

- 公式表の225項番と、教材で細分化した306論点の出典・演習・期待値の対応。
- 全161題の元帳・財務3表と全393問の答え合わせ。追加155題は別管理の期待金額と照合し、TypeScriptの独立した整数計算で期首・借方・貸方・期末・締切前の繰越候補と3表の全明細を比較。
- 期首残高の表示、仕訳の編集と追加、Core が返す貸借不一致の表示、修正後の再計算、初期仕訳へのリセット、キーボードでの財務諸表タブ移動。
- 借貸が一致する別科目の仕訳、資金振替、最大100仕訳・2,000明細、並行計算、大きな整数金額、入力上限超過の拒否。
- 8桁精算表とPLの連動、損益分岐図の販売数量変更、誤答の解説、390px幅での教材検索と出題範囲の移動。

公式表との照合条件は [項番チェックリスト](fixtures/required-syllabus.json) にあります。期待値の追加は各級・科目の `fixtures/` に行い、問題の前提、金額と答えを確認します。

## Leanの証拠を再実行

Coreリポジトリを開き、`lean-toolchain` のLeanとPython 3を使って実行します。[Coreの保証範囲](../qadiff-accounting-core/docs/guarantees.md)

```sh
lake build
lake exe core-tests
python3 scripts/check_proofs.py
python3 tests/test_protocol.py
python3 tests/test_statements.py
```
