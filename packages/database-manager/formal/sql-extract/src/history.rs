//! QueryBuilder emits one tuple per header, saved property or saved value.
//! Preserve the SQL columns and the push_bind arguments independently.
use super::{Queries, argument, check_block, column, method, tokens};
use syn::visit_mut::VisitMut;
use syn::{Block, Expr, Item, LitStr, parse_quote};

pub(super) const SOURCE: &str = include_str!(
    "../../../src/interface_adapter/gateway/record_history.rs"
);

// Only a hydrated archive row supplies the authoritative version here.
// Reject this expression in the live compare-and-swap.
fn history_argument(expr: &Expr) -> &'static str {
    let actual = tokens(expr);
    parameters! { actual,
        previous => [record.record_version().get()],
        count => [count],
        property => [p.id],
        propertyKey => [&p.key],
        displayName => [&p.label],
        typeKey => [p.type_ref.key.as_str(), v.type_ref.key.as_str()],
        typeVersion => [p.type_ref.version.get(), v.type_ref.version.get()],
        digest => [p.value.as_ref().map(|v| v.digest.as_slice()), v.digest.as_slice()],
        encoding => [v.encoding],
        payload => [&v.raw],
    }
    argument(expr)
}

#[derive(Debug)]
struct Insert {
    columns: Vec<String>,
    params: Vec<&'static str>,
}

impl Insert {
    fn lower(self) -> String {
        assert_eq!(self.columns.len(), self.params.len());
        let fields = self
            .columns
            .into_iter()
            .zip(self.params)
            .map(|(col, arg)| format!("(.{col}, .{arg})"))
            .collect::<Vec<_>>();
        format!("[{}]", fields.join(", "))
    }
}

#[derive(Default)]
struct Batches(Vec<Insert>);

impl VisitMut for Batches {
    fn visit_lit_str_mut(&mut self, literal: &mut LitStr) {
        let text = literal
            .value()
            .split_ascii_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if text == "ON DUPLICATE KEY UPDATE value_digest = value_digest" {
            *literal = parse_quote!("reuse");
            return;
        }
        let (table, names) = text
            .strip_prefix("INSERT INTO ")
            .and_then(|s| s.strip_suffix(')'))
            .and_then(|s| s.split_once(" ("))
            .expect("history insert");
        self.0.push(Insert {
            columns: names
                .split(", ")
                .map(|c| column(c).to_owned())
                .collect(),
            params: vec![],
        });
        *literal = LitStr::new(table, literal.span());
    }

    fn visit_expr_mut(&mut self, expr: &mut Expr) {
        if !matches!(expr, Expr::MethodCall(call) if call.method == "push_bind")
        {
            syn::visit_mut::visit_expr_mut(self, expr);
            return;
        }
        let insert =
            self.0.last_mut().expect("history INSERT before push_bind");
        assert!(insert.params.is_empty());
        let mut receiver: &Expr = expr;
        while let Expr::MethodCall(call) = receiver {
            assert!(
                call.method == "push_bind"
                    && call.args.len() == 1
                    && call.turbofish.is_none()
                    && call.attrs.is_empty()
            );
            insert.params.push(history_argument(&call.args[0]));
            receiver = &call.receiver;
        }
        assert_eq!(tokens(receiver), "row");
        insert.params.reverse();
        *expr = parse_quote!(row.push_bind("columns"));
    }
}

pub(super) fn capture(
    source: &str,
    queries: &mut Queries,
) -> [(&'static str, String); 3] {
    let file = syn::parse_file(source).unwrap();
    let checked = |name, expected| {
        let mut body = method(&file, "DataRepositoryImpl", name);
        Queries::default().visit_block_mut(&mut body);
        check_block(&body, expected);
    };
    checked(
        "archive_locked_row",
        parse_quote!({
            let canonical = self
                .load_locked_canonical_values(
                    tx,
                    &row.tenant_id,
                    &row.object_id,
                    &row.id,
                )
                .await?;
            let record = hydrate_data_row(
                row,
                fields,
                &canonical,
                self.property_value_mode,
                self.property_definition_mode,
            )?;
            self.archive_current(tx, &record, fields).await
        }),
    );
    checked(
        "archive_current",
        parse_quote!({
            self.archive_batch(tx, std::slice::from_ref(record), fields)
                .await
        }),
    );

    let mut batches = Batches::default();
    let mut batch = |name, expected| {
        let mut block = method(&file, "DataRepositoryImpl", name);
        batches.visit_block_mut(&mut block);
        Queries::default().visit_block_mut(&mut block);
        check_block(&block, expected);
    };
    batch(
        "archive_batch",
        parse_quote!({
            let mut properties = Vec::new();
            let mut headers = Vec::new();
            for record in records {
                let cells = self.archive_properties(record, fields)?;
                headers.push((record, cells.len() as u16));
                properties.extend(cells);
            }
            let mut insert = QueryBuilder::<MySql>::new("record_versions");
            insert.push_values(headers, |mut row, (record, count)| {
                row.push_bind("columns");
            });
            insert.build().execute(&mut **tx).await?;
            Self::archive_values(tx, &properties).await?;
            for chunk in properties.chunks(256) {
                let mut insert =
                    QueryBuilder::<MySql>::new("record_version_properties");
                insert.push_values(chunk, |mut row, p| {
                    let record = p.record;
                    row.push_bind("columns");
                });
                insert.build().execute(&mut **tx).await?;
            }
            Ok(())
        }),
    );
    batch(
        "archive_values",
        parse_quote!({
            let values = properties
                .iter()
                .filter_map(|p| p.value.as_ref().map(|v| (p.record, v)))
                .collect::<Vec<_>>();
            let mut remaining = values.as_slice();
            while !remaining.is_empty() {
                let mut size = 0;
                let mut count = 0;
                for (_, v) in remaining.iter().take(256) {
                    size += v.raw.len();
                    if size > 2 * 1024 * 1024 && count > 0 {
                        break;
                    }
                    count += 1;
                }
                let (chunk, rest) = remaining.split_at(count);
                let mut insert =
                    QueryBuilder::<MySql>::new("record_version_values");
                insert.push_values(chunk, |mut row, (record, v)| {
                    row.push_bind("columns");
                });
                insert.push("reuse");
                insert.build().execute(&mut **tx).await?;
                remaining = rest;
            }
            Ok(())
        }),
    );
    let [header, property, value]: [Insert; 3] =
        batches.0.try_into().expect("three history inserts");

    // The subsequent validation and decoding are separate from this SELECT.
    let mut loads = file.items.iter().filter_map(|item| match item {
        Item::Fn(f) if f.sig.ident == "archived_properties" => {
            Some(&f.block)
        }
        _ => None,
    });
    let load = loads.next().unwrap();
    assert!(loads.next().is_none());
    let mut read = Block {
        brace_token: Default::default(),
        stmts: vec![load.stmts[0].clone()],
    };
    queries.visit_block_mut(&mut read);
    check_block(
        &read,
        parse_quote!({
            let rows = sqlx::query_as::<_, ArchivedRow>("archivedRows")
                .fetch_all(&mut **tx)
                .await?;
        }),
    );
    [
        ("archiveHeader", header.lower()),
        ("archiveProperty", property.lower()),
        ("archiveValue", value.lower()),
    ]
}
