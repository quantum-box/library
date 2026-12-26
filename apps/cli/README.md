# Library CLI

Library の org / repo / data / property / source を端末と自動化から操作する CLI です。`library` と短縮名の `ly` で同じコマンドを使えます。

human が触る運用コマンドであると同時に、coding agent が Library を読み書きするための実行系でもあります。後者を想定しているため、出力は `--json` で機械可読にでき、対話が必要な操作は非対話環境では黙って進まず失敗します。

`library list`、`search`、`read`、`write` は端末上の Markdown を扱います。クラウドコマンドは library-api の REST / GraphQL / MCP endpoint に接続し、API 側の権限に従います。

## インストール

```bash
cargo install --path apps/cli --locked
```

`library` と `ly` が Cargo の `bin` ディレクトリにインストールされます。ビルドだけ行う場合は `cargo build -p library-cli --release` で `target/release/` に両方のバイナリが生成されます。

## ローカルワークスペース

各リポジトリのルートに `library.yaml` を置き、読む Markdown フォルダを `root` に指定します。パスは設定ファイルからの相対パスです。リポジトリ全体を使う場合は `root: .` を指定します。

```yaml
root: docs
```

リポジトリ内でコマンドを実行すると、現在のディレクトリから Git のルートまで探して最も近い `library.yaml` を読み込みます。コマンドに渡す Markdown のパスは `root` からの相対パスです。認証や API サーバーは不要です。

```bash
ly list
ly search '今日のメモ'
ly write '日誌/今日.md' --markdown '# 今日のメモ'
ly --json read '日誌/今日.md'
```

任意の場所から開く場合は `ly --workspace /path/to/repo list` のようにフォルダを指定します。そのフォルダに `library.yaml` があれば設定が適用されます。設定のないフォルダはそのまま指定できます。

`write` は `--markdown @file.md` や `--markdown @-` も受け付けます。既存ノートを更新するときは、`read --json` が返す `revision` を `write --revision <revision>` で渡します。読み込み後に他のエディタで内容が変わっていれば、保存は競合エラーになります。

フォルダ階層と Markdown 本文（YAML frontmatter を含む）はそのまま保存されます。対象は UTF-8 の `.md` ファイルで、本文の上限は 8 MiB です。ドットから始まるファイル・フォルダとシンボリックリンクは対象外です。Library は書き込みの調停にフォルダ直下の `.library-lock` を使います。

### ローカル MCP

リポジトリ内で `ly mcp serve` を起動します。stdio 対応クライアントの設定にはバイナリとリポジトリの絶対パスを指定できます。

```json
{
  "mcpServers": {
    "library-local": {
      "command": "/absolute/path/to/ly",
      "args": ["--workspace", "/absolute/path/to/repo", "mcp", "serve"]
    }
  }
}
```

`list_notes` と `search_notes` は、続きがあれば `next_offset` を返します。次の呼び出しの `offset` に渡してください。`read_note` で返った `revision` は `write_note` で同じファイルを更新するときに使います。

## 認証

既定はブラウザでのサインインです。

```bash
library auth login          # ブラウザが開き、Tachyon でサインインする
library auth status
library auth logout
```

Library API が `/.well-known/oauth-protected-resource` で案内する認可サーバーを使い、PKCE 付きの Authorization Code フローで MCP 用トークンを取得します。トークンは MCP の `/mcp` リソースに発行され、CLI の MCP 呼び出しにだけ送信し、REST / GraphQL には送りません。期限前に refresh token で自動更新されます。`--no-browser` では URL を表示するので、CLI と同じマシン上のブラウザで開いてください。

REST / GraphQL / MCP には [Tachyon WIF](../../docs/specs/integrations/workload-identity.md) または Library client の API keys 画面で発行した `pk_` キーを使えます。キーを保存する場合は次のコマンドを実行します。

```bash
library auth login --api-key pk_xxx
```

`--api-key` の場合、保存前に `/health` で接続先を確認します。省略する場合は `--no-verify` を指定します。キーの権限は対象の非公開 Repo で確認してください。`auth status` はキーの一部だけを表示し、ブラウザのトークンは表示しません。

解決順序は次のとおりで、先に見つかったものが勝ちます。

1. `--api-key` フラグ
2. 環境変数 `LIBRARY_API_KEY`
3. Tachyon WIF（下記）
4. `library auth login` が保存したローカル profile（API key は REST / GraphQL / MCP、ブラウザのサインインは MCP のみ）

いずれも無い場合、API URL は本番の `https://library-api.txcloud.app` を使います。ローカルの library-api に向けるときは `--api-url http://localhost:50055` か `LIBRARY_API_BASE_URL` を指定します。

profile の保存先:

| | |
| --- | --- |
| 既定 | `$XDG_CONFIG_HOME/library/config.json`、未設定時は `~/.config/library/config.json` |
| 上書き | 環境変数 `LIBRARY_CONFIG` にファイルパスを指定 |
| permission | `0600` |

### CI でのキーレス接続

Library の「API」タブにある「キー不要の接続（WIF）」で接続を追加し、表示された設定をワークフローに貼り付けます。Tachyon CLI からも登録できます。GitHub Actions のジョブでは `id-token: write` を許可します。`LIBRARY_API_KEY` は未設定にします。

```bash
export TACHYON_TENANT_ID=tn_...
export TACHYON_WORKLOAD_IDENTITY_APP_ID=library-wif-reader-...
export TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT=library
library --json repo list acme
```

WIF 使用時は profile の接続先・認証情報を読み込まず、取得した短期トークンも保存しません。OIDC ファイルを使う場合や、登録・更新手順については [Tachyon WIF の設定](../../docs/specs/integrations/workload-identity.md) を参照してください。

## コマンド

repository を取る引数はすべて `org/repo` の形で指定します。

| グループ | コマンド |
| --- | --- |
| `auth` | `login` `status` `logout` |
| `org` | `get` `create` `update` |
| `repo` | `list` `search` `get` `create` `update` `rename` `delete` |
| `data` | `list` `search` `get` `create` `update` `upsert` `delete` |
| `property` | `list` `get` `create` `update` `delete` |
| `source` | `list` `get` `create` `update` `delete` |
| `api-key` | `create` `list` `revoke` |
| `mcp` | `info` `tools` `call` `config` |

各コマンドの引数は `library <group> <command> --help` で確認できます。

`--json` の出力は API の response をそのまま流します。表形式は人間向けの整形であり、列や幅は互換性を保証しません。**スクリプトと agent は必ず `--json` を使ってください。**

`data update` は指定した property だけを書き換える patch で、指定しなかった property は保持されます。record が無ければ 404 で失敗します。

`data upsert <org/repo> <data-id>` は呼び出し側が決めた ID に record を作成し、既にあれば `update` と同じ patch で更新します。違いは record が無いときに作成する点だけです。同じ ID で再実行しても record と URL は変わらないので、生成したページを何度も公開し直す用途（Claude artifact の代わりに Library を使う流れ）に向いています。ID は `data_` に小文字を続けた形式で、通常は `data_` + 小文字の ULID にします。text 出力では先頭に `created` / `updated` を表示します。

### API キー

```bash
library api-key create acme --name ci --role reader
library api-key list acme
library api-key revoke acme pak_01xxxx
```

`--role` は組織のすべての repository に対する権限です。省略すると公開 repository しか読めません。

| `--role` | できること |
| --- | --- |
| （省略） | 公開 repository の読み取り |
| `reader` | 非公開を含む全 repository の読み取り |
| `writer` | `reader` に加えて record の作成・更新 |
| `owner` | `writer` に加えて repository の削除・メンバー管理・**API キーの発行と失効** |

発行と失効は organization の owner の操作です。CLI が使う `pk_` キーでこれを行うには、そのキー自体が `--role owner` で発行されている必要があります。それ以外のキーは record の読み書きはできますが、キーの発行はできません。

`create` の出力にだけキーの値が入ります。`list` は値を返しません。

### 削除の確認

`delete` は取り消せないため確認を求めます。非対話環境 (CI / agent) には答える端末が無いので、prompt を黙って通すのではなく `--yes` が無ければ失敗します。

## プロパティ値の指定

`data create` / `data update` / `data upsert` は property を 4 種類のフラグで埋めます。

| フラグ | 解釈 |
| --- | --- |
| `--set <PROPERTY>=<VALUE>` | プレーン文字列 |
| `--set-markdown <PROPERTY>=<VALUE>` | Markdown |
| `--set-html <PROPERTY>=<VALUE>` | HTML ドキュメント。Html property に入れると v2 client がサンドボックス iframe で描画します |
| `--set-json <PROPERTY>=<JSON>` | 生 JSON。数値・真偽値・配列・relation 用 |

`<PROPERTY>` には **property 名と property id のどちらでも書けます。** CLI が repo の property 一覧を引いて名前を id に解決し、どちらにも一致しなければ既知の property 名を添えて失敗します。

値は `@` 前置でファイルから読めます。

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

HTML ファイルをそのまま artifact として公開し、同じ ID で更新し続ける例です。`body` は `property_type: html` の property で、repo にはそれ以外の本文系 property（RichText / Markdown）が無い前提です。

```bash
library data upsert acme/artifacts data_01k4qz3v8m2x7h9d1c5n6p8r0t \
  --name 'Weekly report' \
  --set-html body=@report.html
```

## MCP

`library mcp tools` や `library mcp call` で Library API の MCP server を直接呼べます。端末上の Markdown を提供するには [ローカル MCP](#ローカル-mcp) の `library mcp serve` を使います。

```bash
library mcp tools
library mcp call list_data --arg org=acme --arg repo=docs --arg-json page_size=5
```

`mcp tools` は認証の有無と OAuth スコープで結果が変わります。WIF で一覧に表示されるツールも、実行時はバインディングと対象 Repo のポリシーに従います。

MCP client 用の設定はそのまま出力できます。

```bash
library mcp config --no-key
```

```json
{
  "mcpServers": {
    "library": {
      "type": "http",
      "url": "https://library-api.txcloud.app/mcp"
    }
  }
}
```

`--transport` は `http` (既定) と `sse` を取りますが、**`sse` は Non-GA で既定 off です。** server 側が `LIBRARY_MCP_SSE_ENABLED=true` を設定した環境でしか route が登録されないため、通常は `http` を使ってください。

## 開発

```bash
cargo test -p library-cli
cargo clippy -p library-cli --all-targets
cargo fmt -p library-cli
```

## 仕様

- [Library CLI 仕様](../../docs/specs/integrations/cli.md) — 全コマンドの引数、既知の制約
- [MCP 連携仕様](../../docs/specs/integrations/mcp.md) — tool 一覧、transport、GA status
