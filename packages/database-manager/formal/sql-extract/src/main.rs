//! Extract the record patch protocol and dependency query from SQLx.
//! Fail closed on unsupported syntax in the covered expressions. Other
//! functions and the semantics of the async runtime are outside this check.
macro_rules! parameters {
    ($actual:expr, $($name:ident => [$($pattern:expr),+]),+ $(,)?) => {
        $($(if $actual == quote::quote!($pattern).to_string() {
            return stringify!($name);
        })+)+
    };
}

mod fields;
mod history;

use quote::{ToTokens, quote};
use syn::visit_mut::VisitMut;
use syn::{Block, Expr, File, ImplItem, Item, LitStr, Stmt, parse_quote};

const ADAPTER: &str = include_str!(
    "../../../src/interface_adapter/gateway/data_repository.rs"
);
const OUTPUT: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../LibraryDomain/SqlSource.lean"
);
const NAMES: [&str; 9] = [
    "lockRow",
    "updateRow",
    "upsert",
    "setSlot",
    "clearValue",
    "clearSlot",
    "lockValue",
    "dependents",
    "archivedRows",
];

fn tokens(node: &impl ToTokens) -> String {
    node.to_token_stream().to_string()
}

// Record and property keys agree after persisted_property's scope check.
fn argument(expr: &Expr) -> &'static str {
    let actual = tokens(expr);
    parameters! { actual,
        tenant => [record.tenant_id().to_string(), property.tenant_id().to_string(),
                   tenant_id.as_str(), record.tenant_id().as_str(), tenant.as_str()],
        database => [record.database_id().to_string(), property.database_id().to_string(),
                     database_id.as_str(), record.database_id().as_str()],
        record => [record.id().to_string(), data_id.to_string(),
                   record.id().as_str(), record.data_id().as_str()],
        property => [property.id().to_string()],
        previous => [previous_version.get(), version.get()],
        next => [next_version.get()],
        name => [record.name().to_string()],
        time => [record.updated_at()],
        legacy => [legacy],
        typeKey => [envelope.type_ref.key.as_str()],
        typeVersion => [envelope.type_ref.version.get()],
        encoding => [envelope.encoding_version.get()],
        payload => [serde_json::to_string(&envelope.raw_value).map_err(errors::Error::invalid)?],
    }
    panic!("unsupported bind: {actual}")
}

fn column(s: &str) -> &str {
    match s {
        "value{field_num}" => "slot",
        "tenant_id"
        | "object_id"
        | "id"
        | "record_version"
        | "property_count"
        | "property_key"
        | "display_name"
        | "value_digest"
        | "name"
        | "updated_at"
        | "database_id"
        | "data_id"
        | "property_id"
        | "type_key"
        | "type_version"
        | "value_encoding_version"
        | "value" => s,
        _ => panic!("unsupported column: {s}"),
    }
}

// Parse only conjunctions of column = ? and comma-separated assignments.
// In particular, no skipped suffix, comments, expressions, or unbound '?'.
fn lower_sql(sql: &str, args: Vec<&str>) -> String {
    if sql.trim_start().starts_with("SELECT * FROM fields") {
        return fields::lower(sql, args);
    }
    let mut args = args.into_iter();
    let mut bindings = |text: &str, separator: &str| {
        let fields = text
            .split(separator)
            .map(|field| {
                let (col, rhs) =
                    field.split_once(" = ").expect("column = value");
                let value = match rhs {
                    "?" => args.next().expect("missing SQLx bind"),
                    "NULL" if separator == ", " => "null",
                    _ => panic!("unsupported operand: {rhs}"),
                };
                format!("(.{}, .{value})", column(col))
            })
            .collect::<Vec<_>>();
        format!("[{}]", fields.join(", "))
    };
    let sql = sql.split_ascii_whitespace().collect::<Vec<_>>().join(" ");
    let stmt = if let Some(s) = sql.strip_prefix("SELECT * FROM data WHERE ") {
        let filters = s.strip_suffix(" FOR UPDATE").expect("unlocked record");
        format!(".lockData {}", bindings(filters, " AND "))
    } else if let Some(s) = sql.strip_prefix("UPDATE data SET ") {
        let (set, filters) = s.split_once(" WHERE ").expect("unscoped update");
        format!(".updateData {} {}", bindings(set, ", "), bindings(filters, " AND "))
    } else if let Some(s) = sql.strip_prefix(
        "SELECT tenant_id, database_id, data_id, property_id, type_key, type_version, value_encoding_version, value FROM property_values WHERE "
    ) {
        let filters = s.strip_suffix(" FOR UPDATE").expect("unlocked value");
        format!(".lockValue {}", bindings(filters, " AND "))
    } else if let Some(s) = sql.strip_prefix("DELETE FROM property_values WHERE ") {
        format!(".deleteValue {}", bindings(s, " AND "))
    } else if let Some(s) = sql.strip_prefix(
        "SELECT p.property_id, p.property_key, p.display_name, p.type_key, p.type_version, p.value_digest, v.type_key AS value_type, v.type_version AS value_version, v.value_encoding_version, v.value FROM record_version_properties p LEFT JOIN record_version_values v ON "
    ) {
        let (on, filters) = s.split_once(" WHERE ").expect("unscoped history");
        let pairs = on.split(" AND ").map(|pair| {
            let (v, p) = pair.split_once(" = ").expect("join equality");
            format!("(.{}, .{})", column(v.strip_prefix("v.").unwrap()), column(p.strip_prefix("p.").unwrap()))
        }).collect::<Vec<_>>();
        let filters = filters.split(" AND ").map(|f| f.strip_prefix("p.").unwrap()).collect::<Vec<_>>();
        format!(".readHistory {} [{}]", bindings(&filters.join(" AND "), " AND "), pairs.join(", "))
    } else if let Some(s) = sql.strip_prefix("INSERT INTO property_values (") {
        let (cols, updates) = s.split_once(") VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE ")
            .expect("unsupported upsert");
        let insert = cols.split(", ").map(|col| format!("{col} = ?")).collect::<Vec<_>>();
        assert_eq!(insert.len(), 8);
        let overwrite = updates.split(", ").map(|part| {
            let (dst, src) = part.split_once(" = VALUES(").expect("expected VALUES()");
            format!("(.{}, .{})", column(dst), column(src.strip_suffix(')').unwrap()))
        }).collect::<Vec<_>>();
        format!(".upsertValue {} [{}]", bindings(&insert.join(", "), ", "), overwrite.join(", "))
    } else {
        panic!("unsupported SQL: {sql}");
    };
    assert_eq!(args.next(), None, "extra SQLx bind");
    stmt
}

#[derive(Default)]
struct Queries(Vec<String>);

impl VisitMut for Queries {
    fn visit_expr_mut(&mut self, expr: &mut Expr) {
        if matches!(expr, Expr::MethodCall(call) if call.method == "bind") {
            let mut args = Vec::new();
            let mut receiver: &Expr = expr;
            while let Expr::MethodCall(call) = receiver {
                assert!(
                    call.method == "bind"
                        && call.args.len() == 1
                        && call.turbofish.is_none()
                        && call.attrs.is_empty()
                );
                args.push(argument(&call.args[0]));
                receiver = &call.receiver;
            }
            args.reverse();
            let Expr::Call(query) = receiver else {
                panic!("expected sqlx::query")
            };
            assert_eq!(query.args.len(), 1);
            assert!(query.attrs.is_empty());
            let sql: LitStr = match &query.args[0] {
                Expr::Reference(r) => {
                    let Expr::Macro(m) = &*r.expr else {
                        panic!("expected format!")
                    };
                    assert!(m.mac.path.is_ident("format"));
                    m.mac.parse_body().expect("one literal format string")
                }
                lit => syn::parse2(quote!(#lit)).expect("literal SQL"),
            };
            let name = NAMES[self.0.len()];
            let dynamic = matches!(name, "setSlot" | "clearSlot");
            assert_eq!(
                matches!(query.args[0], Expr::Reference(_)),
                dynamic
            );
            assert_eq!(sql.value().contains("value{field_num}"), dynamic);
            self.0.push(lower_sql(&sql.value(), args));
            // Keep the query kind, executor, .await and ? for the protocol check.
            let function = &query.func;
            *expr = parse_quote!(#function(#name));
            return;
        }
        syn::visit_mut::visit_expr_mut(self, expr);
        // Ignore formatting and diagnostic wording only.
        match expr {
            // rustfmt adds braces around a long diagnostic closure.
            Expr::Closure(c) => {
                if let Expr::Block(b) = c.body.as_ref()
                    && b.attrs.is_empty()
                    && b.label.is_none()
                    && let [Stmt::Expr(Expr::Call(err), None)] =
                        &b.block.stmts[..]
                    && tokens(&err.func).starts_with("errors :: Error :: ")
                {
                    *c.body = Expr::Call(err.clone());
                }
            }
            Expr::MethodCall(c) => {
                c.args.pop_punct();
            }
            Expr::Call(c) => {
                c.args.pop_punct();
                if tokens(&c.func).starts_with("errors :: Error :: ")
                    && c.args.len() == 1
                    && matches!(c.args[0], Expr::Lit(_))
                {
                    c.args[0] = parse_quote!("error");
                }
            }
            _ => (),
        }
    }
}

fn check_block(actual: &Block, mut expected: Block) {
    Queries::default().visit_block_mut(&mut expected);
    assert_eq!(tokens(actual), tokens(&expected));
}

fn method(file: &File, owner: &str, name: &str) -> Block {
    let mut found = vec![];
    for item in &file.items {
        let Item::Impl(imp) = item else { continue };
        if tokens(&imp.self_ty) != owner {
            continue;
        }
        for member in &imp.items {
            if let ImplItem::Fn(f) = member
                && f.sig.ident == name
            {
                found.push(f.block.clone());
            }
        }
    }
    assert_eq!(found.len(), 1, "expected one {name}");
    found.pop().unwrap()
}

fn body(file: &File, name: &str, queries: &mut Queries) -> Block {
    let mut block = method(file, "DataRepositoryImpl", name);
    queries.visit_block_mut(&mut block);
    block
}

// Keep the boundary between the extracted async code and the function
// proved by Aeneas explicit. The precondition check uses RecordVersion::new.
fn check_version_wrapper() {
    let file = syn::parse_file(include_str!(
        "../../../domain/src/data/record_version.rs"
    ))
    .unwrap();
    let check = |name, expected| {
        let mut body = method(&file, "RecordVersion", name);
        Queries::default().visit_block_mut(&mut body);
        check_block(&body, expected);
    };
    check(
        "new",
        parse_quote!({
            if value == 0 {
                return Err(errors::Error::invalid("error"));
            }
            Ok(Self(value))
        }),
    );
    check("get", parse_quote!({ self.0 }));
    check(
        "checked_increment",
        parse_quote!({
            crate::rules::next_version(self.0)
                .map(Self)
                .ok_or_else(|| errors::Error::conflict("error"))
        }),
    );
}

// Inlining is permitted at exactly this call site, with this transaction
// and these arguments. Each other statement maps to one protocol action.
fn stages(stmt: &Stmt, inner: Option<&Block>) -> Vec<&'static str> {
    let actual = tokens(stmt);
    if actual == quote! {
        let next_version = self.patch_before_parent_validation(
            &mut transaction, record, command.changes(), *command.expected_version(), &fields
        ).await?;
    }.to_string() {
        return inner.unwrap().stmts.iter().flat_map(|s| stages(s, None)).collect();
    }
    macro_rules! recognize {
        ($($name:ident => { $($syntax:tt)* })*) => {
            $(if actual == tokens(&syn::parse2::<Stmt>(quote!($($syntax)*)).unwrap()) {
                return vec![concat!(".", stringify!($name))];
            })*
        };
    }
    recognize! {
        validate => { Self::validate_changes(command.changes())?; }
        beginTx => { let mut transaction = self.db.pool().begin().await?; }
        relations => { self.lock_relation_targets(&mut transaction, record, command.changes()).await?; }
        fields => { let fields = self.lock_database_and_fields(&mut transaction, record.tenant_id(), record.database_id()).await?; }
        lockRow => {
            let locked = sqlx::query_as::<_, DataRow>("lockRow").fetch_optional(&mut **transaction)
                .await?.ok_or_else(|| errors::Error::not_found("error"))?;
        }
        readVersion => { let previous_version = RecordVersion::new(locked.record_version)?; }
        checkExpected => {
            if expected_version.is_some_and(|v| v != previous_version) {
                return Err(errors::Error::conflict("error"));
            }
        }
        increment => { let next_version = previous_version.checked_increment()?; }
        archive => { self.archive_locked_row(transaction, locked, fields).await?; }
        updateRow => { let update = sqlx::query("updateRow").execute(&mut **transaction).await?; }
        checkCount => {
            if update.rows_affected() != 1 {
                return Err(errors::Error::internal_server_error("error"));
            }
        }
        changes => {
            for change in changes {
                self.apply_change(transaction, record, fields, change).await?;
            }
        }
        parents => {
            for change in command.changes() {
                self.validate_parent_change(&mut transaction, record.id(), &fields, change).await?;
            }
        }
        commit => { transaction.commit().await?; }
    }
    panic!("unsupported transaction statement: {actual}")
}

fn extract(source: &str) -> String {
    extract_with_history(source, history::SOURCE)
}

fn extract_with_history(source: &str, archive: &str) -> String {
    check_version_wrapper();
    let file = syn::parse_file(source).unwrap();
    let mut queries = Queries::default();
    let mut inner =
        body(&file, "patch_before_parent_validation", &mut queries);
    let mut outer = body(&file, "patch_atomically", &mut queries);
    for f in [&mut inner, &mut outer] {
        assert_eq!(
            tokens(&f.stmts.pop().unwrap()),
            quote!(Ok(next_version)).to_string()
        );
    }
    assert_eq!(
        tokens(&outer.stmts.remove(1)),
        quote!(let record = command.record();).to_string()
    );
    let plan = outer
        .stmts
        .iter()
        .flat_map(|s| stages(s, Some(&inner)))
        .collect::<Vec<_>>();

    // Check both branches and mode guards. The codecs and the helpers called
    // here are boundaries of the model. No unchecked statements may follow.
    let apply = body(&file, "apply_change", &mut queries);
    check_block(
        &apply,
        parse_quote!({
            let (property, field_num) =
                self.persisted_property(fields, change.property())?;
            if self.property_value_mode.writes_canonical() {
                Self::ensure_existing_canonical_is_writable(
                    transaction,
                    record.id(),
                    &property,
                )
                .await?;
            }
            match change {
                PropertyValueChange::Set { value, .. } => {
                    value.ensure_writable()?;
                    if value.type_ref()
                        != &property.property_type().canonical_type_ref()
                    {
                        return Err(errors::Error::invalid("error"));
                    }
                    if self.property_value_mode.writes_canonical() {
                        let envelope = BUILTIN_PROPERTY_TYPE_REGISTRY
                            .encode_envelope(
                                property.property_type(),
                                value.value(),
                            )?;
                        sqlx::query("upsert")
                            .execute(&mut **transaction)
                            .await?;
                    }
                    if !self
                        .property_value_mode
                        .has_legacy_column(field_num)?
                    {
                        return Ok(());
                    }
                    let legacy = LegacyPropertyValueCodec::encode(
                        value.value(),
                        property.property_type(),
                    )?;
                    sqlx::query("setSlot")
                        .execute(&mut **transaction)
                        .await?;
                }
                PropertyValueChange::Clear { .. } => {
                    self.clear_property_value(
                        transaction,
                        record.id(),
                        &property,
                        field_num,
                    )
                    .await?;
                }
            }
            Ok(())
        }),
    );
    let clear = body(&file, "clear_property_value", &mut queries);
    check_block(
        &clear,
        parse_quote!({
            if self.property_value_mode.writes_canonical() {
                sqlx::query("clearValue")
                    .execute(&mut **transaction)
                    .await?;
            }
            if !self.property_value_mode.has_legacy_column(field_num)? {
                return Ok(());
            }
            sqlx::query("clearSlot").execute(&mut **transaction).await?;
            Ok(())
        }),
    );
    let check =
        body(&file, "ensure_existing_canonical_is_writable", &mut queries);
    check_block(
        &check,
        parse_quote!({
            let row = sqlx::query_as::<_, PropertyValueRow>("lockValue")
                .fetch_optional(&mut **transaction)
                .await?;
            if let Some(row) = row {
                BUILTIN_PROPERTY_TYPE_REGISTRY
                    .decode_for_type(
                        property.property_type(),
                        row.envelope()?,
                    )?
                    .ensure_writable()?;
            }
            Ok(())
        }),
    );

    fields::capture(&mut queries);
    let batches = history::capture(archive, &mut queries);
    let mut out = String::from(
        "-- Generated by library-sql-extract. Do not edit.\nimport LibraryDomain.Sql\n\nnamespace LibraryDomain.Sql.Source\n\n",
    );
    assert_eq!(queries.0.len(), NAMES.len());
    for (name, sql) in NAMES.iter().zip(queries.0) {
        let ty = if *name == "dependents" {
            "FieldFilter"
        } else {
            "Statement"
        };
        out.push_str(&format!("def {name} : {ty} :=\n  {sql}\n\n"));
    }
    for (name, binds) in batches {
        out.push_str(&format!("def {name} : List Bind :=\n  {binds}\n\n"));
    }
    out.push_str(&format!("def patch : List Stage :=\n  [{}]\n\nend LibraryDomain.Sql.Source\n", plan.join(", ")));
    out
}

fn main() {
    let extracted = extract(ADAPTER);
    match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => std::fs::write(OUTPUT, extracted).unwrap(),
        [arg] if arg == "--check" => {
            assert_eq!(
                std::fs::read_to_string(OUTPUT).unwrap(),
                extracted,
                "Regenerate with cargo run -p library-sql-extract and recheck Lean"
            );
        }
        _ => panic!("usage: library-sql-extract [--check]"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mutate(from: &str, to: &str) -> String {
        let changed = ADAPTER.replacen(from, to, 1);
        assert_ne!(changed, ADAPTER, "mutation did not match: {from}");
        changed
    }

    #[test]
    fn committed_source_is_current() {
        assert_eq!(
            extract(ADAPTER),
            std::fs::read_to_string(OUTPUT).unwrap(),
            "Regenerate with cargo run -p library-sql-extract and recheck Lean"
        );
    }

    #[test]
    fn binds_and_control_flow_affect_the_extracted_program() {
        let expected = extract(ADAPTER);
        for (from, to) in [
            (".bind(next_version.get())", ".bind(previous_version.get())"),
            ("AND record_version = ?", "AND id = ?"),
            ("type_key = VALUES(type_key)", "type_key = VALUES(value)"),
            (
                "self.archive_locked_row(transaction, locked, fields).await?;",
                "",
            ),
            (
                "transaction.commit().await?;\n        Ok(next_version)",
                "Ok(next_version)",
            ),
        ] {
            assert_ne!(extract(&mutate(from, to)), expected, "{from}");
        }
    }

    #[test]
    fn archive_bindings_and_join_scope_reach_the_proofs() {
        let expected = extract(ADAPTER);
        for (from, to) in [
            (
                "record_version, name, updated_at",
                "record_version, updated_at, name",
            ),
            (".push_bind(&p.label)", ".push_bind(&p.key)"),
            (
                ".push_bind(v.encoding)",
                ".push_bind(v.type_ref.version.get())",
            ),
            (" AND v.data_id = p.data_id", ""),
        ] {
            let bad = history::SOURCE.replacen(from, to, 1);
            assert_ne!(
                extract_with_history(ADAPTER, &bad),
                expected,
                "{from}"
            );
        }
    }

    #[test]
    fn archive_must_preserve_empty_fields_and_previous_values() {
        extract(ADAPTER);
        for (from, to) in [
            ("LEFT JOIN", "INNER JOIN"),
            (
                "UPDATE value_digest = value_digest",
                "UPDATE value = VALUES(value)",
            ),
            ("Self::archive_values(tx, &properties).await?;", ""),
            (
                "insert.build().execute(&mut **tx).await?;",
                "insert.build().execute(self.db.pool()).await?;",
            ),
        ] {
            let bad = history::SOURCE.replacen(from, to, 1);
            assert!(
                std::panic::catch_unwind(|| extract_with_history(
                    ADAPTER, &bad
                ))
                .is_err(),
                "{from}"
            );
        }
    }

    #[test]
    fn both_slot_writes_require_the_physical_column_guard() {
        let guard =
            "!self.property_value_mode.has_legacy_column(field_num)?";
        let offsets: Vec<_> =
            ADAPTER.match_indices(guard).map(|(at, _)| at).collect();
        assert_eq!(offsets.len(), 2);
        for at in offsets {
            let mut source = ADAPTER.to_owned();
            source.replace_range(at..at + guard.len(), "false");
            assert!(std::panic::catch_unwind(|| extract(&source)).is_err());
        }
    }

    #[test]
    fn unknown_syntax_and_unsafe_executors_are_rejected() {
        extract(ADAPTER);
        for (from, to) in [
            ("AND record_version = ?", "OR record_version = ?"),
            ("AND record_version = ?", "AND record_version = ? LIMIT 1"),
            ("AND record_version = ?", ""),
            (
                ".bind(previous_version.get())",
                ".bind(record.record_version().get())",
            ),
            (
                "AND property_id = ?\n            FOR UPDATE",
                "AND property_id = ?",
            ),
            ("update.rows_affected() != 1", "update.rows_affected() > 1"),
            (
                ".bind(previous_version.get())\n        .execute(&mut **transaction)",
                ".bind(previous_version.get()).execute(self.db.pool())",
            ),
            (
                "self.archive_locked_row(transaction, locked, fields).await?;",
                "self.archive_locked_row(transaction, locked, fields).await;",
            ),
            (
                "transaction.commit().await?;\n        Ok(next_version)",
                "transaction.commit().await; Ok(next_version)",
            ),
        ] {
            let bad = mutate(from, to);
            assert!(
                std::panic::catch_unwind(|| extract(&bad)).is_err(),
                "{to}"
            );
        }
    }
}
