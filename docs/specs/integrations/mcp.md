# MCP 連携仕様

対象: Library の org / repo / Data / Property / Source を MCP client から読み書きするための JSON-RPC endpoint。

Claude Code / Codex 向けの接続設定とスキルは [Library plugin](../../../plugins/library/README.md) として同梱している。

基本ワークフローの対応範囲と監査結果は [MCPツール対応範囲](mcp-coverage.md) を参照。所属org discovery、private Dataの認可、型付き編集を同じ接続で扱う。

## 1. Endpoint

2 種類の transport を提供する。どちらも同じ tool set・同じ認証規則で動く。

| Transport | Endpoint | 状態 | 用途 |
| --- | --- | --- | --- |
| HTTP (Streamable) | `POST /mcp` | GA | 1 往復で完結する client |
| HTTP + SSE | `GET /sse` + `POST /messages` | **Non-GA / 既定 off** | 長寿命の event stream を前提とする旧来の client |

共通の性質:

- Protocol: JSON-RPC 2.0
- 認証: 本番は `MCP_AUTH_REQUIRED=true` で Bearer token 必須。off の環境では optional
- 匿名アクセス: `POST /mcp/public` で public repo を読み取り専用で公開する
- 認証後アクセス範囲: 既存 usecase / policy check が許可する Data 操作

private repo は既存の `ViewDataList` / `SearchData` / `ViewData` usecase 側の権限判定で拒否する。MCP endpoint 独自の bypass は持たない。

### SSE transport

#### GA status

1. 判断: **Non-GA / experimental**。
2. 標準環境では `/sse` `/mcp/sse` `/messages` `/mcp/messages` を router に登録しない。
3. 常駐 process を持つ環境でのみ `LIBRARY_MCP_SSE_ENABLED=true` を明示して有効化する。
4. `POST /mcp` は無条件に登録される。1 往復で完結する MCP client はすべてそちらで足りる。

**現行の Lambda 配信では動作しない。** Lambda の実行環境は 1 インスタンスにつき同時 1 リクエストであり、`GET /sse` の stream を保持しているインスタンスはその間占有される。したがって `POST /messages` は必ず別インスタンスに振られ、そこには session table も stream も無い。応答の受け渡しが成立しない。

Lambda の `InvokeMode` を `RESPONSE_STREAM` にすれば byte は流れるようになるが、この配送問題は解決しない。tachyon-apps の ADR-0008 も、常時接続 origin は Lambda に載せず Cloudflare Durable Objects や常駐 compute で扱うと決めている。

GA に上げる場合の完了条件:

1. session と stream が同一 process に着地することが保証される配信形態を用意する（Durable Object のような session id で名前解決できる常駐 origin）。
2. その配信経路で `GET /sse` → `POST /messages` の往復を実機で検証する。
3. 複数 client の同時接続と再接続を検証する。

#### 仕組み

Streamable HTTP より前の MCP client は、event stream を開いてから request を別 endpoint に送る 2 endpoint 構成を期待する。

1. client が `GET /sse` を開く
2. server が `endpoint` event で post 先 URL (`/messages?sessionId=…`) を返す
3. client は JSON-RPC request を `POST /messages?sessionId=…` に送る
4. response は POST の body ではなく `GET /sse` の stream に流れる

route は `/sse` と `/mcp/sse`、`/messages` と `/mcp/messages` の両方を受ける。client によって MCP server の base path の解釈が違うため、どちらの綴りでも到達できる。

`endpoint` event が返す URL は既定で相対パスなので、client は自分が開いた SSE URL を基準に解決する。stream と messages を別ホストで終端する構成では `MCP_SSE_MESSAGE_ENDPOINT` に絶対 URL を設定する。

認証には stream を開いたときの `Authorization` と `x-operator-id` を session に保持し、メッセージごとに検証する。`POST /messages` で新しい `Authorization` を指定した場合は session のテナントを引き継がない。

同時に開ける session 数は 1024 で頭打ちにしてある。session table は process global で、`MCP_AUTH_REQUIRED` が off なら無認証で到達できるため。stream が切れた session は登録から外れる。

両 transport は `dispatch_rpc` を共有して認証と実行を行う。どの tool に credential が要るかが transport 間でずれることはない。

## 2. OAuth / Protected Resource Metadata

本番では `https://api.txlibrary.com/mcp` と `https://library-api.txcloud.app/mcp` を別々の OAuth2Resource として登録する。各 URL の metadata とトークンの `aud` は接続先に一致させる。接続先を切り替えたときは再認証する。会社ごとのトークン交換先はどちらも `https://library-api.txcloud.app`。新しいドメインの登録は API の切り替え前に済ませる。

MCP client が認証へ進めるように、次の discovery endpoint を公開する。

- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-protected-resource/mcp`

未認証で保護された tool を呼んだ場合、または `MCP_AUTH_REQUIRED=true` の場合、`POST /mcp` は `401 Unauthorized` と次の `WWW-Authenticate` challenge を返す。

```http
WWW-Authenticate: Bearer resource_metadata="https://{host}/.well-known/oauth-protected-resource"
```

MCP client は最初の `initialize` が `401` を返すかどうかで OAuth の要否を判定する。`200` を返すと「認証なし」のサーバーとして登録されるため、本番は `MCP_AUTH_REQUIRED=true` にする。

### 匿名の読み取り: `POST /mcp/public`

同じ URL では OAuth の案内と匿名接続を両立できないため、匿名用の URL を分けている。

- `MCP_AUTH_REQUIRED` に関わらず、認証なしで接続できる。
- public repo の読み取りだけができる。`Authorization` header は無視するので、所有者の token を付けても private repo は読めない。
- 認証が必要な tool と書き込み tool は一覧に出さない。呼んだ場合は `401` ではなく JSON-RPC error `-32001` を返し、`/mcp` への接続を案内する。

Lambda Function URL は `WWW-Authenticate` を `x-amzn-remapped-www-authenticate` に改名する。本番ではこの header が client に届かず、client は `/.well-known/oauth-protected-resource/mcp` を直接参照して認可サーバーを見つける。

設定:

| 環境変数 | 用途 |
| --- | --- |
| `MCP_AUTH_REQUIRED` | `true` / `1` の場合、`initialize` / `tools/list` を含む MCP endpoint 全体で認証を要求する |
| `MCP_RESOURCE_URL` | protected resource metadata の `resource`。未指定時は `{LIBRARY_API_BASE_URL}/mcp` |
| `MCP_RESOURCE_ALIAS_URL` | 本番の独自ドメイン用の `https://{host}/mcp`。プロキシが上書きする `X-Forwarded-Host`（なければ `Host`）がこのホストに一致するときだけ使う。認証案内は同じホストの `/.well-known/oauth-protected-resource/mcp` を指す |
| `MCP_RESOURCE_METADATA_URL` | `WWW-Authenticate` に載せる metadata URL。未指定時は `{LIBRARY_API_BASE_URL}/.well-known/oauth-protected-resource` |
| `MCP_AUTHORIZATION_SERVER` | 設定するとTachyon OAuth検証を有効化する。信頼するHTTPS issuerを一つ指定。未設定時、従来のLibrary OAuth facade は `LIBRARY_LEGACY_MCP_OAUTH_SERVER=true` のときだけ動き、それ以外は410を返す |
| `LIBRARY_LEGACY_MCP_OAUTH_SERVER` | `true` のときだけ従来の `/mcp/oauth/*` facade を有効にする（ローカル開発用）。外部モード中は無視する。既定 off |
| `MCP_AUTHORIZATION_SERVERS` | 上記の別名（優先）。現在は一つのissuerのみ対応。複数・空値は認証を拒否する |
| `MCP_OAUTH_JWKS_URL` | 外部モードで必須。信頼するTachyon discoveryの `jwks_uri` を管理者が確認して指定するHTTPS URL |
| `MCP_SCOPES_SUPPORTED` | 旧モードのscopes。外部モードは `openid,profile,email,mcp:read,mcp:write` を固定で案内する |
| `MCP_OAUTH_ISSUER` | Library MCP OAuth facade の issuer。未指定時は `{LIBRARY_API_BASE_URL}/mcp/oauth` |
| `MCP_COGNITO_CLIENT_ID` | MCP OAuth facade が Cognito `USER_PASSWORD_AUTH` に使う client id。`COGNITO_CLIENT_ID` / `VITE_COGNITO_CLIENT_ID` も fallback として読む |
| `MCP_COGNITO_CLIENT_SECRET` | Cognito client secret。未指定時は `SECRET_HASH` を送らない。`COGNITO_CLIENT_SECRET` も fallback として読む。frontend に公開される `VITE_*` からは読まない |
| `MCP_COGNITO_REGION` | Cognito region。未指定時は `ap-northeast-1` |
| `LIBRARY_MCP_SSE_ENABLED` | `true` の場合のみ SSE transport の route を登録する。既定 off |
| `MCP_SSE_MESSAGE_ENDPOINT` | SSE transport の `endpoint` event が返す post 先。未指定時は相対パス `/messages` |

### Tachyon WIF によるサービスアカウント接続

[Tachyon WIF](workload-identity.md) で交換した短期 Bearer は OAuth 有効時も利用できる。`initialize` や `tools/list`、`get_me` では `x-operator-id` を指定する。ツールの実行時にバインディングと IAM ポリシーを確認する。`/mcp/public` は匿名のまま。

### Tachyonへの切替

外部モードではTachyon発行access tokenのRS256署名、kid、issuer、exp、nbf、Libraryのresource URLと一致するaudienceを検証する。同じtokenをSDKでも検証し、返されたユーザーIDとsubが一致することを確認する。その後は従来の組織所属とデータアクセス権を適用する。APIキーの組織指定・ポリシー検証は維持する。

`mcp:read` は読取ツール、`mcp:write` は変更ツールに対応する。一方のscopeからもう一方を推定しない。scope不足のツールは一覧から除外し、直接呼出しは `403` と `insufficient_scope` challengeを返す。`openid` / `profile` / `email` は Tachyon 側の同意・ID 用途であり、Library MCP のツール認可には使わない。

JWKSは最大5分キャッシュする。未知のkidや期限切れキャッシュの取得失敗は認証を拒否するため、鍵ローテーション時は新しい公開鍵を5分以上前に公開する。tokenヘッダーのjku/x5uやJWKS HTTPリダイレクトは使用しない。

切替手順:

1. Tachyonのform/public client対応をデプロイし、Library resource向けaudienceの発行・refresh時の維持を実装・検証する。現在確認済みのTachyonコードはaudにclient_idを設定しており、そのtokenはLibraryの外部モードでは拒否される。
2. Previewで `MCP_AUTHORIZATION_SERVER`、`MCP_OAUTH_JWKS_URL`、正規の `MCP_RESOURCE_URL` とmetadata URLを設定する。issuer/JWKS/resourceはHTTPSを必須とする。
3. 実MCPクライアントで再登録・再認可し、読取・変更・scope不足・別resource・権限外組織の動作を確認する。Tachyon側の複数インスタンスをまたぐ認可コード・callback/consent replay防止も別途確認する。
4. 本番設定を切り替える。外部モードではLibraryの旧discoveryと `/mcp/oauth/register`・`authorize`・`token` は410になる。旧Cognito tokenは新しい検証条件を満たさず拒否されるため、再認可が必要。
5. 本番の接続確認後に旧OAuth実装を削除する。切戻しは外部モードの環境変数を解除するが、旧プロセス内登録情報は復元されないため再登録する。

### 会社の選択と token の交換

MCP クライアントと CLI の token は Library を宛先とし、Tachyon の API には送らない。Library は会社（組織のテナント）ごとに、この token と自分の workload の証明を Tachyon の `/oauth2/token` で 5 分以内の token に交換し、その token で本人の権限を確かめる（tachyon ADR-0166、TACHYON Field と同じ方式）。

- 使える会社は、サインインの同意画面で選んだ会社だけ。候補には、本人が所属し、`tachyon` の配下（何階層下でも）にある会社が出る。
- Tachyon は交換のたびに同意と所属を確かめ、権限の確認のたびに所属とポリシーを確かめる。会社ごとの委任の同意（tachyon ADR-0177）や個別の許可は要らない。
- 選んでいない会社の操作は `Forbidden` で断り、`list_orgs` にも出さない。後から会社を足すには、接続し直して選ぶ。
- 所属を外されると次の確認から断られる。交換済みの token が残っていても使えない。
- 交換できないときに、Library のサービスアカウントで代わりに確かめることはしない。
- 組織は作れない。作る権限の確認は会社を指定しないので、会社を選んだ接続では断られる。確認を通っても、Tachyon は作る操作に本人の credential を求めるが、この token は Tachyon に送らず、交換した token も権限の確認にしか使えない。会社を選ぶ前の接続でも同じ。そのため `create_org` を `tools/list` から外し、直接呼ばれたときは Library の画面で作るよう案内する。

| token | 操作する会社 | 確かめ方 |
| --- | --- | --- |
| Library 宛てではない（Web、v2、API キー、WIF） | 問わない | 本人の credential をそのまま使う |
| Library 宛て、会社を選んでいる | 選んだ会社 | 交換した token |
| Library 宛て、会社を選んでいる | それ以外 | 断る |
| Library 宛て、会社を選ぶ前の接続 | 問わない | 従来どおり Library が委任評価で確かめる |

この表は `packages/verified_org_scope` の `caller_route` で、Verus で証明している。

交換の登録は [tachyon.yaml](../../../tachyon.yaml) の `library-api` と `library-mcp`（`OAuth2Resource`）。main に入ると本番のデプロイが適用する。元に戻すには `library-mcp` から `exchange` を外す。以後のサインインは会社を選ばず、表の最後の行になる。

委任評価に頼る従来の経路は、会社を選ぶ前の接続が残っている間だけ使う。`/v1/auth/policies/check-for-user` を MCP と CLI の利用者について呼ばなくなったことを確かめてから消す。

以下は未切替環境にのみ残す従来経路である。

Library MCP OAuth facade は Dynamic Client Registration を受け付け、`/mcp/oauth/authorize` で Library login form を出す。入力された credential は Cognito `USER_PASSWORD_AUTH` で検証し、token endpoint は Cognito の実 access token を MCP client に返す。

## 3. 対応メソッド

### `initialize`

MCP server 情報と tools capability を返す。

### `tools/list`

各ツールは表示名を `title` と `annotations.title` の両方で返す（Claude の Connectors Directory の掲載条件）。ツールを追加するときは `tool_title` にも表示名を足す。

匿名接続のカタログにも次の読み取りツールが表示される。`get_me`、`list_orgs`、`search_repos`、ブランチの一覧・詳細を実行するには認証が必要。

- `get_me`
- `list_orgs`
- `get_org`
- `list_repos`
- `search_repos`
- `get_repo`
- `list_data`
- `search_data`
- `get_data`
- `list_record_branches`
- `get_record_branch`
- `list_properties`
- `get_property`
- `list_sources`
- `get_source`

書き込み可能な接続では次のツールも表示される。

- `create_org`（MCP クライアントのサインインでつないだ接続には表示しない。[会社の選択と token の交換](#会社の選択と-token-の交換)）
- `update_org`
- `create_repo`
- `update_repo`
- `rename_repo`
- `delete_repo`
- `create_data`
- `update_data`
- `upsert_data`
- `delete_data`
- `create_record_branch`
- `edit_record_branch`
- `review_record_branch`
- `create_share_link`
- `list_share_links`（操作自体は読み取り専用）
- `revoke_share_link`
- `upload_image`
- `upload_media`
- `create_property`
- `update_property`
- `delete_property`
- `create_source`
- `update_source`
- `delete_source`

### `tools/call`

`params.name` で tool 名を指定し、`params.arguments` に tool ごとの入力を渡す。

## 4. Tools

### `list_data`

public repo、または呼び出し元にread権限があるprivate repoのData一覧を返す。

入力:

```json
{
  "org": "org-slug",
  "repo": "repo-slug",
  "page": 1,
  "page_size": 20
}
```

### `search_data`

read権限のあるrepo内でData名の完全一致検索を行う。空の`query`は一覧取得。全文検索ではない。

入力:

```json
{
  "org": "org-slug",
  "repo": "repo-slug",
  "query": "keyword",
  "page": 1,
  "page_size": 20
}
```

### `get_data`

read権限のあるDataをMarkdownと型付き`property_data`で取得する。`url`と文字列`record_version`も返す。既存の`id` / `title` / `markdown`は維持する。

入力:

```json
{
  "org": "org-slug",
  "repo": "repo-slug",
  "data_id": "data_xxx"
}
```

関連の取得には `include_relations: true` を使う。編集者は `include_versions: true` で履歴と作成元の提案、`compare_version: "3"` で第3版と現在の差分を取得できる。復元には `update_data` で `restore_version` と `expected_record_version` を一緒に渡す。

### ブランチと変更提案

- `list_record_branches` は `org`、`repo`、任意の `page` を受け取る。`get_record_branch` には `branch_id` も渡す。
- `create_record_branch` は `org`、`repo`、`input` を受け取る。`edit_record_branch` と `review_record_branch` には `branch_id` も渡す。`input` は[REST のリクエスト本文](../operations/record-branches.md#api-の流れ)と共通。
- 変更やレビューには表示した `branch.revision` を使う。作成者以外の編集者による承認が必要で、`merge` の確定まで本流は変わらない。

例えば `edit_record_branch` で原材料を新規作成する引数は次のようになる。

```json
{
  "org": "cafe",
  "repo": "recipes",
  "branch_id": "br_example",
  "input": {
    "operation": "edit",
    "expectedRevision": "1",
    "repo": "ingredients",
    "name": "シナモン"
  }
}
```

### `create_data`

Data を作成する。認証必須。

入力:

```json
{
  "org": "org-slug",
  "repo": "repo-slug",
  "name": "New data",
  "property_data": [
    {
      "property_id": "prop_xxx",
      "value": "body",
      "value_type": "markdown"
    }
  ]
}
```

`value_type` は省略時 `string`。対応値は `string`, `integer`, `html`, `markdown`, `rich_text`, `relation`, `select`, `multi_select`, `date`, `image`, `boolean`, `id`, `location`。locationは`{"latitude":35.0,"longitude":139.0}`形式。自動生成Idは変更不可。

### Markdown での書き込み

`create_data` / `update_data` / `upsert_data` は `property_data` の代わりに `markdown` を受け取る。`get_data` が返すのと同じ、YAML frontmatter 付きの Markdown 文書全文を渡す形。

```json
{
  "org": "org-slug",
  "repo": "repo-slug",
  "data_id": "data_xxx",
  "markdown": "---\ntitle: Release note\nslug: v1-shipped\nstatus: shipped\n---\n\n# Body\n\nHello Library\n"
}
```

- frontmatterのキーはProperty**名**（一致しなければ大文字小文字を無視、最後にProperty id）で解決し、Propertyの型に合わせた値に変換する。selectはオプションidのほかkey / 表示名でも書ける。
- 本文はbody Propertyに入る。宛先は`get_data`の組み立てと同じ順序（名前が`content`→`RichText`→`Markdown`→`Html`）。RichTextにはBlockNote文書へ変換して書き込む。
- `title`はレコード名になる。`markdown`にtitleがあれば`name`は省略できる。`id` / `url`は`get_data`が出力する予約キーで、同名Propertyが無ければ黙って捨てる。
- **どのPropertyにも一致しないキーは`warnings`に載せて省略する**（書き込み自体は成功する）。逆に、一致したPropertyが受け取れない値はエラーにして書き込まない。
- 本文が空の文書はbody Propertyに触らない。frontmatterだけ直したい呼び出しが本文を持ち回らずに済む。
- `property_data`を併用した場合は、同じPropertyについては`property_data`が勝つ。

### Data update / upsert

- `update_data`: 必須`org`, `repo`, `data_id`。`name`は`markdown`のtitleがあれば省略可。`property_data`に指定したPropertyだけを更新し、他の値は保持する。
- `upsert_data`: 同じ引数で、指定した有効な`data_id`のレコードを作成または更新する。戻り値の`outcome`は`created` / `updated`。同じIDへの再試行で別レコードを作らないが、再書き込みや同時更新の競合を防ぐものではない。
- 書き込み結果には型付きの値、URL、`record_version` が含まれる。`create_data` / `update_data` / `upsert_data` は正規 URL を `url` と `data.url` の両方に返す。同時更新の上書きを防ぐには、`update_data` の `expected_record_version` に読み取った `record_version` を10進文字列で渡す。

### Organization tools

- `get_me` は認証された user / service account の ID・種別・名前を返す。WIF は `type=workload_identity`、サービスアカウントの `id`、`tenantId` を返す。引数不要。認証必須。
- `list_orgs`: 検証済み所属先のうちLibraryに登録済みのorg一覧。任意`page` / `page_size`。API keyは発行orgのみ。認証必須。
- `get_org`: organization と配下repoを取得する。必須`org`。匿名・非メンバーには公開repoのみ。
- `create_org`: organization を作成する。必須 `name`, `username`。任意 `description`, `website`。使えるのは Library 宛てではない credential だけ。Library 宛ての token では何も作らず、`https://planetlibrary.txcloud.app` で作ってから接続し直してその組織を選ぶよう案内するエラー（`-32000`）を返す。
- `update_org`: organizationをpatchする。必須`org`。省略した`name` / `description` / `website`は保持する。説明・URLの明示nullはクリア。

### Repository tools

- `list_repos`: orgのrepo一覧。必須`org`、任意`page` / `page_size`。匿名・非メンバーには公開repoのみ。
- `search_repos`: 所属org内でrepo名を部分一致検索する。認証と`org`必須。任意`query`, `limit`（1〜100）。
- `get_repo`: `org`, `repo` で repo 詳細を取得する。
- `create_repo`: repo を作成する。`org`, `name`, `username`, `is_public`, `description`, `skip_sample_data`。
- `update_repo`: repo 設定を更新する。`name`, `description`, `is_public`, `tags` を変更可能。
- `rename_repo`: repoのslugを変更する。必須`org`, `repo`, `new_username`。
- `delete_repo`: repo と中のレコード、プロパティ、過去の版を削除する。元に戻せない。ほかの repo とリレーションでつながっているときは断る。

### Property tools

- `list_properties`: repo の properties を取得する。`name` はAPI用のkey、`display_name` は表示用ラベル。
- `get_property`: property を 1 件取得する。必須 `org`, `repo`, `property_id`。type と meta を含む。
- `create_property`: property を作成する。必須 `name`（ASCII英字で始まり、ASCII英字・数字・`_`・`-`のみ、64文字以内）, `property_type`。任意 `display_name`（未指定時はkeyと同じ）, `meta`。
- `update_property`: property を更新する。`name`（key）, `display_name`, `property_type`, `meta` を指定可能。
- `delete_property`: property を削除する。

`property_type` は `string`, `integer`, `html`, `markdown`, `relation`, `select`, `multi_select`, `id`, `location`, `date`, `image`, `rich_text`, `boolean`。`html` は `rich_text` に置き換えられた旧型。

### Source tools

- `list_sources`: repo の sources を取得する。
- `get_source`: source を取得する。
- `create_source`: source を作成する。`name`, `url` を指定可能。
- `update_source`: source を更新する。`url: null` で URL を解除できる。
- `delete_source`: source を削除する。

## 5. curl / CLI 検証例

```bash
curl -sS http://localhost:50055/mcp \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list"
  }'
```

```bash
curl -sS http://localhost:50055/mcp \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "list_data",
      "arguments": {
        "org": "org-slug",
        "repo": "repo-slug"
      }
    }
  }'
```

OAuth protected resource metadata:

```bash
curl -sS http://localhost:50055/.well-known/oauth-protected-resource
```

OAuth authorization server metadata:

```bash
curl -sS http://localhost:50055/.well-known/oauth-authorization-server/mcp/oauth
```

認証 challenge:

```bash
MCP_AUTH_REQUIRED=true curl -i -sS http://localhost:50055/mcp \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list"
  }'
```

SSE transport。`LIBRARY_MCP_SSE_ENABLED=true` で起動した環境でのみ到達できる。stream を開くと最初に `endpoint` event が届く。

```bash
curl -N -sS http://localhost:50055/sse
```

```
event: endpoint
data: /messages?sessionId=0d6f…
```

その `sessionId` に request を post する。response は POST の body ではなく、開いたままの stream 側に出る。

```bash
curl -sS 'http://localhost:50055/messages?sessionId=0d6f…' \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list"
  }'
```

Inspector CLI:

```bash
npx @modelcontextprotocol/inspector --cli \
  http://localhost:50055/mcp \
  --transport http \
  --method tools/list \
  --header "Authorization: Bearer ${TOKEN}"
```

```bash
npx @modelcontextprotocol/inspector --cli \
  http://localhost:50055/sse \
  --transport sse \
  --method tools/list \
  --header "Authorization: Bearer ${TOKEN}"
```

### Library CLI

`library mcp` は client を用意せずに server を叩ける。詳細は [Library CLI 仕様](cli.md)。

```bash
library mcp tools
library mcp call list_data --arg org=acme --arg repo=docs
```

client 設定はそのまま出力できる。`--transport` で `http` / `sse` を選ぶ。

```bash
library mcp config --transport sse
```

## 6. 実装参照

- Handler: `apps/api/src/handler/mcp.rs`
- SSE transport: `apps/api/src/handler/mcp_sse.rs`
- Route: `apps/api/src/router.rs`
- CLI: `apps/cli/src/commands/mcp.rs`
- Markdown 生成: `apps/api/src/usecase/markdown_composer.rs`
- Public docs endpoint: `apps/api/src/handler/docs.rs`
