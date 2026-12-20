use super::*;
use crate::domain::{Repo, RepoId};
use database_manager::domain::FormulaExpr;
use serde_json::json;
use std::sync::Arc;
use value_object::TenantId;

fn hiring() -> Proposal {
    let field = |id: &str| json!({"op":"property", "id":id});
    let months = |id: &str, n: &str| json!({"op":"multiply","left":field(id),"right":{"op":"literal","value":n}});
    let add = |left, right| json!({"op":"add","left":left,"right":right});
    serde_json::from_value(json!({
        "model":"hiring","base":0,"title":"FY hiring","reason":"Budget and staffing target",
        "effectiveOn":"2027-04-01",
        "policy":{
            "name":"採用計画",
            "inputs":[
                {"key":"apr","kind":"variable","label":"4月","minimum":"0","integer":true},
                {"key":"jun","kind":"variable","label":"6月","minimum":"0","integer":true},
                {"key":"oct","kind":"variable","label":"10月","minimum":"0","integer":true},
                {"key":"salary","kind":"constant","label":"月額"}
            ],
            "formulas":[
                {"key":"cost","label":"費用","expression":{"op":"multiply","left":field("months"),"right":field("salary")}},
                {"key":"hired","label":"人数","expression":add(add(field("apr"),field("jun")),field("oct"))},
                {"key":"months","label":"人月","expression":add(add(months("apr","12"),months("jun","10")),months("oct","6"))}
            ],
            "constraints":[
                {"metric":"cost","label":"予算","operator":"lte","limit":"60000000"},
                {"metric":"hired","label":"目標","operator":"gte","limit":"12"}
            ]
        },
        "values":{"apr":"0","jun":"0","oct":"0","salary":"500000"}
    })).unwrap()
}

fn hires(apr: &str, jun: &str, oct: &str) -> Values {
    [("apr", apr), ("jun", jun), ("oct", oct)]
        .into_iter()
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect()
}

fn snapshot() -> Snapshot {
    let input = hiring();
    Snapshot::new(input.policy.unwrap(), input.values, vec![]).unwrap()
}

#[test]
fn same_budget_four_alternatives_then_a_policy_change() {
    let initial = snapshot();
    let mut stricter = initial.clone();
    stricter.policy.constraints.push(Constraint {
        label: "April".into(),
        metric: "apr".into(),
        operator: Operator::Gte,
        limit: "8".into(),
    });
    for (changes, cost, expected, after) in [
        (hires("12", "0", "0"), "72000000", [false, true], false),
        (hires("10", "0", "0"), "60000000", [true, false], false),
        (hires("0", "12", "0"), "60000000", [true, true], false),
        (hires("8", "0", "4"), "60000000", [true, true], true),
    ] {
        let plan = initial.clone().branch(changes.clone()).unwrap();
        assert_eq!(plan.result.values["cost"], cost);
        assert_eq!(
            plan.result
                .findings
                .iter()
                .map(|f| f.passed)
                .collect::<Vec<_>>(),
            expected
        );
        assert_eq!(plan.result.passed, expected.iter().all(|&v| v));
        assert_eq!(
            stricter.clone().branch(changes).unwrap().result.passed,
            after
        );
        assert_eq!(plan.result.dependencies["cost"].len(), 2);
    }
    assert_eq!(initial.inputs["apr"], "0");
    assert_eq!(initial.policy.constraints.len(), 2);
}

#[test]
fn bad_values_or_invalid_graphs_cannot_skip_checks() {
    let base = snapshot();
    for (key, value) in [
        ("salary", "0"),
        ("other", "1"),
        ("cost", "12"),
        ("apr", "-1"),
        ("apr", "1.2"),
        ("apr", "1e3"),
        ("apr", "NaN"),
        ("apr", "99999999999999999"),
    ] {
        assert!(base
            .clone()
            .branch(Values::from([(key.into(), value.into())]))
            .is_err());
    }
    let mut policy = base.policy.clone();
    for id in ["cost", "unknown"] {
        policy.formulas[0].expression =
            FormulaExpr::Property { id: id.into() };
        assert!(evaluate(&policy, &base.inputs).is_err());
    }
    let mut plan = base.branch(hires("8", "0", "4")).unwrap();
    plan.policy.formulas.push(Calculation {
        key: "broken".into(),
        label: "Broken".into(),
        unit: String::new(),
        expression: serde_json::from_value(
            json!({"op":"divide","left":{"op":"literal","value":"1"},
            "right":{"op":"literal","value":"0"}}),
        )
        .unwrap(),
    });
    assert!(plan.recheck().is_err());
    let (result, checks) = evaluate(&plan.policy, &plan.inputs).unwrap();
    assert!(result.errors.contains_key("broken"));
    assert!(!result.passed && !verified_scenario::passes(&checks));
    assert!(result.findings.iter().all(|f| f.passed));
}

#[test]
fn decimal_comparison_is_exact_at_both_boundaries() {
    let mut base = snapshot();
    base.policy.constraints = vec![Constraint {
        label: "Exact".into(),
        metric: "salary".into(),
        operator: Operator::Eq,
        limit: "-0.000000000001".into(),
    }];
    for (actual, passed) in [
        ("-0.000000000001", true),
        ("0", false),
        ("0.000000000001", false),
    ] {
        base.inputs.insert("salary".into(), actual.into());
        assert_eq!(
            evaluate(&base.policy, &base.inputs).unwrap().0.passed,
            passed
        );
    }
    let max = "9999999999999999.999999999999";
    base.policy.constraints[0].limit = max.into();
    base.inputs.insert("salary".into(), max.into());
    assert!(evaluate(&base.policy, &base.inputs).unwrap().0.passed);
}

#[test]
fn evidence_and_source_values_remain_pinned_even_after_edits() {
    let mut req = hiring();
    let mut policy = req.policy.take().unwrap();
    policy.inputs[3].source = Some(Source {
        data_id: "record".into(),
        property_id: "amount".into(),
    });
    policy.inputs[3].kind = InputKind::Source;
    let mut record = Evidence {
        id: "record".into(),
        database_id: "db".into(),
        title: "Offer".into(),
        record_version: "6".into(),
        markdown: "Old text".into(),
        fields: vec![],
        relations: vec![],
        numbers: Values::from([("amount".into(), "500000".into())]),
        labels: Values::new(),
        units: Values::new(),
    };
    assert!(Snapshot::new(
        policy.clone(),
        req.values.clone(),
        vec![record.clone()]
    )
    .is_err());
    req.values.remove("salary");
    let mut quantity = record.clone();
    quantity.units.insert("amount".into(), "kg".into());
    let mut mismatched = policy.clone();
    mismatched.inputs[3].unit = "g".to_owned();
    assert!(Snapshot::new(
        mismatched,
        req.values.clone(),
        vec![quantity.clone()]
    )
    .is_err());
    let pinned =
        Snapshot::new(policy.clone(), req.values.clone(), vec![quantity])
            .unwrap();
    assert_eq!(pinned.policy.inputs[3].unit, "kg");
    assert!(
        Snapshot::new(policy.clone(), req.values.clone(), vec![]).is_err()
    );
    let base =
        Snapshot::new(policy, req.values, vec![record.clone()]).unwrap();
    record.numbers.clear();
    let plan = base.branch(hires("8", "0", "4")).unwrap();
    assert_eq!(plan.records[0].record_version, "6");
    assert_eq!(plan.inputs["salary"], "500000");
    assert_eq!(plan.result.values["cost"], "60000000");
    assert!(plan
        .branch(Values::from([("salary".into(), "1".into())]))
        .is_err());
}

fn scope() -> Scope {
    let repo = Repo::new(
        &RepoId::default(),
        &TenantId::default(),
        &"example".parse().unwrap(),
        &"Plan".parse().unwrap(),
        &"plans".parse().unwrap(),
        false,
        None,
        vec![],
        vec![],
    );
    Scope {
        repo,
        actor: "user1".into(),
        user: true,
    }
}

fn decision(id: &str) -> Review {
    Review {
        id: id.to_string(),
        approve: true,
        note: "Reviewed cost, staffing and effective date".into(),
    }
}

#[tokio::test]
#[ignore = "dedicated empty MySQL database in SCENARIO_TEST_DATABASE_URL"]
async fn mysql_competing_approvals_preserve_history() -> anyhow::Result<()>
{
    let url = std::env::var("SCENARIO_TEST_DATABASE_URL")?;
    let pool = Arc::new(sqlx::MySqlPool::connect(&url).await?);
    // Deliberately no DROP/TRUNCATE: require an isolated test schema.
    sqlx::query("CREATE TABLE repos(id VARCHAR(29) PRIMARY KEY,org_id VARCHAR(64) NOT NULL)")
        .execute(pool.as_ref()).await?;
    sqlx::raw_sql(include_str!(
        "../../migrations/20261213010000_repository_scenarios.up.sql"
    ))
    .execute(pool.as_ref())
    .await?;
    sqlx::raw_sql(include_str!(
        "../../migrations/20261220140000_scenario_branches.up.sql"
    ))
    .execute(pool.as_ref())
    .await?;
    let store = Store::new(
        pool.clone(),
        Arc::new(database_manager::factory_client(url).await?),
    );
    let editor = scope();
    let mut agent = editor.clone();
    agent.actor = "agent".into();
    agent.user = false;
    sqlx::query("INSERT INTO repos (id,org_id) VALUES (?,?)")
        .bind(editor.id())
        .bind(editor.tenant())
        .execute(pool.as_ref())
        .await?;
    assert!(store.propose(&agent, hiring()).await.is_err());
    let initial = store.propose(&editor, hiring()).await?;
    let id = &initial.summary.id;
    assert_eq!(initial.summary.model, "hiring");
    let history = store.list(&editor, History::default()).await?;
    assert_eq!(history.items.len(), 1);
    assert_eq!(history.items[0].model, initial.summary.model);
    // A differently cased key must not find another model's history.
    let other = store
        .list(
            &editor,
            History {
                model: Some("Hiring".into()),
                ..Default::default()
            },
        )
        .await?;
    assert!(other.items.is_empty());
    assert!(store.get(&scope(), id).await.is_err());
    assert!(store.review(&agent, decision(id)).await.is_err());
    let v1 = store.review(&editor, decision(id)).await?;
    assert_eq!(v1.summary.version, Some(1));
    assert!(!v1.summary.passed);
    assert!(store.review(&editor, decision(id)).await.is_err());
    let plan = |values| Proposal {
        policy: None,
        base: 1,
        values,
        effective_on: "2027-06-01".parse().unwrap(),
        ..hiring()
    };
    let bad = store.propose(&agent, plan(hires("12", "0", "0"))).await?;
    assert!(store
        .review(&editor, decision(&bad.summary.id))
        .await
        .is_err());
    let rejected = store
        .review(
            &editor,
            Review {
                approve: false,
                ..decision(&bad.summary.id)
            },
        )
        .await?;
    assert_eq!(rejected.summary.version, None);
    assert!(rejected.summary.reviewed_at.is_some());
    let a = store.propose(&agent, plan(hires("8", "0", "4"))).await?;
    let b = store.propose(&agent, plan(hires("0", "12", "0"))).await?;
    assert!(store
        .list_branches(&editor, &a.summary.id, BranchPage::default())
        .await
        .is_err());
    let (x, y) = tokio::join!(
        store.review(&editor, decision(&a.summary.id)),
        store.review(&editor, decision(&b.summary.id))
    );
    assert_ne!(x.is_ok(), y.is_ok(), "{x:?}, {y:?}");
    let winner = x.or(y)?;
    assert_eq!(winner.summary.version, Some(2));
    assert_eq!(winner.summary.created_by, "agent");
    assert_eq!(winner.summary.reviewed_by.as_deref(), Some("user1"));
    let unchosen = if winner.summary.id == a.summary.id {
        &b
    } else {
        &a
    };
    check_scenario_branches(
        &store, &editor, id, &winner, &rejected, unchosen,
    )
    .await?;
    assert!(store
        .propose(&editor, plan(hires("8", "0", "4")))
        .await
        .is_err());
    assert_eq!(store.get(&editor, id).await?.snapshot, v1.snapshot);
    let at = |date: &str, known_at| History {
        model: Some("hiring".into()),
        as_of: Some(date.parse().unwrap()),
        known_at,
        ..Default::default()
    };
    for (date, cutoff, expected) in [
        ("2027-03-31", None, None),
        ("2027-05-31", None, Some(1)),
        ("2027-06-01", None, Some(2)),
        ("2027-06-01", v1.summary.reviewed_at, Some(1)),
    ] {
        let row = store.list(&editor, at(date, cutoff)).await?;
        assert_eq!(row.items.first().and_then(|s| s.version), expected);
    }
    Ok(())
}

async fn check_scenario_branches(
    store: &Store,
    editor: &Scope,
    policy_id: &str,
    winner: &Scenario,
    rejected: &Scenario,
    unchosen: &Scenario,
) -> anyhow::Result<()> {
    let origin = &rejected.summary.id;
    let draft =
        |parent_id: Option<String>, fork_version| NewScenarioBranch {
            title: "April cohort".into(),
            parent_id,
            fork_version,
            values: hires("9.0", "0", "3"),
        };
    let before = store.list(editor, History::default()).await?;
    let other = scope();
    for (target, id) in [
        (&other, origin.as_str()),
        (editor, winner.summary.id.as_str()),
        (editor, policy_id),
    ] {
        assert!(store
            .list_branches(target, id, BranchPage::default())
            .await
            .is_err());
        assert!(store
            .create_branch(target, id, draft(None, 2))
            .await
            .is_err());
    }
    for invalid in [0, 3] {
        assert!(store
            .create_branch(editor, origin, draft(None, invalid))
            .await
            .is_err());
    }
    for bad in [
        hires("0.5", "0", "3"),
        [("apr".into(), "1".into())].into(),
        [
            ("apr".into(), "1".into()),
            ("jun".into(), "1".into()),
            ("salary".into(), "1".into()),
        ]
        .into(),
    ] {
        assert!(store
            .create_branch(
                editor,
                origin,
                NewScenarioBranch {
                    values: bad,
                    ..draft(None, 2)
                }
            )
            .await
            .is_err());
    }
    // Over budget, but safe to explore. Canonicalize the chosen variables
    // without ever adding constants or accepting this as an approved plan.
    let fork = store.create_branch(editor, origin, draft(None, 2)).await?;
    assert_eq!(fork.variables["apr"].value, "9");
    assert!(!fork.variables.contains_key("salary"));
    assert_eq!(fork.created_by, editor.actor);
    let below = |version| draft(Some(fork.id.clone()), version);
    assert!(store.create_branch(editor, origin, below(1)).await.is_err());
    assert!(store
        .create_branch(editor, &unchosen.summary.id, below(2))
        .await
        .is_err());
    store
        .create_branch(editor, &unchosen.summary.id, draft(None, 1))
        .await?;
    let child = store
        .create_branch(
            editor,
            origin,
            NewScenarioBranch {
                values: hires("8", "0", "4"),
                ..below(2)
            },
        )
        .await?;
    store.create_branch(editor, origin, draft(None, 1)).await?;
    let page = store
        .list_branches(
            editor,
            origin,
            BranchPage {
                after: Some(fork.sequence_id),
            },
        )
        .await?;
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].id, child.id);
    assert_eq!(page.items[0].parent_id.as_ref(), Some(&fork.id));
    assert!(page.items[1].parent_id.is_none());
    assert!(page.next.is_none());
    assert!(store.review(editor, decision(&fork.id)).await.is_err());
    assert_eq!(
        store.get(editor, origin).await?.snapshot,
        rejected.snapshot
    );
    assert_eq!(
        serde_json::to_value(
            store.list(editor, History::default()).await?
        )?,
        serde_json::to_value(before)?
    );

    // A real policy change must neither overwrite the tree nor change the
    // inputs that were chosen on it. Both the old and new versions remain
    // available to the same simulation endpoint.
    let mut change = Proposal {
        base: 2,
        effective_on: "2027-07-01".parse().unwrap(),
        ..hiring()
    };
    change
        .policy
        .as_mut()
        .unwrap()
        .constraints
        .push(Constraint {
            label: "Staffed in April".into(),
            metric: "apr".into(),
            operator: Operator::Gte,
            limit: "8".into(),
        });
    let amendment = store.propose(editor, change).await?;
    let updated = store
        .review(editor, decision(&amendment.summary.id))
        .await?;
    assert_eq!(updated.summary.version, Some(3));
    let history = store
        .list_branches(editor, origin, BranchPage::default())
        .await?;
    assert_eq!(history.items.len(), 3);
    assert_eq!(history.items[1].id, child.id);
    let missed = store
        .list_branches(editor, &unchosen.summary.id, BranchPage::default())
        .await?;
    assert_eq!(missed.items.len(), 1);
    let next = store
        .create_branch(
            editor,
            origin,
            NewScenarioBranch {
                parent_id: Some(child.id),
                values: hires("0", "12", "0"),
                ..draft(None, 3)
            },
        )
        .await?;
    for version in [2, 3] {
        let result = store
            .simulate(
                editor,
                Simulation {
                    model: "hiring".into(),
                    base: version,
                    values: next
                        .variables
                        .iter()
                        .map(|(key, choice)| {
                            (key.clone(), choice.value.clone())
                        })
                        .collect(),
                },
            )
            .await?;
        assert_eq!(result.values["cost"], "60000000");
        assert_eq!(result.passed, version == 2);
    }
    assert_eq!(
        store.get(editor, &winner.summary.id).await?.snapshot,
        winner.snapshot
    );
    Ok(())
}
