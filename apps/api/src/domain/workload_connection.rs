//! A workload (a CI job, a backend) that reaches an organization's
//! repositories without an API key, through Tachyon workload identity
//! federation.
//!
//! Tachyon keeps the registration: a binding of `(app id, environment)`
//! to a service account, and the external issuer trusted for it. Library
//! names both the binding and its account with one generated name that
//! carries the role, the way an API key's account does, so listing needs
//! no storage of its own.

use std::collections::BTreeMap;

use async_graphql::Enum;

use super::ApiKeyRole;

/// Tachyon scopes a binding by environment. Library gives every
/// connection a binding of its own, so one fixed value is enough.
pub const WORKLOAD_CONNECTION_ENVIRONMENT: &str = "library";
pub const WORKLOAD_CONNECTION_AUDIENCE: &str =
    tachyon_sdk::workload_identity::DEFAULT_AUDIENCE;
pub const GITHUB_ACTIONS_ISSUER: &str =
    "https://token.actions.githubusercontent.com";
/// Followed by the account ID. Tokens a Worker asks for itself come from
/// here; the `/federated` issuer below it is for other integrations.
const CLOUDFLARE_ACCOUNT_ISSUER: &str =
    "https://oidc.cloudflare.com/accounts/";

const NAME_PREFIX: &str = "library-wif-";
/// Matches either form of GitHub's `sub`. Repositories created since
/// July 2026 have numeric ids in it, so the repository is pinned by the
/// `repository` claim, which reads the same for both.
const GITHUB_SUBJECT_PATTERN: &str = "repo:*";

/// Repository access of a connection, across the organization. Managing
/// repositories and their members stays with people and owner keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Enum)]
pub enum WorkloadConnectionRole {
    /// Read private repositories.
    Reader,
    /// Read private repositories and write their data.
    Writer,
}

impl WorkloadConnectionRole {
    pub fn policy_id(self) -> tachyon_sdk::auth::PolicyId {
        match self {
            Self::Reader => ApiKeyRole::Reader,
            Self::Writer => ApiKeyRole::Writer,
        }
        .policy_id()
    }

    fn segment(self) -> &'static str {
        match self {
            Self::Reader => "reader",
            Self::Writer => "writer",
        }
    }

    /// Name shared by a new connection's binding and service account.
    pub fn new_connection_name(self) -> String {
        format!(
            "{NAME_PREFIX}{}-{}",
            self.segment(),
            uuid::Uuid::new_v4().simple()
        )
    }

    /// `None` for a binding Library did not register.
    pub fn from_connection_name(name: &str) -> Option<Self> {
        let (segment, suffix) =
            name.strip_prefix(NAME_PREFIX)?.split_once('-')?;
        if suffix.len() != 32
            || !suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return None;
        }
        [Self::Reader, Self::Writer]
            .into_iter()
            .find(|role| role.segment() == segment)
    }
}

/// Which external OIDC tokens a connection accepts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkloadTrust {
    pub issuer: String,
    pub audience: String,
    pub subject_pattern: String,
    pub claim_conditions: BTreeMap<String, Vec<String>>,
}

impl WorkloadTrust {
    /// GitHub Actions jobs of one repository, on one branch when given.
    pub fn github(
        repository: &str,
        branch: Option<&str>,
    ) -> errors::Result<Self> {
        let repository = repository.trim();
        let valid_part = |part: &str| {
            !part.is_empty()
                && part.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || b"-_.".contains(&byte)
                })
        };
        let valid = repository.len() <= 200
            && repository.split_once('/').is_some_and(|(owner, name)| {
                valid_part(owner) && valid_part(name)
            });
        if !valid {
            return Err(errors::Error::bad_request(
                "GitHub repository must be in owner/name form",
            ));
        }
        let mut claim_conditions = BTreeMap::from([(
            "repository".to_string(),
            vec![repository.to_string()],
        )]);
        if let Some(branch) =
            branch.map(str::trim).filter(|branch| !branch.is_empty())
        {
            // Conditions compare literally, so a pattern would register
            // a connection no job can use.
            if branch.len() > 255
                || branch.contains(|c: char| {
                    c.is_whitespace() || c.is_control() || c == '*'
                })
            {
                return Err(errors::Error::bad_request(
                    "Branch must be one exact branch name",
                ));
            }
            let branch =
                branch.strip_prefix("refs/heads/").unwrap_or(branch);
            claim_conditions.insert(
                "ref".to_string(),
                vec![format!("refs/heads/{branch}")],
            );
        }
        Ok(Self {
            issuer: GITHUB_ACTIONS_ISSUER.to_string(),
            audience: WORKLOAD_CONNECTION_AUDIENCE.to_string(),
            subject_pattern: GITHUB_SUBJECT_PATTERN.to_string(),
            claim_conditions,
        })
    }

    /// The deployed version of one Cloudflare Worker, never its previews.
    ///
    /// Each ID may also be given as the claim that carries it, `iss` or
    /// `sub`, since a Worker can read those from its own token.
    pub fn cloudflare_worker(
        account_id: &str,
        worker_id: &str,
    ) -> errors::Result<Self> {
        let account_id = account_id.trim();
        let account_id = account_id
            .strip_prefix(CLOUDFLARE_ACCOUNT_ISSUER)
            .unwrap_or(account_id);
        if account_id.len() != 32
            || !account_id.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(errors::Error::bad_request(
                "Cloudflare account ID must be 32 hexadecimal characters",
            ));
        }
        let worker_id = worker_id.trim();
        let worker_id =
            worker_id.strip_prefix("worker:").unwrap_or(worker_id);
        // Tachyon reads `*` as a wildcard, and a `:` starts the part
        // that names a preview.
        if worker_id.is_empty()
            || worker_id.len() > 64
            || !worker_id.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || b"-_".contains(&byte)
            })
        {
            return Err(errors::Error::bad_request(
                "Worker ID must be the ID of one deployed Worker",
            ));
        }
        Ok(Self {
            issuer: format!(
                "{CLOUDFLARE_ACCOUNT_ISSUER}{}",
                account_id.to_ascii_lowercase()
            ),
            audience: WORKLOAD_CONNECTION_AUDIENCE.to_string(),
            subject_pattern: format!("worker:{worker_id}"),
            claim_conditions: BTreeMap::from([(
                "execution".to_string(),
                vec!["deployed".to_string()],
            )]),
        })
    }

    /// Any other OIDC issuer, by the subject it gives the workload.
    pub fn oidc(
        issuer: &str,
        subject_pattern: &str,
        audience: Option<&str>,
    ) -> errors::Result<Self> {
        let issuer = issuer.trim().trim_end_matches('/');
        let valid_issuer = issuer.len() <= 255
            && url::Url::parse(issuer).is_ok_and(|url| {
                url.scheme() == "https"
                    && url.username().is_empty()
                    && url.query().is_none()
                    && url.fragment().is_none()
            });
        if !valid_issuer {
            return Err(errors::Error::bad_request(
                "Issuer must be an https URL",
            ));
        }
        // GitHub signs for every repository there is; only the form
        // that pins one may trust it.
        if issuer.eq_ignore_ascii_case(GITHUB_ACTIONS_ISSUER) {
            return Err(errors::Error::bad_request(
                "Use the GitHub Actions form for GitHub's issuer",
            ));
        }
        let subject_pattern = subject_pattern.trim();
        if subject_pattern.is_empty()
            || subject_pattern.len() > 512
            || subject_pattern.starts_with('*')
        {
            return Err(errors::Error::bad_request(
                "Subject must be 1-512 characters and not start with *",
            ));
        }
        let audience = audience
            .map(str::trim)
            .filter(|audience| !audience.is_empty())
            .unwrap_or(WORKLOAD_CONNECTION_AUDIENCE);
        if audience.len() > 255 {
            return Err(errors::Error::bad_request(
                "Audience must be at most 255 characters",
            ));
        }
        Ok(Self {
            issuer: issuer.to_string(),
            audience: audience.to_string(),
            subject_pattern: subject_pattern.to_string(),
            claim_conditions: BTreeMap::new(),
        })
    }

    pub fn github_repository(&self) -> Option<&str> {
        self.github_claim("repository")
    }

    pub fn github_branch(&self) -> Option<&str> {
        self.github_claim("ref")?.strip_prefix("refs/heads/")
    }

    fn github_claim(&self, claim: &str) -> Option<&str> {
        if self.issuer != GITHUB_ACTIONS_ISSUER {
            return None;
        }
        self.claim_conditions
            .get(claim)?
            .first()
            .map(String::as_str)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connection_name_reads_back_as_its_role() {
        for role in [
            WorkloadConnectionRole::Reader,
            WorkloadConnectionRole::Writer,
        ] {
            let name = role.new_connection_name();
            assert_eq!(
                WorkloadConnectionRole::from_connection_name(&name),
                Some(role)
            );
            // Not mistaken for an API key's account, or the reverse.
            assert_eq!(
                super::super::ApiKeyServiceAccount::from_name(&name),
                None
            );
        }
        for other in [
            "app_01kshpeg8ppzemk6cypbws3q3j",
            "library-wif-owner-0123456789abcdef0123456789abcdef",
            "library-wif-reader-short",
            "library-api-key-reader-0123456789abcdef0123456789abcdef",
        ] {
            assert_eq!(
                WorkloadConnectionRole::from_connection_name(other),
                None,
                "{other}"
            );
        }
    }

    #[test]
    fn github_trust_pins_the_repository_and_branch_claims() {
        let trust = WorkloadTrust::github(" acme/publisher ", Some("main"))
            .unwrap();
        assert_eq!(trust.subject_pattern, "repo:*");
        assert_eq!(trust.github_repository(), Some("acme/publisher"));
        assert_eq!(trust.github_branch(), Some("main"));
        assert_eq!(trust.claim_conditions["ref"], ["refs/heads/main"]);

        let any = WorkloadTrust::github("acme/publisher", Some(" "));
        assert_eq!(any.unwrap().github_branch(), None);
    }

    #[test]
    fn github_trust_refuses_what_would_not_name_one_repository() {
        for repository in
            ["", "acme", "acme/", "/x", "acme/*", "a/b/c", "a b/c"]
        {
            assert!(
                WorkloadTrust::github(repository, None).is_err(),
                "{repository}"
            );
        }
        assert!(WorkloadTrust::github("acme/publisher", Some("release/*"))
            .is_err());
    }

    #[test]
    fn worker_trust_pins_one_deployed_worker() {
        let account = "0123456789abcdef0123456789abcdef";
        let trust = WorkloadTrust::cloudflare_worker(
            &format!(" {} ", account.to_uppercase()),
            "fedcba98",
        )
        .unwrap();
        assert_eq!(
            trust.issuer,
            "https://oidc.cloudflare.com/accounts/0123456789abcdef0123456789abcdef"
        );
        assert_eq!(trust.subject_pattern, "worker:fedcba98");
        assert_eq!(trust.claim_conditions["execution"], ["deployed"]);
        assert_eq!(trust.audience, WORKLOAD_CONNECTION_AUDIENCE);
        assert_eq!(trust.github_repository(), None);

        // The same connection from the claims of the Worker's own token.
        assert_eq!(
            WorkloadTrust::cloudflare_worker(
                &trust.issuer,
                &trust.subject_pattern
            )
            .unwrap(),
            trust
        );
    }

    #[test]
    fn worker_trust_refuses_what_would_not_name_one_deployed_worker() {
        let account = "0123456789abcdef0123456789abcdef";
        for (account, worker) in [
            ("", "fedcba98"),
            ("my-account", "fedcba98"),
            (
                "https://oidc.cloudflare.com/accounts/0123456789abcdef0123456789abcdef/federated",
                "fedcba98",
            ),
            (account, ""),
            (account, "worker:"),
            (account, "*"),
            (account, "fedcba98*"),
            (account, "worker:fedcba98:preview:1234"),
        ] {
            assert!(
                WorkloadTrust::cloudflare_worker(account, worker).is_err(),
                "{account} {worker}"
            );
        }
    }

    #[test]
    fn oidc_trust_refuses_broad_or_insecure_issuers() {
        let ok = WorkloadTrust::oidc(
            "https://gitlab.com/",
            "project_path:acme/site:ref_type:branch:ref:main",
            None,
        )
        .unwrap();
        assert_eq!(ok.issuer, "https://gitlab.com");
        assert_eq!(ok.audience, WORKLOAD_CONNECTION_AUDIENCE);
        assert_eq!(ok.github_repository(), None);

        for (issuer, subject) in [
            ("http://gitlab.com", "job"),
            ("gitlab.com", "job"),
            ("https://gitlab.com", ""),
            ("https://gitlab.com", "*"),
            ("https://token.actions.githubusercontent.com/", "repo:*"),
        ] {
            assert!(
                WorkloadTrust::oidc(issuer, subject, None).is_err(),
                "{issuer} {subject}"
            );
        }
    }
}
