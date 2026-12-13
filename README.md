# 会計教材 Web のブラウザテスト

Playwright と Chromium で、2026年度の日商簿記3級・2級と、1級の各国で使える論点の教材 Web を検証します。実際の ASP.NET Core アプリが Lean Core の実行ファイルを呼び出します。[教材の対応範囲](../qadiff-accounting-tools/docs/curriculum-evidence.ja.md)

## 検証サイト

演習を検索して、資料・仕訳・試算表と、PL・BS・CSの実測値と期待値を確認できます。各設問の期待値、Coreの再検証結果、Playwrightの全実行結果も載せています。

以下の実行環境を用意し、Coreの `lean-toolchain` に対応する `lake` と Python 3 を PATH に入れます。`lake` は `LAKE`、PATH、elanの既定の場所 `~/.elan/bin` の順で探すので（`support/lake.mjs` と `scripts/verify-all.sh`）、PATH になくても `~/.elan/bin` にあれば使います。見つけた `lake` は `LAKE` として Core の公理検査（`check_proofs.py`）にも渡すので、別名のラッパーを指定しても全部の手順で同じものを使います。

```sh
npm ci
npx playwright install chromium
npm run site:build
npm run site:serve
```

[http://127.0.0.1:4173](http://127.0.0.1:4173) で開きます。`dist/` に生成されたサイトは静的HTTPサーバーで配信できます。生成処理の単体テストに続き、隣接するCoreをコンパイルしてLeanの実行テストと公理の検査を行います。Playwrightで同じCore実行ファイルを使い、通過したテストの計算結果、実行日時、3リポジトリのコミットとCore実行ファイルのSHA-256を記録します。

「この演習を試す」から実際の教材を操作するには [Accounting Web](../qadiff-accounting-tools/README.md#run-the-bookkeeping-web-app) も起動します。既定のリンク先は `http://localhost:5080/` です。別のURLを使う場合は `ACCOUNTING_WORKSHEET_URL` に末尾が `/` のURLを指定して、サイトを生成します。試算表と3表を計算する際、Accounting WebはC# SDKの `AccountingCoreClient` を使い、SDKがLeanでビルドした `accounting-core` をJSON入出力で呼び出します。

## 実行

Node.js 24 以降、Accounting Tools の `global.json` が指定する .NET 10 SDK、隣接する `qadiff-accounting-tools` が必要です。既定の Core を使う場合は、隣接する `qadiff-accounting-core` と、初回のビルドに必要な `lake` が必要です。Lean のバージョンは Core の `lean-toolchain` に従います。

このリポジトリのルートで実行します。

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm run test:unit
npm test
```

テストは `127.0.0.1:45879` で Web を起動し、`/health` の応答後に Chromium を開きます。各 Web ホストはビルドの中間・最終出力と丸め設定を専用の一時ディレクトリに置きます。起動元に `ACCOUNTING_SETTINGS_PATH` が設定されていても、テスト用サーバーの保存先は一時ディレクトリ内に固定します。サーバーが正常に終了したら一時ディレクトリを削除します。

Core は既定で `../qadiff-accounting-core/.lake/build/bin/accounting-core` を使います。実行ファイルがなければ隣の Core リポジトリで `lake build accounting-core` を実行します。Core のソースを更新した場合は、そのリポジトリでビルドしてからテストを再実行してください。

別のポートやビルド済み Core を使う場合は、環境変数を指定します。

```sh
ACCOUNTING_E2E_PORT=45880 ACCOUNTING_CORE_BIN=/path/to/accounting-core npm test
```

画面を表示するには `npm run test:headed`、HTML レポートを開くには `npm run report` を実行します。失敗時のスクリーンショットとトレースは `test-results/` に保存されます。

丸め設定と割合計算だけを確認するには `npm test -- --project=chromium-rounding` を実行します。このプロジェクトは Web 内で共有する設定の変更が重ならないよう、1 ワーカーで実行します。

## Coreの失敗経路

`specs/core-failures.spec.ts` は、実際の Web ホストが Core の失敗をどう返すかを確認します。`playwright.config.ts` は通常のサーバーの次のポート（既定では `45880`）に2台目の Web を起動します。2台目は `ACCOUNTING_CORE_BIN` に `support/fake-core.mjs` を指定し、環境変数 `FAKE_CORE_DELEGATE` に1台目と同じ本物の Core を指定し、`Accounting__CoreTimeoutSeconds=2` で Core の制限時間を2秒にします。丸め設定の保存先は1台目と同じく実行ごとの一時ディレクトリです。専用のプロジェクト `chromium-core-failures` だけがこのサーバーを使い、ほかのプロジェクトはこの spec を実行しません。

`fake-core.mjs` は標準入力の JSON に含まれる仕訳IDで動作を変えます。`core-timeout` は30秒待ち（Web が2秒で打ち切り503）、`core-crash` は標準エラーに書いて終了コード1、`core-garbage` は `not json` を出力して終了コード0、`core-slow` は1.5秒待って終了コード1。`core-reject-uncoded` は符号のない拒否（`rejected without a code`）、`core-reject-coded` は `SIMULATED_CODE:secret detail` を、どちらも終了コード0で返します。Web は前者を422 `CORE_REJECTED` の `coreCode: UNKNOWN` に、後者を `coreCode: SIMULATED_CODE` にし、Core の詳細文は返しません。

教材自身のデータを使う計算（損益分岐点の表、計算式の設問の答え）の要求には利用者の入力が含まれないため、印では失敗させられません。代わりに環境変数 `FAKE_CORE_SWITCHES` のディレクトリに `reject-<operation>`（例：`reject-calculateCostVolumeProfit`、`reject-calculateExpressions`）というファイルがあると、2台目の Web に届くその操作の要求をすべて `<ファイルの1行目、空なら SIMULATED_REJECTION>:simulated rejection` で拒否します。`playwright.config.ts` は実行ごとに `os.tmpdir()` 下に新しいディレクトリ（`accounting-e2e-fake-core-*`）を作り、実行の終わりに削除します。設定ファイルは各ワーカーでも読み込まれますが、ディレクトリを作るのは環境変数がまだない主プロセスだけで、ワーカーは環境変数を受け継ぎます。`FAKE_CORE_SWITCHES` を外から指定した場合は、そのディレクトリを（なければ作って）そのまま使い、削除しません。spec は `support/fake-core-switches.ts` の `withRejected(operation, action, code)` でスイッチを入れて外し、ファイルの最初（`beforeAll`）と各テストの後（`afterEach`、時間切れのテストを含む）にもすべてのスイッチを消します。Web はこの拒否を503 `CORE_UNAVAILABLE` で返し、応答には Core の符号もメッセージも含めず、メッセージをログに残します。失敗は `SingleFlight` に残らないので、スイッチを外した次の要求は200になります。教材の結果は最初に成功した時点で覚えられるため、拒否する要求はそのホストで最初の要求でなければなりません。このため spec は `--fully-parallel` でも宣言順に1つのワーカーで動き（`test.describe.configure({ mode: 'default' })`）、プロジェクトは再試行しません（`retries: 0`）。`--repeat-each` を付けると、この2件は「the lesson must not be cached on this host yet」で失敗します。2台目の Web の出力は `support/start-web.mjs` が同じディレクトリの `web.log` にも書き（環境変数 `ACCOUNTING_E2E_LOG`）、spec は要求の前のログの長さを覚えて、その後に `Accounting Core rejected lesson data: <code>:simulated rejection` が出ることを確認します。

失敗の印がない要求は `FAKE_CORE_DELEGATE` の本物の Core に転送し、標準出力・標準エラー・終了コードをそのまま返します（未設定なら終了コード1）。30件の同時リクエストでは、同時実行2と待機16を超えた分が503 `CORE_BUSY` になり、500は返らないことを確認します。タイムアウト・クラッシュ・不正な応答・混雑の各テストの最後には、通常の仕訳が同じホストで200になることを確認し、ホストが回復して同時実行の枠を解放したことを示します。画面では、最初の計算の要求だけに `core-crash` の印を付けて失敗させ、エラー文が表示されることを確認します。次の計算は同じ2台目の Web が本物の Core に転送して成功し、エラー文が消えて教材の数値が表示されます。実際の Core が返す入力由来の拒否（`LIMIT_RESULT` の422 `CORE_REJECTED`）は通常のテストで確認します。

1回の実行内の2台の Web は Playwright が順に起動するため、ビルドが重なることはありません。ただし別のポートで同時に動かした複数の実行は同じプロジェクトの `obj` を共有するため、`support/build-lock.mjs` が一時ディレクトリのロックでビルドを1つずつ行います。ロックには持ち主のPIDを書き、持ち主のプロセスが終了していれば（SIGKILL で止めた場合など）次の実行がロックを引き継ぎます。PIDの再利用に備え、10分を過ぎたロックも古いものとみなします。引き継ぐときは、古いと判定したロックと同じディレクトリ（inode）かを確かめ、その間に別の実行が作ったロックなら元に戻します。持ち主は、自分のPIDが書かれている間だけロックを削除します。

失敗経路だけを実行するには `npm test -- --project=chromium-core-failures` を実行します。

生成処理の単体テストは、Playwrightレポートの欠落や不一致と、変更済みファイルへの再編集を検出できることを確認します。検証サイトのブラウザーテストは、サイトのソースと小さな固定データを使い、演習の切替、取得失敗時の再試行、閲覧履歴を確認します。

## 検証範囲

- 公式表の343項番と、教材で細分化した437論点の出典・演習・期待値の対応。1級の対象は商業69項番・工業49項番。
- 全271題の元帳・財務3表と全933問の答え合わせ。265題の独立した期待値に加え、TypeScriptの整数計算で期首・借方・貸方・期末・繰越の全明細と3表を比較。
- 1級は契約、評価、配賦の前提を資料で読める89題。計算と採点に加えて、代表例を白紙から記帳して3表と照合する。
- 2級商業9題と工業11題を、資料から白紙に仕訳を起こして照合。決算整理前後、引当金繰入・戻入、黒字・赤字・損益ゼロの締切、翌期首と再締切を実際のCoreで確認。
- 全教材の決算整理の指定を `fixtures/adjustments.json` と照合。ファイルに記載がない教材では初期仕訳に整理の指定がないことを確認。代表例では問題文から求めた整理前後の残高と締切結果を比較。
- 貸倒引当金の戻入を追加した後の正答判定。締切記録の見積率・丸め設定・元の仕訳案、再読み込み後の編集ロックと翌期繰越、教材単位のやり直し、保存失敗時の警告とJSON出力、一部破損時の直前の期までの復元。
- 営業外支払手形の決済、設備売却代金の受取、翌期の利息計上と回収、家賃と地代の翌月払い。ブラウザーの戻る・進む操作後のURLと仕訳、確認問題だけの教材の照合ボタンの非表示。
- 売掛・買掛、在庫、固定資産の各台帳。取引先別・商品別・資産別の残高、FIFOと移動平均、減価償却・売却、総勘定元帳との差額、ダウンロードと320px幅を確認。
- 期首残高の表示、仕訳の編集と追加、Core が返す貸借不一致の表示、修正後の再計算、初期仕訳へのリセット、キーボードでの財務諸表タブ移動。
- 借貸が一致する別科目の仕訳、資金振替、最大100仕訳・2,000明細、並行計算、大きな整数金額、入力上限超過の拒否。
- 8桁精算表とPLの連動、損益分岐図の販売数量変更、誤答の解説、390px幅での教材検索と出題範囲の移動。
- 学習者が入力した負の数の拒否：
  - 仕訳の金額：`INVALID_AMOUNT`、合計欄の「科目と金額を確認してください」、仕訳の強調。
  - 補助簿の負の値：13か所（Core の符号9種）の日本語メッセージ。
  - 貸倒引当金：負の見積率と、売掛金の貸方残高。
  - 総勘定元帳残高は、`-` と `−` のどちらの負号でも受け付ける。
- 数値の書式（カルチャ）：
  - 7つのカルチャ（ja-JP、en-US、en-IN、de-DE、de-CH、fr-FR、sv-SE）すべてで、画面が書いた数値を C# がそのまま読めることを往復で確かめる。
  - 読み取りの37例：
    - 拒否するもの：桁区切りの位置違い（ja-JP、de-DE、en-IN）、先頭が0のグループ、上付き・丸数字・方向の上書きの文字。
    - 読むもの：全角、各種の空白と `−`、LRM・ZWSP・BOM の除去。
  - `Number-Culture` ヘッダーがクッキーより優先されること。
  - 仕訳の金額と回答に小数点を含めた場合の拒否。de-DE での補助簿と見積率。
  - 画面の表示：純利益、合計欄、補助簿、設定の例。
  - 入力欄の初期値（料率、見積率）と、設定ページの適用ボタン。
- メッセージの言語（日本語・英語）：
  - エラー応答の `message` を、ヘッダー `Message-Language`・クッキー・既定値（日本語）の順に選ぶこと。知らない名前は無視する。
  - 26種類のエラー（補助簿の15例を含む）で、状態・`code`・`entryId`・`eventId` が両言語で同じで、英語のメッセージに日本語が含まれないこと。代表の英文は文字どおりに照合する。Core の拒否（`CORE_REJECTED` と `coreCode`）と障害（`CORE_UNAVAILABLE`）の英語は、失敗系の spec で確かめる。
  - 画面のメッセージ（計算の進み具合、合計欄、エラー、確認問題、補助簿）が英語になり、`<html lang>` が表示言語になること。別のタブで言語を変えても、開いているページは自分の言語で要求すること。
  - `/message-language.js` の2つの export（`language` と `dictionary`）。英語の辞書は空でなく、値に日本語がなく、各キーの `{n}` を過不足なく持つ。日本語では空。設定ページの言語の選択欄。
- 英語の画面と教材（`specs/english-pages.spec.ts`）：
  - 幅390pxでメニューからC# SDKガイドを開き、英語表示、コード例、ページ全体の横はみ出しがないことを確認。
  - クッキーが `en` のとき、教材ページ（最初の教材、貸倒引当金の戻入れ、基本等式、1級・2級の工業簿記）、貸倒引当金の調整、設定、割合計算（答え合わせ後）、補助簿4種（記入例の計算後）、確認問題（答え合わせ後）、決算の流れで、テキストノードと属性（`aria-label`・`title`・`placeholder`・`content`・`alt`・`aria-description`）に日本語がなく、`pageerror` もないこと。`<html>` と異なる `lang` を持つ要素の中は除く。同じ走査が日本語では日本語を見つけること。
  - `/api/lessons`・`/api/coverage`・`/api/rates/exercises` が英語で日本語を含まず、日本語の応答と同じ構造であること（日本語でない値と文字列は同一、日本語の文字列には日本語を含まない英語が対応する）。
  - 確認問題の採点を英語で：
    - 選択式の全136問で、英語の `/api/lessons` が日本語の正答と同じ位置の選択肢に固定の英語を返し、それが正解と採点されて `answer` として返ること。固定の英語は期待値ファイルの `englishAnswers` にあり、選択式の問題の一覧と過不足なく対応する。
    - 基本等式の問題で、どちらの言語の選択肢も受け付け、`answer` と `explanation` を求めた言語で返すこと。数値の問題は、どちらの言語でも期待値ファイルの固定の金額を正解、`1` を誤答と採点し、その金額を `answer` として返すこと。画面でも英語の選択肢を選んで答え合わせし、英語のフィードバックを見る。
  - 貸倒引当金の提案の摘要が英語。決算の既定の科目と `Retained earnings`。割合計算の練習問題の題と問いが英語で、答え合わせが英語。
- 画面の文言の辞書（`tests/ui-text.test.mjs`）：スクリプトの `t("…")` とHTMLの日本語のテキスト・属性のすべてに `translations/en/ui.json` の項目があり、使われない項目がなく、値に日本語がなく、`{n}` が一致すること。
- 割合の確認問題4題と共通の計算設定。5種類の丸め、負数の中間値、明細ごとと合計後の丸め、二重丸めの回避、小数18桁の保持、別のブラウザーセッションへの反映、誤答からの訂正、設定の版と分数を含むJSON記録を、手計算の期待値で照合。
  - 新しい設定を取得すると旧版の結果と保存ボタンが消え、古い応答が遅れて届いても再表示されないこと。

公式表との照合条件は [項番チェックリスト](fixtures/required-syllabus.json) にあります。期待値の追加は各級・科目の `fixtures/` に行い、問題の前提、金額と答えを確認します。選択式の問題には正答の英語も `englishAnswers` に書き、日本語の正答と意味が合うことを確かめます。

## 3リポジトリの一括確認

公開前のため、リポジトリをまたぐ結合はホストのCIでは動きません。ローカルで次のコマンドを実行すると、Coreの証明と実行テスト、Toolsのビルドと SDK のテスト、このリポジトリの単体テストとブラウザーテストを順に実行します。どこかで失敗すると止まります。 C#デモとブラウザーテストは、ビルド済み Core の同じ一時コピーを使います。

`jsonschema` を読み込める Python が必要です。なければビルド前に失敗します（飛ばして成功にはしません）。`qadiff-accounting-core/requirements-dev.txt` を入れるか、`PYTHON=<jsonschema のある python>` を渡してください。ブラウザーテストは `--forbid-only` で実行するので、`test.only` が残っていると失敗します。

```sh
npm run verify:all
```

## Leanの証拠を再実行

Coreリポジトリを開き、`lean-toolchain` のLeanとPython 3を使って実行します。[Coreの保証範囲](../qadiff-accounting-core/docs/guarantees.md)

```sh
lake build
lake exe core-tests
python3 scripts/check_proofs.py
python3 tests/test_protocol.py
python3 tests/test_statements.py
python3 tests/test_rates.py
python3 tests/test_closing.py
```
