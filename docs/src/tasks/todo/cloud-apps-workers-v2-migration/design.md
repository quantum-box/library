# Library の Cloud Apps を Workers v2 へ移行する設計

- 状態: 草案。実装も環境の切り替えもしていない
- 調査日: 2026-12-24
- 調査対象: この repository の `tachyon.yaml`、tachyon-apps の `origin/main` (`f3d8860a7d`)

## 結論

Pages の 2 アプリは `cloudflare_workers_v2` へ移せる見込みがあるが、先に Tachyon 側の
改修が要る。今の実装で移すと PR プレビューがなくなる。

## 対象

| アプリ | 今 | 移行先 | 判断 |
|---|---|---|---|
| `planet-library` (`apps/web`) | Pages / Vite + `_worker.js` | v2 | 移す（最初の検証に使う） |
| `library-client` (`apps/client`) | Pages / Vite + public-docs Worker | v2 | 移す（最後） |
| `library-client-sync` | `cloudflare_workers` | 据え置き | 下記 |
| `library-api` | Lambda | 対象外 | Worker ではない |

`library-user-guide` は移さない。ユーザーガイドは Library の公開リポジトリ
（`library/userguide`）で読むため、アプリを削除する（2026-12-26 決定）。

`library-client-sync` を据え置く理由:

- Durable Object に同期データがある。dispatch namespace へ移すと別の DO になり、
  データ移行の設計が別に要る。
- `library-client` と `library-api` が `library-client-sync.quantum-box.workers.dev` を
  直接指している。namespace 内の script はこの URL を持たない。
- cron と workload identity が、配備済みの Worker に結び付いている。
- PR プレビューを使っている。

## Tachyon 側で先に必要なこと

| # | 内容 | 根拠 | 必須か |
|---|---|---|---|
| T1 | v2 の PR プレビュー | `trigger_build.rs` が preview の dispatch を拒否し、PR の自動プレビューは黙って飛ばす | 必須。なければプレビューを失う |
| T2 | 生成する wrangler 設定に `assets.run_worker_first` を追加 | `WranglerAssets` は `directory` / `binding` / `not_found_handling` だけ | `planet-library` と `library-client` で必須 |
| T3 | Vite を Workers の対象にする | `supports_cloudflare_workers` は `Worker` / `RustWorker` / `Astro` だけ | 任意。`framework: worker` で代替する |
| T4 | 稼働中の Pages アプリを v2 へ切り替える手順 | 平台の設計に「個別の移行が必要で、自動移行しない」とある | 下の「切り替え方」で回避する |

T2 がないと、アセットに一致するリクエストと SPA のページ遷移が Worker を通らない。
`library-client` の公開ドキュメントのサーバー応答と `/s/*` の `X-Robots-Tag`、
`planet-library` の robots 制御とリダイレクトが効かなくなる。

## library 側の変更

2 アプリに共通:

```yaml
framework: worker
deploymentTarget: cloudflare_workers_v2
build:
  runnerBackend: kubernetes   # dispatch 対応の builder が要る
worker:
  generateConfig: true
  main: <下表>
  compatibilityDate: "2026-05-05"
  assets:
    directory: dist
    binding: ASSETS
    notFoundHandling: single-page-application
    # run_worker_first は T2 の後に指定できる
```

| アプリ | `main` | その他 |
|---|---|---|
| `planet-library` | `public/_worker.js` を `dist` の外へ移す | `_routes.json` の除外は `run_worker_first` の否定パターンにする |
| `library-client` | public-docs の wasm Worker | 出力先を `dist/_worker.js` から `dist` の外へ移す。`X-Forwarded-Host` の扱いは維持する |

Worker のコードがアセット配下に残ると公開されるので、`dist` の外へ出す。

## `planet-library-v2` で実際に使う指定（2026-12-26）

上の共通の例と違う点:

- `notFoundHandling: 404-page`。Pages は `404.html` を返していて、SPA の画面は
  `_worker.js` が `/app` を返すため、`single-page-application` は使わない。
- `build.runnerBackend: kubernetes_kata`。
- `main: public/_worker.js`。ファイルは動かさず、ビルドで `dist/_worker.js` と
  `dist/_routes.json` を消す。旧 Pages アプリが同じファイルを使う。

ローカルの `wrangler dev`（4.177.0）で、status・redirect・`Cache-Control`・CSP が
今の本番と一致した。本番の `X-Robots-Tag: noindex`（assets など）と 404 の
`no-store` は Worker の外で付くため、切り替え時に確認する。Tachyon のビルドと
dispatch 配信は未確認。

## 切り替え方

既存アプリの配備先は書き換えず、別名のアプリを並べて作る。

1. `<name>-v2` を作り、同じ commit を配備する。
2. 既定 URL で確認する（下の確認項目）。
3. `*.txcloud.app` の公開ホスト名と独自ドメインを新アプリへ向ける。
4. 1 週間問題がなければ旧 Pages アプリを削除する。

戻すときは、ホスト名を旧アプリへ向け直す。WfP の rollback は制限があるため、
旧アプリを残すことを戻し手段にする。

未確認: `planetlibrary.txcloud.app` などの `*.txcloud.app` ホスト名を、停止なしで
別アプリへ移せるか。Phase 1 の前に確認する。

## 順番

| Phase | 内容 | 完了条件 |
|---|---|---|
| 0 | T1、T2 を tachyon-apps に実装。本番の dispatch namespace 設定を確認 | v2 アプリで PR プレビューが出る |
| 1 | `planet-library` | 確認項目が通り、ホスト名の切り替えと戻しを 1 回ずつ実施 |
| 2 | `library-client` | 同上 |
| 3 | `app.txlibrary.com` を `library-client-v2` に割り当て | HTTPS で開き、ログインできる |

## 確認項目

- 直接 URL で開いた SPA の画面が 200 になる
- `/assets/*` のキャッシュヘッダーと、`planet-library` の CSP などのヘッダーが今と同じ
- robots / canonical / OGP が公開ホスト名を指す
- `/public/*` と `/s/*` の応答が今と同じ（`npm run test:public-docs-worker`）
- ビルド時の `VITE_*` が production と preview で反映される

## `app.txlibrary.com` で別に必要な設定

v2 とは独立。どれも現状の値は未確認。

- DNS: `app` の CNAME を Tachyon が示す向き先へ
- Cognito の callback / logout URL
- パスキーの RP ID と許可 origin
- `library-client-sync` の `PHOTON_LIVE_ALLOWED_ORIGINS`
- `library-api` の `LIBRARY_CLIENT_BASE_URL` と CORS

## 現在のドメイン登録

2026-12-24 に `library-client` へ登録した。DNS は未設定で、どちらも公開されていない。

| ドメイン | 状態 | 対応 |
|---|---|---|
| `app.txlibrary.com` | pending | Phase 3 で付け直す |
| `txlibrary.com` | pending | 削除 API が 500 を返す。Tachyon 側の調査が必要（reference id `01MAM2FHQ08890DE5ZCWCQXNAT`） |
