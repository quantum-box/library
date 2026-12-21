# 本番の Rust から Lean への変換

[domain/src/rules.rs](../../domain/src/rules.rs) は `database_domain` が直接呼び出す、外部クレートに依存しない判定処理とレコード操作をまとめたモジュール。検証時には同じファイルをクレートのルートとして Charon に渡す。検証用の Rust 実装を別に維持する必要はない。

```text
domain/src/rules.rs
  → Charon (rustc の MIR から LLBC を抽出)
  → Aeneas (Lean バックエンド)
  → LibraryRust/Generated.lean
  → LibraryRust/{Decimal,Record,Patch,Batch,Schema,Slots}.lean で仕様と照合
```

[Generated.lean](LibraryRust/Generated.lean) は変換結果をそのまま保存する。仕様と証明は手書きで、生成した関数を直接参照する。例えば [小数の証明](LibraryRust/Decimal.lean) の `preserves_values` は、生成された `library_rules.decimal_widens` と [仕様](../LibraryDomain/Decimal.lean) の `fits` を結び付ける。

## 実行方法

[elan](https://github.com/leanprover/elan)、[rustup](https://rustup.rs/)、Git、Bash、curl、tar、shasum を用意する。初回はネットワーク接続と Lean、Mathlib 等のキャッシュ用の空き容量が必要。

```sh
rustup toolchain install nightly-2026-11-25 --profile minimal --component rustc-dev,rust-src,llvm-tools
cd packages/database-manager/formal/aeneas
./check.sh
```

[check.sh](check.sh) は次の順に検査し、いずれかが失敗すれば停止する。

1. 一時ディレクトリで変換し、保存済みの生成物と比較する。自動生成された未定義の公理や `sorry` も拒否する。
2. `lake build` で証明を検査する。[LibraryRust.lean](LibraryRust.lean) は各証明モジュール直下の定理の主張から関数呼び出しをたどり、`library_rules` 直下の生成関数に漏れがあれば失敗する。さらに生成物、証明、非公開の補助定理の依存先を調べ、Lean 標準の `propext`、`Classical.choice`、`Quot.sound` 以外の公理を拒否する。
3. [Replay.lean](../Replay.lean) で証明と依存先を一時ファイルにまとめ、`leanchecker --from-export` で空のカーネル環境から再検査する。

`rules.rs` を変更したら同じディレクトリで次を実行する。ソースの行番号も出力されるため、整形は先に済ませる。

```sh
./regenerate.sh
git diff -- LibraryRust/Generated.lean
./check.sh
```

関数を追加するときは、その結果についての定理を対応する証明モジュールの名前空間に置く。例えば `LibraryRust/Decimal.lean` なら `namespace LibraryRust.Decimal` を使う。参照の検査は証明対象の漏れを検出する。主張が意図した要件を十分に表しているかはレビューする。

[regenerate.sh](regenerate.sh) は [Aeneas nightly-2026.12.08-0a8562f](https://github.com/AeneasVerif/aeneas/releases/tag/nightly-2026.12.08-0a8562f) と同梱の Charon を使う。Linux の x86_64・aarch64 と Apple Silicon では初回に配布物の SHA-256 を検証し、`$XDG_CACHE_HOME/aeneas`（既定は `~/.cache/aeneas`）に展開する。展開済みなら `AENEAS_DIR` にバイナリがあるディレクトリを指定できる。変換時だけ Charon 対応の Rust nightly を選ぶ。Lean 側の Aeneas は [lakefile.toml](lakefile.toml) で同じコミットに固定している。

## 保証する範囲

`f x ⦃ r => P r ⦄` は、Aeneas のモデルで関数が正常終了し、返り値 `r` が `P` を満たすことを表す。パニックや非停止ではこの条件を満たさない。例えばバージョン上限での `None` は正常な返り値。

| 証明 | Rust の実装に対して示したこと |
| --- | --- |
| [Decimal](LibraryRust/Decimal.lean) | 任意の `u32` の精度と小数桁数を検査し、整数部と小数部の桁数が収まるかを正しく判定する。変更前後の設定に不正があれば `None` を返し、有効なら既存の全桁数を維持できる場合に限り許可する。減算で桁あふれは起きない。 |
| [Record](LibraryRust/Record.lean) | 自動 ID の作成時は消去または空の ID を受け入れる。更新時は既存の ID を優先し、未設定の自動 ID にはレコード ID を使う。入力の空文字は消去に正規化されるので、保存済みの ID が空文字でも更新を拒否する。バイト列から識別子への変換は単射。バージョンは `u64::MAX` でのみ増分を拒否し、それ以外は正確に 1 増える。 |
| [Patch](LibraryRust/Patch.lean) | 最初の一致位置を探し、既存項目はその位置に、新しい項目は末尾に書く。任意の変更列を順に適用した結果が仕様の `foldl put` と一致する。妥当なパッチはキーの一意性、指定しなかった値、表示上の ID を保つ。 |
| [Batch](LibraryRust/Batch.lean) | 既存項目の一括置換はすべての入力を元の行に照らして検査する。成功時は項目の順番を保ち、指定した値に置き換える。`rejection_unchanged` は検査規則やキーの一意性を仮定せず、Rust が `Err` を返せばスライス全体が処理前と等しいことを示す。 |
| [Slots](LibraryRust/Slots.lean) | 使用状況が各枠の占有を正しく表すとき、ループは範囲外アクセスや加算の桁あふれを起こさず停止する。返り値は最小の空き枠で、満杯のときだけ `None` になる。 |
| [Schema](LibraryRust/Schema.lean) | 最初の競合または読み取りエラーで検査を止める。`approval_iff` は、全項目の判定が競合なしで成功した場合に限って削除を許すことを示す。[スキーマの前提条件](../README.md#前提条件) のもとで、削除を許可することと削除後の参照先がすべて存在することが同値になる。 |

### Rust 側で満たす前提

- [PropertyData](../../domain/src/data/property_data.rs) の `RecordField::key` は項目 ID のバイト列を返す。`Replacement` の実装は、値の書き込み可否、型と ID の一致を [replaceCheck](../LibraryDomain/Record.lean) に従って判定し、項目がない場合はエラーを構築できる。
- [パッチの作成処理](../../domain/src/data/record_mutation.rs) が渡す `PropertyValueChange::property_data` は、検証済みの項目 ID と設定・消去の内容を保つ。行の長さと変更件数の和は `usize` に収まる。ID 保持の定理は、重複のない行と仕様の検査に通ったパッチに適用する。
- [Data::update_many_property_data](../../domain/src/data/mod.rs) は、一括置換に入る前に重複した項目 ID を拒否する。重複検査と更新日時の変更は抽出の外にある。
- [PropertyRemoval](../../domain/src/property/schema_mutation.rs) は同じ時点の項目定義と削除対象を使う。`removal_correct` は [本番 SQL から抽出した検索条件の証明](../LibraryDomain/DependencySql.lean) を使う。SQLx がその結果を正しく渡し、項目の所属と削除対象かどうかを正しく読み、同じテナントに残る項目の依存先を取得できることを仮定する。取得順や行の重複は問わない。使われていない側の型情報が原因で余分な行を拾う場合も含む。`removal_scan` と `approval_iff` は、数式の解析などでエラーが返る場合にも成り立つ。

変換に使う rustc、Charon、Aeneas とその標準ライブラリのモデルを信頼する。メモリ確保の失敗やアプリのバイナリ全体は検証対象外。[SQL とトランザクション](../sql-extract/README.md) の検証には別の抽出ツールを使い、`sql_increment` で Rust の版の増分と接続する。上記のアダプター、文字列の構文解析、空き枠の使用状況の構築や実際の DB 動作は、[ドメイン API の差分テストと MySQL テスト](../README.md#rust-と-sql-の確認) で補う。
