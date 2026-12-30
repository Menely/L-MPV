//! Media metadata and cover art extraction implemented with the Lofty library.
//!
//! Provides safe and fast reading of ID3v1, ID3v2, Vorbis, FLAC, MP4/M4A tags
//! and embedded cover images without blocking the main application thread.

use super::types::{MediaMetadataInfo, MetadataExtractOptions};
use base64::Engine;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use std::path::Path;

/// Extracts media file metadata for the given path.
///
/// If the file has no supported tags or a parse error occurs,
/// builds a fallback response from the filename without panicking.
pub fn extract_metadata(path: &Path, options: &MetadataExtractOptions) -> MediaMetadataInfo {
    let mut info = MediaMetadataInfo::default();

    // Fallback filename in case tags are missing
    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string());

    // Open and probe the file via Lofty Probe (videos/streams without audio tags fall back cleanly)
    let Ok(tagged_file) = Probe::open(path).and_then(|p| p.read()) else {
        info.title = fallback_title;
        return info;
    };

    // Read technical track duration
    let duration = tagged_file.properties().duration();
    if !duration.is_zero() {
        info.duration_sec = Some(duration.as_secs_f64());
    }

    // Extract primary tag or any available tag
    let tag = tagged_file
        .primary_tag()
        .or_else(|| tagged_file.first_tag());

    if let Some(t) = tag {
        info.title = t.title().as_deref().map(|s| s.trim().to_string());
        info.artist = t.artist().as_deref().map(|s| s.trim().to_string());
        info.album = t.album().as_deref().map(|s| s.trim().to_string());
        info.genre = t.genre().as_deref().map(|s| s.trim().to_string());
        info.year = t
            .get_string(ItemKey::Year)
            .or_else(|| t.get_string(ItemKey::RecordingDate))
            .and_then(|s| s.get(..4).and_then(|y| y.parse::<u32>().ok()));
        info.track_number = t.track();
        info.track_total = t.track_total();
        info.disc_number = t.disk();

        // Read album artist if present
        info.album_artist = t
            .get_string(ItemKey::AlbumArtist)
            .map(|s| s.trim().to_string());

        // Search for front cover art
        extract_picture(t.pictures(), options, &mut info);
    }

    // If tag contained no title, fall back to filename
    if info.title.as_deref().unwrap_or("").trim().is_empty() {
        info.title = fallback_title;
    }

    info
}

/// Extracts embedded cover art from a tag's picture collection.
fn extract_picture(
    pictures: &[lofty::picture::Picture],
    options: &MetadataExtractOptions,
    info: &mut MediaMetadataInfo,
) {
    if pictures.is_empty() {
        return;
    }

    // Prefer front cover (CoverFront), otherwise pick the first available picture
    let picture = pictures
        .iter()
        .find(|p| p.pic_type() == PictureType::CoverFront)
        .or_else(|| pictures.first());

    let Some(pic) = picture else {
        return;
    };

    info.has_cover = true;
    let mime_type = pic
        .mime_type()
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "image/jpeg".to_string());
    info.cover_mime = Some(mime_type.clone());

    // Convert to Base64 Data URL only when explicitly requested by the client
    if options.include_cover {
        let data = pic.data();
        if data.len() <= options.max_cover_bytes {
            let encoded = base64::engine::general_purpose::STANDARD.encode(data);
            info.cover_data_url = Some(format!("data:{};base64,{}", mime_type, encoded));
        } else {
            crate::logging::log_warn(
                "LoftyMetadata",
                &format!(
                    "Cover art exceeds the size limit ({} > {} bytes)",
                    data.len(),
                    options.max_cover_bytes
                ),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn test_extract_metadata_fallback() {
        let fake_path = PathBuf::from("C:/fake/path/NonExistentTrack.mp3");
        let options = MetadataExtractOptions::default();
        let metadata = extract_metadata(&fake_path, &options);

        assert_eq!(metadata.title, Some("NonExistentTrack".to_string()));
        assert_eq!(metadata.artist, None);
        assert!(!metadata.has_cover);
        assert_eq!(metadata.cover_data_url, None);
    }
}
