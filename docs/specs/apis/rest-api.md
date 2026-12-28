# REST API 仕様（library）

対象: `apps/api`。最終更新: 2026-05-03

## 1. サービス境界

1. ルート構成は `apps/api/src/router.rs` の `router()` が主幹。
2. `GET /` のヘルスチェック、`GET /version` のバージョン参照を除き、主に `v1beta` ルートとして運用される。
3. OpenAPI と API UI は `apps/api/src/handler/openapi.rs` で公開。
4. GraphQL の本体は同一ホストに `POST /v1/graphql`（実行） / `GET /v1/graphql`（Playground） / `GET /v1/graphql/introspection`（SDL）として存在。
5. 追加で Webhook、公開ドキュメント、WebSocket が同一アプリに共存する。
6. OpenAPI 定義とルータ実装の差分はあり、実装を真実として扱う。

参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/router.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/router.rs)

## 2. 認証・認可

### 2.1 認証

1. `Authorization: Bearer <token>` が優先で処理される。
2. `pk_` プレフィックスは API キー扱いとして `verify_api_key` 経路へ接続される。鍵はそれを発行した組織に対して検証されるため、検証には operator が必要。パスから組織名を取れるルート（`/orgs/`, `/repos/`, `/docs/` を含むもの）はそこから解決し、取れないルート（`/v1/graphql` など）は `x-operator-id` ヘッダを見る。どちらも無い場合は鍵は検証されず匿名として扱われる。
3. 未指定時は匿名扱い（`LibraryExecutorKind::None`）。
4. 開発・テスト環境では `dummy-token` と `x-user-id` の開発フォールバック経路が存在する。本番ではサービス資格情報として `dummy-token` を使用できない。
5. [Tachyon WIF](../integrations/workload-identity.md) は短期 Bearer を `/v1/auth/caller` で検証する。組織名を含まないパスでは `x-operator-id` が必要。組織名とヘッダーの不一致は拒否する。
6. [認証処理の実装](../../../apps/api/src/handler/library_executor_extractor.rs)

### 2.2 テナンシー

1. `x-operator-id` / `x-platform-id` は `LibraryMultiTenancy` のコンテキスト解決で参照される。
2. テナンシー解決はリゾルバとハンドラ位置で取り方が分岐するため、権限制御は各 API の実装側を最優先で確認する。

## 3. 共通レスポンス

### 3.1 正常系

1. JSON ベースのレスポンスは通常 `Json<T>` で返却される。
2. テキスト系は `text/markdown` を返す（公開データの Markdown 取得）。
3. `delete_*` 系は `204 No Content` を返却する実装が基準。
4. WebSocket は HTTP Upgrade 成功時に TCP 切り替えが発生する。

### 3.2 異常系

1. 共通異常コードは主に `400/401/403/404/409/500`。
2. GraphQL と混在させる場合、REST 側の HTTP コードと GraphQL の `errors` は混同しやすいので監視側の分類を分ける。

## 4. REST ルート完全目録

### 4.1 基本系

| Method | Path | 認証 | 出力 | 備考 |
| --- | --- | --- | --- | --- |
| GET | `/` | 不要 | `OK`（文字列） | OpenAPI では `/health` 記載だが実体は root |
| GET | `/version` | 不要 | `{ "version": "x.y.z" }` | パッケージ版を返す |
| GET | `/v1beta/swagger-ui` | 不要 | HTML | OpenAPI UI |
| GET | `/v1beta/redoc` | 不要 | HTML | OpenAPI UI |
| GET | `/v1beta/rapidoc` | 不要 | HTML | OpenAPI UI |
| GET | `/v1beta/api-docs/openapi.json` | 不要 | JSON | OpenAPI 仕様 |

### 4.2 認証

| Method | Path | 入力 | 出力 | 備考 |
| --- | --- | --- | --- | --- |
| POST | `/auth/v1beta/sign-in` | `platform_id`, `access_token`, `allow_sign_up?` | `SignInResponse` | 開発者向け/CLI向けの最初の認証入口 |
参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/auth.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/auth.rs)

### 4.3 Organization / Repo

| Method | Path | 認証 | 主な入力 | 主な出力 | 備考 |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1beta/orgs/{org}` | 必要 | Path: `org` | `OrganizationResponse` | `org` は username |
| POST | `/v1beta/orgs` | 必要 | `CreateOrganizationRequest` | `OrganizationResponse` | 作成成功は 200 or 201 |
| PUT | `/v1beta/orgs/{org}` | 必要 | `UpdateOrganizationRequest` | `OrganizationResponse` | 更新 |
| GET | `/v1beta/repos/{org}/{repo}` | 必要 | Path: `org`,`repo` | `RepoResponse` | 取得 |
| POST | `/v1beta/repos/{org}` | 必要 | `CreateRepoRequest` | `RepoResponse` | 作成 |
| PUT | `/v1beta/repos/{org}/{repo}` | 必要 | `UpdateRepoRequest` | `RepoResponse` | 更新 |
| DELETE | `/v1beta/repos/{org}/{repo}` | 必要 | Path: `org`,`repo` | 空 | 204 |
| PUT | `/v1beta/repos/{org}/{repo}/change-username` | 必要 | `ChangeRepoUsernameRequest` | `RepoResponse` | username 変更 |
| GET | `/v1beta/repos` | 必要 | `org?`,`name?`,`limit?` | `Vec<RepoResponse>` | 所属 organization 内の一覧。対象 org は `org` (username)、省略時は `x-operator-id` で指定。未認証・非所属の場合は空配列 |
参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/organization.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/organization.rs), [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/repository.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/repository.rs)

#### Repo バックエンド

Repo の作成時に `backend.kind` を指定する。値は `database`、`cloudflare_artifacts`、
`data_platform`。省略時は `database`。Repo レスポンスの `backend_kind` で識別する。

| Method | Repo に続くパス | 用途 |
| --- | --- | --- |
| GET | `/markdown` | Artifacts の Markdown パスと現在の commit SHA |
| GET | `/markdown?include_notebooks=true` | サインイン済みで閲覧権限のあるユーザーには `notebooks` にノートブックのパスも返す |
| GET | `/markdown/file?path=...` | UTF-8 の Markdown と編集の基点となる commit SHA |
| GET | `/notebook?path=...` | `notebook`（`language` と `cells`）、commit SHA `head`、編集可否 `can_edit` |
| POST | `/notebooks/import` | 非公開の Git リポジトリに新規のノートブックをまとめて追加 |
| PUT | `/notebook` | `path`、`expected_head`、`message`、`cells` を受け取り、既存ノートブックの更新を `main` にコミット |
| PUT | `/markdown/file` | `path`、`markdown`、`expected_head`、`create` で Markdown を保存 |
| GET | `/dataset` | 固定した DatasetVersion の説明、列定義、参照可能な行数 |
| POST | `/dataset/preview` | 同じ固定版から最大 50 行を参照 |

ノートブックを取得できるのは対象 Repo を閲覧できるサインイン済みユーザーのみ。
公開 Repo でも匿名・サービスアカウントからの一覧には `notebooks` を含めず、
本文のリクエストには 401 を返す。対象は `main` 上の通常ファイルで、
拡張子は `.ipynb`、形式は nbformat 4、上限は 4 MiB。セルのソース、実行番号、
保存済みのテキスト・エラー・PNG・JPEG、Markdown セルの添付画像を返す。
セルごとの出力は最大 2 MiB・128 項目。任意のメタデータや HTML、SVG、
JavaScript などの出力は返さない。一覧、プレビュー、保存結果には `Cache-Control: private, no-store` を付ける。

ノートブックの更新には閲覧権限に加え、対象 Repo の `library:UpdateRepo` が必要。
GET 時の `can_edit` は画面表示のための情報で、PUT 時にサーバーが再度権限を確認する。
次の例は元の先頭セルを保持し、2番目のコードセルを編集して Markdown セルを追加する。

```json
{
  "path": "docs/summary.ipynb",
  "expected_head": "0123456789abcdef0123456789abcdef01234567",
  "message": "売上の集計対象を更新",
  "cells": [
    { "kind": "existing", "index": 0 },
    { "kind": "existing", "index": 1, "source": "sum(sales)" },
    { "kind": "markdown", "source": "## 集計結果" }
  ]
}
```

`cells` は保存後の全セルを順に並べる。既存セルはゼロ始まりの `index` で一度だけ参照し、
本文を変える場合に `source` を渡す。**省略した既存セルは削除される。** 新規セルの `kind` は
`code` または `markdown` で、`source` は必須。出力、添付、メタデータ、コミット作成者は
指定できない。変更したコードセルの出力と実行番号を消去し、残りは元の Git blob から引き継ぐ。
`message` は空白だけを除く1行、前後の空白を除いて最大256文字。リクエストは最大 5 MiB、
保存後のファイルは最大 4 MiB。保存に成功すると GET と同じ形式で新しい `head` と内容を返す。
無変更や無効な編集は 400、取得時の40桁の `expected_head` から `main` が進んだ場合は
409 を返し、上書きしない。

Artifacts の Markdown 保存にも対象 Repo の `library:UpdateRepo` が必要。1ファイル 1 MiB
までの相対 `.md` パスを受け付ける。初回は `create: true` と
`expected_head: null` を指定する。更新には読み取った SHA を渡し、ブランチが変わると
409 を返す。初回保存時に、環境専用の namespace 内に Library の不変 Repo ID で
Cloudflare リポジトリを作る。`apps/api/.env.sample` に設定項目がある。
Git 接続はタグを除いて現在の `main` を取得する。

Data Platform の作成時に `dataset_id` と `version_id` を指定する。Library が
Repo の閲覧を許可したあと、Data Platform が閲覧者の Bearer token と組織を検証し、
`tenant_operations` の用途で認めた版と列を返す。Data Platform が有効な組織が対象。

#### 非公開リポジトリへのノートブックの取り込み

Library Git Server を使う非公開リポジトリを用意します。取り込みにはログイン中のユーザーの閲覧権限と
`library:UpdateRepo` が必要です。匿名アクセスとサービスアカウントでは取り込めません。

[取り込みスクリプト](../../../scripts/import-notebooks.mjs) は Git の指定コミットにある通常ファイルの
`.ipynb` をすべて読みます。最初に Library のチェックアウトから次のコマンドを実行し、
対象のコミットとファイル一覧を確認します。この段階ではネットワークに接続しません。

```sh
node scripts/import-notebooks.mjs --source /path/to/study --ref origin/main
```

出力やメタデータも Git 履歴に残るため、取り込み前に内容と閲覧者を確認してください。
本番の Library に取り込むには、上で表示した40桁のコミット SHA、取り込み先の組織とリポジトリの
ユーザー名、組織 ID を指定します。サインイン済みの Tachyon CLI からユーザートークンをパイプで渡します。

```sh
tachyon auth token | node scripts/import-notebooks.mjs --source /path/to/study \
  --ref "$COMMIT_SHA" --target "$ORG/$REPO" --operator "$ORGANIZATION_ID" --apply
```

取り込み元の Git 履歴や作業中の変更は送りません。全ファイルを取り込み先の `main` に1コミットで追加し、
返された各 Git blob ID を原本と照合します。取り込み後に Cloud の「ファイル」を再読み込みしてください。
取り込みは一度限りです。元のリポジトリと自動同期されません。

`POST /v1beta/repos/{org}/{repo}/notebooks/import` のリクエスト例を示します。

```json
{
  "expected_repo_id": "rp_01hkz3700yt46snfewzpakeyj4",
  "expected_head": null,
  "message": "Import study notes",
  "files": [
    {"path":"notes/start.ipynb","content":"{\"nbformat\":4,\"nbformat_minor\":5,\"metadata\":{},\"cells\":[]}"}
  ]
}
```

- `expected_repo_id` は取得した Repo の `id`、`expected_head` は一覧の `head`（初回は `null`）。
  `message` は空白だけを除く1行、前後の空白を除いて最大256文字。
- 1回に1〜64冊。各 `content` は nbformat 4 の UTF-8 文字列で最大4 MiB、リクエスト全体は JSON で最大5 MiB。
  コードは実行しません。元ファイルをそのまま保存し、閲覧時は `GET /notebook` と同じ表示制限が適用されます。
- 成功時は新しいコミットの `head` と、相対パスを Git blob ID に対応付けた `files` を返します。
  パスの重複や不正なノートブックは 400、保存先の変更、ブランチの更新、既存パスとの競合は 409 で全件中止します。

### 4.4 Data

| Method | Path | 認証 | 主な入力 | 主な出力 | 備考 |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1beta/repos/{org}/{repo}/data/{data_id}` | 必要 | Path: `org`,`repo`,`data_id` | `DataResponse` | 1件取得 |
| GET | `/v1beta/repos/{org}/{repo}/data/{data_id}/relations` | 両側の閲覧権限 | `cursor` | `Relations` | 参照元・参照先を100件ずつ取得 |
| GET | `/v1beta/repos/{org}/{repo}/data/{data_id}/versions` | 編集権限 | `before` | `RecordVersions` | 現在の版と過去の版の見出しを取得 |
| GET | `/v1beta/repos/{org}/{repo}/data/{data_id}/versions/{version}` | 編集権限 | 過去の版番号 | `RecordVersionDetail` | 現在の値との差分、参照先名、復元可否 |
| POST | `/v1beta/repos/{org}/{repo}/data/{data_id}/versions/{version}/restore` | 編集権限 | `expectedRecordVersion` | `RecordVersionHeader` | 新しい版を作成。競合時は409 |
| GET | `/v1beta/repos/{org}/{repo}/data/{data_id}/md` | 必要 | Path: `org`,`repo`,`data_id` | Markdown text | 文字列応答 |
| GET | `/v1beta/repos/{org}/{repo}/data-list` | 必要 | Path: `org`,`repo` / Query: `include_body` | `DataListResponse` | 実装上 offset/limit 参照。RichText は既定で preview |
| GET | `/v1beta/repos/{org}/{repo}/data` | 必要 | Query: `name`, `page`, `page_size` | `DataListResponse` | 条件検索 |
| GET | `/v1beta/repos/{org}/{repo}/data-search` | 公開repoは不要 / private repoは必要 | Query: `bbox`, `lat`,`lng`,`radius_m`, `filter`（複数可）, `q`, `ids`, `sort`, `include_unpublished`, `page`, `page_size` | `DataSearchResponse` | 位置・条件・テキスト検索。ETag / Cache-Control 付き |
| POST | `/v1beta/repos/{org}/{repo}/data` | 必要 | `AddDataRequest` | `DataResponse` | create 系 |
| PUT | `/v1beta/repos/{org}/{repo}/data/{data_id}` | 必要 | `UpdateDataRequest` | `DataResponse` | 更新 |
| DELETE | `/v1beta/repos/{org}/{repo}/data/{data_id}` | 必要 | Path: `org`,`repo`,`data_id` | 空 | 204 |
| GET | `/v1beta/repos/{org}/{repo}/data/parquet` | 必要 | Path: `org`,`repo` | `ParquetResponse` | `presigned_url` |

一覧系（`data-list` / `data`）は RichText プロパティの本文を返さない。
`{"richTextPreview": {"text": ..., "truncated": ...}}` という先頭 200 文字の
プレーンテキストに畳んで返す。一覧は 1 ページ最大 100 件なので、本文をそのまま
載せると 1 レスポンスが際限なく膨らむため。ドキュメント本体が要るときは
1 件取得（`/data/{data_id}`）を使うか、`?include_body=true` を付ける。
後者はエクスポートのように本当に全件の本文が要る用途のためにある。

`DataResponse.recordVersion` は1から始まる10進文字列。BIGINT の精度を保つため、
JavaScript の number に変換せず、そのまま扱う。PUT の `expected_record_version`
に読み取り時の版番号を渡すと、現在の版と一致したときだけ更新する。省略した場合は
従来の更新動作を維持する。更新に成功すると版番号が1増え、更新直前の値が履歴に残る。

たとえば第7版を表示中に第3版へ戻すときは、`GET .../versions/3` で
`current.recordVersion`、`properties`、`compatible` を確認し、
`POST .../versions/3/restore` に `{"expectedRecordVersion":"7"}` を渡す。
成功すると第8版ができ、第7版も履歴に残る。409 のときは差分を読み直してから判断する。
`nextBefore` と `nextCursor` はそれぞれ次ページの `before` と `cursor` に渡す。
詳しくは [レコードの関連と変更履歴](../operations/record-history-and-links.md) を参照。

`DataResponse.url` は当該ドキュメントを Library Client（`apps/client`）で
開く絶対 URL。オリジンは環境変数 `LIBRARY_CLIENT_BASE_URL` から取得する
（本番は `https://app.txlibrary.com`）。利用側が UI の URL 構造を
ハードコードしなくて済むよう、`/md` 系エンドポイントの YAML frontmatter でも
同じ値を `url` キーで返す。

この `url` は常に Library Client を指し、旧 web アプリ（`apps/web` /
`/v1beta/{org}/{repo}/data/{dataId}`）は指さない。API が返す `url` に従う
利用側は、v1 の縮退時に追加の移行を要さない。

`data-search` は地図・一覧クライアント向けの検索で、`DataResponse` に
地点からの距離 `distanceMeters` を加えて返す。例：札幌駅から近いホームセンターで、
大型犬可のもの。

```text
GET /v1beta/repos/{org}/{repo}/data-search?lat=43.0687&lng=141.3508&radius_m=10000
    &filter=category:home_center&filter=large_dog_allowed:true
```

- `bbox` は `minLng,minLat,maxLng,maxLat`（GeoJSON順）。`lat`/`lng` は必ず組で渡す。
- `filter` は `key:value`（`|` で OR）、`key>=n`、`key<=n`。複数指定は AND。
  Select は選択肢 ID・key・表示名のいずれでもよく、存在しない選択肢は 0 件になる。
  Boolean は値なしを `false` と扱う。Location と RichText は絞り込めない。
- `publication_status`（Select なら key `published`、Boolean なら `true`）を
  持つ Repo では、公開レコードだけを返す。下書きを含めるには
  `include_unpublished=true` と Repo の編集権限が要る。
- 公開 Repo への匿名アクセスは `Cache-Control: public, max-age=60` で返す。
  `If-None-Match` に前回の `ETag` を送ると、変更がなければ 304 になる。
- サーバー側の索引は、Database のリビジョンが変わった次の検索で作り直す。
  詳細と今後の拡張条件は
  [ADR-0011](../decisions/ADR-0011-data-search-index.md)。

参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/data.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/data.rs), [apps/api/src/handler/data_search.rs](../../../apps/api/src/handler/data_search.rs)

#### Database ブランチと変更提案

| Method | Path | 主な入力 | 出力 |
| --- | --- | --- | --- |
| GET | `/v1beta/repos/{org}/{repo}/branches` | `page` は1から。1ページ25件まで | `BranchPage` |
| POST | `/v1beta/repos/{org}/{repo}/branches` | `name`、任意の `dataId` と `baseVersion` | `BranchDetail` |
| GET | `/v1beta/repos/{org}/{repo}/branches/{branch_id}` | 対象のブランチ ID | `BranchDetail` |
| POST | `/v1beta/repos/{org}/{repo}/branches/{branch_id}/records` | `expectedRevision` と `operation`（`edit` / `remove` / `resolve`） | `BranchDetail` |
| POST | `/v1beta/repos/{org}/{repo}/branches/{branch_id}/actions` | `expectedRevision` と `action`（`submit` / `comment` / `request_changes` / `approve` / `merge` / `close`） | `BranchDetail` |

提案の所有元と全参加リポジトリの編集権限が必要。レスポンスは `private, no-store`。
書き込みには表示した `branch.revision` を10進文字列で渡し、409 の場合は差分を再取得する。
承認者と作成者は異なる必要がある。マージで作られた版では、履歴一覧の各見出しに
閲覧可能な提案の `proposal`（`repo`、`branchId`、`title`）が付く。
[操作例と競合解決](../operations/record-branches.md)も参照。

### 4.5 Property / Source

Relation 列を追加するときは、対象 Repo の `databases[0]` を参照先に指定する。
たとえば `POST .../properties` に
`{"name":"reviewer","display_name":"確認者","property_type":"relation","database_id":"<参照先のDatabase ID>"}`
を渡す。レコードには `{"property_id":"<列のID>","value":{"relation":["<参照先のレコードID>"]}}`
を渡す。名前を変更してもリンクは維持される。リンクをすべて外すには
`{"relation":[]}` を指定する。更新対象からこの列を省くと、既存のリンクを維持する。
通常の Relation が参照するレコードの削除は409になるため、先に参照元のリンクを解除する。

レコードの作成、更新、upsert では、型に応じて次の形式を使う。

| 列の型 | `value` の例 | 保存時の扱い |
| --- | --- | --- |
| Relation | `{"relation":["<ID 1>","<ID 2>"]}` | 参照先を検証し、ID 順に保存する。重複は拒否する |
| Select | `{"optionId":"<選択肢ID>"}` | 列に登録済みの選択肢を1つ指定する |
| MultiSelect | `["<選択肢ID>"]` | 文字列の配列を使う。空配列で選択を解除する |
| Location | `{"location":{"latitude":35.5,"longitude":139.75}}` | 緯度と経度を数値で指定する。範囲外の座標は拒否する |

ID の配列に数値、オブジェクト、null などが混在した場合は、リクエスト全体が400になる。
一部の ID だけが保存されたり、版番号が進んだりすることはない。

| Method | Path | 認証 | 主な入力 | 主な出力 | 備考 |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1beta/repos/{org}/{repo}/properties` | 必要 | Path: `org`,`repo` | `Vec<PropertyResponse>` | 一覧 |
| POST | `/v1beta/repos/{org}/{repo}/properties` | 必要 | `AddPropertyRequest` | `PropertyResponse` | `html` は廃止警告が入りうる |
| GET | `/v1beta/repos/{org}/{repo}/properties/{property_id}` | 必要 | Path: `org`,`repo`,`property_id` | `PropertyResponse` |  |
| PUT | `/v1beta/repos/{org}/{repo}/properties/{property_id}` | 必要 | `UpdatePropertyRequest` | `PropertyResponse` |  |
| DELETE | `/v1beta/repos/{org}/{repo}/properties/{property_id}` | 必要 | Path: `org`,`repo`,`property_id` | 空 | 204 |
| GET | `/v1beta/repos/{org}/{repo}/sources` | 必要 | Path: `org`,`repo` | `Vec<SourceResponse>` | 一覧 |
| POST | `/v1beta/repos/{org}/{repo}/sources` | 必要 | `CreateSourceRequest` | `SourceResponse` | 201 |
| GET | `/v1beta/repos/{org}/{repo}/sources/{source_id}` | 必要 | Path: `org`,`repo`,`source_id` | `SourceResponse` |  |
| PUT | `/v1beta/repos/{org}/{repo}/sources/{source_id}` | 必要 | `UpdateSourceRequest` | `SourceResponse` |  |
| DELETE | `/v1beta/repos/{org}/{repo}/sources/{source_id}` | 必要 | Path: `org`,`repo`,`source_id` | 空 | 204 |
参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/property.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/property.rs), [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/source.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/source.rs)

### 4.6 Global ID / 補助 / 公開

| Method | Path | 認証 | 出力 | 備考 |
| --- | --- | --- | --- | --- |
| GET | `/v1beta/global-id-mapping` | 必要 | `GlobalIdMappingResponse` | `system`,`code` query |
| GET | `/docs/{org}/{repo}` | 公開repoは不要 / private repoは必要 | HTML | page/page_size 対応の Docs 一覧 |
| GET | `/docs/{org}/{repo}/{data_id}` | 公開repoは不要 / private repoは必要 | HTML | data_id canonical の Docs ページ |
| GET | `/docs/{org}/{repo}/{data_id}/md` | 公開repoは不要 / private repoは必要 | Markdown | YAML frontmatter 付き（`id` / `title` / `url`）。検索/埋め込み/外部 index 用 |
参照: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/global_id_mapping.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/global_id_mapping.rs), [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/docs.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/docs.rs)

## 5. 変更差分（実装ベース）

1. `OpenAPI` 側では `GET /health` と記載されるケースがあるが、実際の実装は `GET /`。
2. 作成系の成功コードは仕様定義とズレる場合があり、`200/201` を許容する実装寄りクライアントが必要。
3. `delete_*` 成功時の `204` について、GraphQL 経由では `Boolean` 結果として吸収される場合がある。
4. Webhook 受理後、署名検証失敗時でも `queued` 系イベントが返る経路があるため監査設計が必須。
5. 追加経路 `POST /webhooks/:provider`, `POST /webhooks/:provider/:endpoint_id` は `OpenAPI` に含まれないが公開される。`GET /ws/collab/:document_key` は Non-GA / experimental のため標準環境では登録せず、検証環境でのみ `LIBRARY_COLLAB_WS_ENABLED=true` により有効化する。
6. 詳細は [implementation-notes.md](/Users/takanorifukuyama/git/github.com/quantum-box/library/docs/specs/implementation-notes.md) へ常時追記。

## 6. 主要DTO参照

1. 入力/応答型: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/types.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/types.rs)
2. OpenAPI: [/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/openapi.rs](/Users/takanorifukuyama/git/github.com/quantum-box/library/apps/api/src/handler/openapi.rs)
