# Property と Data の形式検証

Lean 4 でドメイン規則を実行可能な関数として定義し、任意の入力や操作列について性質を証明する。Rust との対応は次の二つの方法で確認する。

- [Aeneas による実装の検証](aeneas/README.md) では、本番の [rules.rs](../domain/src/rules.rs) を Lean に自動変換する。検索・パッチ適用・一括置換のループと、小数・ID・バージョン・空き枠・削除の判定が仕様に従うことを証明する。検査はリポジトリのルートで `packages/database-manager/formal/aeneas/check.sh` を実行する。
- [差分テスト](#rust-と-sql-の確認) では、手書きの仕様が計算した期待結果と、判定の前後の処理を含む Rust のドメイン API の結果を比較する。

## 実行方法

リポジトリのルートから次のコマンドで、手書きの仕様の証明、カーネルによる再検査、Rust との照合をまとめて実行できる。Rust の開発環境に加えて [elan](https://github.com/leanprover/elan) が必要。Lean のバージョンは [lean-toolchain](lean-toolchain) で固定し、Aeneas と Mathlib への依存は `aeneas/` のパッケージに分けている。初回はツールチェーンの取得が必要な場合がある。

```sh
cargo test --locked -p database_domain --test lean_conformance -- --include-ignored --nocapture
```

Lean だけを検査する場合は次の手順を使う。

```sh
cd packages/database-manager/formal
lake build
lake env lean --run Replay.lean LibraryDomain
```

[LibraryDomain.lean](LibraryDomain.lean) は、各モジュールの宣言が依存する公理を推移的に調べる。許容するのは Lean 標準の `propext`、`Classical.choice`、`Quot.sound` のみ。未完の証明や独自の公理を含むビルドは失敗する。[CI](../../../.github/workflows/domain-proofs.yml) は関連する変更で照合まで実行する。通常の Rust テストには Lean は不要。

## 証明の範囲

| モデル | 主な定理 | 保証 |
| --- | --- | --- |
| [Record](LibraryDomain/Record.lean) | `omitted_unchanged`、`edited_exactly` | パッチで省略した項目は元の値を保ち、指定した項目には消去も含めて指定どおりの変更が反映される。 |
| [Record](LibraryDomain/Record.lean) | `auto_id_exactly_once`、`manual_id_is_input`、`history_preserves_id` | 作成時の ID 項目への投影は、自動なら DataId が 1 件、手入力なら指定どおりになる。同じ項目定義で何回パッチしても、既存の外部 ID や未保存の自動 ID を含む表示上の ID は変わらない。 |
| [Record](LibraryDomain/Record.lean) | `history_preserves_shape`、`locked_unchanged`、`blocked_unchanged` | 型とキーの一意性を満たす行は任意回のパッチ後もこれらを満たす。未対応の値や計算結果は上書きされない。 |
| [Record](LibraryDomain/Record.lean) | `invalid_batch_unchanged`、`replace_keeps_keys`、`replace_protected` | 既存値の一括置換は、重複や不正な入力が 1 件でもあれば行全体を保持する。成功時にもキーの順序、保存済み ID、読み取り専用の値は保たれる。 |
| [Schema](LibraryDomain/Schema.lean) | `load_covers`、`removal_iff_closed` | 数式と集計の依存関係について、参照元の抽出と削除判定を合わせた結果が「削除後もすべての参照先が存在する」と同値になる。逆方向の関連を使う集計も含む。 |
| [Decimal](LibraryDomain/Decimal.lean) | `widens_iff`、`boundary_iff`、`formats_iff` | 精度と小数桁数の変更を許す条件は、変更前に収まる整数部・小数部の桁数がすべて変更後も収まることと同値になる。変更で範囲が狭まる場合、元の桁数をすべて使う値で検出できる。 |
| [Slots](LibraryDomain/Slots.lean) | `firstFree_some`、`firstFree_none`、`reachable_valid`、`allocation_empty` | 任意の容量で最初の空き枠を選び、満杯のときだけ失敗する。割り当て、書き込み、一括解放を繰り返しても新しい項目に以前の値は現れない。 |

### 前提条件

- **レコード**では値の型ごとの正規化と項目のスコープ解決が済んでいるとする。ID や値は等値性を保つトークンで表す。未入力、明示的な消去、未対応の値を区別する。型の整合性は型タグに関する性質で、小数の丸めやリッチテキストの構文は対象外。
- **削除**では変更前の参照先が存在し、対象 ID が削除対象の DB に属し、集計と関連定義が整合した同一時点の情報を使う。数式の参照 ID は抽出済みとする。対象は解釈できる型の参照規則。未知の型の依存関係や、別途適用される権限・所有権の判定は含まない。
- **小数**は、構文と長さの検査を通った入力の桁数を扱う。整数部の先頭のゼロを除き、小数部は末尾のゼロも数える。例えば `(精度 5, 小数 2)` から `(精度 6, 小数 4)` へ変更すると、整数部が 3 桁から 2 桁になり、元の `999.99` が収まらないため拒否する。
- **保存枠**では初期状態の割り当てが重複せず範囲内にあり、空き枠は全行で NULL とする。書き込み先は割り当て済みの枠に限る。操作は直列化された成功時の状態遷移として扱う。既存の不整合の修復や MySQL 自体の排他制御は対象外。

## Rust と SQL の確認

[Cases.lean](Cases.lean) が毎回入力と期待結果を生成し、[lean_conformance.rs](../domain/tests/lean_conformance.rs) が Rust の実装に同じ入力を渡す。実行時に比較するため、期待値のファイルを更新する作業は不要。失敗時には入力とモデルの期待結果を表示する。

- [作成とパッチ](../domain/src/data/record_mutation.rs) では、成否、結果の行、保存予定の変更を比較する。[一括置換](../domain/src/data/mod.rs) では並び順や読み取り専用の内部値に加え、失敗・空入力時のタイムスタンプも確認する。0〜16 項目の行に逆順で変更を与え、既存項目と追加項目が混在する場合も照合する。
- [参照の検査](../domain/src/property/schema_mutation.rs) では、テナントと DB の組み合わせごとに項目削除の部分集合を列挙する。[空き枠の選択](../domain/src/property/mod.rs) では 51 枠が満杯の場合と各位置に 1 枠だけ空きがある場合を含める。
- [小数設定](../domain/src/property/numeric.rs) は、有効な 434 通りの変更前後の全 188,356 組を調べる。`Property::update`、`PropertyDefinition::update_known` の判断に加え、元の各桁を 9 で埋めた値が変更後も変化せず読み取れるかを `TypeDecimal::normalize` で照合する。
- 実際の SQL は、[逆方向の集計とロールバック](../tests/relation_schema_mutation.rs)、[集計追加と参照先削除の競合・保存枠の再利用](../tests/property_schema_concurrency.rs)、[保存方式ごとの数式・集計](../tests/numeric_properties.rs) の MySQL テストで別途確認する。

差分テストは有限個の入力を調べる。ルールを変えたときは対応する定理の前提と結論を確認し、Rust 固有の表現や分岐が増えた場合は照合ケースも追加する。
