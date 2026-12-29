# Tachyon WIF で Library に接続する

CI やバックエンドから Library の非公開データを扱うとき、Tachyon の Workload Identity Federation（WIF）を使うと、Library API キーを保存せずに接続できる。

| 呼び出し | バインディングを置くテナント | 使う権限 |
| --- | --- | --- |
| ジョブ → Library REST / GraphQL / MCP | 対象の組織 | ジョブ専用サービスアカウントの Library 権限 |
| Library API → Tachyon API | Library のプラットフォーム | Library API 専用サービスアカウントの運用権限 |

この 2 つは独立している。呼び出し元の WIF を受け入れるために Library API 自身の資格情報を変更する必要はない。Library に Tachyon の署名鍵や発行用シークレットを配布する必要もない。

## 画面から接続を追加する

組織のオーナーは、Library のリポジトリ画面の「API」タブにある「キー不要の接続（WIF）」から登録できる。Tachyon CLI の操作は要らない。

1. 「作成」を押し、GitHub Actions なら `所有者/名前` とブランチ、Cloudflare Worker ならアカウント ID と Worker ID、ほかの発行元なら issuer と subject を入力する。
2. 権限を選ぶ。閲覧者は組織の全 Repo の読み取り、編集者はデータの作成・更新もできる。Repo 単位に絞る場合は、次の節の手順で Tachyon CLI から登録する。
3. 表示された設定をワークフロー、または Worker に貼り付ける。設定に秘密の値は含まれない。一覧からいつでも表示できる。

登録ごとに専用のサービスアカウントとバインディング（環境名は `library`）を作る。GitHub Actions は `repository` と `ref` のクレームで照合する。2026 年 7 月 15 日より後に作られたリポジトリでは `sub` に数値 ID が入るため、`sub` の形には依存しない。GitHub 側でリポジトリ名を変えたときは登録し直す。旧名を別の人が取得すると条件に一致するため、使わなくなった接続は削除する。

削除すると、発行済みの短期トークンも使えなくなる。GraphQL では `workloadConnections`、`createWorkloadConnection`、`removeWorkloadConnection` を使う。

### Cloudflare Worker をつなぐ

Tachyon Cloud App として直接デプロイした Worker は、自身の OIDC トークンで接続できる。Dispatch namespace、RustWorker、CodeBuild でのビルドは `oidcTokens` に対応していない。

1. `tachyon.yaml` の `worker` に次の設定を追加する。Wrangler を直接使う Worker では、同じ値を `oidc_tokens` に書く。

   ```yaml
   worker:
     oidcTokens:
       - binding: TACHYON_WIF
         audience: "tachyon-api/workload-identity"
         alg: RS256
   ```

2. 作成画面の「ID の調べ方」にあるコードを `fetch` の先頭に一時的に入れてデプロイし、Worker の URL を開いて、応答の `iss` と `sub` を確かめる。どちらも秘密の値ではない。Tachyon のビルドログには Worker ID が出ず、`tachyon compute logs --tail` にも表示されないことがある。確かめたらこのコードは外す。
3. 接続元に「Cloudflare Worker」を選び、`iss` をアカウント ID、`sub` を Worker ID の欄にそのまま貼り付けて作成する。
4. 表示されたコードを Worker に追加してデプロイする。`getToken()` のトークンを Tachyon で交換し、得た Bearer を期限の 30 秒前まで使い回す。

信頼条件は `worker:<Worker ID>` の完全一致と `execution=deployed`。プレビュー版は `sub` も `execution` も異なるため接続できない。Worker の名前を変えても ID は変わらないが、削除して作り直すと新しい ID になり、接続の作り直しが必要になる。

一般の Lambda の Cloud App は、実行ロールをほかのアプリと共有するため、この方式では区別できない。共有ロールの ARN を信頼先に登録しない。

## GitHub Actions から特定の非公開 Repo を読む

### 1. 組織側で信頼先を登録する

対象組織にジョブ専用のサービスアカウントを作り、対象 Repo の `trn:library:repo:<repo_id>` に対して `library:ViewRepo` を許可する。次の例は `acme/publisher` の main ブランチに限定した設定。実際のジョブの `sub` と組織名に合わせる。GitHub Environment を使う場合など、`sub` の形式が異なることがある。[GitHub の OIDC リファレンス](https://docs.github.com/en/actions/reference/security/oidc) に条件の例がある。

管理者が実際のテナント ID、Cloud App ID、サービスアカウント ID を指定して実行する。同じアプリ・環境・発行元の登録は上書きされるため、先に `list` で確認する。

```sh
export TACHYON_TENANT_ID=tn_...
app_id=app_...

tachyon auth wif list
tachyon auth wif provider list

tachyon auth wif ensure \
  --app-id "$app_id" --environment ci \
  --service-account sa_... \
  --allowed-action library:ViewRepo

tachyon auth wif provider add \
  --app-id "$app_id" --environment ci \
  --issuer https://token.actions.githubusercontent.com \
  --audience tachyon-api/workload-identity \
  --subject-pattern 'repo:acme/publisher:ref:refs/heads/main' \
  --claim repository_owner=acme
```

`--allowed-action` は繰り返し指定できる。省略すると `*` になるため、必要な操作を列挙する。バインディングで指定した操作とサービスアカウントの IAM ポリシーの両方が許可した操作だけが通る。データの作成・更新も行う場合は、対象 Repo に絞って `library:UpdateRepo` を両方に追加する。ユーザー本人の情報やユーザーへの所有権付与が必要な操作にはユーザーの認証が必要になる。

### 2. ジョブで CLI を実行する

`library` または `ly` がインストール済みのジョブに次の設定を追加する。`LIBRARY_API_KEY` と `--api-key` は指定しない。GitHub の `id-token: write` で発行可能になった OIDC トークンを CLI が初回の API 呼び出し時に取得する。

```yaml
permissions:
  contents: read
  id-token: write
env:
  TACHYON_TENANT_ID: tn_...
  TACHYON_WORKLOAD_IDENTITY_APP_ID: app_...
  TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT: ci
steps:
  - name: Check the credential source
    run: library --json auth status
  - name: Check the service account
    run: library --json mcp call get_me
  - name: Read the private repository
    run: library --json repo get acme/docs
```

`auth status` は `credential=workload_identity` と設定先を表示する。トークン交換や通信は行わない。接続の確認には `get_me` の `type`、`id`、`tenantId` と、非公開 Repo の読み取りを使う。公開 Repo の読み取りだけでは認証成功を判定できない。

### 3. GitHub Actions 以外の発行元を使う

発行元の issuer、audience、subject に合わせて provider を登録する。次のどちらか一つで外部 OIDC トークンの取得元を指定する。

- `TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_FILE` にトークンの入ったファイルのパスを指定する。
- `TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_ENV` にトークンを保持する環境変数の**名前**を指定する。

実行例は OIDC 発行元がファイルを供給する場合を示す。

```sh
export TACHYON_TENANT_ID=tn_...
export TACHYON_WORKLOAD_IDENTITY_APP_ID=app_...
export TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT=ci
export TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_FILE=/run/identity/oidc.jwt
library --json repo list acme
```

標準のリプレイ保護では同じ `iss` と `jti` の組を交換できるのは 1 回だけ。別のプロセスや更新時には、新しい OIDC トークンが必要になる。常駐処理にはその都度発行できる取得元を使う。環境変数に固定したトークンは 1 回の交換で完了するジョブ向け。

## 設定とトークンの扱い

| 設定 | 値 |
| --- | --- |
| `TACHYON_WORKLOAD_IDENTITY_APP_ID` / `TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT` | 登録した Cloud App ID と環境名。両方必須。英数字、`-`、`_` でそれぞれ最大 128 文字、64 文字 |
| CLI のテナント | `--operator-id`、`LIBRARY_OPERATOR_ID`、`TACHYON_TENANT_ID` の順。組織の `tn_...` を指定 |
| Library API 自身のテナント | `LIBRARY_TENANT_ID` にプラットフォームの `tn_...` を明示する。WIF では開発用の既定値を使わない |
| `LIBRARY_API_BASE_URL` | CLI が接続する Library API。既定は `https://library-api.txcloud.app`。フラグ `--api-url` を優先 |
| `TACHYON_API_URL` | トークン交換・検証先。既定は `https://api.n1.tachy.one` |
| `TACHYON_WORKLOAD_IDENTITY_AUDIENCE` | 自動取得する外部 OIDC トークンの audience。既定は `tachyon-api/workload-identity` |
| `TACHYON_WORKLOAD_IDENTITY_TTL` | 任意。Tachyon アクセストークンの希望有効期間を 60〜900 秒で指定 |
| `TACHYON_WORKLOAD_IDENTITY_ACTION` | 任意。交換時に要求する操作。権限の上限はバインディングに設定する |

CLI の優先順位は `--api-key`、`LIBRARY_API_KEY`、WIF、保存済みプロファイルの順。WIF の使用中は保存済みの接続先やログイン情報を読み込まない。設定不備や交換失敗時に別の認証へ切り替えない。信頼する HTTPS の接続先だけを設定する。HTTP はローカルテストのループバックだけで使える。

CLI と Library API は外部トークンを Tachyon の `POST /v1/auth/workload-identities/token/exchange` にだけ送り、返された Bearer をメモリ内で期限の少し前まで共有する。CLI の GET が 401 のときは 1 回だけ新しいトークンで再試行する。更新を二重に実行しないよう POST・PUT・DELETE は自動再送しない。短期トークンはプロファイルにも `library mcp config` の出力にも保存しない。

## HTTP クライアントから使う

Tachyon SDK 等で交換済みの短期アクセストークンを使う。外部発行元の OIDC トークンを直接 Library に送らない。

```http
GET /v1beta/repos/acme/docs HTTP/1.1
Host: library-api.txcloud.app
Authorization: Bearer <Tachyon access token>
x-operator-id: tn_...
```

- REST の組織名を含むパスや MCP の `org` 引数がある場合、Library が対象組織を解決する。ヘッダーを併用する場合は組織と一致させる。
- `POST /v1/graphql`、MCP の `initialize`、`tools/list`、`get_me` など組織を特定できない呼び出しには `x-operator-id` が必要。`/mcp/public` は常に匿名。
- SSE を有効にした常駐サーバーでは、`GET /sse` の認証ヘッダーとテナントを後続のメッセージで引き継ぐ。新しい Bearer を送るときはテナントも指定する。
- Library は毎回 `GET /v1/auth/caller` で本人と所属テナント、操作の上限を確認する。非公開 Repo の一覧・検索でも権限を確認する。バインディング失効後は、トークンの有効期限内でも再認証が必要になる。

## Library API 自身をキーレスにする

[Cloud App の設定](../../../tachyon.yaml) と[信頼条件・許可操作の一覧](../../../.tachyon/library-wif.json) を対応させる。3 つのアカウントに API キーは発行しない。いずれも `https://api.n1.tachy.one` を audience に固定し、外部トークンの再利用を拒否する。

| 用途 | 発行元で許可する主体 | Tachyon の権限 |
| --- | --- | --- |
| API 本番 | `tachyon-library-api-lambda-execution` の完全な IAM ロール ARN | 本番の 7 ポリシーに必要な操作を列挙 |
| API Preview | `tachyon-library-api-lambda-preview-execution` の完全な IAM ロール ARN | 組織の ID・別名検索とユーザー権限の代理判定のみ |
| 同期 Worker 本番 | Cloudflare アカウントの issuer と `worker:<Worker ID>`、`execution=deployed` | `library_sync:ScanOutbound` のみ |

本番 API のサービスアカウントには既存の [API 実行・組織作成ポリシー](../../../.tachyon/manifests/library-api-runtime.yml)、`LibraryUserPolicy`、組織単位の委任 3 件、[OAuth 設定の読取](../../../.tachyon/manifests/library-workload-identity.yml)を割り当てる。ログイン時にユーザーへポリシーを付与する際、Tachyon は付与する操作を API 自身も許可されているか確認する。利用者からの操作は引き続き利用者の権限で判定する。Preview には本番の OAuth 設定やユーザーへの権限付与、Tachyon ストレージの権限を渡さない。

### Lambda と Tachyon の設定

Lambda は OAuth 設定を最初に使うときに取得し、成功した結果を実行環境内で共有する。同時に多数の実行環境が起動しても、先読みのための STS 発行と WIF 交換は発生しない。デプロイ候補の認証と権限の確認は引き続き昇格前に行う。

Lambda のトークン交換が 502 または 504 を返した場合は、100〜400 ミリ秒待ち、新しい STS トークンで交換だけを 1 回再試行する。再試行は待ち時間と STS 発行を含め最長 3 秒。前回と同じトークン、認証拒否、ファイルや環境変数のトークンは再送しない。業務処理のリクエストも再送しない。

1. AWS の [Outbound Identity Federation](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_outbound.html) を有効にする。Tachyon の `cluster/n1-aws` で本番と Preview に異なる実行ロールを割り当てる。`COMPUTE_LAMBDA_EXECUTION_ROLE_OVERRIDES` のテナントと `COMPUTE_LAMBDA_PREVIEW_EXECUTION_ROLE_OVERRIDES` の対象が正しいことを稼働中の Compute で確認する。過去のバージョンが使うロールは信頼しない。
2. `sts:GetWebIdentityToken` を [対象 Lambda](https://docs.aws.amazon.com/lambda/latest/dg/permissions-source-function-arn.html)、audience、RS256、300 秒以内に限定する。Library は実行ロールから `AWS_REGION` の [STS](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetWebIdentityToken.html) に発行を要求する。subject にセッション ARN やワイルドカードを使わない。
3. Library のプラットフォームテナントに [WIF 用ポリシー](../../../.tachyon/manifests/library-workload-identity.yml) を登録し、各アカウントに必要なポリシーを付ける。`tachyon auth wif ensure` に環境ごとのサービスアカウントと全許可操作を明示し、`tachyon auth wif provider add` で issuer、audience、subject、`--replay-protection required` を設定する。既存の provider を重複登録しない。
4. 両方の Lambda の `ENVIRONMENT` は `production` のままにする。WIF の環境だけ `TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT` で分ける。`LIBRARY_TENANT_ID`、`TACHYON_WORKLOAD_IDENTITY_APP_ID`、`LIBRARY_WIF_SERVICE_ACCOUNT_ID` を実際の登録に合わせる。Lambda では外部トークンファイルやトークン環境変数を設定しない。
5. Compute に残る `SERVICE_AUTH_TOKEN` と `EXTERNAL_SYNC_SCANNER_TOKEN` の環境変数の参照を外す。マニフェストから消しても過去の参照が残ることがある。旧バージョンに必要な秘密情報の原本は切り替え中に削除しない。

### 同期 Worker

`library-client-sync` の `worker.oidcTokens` が [Cloudflare OIDC](https://developers.cloudflare.com/workers/configuration/federated-credentials/oidc-tokens/) の `TACHYON_WIF` を生成する。本番の cron は `getToken()` で毎回新しい外部トークンを取得し、Tachyon で 60 秒の Bearer に交換する。送信先は本番の Library API に固定する。Preview のスクリプトやローカル実行は本番の信頼条件を満たさない。

API は `LIBRARY_EXTERNAL_SYNC_SCANNER_ACCOUNT_ID`、プラットフォームテナント、バインディング上限と現行ポリシーを毎回確認する。デプロイから 5 分間、スキャンが無効のときは cron が `HEAD /internal/external-sync/outbound-scan` を使う。成功時は 204 を返し、レコードやキューには触れない。実際のスキャンには Worker の `EXTERNAL_SYNC_SCANNER_ENABLED` と API の `LIBRARY_EXTERNAL_SYNC_ENGINE_ENABLED` を別途有効にする必要がある。

### 切り替えと復旧

- プラットフォームの管理権限で `node scripts/check-library-wif.mjs` を実行し、3 組のバインディング、信頼条件、キーが 0 件であることを照合する。このコマンドは登録内容を変更しない。
- Preview、API 本番、同期 Worker の順で確認する。API のデプロイフックは移行処理の前に WIF で本人と権限を検証する。旧トークンの環境変数、アカウントの不一致、必須権限の不足は昇格を止める。ヘルスチェックに加え、公開中のエイリアスのロールと `Library candidate workload identity verified` の記録、5 分後のサービス権限を使う処理を確認する。
- 同期 Worker では `TACHYON_WIF` と `LIBRARY_WORKER_VERSION` の存在、API 側の `Library sync Worker identity verified` の記録を確認する。スキャンの有効化は切り替えに含めない。
- 失敗した候補は昇格させない。切り替え後の[復旧手順](../operations/library-ga-env-secrets-runbook.md#ロールバック)では Worker、API の順に戻す。Compute は旧ロールの Lambda バージョンを再昇格できないため、初回の復旧には専用ロールでの再デプロイが必要になる。WIF を使う新バージョンは旧キーへ自動で切り替わらない。

## 切り分け

| 症状 | 確認する項目 |
| --- | --- |
| 交換で 401 | バインディングのアプリ・環境・テナント、発行元の issuer、audience、subject、claim 条件、使用済み `jti` |
| Library で 401 | 有効期限と失効状態、`x-operator-id` の有無、同じヘッダーの重複 |
| 403 または一覧に出ない | 対象組織、バインディングの許可操作、Repo に対する IAM 許可 |
| サービス資格情報を取得できない | AWS リージョン、実行ロールの STS 許可、外部トークンの供給・更新、Tachyon との通信 |

確認に使うログにトークン本文、OIDC リクエスト用の資格情報、Authorization ヘッダーを残さない。
