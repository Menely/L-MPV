//! Реализация извлечения метаданных и обложек медиафайлов с помощью библиотеки Lofty.
//!
//! Обеспечивает безопасное и быстрое чтение ID3v1, ID3v2, Vorbis, FLAC, MP4/M4A тегов
//! и встроенных графических обложек без блокировки основного потока приложения.

use super::types::{MediaMetadataInfo, MetadataExtractOptions};
use base64::Engine;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use std::path::Path;

/// Извлекает метаданные медиафайла по указанному пути.
///
/// Если файл не содержит поддерживаемых тегов или произошла ошибка разбора,
/// функция формирует запасной ответ на основе имени файла без паники.
pub fn extract_metadata(path: &Path, options: &MetadataExtractOptions) -> MediaMetadataInfo {
    let mut info = MediaMetadataInfo::default();

    // Запасное имя файла на случай отсутствия тегов
    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string());

    // Открываем и анализируем файл через Lofty Probe
    let probe_result = Probe::open(path).map_err(|e| e.to_string());
    let tagged_file = match probe_result.and_then(|p| p.read().map_err(|e| e.to_string())) {
        Ok(file) => file,
        Err(err) => {
            log_extraction_warning(path, &err);
            info.title = fallback_title;
            return info;
        }
    };

    // Считываем техническую длительность дорожки
    let duration = tagged_file.properties().duration();
    if !duration.is_zero() {
        info.duration_sec = Some(duration.as_secs_f64());
    }

    // Извлекаем первичный или любой доступный тег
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
            .and_then(|s| s.chars().take(4).collect::<String>().parse::<u32>().ok());
        info.track_number = t.track();
        info.track_total = t.track_total();
        info.disc_number = t.disk();

        // Считываем исполнителя альбома при наличии
        info.album_artist = t
            .get_string(ItemKey::AlbumArtist)
            .map(|s| s.trim().to_string());

        // Поиск фронтальной обложки
        extract_picture(t.pictures(), options, &mut info);
    }

    // Если тег не содержал названия, используем имя файла
    if info.title.as_deref().unwrap_or("").trim().is_empty() {
        info.title = fallback_title;
    }

    info
}

/// Извлекает встроенную обложку из коллекции изображений тега.
fn extract_picture(
    pictures: &[lofty::picture::Picture],
    options: &MetadataExtractOptions,
    info: &mut MediaMetadataInfo,
) {
    if pictures.is_empty() {
        return;
    }

    // Ищем приоритетно переднюю обложку (CoverFront), иначе берём первую доступную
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

    // Конвертируем в Base64 Data URL только если явно запрошено клиентом
    if options.include_cover {
        let data = pic.data();
        if data.len() <= options.max_cover_bytes {
            let encoded = base64::engine::general_purpose::STANDARD.encode(data);
            info.cover_data_url = Some(format!("data:{};base64,{}", mime_type, encoded));
        } else {
            crate::logging::log_error(
                "LoftyMetadata",
                &format!(
                    "Обложка превышает лимит размера (байт: {}, лимит: {})",
                    data.len(),
                    options.max_cover_bytes
                ),
            );
        }
    }
}

/// Выводит диагностическое предупреждение в журнал при неудачном разборе тегов.
fn log_extraction_warning(path: &Path, err: &str) {
    crate::logging::log_error(
        "LoftyMetadata",
        &format!(
            "Файл {:?} не содержит стандартных тегов Lofty: {}",
            path.file_name().unwrap_or_default(),
            err
        ),
    );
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
