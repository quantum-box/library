mod api_key_role;
pub mod global_id_mapping;
pub mod ingredient_catalog;
mod organization;
pub mod policy;
pub mod repo;
// Not glob re-exported, for the same reason as `translation`.
pub mod repo_template;
pub mod repository_view;
pub mod rich_text_template;
mod role;
pub mod share_link;
// Not glob re-exported: `source_hash` and `LanguageTag` are generic
// enough that pulling them into `domain::*` would be confusing.
pub mod translation;
mod workload_connection;

pub use api_key_role::*;
pub use global_id_mapping::*;
pub use ingredient_catalog::*;
pub use organization::*;
pub use policy::*;
pub use repo::*;
pub use rich_text_template::*;
pub use role::*;
pub use share_link::*;
pub use workload_connection::*;

use once_cell::sync::Lazy;
use value_object::TenantId;

pub static LIBRARY_TENANT: Lazy<TenantId> = Lazy::new(|| {
    let tenant_id = std::env::var("LIBRARY_TENANT_ID")
        .unwrap_or("tn_01j702qf86pc2j35s0kv0gv3gy".to_string());
    // "tn_01HK2Y0K3QZZVMT5G66B6Y0E75"
    tenant_id.parse().unwrap()
});
