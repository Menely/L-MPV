//! Модуль чтения и управления метаданными медиафайлов.
//!
//! Инкапсулирует работу с библиотекой Lofty и предоставляет высокоуровневый
//! интерфейс для извлечения тегов и встроенных обложек треков.

pub mod extractor;
pub mod types;

pub use extractor::extract_metadata;
pub use types::{MediaMetadataInfo, MetadataExtractOptions};
