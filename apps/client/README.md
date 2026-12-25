# Library

Library の React クライアントです。データの境界は GitHub に寄せ、日常の編集体験は Notion のようにページ中心で扱います。

```text
Organization
└── Repository
    ├── Data (page / structured row)
    └── Property (schema)
```

ホームでは最近編集したページから作業を再開し、サイドバーでは `organization/repository` を選びます。リポジトリの「データ」では、同じレコードをテーブル、リスト、ボード、ノードビュー、タイムラインで表示できます。

## ビューの作成と共有

「データ」のタブ列で「＋」を押し、任意のビュー名と共有範囲を指定して表示形式を選びます。タブが収まりきらないときは「⌄」で一覧を開けます。

- **自分のみ** が初期値です。既存の個人ビューも引き続き自分だけに表示されます。個人ビューの列幅や並び順は端末ごとに保存されます。
- **共有** を選ぶと、リポジトリのメンバーが同じビューを開けます。編集者は名前を変更したり、絞り込みや表示列の変更を「全員に反映」で保存したりできます。公開リポジトリでも、一般の閲覧者には共有ビューは表示されません。

個人ビューの「…」から「共有ビューとして複製」を選ぶと、元のビューを残してメンバー用のコピーを作れます。共有ビューの「…」では「自分用に複製」と「リンクをコピー」を選べます。メンバーがリンクを開くと保存した表示に切り替わり、検索欄の入力や開いていたレコードは含まれません。

共有範囲の設定はビューに適用されます。レコードの閲覧権限は変わらず、個人ビューで編集したレコードも元のリポジトリに反映されます。ビューを削除してもレコードは残ります。

[共有範囲の選択](docs/screenshots/repository-views/data-new-shared-view-ja.png) · [共有リスト](docs/screenshots/repository-views/data-list-ja.png) · [スマートフォンでの表示](docs/screenshots/repository-views/data-list-mobile-ja.png)

## UI とランタイム

| 対象 | 実装 |
|---|---|
| Web | React 19 + Vite 8 |
| Desktop | Tauri v2 (macOS / Windows / Linux) |
| Mobile | Tauri v2 (iOS / Android) |
| UI system | `@tachyon-sdk/native-ui` + Tailwind CSS v4 |
| Routing / data grid | TanStack Router / TanStack Table |
| Rich text | BlockNote |
| Local-first | PGlite + Yjs + IndexedDB |
| Durable / realtime | Photon Engine + Photon Live |

Native UI は固定 commit の codeload tarball を利用します。通常の npm install に強い GitHub 認証は不要です。

## ローカルワークスペース

デスクトップ版の「新規作成」で Markdown か Jupyter Notebook を選び、保存先を指定します。「フォルダを開く」でリポジトリや作業フォルダを選んでおくと、フォルダ内に直接作成できます。サインインやネット接続、Jupyter の起動は不要です。タブごとに別のフォルダを選べます。

- **ファイル**では選んだフォルダを起点にツリーをたどれます。検索欄に `LocalWorkspace` や `desktop/Local` のようにファイル名や相対パスの一部を入力すると、下の階層も検索します。上下キーで移動し、Enter で開きます。Esc で検索を解除します。
- **ノート**では Markdown（`.md`）と Jupyter Notebook（`.ipynb`）のパスと本文を検索できます。ノートブックではセルのソースを検索し、出力は検索対象から除きます。リポジトリ直下の `library.yaml` に `root` があれば、[CLI と MCP](../cli/README.md#ローカルワークスペース) と同じ場所だけを対象にします。
- **新規作成** では今表示している「ファイル」か「ノート」を起点に、`reports/weekly` のような相対パスを指定できます。必要なサブフォルダと選んだ形式のファイルを作成し、そのまま編集を始められます。同じ名前のファイルは上書きしません。
- **ファイルを開く** から Markdown や Jupyter Notebook を直接選べます。[サンプルノートブック](docs/jupyter-preview.ipynb) には、Python コードと実行結果、グラフが含まれます。
- **Markdown の編集** には BlockNote を使えます。`.md` の「Markdown を編集」か、ノートブック内の Markdown セルの「編集」を押します。元の記法を直接直すときは「Markdown ソース」に切り替えます。「保存」または ⌘S / Ctrl+S で元のファイルに書き込みます。
- **ノートブックの編集** はオフラインでも使えます。セルをダブルクリックして編集し、「＋コード」「＋Markdown」でセルを挿入します。「保存」または ⌘S / Ctrl+S で元の `.ipynb` に書き込みます。Python セルを実行するときは「プレビュー機能」で「ローカル Jupyter」をオンにします。[編集と保存の手順](docs/jupyter-preview.md#セルを編集して保存する)も参照してください。

「相対パスをコピー」は、ファイルまたはノートの一覧の起点からのパスをコピーします。外部で変更したファイルは一覧上部の再読み込みボタンで更新します。コードなどのテキストは先頭 128 KiB まで読み取り専用で表示します。Markdown は 8 MiB、Jupyter Notebook（nbformat 4）は 32 MiB まで表示できます。ほかのファイルをプレビュー中に左上のノート名を押すと、[Jupyter の実行結果](docs/jupyter-preview.md) を残したまま開いていたノートに戻れます。

ドットで始まる名前とシンボリックリンクは一覧に表示しません。ファイルの検索は `node_modules`、`__pycache__`、`target`、`venv` の下を省きます。必要な場合はツリーで開けます。検索は最大 60,000 項目を確認し、250 件まで表示します。

### 最近開いた項目

ローカルワークスペースに戻ると、最後に開いたフォルダとファイル、または単独で開いた Markdown や Jupyter Notebook をディスクから読み直します。フォルダ内のファイルが移動していても、フォルダから別のファイルを選べます。macOS では[前回のタブもまとめて復元します](docs/macos-window-tabs.md#再起動後の復元)。新しく開いたタブでは、画面上部の「最近開いた項目」から場所を選びます。

フォルダを開いているときは、上部の履歴アイコンとフォルダ名を押すと、同じフォルダで開いたファイルや別のリポジトリに戻れます。履歴にはフォルダと単独で開いたファイルを合計 10 件、各フォルダ内のファイルを 8 件まで記録します。「この端末の履歴を消去」を押すと、現在の表示を保ったまま履歴が空になります。元のファイルは残ります。

履歴はこの端末のアプリデータ内に `local-workspace-v1.json` として保存します。同じ端末の同じ OS ユーザーが使う Library で共有され、クラウドには同期しません。保存するのは場所の識別子、種別、パスと「ファイル」「ノート」の区別です。ファイルの中身、検索語、Jupyter の接続情報や出力は含みません。復元時にコードが実行されることはありません。

## Cloud 版のノートブック

Library Git Server を使うリポジトリでは、サインイン済みで閲覧権限があれば `main` の `.ipynb` を選んでセルと保存済みの出力を読めます。更新権限があれば、セルの編集、追加、並べ替え、削除ができます。「コミット…」で変更を確認し、メッセージを入力して「main にコミット」を押します。対象は nbformat 4、4 MiB 以下の既存ファイルです。公開ページにはノートブックを表示しません。[対応する出力と使い方](docs/jupyter-preview.md#cloud-版でノートブックを読む) と [API 仕様](../../docs/specs/apis/rest-api.md#repo-バックエンド) を参照してください。

## 認証

通常のサインインは次の順で行います。

1. Cognito `USER_PASSWORD_AUTH`
2. Cognito `GetUser`
3. Library GraphQL `signInWithPlatform(allowSignUp: true)`
4. Library user id を含むセッションを保存

期限の近いアクセストークンは `REFRESH_TOKEN_AUTH` で更新します。認証後はユーザー単位の PGlite / IndexedDB 名前空間へ切り替わるため、一度画面を再初期化します。手入力トークンは `VITE_ENABLE_DEV_TOKEN_AUTH=true` のローカル開発時だけ表示されます。

## 公開ルート (read-only)

public repository はサインインなしで閲覧できます。

| ルート | 内容 |
|---|---|
| `/public/{org}/{repo}` | repository の Data 一覧（読み取り専用） |
| `/public/{org}/{repo}/{dataId}` | Data 1件のページ表示（本文は編集不可） |

- `/public/...` だけが `AuthGate` の外側で描画されます。ワークスペース側の provider（records / databases / views / attachments）は読み込まれません。
- この2つのルートからの API 読み取りは常に匿名で行われ、セッションがあっても `Authorization` ヘッダーを付けません。サインイン中のオーナーが自分の repository を開いても、匿名の訪問者と同じ内容が表示されます。
- repository が private の場合、`is_public` と API の 403 の両方で弾き、サインイン導線を表示します。存在しない場合は 404 として区別します。
- org username が `public` の organization はこのルートに隠されます（静的セグメントが `$organization` より優先されるため）。アプリ内の他のルートからは通常どおり開けます。

## ローカル開発

```bash
cd apps/client
cp .env.example .env.local
npm ci

# Web
npm run dev

# Desktop
npm run tauri:dev

# Checks
npm run type-check
npm run test
npm run test:e2e
```

`.env.local` には最低限 `VITE_COGNITO_CLIENT_ID` を設定してください。ローカル Library API の既定値は `http://127.0.0.1:50053` です。

## ビルド

```bash
# Web
npm run build

# Desktop
npm run tauri:build

# Native project generation (初回のみ)
npm run tauri:android:init
npm run tauri:ios:init

# Mobile
npm run tauri:android:build
npm run tauri:ios:build
npm run tauri:ios:build:sim
```

Tauri の生成物は `src-tauri/gen/android` と `src-tauri/gen/apple` に作られます。Android Studio / Xcode と各 SDK のセットアップは Tauri のプラットフォーム要件に従います。

## アプリアイコン

全プラットフォームのアイコンは `src-tauri/icons/icon-manifest.json` から生成します。元は `src/assets/brand/library-logo/badge-dark.svg` で、プラットフォームごとの要件に合わせた派生を同じディレクトリに置いています。

| ソース | 用途 |
|---|---|
| `icon-source.svg` | macOS / Windows / Linux。バッジを macOS のアイコングリッド（1024 中 824）に収め、周囲は透明 |
| `bg_color` (`#07172f`) | iOS。透明部分をブランドネイビーで埋めて全面塗りにする |
| `icon-source-android-bg.svg` | Android adaptive icon の背景レイヤー |
| `icon-source-android-fg.svg` | 同・前景レイヤー。safe zone (61%) に収まるよう縮小済み |
| `icon-source-android-monochrome.svg` | Android 13 のテーマアイコン。単色＋実際の透明な隙間 |

```bash
npx tauri icon src-tauri/icons/icon-manifest.json
```

生成後、iOS のアイコンからアルファチャンネルを落とします（App Store はアルファ付きアイコンを弾きます）。

```bash
python3 -c "from PIL import Image; import glob; [ (lambda im: (lambda f: (f.paste(im, mask=im.split()[3]), f.save(p)))(Image.new('RGB', im.size, (7,23,47))))(Image.open(p).convert('RGBA')) for p in glob.glob('src-tauri/icons/ios/*.png') ]"
```

マニフェストの `android_fg_scale` は現行 CLI では反映されないため、前景の縮小はソース SVG 側で行っています。

## 設定上の注意

- Production CSP は現在の Cognito、Tachyon API、Library API、Photon Live の origin に限定しています。接続先を変えた場合は `src-tauri/tauri.conf.json` も更新してください。
- WebView 内の認証保存は差し替え可能な `AuthTokenStorage` を通します。現時点の既定実装は `localStorage` です。
- Chat と Engine の production endpoint は環境変数で明示してください。Web 開発時の相対 `/api/*` は Vite proxy 経由です。
