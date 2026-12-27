# PLT-4534 — Library–GitHub 同期仕様の再設計

## 概要

Library の GitHub 連携は、one-shot import、Data 単位の `ext_github`、
repository 単位の webhook endpoint、同期状態、Data 保存時の自動 writeback が
別々に追加されてきた。文書上は双方向継続同期を GA としているが、本番
`library-api` は Lambda であり、DB queue を処理する常駐
`WebhookEventWorker` は起動されない。さらに自動 writeback と inbound の直接
Data 更新は ADR-0006 の Integration BC / ChangeSet / Outbox 境界に反する。

本タスクでは現状を一つの同期モデルとして整理し、誤った GA 表示を止めた上で、
GitHub を最初の adapter とする外部データ双方向同期エンジンへ段階移行する。
provider-neutral な binding、external object link、ChangeSet、durable delivery を
共通 kernel とし、将来の CRM / 業務 SaaS adapter が同じ lifecycle を利用できるようにする。

## スコープ

- OAuth、import、webhook、API pull、writeback、同期状態、UI の現状整理
- source of truth、同期方向、競合、削除、再試行、可観測性の仕様確定
- 未保証の双方向同期を experimental として扱う readiness 修正
- durable inbound dispatch と ChangeSet 取り込みの実装
- transactional outbox を使う outbound delivery の実装
- `ext_github` から新しい Integration BC モデルへの互換移行
- GitHub 固有の repo / ref / path / SHA を provider adapter に閉じ込める共通モデルの設計

## 対象外

- GitHub repository 自体の作成・削除・設定変更
- GitHub App installation token の実装
- Markdown 以外の GitHub issue / pull request / commit 同期
- CRM / 業務 SaaS adapter の個別実装（共通 kernel の拡張点だけを今回定義する）
- 実利用者 repository を使った破壊的な検証

## 関連

- Linear: [PLT-4534](https://linear.app/issue/PLT-4534)
- Design: [design.md](design.md)
- Visual brief: [library-github-sync.html](library-github-sync.html)
- Library Artifact: [Library External Sync Engine](https://planetlibrary.txcloud.app/quantumbox/artifacts/data/data_01m27js35xtpc42gmxte79wage)
- Verification: [verification-report.md](verification-report.md)
- Architecture: [ADR-0006](../../../../specs/decisions/ADR-0006-library-photon-bounded-contexts.md)

## 実装フェーズ

1. 現状と保証範囲を整理し、GitHub 継続同期を experimental に戻す。
2. repository 単位の `ExternalSyncBinding` と Data 単位の `ExternalObjectLink` を追加する。
3. webhook reception から durable dispatcher を起動し、GitHub 差分を ChangeSet として保存する。
4. Library の accepted revision から transactional outbox 経由で GitHub delivery を実行する。
5. `ext_github` を migration source として読み取り、新モデルへ冪等移行する。
6. primary client (`apps/client`) に接続状態、差分、競合、再試行 UI を追加する。

## 検証

- provider readiness / marketplace filtering の unit test
- webhook delivery の redelivery、順序逆転、force-push、rename、delete の contract test
- outbound の remote SHA conflict、retry、重複 delivery の contract test
- Library API scenario test で binding 作成から ChangeSet acceptance まで確認
- 検証用 GitHub repository で import、Library 編集、GitHub 編集、競合、削除を確認

### 2026-10-15 既存 Markdown の初回取り込み

- repository settings の GitHub 同期パス初期値を `docs/**/*.md` に変更。
- binding と同じ scope の webhook endpoint 設定後、既存ファイルをスキャンして
  review 用 `InboundChangeSet` に冪等登録する操作を追加。再スキャンでは受理済みの
  同内容を除外する。受理時は通常の external object link を作成する。
- ブランチがスキャン中に変化した場合、GitHub の tree が truncated の場合、または
  対象ファイルを取得できない場合は成功扱いせず再試行を促す。
- `library-api` の Rust check、`inbound_sync` unit test 128件、GraphQL schema
  codegen、client TypeScript check、focused client tests 29件が成功。
  Production の experimental gate は維持し、
  実 GitHub との往復は別途確認する。

### 2026-09-11 Phase 0

- `Provider::Github` と marketplace の GitHub integration を Experimental に変更。
- `LIBRARY_ENABLE_EXPERIMENTAL_INTEGRATIONS` がない runtime では GitHub webhook を受理せず、HTTP 503 を返すように変更。
- one-shot import と継続同期の readiness 文書を分離。
- `cargo +nightly-2026-06-04 test --manifest-path apps/api/Cargo.toml -p inbound_sync_domain --lib`: 31 passed。
- `cargo +nightly-2026-06-04 test --manifest-path apps/api/Cargo.toml -p inbound_sync --lib`: 109 passed。
- `cargo +nightly-2026-06-04 check --manifest-path apps/api/Cargo.toml -p library-api`: passed。

実 GitHub OAuth / webhook、Library API scenario、browser UI は Phase 0 では未実施。
Experimental gate と設計文書の変更であり、外部同期の成功を検証する段階ではないためである。

### 2026-09-11 Phase 1

- `packages/integration_domain` に provider-neutral な
  `ExternalSyncBinding` / `ExternalObjectLink`、policy / status、repository port を追加。
- `external_scope` は object key 順を正規化した SHA-256 を identity とし、
  `(tenant, Library repo, provider, external scope)` の冪等性を DB unique key で保証。
- credential / secret / cursor field を `external_scope` から拒否し、provider cursor や
  認証状態を binding 設定に混在させない。
- `external_sync_bindings` / `external_object_links` の additive up/down migration を追加。
  Data は別物理 DB のため FK を張らず、link query は親 binding の tenant scope を必須化。
- SQLx adapter は Repo と connection の tenant / provider 所有権を保存前に検証し、
  binding scope と external object の競合を transaction lock 下で拒否。
- 実 MySQL の一時 database で migration up、binding / link round-trip、tenant isolation、
  duplicate identity rejection、migration down を検証。

Phase 1 は共通モデルと永続化までであり、binding API、durable dispatcher、ChangeSet、
outbox delivery、primary client UI は後続 Phase のまま。

### 2026-09-11 Phase 2–4 implementation

- webhook reception は検証済み event と一回限り capability を DB に保存してから
  Edge Worker の per-event Durable Object を起動する。consumer callback は capability を
  hash 照合し、lease、指数 backoff、完了状態を使って at-least-once に処理する。
- GitHub push / merged PR の変更は Data を直接更新せず、rename / tombstone を含む
  `InboundChangeSet` を冪等保存する。base SHA が最後に accepted された SHA と異なる場合は
  `conflict` とし、accept / reject は GraphQL mutation と監査状態を通る。
- Record transaction と同時に確定する `domain_outbox_events.event_id` を Library revision として
  deterministic な `OutboundDelivery` を作る。GitHub Contents API は期待 SHA を比較し、
  delivered / retrying / conflict を Library 保存とは別状態で保持する。
- 旧 `webhook_endpoints` / `sync_states` / `ext_github` は inbound event または次回 Record 保存時に
  binding / link へ冪等 materialize する。既存の終端 delivery は再送せず、新エンジン有効時は
  旧 inline decorator の provider call を実行しない。
- primary client の repository settings に、connection → inbound review → outbound delivery の
  状態レール、binding pause/resume、ChangeSet accept/reject、delivery retry を追加した。

この段階の完了は local code / contract verification を意味する。Preview migration、Durable Object
binding の実配備、実 GitHub OAuth / webhook / Contents API、browser UI の往復確認は、PR CI と
Preview surface で別 gate として記録する。

### 2026-09-11 Release hardening

- commit 済み Record event を独立 scanner が `domain_outbox_deliveries` へ冪等登録し、request
  process が outbound capture 前に停止した場合も期限付き lease と retry で回収する。
- event capture と provider I/O を分離する。scanner は deterministic delivery を永続化し、due
  delivery は別の CAS lease で少数ずつ自動再送する。
- API の内部 scanner route は専用 bearer を必須とし、Cloudflare Worker cron は一分ごとに呼ぶ。
  credential は Tachyon secret にだけ登録し、manifest には参照だけを置く。
- Preview は engine 有効・cron 無効で配備と手動 E2E を行う。本番は dedicated GitHub round trip
  が合格するまで engine / cron とも無効のまま維持する。

### 2026-09-12 Preview scanner

- Ready PR #357 の隔離 Preview に API / client / sync Worker を配備した。
- Preview TiDB の projection pruning に合わせ、outbox の registration / claim / lookup は
  predicate と order に使う列も SELECT に保持し、`ascii_bin` は Rust 側で明示 decode する。
- API と Worker に同一の Preview branch 限定 scanner secret を登録した。値は repository と
  検証出力へ残していない。
- `bld_01m28gpn642xmfhr2xfjj1wr8r` の配備後、認証付き scanner を2回呼び、どちらも HTTP 200、
  全 count 0 の再実行 no-op を確認した。これは空 backlog の runtime proof であり、実 GitHub
  event / Contents API の往復成功を意味しない。
- 本番の engine / cron は無効のまま。実 GitHub OAuth、signed webhook simulation、outbound、
  conflict、rename、delete、画面 reload は専用 fixture で引き続き検証する。

### 2026-09-12 Post-merge packaging hardening

- Ready PR #357 は全 required check と review thread の解消後に main へ merge した。
- main の API と client は新しい commit を配備し、production API health を確認した。
- sync Worker の production build は Preview 限定 scanner credential を共通
  `envVars` として解決しようとして target mismatch で停止した。production の
  engine / cron は無効のため scanner は起動していない。
- Worker manifest は production overlay を credential なし、Preview overlay だけを
  scanner credential ありに分離する。production activation 時は専用 credential を
  明示的に登録してから別 gate で有効化する。
- Desktop Release は tag 作成後、全 release と asset を Node に取り込んで 1 MiB の
  output buffer を超えた。GitHub CLI 側で release summary へ射影してから Node に渡し、
  release history の増加で prepare が失敗しないようにする。

### 2026-09-12 Verification follow-up

- PR #360 の Preview API は `/health` が HTTP 200、認証なしの
  `/internal/external-sync/outbound-scan` が HTTP 401。ブラウザでサインインし、
  API 通信先が `pr360--library-api.txcloud.app` であることを確認した。
- 回帰テストで再現した3つの不具合を修正した。
  - accepted / rejected ChangeSet の再承認は、Data や link を変更する前に拒否する。
  - review 経路の GitHub 取得 / ChangeSet 保存エラーは durable consumer へ返し、
    再試行対象にする。処理済みのファイルの再配送は既存の冪等保存で吸収する。
  - push / merged PR の本文は通知の commit SHA から取得する。遅延や再試行で
    branch HEAD が進んでも、別の本文を古い revision に結び付けない。
- Rust 関連 unit 141件、client の同期 / 設定 / 翻訳68件と TypeScript check が合格。
  追加した8件のRustテストのうち6件は修正前のコードで失敗することを確認した。
- API 1.11.8 / desktop 0.1.55。実 GitHub 往復と本番 engine / scanner の有効化は
  引き続き未完了。詳細は [verification report](verification-report.md) に記録する。

### 2026-12-26 本番化前の点検と修正

有効化すると通常の利用で壊れる不具合を、コードの点検で見つけて直した。

- **送信の競合判定**: ブランチ先頭のコミットを、最後に受理したコミットと比べていた。
  同じ GitHub repository に無関係なコミットが1件入るだけで、以後の送信がすべて競合になる。
  ファイルの blob SHA を比べるように変更した。
- **受信の競合判定**: push 前のコミットを、最後に受理したコミットと比べていた。
  コミットが違う場合だけファイルの中身を比べ、中身が違うときに競合とする。
- **upsert の未送信**: upsert は Record event を書かないため、直前の event の配信済み記録に
  一致して送信されなかった。event のない版には `<data_id>@<version>` を revision として使う。
- **全組織のリンク編集**: engine を有効にすると更新経路が全組織で versioned writer に替わり、
  リンク列と index 対象列の編集が拒否される。この2つの拒否と、版の指定がない編集の競合は、
  従来の writer で保存する。
- **リネーム**: hook は push だけを受け取り、push はリネームを削除と追加の2件で通知する。
  両方を受理すると Record が二重になり、次の編集で古いパスのファイルが復活した。
  削除と追加を含む push では GitHub の compare API でリネームの組を確かめ、1件の rename として review に出す。
- **古い送信の再試行**: 失敗した送信を後から手動で再試行すると、送信済みの新しい本文を古い本文で上書きした。
  同じ Record のより新しい版を送信済みなら、再試行を 409 で断る。

検証: `library-api` lib 691件、`inbound_sync` 156件、`integration_domain` 15件、
`outbound_sync` 7件、MySQL 8.0 での scanner / capture / 再試行 3件、clippy、fmt が成功。
実 GitHub との往復は `verification-report.md` の 2026-12-26 の節に記録した。

- **更新が 404 になる（2026-12-27、本番で発生）**: versioned writer は、scope と caller の
  所属一覧が組織と一致することも求める。所属一覧を持たない MCP の接続や、`x-operator-id` が
  Library の tenant のリクエストは、policy が許可しても `resource not found` になっていた。
  `library:UpdateRepo` の許可後に、組織の scope と `AuthorizedEditor` を渡すようにした。
  CI は同期を有効にした構成を通していなかったので、結合テストを `tachyon.yaml` の本番の設定でも実行する
  （`LIBRARY_TEST_SETTINGS=production`）。
- **下書きと復元でのリンク編集（2026-12-27）**: 同期を有効にすると、下書き（branch）での既存レコードの
  Relation の編集と、Relation が変わる版の復元を断っていた。通常の編集と同じく、versioned writer が
  リンク列と index 対象列を断ったときは従来の writer で保存する。この保存は Record event を書かず
  scanner に拾われないため、マージの直後に送信する。event がある版はこれまでどおり scanner が送る。

#### 残っている制約

- Library で新しく作ったレコードは、GitHub にファイルを作らない。送信されるのは、
  GitHub から受理したレコードと、旧 `ext_github` で同期を有効にしたレコードだけである。
- event を書かない保存の直後に API process が停止すると、その送信は scanner で回収されない。
- 競合した送信は、GitHub 側の変更を受理した後に手動で再試行すると、競合時点の Library の本文を送る。
  Library は受理した GitHub の本文のままなので、次に保存するまで両者の内容が食い違う。
- GitHub での削除を受理しても Record と link は残る。その Record を Library で編集すると、
  GitHub に同じファイルを作り直す。
- リネームは compare API が返す先頭 300 ファイルの範囲で判定する。範囲外は削除と追加の2件になる。

#### 有効化の手順

1. GitHub の許可画面と、GitHub から API への実際の webhook 配信を確認する。Preview ではできない。
   #524 以降、Preview の service account には `auth:AttachUserPolicy` と GitHub token の読み取り権限がなく、
   サインインが `Upstream authorization rejected` で止まる。Preview の client は本番 API に接続し、
   Preview API には `LIBRARY_API_BASE_URL` と `EXTERNAL_SYNC_DISPATCHER_URL` もない。
2. tachyon-apps の `packages/iac/host-config/production.yaml` で、Library の `oauth_broker.consumers` を直して配備する。
   2026-12-26 時点の登録は PR #400 の Preview 用のままで、本番では接続も token の読み取りも 403 になる。
   - `return_origins`: `https://planetlibrary.txcloud.app`
   - `webhook_origins`: `https://library-api.txcloud.app`
   - `token_reader_ids`: `sa_01ma8zzajzdrfjayfxyz2fhbyk`。#524 で API の実行主体が替わったが、
     登録は旧 `sa_01kr0ggcbt50j4bjryhgs9ewqs` のまま。
   2026-12-26 に [tachyon-apps #16367](https://github.com/quantum-box/tachyon-apps/pull/16367) でこの値に直してマージした。
   3 はこの変更が本番の Tachyon に配備されてから行う。
   GitHub App `tachyon-cloud` の Repository Webhooks 権限は 2026-10-15 に承認済みと記録されている。
3. `tachyon.yaml` の `library-api` の production で有効になる環境変数に
   `LIBRARY_ENABLE_EXPERIMENTAL_INTEGRATIONS`、`LIBRARY_EXTERNAL_SYNC_ENGINE_ENABLED`、
   `LIBRARY_GITHUB_OAUTH_BROKER_ENABLED` を `true` で、
   `LIBRARY_EXTERNAL_SYNC_OUTBOX_SCAN_AFTER` を有効化時刻で追加する。
4. API の配備後に、sync Worker の `EXTERNAL_SYNC_SCANNER_ENABLED` を `true` にする。
   画面での本文の編集は `live/checkpoint` で保存され、保存と同時には GitHub へ送られない。
   この scanner が無効な間は、別の経路の保存があるまで届かない（2026-12-27 に本番で確認）。
5. 本番の専用 repository で保存、受理、再読み込みを確認し、readiness 文書を更新する。

## 完了条件

- GA / experimental 表示が実際の runtime 保証と一致する。
- binding / link / ChangeSet / delivery の共通 kernel が GitHub 固有の repo / path / SHA に依存しない。
- 新しい provider は typed adapter と connection を追加し、同じ retry / idempotency / conflict / audit lifecycle を再利用できる。
- GitHub webhook を受理しただけの状態を同期成功として表示しない。
- GitHub 変更は Data を直接上書きせず、ChangeSet acceptance を通る。
- Library 保存の成否と GitHub delivery の成否を別状態として追跡できる。
- retry は at-least-once、同一 delivery は冪等である。
- 競合と削除は黙って上書き・hard delete されず、利用者が解決できる。

## リスクとフォローアップ

- Content Lifecycle BC の ChangeSet 実装状況により Phase 3 の分割が必要になる。
- Lambda から durable consumer を起動する基盤は Tachyon Cloud Apps 側の対応が必要になる可能性がある。
- 実 GitHub E2E には検証専用 account / repository と OAuth / webhook 設定が必要である。

### 2026-10-15 GitHub repository hook 管理の実装

- GitHub binding の保存時に Library endpoint を安定 ID で作成または既存 endpoint を再利用し、Tachyon OAuth broker 経由で GitHub hook を同期する。GitHub API 障害後の再保存は同じ endpoint と URL で再試行する。
- binding 単位の GraphQL 状態照会、hook 削除、配送再送を追加し、設定画面で接続状態、直近配送、失敗配送の再送を確認できるようにした。削除時も Library endpoint と ChangeSet 履歴は残す。
- ローカルでは `cargo check -p inbound_sync -p library-api`、`library_codegen`、GitHub 設定 UI/API クライアントの対象テスト 35 件、新規 UI/API クライアントの ESLint が成功した。クライアント全体の型検査は未変更の `extractFileContext.ts`、`dataLocation.ts`、`router.tsx` にある 3 件の既存エラーで失敗した。`ExternalSyncSection.tsx` 全体の ESLint は既存の effect 内 setState 規則違反が残る。
- Preview の GitHub App 権限、許可元 origin、実配送の往復確認は未実施。本番の許可元と inbound engine は有効化していない。Tachyon 側の設計・検証手順は `tachyon-apps/docs/src/tasks/in-progress/plt-4534-library-github-webhook-control/` に記録した。
