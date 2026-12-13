# Database レコードの関連と変更履歴

## 記録の単位

レコードは組織、データベース、レコードの各 ID で特定する。たとえば記事の確認者を人物レコードに結び付ける場合、記事の Relation 列で人物データベースを指定し、セルには人物のレコード ID を保存する。表示名が変わっても参照先は変わらない。同じ人物を確認者と執筆者の両方に指定した場合は、別々の列を通る2件の関連として表示する。

- 現在の値と版番号は `data` にあり、各プロパティの読み取りには既存の保存モードが適用される。初版は1。版番号は API と UI を通して10進文字列のまま扱う。
- 更新時にはデータベースとレコードをロックし、期待版があれば照合する。直前の値を `record_versions` に追加し、実データを更新して版番号を進める。すべて同じトランザクションで確定する。競合や失敗でロールバックされた書き込みは履歴を作らない。
- `record_versions` の主キーは `(tenant_id, database_id, data_id, record_version)`。名前、更新日時、履歴に含めた列数を保持する。`record_version_properties` は各版のプロパティ ID ごとに当時のキー・表示名・型・値への参照を保持する。列が削除されても当時の情報を残せるように、現在の列定義への外部キーは設けない。
- `record_version_values` は型名、型の版、エンコーディングの版、JSON のバイト列から SHA-256 を計算し、同じレコード内だけで値を共有する。題名だけの編集で本文を重複保存しない。未設定の列は値への参照が NULL、空の Relation、false、数値の0はそれぞれ独立した値になる。読み取り時に列数とハッシュを照合し、欠損や不一致があれば復元を中止する。Formula と Rollup は読み取り時に計算する。
- 履歴はレコードの保存単位。共同編集のキー入力、プロパティ名だけの変更、設定の全操作を記録する監査ログではない。更新日時はその版のレコードに記録された日時で、次の版に置き換わった日時とは異なる。

## 関連をたどる

`GET .../data/{data_id}/relations` は、閲覧できる参照元、参照先の順で最大100件を返す。組織、対象となる Repo の先頭データベース、閲覧権限を確かめてからレコードの見出しを取得する。参照先に権限がない場合は結果から除外する。閲覧可能なデータベースで行が見つからない場合は名前と版番号が null になる。

列定義は `relationships` と `fields` から解決する。逆引きは列単位で、通常は旧形式のデータベース ID とカンマ区切りのレコード ID を完全一致で調べる。canonical-first では `property_values` が存在するとき、空集合も含めてそちらを優先する。書き込み前には参照先の存在を同じ組織内で確認し、両端をデータベース ID 順でロックしてから再確認する。重複した ID は拒否し、保存順を ID 順にそろえる。

通常の Relation から参照されているレコードを削除すると409を返す。対象行自身だけが持つ自己参照は行と同時に消える。Parent の参照先の削除では子の Parent を解除し、各子の版を一度だけ進める。循環を作る移動は拒否する。

この逆引きは対象列ごとに参照元の行を走査する。件数が多い環境では応答時間とロック待ちを確認する。`relation_edges` を本番で読み書きするには [RelationEdge の移行条件](relation-edge-patch-uow.md) を別途満たす必要がある。

外部同期エンジンが有効で、レコードの変更をイベントとともに書き込む環境では、既存の制約により Relation の追加・変更・解除が必要な版は閲覧のみとなる。リンクが変わらない場合は、本文やタイトルだけを復元できる。

## 差分と復元

変更案を別の編集者に確認してもらう場合は[ブランチと変更提案](record-branches.md)を使う。履歴の「この版から分岐」で選んだ版を比較元にできる。マージで作られた版には、現在も提案を開ける編集者にだけ、レビューへのリンクが表示される。

公開 Repo でも、履歴の取得と復元には呼び出し元本人の `library:UpdateRepo` 権限が必要。応答は `Cache-Control: private, no-store`。参照先名は現在の閲覧権限で解決し、過去の版に別レコードの名前をコピーしない。

1. `GET .../versions` で現在の版と過去25件の見出しを取得する。次ページは `nextBefore` を `before` に指定する。
2. `GET .../versions/{version}` で保存値と現在値を見比べる。列名の変更後も固定のプロパティ ID を使う。値がある列の削除、型の不一致、解釈できない保存形式、復元に必要な参照先の消失などで安全に適用できない版は閲覧のみとなる。
3. `POST .../versions/{version}/restore` に比較時の `current.recordVersion` を `expectedRecordVersion` として指定する。現在の状態に対して検証し、変化のある入力値を通常の更新処理に渡す。過去の空欄は現在の値を消去する。後から追加された列、レコードの識別子、計算結果は上書きしない。
4. 成功すると新しい版が作られ、直前の版も残る。409 では差分を再取得してから再度判断する。削除済みの参照先や削除済みの列を自動作成する処理はない。

通常の更新でも REST の `expected_record_version`、GraphQL の `expectedRecordVersion`、MCP の `expected_record_version` による比較を利用できる。引数を省略する既存クライアントの更新は引き続き受け付ける。復元の手順とパスは [REST API](../apis/rest-api.md#44-data) にも記載している。

## 展開と切り戻し

1. Database Manager の [版の見出し](../../../packages/database-manager/migrations/20261212100000_create_record_versions.sql)、[値](../../../packages/database-manager/migrations/20261212100001_create_record_version_values.sql)、[各版の列](../../../packages/database-manager/migrations/20261212100002_create_record_version_properties.sql) のマイグレーションを順番に適用する。3つのテーブルを作成してから書き込み側を更新する。履歴テーブルが存在しない状態では更新トランザクションが失敗する。
2. 続けて[ブランチ用の5テーブル](record-branches.md#保存と展開)を作成する。履歴一覧でも版の作成元の照会に使用する。API とバッチの書き込み側を更新し、その後クライアントを更新する。旧バイナリが保存した過去の状態は再構成できない。混在期間は履歴に欠番が生じるため、表示側は実在する版だけを列挙する。
3. 検証用レコードを作成して更新し、差分の表示、古い期待版での409、復元後の版の増加、リンク解除後の削除を確認する。切り戻す場合はテーブルを残したままアプリを戻す。切り戻し中の更新も欠番になり得る。
4. 保存量は各版の列数と、レコードごとに異なる値の合計サイズに応じて増える。プロパティ削除などで多くのレコードを更新する場合は、トランザクションの時間と保存量も確認する。自動期限切れは設定していない。レコードの物理削除時には外部キーにより履歴も削除される。

[CI のデータベーステスト](../../../.github/workflows/ci.yml)と同様に検証専用の MySQL を準備し、
`DEV_DATABASE_URL`、`LIBRARY_DATABASE_URL`、`DATABASE_URL` を設定する。
Database Manager と Library のマイグレーションを適用した後、次のテストを実行できる。

```sh
cargo test -p database-manager --test record_context --test record_patch_decision -- --ignored --test-threads=1
cargo test -p library-api --lib record_context
cargo test -p library-api --features integration_tests --test ga_crud_regression --test properties --test repos -- --test-threads=1
cd apps/client
npx playwright test --project=chromium tests/e2e/record-context.spec.ts
```
