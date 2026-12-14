"""Regressions for ADR-0012. Only executable statements are mutated."""


def cases(source):
    for name, good, bad in [
        ("unknown_passes", "None => return false", "None => return true"),
        ("maximum_strict", "value <= check.limit", "value < check.limit"),
        ("minimum_reversed", "value >= check.limit", "value <= check.limit"),
        ("equality_ignored", "value == check.limit", "true"),
        ("empty_passes", "if checks.is_empty()", "if false"),
        ("ignores_violation", "if !satisfied(&checks[i])", "if false"),
        ("stale_base", " || head != base", ""),
        ("repeat_approval", "!pending || ", ""),
        ("automated_approval", "!user || ", ""),
        ("overflow", " || head == u64::MAX", ""),
        ("no_initial_policy", "base == 0 || ", ""),
        ("plan_bypasses_checks", " || !passes(checks)", ""),
        ("policy_never_allowed", "Change::Policy => {},", "Change::Policy => return None,"),
        ("no_progress", "Some(head + 1)", "Some(head)"),
    ]:
        yield name, source.replace(good, bad, 1)
