# Library CLI 仕様

対象: Library の org / repo / data / property / source を端末と自動化から操作するための CLI (`library`)。

human が触る運用コマンドであると同時に、coding agent が Library を読み書きするための実行系でもある。後者を想定しているため、出力は `--json` で機械可読にでき、対話が必要な操作は非対話環境では黙って進まず失敗する。

## 1. 位置づけ

| | |
| --- | --- |
| package | `apps/cli` (`library-cli`) |
| バイナリ名 | `library` / `ly` |
| 通信先 | library-api の REST / GraphQL / MCP endpoint |

クラウドコマンドは library-api の HTTP interface を使い、API 側の権限に従う。ローカルの `list` / `search` / `read` / `write` は、リポジトリの `library.yaml` を読んで Markdown を直接扱う。設定と使用例は [ローカルワークスペース](../../../apps/cli/README.md#ローカルワークスペース) を参照。

ビルド:

```bash
cargo build -p library-cli --release
```

## 2. 認証

REST / GraphQL / MCP は [Tachyon WIF](workload-identity.md) でキーレス接続できる。`pk_` で始まる Library API key を使う場合は Library client の API keys 画面で発行する。

ブラウザのサインインは MCP の `/mcp` 用トークンを取得する。REST / GraphQL には MCP 用トークンを送らない。

解決順序は次のとおりで、先に見つかったものが勝つ。

1. `--api-key` フラグ
2. 環境変数 `LIBRARY_API_KEY`
3. Tachyon WIF。呼び出し先は `--api-url`、`LIBRARY_API_BASE_URL`、既定 URL の順。テナントは `--operator-id`、`LIBRARY_OPERATOR_ID`、`TACHYON_TENANT_ID` の順。保存済み profile は使用しない
4. `library auth login` が保存したローカル profile

いずれも無い場合、API URL は本番の `https://library-api.txcloud.app` を使う。ローカルの library-api には `--api-url http://localhost:50055` か `LIBRARY_API_BASE_URL` で向ける。

```bash
library auth login --api-key pk_xxx --api-url https://api.example.com
library auth status
library auth logout
```

`auth login` は保存前に key を API に問い合わせて検証する。検証を飛ばす場合は `--no-verify`。

profile の保存先:

| | |
| --- | --- |
| 既定 | `$XDG_CONFIG_HOME/library/config.json`、未設定時は `~/.config/library/config.json` |
| 上書き | 環境変数 `LIBRARY_CONFIG` にファイルパスを指定 |
| permission | `0600` |

`auth status` は key 全体を出さず prefix だけを表示する。

### CI / agent での指定

OIDC 対応の CI では [WIF の設定例](workload-identity.md) に従う。`auth status` は設定の確認のみ行い、実際の交換は初回の API 呼び出し時に行う。従来の API キーを環境変数で指定する場合は次のとおり。

```bash
export LIBRARY_API_BASE_URL=https://api.example.com
export LIBRARY_API_KEY=pk_xxx
library --json repo list acme
```

## 3. グローバルオプション

| オプション | 用途 |
| --- | --- |
| `--api-url <URL>` | API base URL |
| `--api-key <KEY>` | REST / GraphQL / MCP 用 API key |
| `--operator-id <ID>` | `x-operator-id` header。path に organization を含まない一部 endpoint 用 |
| `--json` | 表ではなく生の JSON を出す |

`--json` の出力は API の response をそのまま流す。表形式は人間向けの整形であり、列や幅は互換性を保証しない。**スクリプトと agent は必ず `--json` を使うこと。**

## 4. コマンド

repository を取る引数はすべて `org/repo` の形で指定する。

### `org`

| コマンド | 説明 |
| --- | --- |
| `library org get <username>` | organization と配下 repo を表示 |
| `library org create <username> [--name --description --website]` | organization を作成 |
| `library org update <username> --name <name> [--description --website]` | organization を更新。**置換**で、渡さなかった `--description` / `--website` は消える |

`org update` は置換である。`PUT /v1beta/orgs/{org}` は受け取った payload から organization を組み直して保存するため ([apps/api/src/usecase/update_organization.rs](../../../apps/api/src/usecase/update_organization.rs))、名前だけ変えたつもりで description と website が NULL になる。残したい値は毎回渡し直すこと。

```bash
# description が消える
library org update acme --name '新しい名前'

# 残したいなら渡し直す
library org update acme --name '新しい名前' --description "$(library --json org get acme | jq -r .description)"
```

`repo update` はこれと違い、渡さなかった項目には触らない。

### `repo`

| コマンド | 説明 |
| --- | --- |
| `library repo list <org>` | organization の repo 一覧 |
| `library repo search [--org <org>] [--name <name>] [--limit <n>]` | repo を名前で検索。`--limit` の既定は 20。検索できるのは自分が所属する organization の中だけで、匿名の呼び出しは常に空を返す |
| `library repo get <org/repo>` | repo 詳細 |
| `library repo create <org/repo> [--name --description --public]` | repo を作成。`repo` 部分が username になる |
| `library repo update <org/repo> [--name --description --public --private --tag]` | repo 設定を更新。`--tag` は繰り返すと tag 一覧を置き換える |
| `library repo rename <org/repo> <new-username>` | repo の username を変更 |
| `library repo delete <org/repo> [--yes]` | repo と中身を削除 |

### `data`

| コマンド | 説明 |
| --- | --- |
| `library data list <org/repo> [--page --page-size]` | record 一覧。既定は `--page 1 --page-size 20` |
| `library data search <org/repo> <query> [--page --page-size]` | record を名前で検索 |
| `library data get <org/repo> <data-id>` | record 詳細 |
| `library data create <org/repo> --name <name> [--set ...]` | record を作成 |
| `library data update <org/repo> <data-id> --name <name> [--set ...]` | record の名前と指定した property を更新（patch）。無ければ 404 |
| `library data upsert <org/repo> <data-id> --name <name> [--set ...]` | 呼び出し側が決めた ID に record を作成、既にあれば更新。`PUT /v1beta/repos/{org}/{repo}/data/{data_id}/upsert` |
| `library data delete <org/repo> <data-id> [--yes]` | record を削除 |

`data update` は指定した property だけを書き換える patch で、指定しなかった property は保持される（`update_data` usecase は渡された property だけを `patch_atomically` で確定する）。record が無ければ 404 で失敗する。

`data upsert` は record が無ければ作成し、あれば `update` と同じ patch で更新する。違いは create-when-missing だけであり、既存 record に対する意味は同じ。同じ ID で再実行しても record と URL が変わらない。ID は `data_` に小文字を続けた形式（通常は `data_` + 小文字 ULID）。text 出力では `201` / `200` に応じて先頭に `created` / `updated` を表示し、`--json` は response をそのまま流す。

### `property`

| コマンド | 説明 |
| --- | --- |
| `library property list <org/repo>` | property 一覧 |
| `library property get <org/repo> <property-id>` | property 詳細 |
| `library property create <org/repo> <key> --type <type> [--display-name <label>] [--auto-generate]` | property を作成 |
| `library property update <org/repo> <property-id> [--name <key>] [--display-name <label>]` | property のkeyまたは表示名を更新 |
| `library property delete <org/repo> <property-id> [--yes]` | property を削除 |

`--type` の値: `string`, `integer`, `html`, `markdown`, `relation`, `select`, `multi_select`, `id`, `location`, `date`, `image`, `rich_text`, `boolean`。`html` は API 側で `rich_text` に置き換えられた旧型。

`--auto-generate` は `--type id` でのみ必須で、他の型に付けると拒否される。

property key はASCII英字で始まり、ASCII英字・数字・`_`・`-` のみを使う64文字以内の値。`name` はAPIで参照するkey、`display_name` は画面に表示するラベル。

### `source`

| コマンド | 説明 |
| --- | --- |
| `library source list <org/repo>` | source 一覧 |
| `library source get <org/repo> <source-id>` | source 詳細 |
| `library source create <org/repo> <name> [--url]` | source を追加 |
| `library source update <org/repo> <source-id> [--name --url --clear-url]` | source を更新。`--clear-url` で URL を外す |
| `library source delete <org/repo> <source-id> [--yes]` | source を削除 |

### `food`

| コマンド | 説明 |
| --- | --- |
| `library food import --table <xlsx> [--errata <xlsx>] [--apply]` | 日本食品標準成分表（八訂）増補2023年の公式Excel（＋正誤表）を COM-860 の下書き repo（食材・成分定義・成分値）へ取り込む。既定は dry run（書き込まない）。`--offline` は repo も読まずにファイルだけ検証する |

書き込みは `data upsert` と同じ `PUT .../data/{data_id}/upsert` だけを使い、data ID は業務キー（repo・出典・食品番号・成分識別子）の SHA-256 から決まるので、再実行しても record は増えない。人が編集する項目（`standard_name` / `reading` / `aliases` / `attribute_review_status`、成分定義の表示名・`default_display`・`method`）は新規作成時にしか書かない。隔離した行・セル・正誤表の食い違いがあると `--accept-quarantine` なしでは `--apply` を拒否する。公開（release）はしない。詳細・列の対応・出典の記録は [COM-861 タスク](../../tasks/in-progress/com-861-food-composition-import/task.md)。

### 削除の確認

`delete` は取り消せないため確認を求める。非対話環境 (CI / agent) には答える端末が無いので、prompt を黙って通すのではなく `--yes` が無ければ失敗する。

## 5. プロパティ値の指定

`data create` / `data update` / `data upsert` は property を 4 種類のフラグで埋める。

| フラグ | 解釈 |
| --- | --- |
| `--set <PROPERTY>=<VALUE>` | プレーン文字列 |
| `--set-markdown <PROPERTY>=<VALUE>` | Markdown（`{"markdown": …}`） |
| `--set-html <PROPERTY>=<VALUE>` | HTML ドキュメント（`{"html": …}`）。Html property に入れると v2 client がサンドボックス iframe で描画する |
| `--set-json <PROPERTY>=<JSON>` | 生 JSON。数値・真偽値・配列・relation 用 |

`<PROPERTY>` には **property 名と property id のどちらでも書ける**。CLI が repo の property 一覧を引いて名前を id に解決し、どちらにも一致しなければ既知の property 名を添えて失敗する。

値は `@` 前置でファイルから読める。

| 書き方 | 意味 |
| --- | --- |
| `--set body=hello` | 文字列 `hello` |
| `--set-markdown body=@notes.md` | `notes.md` の中身 |
| `--set body=@-` | 標準入力 |
| `--set body=@@literal` | 先頭が `@` の文字列 `@literal` |

```bash
library data create acme/docs \
  --name 'Release notes' \
  --set-markdown body=@RELEASE.md \
  --set-json tags='["release","2026-08"]'
```

```bash
git log --oneline -20 | library data create acme/docs --name 'Recent commits' --set body=@-
```

## 6. `library mcp`

Library API の MCP server を直接呼び出すか、端末上の Markdown を stdio MCP で提供する。HTTP の仕様は [MCP 連携仕様](mcp.md) を参照。

| コマンド | 説明 |
| --- | --- |
| `library mcp info` | `initialize` の結果を表示 |
| `library mcp tools` | 現在の credential で使える tool 一覧 |
| `library mcp call <name> [--arg --arg-json --arguments]` | tool を 1 つ呼ぶ |
| `library mcp config [--transport --name --no-key]` | MCP client 設定 JSON を出力 |
| `library mcp serve` | `library.yaml` で指定した Markdown を stdio MCP で提供 |

`mcp tools` は認証の有無で結果が変わる。key なしなら read tool だけ、key ありなら write tool も並ぶので、権限の確認に使える。

ただし `pk_` key は「その key を発行した organization」に対して検証されるため、organization を名指しできない呼び出しでは使えない。`tools/call` は tool の `org` 引数から拾えるが、`tools/list` には引数が無い。**`mcp tools` には `--operator-id` を付けること。** 付けないと key を渡していても匿名の一覧（read tool だけ）が返る。

```bash
library --operator-id tn_xxx mcp tools
```

```bash
library mcp call list_data --arg org=acme --arg repo=docs --arg-json page_size=5
```

`--arg` も `@path` / `@-` でファイルと標準入力を読む。引数全体を JSON で渡す場合は `--arguments`。

`mcp config` は client の設定ファイルへ貼れる形を出す。`--transport` は `http` (既定) と `sse`。

`sse` は Non-GA で、server 側が `LIBRARY_MCP_SSE_ENABLED=true` を設定した環境でしか route が登録されない。現行の Lambda 配信では有効化できないため、通常は `http` を使う。`--transport sse` を指定すると stderr にその旨を出す。

```bash
library mcp config --transport sse --name library
```

```json
{
  "mcpServers": {
    "library": {
      "headers": {
        "Authorization": "Bearer pk_example"
      },
      "type": "sse",
      "url": "https://api.example.com/sse"
    }
  }
}
```

出力に key が含まれる場合は stderr に警告を出す。設定を共有したりログに残す場合は `--no-key` を使い、key は client 側で入れる。

## 7. coding agent から使う

agent には MCP と CLI の 2 経路がある。使い分け:

- **MCP**: agent が Library を「道具」として持ち、tool schema 経由で呼ぶ。tool 一覧が client に見えるため探索的な利用に向く。
- **CLI**: shell を持つ agent がパイプやファイルと組み合わせて使う。`@-` で他コマンドの出力をそのまま record に流せるのはこちらだけ。

CLI を agent に使わせる場合の前提:

1. `LIBRARY_API_BASE_URL` と `LIBRARY_API_KEY` を環境に置く (`auth login` に依存させない)
2. すべての呼び出しに `--json` を付ける
3. `delete` には `--yes` を付ける。付け忘れは prompt ではなくエラーになる

```bash
export LIBRARY_API_BASE_URL=https://api.example.com
export LIBRARY_API_KEY=pk_xxx

library --json repo list acme
library --json data list acme/docs --page-size 50
```

## 8. 既知の制約

- `library repo rename` は MCP tool には出していない（CLI / REST / GraphQL のみ）。認可の欠落は解消済みで、`PUT /v1beta/repos/{org}/{repo}/change-username` は `library:UpdateRepo` の resource-level チェックを通す（[apps/api/src/usecase/change_repo_username.rs](../../../apps/api/src/usecase/change_repo_username.rs)）。repo の owner / writer 以外は 403 になる。
- `org update` は置換であり、部分更新の口は無い。`data update` / `data upsert` は指定した property だけの patch。`repo update` / `property update` / `source update` は渡した項目だけを送る。
- Library client が発行する API key は service account に紐づくが、その service account に policy を付ける経路が無いため、現状どの key でも書き込みが 403 / 401 になる。§7 の agent / CI 手順は本番では成立しない。追跡は [PLT-4037](https://linear.app/issue/PLT-4037)。
- `repo search` は tenant 全体のディレクトリにはならない。executor が所属しない organization を `--org` に渡した場合も、認証なしで呼んだ場合も、エラーではなく空の一覧が返る ([apps/api/src/usecase/search_repo.rs](../../../apps/api/src/usecase/search_repo.rs))。公開 repo を名前で引く用途には使えないので、`library repo list <org>` や `library org get <org>` を使う。
- 表出力は互換性を保証しない。
- `mcp config --transport sse` が出す設定は、SSE を有効化した server にしか繋がらない。既定の配信では `http` を使う。詳細は [MCP 連携仕様](mcp.md) の GA status。

## 9. 実装参照

- CLI エントリポイント: [apps/cli/src/main.rs](../../../apps/cli/src/main.rs)
- 認証・profile: [apps/cli/src/config.rs](../../../apps/cli/src/config.rs)
- HTTP client: [apps/cli/src/client.rs](../../../apps/cli/src/client.rs)
- 出力整形: [apps/cli/src/output.rs](../../../apps/cli/src/output.rs)
- 各コマンド: [apps/cli/src/commands](../../../apps/cli/src/commands)
