use chrono::{TimeZone, Utc};
use database_domain::*;
use value_object::TenantId;

fn property(typ: PropertyType) -> Property {
    Property::new(
        &PropertyId::default(),
        &TenantId::default(),
        &DatabaseId::default(),
        "field",
        &typ,
        false,
        0,
    )
}

#[test]
fn text_and_typed_commands_have_the_same_absence_rules() {
    let target = DatabaseId::default();
    for (typ, text, command, unset) in [
        (
            PropertyType::Relation(TypeRelation::new(target.clone())),
            "",
            PropertyValueCommand::Relation(vec![]),
            false,
        ),
        (
            PropertyType::Relation(TypeRelation::parent(target)),
            "",
            PropertyValueCommand::Relation(vec![]),
            true,
        ),
        (
            PropertyType::RichText,
            "[]",
            PropertyValueCommand::RichText(serde_json::json!([])),
            true,
        ),
        (
            PropertyType::RichText,
            r#"[{"type":"image"}]"#,
            PropertyValueCommand::RichText(
                serde_json::json!([{"type":"image"}]),
            ),
            false,
        ),
        (
            PropertyType::Boolean,
            "false",
            PropertyValueCommand::Boolean(false),
            false,
        ),
        (
            PropertyType::Member,
            "us_alice",
            PropertyValueCommand::Member("us_alice".parse().unwrap()),
            false,
        ),
        (PropertyType::Member, "", PropertyValueCommand::Clear, true),
    ] {
        let field = property(typ);
        let typed = PropertyData::from_command(&field, command).unwrap();
        let textual = PropertyData::new(&field, text.into()).unwrap();
        assert_eq!(typed.envelope().is_none(), unset);
        assert_eq!(textual.envelope(), typed.envelope(), "{field:?}");
    }
}

#[test]
fn relation_commands_use_set_semantics_but_storage_preserves_order() {
    let target = DatabaseId::default();
    let field =
        property(PropertyType::Relation(TypeRelation::new(target.clone())));
    let mut ids = [DataId::default(), DataId::default()];
    ids.sort();
    let [first, second] = ids;
    let reversed = format!("{second},{first}");
    let text = PropertyData::new(&field, reversed.clone()).unwrap();
    assert_eq!(text.string_value(), format!("{target},{first},{second}"));
    assert!(PropertyData::new(&field, format!("{first},{first}")).is_err());
    let stored = format!("{target},{reversed}");
    assert_eq!(
        PropertyData::from_storage(&field, stored.clone())
            .unwrap()
            .string_value(),
        stored
    );
}

#[test]
fn invalid_batches_leave_values_and_timestamp_untouched() {
    let field = property(PropertyType::String);
    let other = property(PropertyType::String);
    let now = Utc.timestamp_opt(1_600_000_000, 0).unwrap();
    let mut record = Data::new(
        &DataId::default(),
        field.tenant_id(),
        field.database_id(),
        "row",
        vec![PropertyData::new(&field, "before".into()).unwrap()],
        now,
        now,
    )
    .unwrap();
    let original = serde_json::to_value(&record).unwrap();
    for second in [&other, &field] {
        assert!(
            record
                .update_many_property_data(vec![
                    PropertyData::new(&field, "first".into()).unwrap(),
                    PropertyData::new(second, "second".into()).unwrap(),
                ])
                .is_err()
        );
        assert_eq!(serde_json::to_value(&record).unwrap(), original);
    }
    record.update_many_property_data(vec![]).unwrap();
    assert_eq!(serde_json::to_value(&record).unwrap(), original);
    let unchanged = record.delete_property_data(other.id());
    assert_eq!(serde_json::to_value(unchanged).unwrap(), original);
}

#[test]
fn direct_record_updates_cannot_retype_fields_or_change_ids() {
    let data_id = DataId::default();
    let field = property(PropertyType::String);
    let number = Property::new(
        field.id(),
        field.tenant_id(),
        field.database_id(),
        field.name(),
        &PropertyType::Integer,
        false,
        0,
    );
    let mut row = create(
        &field,
        &data_id,
        Some(PropertyValueCommand::String("initial".into())),
    )
    .unwrap()
    .into_record();
    let original = row.updated_at().to_owned();
    let replacement = PropertyData::new(&number, "123".into()).unwrap();
    assert!(row.update_property_data(&replacement).is_err());
    assert!(row.update_many_property_data(vec![replacement]).is_err());
    assert_eq!(*row.updated_at(), original);
    assert_eq!(
        row.get_property_data(field.id()).unwrap().string_value(),
        "initial"
    );

    let id = property(PropertyType::Id(TypeId::new(true)));
    let mut row = create(&id, &data_id, None).unwrap().into_record();
    for value in ["different", ""] {
        let next = PropertyData::new(&id, value.into()).unwrap();
        assert!(row.update_property_data(&next).is_err());
    }
    assert_eq!(
        row.get_property_data(id.id()).unwrap().string_value(),
        data_id.as_str()
    );
}

#[test]
fn date_storage_mode_is_immutable_on_both_schema_surfaces() {
    let field = property(PropertyType::Date(TypeDate::default()));
    let def = PropertyDefinition::from_property(&field);
    let datetime = PropertyType::Date(TypeDate {
        include_time: true,
        ..Default::default()
    });
    assert!(def.update_known(None, None, Some(&datetime), None).is_err());
    assert!(field.update(None, Some(&datetime)).is_err());
    let display_only = PropertyType::Date(TypeDate {
        date_format: DateFormat::YearMonthDay,
        ..Default::default()
    });
    field.update(None, Some(&display_only)).unwrap();
}

#[test]
fn invalid_config_is_rejected_before_the_storage_adapter_encodes_it() {
    let field = property(PropertyType::Location(TypeLocation::default()));
    let invalid =
        PropertyType::Location(TypeLocation::new(Some(91.), None));
    let add = AddPropertyCommand::new(
        field.tenant_id(),
        field.database_id(),
        "position",
        &invalid,
    );
    assert!(PropertySchema::plan_addition(&[], &add).is_err());
    assert!(field.update(None, Some(&invalid)).is_err());
    let def = PropertyDefinition::from_property(&field);
    assert!(def.update_known(None, None, Some(&invalid), None).is_err());
}

fn create(
    field: &Property,
    id: &DataId,
    value: Option<PropertyValueCommand>,
) -> errors::Result<CreateRecordCommand> {
    let db =
        Database::new(field.database_id(), field.tenant_id(), "records");
    CreateRecordCommand::plan(
        &db,
        id,
        "row",
        std::slice::from_ref(field),
        value
            .into_iter()
            .map(|v| RecordPropertyPatch::new(field.id(), v))
            .collect(),
    )
}

#[test]
fn auto_id_is_generated_exactly_once_for_omitted_clear_or_empty_input() {
    let field = property(PropertyType::Id(TypeId::new(true)));
    let id = DataId::default();
    for input in [
        None,
        Some(PropertyValueCommand::Clear),
        Some(PropertyValueCommand::Id(String::new())),
    ] {
        let command = create(&field, &id, input).unwrap();
        assert_eq!(command.record().property_data().len(), 1);
        assert_eq!(command.changes().len(), 1);
        let stored =
            command.record().get_property_data(field.id()).unwrap();
        assert_eq!(stored.string_value(), id.as_str());
        assert_eq!(
            command.changes()[0].property_data().envelope(),
            stored.envelope()
        );
        let RecordPropertyDelta::Set { property_id, value } =
            command.changes()[0].delta().unwrap()
        else {
            panic!("auto ID must be set");
        };
        assert_eq!(&property_id, field.id());
        assert_eq!(value.raw_value, id.as_str());
    }
}

#[test]
fn auto_id_does_not_accept_an_explicit_value_or_mismatched_empty_type() {
    let field = property(PropertyType::Id(TypeId::new(true)));
    let id = DataId::default();
    for input in [
        PropertyValueCommand::Id(id.to_string()),
        PropertyValueCommand::Id("external-id".into()),
        PropertyValueCommand::String(String::new()),
    ] {
        assert!(
            create(&field, &id, Some(input))
                .unwrap_err()
                .is_bad_request()
        );
    }
}

#[test]
fn manual_id_is_never_generated_and_can_be_set_only_at_creation() {
    let field = property(PropertyType::Id(TypeId::new(false)));
    let id = DataId::default();
    let omitted = create(&field, &id, None).unwrap();
    assert!(omitted.changes().is_empty());
    assert!(omitted.record().property_data().is_empty());
    let input = PropertyValueCommand::Id("manual".into());
    assert!(
        PropertyValueChange::for_update(
            &field,
            omitted.record(),
            input.clone()
        )
        .is_err()
    );
    let supplied = create(&field, &id, Some(input)).unwrap();
    assert_eq!(
        supplied
            .record()
            .get_property_data(field.id())
            .unwrap()
            .string_value(),
        "manual"
    );
}

#[test]
fn legacy_ids_can_be_resent_but_never_replaced_or_cleared() {
    for generated in [false, true] {
        let field = property(PropertyType::Id(TypeId::new(generated)));
        let id = DataId::default();
        let now = Utc::now();
        let row = Data::restore(
            &id,
            field.tenant_id(),
            field.database_id(),
            "row",
            RecordVersion::new(7).unwrap(),
            vec![
                PropertyData::from_storage(&field, "external-id".into())
                    .unwrap(),
            ],
            now,
            now,
        )
        .unwrap();
        for input in [
            PropertyValueCommand::Clear,
            PropertyValueCommand::Id("replacement".into()),
            PropertyValueCommand::Id(id.to_string()),
            PropertyValueCommand::Id(String::new()),
            PropertyValueCommand::String("external-id".into()),
        ] {
            let error =
                PropertyValueChange::for_update(&field, &row, input)
                    .unwrap_err();
            assert!(
                error.is_bad_request()
                    && error.to_string().contains("immutable")
            );
        }
        PropertyValueChange::for_update(
            &field,
            &row,
            PropertyValueCommand::Id("external-id".into()),
        )
        .unwrap();
    }
}

#[test]
fn resending_an_empty_stored_id_cannot_turn_it_into_a_clear() {
    for auto in [false, true] {
        let field = property(PropertyType::Id(TypeId::new(auto)));
        let stored = PropertyData::from_envelope(
            &field,
            EncodedPropertyValue {
                type_ref: field.property_type().canonical_type_ref(),
                encoding_version: ValueEncodingVersion::new(1).unwrap(),
                raw_value: serde_json::json!(""),
            },
        )
        .unwrap();
        let now = Utc::now();
        let row = Data::new(
            &DataId::default(),
            field.tenant_id(),
            field.database_id(),
            "row",
            vec![stored],
            now,
            now,
        )
        .unwrap();
        let fields = std::slice::from_ref(&field);
        let omitted = PatchRecordCommand::plan(
            row.clone(),
            "renamed",
            fields,
            vec![],
            None,
        )
        .unwrap();
        assert!(omitted.changes().is_empty());
        assert_eq!(
            omitted
                .record()
                .get_property_data(field.id())
                .unwrap()
                .value(),
            Some(&PropertyDataValue::Id(String::new()))
        );
        let error = PatchRecordCommand::plan(
            row,
            "renamed",
            fields,
            vec![RecordPropertyPatch::new(
                field.id(),
                PropertyValueCommand::Id(String::new()),
            )],
            None,
        )
        .unwrap_err();
        assert!(
            error.is_bad_request()
                && error.to_string().contains("immutable")
        );
    }
}

#[test]
fn only_the_projected_id_can_be_resent_on_a_record_predating_auto_id() {
    let field = property(PropertyType::Id(TypeId::new(true)));
    let id = DataId::default();
    let now = Utc::now();
    let row = Data::new(
        &id,
        field.tenant_id(),
        field.database_id(),
        "row",
        vec![],
        now,
        now,
    )
    .unwrap();
    PropertyValueChange::for_update(
        &field,
        &row,
        PropertyValueCommand::Id(id.to_string()),
    )
    .unwrap();
    assert!(
        PropertyValueChange::for_update(
            &field,
            &row,
            PropertyValueCommand::Id("replacement".into())
        )
        .is_err()
    );
}

#[test]
fn derived_and_opaque_values_never_turn_into_clears() {
    for value in [
        PropertyDataValue::Formula(ComputedValue::Null),
        PropertyDataValue::Rollup(ComputedValue::Pending),
    ] {
        assert!(PropertyValueCommand::try_from(value).is_err());
    }
    let field = property(PropertyType::String);
    let opaque = PropertyData::from_envelope(
        &field,
        EncodedPropertyValue {
            type_ref: field.property_type().canonical_type_ref(),
            encoding_version: ValueEncodingVersion::new(2).unwrap(),
            raw_value: serde_json::json!({"future": true}),
        },
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(&opaque).unwrap(),
        serde_json::json!({
            "property_id": field.id(), "value": null
        })
    );
    assert!(opaque.clone().into_command().is_err());
    let now = Utc::now();
    let row = Data::new(
        &DataId::default(),
        field.tenant_id(),
        field.database_id(),
        "row",
        vec![opaque],
        now,
        now,
    )
    .unwrap();
    assert!(
        PropertyValueChange::for_update(
            &field,
            &row,
            PropertyValueCommand::Clear
        )
        .is_err()
    );
    let mut row = row;
    assert!(
        row.update_property_data(
            &PropertyData::new(&field, String::new()).unwrap()
        )
        .is_err()
    );
    let patch = PatchRecordCommand::plan(row, "renamed", &[], vec![], None)
        .unwrap();
    let kept = patch.record().get_property_data(field.id()).unwrap();
    assert!(matches!(kept.envelope(), Some(PropertyValue::Opaque(_))));
}

#[test]
fn record_plans_reject_unknown_duplicate_and_foreign_fields() {
    let field = property(PropertyType::String);
    let id = DataId::default();
    let row = create(&field, &id, None).unwrap().into_record();
    let db =
        Database::new(field.database_id(), field.tenant_id(), "records");
    let inputs = |field: &Property| {
        RecordPropertyPatch::new(field.id(), PropertyValueCommand::Clear)
    };
    let schema = std::slice::from_ref(&field);
    let duplicates = vec![inputs(&field), inputs(&field)];
    assert!(
        CreateRecordCommand::plan(
            &db,
            &id,
            "row",
            schema,
            duplicates.clone()
        )
        .unwrap_err()
        .is_bad_request()
    );
    assert!(
        PatchRecordCommand::plan(
            row.clone(),
            "row",
            schema,
            duplicates,
            None
        )
        .unwrap_err()
        .is_bad_request()
    );
    for (tenant, database) in [
        (TenantId::default(), field.database_id().clone()),
        (field.tenant_id().clone(), DatabaseId::default()),
    ] {
        let foreign = Property::new(
            field.id(),
            &tenant,
            &database,
            "field",
            &PropertyType::String,
            false,
            0,
        );
        let foreign_schema = std::slice::from_ref(&foreign);
        for bad_schema in [&[][..], foreign_schema] {
            assert!(
                CreateRecordCommand::plan(
                    &db,
                    &id,
                    "row",
                    bad_schema,
                    vec![inputs(&field)]
                )
                .unwrap_err()
                .is_not_found()
            );
            assert!(
                PatchRecordCommand::plan(
                    row.clone(),
                    "row",
                    bad_schema,
                    vec![inputs(&field)],
                    None
                )
                .unwrap_err()
                .is_not_found()
            );
        }
    }
}

#[test]
fn a_patch_preserves_omitted_values_and_updates_previously_absent_fields() {
    let title = property(PropertyType::String);
    let flag = Property::new(
        &PropertyId::default(),
        title.tenant_id(),
        title.database_id(),
        "flag",
        &PropertyType::Boolean,
        false,
        1,
    );
    let row = create(
        &title,
        &DataId::default(),
        Some(PropertyValueCommand::String("kept".into())),
    )
    .unwrap()
    .into_record();
    let expected = Some(RecordVersion::new(3).unwrap());
    let patch = PatchRecordCommand::plan(
        row,
        "new name",
        std::slice::from_ref(&flag),
        vec![RecordPropertyPatch::new(
            flag.id(),
            PropertyValueCommand::Boolean(false),
        )],
        expected,
    )
    .unwrap();
    assert_eq!(patch.record().name().as_str(), "new name");
    assert_eq!(*patch.expected_version(), expected);
    assert_eq!(*patch.record().record_version(), RecordVersion::INITIAL);
    assert_eq!(patch.changes().len(), 1);
    assert_eq!(
        patch
            .record()
            .get_property_data(title.id())
            .unwrap()
            .string_value(),
        "kept"
    );
    let stored = patch.record().get_property_data(flag.id()).unwrap();
    assert_eq!(stored.value(), Some(&PropertyDataValue::Boolean(false)));
    assert_eq!(
        serde_json::to_value(stored).unwrap(),
        serde_json::json!({
            "property_id": flag.id(), "value": {"Boolean": false}
        })
    );
}
