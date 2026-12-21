//! The dependent-fields query has parentheses and two IN subqueries.
//! Parse the complete expression with AND binding more tightly than OR.
//! The only quoted tokens we accept are the four exact tag literals.
use super::{Queries, check_block, method, tokens};
use syn::visit_mut::VisitMut;
use syn::{Block, Stmt, parse_quote};

const SOURCE: &str = include_str!(
    "../../../src/interface_adapter/gateway/property_repository.rs"
);

pub(super) fn capture(queries: &mut Queries) {
    let file = syn::parse_file(SOURCE).unwrap();
    let body =
        method(&file, "PropertyRepositoryImpl", "clear_removed_values");
    let candidates = body.stmts.windows(2).filter(|pair| matches!(
        &pair[0], Stmt::Local(local) if tokens(&local.pat) == "dependents"
    )).collect::<Vec<_>>();
    assert_eq!(candidates.len(), 1);
    let mut fragment = Block {
        brace_token: Default::default(),
        stmts: candidates[0].to_vec(),
    };
    queries.visit_block_mut(&mut fragment);
    check_block(
        &fragment,
        parse_quote!({
            let dependents = sqlx::query_as::<_, FieldRow>("dependents")
                .fetch_all(&mut **transaction)
                .await?
                .into_iter()
                .map(|row| row.definition(self.definition_mode))
                .collect::<errors::Result<Vec<_>>>()?;
            PropertySchema::validate_removal(
                tenant_id,
                database_id,
                &ids,
                &dependents,
            )?;
        }),
    );
}

struct Parser<'a> {
    tokens: std::iter::Peekable<std::str::SplitAsciiWhitespace<'a>>,
    args: std::vec::IntoIter<&'a str>,
}

pub(super) fn lower(sql: &str, args: Vec<&str>) -> String {
    let sql = sql.replace('(', " ( ").replace(')', " ) ");
    let mut p = Parser {
        tokens: sql.split_ascii_whitespace().peekable(),
        args: args.into_iter(),
    };
    p.expect("SELECT * FROM fields WHERE");
    let result = p.disjunction();
    assert_eq!(p.tokens.next(), None, "unexpected SQL suffix");
    assert_eq!(p.args.next(), None, "extra SQLx bind");
    result
}

impl Parser<'_> {
    fn expect(&mut self, text: &str) {
        for word in text.split_ascii_whitespace() {
            assert_eq!(self.tokens.next(), Some(word), "expected {text}");
        }
    }

    fn param(&mut self) -> &'static str {
        self.expect("= ?");
        match self.args.next() {
            Some("tenant") => ".tenant",
            Some("database") => ".database",
            other => panic!("unexpected scope binding: {other:?}"),
        }
    }

    fn endpoint(&mut self) -> &'static str {
        match self.tokens.next() {
            Some("object_id") => ".source",
            Some("target_object_id") => ".target",
            other => panic!("unexpected endpoint: {other:?}"),
        }
    }

    fn disjunction(&mut self) -> String {
        let mut out = self.conjunction();
        while self.tokens.next_if_eq(&"OR").is_some() {
            out = format!("(.either {out} {})", self.conjunction());
        }
        out
    }

    fn conjunction(&mut self) -> String {
        let mut out = self.atom();
        while self.tokens.next_if_eq(&"AND").is_some() {
            out = format!("(.both {out} {})", self.atom());
        }
        out
    }

    fn atom(&mut self) -> String {
        match self.tokens.next().expect("missing predicate") {
            "(" => {
                let inner = self.disjunction();
                self.expect(")");
                inner
            }
            "tenant_id" => format!("(.tenant {})", self.param()),
            "object_id" if self.tokens.next_if_eq(&"IN").is_some() => {
                self.expect("( SELECT");
                let project = self.endpoint();
                self.expect("FROM relationships WHERE tenant_id");
                let tenant = self.param();
                self.expect("AND");
                let filter = self.endpoint();
                let db = self.param();
                let inverse = self.tokens.next_if_eq(&"AND").is_some();
                if inverse {
                    self.expect("inverse_field_id IS NOT NULL");
                }
                self.expect(")");
                format!(
                    "(.member {project} {tenant} {filter} {db} {inverse})"
                )
            }
            "object_id" => format!("(.database {})", self.param()),
            column @ ("datatype" | "type_key") => {
                self.expect("=");
                match (column, self.tokens.next()) {
                    ("datatype", Some("'FORMULA'")) => "(.legacy .formula)",
                    ("datatype", Some("'ROLLUP'")) => "(.legacy .rollup)",
                    ("type_key", Some("'formula'")) => {
                        "(.canonical .formula)"
                    }
                    ("type_key", Some("'rollup'")) => {
                        "(.canonical .rollup)"
                    }
                    other => panic!("unsupported tag: {other:?}"),
                }
                .into()
            }
            other => panic!("unsupported atom: {other}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grouping_and_parameter_order_are_significant() {
        let sql = "SELECT * FROM fields WHERE tenant_id = ?
                   OR object_id = ? AND type_key = 'formula'";
        assert_eq!(
            lower(sql, vec!["database", "tenant"]),
            "(.either (.tenant .database) (.both (.database .tenant) (.canonical .formula)))"
        );
        let grouped = "SELECT * FROM fields WHERE (tenant_id = ?
                       OR object_id = ?) AND type_key = 'formula'";
        assert_eq!(
            lower(grouped, vec!["tenant", "database"]),
            "(.both (.either (.tenant .tenant) (.database .database)) (.canonical .formula))"
        );
    }

    #[test]
    fn reverse_lookup_checks_the_projected_endpoint_and_null_guard() {
        let sql = "SELECT * FROM fields WHERE object_id IN (
            SELECT target_object_id FROM relationships
            WHERE tenant_id = ? AND object_id = ? AND inverse_field_id IS NOT NULL)";
        assert_eq!(
            lower(sql, vec!["tenant", "database"]),
            "(.member .target .tenant .source .database true)"
        );
        for bad in
            [sql.replace("NOT NULL", "NULL"), format!("{sql} LIMIT 1")]
        {
            assert!(
                std::panic::catch_unwind(|| lower(
                    &bad,
                    vec!["tenant", "database"]
                ))
                .is_err()
            );
        }
    }
}
