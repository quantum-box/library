# database context

[![hackmd-github-sync-badge](https://hackmd.io/7bD-N3V5RAq7MRGn9pHd9A/badge)](https://hackmd.io/7bD-N3V5RAq7MRGn9pHd9A)


テナントごとに、利用者が定義した項目とレコードを管理する。

Rustアプリケーションに組み込む場合は [database-manager-sdk](sdk/README.md) を使う。
ホストが持つSQLxの接続プールを受け取り、台帳、型付きの項目、関連、レコードとその履歴を扱う。
Library APIの起動やProtocol Buffersのコード生成は不要。

## usecase

```plantuml
skinparam actorStyle awesome
left to right direction

actor user
actor application

rectangle "database action" {
    usecase "新規DB作成" as create_database
    usecase "プロパティ追加" as add_property
    usecase "プロパティタイプ選択" as choose_property_type
    usecase "データベース定義を見る" as get_database_definition

    usecase "データ追加" as add_data
    usecase "データ更新" as update_data
}

user --> create_database                
user --> add_property
user --> choose_property_type
user --> add_data
user --> update_data

```

## ドメインモデル

`Database` は一つのテナントに属する。項目の定義を変更する操作と、レコードに値を入力する操作には、それぞれ異なる制約がある。両者は `PropertyId` で対応づける。表示名や保存先の列番号が変わっても、数式や関連は同じ ID を参照する。

| 概念 | 役割 |
| --- | --- |
| [PropertyDefinition](domain/src/property/definition.rs) | 項目の ID、API キー、表示名、型とその設定を保持する。未対応の型やバージョンも読み取り専用で保持できる。 |
| [Property](domain/src/property/mod.rs) | 対応している型の定義をアプリケーションで扱う。型と設定は [PropertyType](domain/src/property/property_type.rs) が表し、保存処理でも同じ型を `PropertyConfig` という名前で使う。 |
| [Data](domain/src/data/mod.rs) | 1 件のレコード。名前、バージョン、日時と、項目ごとに最大 1 個の値を持つ。未入力の項目は省略できる。 |
| [PropertyData](domain/src/data/property_data.rs) | `PropertyId` と値の組。未設定、型が分かる値、未対応の値を区別する。 |
| [PropertyValueCommand](domain/src/data/property_value_command.rs) | 利用者の入力。型付きの値を指定するか、`Clear` で値を消す。パッチから省略した項目は保持する。 |

### 項目の定義を変更する

[PropertySchema](domain/src/property/schema_mutation.rs) は同じテナント・データベースの定義を使って、キーの重複、ID 項目の個数、数式の参照先と循環を検査する。日付のみと日時の切り替え、保存済みの値を表せなくする小数の桁数変更、選択肢 ID の削除は通常の更新では行えない。

たとえば「1 人分の原価」を「原価合計 ÷ 人数」と定義した場合、先に数式を変更するか削除するまで「人数」を削除できない。「原価合計」が明細の「単価」を集計する場合は、明細への関連と集計先の「単価」も保護される。集計を作成・変更するときは、保存処理が参照元と参照先のデータベースを ID 順でロックし、確定前に両方の定義を検査する。

### レコードを保存する

[RecordWriter](src/usecase/record_writer.rs) は追加、更新、Upsert で共通の [作成・更新処理](domain/src/data/record_mutation.rs) を使う。入力を定義に照らして検証し、反映後のレコードと保存する変更を同じ値から作る。関連先の検査を通過した変更を一つのトランザクションで保存する。

- 自動生成の ID 項目は作成時に `DataId` を採用する。手入力の ID も含め、保存済みの ID は変更・消去できない。更新時の空文字は消去とみなし、保存済みの値が空文字でも拒否する。
- 通常の関連で空配列を指定すると、関連先が 0 件の値になる。親ページの空配列は親なしを表す。重複した関連先は受け付けない。
- 数式と集計は読み出し時に評価する。計算結果や未対応の値を更新コマンドに変換しようとするとエラーになる。
- 従来の文字列入力も型付き入力と同じ規則を通す。保存済みの関連の CSV には先頭にデータベース ID があるので、[復元専用の処理](domain/src/property/kernel/legacy.rs) で読み取る。

### Rust から値を扱うとき

- `PropertyData::value()` は `Option<&PropertyDataValue>` を返す。未設定と未対応の区別が必要な場合は `envelope()` を確認する。
- 値の種類は `PropertyDataValue::kind()` で調べる。選択肢や関連先などの設定は `Property::property_type()` から取得する。
- 値を再入力する場合は `PropertyData::into_command()` または `PropertyValueCommand::try_from(value)` で変換し、エラーを呼び出し元に返す。
- `CreateRecordCommand` と `PatchRecordCommand` は `plan` で作る。検証済みの内容は `record()` と `changes()` で参照できる。

### 保存形式とテスト

従来の `fields.field_num` は `data.value0` から `data.value50` までの **51 枠** を指す。未対応の項目も枠を使用する。移行中の保存方式では、`fields` の型キー・バージョン・設定と `property_values` の値を使う。読み書きの切り替えは [定義](src/property_definition_rollout.rs) と [値](src/property_value_rollout.rs) で個別に管理する。

項目の削除時には、削除前のレコードを履歴に保存し、対象の列を空にしてから枠を解放する。全項目を一括削除した場合も、各レコードのバージョンはその操作で 1 回進む。すでに項目がないときは履歴もバージョンも変わらない。

入力と更新の規則は [ドメインのテスト](domain/tests/property_data_contract.rs) で確認できる。保存方式ごとの動作と同時更新は [数値・集計](tests/numeric_properties.rs) と [スキーマの並行更新](tests/property_schema_concurrency.rs) の MySQL テストで確認する。

### Lean による形式検証

[SQL とトランザクションの検証](formal/sql-extract/README.md) では、通常のレコード更新と項目削除時の参照元検索から SQL とバインド順を抽出する。テナント・DB の境界、二重書き込み、コミット前の失敗、同じ版に対する競合を検証する。抽出結果の照合は `cargo test --locked -p library-sql-extract` で実行できる。

[本番の Rust コード](domain/src/rules.rs) を Charon と Aeneas で Lean に変換する。項目の検索、パッチの適用、一括置換のループに加え、小数、ID、レコードのバージョン、空き枠、項目削除の判定を検証する。[導入手順と証明範囲](formal/aeneas/README.md) を参照。

```sh
packages/database-manager/formal/aeneas/check.sh
```

[レコード全体や操作列の仕様](formal/README.md) も Lean で検査し、実際のドメイン API と照合できる。次のコマンドは `elan` があれば実行できる。

```sh
cargo test --locked -p database_domain --test lean_conformance -- --include-ignored --nocapture
```

## 初期の設計資料

以下の図は [Salesforce のマルチテナント設計の解説](https://www.publickey1.jp/blog/09/3_2.html) を参考にした初期案。現在のテーブル定義は [マイグレーション](migrations) を参照。

### Overview

```plantuml
left to right direction

rectangle MetadataTable {
    entity Objects {
        カスタムオブジェクト用のメタデータ
        ---
        Id(ObjectId)
        TenantId
        ObjectName
    }

    entity Fields {
        カスタム項目用のメタデータ
        ---
        Id(FieldId)
        TenantId
        ObjectId
        FieldName
        Datatype
        IsIndexed
        FieldNum
    }   
}

rectangle Datatable{
    entity Data {
        カスタムオブジェクトの構造化データを\n格納する大容量ヒープストレージ
        ---
        Id
        TenantId
        ObjectId
        Name
        Value0(可変長文字列)
        Value1
        Value2
        Value3
        ...
    }

    entity Clobs {
        カスタムオブジェクトの非構造化データを\n格納する大容量ヒープストレージ
    }
}

rectangle PiovotTable {
    entity  Indexes {
        一意でないインデックスを\n格納するピボットテーブル
    }
}


Objects --> Data
Fields --> Data
Clobs -right-> Data

Indexes -up-> Data

```

### ERD

```plantuml

hide method
entity Objects {
    Id(ObjectId)
    TenantId
    ObjectName
}

entity Fields {
    Id(FieldId)
    TenantId
    ObjectId
    FieldName
    Datatype
    IsIndexed
    FieldNum
}  
entity Data {
    Id
    TenantId
    ObjectId
    Name
    Value0(可変長文字列)
    Value1
    Value2
    Value3
    ...
}

entity Clobs {
}

entity Indexes {
    id
    TenantId
    ObjectId
    FieldNum
}

entity Relationships {
    Id
    TenantId
    ObjectId
    RelationId
    TargetObjectId
}

Data }|--|| Objects
Fields }|--|| Objects
Indexes }|--|| Data
Relationships }|--|| Data

```

シェア
https://chat.openai.com/share/59d08e3e-ce0a-4646-93ab-df46c549fbb8

Chat
https://chat.openai.com/c/87a93ac1-886e-49ee-a5a5-1b40f7f88fd0
