# RecordVersion expand/read rollout

Issue #134 の最初の slice として、Library の Record に永続化 revision を追加する。
この段階は expand/read のみで、CAS write、Outbox、Photon Engine 連携は有効化しない。

## 境界

- `RecordVersion` は Database BC が所有する 1-origin の単調増加 revision。
- Photon Engine の HLC / operation clock は共同編集 operation の順序を表し、
  `RecordVersion` とは相互変換しない。
- API は `BIGINT UNSIGNED` の精度を JavaScript で失わないよう、REST と
  GraphQL の `recordVersion` を10進文字列で返す。
- この初期段階の仕様は後続の変更で拡張された。現在の更新処理は書き込みごとに
  版番号を1増やし、指定された期待版を照合する。履歴を復元する場合は照合が必須。
  [Record patch decision UoW](record-patch-decision-uow.md) と
  [レコードの関連と変更履歴](record-history-and-links.md) を参照。

## Expand

Migration `20260715150000_expand_record_version.sql` は `data` に次を追加する。

```sql
record_version BIGINT UNSIGNED NOT NULL DEFAULT 1
```

`chk_data_record_version_nonzero` により、永続化された version も 0 を拒否する。
既存 row と、column を指定しない旧 write path は version 1 になる。

## Deploy order

1. migration app で expand migration を実行する。
2. 次の schema probe がすべて成立することを確認する。
3. read-capable API をデプロイする。
4. REST / GraphQL の `recordVersion` が文字列 `"1"` 以上であることを確認する。

```sql
SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'tachyon_apps_database_manager'
  AND TABLE_NAME = 'data'
  AND COLUMN_NAME = 'record_version';

SELECT CONSTRAINT_NAME, CHECK_CLAUSE
FROM information_schema.CHECK_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = 'tachyon_apps_database_manager'
  AND CONSTRAINT_NAME = 'chk_data_record_version_nonzero';

SELECT MIN(record_version), MAX(record_version), COUNT(*)
FROM tachyon_apps_database_manager.data;
```

期待値は `bigint unsigned / NO / 1`、CHECK が `record_version > 0`、
既存 row の最小値が 1 以上であること。

## Rollback

read-capable app は安全に旧 app へ戻せる。旧 app は追加 column を無視し、default
により新規 row も version 1 で作成する。CAS consumer が導入される前でも column
は drop しない。rollback は app のみとし、schema は expand 状態を保持する。

## 後続の書き込み処理

現在の書き込み側を展開する際は、[履歴テーブルの追加と切り戻し](record-history-and-links.md#展開と切り戻し)
の順序を守る。通常の編集では期待版は任意で、復元には必須となる。
操作 ID を使った再送は [Record patch decision UoW](record-patch-decision-uow.md) の対象となる。
