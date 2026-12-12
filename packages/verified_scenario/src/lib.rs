//! Production decision boundary. See ADR-0012 for the contract and trusted inputs.
use vstd::prelude::*;

verus! {

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comparison {
    Maximum,
    Minimum,
    Equal,
}

/// Values on both sides of the comparison have the same fixed-point scale.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Check {
    pub actual: Option<i128>,
    pub comparison: Comparison,
    pub limit: i128,
}

pub open spec fn holds(c: Check) -> bool {
    match c.actual {
        None => false,
        Some(value) => match c.comparison {
            Comparison::Maximum => value <= c.limit,
            Comparison::Minimum => value >= c.limit,
            Comparison::Equal => value == c.limit,
        },
    }
}

pub fn satisfied(check: &Check) -> (passed: bool)
    ensures passed == holds(*check),
{
    let value = match check.actual {
        Some(number) => number,
        None => return false,
    };
    match check.comparison {
        Comparison::Maximum => value <= check.limit,
        Comparison::Minimum => value >= check.limit,
        Comparison::Equal => value == check.limit,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Policy,
    Plan,
}

pub open spec fn valid_plan(checks: Seq<Check>) -> bool {
    checks.len() > 0 && forall|i: int| 0 <= i < checks.len() ==> holds(#[trigger] checks[i])
}

pub fn passes(checks: &[Check]) -> (passed: bool)
    ensures passed == valid_plan(checks@),
{
    if checks.is_empty() {
        return false;
    }
    let mut i = 0;
    while i < checks.len()
        invariant
            0 <= i <= checks.len(),
            checks.len() > 0,
            forall|j: int| 0 <= j < i ==> holds(#[trigger] checks[j]),
        decreases checks.len() - i,
    {
        if !satisfied(&checks[i]) {
            assert(!holds(checks[i as int]));
            return false;
        }
        i += 1;
    }
    true
}

/// The only path to advancing the locked model head. A policy revision
/// describes rules and a starting point, never an accepted plan.
pub fn next_version(
    head: u64,
    base: u64,
    pending: bool,
    user: bool,
    kind: Change,
    checks: &[Check],
) -> (next: Option<u64>)
    ensures
        next.is_some() == (
            pending && user && base == head && head < u64::MAX
            && (kind == Change::Policy || (base > 0 && valid_plan(checks@)))
        ),
        next.is_some() ==> next.unwrap() == head + 1,
{
    if !pending || !user || head != base || head == u64::MAX {
        return None;
    }
    match kind {
        Change::Policy => {},
        Change::Plan => {
            if base == 0 || !passes(checks) {
                return None;
            }
        },
    }
    Some(head + 1)
}

} // verus!
