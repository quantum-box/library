//! Database-scoped draft storage. Lock the branch head before every mutation.
//! An approved head and all its main records commit in the same transaction.
use super::*;
use crate::usecase::branches::*;
use chrono::{DateTime, Utc};
use errors::{Error, Result};
use sqlx::{MySql, MySqlConnection, QueryBuilder};
use std::collections::{BTreeMap, BTreeSet};

#[derive(sqlx::FromRow)]
struct HeadRow {
    branch_id: String,
    name: String,
    revision: u64,
    author_id: String,
    status: String,
    title: Option<String>,
    description: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<HeadRow> for BranchHead {
    type Error = Error;
    fn try_from(row: HeadRow) -> Result<Self> {
        Ok(Self {
            id: row.branch_id,
            name: row.name,
            revision: row.revision,
            author_id: row.author_id,
            status: BranchStatus::from_storage(&row.status)?,
            title: row.title,
            description: row.description,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

#[derive(sqlx::FromRow)]
struct ListRow {
    #[sqlx(flatten)]
    head: HeadRow,
    target_database_id: Option<String>,
    record_count: i64,
}

#[derive(sqlx::FromRow)]
struct EntryRow {
    target_database_id: String,
    data_id: String,
    base_version: Option<u64>,
    base_created_at: Option<DateTime<Utc>>,
    proposed_name: String,
    merged_version: Option<u64>,
    merged_creation: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct ValueRow {
    target_database_id: String,
    data_id: String,
    property_id: String,
    type_key: String,
    type_version: u16,
    value_encoding_version: u16,
    proposed_value: Option<String>,
}

fn bad_state() -> Error {
    Error::internal_server_error("incomplete branch data")
}

async fn read_head(
    conn: &mut MySqlConnection,
    scope: &BranchScope,
    id: &str,
    lock: bool,
) -> Result<BranchHead> {
    // SQLx treats the binary-collated ASCII identifiers as byte strings.
    let mut sql = String::from("SELECT CAST(branch_id AS CHAR) AS branch_id,
        name,revision,CAST(author_id AS CHAR) AS author_id,status,title,description,created_at,updated_at
        FROM record_branches WHERE tenant_id=? AND database_id=? AND branch_id=?");
    if lock {
        sql.push_str(" FOR UPDATE");
    }
    sqlx::query_as::<_, HeadRow>(&sql)
        .bind(scope.tenant_id.as_str())
        .bind(scope.database_id.as_str())
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| Error::not_found("branch"))?
        .try_into()
}

async fn read_entries(
    conn: &mut MySqlConnection,
    scope: &BranchScope,
    id: &str,
) -> Result<BTreeMap<RecordReference, BranchRecord>> {
    let mut entries = BTreeMap::new();
    let rows = sqlx::query_as::<_, EntryRow>(
        "SELECT r.*, d.created_at AS merged_creation
         FROM record_branch_records r
         LEFT JOIN record_version_proposals p
           ON r.base_version IS NULL AND p.tenant_id=r.tenant_id
           AND p.database_id=r.target_database_id AND p.data_id=r.data_id
           AND p.record_version=r.merged_version
           AND p.branch_database_id=r.database_id AND p.branch_id=r.branch_id
         LEFT JOIN data d ON d.tenant_id=p.tenant_id
           AND d.object_id=p.database_id AND d.id=p.data_id
         WHERE r.tenant_id=? AND r.database_id=? AND r.branch_id=?"
    ).bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
        .fetch_all(&mut *conn).await?;
    for row in rows {
        let target = RecordReference::new(
            &row.target_database_id.parse()?,
            &row.data_id.parse()?,
        );
        let base = match (row.base_version, row.base_created_at) {
            (Some(number), Some(created_at)) => Some(BranchBase {
                version: RecordVersion::new(number)?,
                created_at,
            }),
            (None, None) => None,
            _ => return Err(bad_state()),
        };
        entries.insert(
            target.clone(),
            BranchRecord {
                target,
                base,
                name: row.proposed_name,
                merged_version: row
                    .merged_version
                    .map(RecordVersion::new)
                    .transpose()?,
                merged_creation: row.merged_creation,
                values: BTreeMap::new(),
            },
        );
    }
    if !entries.is_empty() {
        let rows = sqlx::query_as::<_, ValueRow>(
            "SELECT * FROM record_branch_values WHERE tenant_id=? AND database_id=? AND branch_id=?"
        ).bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
            .fetch_all(conn).await?;
        for row in rows {
            let target = RecordReference::new(
                &row.target_database_id.parse()?,
                &row.data_id.parse()?,
            );
            let entry = entries.get_mut(&target).ok_or_else(bad_state)?;
            let raw = row
                .proposed_value
                .map(|v| serde_json::from_str(&v))
                .transpose()
                .map_err(|_| bad_state())?;
            entry.values.insert(
                row.property_id.parse()?,
                BranchValue {
                    type_ref: PropertyTypeRef::new(
                        PropertyTypeKey::new(row.type_key)?,
                        PropertyTypeVersion::new(row.type_version)?,
                    ),
                    encoding: ValueEncodingVersion::new(
                        row.value_encoding_version,
                    )?,
                    raw,
                },
            );
        }
    }
    Ok(entries)
}

async fn remove_entry(
    conn: &mut MySqlConnection,
    scope: &BranchScope,
    id: &str,
    target: &RecordReference,
) -> Result<bool> {
    let result = sqlx::query("DELETE FROM record_branch_records
        WHERE tenant_id=? AND database_id=? AND branch_id=? AND target_database_id=? AND data_id=?")
        .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
        .bind(target.database_id().as_str()).bind(target.data_id().as_str())
        .execute(conn).await?;
    Ok(result.rows_affected() == 1)
}

async fn write_entry(
    conn: &mut MySqlConnection,
    scope: &BranchScope,
    id: &str,
    draft: &BranchRecord,
) -> Result<()> {
    let target = &draft.target;
    sqlx::query("INSERT INTO record_branch_records
        (tenant_id, database_id, branch_id, target_database_id, data_id, base_version, base_created_at, proposed_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
        .bind(target.database_id().as_str()).bind(target.data_id().as_str())
        .bind(draft.base.as_ref().map(|b| b.version.get()))
        .bind(draft.base.as_ref().map(|b| b.created_at)).bind(&draft.name)
        .execute(&mut *conn).await?;
    if draft.values.is_empty() {
        return Ok(());
    }
    let mut batch = QueryBuilder::<MySql>::new(
        "INSERT INTO record_branch_values (tenant_id, database_id, branch_id, target_database_id,
         data_id, property_id, type_key, type_version, value_encoding_version, proposed_value) ");
    batch.push_values(&draft.values, |mut row, (property, value)| {
        row.push_bind(scope.tenant_id.as_str())
            .push_bind(scope.database_id.as_str())
            .push_bind(id)
            .push_bind(target.database_id().as_str())
            .push_bind(target.data_id().as_str())
            .push_bind(property.as_str())
            .push_bind(value.type_ref.key.as_str())
            .push_bind(value.type_ref.version.get())
            .push_bind(value.encoding.get())
            .push_bind(
                value.raw.as_ref().map(serde_json::Value::to_string),
            );
    });
    batch.build().execute(conn).await?;
    Ok(())
}

#[async_trait::async_trait]
impl BranchStore for DataRepositoryImpl {
    async fn version_proposals(
        &self,
        scope: &BranchScope,
        record: &DataId,
        versions: &[RecordVersion],
    ) -> Result<BTreeMap<RecordVersion, VersionProposal>> {
        let mut origins = BTreeMap::new();
        if versions.is_empty() {
            return Ok(origins);
        }
        // Fetch the entire membership of each proposal along with its title.
        // The reader must check all of these databases, including an empty root.
        let mut query = QueryBuilder::<MySql>::new(
            "SELECT p.record_version, p.branch_database_id, CAST(p.branch_id AS CHAR),
                    b.title, r.target_database_id
             FROM record_version_proposals p
             JOIN record_branches b ON b.tenant_id=p.tenant_id
                 AND b.database_id=p.branch_database_id AND b.branch_id=p.branch_id
             JOIN record_branch_records r ON r.tenant_id=b.tenant_id
                 AND r.database_id=b.database_id AND r.branch_id=b.branch_id
             WHERE b.status='merged' AND p.tenant_id=");
        query
            .push_bind(scope.tenant_id.as_str())
            .push(" AND p.database_id=")
            .push_bind(scope.database_id.as_str())
            .push(" AND p.data_id=")
            .push_bind(record.as_str())
            .push(" AND p.record_version IN (");
        let mut params = query.separated(",");
        for version in versions {
            params.push_bind(version.get());
        }
        query.push(")");
        let rows = query
            .build_query_as::<(u64, String, String, String, String)>()
            .fetch_all(self.db.pool().as_ref())
            .await?;
        for (version, root, branch_id, title, member) in rows {
            let root = root.parse::<DatabaseId>()?;
            origins
                .entry(RecordVersion::new(version)?)
                .or_insert_with(|| VersionProposal {
                    databases: BTreeSet::from([root.clone()]),
                    root,
                    branch_id,
                    title,
                })
                .databases
                .insert(member.parse()?);
        }
        Ok(origins)
    }

    async fn list(
        &self,
        scope: &BranchScope,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<BranchListItem>> {
        // Page the heads first so one proposal spanning many Databases cannot
        // straddle two pages. The caller checks rights to every member.
        let rows = sqlx::query_as::<_, ListRow>(
            "SELECT CAST(b.branch_id AS CHAR) AS branch_id, b.name,b.revision,
             CAST(b.author_id AS CHAR) AS author_id,b.status,b.title,b.description,b.created_at,b.updated_at,
             r.target_database_id, CAST(COUNT(r.data_id) AS SIGNED) AS record_count FROM
             (SELECT * FROM record_branches WHERE tenant_id=? AND database_id=?
              ORDER BY created_at DESC, branch_id DESC LIMIT ? OFFSET ?) b
             LEFT JOIN record_branch_records r ON b.tenant_id=r.tenant_id AND b.database_id=r.database_id
                AND b.branch_id=r.branch_id
             GROUP BY b.tenant_id,b.database_id,b.branch_id,b.name,b.revision,b.author_id,b.status,
                b.active,b.title,b.description,b.created_at,b.updated_at,r.target_database_id
             ORDER BY b.created_at DESC,b.branch_id DESC"
        ).bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str())
            .bind(limit).bind(offset).fetch_all(self.db.pool().as_ref()).await?;
        let mut result: Vec<BranchListItem> = vec![];
        for row in rows {
            if result
                .last()
                .is_none_or(|v| v.head.id != row.head.branch_id)
            {
                result.push(BranchListItem {
                    head: row.head.try_into()?,
                    databases: BTreeSet::new(),
                    record_count: 0,
                });
            }
            if let Some(db) = row.target_database_id {
                let item = result.last_mut().ok_or_else(bad_state)?;
                item.databases.insert(db.parse()?);
                item.record_count += usize::try_from(row.record_count)
                    .map_err(|_| bad_state())?;
            }
        }
        Ok(result)
    }

    async fn get(
        &self,
        scope: &BranchScope,
        id: &str,
    ) -> Result<RecordBranch> {
        let mut tx = self.db.pool().begin().await?;
        let head = read_head(&mut tx, scope, id, false).await?;
        let records = read_entries(&mut tx, scope, id).await?;
        let reviews = sqlx::query_as::<_, (u64, String, String, Option<String>, DateTime<Utc>)>(
            "SELECT revision, CAST(actor_id AS CHAR) AS actor_id, action, message, created_at FROM record_branch_reviews
             WHERE tenant_id=? AND database_id=? AND branch_id=? ORDER BY revision")
            .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
            .fetch_all(&mut *tx).await?.into_iter()
            .map(|(revision, actor_id, action, message, created_at)| BranchReview {
                revision, actor_id, action, message, created_at,
            }).collect();
        tx.commit().await?;
        Ok(RecordBranch {
            head,
            records,
            reviews,
        })
    }

    async fn create(
        &self,
        scope: &BranchScope,
        id: &str,
        name: &str,
        actor: &RecordActor,
        first_record: Option<BranchRecord>,
    ) -> Result<()> {
        let name = name.trim();
        if name.is_empty()
            || name.chars().count() > 120
            || name.chars().any(char::is_control)
            || name.eq_ignore_ascii_case("main")
        {
            return Err(Error::invalid("invalid or reserved branch name"));
        }
        let mut tx = self.db.pool().begin().await?;
        let now = Utc::now();
        let insert = sqlx::query("INSERT INTO record_branches
            (tenant_id,database_id,branch_id,name,author_id,revision,status,active,created_at,updated_at)
            VALUES (?, ?, ?, ?, ?, 1, 'draft', 1, ?, ?)")
            .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
            .bind(name).bind(actor.id()).bind(now).bind(now).execute(&mut *tx).await;
        if let Err(sqlx::Error::Database(e)) = &insert {
            if e.is_unique_violation() {
                return Err(Error::conflict("branch name already exists"));
            }
        }
        insert?;
        if let Some(record) = first_record {
            write_entry(&mut tx, scope, id, &record).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    async fn apply(
        &self,
        scope: &BranchScope,
        id: &str,
        revision: u64,
        actor: &RecordActor,
        action: BranchAction,
    ) -> Result<()> {
        let mut tx = self.db.pool().begin().await?;
        let mut head = read_head(&mut tx, scope, id, true).await?;
        head.check_revision(revision)?;
        let next = revision
            .checked_add(1)
            .ok_or_else(|| Error::conflict("branch revision exhausted"))?;
        let status = head.transition(actor.id(), &action)?;
        let (event, message) = action.review();
        let log_event =
            event != "edit" || head.status != BranchStatus::Draft;
        match action {
            BranchAction::Save(draft) => {
                remove_entry(&mut tx, scope, id, &draft.target).await?;
                write_entry(&mut tx, scope, id, &draft).await?;
            }
            BranchAction::Remove(target) => {
                if !remove_entry(&mut tx, scope, id, &target).await? {
                    return Err(Error::not_found("draft record"));
                }
            }
            BranchAction::Submit { title, description } => {
                head.title = Some(title);
                head.description = description;
            }
            BranchAction::Merge { writes, versioned } => {
                let stored = read_entries(&mut tx, scope, id).await?;
                if writes.is_empty()
                    || stored.len() != writes.len()
                    || !stored.values().eq(writes.iter().map(|w| &w.draft))
                {
                    return Err(Error::conflict(
                        "merge does not match the reviewed branch",
                    ));
                }
                for (target, version) in self
                    .apply_branch_writes(
                        &mut tx, scope, id, actor, writes, versioned,
                    )
                    .await?
                {
                    sqlx::query("UPDATE record_branch_records SET merged_version=?
                        WHERE tenant_id=? AND database_id=? AND branch_id=? AND target_database_id=? AND data_id=?")
                        .bind(version.get()).bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str())
                        .bind(id).bind(target.database_id().as_str()).bind(target.data_id().as_str())
                        .execute(&mut *tx).await?;
                }
            }
            _ => {}
        }
        let now = Utc::now();
        if log_event {
            sqlx::query("INSERT INTO record_branch_reviews
                (tenant_id,database_id,branch_id,revision,actor_id,action,message,created_at)
                VALUES (?,?,?,?,?,?,?,?)")
                .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
                .bind(next).bind(actor.id()).bind(event).bind(message).bind(now)
                .execute(&mut *tx).await?;
        }
        let result = sqlx::query("UPDATE record_branches SET revision=?,status=?,active=?,title=?,description=?,updated_at=?
             WHERE tenant_id=? AND database_id=? AND branch_id=? AND revision=?")
            .bind(next).bind(status.as_str()).bind(status.active().then_some(1i8))
            .bind(head.title).bind(head.description).bind(now)
            .bind(scope.tenant_id.as_str()).bind(scope.database_id.as_str()).bind(id)
            .bind(revision).execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(Error::conflict("branch revision changed"));
        }
        tx.commit().await?;
        Ok(())
    }
}
