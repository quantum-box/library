# library native

Library をネイティブのビューで表示する [Whisker](https://github.com/whiskerrs/whisker) アプリ（iOS / Android）。
画面: ログイン → 組織 → リポジトリ → ドキュメント一覧 → 本文。

## 起動

```bash
cargo install whisker-cli --version 0.18.1 --locked --debug
CARGO_PROFILE_RELEASE_STRIP=false whisker run ios
```

- CLI と `whisker` クレートは同じ版（0.18.1）にそろえる。
- `CARGO_PROFILE_RELEASE_STRIP=false`: macOS 27 では release の既定 strip が proc-macro の dylib を壊し
  （`mis-aligned LINKEDIT string pool`）、`whisker.rs` の生成ビルドが失敗する。`--debug` で CLI を入れるのも同じ理由。

## 認証

`apps/cli/src/oauth.rs` と同じ OAuth（RFC 9728 の探索 → RFC 7591 の動的クライアント登録 → PKCE）。
リダイレクト先は `com.quantumbox.library.native://oauth/callback` で、`ASWebAuthenticationSession` が受け取る。
トークンは Keychain（`whisker-secure-store`）に保存する。

## テスト

```bash
cargo test
```
