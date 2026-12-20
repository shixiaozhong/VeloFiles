//! Multi-root discovery and predicate evaluation shared by file automation plugins.
mod ops;
mod query;
pub mod types;
pub use query::{query_smart_collection, validate_smart_regex};

pub mod service;
