use dotenvy::dotenv;

pub mod app;
mod bootstrap;
pub mod collaboration;
pub mod config;
mod database_layout;
mod db_pool_metrics;
mod domain;
pub mod error;
pub mod handler;
mod interface_adapter;
mod oauth_bootstrap;
mod repo_backend;
mod router;
mod scenarios;
pub mod sdk_auth;
mod sentry_context;
mod ttl_cache;
mod usecase;
pub use domain::LIBRARY_TENANT;

use clap::Parser;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenv().ok();
    let config = config::Config::parse();
    config.validate_for_server_startup()?;
    if config.environment == "development" {
        println!("{config:#?}");
    }
    bootstrap::run_api(config).await
}
