# 組織の platform と上流認可の正を一つにする（実装）

設計: [design.md](design.md)

## 合意した方針（2026-11-19、プロダクトオーナー確認済み）

| # | 判定 | 変更前 | 変更後 |
|---|---|---|---|
| 1 | 組織 scope の `x-platform-id` | 毎回 tachyon に問い合わせ、分からなければ Library | `organizations.home_platform_id` から決める。未記録なら tachyon で確定して記録。確定できなければ当面は Library（B1） |
| 2 | client が送る `x-platform-id` | GraphQL でそのまま上流へ | `x-operator-id` が Library の組織を指すときは、組織の platform で上書き |
| 3 | `x-operator-id` と作成先の照合 | 食い違えば書き込み前に拒否 | 同じ（Verus で証明） |
| 4 | 取り込み時の policy 付与失敗 | warn して組織を作る | 取り込みを失敗させ、組織を保存しない |
| 5 | 委任 grant の自動付与 | 手作業 | 取り込み時に、取り込む admin が Library の service account へ委任を同意する（tachyon ADR-0177、D4-a） |

- B1: 未記録の組織は初回利用時に記録する（自動 backfill）。全行が埋まったら、確定できない場合を拒否に切り替え、列を `NOT NULL` にする
- C1: Verus を導入（`packages/verified_org_scope`）

## 実装

- `organizations.home_platform_id`（NULL 許容）を追加。`Organization::new`（Library 作成）、`Organization::adopt`（取り込み）、`Organization::reconstruct`（復元）、`place_on_home_platform`（一度だけ記録、別の platform への置き換えは Conflict）。保存は `COALESCE` で既存値を上書きしない
- `LibraryOrg::for_organization` が組織 scope の唯一の構築子。`with_org_and_operator` / `on_other_platform` / `resolve` は非公開か削除。例外は `library_native`（ネイティブ組織の復元時の認可）と `for_local_read`（tachyon に届かない読み取り）
- `OrgScopes::scope_for`: extractor・MCP（32 tool）・`create_repo`・GraphQL の `LibraryMultiTenancy` が使う
- `seedLibraryTenant`: tenant scope を組織の platform から作る（従来は Library 固定で、取り込み組織の `/v1/auth/users` が 403 だった）。policy 付与は失敗で中断し、組織の保存は最後
- 上流 403 のとき、送った platform と operator を `upstream refused the request's scope` として記録

## D4: 委任の同意（D4-a、2026-11-19 確認済み）

`seedLibraryTenant` は、policy 付与のあとで `POST /v1/auth/delegation-consents` を取り込む admin として呼び、
Library の service account（`GET /v1/auth/caller` をサービス資格情報で引いて得る）への同意を記録する。
失敗したら取り込みを失敗させる。tachyon 側は quantum-box/tachyon-apps#14108。**tachyon のデプロイ後に
この変更をデプロイする**（先に出すと同意 API が無く、取り込みが失敗する）。

経緯（A1 が成立しなかった理由）:

tachyon の `authorize_evaluation_tenant`（`packages/auth/src/usecase/delegated_user_subject.rs`）は、
委任 grant を呼び出し元サービスアカウントの acting tenant（Library platform tenant）で評価する。
取り込み先の組織側に置いた grant は参照されないため、合意した A1 は tachyon の変更なしには成立しない。
方式（tachyon 側で同意 grant を評価する / Library に自己付与権限を持たせる / 手作業のまま検出だけ）を改めて決める。

## 形式検証

```bash
python3 scripts/verus/verify.py --all --self-test --mutations
```

- 対象: `scope_platform`、`creation_tenant_matches`、`may_reuse_owner_access`（本番コードが同じ関数を呼ぶ）
- 2026-11-19: verified 6 / errors 0、false postcondition と mutation 7 件すべて拒否
- toolchain は tachyon-apps の `scripts/verus/toolchain.json` と同じ版に固定。CI には入れていない

## 残作業

- [ ] 本番で `SELECT COUNT(*) FROM library.organizations WHERE home_platform_id IS NULL` が 0 になったら、B1 のフォールバックを拒否に切り替え、列を `NOT NULL` にする
- [ ] client の `platformForOperator` / `operatorPlatforms`（`apps/client/src/lib/recordsApi.ts`）を削除する（server が上書きするので動作には影響しない）
- [ ] 組織の取り込みをやめる操作ができたら、同意を撤回する（`DELETE /v1/auth/delegation-consents/{id}`）
- [ ] 既存の取り込み組織（quantumbox、bernard-square ほか）は、取り込み直すと同意が付く。手作業の grant（`library:DelegateBernardSquare` など）は同意の確認後に外せる
- [ ] 失敗した作成で残った database_manager の行の掃除（範囲外の「部分作成のロールバック」）

## 外部 Repo バックエンド

Repo 作成時は検証済みの作成先組織の照合と既存の所有者付与を通る。Artifacts の書き込みは
Repo ID に対応する同じ組織の `library:UpdateRepo` で認可する。Data Platform は
組織のスコープと閲覧者の credential を使う。任意の保存先 URL やサービス資格情報で
閲覧者のデータ権限を代行すると、別組織のデータを開けるため、どちらの入力も受け付けない。

Verus の組織スコープの判定と仕様は既存のものを再利用する。Git の ref 更新は
receive-pack の原子的な比較更新に委ねる。Tachyon Data の版の所属と公開状態、行と列の
権限は Data Platform が判定する。Git 更新の成功と古い SHA の拒否、および Data の
送信スコープと返却版の照合は境界の統合テストで確認する。

`python3 scripts/verus/verify.py --all --self-test --mutations` は6件を証明し、
偽の事後条件と7件の変異を拒否した。`cargo test -p library-api --lib repo_backend` の
境界テストは2件成功した。
