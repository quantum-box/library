# Changelog

## 2026-12-27 - レコードの更新が「見つからない」と断られるのを直す

- 本番で GitHub 同期を有効にしてから、MCP コネクタなどでのレコードの更新が `NotFoundError: resource not found` で失敗していた。編集できる人の更新は、所属の情報を持たない接続や、`x-operator-id` に Library 自身を指定したリクエストでも保存する。権限がない人の更新は、これまでどおり断る。
- 同じ条件で、子ページを作ったときに親ページの本文へリンクが足されなかったのも直す。

## 2026-12-26 - v2 のリポジトリ画面のヘッダーとタブをそろえる

- リポジトリのどの画面でも、上に「組織 / リポジトリ」、その下に「概要、データ、プロパティ、API、設定」のタブを、同じ位置と順番で出す。
- タブと重なっていたヘッダーの「設定」「データを開く」と、戻る矢印をなくす。
- Git サーバーなど外部のリポジトリにもタブを出す。使えない「データ」「プロパティ」は、API の画面でも出さない。
- プロパティの画面の幅を、API と設定の画面にそろえる。
- デスクトップ版を 0.1.196 にする。

## 2026-12-26 - v2 の本文の図を拡大して見られるようにする

- Mermaid と PlantUML の図を、クリックか拡大ボタンで画面いっぱいに開ける。横に長い図は文字が小さくて読めなかった。
- 最大 600% まで拡大し、ドラッグで動かせる。操作は画像の拡大と同じ。
- デスクトップ版を 0.1.195 にする。

## 2026-12-26 - 複数のリポジトリをまとめて作るテンプレートを追加する

- 「テンプレート」から、課題管理、顧客・商談管理、会議と決定事項のリポジトリ一式を作れる。
  列、選択肢、リポジトリ同士のリレーション、保存済みビューがそろった状態で始まる。
- 自分の組織のリポジトリを、テンプレートとして公開できる。レコード、メンバー、画像は含まれない。
- 公開前の確認では、公開される名前を一覧で読み、直したい列だけ開いて変えられる。
- デスクトップ版を 0.1.194 にする。

## 2026-12-26 - 本番で GitHub 同期を使えるようにする

- リポジトリを GitHub につなぎ、取り込んだ Markdown の編集を双方向に同期できるようにする。
  Library での編集は GitHub にコミットし、GitHub への push は確認待ちの変更として届く。
- 失敗した送信の自動再送は、本番での往復を確認するまで無効のままにする。

## 2026-12-26 - v2 のダークモードのロゴと、共同編集が競合したときの文言を直す

- ダークモードで、小さいロゴの輪が背景に沈んで見えなかったのを直す。ホーム、サイドバー、ログイン、チャットが対象。
- 共同編集が競合で終わったとき、「編集は通常どおり保存されます」ではなく、まだ保存されていないことと、
  次に編集すると保存されることを伝える。
- この文が折り返すと、警告アイコンが縮んでいたのを直す。
- デスクトップ版を 0.1.193 にする。

## 2026-12-26 - v2 のホームの重複をなくす

- 最近のデータを「最近のアクティビティ」の1つにまとめる。同じデータが最大3か所に出ていた。
  「作業を続ける」と「作業中のデータ」はなくなる。
- PC で2つあった「新しいデータ」ボタンを1つにする。
- サイドバーを固定しているときは、同じ内容の「リポジトリ」カードをホームに出さない。
- デスクトップ版を 0.1.192 にする。

## 2026-12-26 - API キーなしの接続（WIF）を、画面から追加できるようにする

- リポジトリの「API」タブに「キー不要の接続（WIF）」を足す。GitHub Actions やほかの OIDC 発行元を登録し、
  表示された設定をジョブに貼り付けると、API キーを保存せずに `library` CLI から接続できる。
- 追加と削除は組織のオーナーだけができる。権限は閲覧者か編集者で、組織の全リポジトリに効く。
- デスクトップ版を 0.1.191 にする。

## 2026-12-26 - v2 の角の丸みと日本語の書体をそろえる

- ダイアログの角を 12px、カードを 8px にする。画面によって 8px、10px、12px が混ざっていた。
- 日本語表示のとき、Windows でも端末の標準の書体（Yu Gothic UI）を使う。Mac と iPhone の書体は変わらない。
- デスクトップ版を 0.1.190 にする。

## 2026-12-26 - v2 の背景と文字の色を、色味のないグレーにそろえる

- チャット、ノードビュー、作成ダイアログなどに残っていた青みのあるグレーを、ホームなどと同じ
  色味のないグレーに変える。ダークモードのチャットだけ紺色だったのもなくなる。
- チャット内のリンクを、ほかの画面と同じ青にする。
- ダークモードで、本文の「/」メニューの枠だけ白く目立っていたのを直す。
- デスクトップ版を 0.1.189 にする。

## 2026-12-26 - HTML のレコードを、画面上で編集できるようにする

- HTML のレコードに「デザイン」タブを足す。要素を選んで移動、リサイズ、複製、削除、並べ替えができ、
  文字、色、文字サイズ、余白などを変えられる。
- 変えた箇所だけを書き換え、コメントやスクリプト、元の書き方は残す。
  スクリプトが作る文字や要素は対象外で、コードタブで変更する。
- デザインの変更は「保存」を押すまで下書きになり、「破棄」で保存済みの状態に戻せる。
  未保存のまま別のページへ移るときは確認を出す。
- デスクトップ版を 0.1.188 にする。

## 2026-12-26 - v2 の主役の色を、ロゴの青にする

- ボタン、リンク、選択中の表示を、共通 UI 部品の既定だった青紫からロゴの青 `#1557ff` に変える。
  ダークモードの文字とアイコンは、読みやすい `#4d7cff` にする。
- 本文のリンクは、ブラウザー既定の色ではなく同じ青で表示する。
- タイムライン、ボード、ビューのタブ、本文のチェックボックスに直書きしていた青紫も同じ青にそろえる。
  ブランチの「マージ済み」など、状態を区別する色は変えない。
- デスクトップ版を 0.1.187 にする。

## 2026-12-26 - 列を追加した直後に開いたセルの編集欄が、すぐ閉じるのを直す

- 表で列を追加し、パネルが消えた直後にセルを押すと、フォーカスが「＋」ボタンに戻って
  編集欄が閉じることがあった。すでに別の入力へ移ったフォーカスは戻さない。
- デスクトップ版を 0.1.186 にする。

## 2026-12-26 - GitHub 双方向同期の誤った競合と、届かない保存を直す

- 同じ GitHub リポジトリに無関係なコミットが入っても競合にしない。ファイルの中身で判定する。
- upsert で保存した内容も GitHub に送る。
- 同期エンジンを有効にしても、リンク列と index 対象列を編集できるようにする。
- GitHub でファイルをリネームしても、レコードを二重に作らず、同じレコードのまま追従する。
- 古い送信を再試行しても、送信済みの新しい本文を上書きしない。
- 同期は本番ではまだ無効のまま。

## 2026-12-25 - v2 の誤った表示と、ダークモードで見えないボタンを直す

- ダークモードで白地に白になっていたアイコンとボタンを、主要ボタンと同じ配色にする。
  ライトモードでも、黒に近い色から青紫に変わる。
- ステータスのない文書を「未完了」「バックログ」と表示しない。更新後の初回だけ、各端末が
  リポジトリを全件読み直す。
- 本文の保存が終わるまで、ヘッダーに「保存済み」と出さない。保存の状態は1つの表示にまとめる。
- サイドバーに検索を置き、`G H` でホームを開けるようにする。デモのチャットと、本番ビルドの
  同期状況は、検索候補とショートカットに出さない。
- API キーが組織の全リポジトリに効くことを説明に反映し、日本語の用語をそろえる。
- デスクトップ版を 0.1.184 にする。

## 2026-12-25 - レコードの画面に、紐づくレコードと一覧の表を出す

- リレーションで自分を指しているレコードを、プロパティと同じ並びに状態つきで表示する。
  3件目からは「一覧で開く」で右側の表にまとめる。複数の値を持つリレーションの列にも同じボタンを出す。
- 表は状態で絞り込み、状態順か名前順に並べ、親でまとめられる。「依存している」の列も出す。
- `GET .../data/{data_id}/relations?details=true` が、相手の状態・親・依存先を返す。
- Tachyon の feature flag `feature.library.linked_records` をオンにした会社だけに出す。
  `GET /v1beta/repos/{org}/{repo}/features` で確かめる。
- デスクトップ版を 0.1.181 にする。

## 2026-12-25 - 使えない接続には MCP の `create_org` を出さない

- Claude などからサインインしてつないだ接続では、組織の作成が必ず失敗していた。
  `create_org` をツールの一覧から外し、呼ばれたときは Library の画面で組織を作り、
  接続し直して選ぶよう案内する。

## 2026-12-24 - v2 の Google とパスキーのログインを有効にする

- 本番の Web 版とネイティブ版に「Google で続行」と「パスキーで続行」を表示する
  (`VITE_COGNITO_HOSTED_UI_DOMAIN=auth-pool.n1.tachy.one`)。
- Cognito の `planet-library-client` に、コールバック URL、認可コードフロー、
  `openid email profile`、Google、`ALLOW_USER_AUTH` を設定した。ユーザープール全体の
  設定は変えていないため、認証アプリの MFA を使うアカウントはパスキーでログインできない。

## 2026-12-23 - v2 の Web 版で、画面を移動せずにパスキーでログインする

- ログイン画面の「パスキーで続行」と、アカウントメニューの「パスキーを追加」を追加した。
  Cognito の API を直接使うので、Hosted UI は通らない。
- `VITE_COGNITO_PASSKEY_ENABLED=true` のときだけ表示する。Cognito 側でパスキー、
  Relying Party ID、アプリクライアントの `ALLOW_USER_AUTH` を設定してから有効にする。
- ネイティブ版と Google ログインは、これまでどおり Hosted UI を使う。
- パスキーを有効にした環境では、前回のメールアドレスを端末に記憶し、ログイン画面に入力済みで
  表示する (ログアウト後も残る)。「アカウントを追加」では入力済みにしない。

## 2026-12-23 - MCP と CLI で使う会社をサインインの画面で選べるようにする

- MCP クライアントと CLI のサインインで、使う会社を選ぶ。所属している会社なら、
  他の会社の下にある会社も使える。会社ごとの「アクセス設定を更新」は要らなくなる。
- 選んでいない会社は一覧に出ず、操作もできない。会社を足すときは接続し直す。
- これまでの接続はそのまま使える。会社を選べるのは、つなぎ直してから。

## 2026-12-23 - 取り込んだ組織を MCP と CLI から使えるようにする

- Tachyon から取り込んだ組織が、MCP の `list_orgs` に出ず、`create_repo` なども
  `Upstream authorization rejected` で断られる問題を直した。取り込み時に、Library が
  組織のメンバーの権限を Tachyon に問い合わせるための同意を記録する。
- すでに取り込んだ組織は、v2 の「組織を追加」で選び直して「アクセス設定を更新」を
  押すと直る。実行できるのは、その組織を取り込む権限のある管理者だけ。

## 2026-12-23 - v2 に Google とパスキーのログインを追加する

- v2 のサインイン画面に「Google で続行」と「パスキーで続行」を追加した。
  Cognito の Hosted UI を使い、ネイティブ版はシステムのブラウザで認証して
  ディープリンクで戻る。
- `VITE_COGNITO_HOSTED_UI_DOMAIN` を設定した環境でだけ表示する。

## 2026-12-22 - 認証アプリの MFA を有効にしたアカウントでログインできるようにする

- v2、Web 版、MCP の OAuth ログイン画面に、認証アプリの 6 桁コードを入力する
  ステップを追加した。これまでは `SOFTWARE_TOKEN_MFA` を扱えず、ログインに
  失敗していた。
- Cognito のセッションが切れた場合は、パスワード入力からやり直す。

## 2026-11-26 - モバイルで図が読み込み中のまま終わらない問題を直す

- 本文の図（Mermaid / PlantUML）の描画結果を source ごとに残すようにした。
  ブロックが作り直されても描画をやり直さず、描画中に作り直された場合も
  その描画を最後まで続けて結果を使う。これまでは作り直しのたびに描画が
  捨てられ、性能の低い端末では図が出ないまま CPU を使い続けていた（PLT-7048）。
- 画面に近づいた図から描画する。長いページでも、開いた時点で全部の図を
  描画してスクロールが止まることがなくなる。
- 描画の間でメインスレッドを譲り、20 秒で終わらない描画は失敗として表示する。
  1 つの図が止まっても、後ろの図は描画される。

## 2026-11-05 - MCP から本文に画像を入れる

- MCP に `upload_image` を追加した。画像を base64 か `data:image/...;base64,`
  URL で受け取り、repo に保存して埋め込み用の `url` と `![](url)` を返す。
  これまで MCP からは外部 URL を参照するしかなく、手元の画像を本文に入れる
  手段がなかった。
- 保存処理は REST の `POST /v1beta/repos/{org}/{repo}/images` と共有する。
  形式（PNG / JPEG / GIF / WebP / AVIF）、10 MiB の上限、
  `library:UpdateRepo` の権限確認は両者で同じ。
- base64 は元の約 4/3 倍になるため、`/mcp` と SSE の `/messages`・`/mcp/messages` の
  リクエスト上限を既定の 2 MB から約 15 MB に上げた。
- Library プラグインを `0.7.0` にし、スキルに画像の入れ方を足した。

## 2026-09-18 - MCP の書き込みを frontmatter 付き Markdown で

- `create_data` / `update_data` / `upsert_data` に `markdown` を追加した。
  `get_data` が返すのと同じ YAML frontmatter 付きの文書をそのまま書き戻せる。
  これまで本文を 1 行直すのにも `list_properties` で id を引き、型を当て、
  `property_data` の配列を組む 3 手が必要だった。
- frontmatter のキーは Property **名**で解決する。完全一致 → 大文字小文字を
  無視 → Property id の順。値は Property の型に合わせて変換するので、
  `value_type` を呼び出し側が指定しなくてよい。
- select は option id だけでなく key と表示名でも書ける。読み出しは id を
  出すので往復には要らないが、人が手で直す文書は見えている方を書くため。
- 本文は body Property に入る。宛先の選び方は読み出し側と同じ
  （名前が `content` → `RichText` → `Markdown` → `Html`）。RichText へは
  BlockNote 文書へ変換して書く。
- **どの Property にも一致しないキーは `warnings` に載せて省略する。**
  書き込み自体は成功する。古いスキーマ相手に書かれた文書でも、当たる分は
  当たってほしい。逆に、一致した Property が受け取れない値は
  エラーにして何も書かない。存在する Property への明示的な指示を、
  黙って捨てたり別の形で書いたりしないため。
- 本文が空の文書は body Property に触らない。frontmatter だけ直す呼び出しが
  本文を持ち回らずに済む。文書末尾の改行は落とす。読み出しが本文の後に
  改行を 1 つ足すので、そのまま保存すると往復のたびに増えるため。
- `title` はレコード名になる。`markdown` に title があれば `name` は省略でき、
  `create_data` / `update_data` / `upsert_data` の必須引数から外した。
  `id` と `url` は読み出しが出す予約キーで、同名 Property が無ければ捨てる。
- `markdown` と `property_data` を併用した場合、同じ Property については
  `property_data` が勝つ。文書を投げたうえで 1 項目だけ直せる。
- plugin を `0.6.0` にした（Claude / Codex とも）。`library` スキルに
  Markdown で書き戻す手順を足したため。サーバー側は 2026-09-18 以降の
  `library-api` が要る。

## 2026-09-09 - iOS アプリの UI 修正

シミュレータ実機（iPhone 17 Pro / iOS 26）で一通り触って見つかった 7 件。

- **画面下 130pt が死んでいた。** Tauri は webview を window の *inner* size に
  合わせるが、iOS の `tao` はそれをセーフエリアとして返す。画面 874pt に対して
  webview は 778pt、しかも上端 y=0 に置かれるので不足分 96pt が全部下に溜まる。
  一方 `env(safe-area-inset-*)` は端末本来の 62/34 を返し続けるため、
  `index.css` の `body` padding が同じ領域をもう一度確保していた。
  `src-tauri/src/ios_webview.rs` で webview を親ビューいっぱいに張り直し、
  scroll view の自動 content inset を切って原因側を潰した。
- **アプリの枠を `body` から `#root` に移した。** Radix はメニュー・ダイアログ・
  ポップオーバーを開くたび `react-remove-scroll-bar` 経由で
  `body[data-scroll-locked] { position: relative !important; padding-top: … }`
  を注入する。`position: fixed` とセーフエリアの padding を `body` に載せて
  いたので、それが両方消えていた。アカウントメニュー（テーマ 3 + 言語 11 で
  約 600pt）を開くと body が popover の高さまで伸び、ページ全体が 244pt 上に
  ずれてアプリバーが Dynamic Island の下に隠れる、という形で表に出ていた。
  `#root` は誰も書き換えない。
- **背の高いメニューを画面に収めた。** Radix が測った空き高さで頭打ちにして
  スクロールさせ、`collisionPadding` にセーフエリアを渡した
  （`useSafeAreaInsets`。Radix は JS で位置を決めるので `env()` を読めない）。
- **ホーム画面だけモバイル対応が入っていなかった。** デスクトップのヘッダと
  擬似タブ列が電話でも出ており、シェルのアプリバーと合わせて「Library」も
  「新しいデータ」も 2 回ずつ描かれていた。`md` 未満で両方隠した。
- **HTML アーティファクトの全画面ボタンが iPhone で無反応だった。**
  iPhone に element fullscreen は存在せず `requestFullscreen` が生えていない。
  固定オーバーレイにフォールバックし、ツールバーごと画面を占有して戻る導線を
  残す（電話には Esc が無いため）。
- **`bundle.iOS.minimumSystemVersion` を 14.0 から 16.4 に上げた。**
  Tailwind v4 が出す `@property` / `color-mix()` / `oklch()` は Safari 16.4 以降。
  低い床は「入るが壊れて見える」ビルドを配ることになる。
- **横向きの電話がデスクトップレイアウトになっていた。** 幅 874pt が `md` を
  超えるため。`md` を `(min-width: 768px) and (min-height: 500px)` に再定義し、
  `MOBILE_VIEWPORT_QUERY` と `.detail-panel` も同じ線に揃えた。
- **リポジトリの「リンクをコピー」が `tauri://localhost` を配っていた。**
  `shareableUrl()` を通していない唯一のコピー経路だったので通した。

### 横方向のはみ出し

電話でアプリが横に滑る経路を潰した。ページ自体は絶対に pan せず、はみ出しは
必ずそれ用の pane の中で起きる、という線を引き直している。

- **HTML アーティファクトが横に滑っていた。** artifact は他人が書いた 1 枚の
  HTML で、電話向けには書かれていない。viewport meta を持たない文書と、
  デスクトップ幅の `pre` や table がフレームからはみ出す。
  `fitArtifactToFrame` が viewport meta と最小限の `max-width` 規則を
  **著者の記述より前に**差し込む（後から書いたものが勝つので上書きは自由）。
  iPhone 17 Pro の実機計測で、内側の文書幅が 757px → 386px（フレーム幅）に。
  自分で viewport を宣言している文書は幅について意思表示しているので触らない。
- **長いタイトルがカードを押し広げていた。** `body` に
  `overflow-wrap: anywhere` を敷いた。`break-word` ではなく `anywhere` なのは、
  要素の min-content 幅を縮めるのは `anywhere` だけで、flex / grid の item を
  画面外へ押し出すのがその min-content 幅だから。190 文字のタイトルで
  リポジトリのカードが 937px はみ出していた。
- **ブレークポイントでしか列を定義していない grid が max-content まで伸びて
  いた。** 暗黙の列は `auto` で、中に `truncate`（= `nowrap`）があると
  その max-content まで育つ。ホームの「最近のアクティビティ」は 402px の画面で
  1290px あった。`grid-cols-[minmax(0,1fr)]` を base に足した
  （home / 組織概要 / API キー / リポジトリ設定 / サインイン）。
  `grid-cols-[1fr_auto]` も `minmax(0,1fr)` に直した（`1fr` の min は auto）。
- 意図して横に流す帯（リポジトリタブ・ビュータブ・ボード・chat の table と
  コード）に `overscroll-x-contain` を付けた。横のドラッグが後ろのアプリに
  伝播しない。

## 2026-09-09 - content Property を UI から消せるようにする

- Repository 設定のプロパティ一覧で、名前が `content` のプロパティだけ削除
  ボタンが常に disabled だった。保護リストに名前がハードコードされていて、
  型に関係なく効いていたため。API 側は削除を許しており、UI だけの制限。
- `create_repo` は必ず RichText の `content` を作る。一方 client は本文に
  RichText を Html より優先するので、Html アーティファクト用の repo では
  `content` を消さないと artifact が本文にならない。UI からその repo を
  仕上げる経路が無く、MCP か CLI に降りるしかなかった。
- 保護するのはレコードのキーとタイムスタンプ (`id` / `name` / `createdat` /
  `updatedat`) だけにした。`ext_` のシステム Property と、client が型を
  知らない Property の読み取り専用扱いは従来どおり。

## 2026-09-08 - アーティファクトを作るスキル

- plugin に `library-artifact` スキルを足した。これまで `library` スキルには
  「Library に保存する」手順しか無く、肝心の「サンドボックスの中で成立する
  HTML をどう書くか」がどこにも無かった。plugin の利用者は Claude 側の
  artifact 用スキルを持っていないので、書けないまま保存手順だけ渡していた。
- 描画枠の制約を明文化した。`allow-same-origin` が無いので localStorage と
  cookie は例外になり、`allow-forms` / `allow-popups` / `allow-downloads` /
  `allow-modals` も無いのでフォーム送信・`target="_blank"`・ダウンロード・
  `alert` は黙って何も起きない。リンクは枠自身を置き換えるので戻る道が無い。
- `srcdoc` は埋め込み元の CSP を継承するため、desktop シェルではインライン
  script が動かない前提で書く。JS 無しでも読める HTML にして、JS は並べ替えや
  折りたたみの上乗せに留める。
- 設計の指針も入れた。色・書体・レイアウトの計画を先に立てる、依頼の性質に
  応じて仕上げの強度を変える、繰り返す要素は 1 つの部品として揃える、読ませる
  ものは読み込み直後に全部見えている、といった話。Claude の artifact 向け指針
  とは 2 点で逆になる — Google Fonts と cdnjs は desktop の CSP に弾かれるので、
  書体はシステムスタックか data URI、ライブラリは使わず inline SVG を手で描く。
- `library` スキルの artifact 節は新スキルへの案内に畳んだ。同じ手順を 2 箇所に
  置くと必ず片方が古くなるため。plugin は 0.5.0、desktop は 0.1.36。

## 2026-09-08 - HTML アーティファクトの全画面表示

- Html Property のプレビューに全画面ボタンを足した。artifact は 1 ページ丸ごと
  なのに、記事カラムの中の固定高（ページで 560px）に押し込まれていて、縦の
  ドラッグリサイズしか逃げ道が無かった。
- ブラウザ本来の Fullscreen API を使う。Esc と OS 側の終了操作がそのまま効き、
  ボタンの表示は click ではなく document の状態に追従する。
- Code タブと、値が空のときはボタンを出さない。拡大するものが無いため。
- 共有リンクの閲覧ページ (`/s/<token>`) も同じ経路なので一緒に効く。
- あわせて、HTML アーティファクトを既定でその領域いっぱいに開くようにした。
  artifact は 1 ページ丸ごとなのに記事カラムの固定高に収まっており、窓の
  大半が余っていた。record ページではタイトル・プロパティ・添付を折りたたみ
  1 行に畳んで残す（消していない）。共有ページと公開ページは畳まず、artifact
  だけを出す — 受け取った人に渡したのは document であって record カードでは
  ないため。
- artifact 判定 (`isArtifactHtml`) を `RecordBodyEditor` から
  `lib/libraryTable/bodyProperty.ts` に移した。ページがレイアウトを決めるのに
  BlockNote ごと読み込まずに済ませるため。値が Markdown 方言の Html Property
  は従来どおり記事カラムのまま。

## 2026-09-08 - private repo の閲覧共有リンク

- private repo の Data 1 件を、Library アカウント無しで読める共有リンクを
  追加した。テナント外のレビュアーや顧客に artifact を渡すための経路。
- リンクは Data 1 件だけを開く。漏れてもその repo の他の document には
  届かない。
- token は SHA-256 だけを保存する。平文が存在するのは発行レスポンス 1 回きり
  で、後から取り出す手段は無い。失くしたら作り直して古い方を revoke する。
- 失効は削除ではなく `revoked_at` の記録。「このリンクはもう効かない」を
  owner が見られるようにするため。
- REST に `POST/GET /v1beta/repos/{org}/{repo}/data/{data_id}/share-links`、
  `DELETE /v1beta/repos/{org}/{repo}/share-links/{id}`、
  および無認証の `GET /v1beta/share/{token}` を追加。
- MCP tool に `create_share_link` / `list_share_links` / `revoke_share_link`
  を追加。artifact を private repo に置いたまま URL だけ渡せる。
- client に `/s/<token>` の閲覧ページと、data 画面の共有ダイアログを追加。
  閲覧ページは repo へのリンクを一切持たない。受け取った人はサインイン壁に
  当たるだけで、org と repo の名前自体も token が隠しているもののうち。
  `GET /v1beta/share/{token}` の応答も org / repo / repo 名を含まない。
- リンクの発行・失効は `library:UpdateRepo` を要求する。読めることと
  外に渡してよいことは別なので、read の関門を使い回さない。
- public repo へのリンク発行は拒否する。`/public/<org>/<repo>/<data_id>` が
  既に匿名で同じページを出しており token は access を足さないのに、後で
  private に戻したときだけ生き残って、その変更が閉じたかったものを開けたまま
  にするため。
- 不明な token・失効した token・消えた document・消えた repo は、すべて同じ
  404 本文を返す。どれを持っているかを保持者に見分けさせないため。
- REST の `PropertyResponse` に `options` を追加した。Select / MultiSelect の
  値は option の id だけを持つので、これが無いと読み手は `op_...` しか描け
  ない。`GET /properties` にも同じ穴があったので一緒に塞がる。

## 2026-08-30 - Library CLI と MCP tool の追加

- `library` CLI (`apps/cli`) を追加。org / repo / data / property / source を
  端末と自動化から操作できる。
- CLI の出力は `--json` で機械可読になる。表形式は人間向けで互換性を保証しない。
- CLI のプロパティ値は property 名と id のどちらでも指定でき、`@path` /
  `@-` でファイルと標準入力から読める。
- CLI の削除は、確認に答える端末が無い環境では prompt を通さず失敗する。
  CI や agent が誰も答えなかった確認でデータを失わないようにするため。
- MCP tool に `get_org` / `get_property` / `create_org` / `update_org` を追加。
- CLI の property 型に `date` を追加。MCP schema は受け付けるのに CLI から
  作れない型だった。
- MCP の HTTP+SSE transport を実装したが、既定では route を登録しない。
  Lambda は 1 インスタンスにつき同時 1 リクエストのため、stream を保持する
  インスタンスと `POST /messages` の届くインスタンスが必ず分かれ、応答を
  返せない。`LIBRARY_MCP_SSE_ENABLED=true` を明示した常駐環境でのみ有効。
  `POST /mcp` は無条件に登録され、影響を受けない。
- repo の username 変更に resource-level の write 権限チェックを追加。
  REST / GraphQL / usecase の 3 層すべてで認可されていなかった。

## 2026-05-06 - Library GA API release notes

- Added GA release notes for the Library CMS / Document OS API surface.
- Documented the GA REST API scope for repository, data, property, source,
  public docs, and API documentation endpoints.
- Clarified supported authentication methods, public access behavior, and the
  non-production status of development fallback tokens.
- Documented current GA rate-limit guidance and client retry expectations.
- Captured breaking changes and non-GA exclusions for Beta/Draft capabilities.
