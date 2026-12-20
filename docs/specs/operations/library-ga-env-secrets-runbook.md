# Library GA environment and secrets Runbook

## 目的

Library GA の初回デプロイ、ロールバック、障害対応で確認する env / secret / 起動ガードを定義する。対象は txcloud Cloud App `library-api` production と、その backend として txcloud が管理する AWS Lambda runtime である。本番トラフィックは Cloud App が管理する `lambda-library-api` の `prod` エイリアスに届く。

## 起動ガード

`apps/api/src/config.rs::Config::validate_for_server_startup` は production / prod で次を拒否する。

| 項目 | 拒否条件 | 理由 |
| --- | --- | --- |
| `ENVIRONMENT` | AWS Lambda 上で production / prod 以外 | Lambda を dev/test 設定で起動しない |
| `SERVICE_AUTH_TOKEN` | WIF 未設定時に空、`dummy-token`、`dummy`、`test`、`secret`、`changeme`、`placeholder` | Tachyon API への service auth を dummy で通さない |
| `TACHYON_WORKLOAD_IDENTITY_*` | 設定が不完全、`LIBRARY_TENANT_ID` が未指定、取得元が不正、Lambda 実行ロールを使う場合に `AWS_REGION` が空 | 別の資格情報への意図しない切り替えを防ぐ |
| `DATABASE_URL` | `localhost` / `127.0.0.1` | 本番 Lambda からローカル DB を参照しない |
| `COGNITO_JWK_URL` | 空、非 HTTPS、localhost、`COGNITO_USER_POOL_ID` と不一致 | JWT 検証先の誤設定を防ぐ |
| `TACHYON_API_URL` | 空、非 HTTPS、localhost、`pages.dev` | service auth / OAuth bootstrap の向き先誤りを防ぐ |
| `LIBRARY_PARQUET_BUCKET` | 未設定、空、`library-parquet` | 開発 default bucket への書き込みを防ぐ |
| `MINIO_*` / `SKIP_MINIO_SETUP` | production で設定済み | production は S3 を使い、MinIO fallback を使わない |

## 本番必須 env

| Env | Scope | Source | 確認方法 |
| --- | --- | --- | --- |
| `ENVIRONMENT=production` | required | Lambda env / Cloud App env | Lambda configuration または Tachyon Cloud App env |
| `DATABASE_URL` | required database credential | Tachyon `databaseRef` (`tidb_library_api_prod.url`) | Library 専用 TiDB cluster の `localhost` でない MySQL DSN であること |
| `COGNITO_JWK_URL` | required | Cognito Terraform output | `https://cognito-idp.<region>.amazonaws.com/<pool>/.well-known/jwks.json` |
| `COGNITO_USER_POOL_ID` | required | Cognito Terraform output | `COGNITO_JWK_URL` の pool id と一致 |
| `TACHYON_API_URL` | required | Lambda env / Tachyon Cloud App env | `https://api.n1.tachy.one` など production API origin |
| `SERVICE_AUTH_TOKEN` | WIF を使わない既存サーバーのみ | Tachyon service account / Secrets Manager | Lambda の新規デプロイでは設定しない |
| `TACHYON_WORKLOAD_IDENTITY_APP_ID` / `TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT` | WIF 使用時に必須 | Cloud App env | `LIBRARY_TENANT_ID` のバインディングと一致し、Lambda 実行ロールから STS で取得できること |
| `LIBRARY_WIF_SERVICE_ACCOUNT_ID` | Lambda デプロイ時に必須 | Cloud App env | 候補の WIF 認証で得たアカウントと一致すること |
| `LIBRARY_EXTERNAL_SYNC_SCANNER_ACCOUNT_ID` | 同期 Worker の接続先のみ | Cloud App env | Worker 専用の WIF アカウント。API 自身の ID と区別する |
| `LIBRARY_PARQUET_BUCKET` | required | Terraform `aws_s3_bucket.library_parquet.id` | production bucket name |
| `PORT` | required for server binary | deploy platform | Lambda runtime では通常不要、Cloud App では `8080` |

プレビューでは `LIBRARY_PARQUET_PREFIX=preview/library` を設定し、
エクスポートを `preview/library/{org}/{repo}/...` に保存する。
本番は未設定時の `library/{org}/{repo}/...` を使う。同じ bucket を使っても
両者のオブジェクトキーとエクスポートキャッシュは分離される。

Tachyon画像ストアのプレビューには
`LIBRARY_TACHYON_IMAGE_PREFIX=preview/library/images` を設定する。
保存・取得は `{org_tenant}/preview/library/images/{image_id}` を使い、
本番の既定値 `{org_tenant}/library/images/{image_id}` とは分離される。
Lambdaの起動要件である `ENVIRONMENT=production` は変更しない。

サービス自身の [WIF 切り替え・ロールバック手順](../integrations/workload-identity.md#library-api-自身をキーレスにする) に従い、環境ごとに異なるサービスアカウントと実行ロールを使用する。デプロイフックは移行処理の前に認証し、旧トークンの参照が残った候補を拒否する。稼働中もサービス権限を使う処理と期限後の再取得を確認する。

## 本番推奨 env

| Env | Scope | Source | 用途 |
| --- | --- | --- | --- |
| `SENTRY_DSN` | recommended secret | txcloud provider secret / Sentry project key | panic / error tracking |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | PLT-1696 scope | Sentry OTLP ingest endpoint | 全 backend の OTEL + Sentry OTLP exporter 導入時に設定 |
| `OTEL_ENABLED` | PLT-1696 scope | Lambda env | 全 backend の OTEL + Sentry OTLP exporter 導入時に設定 |
| `OTEL_SERVICE_NAME=library-api` | PLT-1696 scope | Lambda env | 全 backend の OTEL + Sentry OTLP exporter 導入時に設定 |
| `AWS_LAMBDA_HTTP_IGNORE_STAGE_IN_PATH=true` | recommended on Lambda | Lambda env or bootstrap | API Gateway stage prefix handling |

## GA scope 別の optional / disabled env

| Env / provider | GA scope | 運用 |
| --- | --- | --- |
| `GITHUB_REDIRECT_URI` | optional override | Tachyon API から返る OAuth bootstrap を優先。緊急時のみ env override |
| `OAUTH_STATE_SECRET` / `GITHUB_CLIENT_SECRET` | optional fallback | GitHub OAuth config が Tachyon bootstrap から取得できない場合の fallback。通常は secret を Tachyon 側に集約 |
| `SQUARE_API_KEY` | optional integration | Square inbound sync を GA に含める場合だけ設定 |
| `SQUARE_SANDBOX` | disabled in production unless explicitly approved | production では sandbox 誤接続を避ける |
| `MINIO_ENDPOINT` / `MINIO_PUBLIC_ENDPOINT` | disabled in production | local / test 専用 |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | disabled in production | local / test 専用 |
| `SKIP_MINIO_SETUP` | disabled in production | local / test 専用 |

## デプロイ前チェック

1. Cloud App と latest deployment を確認する。

```bash
tachyon compute apps get library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b

tachyon compute deployments list library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b
```

2. Cloud App env は値を表示せず、key と secret flag だけ確認する。`tachyon compute env list` の通常出力は値を表示するため使わない。

```bash
tachyon compute env list library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b \
  --json \
  | jq -r '.[] | [.key, .target, .is_secret] | @tsv' \
  | sort
```

`DATABASE_URL` は `tidb_library_api_prod.url` の `databaseRef`、`SENTRY_DSN` は provider の secret 参照として確認する。展開した値は表示しない。Compute と公開中の Lambda の双方に `SERVICE_AUTH_TOKEN` と `EXTERNAL_SYNC_SCANNER_TOKEN` がないことを確認する。

3. 値の検査が必要な場合は、担当者の secure terminal で secret store / Lambda configuration を直接確認し、結果だけを記録する。

- `DATABASE_URL` に `localhost` / `127.0.0.1`
- WIF 未設定時の `SERVICE_AUTH_TOKEN` が `dummy-token` または placeholder
- `SENTRY_DSN` が未設定、または production Sentry project 以外を指す
- `TACHYON_API_URL` が `pages.dev` / localhost / non-HTTPS
- `LIBRARY_PARQUET_BUCKET` が未設定または `library-parquet`
- `MINIO_*` または `SKIP_MINIO_SETUP`

## 初回デプロイ後チェック

1. API の health を確認する。

```bash
curl -fsS https://library-api.txcloud.app/health
```

期待値: `OK`

2. version endpoint を確認する。

```bash
curl -fsS https://library-api.txcloud.app/version
```

3. txcloud build / deployment event を確認する。

```bash
tachyon compute builds list library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b

tachyon compute deployments list library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b
```

4. Runtime log は既存の txcloud Cloud App backend log で確認する。`tachyon compute logs --tail` は Cloudflare-backed app 専用で、`deploymentTarget: lambda` では使わない。

```bash
aws logs tail <txcloud-managed-library-api-log-group> --since 30m --follow
```

PLT-1680 では CloudWatch log metric filter / alarm の新規作成はしない。Sentry Team plan で OTEL 直接送信が使えるため、runtime error spike の恒久検知は PLT-1696 の全 backend OTEL + Sentry OTLP exporter 導入で扱う。

確認ポイント:

- `START` / `END` / `REPORT` が出ている
- `ERROR` / `Task timed out` / `Runtime exited` / `panic` が継続していない
- `status=5xx` または server-side error log が継続していない
- DB pool acquire timeout / slow acquire warn が継続していない
- `ENVIRONMENT must be production` が出ていない
- `SERVICE_AUTH_TOKEN or Tachyon workload identity must be configured in production` や `Tachyon service credential unavailable` が出ていない
- `TACHYON_API_URL must point at the production API origin` が出ていない
- OAuth bootstrap 失敗が継続していない
- S3 / Parquet write error が継続していない

5. Sentry は production project で `environment=production`, `service=library-api` 相当の event / issue を確認する。実 production event の強制発火は user impact と alert noise を生むため、既存 error event または設定確認で代替する。

## Migration 実行経路

`tachyon.yaml` の `migration-gate-before-activation` は、デプロイ候補の Lambda に内部イベントを送る。WIF で期待したサービスアカウントと権限を確認してから、候補に同梱した SQL を実行する。どちらかが失敗した場合は、その候補を本番に昇格させない。通常の HTTP リクエストからこの処理を起動することはできない。

## ロールバック

1. 切り替え前に、公開中のデプロイ ID と `prod` エイリアスのバージョン、ロールを記録する。環境変数の値は取得しない。

```bash
tachyon compute deployments list library-api \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b

aws lambda get-function-configuration --region ap-northeast-1 \
  --function-name lambda-library-api --qualifier prod \
  --query '{Version:Version,Role:Role}'
```

2. 同期 Worker も更新した場合は、先に Worker の動作を確認し、必要なら直前の安定版に戻す。
3. API は本番専用ロールを使う安定版だけをロールバック先に選ぶ。次の `STABLE_DEPLOYMENT_ID` には対象の本番デプロイ ID を指定する。

```bash
tachyon compute deployments rollback library-api \
  --deployment-id "$STABLE_DEPLOYMENT_ID" \
  --tenant-id tn_01j91h09tpj5ehwbwfwfxpak2b
```

4. 初回切り替え時は旧ロールで発行されたバージョンへの昇格を Compute が拒否する。その場合は本番用ロールを保持し、直前の安定したコードと対応する環境設定を Cloud App から再デプロイする。鍵を使っていた旧コードには以前の secret 参照が必要になる。AWS 側でエイリアスを直接書き換えない。
5. 公開バージョン、ヘルス、ログと組織検索を確認する。WIF を使う稼働版がなくなった場合に限り、該当する環境の provider を無効にする。ログや PR にはキー、トークン、接続文字列を貼らない。

## 障害時の一次切り分け

| 症状 | 確認箇所 | 初動 |
| --- | --- | --- |
| 起動直後に Cloud App が落ちる | txcloud deployment status, 既存 runtime logs の guard message | env / secret を修正して redeploy |
| Sentry event が入らない | `SENTRY_DSN` secret presence, Sentry project environment filter | secret reference と production project を確認 |
| 401 / 403 が増える | WIF バインディング、または `SERVICE_AUTH_TOKEN`、Tachyon API service account | 有効期限、対象テナント、操作の上限と IAM ポリシーを確認 |
| OAuth callback が失敗する | Tachyon OAuth bootstrap, `GITHUB_REDIRECT_URI` | callback URL と provider secret を確認 |
| Parquet 出力が失敗する | `LIBRARY_PARQUET_BUCKET`, Lambda IAM policy | bucket name と `s3:GetObject/PutObject/ListBucket` を確認 |
| JWT 検証が失敗する | `COGNITO_JWK_URL`, `COGNITO_USER_POOL_ID` | pool id と JWKS URL の一致を確認 |
