//! Compare persisted state (including both encodings and history) with
//! the executable model in formal/PatchCases.lean. No Lean runtime in CI's
//! MySQL job: domain-proofs separately checks the generated fixtures.
use super::*;
use sqlx::Row;

#[derive(Debug, serde::Deserialize)]
struct Example {
    dual: bool,
    base: u64,
    expected: Option<u64>,
    interrupt: bool,
    returned: Option<u64>,
    stored: u64,
    name: u32,
    kept_time: bool,
    legacy: [Option<u32>; 4],
    canonical: [Option<u32>; 4],
    archived: Vec<(u64, [Option<u32>; 4])>,
}

#[tokio::test]
#[ignore = "requires a disposable MySQL database and CREATE TRIGGER"]
async fn patch_matches_lean() -> anyhow::Result<()> {
    let cases = include_str!("../../formal/PatchCases.jsonl")
        .lines()
        .map(serde_json::from_str::<Example>)
        .collect::<Result<Vec<_>, _>>()?;
    for mode in [
        PropertyValueStorageMode::LegacyOnly,
        PropertyValueStorageMode::DualWriteLegacyRead,
        PropertyValueStorageMode::DualWriteCanonicalRead,
    ] {
        let f = Fixture::new(mode).await?;
        let db = f.database("SQL patch").await?;
        let mut fields = Vec::new();
        for name in ["existing", "clear", "omitted", "missing"] {
            fields.push(f.property(&db, name, PropertyType::String).await?);
        }
        let sentinel = f.record(&db, "untouched", vec![]).await?;
        let mut checked = 0;
        for case in
            cases.iter().filter(|c| c.dual == mode.writes_canonical())
        {
            check(&f, &db, &fields, case).await?;
            checked += 1;
        }
        assert_eq!(checked, 8);
        let other: (String, u64) = sqlx::query_as(
            "SELECT name, record_version FROM data WHERE id = ?",
        )
        .bind(sentinel.id().as_str())
        .fetch_one(f.db.pool().as_ref())
        .await?;
        assert_eq!(other, ("untouched".into(), 1));
    }
    Ok(())
}

async fn check(
    f: &Fixture,
    db: &DatabaseId,
    fields: &[Property],
    case: &Example,
) -> anyhow::Result<()> {
    let initial = fields[..3]
        .iter()
        .enumerate()
        .map(|(i, p)| set(p, Value::String((10 + i).to_string())))
        .collect();
    let record = f.record(db, "20", initial).await?;
    let id = record.id().as_str();
    let pool = f.db.pool();
    let pool = pool.as_ref();
    // Use a fixed time far from both real clocks to detect a leaked timestamp
    // on rollback and check that the archive preserves the locked row.
    sqlx::query("UPDATE data SET record_version = ?, updated_at = '2001-01-01' WHERE id = ?")
        .bind(case.base)
        .bind(id)
        .execute(pool)
        .await?;

    let expected = case.expected.map(RecordVersion::new).transpose()?;
    let columns = fields
        .iter()
        .map(|p| format!("value{}", p.property_num()))
        .collect::<Vec<_>>();
    // The trigger is local to this generated row. Fire only if we see the
    // pending archive, the two preceding legacy changes and the canonical
    // deletion (where enabled) inside the same transaction.
    assert!(id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'));
    let trigger = format!("test_lean_patch_{id}");
    if case.interrupt {
        sqlx::raw_sql(&format!(
            "CREATE TRIGGER {trigger} BEFORE UPDATE ON data FOR EACH ROW
             BEGIN
               IF OLD.id = '{id}' AND OLD.{} = '30' AND OLD.{} = '33'
                  AND OLD.{} = '11' AND NEW.{} IS NULL
                  AND EXISTS (SELECT 1 FROM record_versions WHERE data_id = OLD.id)
                  AND NOT EXISTS (SELECT 1 FROM property_values
                                  WHERE data_id = OLD.id AND JSON_UNQUOTE(value) = '11')
                  AND (SELECT COUNT(*) FROM property_values
                       WHERE data_id = OLD.id AND JSON_UNQUOTE(value) = '33') = {}
               THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'interrupted legacy clear';
               END IF;
             END",
            columns[0], columns[3], columns[1], columns[1], u8::from(case.dual),
        )).execute(pool).await?;
    }
    let result = f
        .app
        .update_data_usecase()
        .execute_with_version(
            UpdateDataInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &f.scope,
                tenant_id: &f.tenant,
                database_id: db,
                data_id: record.id(),
                name: "21",
                data: vec![
                    set(&fields[0], Value::String("30".into())),
                    set(&fields[3], Value::String("33".into())),
                    set(&fields[1], Value::Clear),
                ],
            },
            expected,
        )
        .await;
    if case.interrupt {
        sqlx::raw_sql(&format!("DROP TRIGGER {trigger}"))
            .execute(pool)
            .await?;
        assert!(
            result
                .as_ref()
                .unwrap_err()
                .to_string()
                .contains("interrupted legacy clear"),
            "{result:?}"
        );
    } else if case.returned.is_none() {
        assert!(
            matches!(result, Err(errors::Error::Conflict { .. })),
            "{result:?}"
        );
    }
    assert_eq!(
        result.as_ref().ok().map(|r| r.record_version().get()),
        case.returned,
        "{case:?}: {result:?}"
    );

    let row = sqlx::query(&format!(
        "SELECT record_version, name, updated_at = '2001-01-01' AS kept_time, {}
         FROM data WHERE tenant_id = ? AND object_id = ? AND id = ?",
        columns.join(", ")
    )).bind(f.tenant.as_str()).bind(db.as_str()).bind(id).fetch_one(pool).await?;
    assert_eq!(row.try_get::<u64, _>("record_version")?, case.stored);
    assert_eq!(row.try_get::<String, _>("name")?, case.name.to_string());
    assert_eq!(row.try_get::<bool, _>("kept_time")?, case.kept_time);
    for (i, p) in fields.iter().enumerate() {
        assert_eq!(
            row.try_get::<Option<String>, _>(columns[i].as_str())?,
            case.legacy[i].map(|x| x.to_string()),
            "{case:?}"
        );
        let canonical: Option<String> = sqlx::query_scalar(
            "SELECT value FROM property_values
             WHERE tenant_id = ? AND database_id = ? AND data_id = ? AND property_id = ?",
        ).bind(f.tenant.as_str()).bind(db.as_str()).bind(id).bind(p.id().as_str())
            .fetch_optional(pool).await?;
        assert_eq!(
            canonical,
            case.canonical[i].map(|x| json!(x.to_string()).to_string()),
            "{case:?}"
        );
    }
    let archived: Vec<(u64, String, bool, u16)> = sqlx::query_as(
        "SELECT record_version, name, updated_at = '2001-01-01', property_count
         FROM record_versions WHERE data_id = ?",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    assert_eq!(
        archived,
        case.archived
            .iter()
            .map(|(v, values)| (*v, "20".into(), true, values.len() as u16))
            .collect::<Vec<_>>()
    );
    for (version, values) in &case.archived {
        let old = f
            .app
            .record_context()
            .archived_record(
                &f.tenant,
                &RecordReference::new(db, record.id()),
                RecordVersion::new(*version)?,
            )
            .await?;
        assert_eq!(old.properties.len(), fields.len());
        for (property, expected) in fields.iter().zip(values) {
            let value = old.properties[property.id()].value.as_ref();
            assert_eq!(
                value.map(|v| &v.raw_value),
                expected.map(|n| json!(n.to_string())).as_ref(),
                "{case:?}"
            );
        }
    }
    for (table, per_version) in [
        ("record_version_properties", 4),
        ("record_version_values", 3),
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM {table} WHERE data_id = ?"
        ))
        .bind(id)
        .fetch_one(pool)
        .await?;
        assert_eq!(
            count,
            per_version * case.archived.len() as i64,
            "{table}: {case:?}"
        );
    }
    Ok(())
}
