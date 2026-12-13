# Database レコードのブランチと変更提案

ブランチには、変更したいレコードを一件ずつ追加する。たとえば「季節のレシピ」にあるチャイの提供期間と原価を編集し、「原材料」にシナモンを新規作成して、同じブランチ内でチャイに結び付けられる。本流の表、検索結果、参照元に反映するのは、別の編集者が承認し、マージを確定したときだけ。

## 編集者の操作

1. Database リポジトリの表またはレコードの「ブランチ」から名前を付けて作成する。過去の版を起点にするには「変更履歴」でその版を開き「この版から分岐」を選ぶ。
2. 「レコードを追加」で同じ組織のほかの Database リポジトリを選べる。「ブランチ内に作成」で新しいレコードに ID を確保すると、そのブランチのリレーション選択肢にも現れる。ブランチから外しても本流のレコードは消えない。
3. 「ブランチに保存」後、差分を確認し、タイトルと変更理由を入力して「レビューを依頼」。リンクをコピーし、別の編集者に共有する。リンクだけでは権限は増えない。
4. レビュー担当者はコメント、修正依頼、承認ができる。承認後に「本流にマージ」を選び、確認すると全件が反映される。作成者はマージ前なら取り下げられる。
5. マージしたレコードの「変更履歴」で、作成元の提案名を選ぶとレビューを開ける。別のリポジトリから追加したレコードにも、同じ提案へのリンクが付く。マージ済み提案のレコード名を選ぶと本流のレコードを開ける。

たとえば第2版を作った提案の後で別の編集者が第3版を保存すると、提案へのリンクは第2版に残る。提案を開くとマージ時の差分が表示され、そこからレコード名を選ぶと最新の第3版を開ける。元のレコードが削除された場合は、同じ ID で別のレコードが作られてもリンクを表示しない。

対象はレコードの新規作成、タイトル、本文、型付きプロパティ、Relation。レコード削除やスキーマ変更を提案する機能、Git のブランチ作成、GitHub への送信は含まない。通常の直接編集も引き続き利用できる。

![原材料の作成とレシピの変更を一つにまとめた承認済みの提案](../../../apps/client/docs/screenshots/record-branches/approved.jpg)

## 状態と権限

ブランチの所有元と参加する全リポジトリで、呼び出し元の閲覧権限と `library:UpdateRepo` 権限を確認する。公開リポジトリにも適用する。下書きはこれらの編集者が閲覧できる。参照先の表示名は現在の閲覧権限で解決する。いずれかの参加先を編集できなくなると、一覧と版履歴から提案の情報を除外する。

| 操作 | 実行できる人 | 条件と結果 |
| --- | --- | --- |
| `edit` / `remove` / `resolve` | 作成者 | 変更があると `draft` に戻る。前の承認は使えない |
| `submit` | 作成者 | `draft` / `changes_requested` から `open`。タイトルが必要 |
| `comment` | 編集者 | 初回の提出以降、終了前まで。状態は維持する |
| `request_changes` | 作成者以外の編集者 | `open` / `approved` から `changes_requested`。理由が必要 |
| `approve` | 作成者以外の編集者 | `open` から `approved`。本流にはまだ反映しない |
| `merge` | 編集者 | `approved` から `merged`。全件を同じトランザクションで確定する |
| `close` | 作成者 | 反映せず `closed` にする |

提出、承認、マージには有効な差分が必要。終了した提案は読み取り専用となり、同じ名前で新しいブランチを作成できる。`main` は予約名。レビュー履歴には提出内容、レビュー操作、再編集、マージが残る。下書きの保存ごとに全文のコピーを保持する機能はない。

## API の流れ

[REST の一覧](../apis/rest-api.md#44-data)にある `/v1beta/repos/{org}/{repo}/branches` を起点とする。レスポンスの `branch.revision` はブランチ全体の改訂番号。個々の本流の版番号と区別し、いずれも10進文字列として扱う。画面の共有 URL は `/{org}/{repo}/data?branch={branchId}`。

例えばレシピの第7版を起点にする場合、所有元の `recipes/branches` に次の本文を POST する。以下の ID は例示用。実際には API が返す ID に置き換える。

```json
{"name":"menu/winter","dataId":"data_recipe","baseVersion":"7"}
```

返却された ID を使い、`branches/{branchId}/records` に原材料を追加する。

```json
{"operation":"edit","expectedRevision":"1","repo":"ingredients","name":"シナモン"}
```

追加されたレコードの `databaseId` と `dataId` を使い、同じパスでレシピを変更する。`values` で指定した項目だけを変更する。値はプロパティの標準形式で渡す。明示した `null` は値の消去、Relation の `data_ids` は更新後の参照先全体を表す。

```json
{
  "operation":"edit",
  "expectedRevision":"2",
  "dataId":"data_recipe",
  "values":[
    {"propertyId":"prop_cost","value":178},
    {"propertyId":"prop_ingredients","value":{"database_id":"db_ingredients","data_ids":["data_tea","data_milk","data_cinnamon"]}}
  ]
}
```

`branches/{branchId}/actions` に順番に POST する。各操作の前に表示した改訂番号を使う。コメントでも番号が進むので、下記の番号を固定して再利用しない。

```json
{"action":"submit","expectedRevision":"3","title":"冬のスパイスチャイ","description":"シナモンと原価を更新します。"}
```

別の編集者が差分を確認してから承認する。

```json
{"action":"approve","expectedRevision":"4","message":"分量と原価を確認しました。"}
```

承認済みの提案を確定する。

```json
{"action":"merge","expectedRevision":"5"}
```

[MCP](../integrations/mcp.md) の書き込みでも同じ本文を `input` に渡す。`org` と `repo` はブランチの所有元を指定する。`input.repo` は操作対象となる別のリポジトリを示す。

## 競合

名前と各プロパティについて分岐時、本流、提案の3つの値を比較する。本流だけで変わった値は維持し、両者が同じ値に到達した場合は同じ値を書き直さない。両者が別の値に変えた項目には選択が必要。本文や複数のリンクを持つ Relation は、それぞれ列全体を1項目として扱う。

例として分岐時118円、本流128円、提案138円なら、作成者が `branches/{branchId}/records` に次の内容を POST すると、第8版の128円を新しい比較元にして138円の提案を残せる。名前も競合した場合は `nameChoice` が必要。

```json
{"operation":"resolve","dataId":"data_recipe","expectedRevision":"5","expectedMainVersion":"8","choices":{"prop_cost":"branch"}}
```

`main` を選ぶとその項目の提案を取り除く。解決後は再度提出して承認を得る。409 の場合は差分を読み直す。参照先が消えた場合はリンクを修正する。分岐元の削除、同一 ID の別レコードへの置き換え、履歴の欠落、互換性のない列変更があれば、そのレコードを外して見直す。

![分岐後に本流でも原価が変わった場合に採用する値を選ぶ画面](../../../apps/client/docs/screenshots/record-branches/conflict.jpg)

## 保存と展開

[レコードの版管理](record-history-and-links.md)の3つのテーブルに続けて、Database Manager のマイグレーションを順番に適用してから API、クライアントを更新する。旧版に戻す場合はテーブルを保持する。

| テーブル | 保存する内容 |
| --- | --- |
| [record_branches](../../../packages/database-manager/migrations/20261213090000_create_record_branches.sql) | 所有元、名前、作成者、改訂番号、状態、タイトル、理由 |
| [record_branch_records](../../../packages/database-manager/migrations/20261213090001_create_record_branch_records.sql) | 対象データベースとレコードの ID、分岐元の版と作成日時、提案名、マージ結果の版 |
| [record_branch_values](../../../packages/database-manager/migrations/20261213090002_create_record_branch_values.sql) | 変更したプロパティだけを ID 単位で保存。型とエンコードの版を保持する |
| [record_branch_reviews](../../../packages/database-manager/migrations/20261213090003_create_record_branch_reviews.sql) | 改訂番号ごとの操作者、操作、コメント、時刻 |
| [record_version_proposals](../../../packages/database-manager/migrations/20261213090004_create_record_version_proposals.sql) | 実際に作った版から提案への参照。削除したレコードから同じ ID の新しいレコードへは引き継がない |

マージではブランチをロックし、承認対象の変更と本流の版を再確認する。対象のデータベースを ID 順にロックし、新規行をすべて確保してから参照を検証する。新規行は第1版、既存行は実際に更新した場合だけ1版進む。失敗時はレコード、リンク、履歴、版の作成元、レビュー状態、同期イベントをまとめてロールバックする。

外部同期エンジンを使用する環境では、既存レコードの変更はイベント付きの書き込み経路を使う。この経路での Relation 更新は[現行の制約](relation-edge-patch-uow.md)に従い無効。新規行は通常の作成と同じ保存方式を使う。

## 動作確認

- [HTTP 結合テスト](../../../apps/api/tests/branches.rs)で2人の編集者によるレビュー、権限変更、同時更新、リンク解除、競合解決、作成元の表示を確認する。
- [データベース結合テスト](../../../packages/database-manager/tests/record_context.rs)で、後半のレコードが失敗した際に最初の書き込みと履歴も取り消されることを確認する。
- [クライアントのブラウザテスト](../../../apps/client/tests/e2e/branches.spec.ts)で、ブランチ編集、共有 URL、マージの確認、競合選択、履歴から提案への移動を検証する。

[検証専用 MySQL の準備](record-history-and-links.md#展開と切り戻し)を済ませ、リポジトリのルートで実行する。

```sh
cargo test -p database-manager --test record_context -- --include-ignored --test-threads=1
cargo test -p library-api --features integration_tests --test branches --test ga_crud_regression -- --test-threads=1
cd apps/client
npx playwright test --project=chromium tests/e2e/branches.spec.ts tests/e2e/record-context.spec.ts
```
