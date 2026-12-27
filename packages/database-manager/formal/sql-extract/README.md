# SQL とトランザクションの形式検証

[通常のレコード更新](../../src/interface_adapter/gateway/data_repository.rs) について、どの行をロックし、どの列に何を書き、どこで変更を確定するかを検証する。対象は `RecordUnitOfWork::patch_atomically`。加えて、[履歴の保存と読み戻し](../../src/interface_adapter/gateway/record_history.rs) と [項目を削除する前の参照元検索](../../src/interface_adapter/gateway/property_repository.rs) を検査する。

## 実行

Rust と [elan](https://github.com/leanprover/elan) が必要。リポジトリのルートから実行する。

```sh
cargo test --locked -p library-sql-extract
cd packages/database-manager/formal
lake build
lake env lean --run Replay.lean LibraryDomain
lake env lean -DwarningAsError=true -DautoImplicit=false --run PatchCases.lean | diff -u PatchCases.jsonl -
```

[CI](../../../../.github/workflows/domain-proofs.yml) は抽出結果の一致、Lean の公理検査とカーネル再検査、差分テスト用データの一致、[Aeneas の証明](../aeneas/README.md) を検査する。SQL や引数を変更した場合はルートで `cargo run --locked -p library-sql-extract` を実行し、[生成結果](../LibraryDomain/SqlSource.lean) の差分を確認して再検証する。読み取り専用の照合には末尾に `-- --check` を付ける。期待値を意図的に変える場合だけ、ビルド後に `formal/` で `lake env lean --run PatchCases.lean > PatchCases.jsonl` を実行する。

## 本番コードとの対応

`Patch` はストレージが受け入れた項目を表す。従来列だけに書く場合は全項目に列があることを要求する。抽出器が設定と消去の両方で `has_legacy_column` の分岐を検査する。[Rust のテスト](../../src/property_value_rollout.rs) で各モードの全 256 枠と範囲外の判定を照合する。

[抽出ツール](src/main.rs) が `syn` で Rust の構文木を読み、SQL のプレースホルダーに実際の `.bind()` を順番に対応させる。`patch_atomically` から `patch_before_parent_validation` を展開し、14 段階の処理列を生成する。エラー伝播の `?`、実行先のトランザクション、更新件数の判定、値の設定・消去の分岐、親の検査、コミット位置も照合する。対象の構文を認識できないときは抽出が失敗する。

[SQL の構文](../LibraryDomain/Sql.lean) と [SQL の意味](../LibraryDomain/PatchSql.lean) は Lean で定義する。抽出対象は更新経路の 7 文、履歴の 4 文、項目削除時の 1 文。ID や値の等値性が DB の照合順序・変換後も保たれ、列の型・一意制約がマイグレーションと一致すると仮定する。例えば [property_values](../../migrations/20260715130300_create_property_values.sql) や [record_version_values](../../migrations/20261212100001_create_record_version_values.sql) に主キー以外の一意制約を追加するなら、[重複時の更新](https://dev.mysql.com/doc/refman/8.0/en/insert-on-duplicate.html) のモデルも見直す。

| 入口 | 主な定理 | 確認できること |
| --- | --- | --- |
| [レコードのロックと更新](../LibraryDomain/PatchSql.lean) | `lock_exactly`、`compare_and_swap` | テナント・DB・レコード ID のすべてが一致した行を読み、更新前の版も一致した行だけの名前・時刻・版を更新する。 |
| [履歴ヘッダー](src/history.rs) | `archived_header` | [QueryBuilder](../../src/interface_adapter/gateway/record_history.rs) に渡す列と `push_bind` を抽出する。更新前のキー、版、名前、時刻、渡された項目数を記録する。 |
| [履歴の項目と値](../LibraryDomain/HistorySql.lean) | `property_row`、`value_effect`、`join_iff`、`read_back`、`round_trip` | 項目の識別子・表示名・型と値の保存先を検査する。既存の値を上書きしない。指定したレコードと版の項目を取り出し、未入力の項目も残す。値の結合はテナント・DB・レコード・値のキーがすべて一致した場合に限る。 |
| [拡張項目の更新](../LibraryDomain/Transaction.lean) | `extended_slot`、`extended_writes`、`canonical_only` | 0〜50 番は従来列に対応する。拡張モードの 51〜255 番は正規化テーブルだけを更新し、従来列とその UPDATE による時刻を変更しない。 |
| [項目値のロック・保存・消去](../LibraryDomain/PatchSql.lean) | `value_lock_exactly`、`value_exactly`、`slot_exactly` | 正規化テーブルでは項目 ID まで含めた 4 列に限定する。挿入と重複更新の両方を扱う。旧形式では解決済みの 1 枠に書き込み、消去は SQL の NULL にする。 |
| [更新手順](../LibraryDomain/Transaction.lean) | `program_order`、`exactly_one`、`full_effect`、`dual_write` | 履歴を先に保存し、1 行だけの版を進める。任意件数の変更に対して省略した項目を保ち、二重書き込み時は両形式に変更を反映する。 |
| [失敗と版の判定](../LibraryDomain/Isolation.lean) | `rollback`、`returns_iff`、`atomic`、`no_second_winner` | コミット前の任意の手順で止まっても公開状態は変わらない。版指定があるときはロック時の版と照合する。指定がなくてもその版から 1 増やし、上限では拒否する。同じ版を指定した 2 件は両方成功できない。 |
| [並行実行](../LibraryDomain/Concurrency.lean) | `serializable`、`release_in_order` | 同じ行を排他ロックする前提で、取得と解放が交錯しても、公開状態と各更新の結果は解放順の逐次実行と一致する。中止した処理は別の行で確定した変更を消さない。 |
| [削除時の参照元検索](../LibraryDomain/DependencySql.lean) | `predicate`、`contains_dependencies`、`removal` | [検索条件](src/fields.rs) の AND・OR、2 方向の IN、逆方向の NULL 判定を扱う。旧・新の型情報がずれて余分な行を選んでも、有効な読取方式で必要な数式・集計の参照元を含む。 |

[マイグレーション](../../migrations/20240122101600_add_createdat_updated_at.sql) は `data.updated_at` に [`ON UPDATE CURRENT_TIMESTAMP`](https://dev.mysql.com/doc/refman/8.0/en/timestamp-initialization.html) を指定している。最初の UPDATE は Rust が渡した時刻を書き込む。その後で旧形式の値が実際に変わると、最後に値を変えた SQL 文のサーバー時刻になる。同じ値の再設定や NULL の再消去では時刻を保つ。`slot_exactly` と `finalTime` は各文の時刻を独立な入力として扱う。並行更新の判定には版を使う。

[Aeneas の sql_increment](../aeneas/LibraryRust/Record.lean) が Rust の `next_version` と SQL モデルの増分処理をつなぐ。[removal_correct](../aeneas/LibraryRust/Schema.lean) は取得した項目を Rust の削除判定に渡した結果が、削除後の参照先の存在と同値であることを示す。[削除の前提条件](../README.md#前提条件) を満たす同一時点のスキーマを使い、選択した型情報の読み取りと依存先の抽出に成功した場合を扱う。`type_key` が NULL の比較は [SQL の論理演算](https://dev.mysql.com/doc/refman/8.0/en/logical-operators.html) に従う。対象の式は AND と OR で組み立てられているので、各条件が TRUE かどうかだけで WHERE の通過を決められる。

## どこまでを仮定するか

- [MySQL のロック読み取り](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html) と [トランザクション](https://dev.mysql.com/doc/refman/8.0/en/innodb-autocommit-commit-rollback.html) に従い、更新対象の最新行を読み、確定か中止までロックを保持し、未確定の書き込みを外部から観測できないものとする。TiDB では[悲観的トランザクション](https://docs.pingcap.com/tidb/stable/pessimistic-transaction/) の同等の動作を仮定する。
- [SQL 文の失敗](https://dev.mysql.com/doc/refman/8.0/en/innodb-error-handling.html) だけではトランザクション全体が中止されない場合がある。エラーを呼び出し元まで返し、未完了の [SQLx Transaction](https://docs.rs/sqlx/0.8.6/sqlx/struct.Transaction.html) の破棄でロールバックが完了することを仮定する。`run` はサーバー側の結果を表す。COMMIT 送信後の応答消失では、クライアントのエラーだけから成否は判定できない。
- 抽出ツールと SQL の意味付けを信頼する。非同期 Rust のランタイム、DB エンジン、SQLx 自体は証明対象外。項目は対象 DB に属し、旧形式の保存枠は 0〜50 で重複しないとする。親や関連の検査の内部は同じトランザクションに従うものとし、失敗を任意の位置で許す。
- 履歴の一括 INSERT は各行の列と引数を証明し、同じトランザクションでの実行と順序を構文木で照合する。対象項目の選択、バッチへの分割、符号化と復元は正しい入力を渡すとする。`round_trip` は同一レコード内で同じ `value_digest` の既存値を再利用するときに、その内容が今回の保存値と一致すると仮定する。値のキーは不透明な識別子として扱う。
- 並行実行の対象はこの更新経路だけ。削除と同一 ID の再作成、別経路の書き込み、スキーマ変更との並行実行、デッドロックの不在や処理完了までの時間は対象外。版指定なしの更新で、古い画面から同じ項目を上書きすることは防がない。

## MySQL との照合

[PatchCases.lean](../PatchCases.lean) は証明に使った `run` から [16 件の入出力](../PatchCases.jsonl) を生成する。[MySQL テスト](../../tests/record_context/patch_sql.rs) は旧形式のみ、二重書き込みで旧形式優先、二重書き込みで新形式優先の 3 モードを各 8 件、計 24 件実行する。版指定なし、前後への不一致、上限、追加・変更・消去・省略を含む。途中失敗のケースでは履歴と先行する書き込みが同じトランザクション内に見えた時点でトリガーがエラーを返し、処理後に更新時刻と履歴の関連テーブルまで確認する。[スキーマのテスト](../../tests/property_value_schema.rs) では一意制約と更新時刻の自動更新も検査する。

[CI と同じ使い捨て MySQL 8.0](../../../../.github/workflows/ci.yml) に `DEV_DATABASE_URL` を向け、マイグレーションとトリガー作成が可能な状態で、ルートから以下を実行する。

```sh
cargo test --locked -p database-manager --test record_context --test relation_schema_mutation --test property_value_schema -- --ignored --test-threads=1
```
