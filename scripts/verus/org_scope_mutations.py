"""Break the organization scope rules (2026-11-18 bernard-square 403)."""


def cases(source):
    # The outage: every organization claimed Library's platform.
    yield "every_organization_on_library", source.replace(
        "    if same_bytes(home, library) {\n        ScopePlatform::Library\n    } else {\n        ScopePlatform::Other\n    }",
        "    ScopePlatform::Library", 1)
    # The fallback the design removes: an unrecorded organization treated as
    # Library's.
    yield "unrecorded_falls_back_to_library", source.replace(
        "    if !recorded {\n        return ScopePlatform::Unrecorded;\n    }",
        "    if !recorded {\n        return ScopePlatform::Library;\n    }", 1)
    yield "platforms_swapped", source.replace(
        "        ScopePlatform::Library\n    } else {\n        ScopePlatform::Other\n    }",
        "        ScopePlatform::Other\n    } else {\n        ScopePlatform::Library\n    }", 1)
    yield "creation_in_any_tenant", source.replace(
        "    same_bytes(request_tenant, destination)\n",
        "    true\n", 1)
    yield "owner_access_reused_for_another_user", source.replace(
        "    executor_is_user && same_bytes(executor_id, grantee_id)",
        "    executor_is_user", 1)
    yield "owner_access_reused_for_service_accounts", source.replace(
        "    executor_is_user && same_bytes(executor_id, grantee_id)",
        "    same_bytes(executor_id, grantee_id)", 1)
    yield "prefix_counts_as_same_tenant", source.replace(
        "    if left.len() != right.len() {\n        return false;\n    }\n    let mut i = 0;",
        "    let mut i = 0;", 1)
    # Which credential asks about an external client's user.
    yield "library_token_forwarded_to_tachyon", source.replace(
        "    if !is_user || !resource_bound {\n        return CallerRoute::Caller;",
        "    if !is_user || !resource_bound || granted.is_empty() {\n        return CallerRoute::Caller;", 1)
    yield "service_answers_for_an_unchosen_company", source.replace(
        "            CallerRoute::Exchange\n        } else {\n            CallerRoute::Refuse",
        "            CallerRoute::Exchange\n        } else {\n            CallerRoute::Service", 1)
    yield "unchosen_company_is_exchanged", source.replace(
        "        Some(company) => if is_listed(granted, company) {",
        "        Some(company) => if true {", 1)
    yield "request_without_a_company_uses_the_service", source.replace(
        "        None => CallerRoute::Refuse,", "        None => CallerRoute::Service,", 1)
    yield "old_connections_are_cut_off", source.replace(
        "    if granted.is_empty() {\n        return CallerRoute::Service;",
        "    if granted.is_empty() {\n        return CallerRoute::Refuse;", 1)
    yield "only_the_first_company_is_granted", source.replace(
        "    while i < granted.len()\n", "    while i < granted.len() && i < 1\n", 1)
    yield "expired_token_reused", source.replace(
        "    (now as i128) + (margin as i128) < expires_at as i128",
        "    (now as i128) < (expires_at as i128) + (margin as i128)", 1)
