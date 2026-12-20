//! Differential test for the executable Lean model in ../../formal.
//! The ordinary Rust suite runs without a Lean installation.

use chrono::{TimeZone, Utc};
use database_domain::*;
use serde::Deserialize;
use std::path::Path;
use std::process::Command;
use value_object::TenantId;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Sample {
    Decimal {
        formats: Vec<TypeDecimal>,
        allowed: Vec<Vec<bool>>,
    },
    Create {
        auto: bool,
        input: Option<Cell>,
        expected: Option<Vec<Entry>>,
    },
    Patch {
        fields: Vec<Kind>,
        before: Vec<Entry>,
        edits: Vec<Entry>,
        expected: Option<Vec<Entry>>,
    },
    Replace {
        before: Vec<Entry>,
        edits: Vec<Entry>,
        accepted: bool,
        expected: Vec<Entry>,
    },
    Removal {
        ids: Vec<usize>,
        loaded: Vec<Field>,
        accepted: bool,
    },
    Slot {
        used: Vec<u32>,
        expected: Option<u32>,
    },
}

#[derive(Debug, Deserialize)]
struct Field {
    tenant: usize,
    db: usize,
    id: usize,
    kind: Kind,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Plain,
    Formula { inputs: Vec<usize> },
    Rollup { via: usize, target: usize },
    Scalar { tag: u8 },
    Ident { auto: bool },
    Blocked,
}

#[derive(Debug, Deserialize)]
struct Entry {
    key: usize,
    cell: Cell,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Cell {
    Unset,
    Scalar { tag: u8, payload: i32 },
    Ident { value: usize },
    Locked { token: u8 },
}

/// Use real domain IDs, retaining the equality relationships in the model.
#[derive(Default)]
struct Fixture {
    tenants: [TenantId; 2],
    databases: [DatabaseId; 2],
    keys: [PropertyId; 16],
    record: DataId,
}

fn scalar_type(tag: u8) -> PropertyType {
    match tag {
        0 => PropertyType::String,
        1 => PropertyType::Integer,
        2 => PropertyType::Boolean,
        _ => panic!("unknown scalar tag {tag}"),
    }
}

impl Fixture {
    fn property(&self, key: usize, ty: PropertyType) -> Property {
        Property::new(
            &self.keys[key],
            &self.tenants[0],
            &self.databases[0],
            &format!("field{key}"),
            &ty,
            false,
            key as u32,
        )
    }

    fn kind(&self, kind: &Kind) -> PropertyType {
        match kind {
            Kind::Scalar { tag } => scalar_type(*tag),
            Kind::Ident { auto } => PropertyType::Id(TypeId::new(*auto)),
            Kind::Blocked => PropertyType::Formula(TypeFormula::default()),
            Kind::Plain => PropertyType::Integer,
            Kind::Formula { inputs } => {
                let expression = inputs
                    .iter()
                    .map(|i| FormulaExpr::Property {
                        id: self.keys[*i].to_string(),
                    })
                    .reduce(|l, r| FormulaExpr::Add {
                        left: Box::new(l),
                        right: Box::new(r),
                    })
                    .unwrap();
                PropertyType::Formula(TypeFormula {
                    expression,
                    ..Default::default()
                })
            }
            Kind::Rollup { via, target } => {
                PropertyType::Rollup(TypeRollup {
                    relation_property_id: self.keys[*via].to_string(),
                    target_property_id: self.keys[*target].to_string(),
                    ..Default::default()
                })
            }
        }
    }

    fn id_text(&self, id: usize) -> String {
        match id {
            0 => self.record.to_string(),
            // Canonically equivalent Unicode spellings are distinct IDs.
            1 => "外部-\u{e9}".into(),
            2 => "外部-e\u{301}".into(),
            _ => format!("external-{id}"),
        }
    }

    fn command(&self, cell: &Cell) -> PropertyValueCommand {
        match *cell {
            Cell::Unset => PropertyValueCommand::Clear,
            Cell::Scalar { tag: 0, payload } => {
                PropertyValueCommand::String(format!("v{payload}"))
            }
            Cell::Scalar { tag: 1, payload } => {
                PropertyValueCommand::Integer(payload)
            }
            Cell::Scalar { tag: 2, payload } => {
                PropertyValueCommand::Boolean(payload != 0)
            }
            Cell::Ident { value } => {
                PropertyValueCommand::Id(self.id_text(value))
            }
            _ => panic!("not writable: {cell:?}"),
        }
    }

    // Restore stored cells separately from the typed command path. In
    // particular a read-only envelope must not compare equal to an unset cell.
    fn data(&self, entry: &Entry) -> PropertyData {
        let key = entry.key;
        let (ty, text) = match entry.cell {
            Cell::Unset => (PropertyType::String, String::new()),
            Cell::Scalar { tag, payload } => (
                scalar_type(tag),
                match tag {
                    0 => format!("v{payload}"),
                    1 => payload.to_string(),
                    2 => (payload != 0).to_string(),
                    _ => unreachable!(),
                },
            ),
            Cell::Ident { value } => {
                (PropertyType::Id(TypeId::new(false)), self.id_text(value))
            }
            Cell::Locked { token: 0 } => {
                let field = self.property(key, PropertyType::String);
                return PropertyData::from_envelope(
                    &field,
                    EncodedPropertyValue {
                        type_ref: field
                            .property_type()
                            .canonical_type_ref(),
                        encoding_version: ValueEncodingVersion::new(2)
                            .unwrap(),
                        raw_value: serde_json::json!({"future": key}),
                    },
                )
                .unwrap();
            }
            Cell::Locked { token: 1 } => {
                return PropertyData::from_computed(
                    &self.property(
                        key,
                        PropertyType::Formula(TypeFormula::default()),
                    ),
                    PropertyDataValue::Formula(ComputedValue::Null),
                )
                .unwrap();
            }
            _ => panic!("unknown cell {entry:?}"),
        };
        PropertyData::from_storage(&self.property(key, ty), text).unwrap()
    }

    fn row(&self, cells: &[Entry]) -> Data {
        let date = Utc.timestamp_opt(1_600_000_000, 0).unwrap();
        Data::new(
            &self.record,
            &self.tenants[0],
            &self.databases[0],
            "row",
            cells.iter().map(|c| self.data(c)).collect(),
            date,
            date,
        )
        .unwrap()
    }

    fn check_cells(
        &self,
        cells: &[PropertyData],
        expected: &[Entry],
        case: &Sample,
    ) {
        assert_eq!(cells.len(), expected.len(), "{case:?}");
        for (cell, want) in cells.iter().zip(expected) {
            let expected = self.data(want);
            assert_eq!(
                cell.property_id(),
                expected.property_id(),
                "{case:?}"
            );
            assert_eq!(cell.envelope(), expected.envelope(), "{case:?}");
        }
    }

    fn check(&self, case: &Sample) {
        match case {
            Sample::Decimal { formats, allowed } => {
                self.check_decimals(formats, allowed);
            }
            Sample::Create {
                auto,
                input,
                expected,
            } => {
                let db = Database::new(
                    &self.databases[0],
                    &self.tenants[0],
                    "records",
                );
                let field =
                    self.property(0, PropertyType::Id(TypeId::new(*auto)));
                let inputs = input
                    .iter()
                    .map(|cell| {
                        RecordPropertyPatch::new(
                            field.id(),
                            self.command(cell),
                        )
                    })
                    .collect();
                let created = CreateRecordCommand::plan(
                    &db,
                    &self.record,
                    "row",
                    &[field],
                    inputs,
                );
                assert_eq!(
                    created.is_ok(),
                    expected.is_some(),
                    "{case:?}: {created:?}"
                );
                if let Some(cells) = expected {
                    let plan = created.unwrap();
                    self.check_cells(
                        plan.record().property_data(),
                        cells,
                        case,
                    );
                    self.check_changes(plan.changes(), cells, case);
                }
            }
            Sample::Patch {
                fields,
                before,
                edits,
                expected,
            } => {
                let fields = fields
                    .iter()
                    .enumerate()
                    .map(|(i, kind)| self.property(i, self.kind(kind)))
                    .collect::<Vec<_>>();
                let patch = edits
                    .iter()
                    .map(|e| {
                        RecordPropertyPatch::new(
                            &self.keys[e.key],
                            self.command(&e.cell),
                        )
                    })
                    .collect();
                let planned = PatchRecordCommand::plan(
                    self.row(before),
                    "row",
                    &fields,
                    patch,
                    None,
                );
                assert_eq!(
                    planned.is_ok(),
                    expected.is_some(),
                    "{case:?}: {planned:?}"
                );
                if let Some(next) = expected {
                    let plan = planned.unwrap();
                    self.check_cells(
                        plan.record().property_data(),
                        next,
                        case,
                    );
                    self.check_changes(plan.changes(), edits, case);
                }
            }
            Sample::Replace {
                before,
                edits,
                accepted,
                expected,
            } => {
                let mut row = self.row(before);
                let date = *row.updated_at();
                let batch = edits.iter().map(|e| self.data(e)).collect();
                let result = row.update_many_property_data(batch);
                assert_eq!(
                    result.is_ok(),
                    *accepted,
                    "{case:?}: {result:?}"
                );
                self.check_cells(row.property_data(), expected, case);
                if !accepted || edits.is_empty() {
                    assert_eq!(*row.updated_at(), date, "{case:?}");
                }
            }
            Sample::Removal {
                ids,
                loaded,
                accepted,
            } => {
                let removed = ids
                    .iter()
                    .map(|id| self.keys[*id].clone())
                    .collect::<Vec<_>>();
                let dependents = loaded
                    .iter()
                    .map(|f| {
                        PropertyDefinition::from_property(&Property::new(
                            &self.keys[f.id],
                            &self.tenants[f.tenant],
                            &self.databases[f.db],
                            "dep",
                            &self.kind(&f.kind),
                            false,
                            f.id as u32,
                        ))
                    })
                    .collect::<Vec<_>>();
                let result = PropertySchema::validate_removal(
                    &self.tenants[0],
                    &self.databases[0],
                    &removed,
                    &dependents,
                );
                assert_eq!(
                    result.is_ok(),
                    *accepted,
                    "{case:?}: {result:?}"
                );
                if !accepted {
                    assert!(
                        matches!(
                            result,
                            Err(errors::Error::Conflict { .. })
                        ),
                        "{case:?}"
                    );
                }
            }
            Sample::Slot { used, expected } => {
                let fields = used
                    .iter()
                    .map(|&slot| {
                        Property::new(
                            &PropertyId::default(),
                            &self.tenants[0],
                            &self.databases[0],
                            "item",
                            &PropertyType::String,
                            false,
                            slot,
                        )
                    })
                    .collect::<Vec<_>>();
                let defs = fields
                    .iter()
                    .map(PropertyDefinition::from_property)
                    .collect::<Vec<_>>();
                assert_eq!(
                    next_property_num(&fields).ok(),
                    *expected,
                    "{case:?}"
                );
                assert_eq!(
                    next_property_definition_num(&defs).ok(),
                    *expected,
                    "{case:?}"
                );
            }
        }
    }

    fn check_decimals(
        &self,
        formats: &[TypeDecimal],
        allowed: &[Vec<bool>],
    ) {
        let all = (1..=28)
            .flat_map(|precision| {
                (0..=precision)
                    .map(move |scale| TypeDecimal { precision, scale })
            })
            .collect::<Vec<_>>();
        assert_eq!(formats, all);
        assert_eq!(allowed.len(), formats.len());
        for (old, decisions) in formats.iter().zip(allowed) {
            assert_eq!(decisions.len(), formats.len());
            // Decimal.boundary_iff proves this witness distinguishes every
            // incompatible destination, even when precision == scale.
            let mut witness =
                "9".repeat((old.precision - old.scale) as usize);
            if witness.is_empty() {
                witness.push('0');
            }
            if old.scale > 0 {
                witness.push('.');
                witness.push_str(&"9".repeat(old.scale as usize));
            }
            assert_eq!(old.normalize(&witness).unwrap(), witness);
            let field =
                self.property(0, PropertyType::Decimal(old.clone()));
            let definition = PropertyDefinition::from_property(&field);
            for (new, &accept) in formats.iter().zip(decisions) {
                let ty = PropertyType::Decimal(new.clone());
                assert_eq!(
                    field.update(None, Some(&ty)).is_ok(),
                    accept,
                    "{old:?} -> {new:?}"
                );
                assert_eq!(
                    definition
                        .update_known(None, None, Some(&ty), None)
                        .is_ok(),
                    accept,
                    "{old:?} -> {new:?}"
                );
                assert_eq!(
                    new.normalize(&witness).ok().as_ref(),
                    accept.then_some(&witness),
                    "{old:?} -> {new:?}"
                );
            }
        }
    }

    fn check_changes(
        &self,
        changes: &[PropertyValueChange],
        expected: &[Entry],
        case: &Sample,
    ) {
        let cells = changes
            .iter()
            .map(PropertyValueChange::property_data)
            .collect::<Vec<_>>();
        self.check_cells(&cells, expected, case);
    }
}

fn lake(args: &[&str]) -> String {
    let mut cmd = Command::new("lake");
    cmd.current_dir(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../formal"),
    )
    .args(args);
    let out = cmd.output().expect("install elan to run the Lean checks");
    assert!(
        out.status.success(),
        "lake {args:?} failed ({})\n{}\n{}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

#[test]
#[ignore = "requires the pinned Lean toolchain (run explicitly in CI)"]
fn lean_conformance() {
    lake(&["build"]);
    lake(&["env", "lean", "--run", "Replay.lean", "LibraryDomain"]);
    let cases = lake(&[
        "env",
        "lean",
        "-DwarningAsError=true",
        "-DautoImplicit=false",
        "--run",
        "Cases.lean",
    ]);
    let fixture = Fixture::default();
    let mut creates = 0;
    let mut patches = 0;
    let mut batches = 0;
    let mut removals = 0;
    let mut slots = 0;
    let mut decimal_pairs = 0;
    for (i, line) in cases.lines().enumerate() {
        let sample: Sample = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("case {}: {e}: {line:.240}", i + 1));
        fixture.check(&sample);
        match sample {
            Sample::Decimal { formats, .. } => {
                decimal_pairs += formats.len().pow(2);
            }
            Sample::Patch { .. } => patches += 1,
            Sample::Replace { .. } => batches += 1,
            Sample::Removal { .. } => removals += 1,
            Sample::Slot { .. } => slots += 1,
            Sample::Create { .. } => creates += 1,
        }
    }
    println!(
        "Lean / Rust: {creates} creates, {patches} patches, {batches} batches, {removals} removals, {slots} allocations, {decimal_pairs} decimal transitions"
    );
    assert_eq!(decimal_pairs, 434 * 434);
    assert!(
        patches >= 1622
            && batches >= 368
            && removals >= 416
            && slots >= 181
            && creates >= 18
    );
}
