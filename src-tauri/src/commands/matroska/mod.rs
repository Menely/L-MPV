//! High-speed built-in Matroska (MKV / WebM) container parser.
//!
//! Module architecture is split into isolated layers per SOLID principles:
//! - `ebml`: low-level structure and VINT stream parsing, buffered `EbmlReader`.
//! - `types`: domain models for track metadata, `ContentEncodings` compression algorithms, and segment topology.
//! - `builder`: translation of raw blocks into standardized ASS/SRT subtitle documents and cue parsing.
//! - `extractor`: coordinator for finding and extracting cues (Cues index and linear traversal strategies).

pub mod builder;
pub mod ebml;
pub mod extractor;
pub mod types;

pub use extractor::MatroskaSubtitleExtractor;
pub use types::MatroskaTrackQuery;

use std::path::Path;
use crate::commands::types::SubtitleLineInfo;

/// Main entry point for extracting embedded subtitles from Matroska containers.
///
/// Analyzes `file_path` structure and extracts all cues of the target track
/// matching `query` (index, title, language code).
pub fn extract_matroska_subtitles(
    file_path: &Path,
    query: &MatroskaTrackQuery<'_>,
) -> Result<Vec<SubtitleLineInfo>, String> {
    MatroskaSubtitleExtractor::new(file_path).extract(query)
}
