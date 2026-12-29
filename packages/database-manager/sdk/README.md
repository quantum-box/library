# database-manager-sdk

管理者が台帳の種類、項目、台帳間の関連を定義するための組み込み用 Rust クレートです。
ホストのプロセス内で Library の `database-manager` を呼び出します。
Library API の起動、gRPC・GraphQL サーバー、`protoc`、オブジェクトストレージの設定は不要です。
ビルド時の DB 接続は不要で、ホストの `DATABASE_URL` も参照しません。

## 組み込み方

ホストも [Library と同じ Rust nightly](../../../rust-toolchain.toml) と SQLx 0.8 系を使います。
現在の共通エラー型は nightly が必要です。SDK は `sqlx::MySqlPool` を再公開しています。

同じリポジトリ内では `path` で参照できます。別のリポジトリから利用するときは
Library の Git リビジョンを固定してください。ホストにも同名のローカルクレートがある場合は、
Git 依存にすると Cargo がソースを区別できます。crates.io には公開していません。

```toml
[dependencies]
database-manager-sdk = { git = "https://github.com/quantum-box/library.git", rev = "<SDKを含むコミットのSHA>" }
```

1. ホストの MySQL / TiDB クラスタに台帳専用の論理 DB を一つ作ります。
   台帳ごとに物理テーブルを作る必要はありません。テナントと台帳の ID でデータを分けます。
2. デプロイ時にその DB を選択した移行用の `MySqlPool` を用意し、
   `database_manager_sdk::migrate(&pool).await?` を実行します。移行用アカウントにはこの DB のスキーマ変更権限が必要です。
   TiDB では管理者が事前に `tidb_enable_check_constraint=ON` を設定します。
3. サービス起動時に同じ DB の読み書き用プールで `database_manager_sdk::verify_schema(&pool).await?` を実行し、
   成功したら `DatabaseManager::from_pool(pool)` に渡します。
   検証は読み取りだけで行い、CHECK の設定、適用に失敗した移行、必要な移行の欠落とチェックサムの違いを調べます。
   ローリング更新中に旧バージョンも接続できるよう、後から追加された移行の成功履歴は許容します。
   通常の台帳操作に必要な権限は `SELECT`、`INSERT`、`UPDATE`、`DELETE` です。
   クライアントを複製してもプールを共有します。SDK は接続先を環境変数から選ばず、起動時に移行を実行しません。
4. ホストで認証・認可したリクエストごとに `manager.session(tenant, actor)?` を作ります。
   `ExecutorAction` はホストの認証済みユーザーを包む型に実装できます。
   [実行可能な例](tests/embedded.rs)に、同じテナントの「備品」と「点検」を関連付ける手順があります。

```rust
use database_manager_sdk::{DatabaseManager, ExecutorAction, PropertyType, TenantId, TypeRelation};

async fn define(manager: &DatabaseManager, tenant: &TenantId, actor: &dyn ExecutorAction)
    -> database_manager_sdk::Result<()>
{
    let session = manager.session(tenant, actor)?;
    let assets = session.create_database("備品").await?;
    let inspections = session.create_database("点検").await?;
    session.add_property(
        inspections.id(), "asset", Some("対象の備品"),
        PropertyType::Relation(TypeRelation::new(assets.id().clone())),
    ).await?;
    Ok(())
}
```

## ホストとの責任分担

- セッションは実行者が認証済みで対象テナントに所属するというホストの判定を受け取り、
  匿名・空の実行者 ID・テナント不一致を拒否します。SDK 自体は認証サービスや IAM に問い合わせません。
  実行者やテナントを利用者の入力だけで組み立てないでください。
- 台帳操作の可否、行ごとの閲覧範囲、関連の両端、履歴、メンバーの所属、外部マスタの存在と権限はホストが確認します。
  `list_databases` はテナント全体、`search_records` は指定した台帳全体が対象です。
  行単位の制限が必要な画面では、そのまま件数やページを返せません。
- 操作は一呼び出しごとに確定します。台帳と複数の項目をまとめて作る場合は、ホスト側で作成済みの ID を保持して再開できるようにします。

## レコードと項目の扱い

- レコード名は `RecordName` を使い、Unicode の文字単位で最大 191 文字です。
  台帳名は従来の `Text` と同じく UTF-8 で 191 バイトまでです。
- `rename_database` で台帳の ID と関連を保ったまま名前を変更できます。
- `definition` は台帳と型付き項目を返します。`PropertyUpdate::metadata` は `None` で維持、
  `Some(None)` で削除、`Some(Some(json))` で置換します。関連や値は表示名が変わっても同じ ID で参照できます。
- `create_record` と `update_record` は `RecordPropertyPatch` を受け取ります。
  更新時は取得したバージョンを必ず渡し、競合したら読み直します。
  省略した値は維持され、`PropertyValueCommand::Clear` で明示的に消せます。
  呼び出し側が ID を指定する `upsert_record` はバージョンを照合しません。
  削除するとそのレコードの版履歴も消えます。同じ ID を使い直すと再び第 1 版から始まるため、
  削除済みの ID を別のレコードに割り当てないでください。
- 再送の可能性がある編集には `patch_record` を使います。同じ実行者が同じ操作 ID・内容で再送すると、
  保存済みの判定を返します。`Ok` の中の `Accepted`、`Conflict`、`Rejected` を判別してください。
  内容を変更して再実行するときは新しい操作 ID が必要です。
  関連値の変更や解除は `patch_record` の再送保証の対象外です。既定の設定では
  `RelationProjectionRequired` が返ります。関連値には版を指定した `update_record` を使い、
  応答が届かなかったら再送前にレコードを読み直してください。
- `get_record`、`search_records`、`find_records` は、1 回の取得で項目定義、レコードの版、値、
  検索件数を同じ時点で読み取ります。読み取り中のトランザクションだけに `REPEATABLE READ` を指定します。
  ページを切り替えたときや関連先の名前を別に取得したときは、新しい変更が反映される場合があります。
- `search_records` は名前の一致で検索し、空文字では ID 順にページを取得します。
  `find_records` は名前の部分一致で新しい順に返します。空文字では全件が対象です。% と _ も文字として扱います。
  `related_records` は同じ台帳の最大 256 件の ID を名前と版に解決します。対象の台帳を必ず認可してください。
  `delete_record_at_version` は取得時の版と一致している場合だけ削除します。参照中の行は削除できません。
  `versions` と `archived_record` で過去の版を参照できます。
- `source_databases` は、指定した台帳を関連先とする項目がある台帳の ID を同じテナントから ID 順に返します。
  まだレコードがなくても候補に含まれます。ホスト側で対象の台帳と各候補の閲覧権限を確認し、
  許可した台帳ごとに `backlinks` を呼ぶと、指定したレコードを参照する行を取得できます。
- 項目定義と値は既存の互換形式にも書き込み、読み取り時は型付きの保存形式を優先します。
  項目数や型変更の制約には既存エンジンのルールが適用されます。
  `from_pool` では台帳ごとに 51 項目です。専用 DB の全プロセスを対応版にそろえた後、
  `DatabaseManager::from_pool_with_extended_properties(pool)` で 256 項目まで使えます。
  先頭 51 項目は互換列も更新し、それ以降の値は `property_values` だけに保存します。DDL は不要です。
  拡張項目がある台帳を旧版や互換モードで扱わないでください。旧版への切り戻しには拡張前のバックアップが必要です。

## マイグレーションと検証

専用 DB は独自の `_sqlx_migrations` を持ちます。別アプリの移行履歴がある DB と共有しないでください。
Library 標準の `tachyon_apps_database_manager` では元の SQL とチェックサムを使用します。
別名の DB では、過去の移行 `20241003055720` にある固定の DB 名だけを外してチェックサムを計算します。
元の移行ファイルは変更しません。SDK の `migrate` と既存の `database_manager::App::migrate` は同じ処理を使います。

```sh
cargo check --locked -p database-manager-sdk --all-targets
cargo test --locked -p database-manager-sdk
```

実 DB のテストには使い捨ての `database_manager_sdk_test` を用意し、
`DEV_DATABASE_URL` を移行用、`DATABASE_URL` を読み書き専用の接続先に設定します。
[CI の手順](../../../.github/workflows/ci.yml)ではアカウントを分けて作成しています。

```sh
cargo test --locked -p database-manager-sdk --test embedded -- --include-ignored
```
