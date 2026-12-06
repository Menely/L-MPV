//! Media file metadata reading and management module.
//!
//! Encapsulates the Lofty library and provides a high-level
//! interface for extracting tags and embedded track cover art.

pub mod extractor;
pub mod types;

pub use extractor::extract_metadata;
pub use types::{MediaMetadataInfo, MetadataExtractOptions};
