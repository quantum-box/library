//! Which scope Library sends to tachyon for an organization, verified with
//! Verus (`scripts/verus/verify.py`). library-api calls these functions.
//!
//! On 2026-11-18 repository creation in bernard-square, an organization
//! adopted from another platform, failed with 403: every scope Library built
//! claimed Library's platform, and tachyon-api rejects an `x-platform-id`
//! other than the operator's own. The rules below were reviewed with the
//! product owner on 2026-11-19 (library-org-platform-authority design).
//!
//! | recorded home platform | scope                                  |
//! |------------------------|----------------------------------------|
//! | none                   | none can be built from the organization |
//! | Library's platform     | names Library's platform               |
//! | any other platform     | names no platform                      |
//!
//! Creating a repository is authorized only when the request's tenant is the
//! destination organization, and an existing owner grant is reused only for
//! a user creating the repository for themselves.
//!
//! [`caller_route`] decides whose credential asks tachyon what a caller may
//! do. A token an external client holds (MCP, CLI) is never sent to
//! tachyon's APIs. One granted companies at consent is exchanged for a
//! per-call token of the company being acted in (tachyon ADR-0166), and is
//! refused in every other company.
use vstd::prelude::*;

verus! {

pub fn same_bytes(left: &[u8], right: &[u8]) -> (same: bool)
    ensures
        same == (left@ == right@),
{
    if left.len() != right.len() {
        return false;
    }
    let mut i = 0;
    while i < left.len()
        invariant
            left.len() == right.len(),
            0 <= i <= left.len(),
            forall|j: int| 0 <= j < i ==> #[trigger] left[j] == right[j],
        decreases left.len() - i,
    {
        if left[i] != right[i] {
            return false;
        }
        i += 1;
    }
    assert(left@ =~= right@);
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScopePlatform {
    /// The scope names Library's platform.
    Library,
    /// The scope names no platform; tachyon-api resolves it from the
    /// operator alone.
    Other,
    /// No scope can be built from the organization.
    Unrecorded,
}

pub open spec fn scope_platform_spec(
    recorded: bool,
    home: Seq<u8>,
    library: Seq<u8>,
) -> ScopePlatform {
    if !recorded {
        ScopePlatform::Unrecorded
    } else if home == library {
        ScopePlatform::Library
    } else {
        ScopePlatform::Other
    }
}

/// Where an organization's scope sits. `home` is read only when `recorded`.
pub fn scope_platform(recorded: bool, home: &[u8], library: &[u8]) -> (placed: ScopePlatform)
    ensures
        placed == scope_platform_spec(recorded, home@, library@),
        // A scope claims Library's platform exactly when the organization is
        // recorded on it.
        (placed == ScopePlatform::Library) == (recorded && home@ == library@),
        // An unrecorded organization never yields a scope.
        !recorded ==> placed == ScopePlatform::Unrecorded,
{
    if !recorded {
        return ScopePlatform::Unrecorded;
    }
    if same_bytes(home, library) {
        ScopePlatform::Library
    } else {
        ScopePlatform::Other
    }
}

/// A repository is created only in the organization the request's tenant
/// names.
pub fn creation_tenant_matches(request_tenant: &[u8], destination: &[u8]) -> (allowed: bool)
    ensures
        allowed == (request_tenant@ == destination@),
{
    same_bytes(request_tenant, destination)
}

/// An existing owner grant may stand in for a new one only when a user
/// creates the repository for themselves.
pub fn may_reuse_owner_access(
    executor_is_user: bool,
    executor_id: &[u8],
    grantee_id: &[u8],
) -> (reuse: bool)
    ensures
        reuse == (executor_is_user && executor_id@ == grantee_id@),
{
    executor_is_user && same_bytes(executor_id, grantee_id)
}

/// Whose credential asks tachyon-api what the caller may do in a company.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallerRoute {
    /// The caller's own credential, forwarded.
    Caller,
    /// A per-call token exchanged for the company being acted in.
    Exchange,
    /// Library's service credential, asking about the verified user: a
    /// connection made before companies were chosen at consent.
    Service,
    /// Nobody asks: the user did not choose this company for the client.
    Refuse,
}

/// `company` is one of `granted`.
pub open spec fn listed(granted: Seq<Vec<u8>>, company: Seq<u8>) -> bool {
    exists|i: int| 0 <= i < granted.len() && #[trigger] granted[i]@ == company
}

pub fn is_listed(granted: &[Vec<u8>], company: &[u8]) -> (found: bool)
    ensures
        found == listed(granted@, company@),
{
    let mut i = 0;
    while i < granted.len()
        invariant
            0 <= i <= granted.len(),
            forall|j: int| 0 <= j < i ==> #[trigger] granted[j]@ != company@,
        decreases granted.len() - i,
    {
        if same_bytes(&granted[i], company) {
            assert(granted@[i as int]@ == company@);
            return true;
        }
        i += 1;
    }
    false
}

/// The company a request acts in is one the token was granted.
pub open spec fn acts_in_granted(granted: Seq<Vec<u8>>, company: Option<Vec<u8>>) -> bool {
    company is Some && listed(granted, company->0@)
}

/// | credential                 | companies granted | company acted in | route    |
/// |----------------------------|-------------------|------------------|----------|
/// | not a user's Library token | any               | any              | Caller   |
/// | a user's Library token     | none              | any              | Service  |
/// | a user's Library token     | some              | granted          | Exchange |
/// | a user's Library token     | some              | other, or none   | Refuse   |
///
/// `resource_bound`: the token is addressed to Library, not to its client,
/// so tachyon-api rejects it by design.
pub fn caller_route(
    is_user: bool,
    resource_bound: bool,
    granted: &[Vec<u8>],
    company: &Option<Vec<u8>>,
) -> (route: CallerRoute)
    ensures
        // A token addressed to Library is never forwarded for its user, and
        // nothing else is ever exchanged or answered by the service.
        (route == CallerRoute::Caller) == !(is_user && resource_bound),
        (route == CallerRoute::Exchange) == (is_user && resource_bound && acts_in_granted(
            granted@,
            *company,
        )),
        // The service answers only for a token that was granted no company,
        // so a chosen company can never be widened by falling back to it.
        (route == CallerRoute::Service) == (is_user && resource_bound && granted.len() == 0),
        (route == CallerRoute::Refuse) == (is_user && resource_bound && granted.len() > 0
            && !acts_in_granted(granted@, *company)),
{
    if !is_user || !resource_bound {
        return CallerRoute::Caller;
    }
    if granted.is_empty() {
        return CallerRoute::Service;
    }
    match company {
        Some(company) => if is_listed(granted, company) {
            CallerRoute::Exchange
        } else {
            CallerRoute::Refuse
        },
        None => CallerRoute::Refuse,
    }
}

/// A company the token was not granted is refused, whatever else holds:
/// adding other companies to the grant does not open it.
pub proof fn lemma_only_a_granted_company_is_exchanged(
    granted: Seq<Vec<u8>>,
    more: Seq<Vec<u8>>,
    company: Seq<u8>,
)
    requires
        !listed(granted, company),
        !listed(more, company),
    ensures
        !listed(granted + more, company),
{
    assert forall|i: int| 0 <= i < (granted + more).len() implies #[trigger] (granted + more)[i]@
        != company by {
        if i < granted.len() {
            assert((granted + more)[i] == granted[i]);
        } else {
            assert((granted + more)[i] == more[i - granted.len()]);
        }
    }
}

/// Whether an exchanged token may be used again: more than `margin` seconds
/// of its life remain.
pub fn exchange_reusable(now: i64, expires_at: i64, margin: u32) -> (reusable: bool)
    ensures
        reusable == ((now as int + margin as int) < expires_at as int),
        reusable ==> now < expires_at,
{
    (now as i128) + (margin as i128) < expires_at as i128
}

} // verus!

#[cfg(test)]
mod tests {
    use super::*;

    /// The production decision against the rule written independently, for
    /// every combination of up to three granted companies out of four.
    #[test]
    fn caller_route_agrees_with_the_rule_on_every_small_input() {
        let ids: [&[u8]; 4] = [b"tn_a", b"tn_ab", b"tn_b", b""];
        let mut grants: Vec<Vec<Vec<u8>>> = vec![vec![]];
        let mut frontier = grants.clone();
        for _ in 0..3 {
            frontier = frontier
                .iter()
                .flat_map(|grant| {
                    ids.iter().map(move |id| {
                        let mut longer = grant.clone();
                        longer.push(id.to_vec());
                        longer
                    })
                })
                .collect();
            grants.extend(frontier.iter().cloned());
        }
        let companies = ids
            .iter()
            .map(|id| Some(id.to_vec()))
            .chain([None])
            .collect::<Vec<_>>();
        let mut seen = 0;
        for is_user in [true, false] {
            for bound in [true, false] {
                for granted in &grants {
                    for company in &companies {
                        let chosen = company
                            .as_ref()
                            .is_some_and(|c| granted.contains(c));
                        let expected = match (is_user && bound, granted) {
                            (false, _) => CallerRoute::Caller,
                            (true, g) if g.is_empty() => {
                                CallerRoute::Service
                            }
                            (true, _) if chosen => CallerRoute::Exchange,
                            (true, _) => CallerRoute::Refuse,
                        };
                        assert_eq!(
                            caller_route(is_user, bound, granted, company),
                            expected,
                            "{is_user} {bound} {granted:?} {company:?}"
                        );
                        seen += 1;
                    }
                }
            }
        }
        assert_eq!(seen, 2 * 2 * 85 * 5);
    }

    #[test]
    fn an_exchanged_token_is_not_reused_near_its_expiry() {
        assert!(exchange_reusable(100, 131, 30));
        assert!(!exchange_reusable(100, 130, 30));
        assert!(!exchange_reusable(100, 99, 0));
        assert!(!exchange_reusable(i64::MAX, i64::MAX, 30));
        assert!(exchange_reusable(i64::MIN, i64::MAX, u32::MAX));
    }
}
