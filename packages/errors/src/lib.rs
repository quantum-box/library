#![feature(error_generic_member_access)]
use std::backtrace::Backtrace;

mod display;

#[cfg(feature = "axum-extension")]
pub mod axum;

#[cfg(feature = "graphql")]
pub mod async_graphql;

pub type Result<T> = std::result::Result<T, Error>;

/// Message clients receive while the database cannot serve queries, here or
/// in Tachyon. It names the kind of cause and the next step, and nothing
/// about the database itself; the detail stays in the server log. Japanese
/// first because clients show it as it is.
pub const DATABASE_UNAVAILABLE_MESSAGE: &str =
    "データベースが一時的に使えません。しばらくしてからもう一度お試しください。\
     (Database temporarily unavailable)";

/// Error code sent with [`DATABASE_UNAVAILABLE_MESSAGE`].
pub const DATABASE_UNAVAILABLE_CODE: &str = "DATABASE_UNAVAILABLE";

/// Texts SQLx and TiDB use when no query can run, as opposed to one query
/// being wrong. Internal errors usually wrap these in their own context, so
/// they are matched anywhere in the message.
const DATABASE_UNAVAILABLE_MARKERS: [&str; 4] = [
    // sqlx::Error::PoolTimedOut / PoolClosed / Io
    "pool timed out while waiting for an open connection",
    "attempted to acquire a connection on a closed pool",
    "error communicating with database",
    // TiDB Cloud, once the cluster's spending limit is reached (error 1105)
    "Due to the usage quota being exhausted",
];

#[derive(thiserror::Error)]
pub enum Error {
    #[error("{message}")]
    NotFound {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    InternalServerError {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    BadRequest {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    Unauthorized {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    Forbidden {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    Conflict {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    PaymentRequired {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
    #[error("{message}")]
    ServiceUnavailable {
        message: String,
        #[backtrace]
        backtrace: Backtrace,
    },
}

impl Error {
    // Only read by the axum response mapping; other builds (e.g. the CLI
    // through `ingredient_notation`) do not enable it.
    #[cfg_attr(not(feature = "axum-extension"), allow(dead_code))]
    const PUBLIC_INTERNAL_SERVER_ERROR: &'static str =
        "Internal server error";
    #[cfg_attr(not(feature = "axum-extension"), allow(dead_code))]
    const PUBLIC_SERVICE_UNAVAILABLE: &'static str = "Service unavailable";

    fn capture_backtrace() -> Backtrace {
        Backtrace::capture()
    }

    fn format_message(prefix: &str, message: impl ToString) -> String {
        let detail = message.to_string();
        if detail.is_empty() {
            prefix.to_string()
        } else {
            format!("{prefix}: {detail}")
        }
    }

    fn bad_request_raw(message: String) -> Error {
        Error::BadRequest {
            message,
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn internal_server_error(message: impl ToString) -> Error {
        Error::InternalServerError {
            message: Self::format_message("InternalServerError", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn bad_request(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message("BadRequest", message))
    }

    pub fn unauthorized(message: impl ToString) -> Error {
        Error::Unauthorized {
            message: Self::format_message("UnauthorizedError", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn forbidden(message: impl ToString) -> Error {
        Error::Forbidden {
            message: Self::format_message("Forbidden", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn not_found(message: impl ToString) -> Error {
        Error::NotFound {
            message: Self::format_message("NotFoundError", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn conflict(message: impl ToString) -> Error {
        Error::Conflict {
            message: Self::format_message("Conflict", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn payment_required(message: impl ToString) -> Error {
        Error::PaymentRequired {
            message: Self::format_message("PaymentRequired", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn service_unavailable(message: impl ToString) -> Error {
        Error::ServiceUnavailable {
            message: Self::format_message("ServiceUnavailable", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    /// The database cannot serve queries, as reported by another service.
    pub fn database_unavailable() -> Error {
        Error::ServiceUnavailable {
            message: DATABASE_UNAVAILABLE_MESSAGE.to_string(),
            backtrace: Self::capture_backtrace(),
        }
    }

    /// True when the failure is the database being unreachable or refusing
    /// every query. Response adapters then say so instead of answering with
    /// a generic server error.
    pub fn is_database_unavailable(&self) -> bool {
        let (Error::InternalServerError { message, .. }
        | Error::ServiceUnavailable { message, .. }) = self
        else {
            return false;
        };
        message == DATABASE_UNAVAILABLE_MESSAGE
            || DATABASE_UNAVAILABLE_MARKERS
                .iter()
                .any(|marker| message.contains(marker))
    }

    pub fn permission_denied(message: impl ToString) -> Error {
        Error::Forbidden {
            message: Self::format_message("PermissionDenied", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn is_not_found(&self) -> bool {
        matches!(self, Error::NotFound { .. })
    }

    pub fn is_forbidden(&self) -> bool {
        matches!(self, Error::Forbidden { .. })
    }

    pub fn is_bad_request(&self) -> bool {
        matches!(self, Error::BadRequest { .. })
    }

    /// Return the message that is safe to expose to API consumers.
    ///
    /// Server-side errors often wrap infrastructure errors (for example,
    /// database connection failures) whose details can contain credentials,
    /// hostnames, or other internal topology. Keep those details available on
    /// the error for server-side logging, but never include them in a public
    /// response.
    #[cfg_attr(not(feature = "axum-extension"), allow(dead_code))]
    pub(crate) fn public_message(&self) -> &str {
        if self.is_database_unavailable() {
            return DATABASE_UNAVAILABLE_MESSAGE;
        }
        match self {
            Error::InternalServerError { .. } => {
                Self::PUBLIC_INTERNAL_SERVER_ERROR
            }
            Error::ServiceUnavailable { .. } => {
                Self::PUBLIC_SERVICE_UNAVAILABLE
            }
            Error::NotFound { message, .. }
            | Error::BadRequest { message, .. }
            | Error::Unauthorized { message, .. }
            | Error::Forbidden { message, .. }
            | Error::Conflict { message, .. }
            | Error::PaymentRequired { message, .. } => message,
        }
    }

    pub fn business_logic(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message(
            "BusinessLogicError",
            message,
        ))
    }

    pub fn application_logic_error(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message(
            "ApplicationLogicError",
            message,
        ))
    }

    pub fn http_request_error(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message(
            "HttpResponseError",
            message,
        ))
    }

    pub fn type_error(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message("TypeError", message))
    }

    pub fn parse_from_string(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message(
            "ParseFromString",
            message,
        ))
    }

    pub fn parse_error(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message("ParseError", message))
    }

    pub fn unauthenticated(message: impl ToString) -> Error {
        Error::unauthorized(message)
    }

    pub fn other_error(message: impl ToString) -> Error {
        Error::InternalServerError {
            message: Self::format_message("OtherError", message),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn provider_error(
        provider_name: impl ToString,
        message: impl ToString,
    ) -> Error {
        let provider_name = provider_name.to_string();
        let message = message.to_string();
        Error::ServiceUnavailable {
            message: Self::format_message(
                "ProviderError",
                format!("{provider_name}: {message}"),
            ),
            backtrace: Self::capture_backtrace(),
        }
    }

    pub fn invalid(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message("Invalid", message))
    }

    pub fn not_supported(message: impl ToString) -> Error {
        Self::bad_request_raw(Self::format_message("NotSupported", message))
    }
}

#[cfg(test)]
mod tests {
    use super::Error;

    #[test]
    fn hides_internal_server_error_details_from_public_messages() {
        let error = Error::internal_server_error(
            "error returned from database: 1045 (28000): Access denied for user 'secret'@'10.0.0.1'",
        );

        assert_eq!(error.public_message(), "Internal server error");
        assert!(!error.public_message().contains("Access denied"));
        assert!(error.to_string().contains("Access denied"));
    }

    #[test]
    fn names_a_database_outage_without_its_details() {
        let errors = [
            Error::internal_server_error(
                "error returned from database: 1105 (HY000): Due to the \
                 usage quota being exhausted, access to the cluster '1234' \
                 has been restricted.",
            ),
            Error::internal_server_error(
                "pool timed out while waiting for an open connection",
            ),
            Error::database_unavailable(),
        ];
        for error in errors {
            assert!(error.is_database_unavailable());
            assert_eq!(
                error.public_message(),
                super::DATABASE_UNAVAILABLE_MESSAGE
            );
        }
    }

    #[test]
    fn preserves_client_facing_error_messages() {
        let error = Error::bad_request("Invalid input");

        assert_eq!(error.public_message(), "BadRequest: Invalid input");
    }
}

#[cfg(feature = "sqlx")]
impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        Error::internal_server_error(error)
    }
}

impl From<anyhow::Error> for Error {
    fn from(error: anyhow::Error) -> Self {
        Error::internal_server_error(error)
    }
}

impl From<std::num::ParseIntError> for Error {
    fn from(error: std::num::ParseIntError) -> Self {
        Error::type_error(error)
    }
}

impl From<strum::ParseError> for Error {
    fn from(error: strum::ParseError) -> Self {
        Error::bad_request_raw(Error::format_message(
            "EnumParseError",
            error,
        ))
    }
}

impl From<ParseIdError> for Error {
    fn from(error: ParseIdError) -> Self {
        Error::parse_error(error)
    }
}

impl From<chrono::ParseError> for Error {
    fn from(error: chrono::ParseError) -> Self {
        Error::parse_error(error)
    }
}

impl From<email_address::Error> for Error {
    fn from(error: email_address::Error) -> Self {
        Error::parse_error(error)
    }
}

impl From<url::ParseError> for Error {
    fn from(error: url::ParseError) -> Self {
        Error::parse_error(error)
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Error::parse_error(error)
    }
}

#[derive(Clone, Debug)]
pub struct ParseIdError {
    pub typename: &'static str,
    pub expected: &'static str,
}

impl std::fmt::Display for ParseIdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "invalid `{}`, expected {}", self.typename, self.expected)
    }
}

impl std::error::Error for ParseIdError {
    fn description(&self) -> &str {
        "error parsing an id"
    }
}

pub fn type_error(s: impl ToString) -> Error {
    Error::type_error(s)
}

pub fn parse_from_string(s: impl ToString) -> Error {
    Error::parse_from_string(s)
}

pub fn parse_error(s: impl ToString) -> Error {
    Error::parse_error(s)
}

pub fn internal_server_error(s: impl ToString) -> Error {
    Error::internal_server_error(s)
}

pub fn unauthenticated(s: impl ToString) -> Error {
    Error::unauthenticated(s)
}

pub fn http_request_error(s: impl ToString) -> Error {
    Error::http_request_error(s)
}

pub fn other_error(s: impl ToString) -> Error {
    Error::other_error(s)
}

pub fn provider_error(
    provider_name: impl ToString,
    message: impl ToString,
) -> Error {
    Error::provider_error(provider_name, message)
}

pub fn not_supported(s: impl ToString) -> Error {
    Error::not_supported(s)
}

pub fn payment_required(s: impl ToString) -> Error {
    Error::payment_required(s)
}

#[macro_export]
macro_rules! business_logic {
    ($($arg:tt)*) => {
        $crate::Error::business_logic(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! parse_error {
    ($($arg:tt)*) => {
        $crate::Error::parse_error(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! unauthenticated {
    ($($arg:tt)*) => {
        $crate::Error::unauthenticated(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! not_found {
    ($($arg:tt)*) => {
        $crate::Error::not_found(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! application_logic_error {
    ($($arg:tt)*) => {
        $crate::Error::application_logic_error(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! invalid {
    ($($arg:tt)*) => {
        $crate::Error::invalid(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! permission_denied {
    ($($arg:tt)*) => {
        $crate::Error::permission_denied(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! internal_server_error {
    ($($arg:tt)*) => {
        $crate::Error::internal_server_error(format!($($arg)*))
    };
}

#[macro_export]
macro_rules! bail {
    ($($arg:tt)*) => {
        return Err($crate::Error::business_logic(format!($($arg)*)))
    };
}
