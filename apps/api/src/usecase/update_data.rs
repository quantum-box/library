use database_manager::{
    domain::{
        Data, Property, PropertyData, PropertyType, PropertyValue,
        PropertyValueCommand, RecordMutationDecision, RecordOperationId,
        RecordRejectionCode, RecordVersion,
    },
    usecase::ArchivedRecord,
    usecase::{
        FindAllPropertiesInputData, GetDataInputData, PatchRecordInputData,
    },
};

use super::record_context::RecordAuth;
use crate::usecase::{DataEdit, UpdateDataInputData, UpdateDataInputPort};
use std::sync::Arc;
use tachyon_sdk::auth::CheckPolicyInput;

use super::property_value_adapter::property_value_command;

pub(crate) fn parse_record_version(
    raw: &str,
) -> errors::Result<RecordVersion> {
    if raw.starts_with('0')
        || !raw.as_bytes().iter().all(u8::is_ascii_digit)
    {
        return Err(errors::Error::invalid(
            "expected a positive decimal record version",
        ));
    }
    RecordVersion::new(raw.parse().map_err(|_| {
        errors::Error::invalid("expected a positive decimal record version")
    })?)
}

/// Restore the stored inputs, never a computed result, an immutable ID or a
/// property that has since taken an old property's name or column. Newly added
/// properties have no historical value and keep their current value.
pub(crate) fn restore_changes(
    archived: &ArchivedRecord,
    current: &Data,
    properties: &[Property],
    versioned_record_mutation: bool,
) -> errors::Result<Vec<database_manager::PropertyDataInputData>> {
    let incompatible = || {
        errors::Error::conflict(
            "record version is incompatible with the current schema",
        )
    };
    let mut changes = Vec::new();
    for (id, old) in &archived.properties {
        let Some(property) = properties.iter().find(|p| p.id() == id)
        else {
            if old.value.is_some() {
                return Err(incompatible());
            }
            continue;
        };
        if old.type_ref != property.property_type().canonical_type_ref() {
            return Err(incompatible());
        }
        if matches!(
            property.property_type(),
            PropertyType::Id(_)
                | PropertyType::Formula(_)
                | PropertyType::Rollup(_)
        ) {
            continue;
        }
        let now = current.get_property_data(id).ok_or_else(incompatible)?;
        if matches!(now.envelope(), Some(PropertyValue::Opaque(_))) {
            return Err(incompatible());
        }
        let value = match old.value.clone() {
            None => None,
            Some(envelope) => {
                let decoded =
                    PropertyData::from_envelope(property, envelope)
                        .map_err(|_| incompatible())?;
                Some(decoded.value().cloned().ok_or_else(incompatible)?)
            }
        };
        if value.as_ref() == now.value() {
            continue;
        }
        // The external sync writer needs a complete RelationEdge projection
        // for a link edit, including Clear. Do not offer a restore that this
        // writer cannot commit. Unchanged links never need to be rewritten.
        if versioned_record_mutation
            && matches!(property.property_type(), PropertyType::Relation(_))
        {
            return Err(incompatible());
        }
        let command = value
            .map(PropertyValueCommand::try_from)
            .transpose()
            .map_err(|_| incompatible())?
            .unwrap_or(PropertyValueCommand::Clear);
        // Validate even when the versioned writer will perform validation again.
        PropertyData::from_command(property, command.clone())
            .map_err(|_| incompatible())?;
        changes.push(database_manager::PropertyDataInputData {
            property_id: id.clone(),
            value: command,
        });
    }
    Ok(changes)
}

/// Whether the versioned writer stored the edit. `Ok(false)` means it wrote
/// nothing and the compatibility writer must store it instead.
///
/// The external sync engine turns the versioned writer on for every
/// organization, so an edit that worked without the engine has to keep
/// working with it: link and indexed-property edits, whose projections that
/// writer does not maintain yet, and edits without a version precondition
/// that lose a race.
fn accepted_or_compatible(
    decision: RecordMutationDecision,
    has_precondition: bool,
) -> errors::Result<bool> {
    match decision {
        RecordMutationDecision::Accepted { .. } => Ok(true),
        RecordMutationDecision::Conflict { .. } if has_precondition => {
            Err(errors::Error::conflict("data was modified concurrently"))
        }
        RecordMutationDecision::Conflict { .. }
        | RecordMutationDecision::Rejected {
            code:
                RecordRejectionCode::RelationProjectionRequired
                | RecordRejectionCode::IndexProjectionRequired,
            ..
        } => Ok(false),
        RecordMutationDecision::Rejected { code, .. } => {
            Err(errors::Error::business_logic(format!(
                "record update was rejected: {code:?}"
            )))
        }
    }
}

#[derive(Clone)]
pub struct UpdateData {
    get_org_by_username:
        Arc<dyn crate::usecase::GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn crate::usecase::GetRepoByUsernameQuery>,
    auth: Arc<dyn RecordAuth>,
    database: Arc<database_manager::App>,
    versioned_record_mutation: bool,
}

impl std::fmt::Debug for UpdateData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UpdateData").finish_non_exhaustive()
    }
}

impl UpdateData {
    pub fn new(
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        auth: Arc<dyn RecordAuth>,
        database: Arc<database_manager::App>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            database,
            versioned_record_mutation: false,
        })
    }

    /// Use the CAS mutation boundary that persists the Record event in the
    /// same transaction as the update. External-sync delivery is derived from
    /// that durable event; inbound provider writes intentionally keep using
    /// Database Manager's compatibility update port and cannot echo back out.
    pub fn new_with_versioned_record_mutation(
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        auth: Arc<dyn RecordAuth>,
        database: Arc<database_manager::App>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            database,
            versioned_record_mutation: true,
        })
    }
}

#[async_trait::async_trait]
impl UpdateDataInputPort for UpdateData {
    #[tracing::instrument(name = "UpdateData::execute", skip_all)]
    async fn execute<'a>(
        &self,
        input: UpdateDataInputData<'a>,
    ) -> errors::Result<(
        database_manager::domain::Data,
        Vec<database_manager::domain::Property>,
    )> {
        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("organization"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("repo"))?;

        let scope = super::authorization_scope_for_org(
            input.multi_tenancy,
            repo.organization_id(),
        )?;

        self.auth
            .check_policy(&CheckPolicyInput {
                executor: input.executor,
                multi_tenancy: &scope,
                action: "library:UpdateRepo",
            })
            .await?;

        let database_id = repo
            .databases()
            .first()
            .ok_or_else(|| {
                errors::Error::application_logic_error(
                    "Repository has no associated database",
                )
            })?
            .clone();

        let properties = self
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: org.id().clone(),
                database_id: database_id.clone(),
            })
            .await?;
        let data_id = input.data_id.parse()?;
        let read_current = || async {
            self.database
                .get_data_usecase()
                .execute(&GetDataInputData {
                    executor: input.executor,
                    multi_tenancy: input.multi_tenancy,
                    tenant_id: org.id(),
                    database_id: &database_id,
                    data_id: &data_id,
                })
                .await
        };
        let (name, property_data, expected_version) = match input.edit {
            DataEdit::Patch {
                name,
                property_data,
                expected_version,
            } => {
                let commands = property_data
                    .iter()
                    .map(|data| {
                        let property = properties
                            .iter()
                            .find(|p| p.id().as_str() == data.property_id)
                            .ok_or_else(|| {
                                errors::Error::not_found("property")
                            })?;
                        Ok(database_manager::PropertyDataInputData {
                            property_id: property.id().clone(),
                            value: property_value_command(
                                property,
                                &data.value,
                            )?,
                        })
                    })
                    .collect::<errors::Result<Vec<_>>>()?;
                (name.to_owned(), commands, expected_version)
            }
            DataEdit::Restore {
                comparison,
                expected_version,
            } => {
                let current = &comparison.scope.data;
                if repo.id() != &comparison.scope.repo_id
                    || repo.organization_id() != org.id()
                    || current.tenant_id() != org.id()
                    || current.database_id() != &database_id
                    || current.id() != &data_id
                {
                    return Err(errors::Error::not_found("repo"));
                }
                if *current.record_version() != expected_version {
                    return Err(errors::Error::conflict(
                        "data was modified concurrently",
                    ));
                }
                if !comparison.compatible {
                    return Err(errors::Error::conflict(
                        "record version cannot be restored",
                    ));
                }
                let archived = &comparison.archived;
                let changes = restore_changes(
                    archived,
                    current,
                    &properties,
                    self.versioned_record_mutation,
                )?;
                (
                    archived.summary.name.clone(),
                    changes,
                    Some(expected_version),
                )
            }
        };
        super::record_context::authorize_members(
            self.auth.as_ref(),
            input.executor,
            &org,
            &property_data,
        )
        .await?;
        super::record_context::authorize_links(
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            &properties,
            &property_data,
        )
        .await?;
        let versioned = if self.versioned_record_mutation {
            let current_version = match expected_version {
                Some(version) => version,
                None => *read_current().await?.record_version(),
            };
            let operation_id = RecordOperationId::default();
            // The policy check above decided who may edit. This writer also
            // compares the scope and the caller's memberships with the
            // organization, and a request can name Library's own tenant or
            // carry no membership list.
            let editor =
                super::AuthorizedEditor::new(input.executor, org.id());
            let decision = self
                .database
                .patch_record_usecase()
                .execute(PatchRecordInputData {
                    executor: &editor,
                    multi_tenancy: &scope,
                    tenant_id: org.id(),
                    database_id: &database_id,
                    data_id: &data_id,
                    operation_id: &operation_id,
                    expected_version: current_version,
                    name: Some(&name),
                    properties: property_data.clone(),
                })
                .await?;
            accepted_or_compatible(decision, expected_version.is_some())?
        } else {
            false
        };
        let data = if versioned {
            read_current().await?
        } else {
            self.database
                .update_data_usecase()
                .execute_with_version(
                    database_manager::UpdateDataInputData {
                        executor: input.executor,
                        multi_tenancy: input.multi_tenancy,
                        tenant_id: org.id(),
                        database_id: &database_id,
                        data_id: &data_id,
                        name: &name,
                        data: property_data,
                    },
                    expected_version,
                )
                .await?
        };

        let mut computed = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            org.id(),
            vec![data],
            &properties,
        )
        .await?;
        let data = computed.remove(0);
        Ok((data, properties))
    }
}

#[cfg(test)]
mod architecture_tests {
    #[test]
    fn generic_data_commands_have_no_github_writeback_dependency() {
        for source in
            [include_str!("add_data.rs"), include_str!("update_data.rs")]
        {
            let implementation =
                source.split("#[cfg(test)]").next().unwrap_or(source);

            assert!(!implementation.contains("outbound_sync"));
            assert!(!implementation.contains("ext_github"));
        }
    }

    #[test]
    fn external_sync_wiring_uses_the_transactional_record_boundary() {
        let update_source = include_str!("update_data.rs")
            .split("#[cfg(test)]")
            .next()
            .expect("implementation");
        let app_source = include_str!("../app.rs");

        assert!(update_source.contains(".patch_record_usecase()"));
        assert!(update_source.contains("RecordOperationId::default()"));
        assert!(app_source
            .contains("UpdateData::new_with_versioned_record_mutation"));
        assert!(app_source.contains("external_sync_engine_enabled"));
    }
}

#[cfg(test)]
mod versioned_fallback_tests {
    use super::*;

    fn rejected(code: RecordRejectionCode) -> RecordMutationDecision {
        RecordMutationDecision::rejected(
            &RecordOperationId::default(),
            code,
        )
    }

    #[test]
    fn edits_the_versioned_writer_cannot_project_use_the_compatible_one() {
        for code in [
            RecordRejectionCode::RelationProjectionRequired,
            RecordRejectionCode::IndexProjectionRequired,
        ] {
            assert!(!accepted_or_compatible(rejected(code), true).unwrap());
        }
    }

    #[test]
    fn other_rejections_still_fail_the_edit() {
        assert!(accepted_or_compatible(
            rejected(RecordRejectionCode::InvalidPropertyValue),
            false
        )
        .is_err());
    }
}

#[cfg(test)]
mod restore_tests {
    use super::*;
    use chrono::Utc;
    use database_manager::{
        domain::{
            DataId, DatabaseId, EncodedPropertyValue, PropertyId,
            TypeRelation, VALUE_ENCODING_VERSION_V1,
        },
        usecase::{ArchivedProperty, VersionSummary},
    };
    use serde_json::json;
    use value_object::TenantId;

    #[test]
    fn record_versions_are_exact_positive_decimal_strings() {
        assert_eq!(
            parse_record_version("18446744073709551615").unwrap().get(),
            u64::MAX
        );
        for invalid in [
            "",
            "0",
            "01",
            "+3",
            "-3",
            " 3",
            "3 ",
            "1e2",
            "18446744073709551616",
        ] {
            assert!(parse_record_version(invalid).is_err(), "{invalid}");
        }
    }

    fn archive(
        property: &Property,
        raw: Option<serde_json::Value>,
    ) -> ArchivedRecord {
        let type_ref = property.property_type().canonical_type_ref();
        ArchivedRecord {
            summary: VersionSummary {
                version: RecordVersion::INITIAL,
                name: "Before".into(),
                updated_at: Utc::now(),
            },
            properties: [(
                property.id().clone(),
                ArchivedProperty {
                    key: "old_key".into(),
                    label: "Previous label".into(),
                    value: raw.map(|raw_value| EncodedPropertyValue {
                        type_ref: type_ref.clone(),
                        encoding_version: VALUE_ENCODING_VERSION_V1,
                        raw_value,
                    }),
                    type_ref,
                },
            )]
            .into(),
        }
    }

    #[test]
    fn restore_uses_stable_ids_and_keeps_new_properties(
    ) -> anyhow::Result<()> {
        let tenant = TenantId::default();
        let db = DatabaseId::default();
        let property = Property::new(
            &PropertyId::default(),
            &tenant,
            &db,
            "new_key",
            &PropertyType::Boolean,
            false,
            0,
        );
        let reused = Property::new(
            &PropertyId::default(),
            &tenant,
            &db,
            "old_key",
            &PropertyType::Boolean,
            false,
            1,
        );
        let current = Data::new(
            &DataId::default(),
            &tenant,
            &db,
            "After",
            vec![
                PropertyData::from_command(
                    &property,
                    PropertyValueCommand::Boolean(true),
                )?,
                PropertyData::from_command(
                    &reused,
                    PropertyValueCommand::Boolean(true),
                )?,
            ],
            Utc::now(),
            Utc::now(),
        )?;
        let properties = [property.clone(), reused.clone()];
        let old = archive(&property, Some(json!(false)));
        let changes = restore_changes(&old, &current, &properties, false)?;
        assert_eq!(changes.len(), 1);
        assert_eq!(&changes[0].property_id, property.id());
        assert!(matches!(
            changes[0].value,
            PropertyValueCommand::Boolean(false)
        ));
        let clear = restore_changes(
            &archive(&property, None),
            &current,
            &properties,
            true,
        )?;
        assert!(matches!(clear[0].value, PropertyValueCommand::Clear));
        assert!(restore_changes(
            &archive(&property, Some(json!(true))),
            &current,
            &properties,
            false,
        )?
        .is_empty());
        assert!(matches!(
            restore_changes(&old, &current, &[reused], false),
            Err(errors::Error::Conflict { .. })
        ));
        let changed = Property::new(
            property.id(),
            &tenant,
            &db,
            "new_key",
            &PropertyType::String,
            false,
            0,
        );
        assert!(restore_changes(&old, &current, &[changed], false).is_err());
        Ok(())
    }

    #[test]
    fn archive_cannot_redirect_a_relation_or_reinterpret_an_unknown_encoding(
    ) -> anyhow::Result<()> {
        let tenant = TenantId::default();
        let db = DatabaseId::default();
        let property = Property::new(
            &PropertyId::default(),
            &tenant,
            &db,
            "people",
            &PropertyType::Relation(TypeRelation::new(db.clone())),
            false,
            0,
        );
        let current = Data::new(
            &DataId::default(),
            &tenant,
            &db,
            "current",
            vec![PropertyData::from_command(
                &property,
                PropertyValueCommand::Clear,
            )?],
            Utc::now(),
            Utc::now(),
        )?;
        let fields = std::slice::from_ref(&property);
        assert!(restore_changes(
            &archive(&property, None),
            &current,
            fields,
            true,
        )?
        .is_empty());
        let other = archive(
            &property,
            Some(
                json!({"database_id": DatabaseId::default(), "data_ids": []}),
            ),
        );
        assert!(restore_changes(&other, &current, fields, false).is_err());
        let mut empty = archive(
            &property,
            Some(json!({"database_id": db, "data_ids": []})),
        );
        assert!(restore_changes(&empty, &current, fields, true).is_err());
        let commands = restore_changes(&empty, &current, fields, false)?;
        assert!(
            matches!(&commands[0].value, PropertyValueCommand::Relation(ids) if ids.is_empty())
        );
        empty
            .properties
            .get_mut(property.id())
            .unwrap()
            .value
            .as_mut()
            .unwrap()
            .encoding_version =
            database_manager::domain::ValueEncodingVersion::new(2)?;
        assert!(restore_changes(&empty, &current, fields, false).is_err());
        Ok(())
    }
}
