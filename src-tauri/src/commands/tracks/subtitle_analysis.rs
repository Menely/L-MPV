//! Subtitle analysis and extraction for interactive subtitle search.

use super::super::subtitles::{
    decode_subtitle_bytes, generate_subtitles_cache_key, is_bitmap_subtitle, parse_ass,
    parse_srt_or_vtt, read_subtitles_cache, resolve_external_subtitle_path, write_subtitles_cache,
    MAX_SUBTITLE_STDOUT_BYTES,
};
use super::super::types::{get_data_dir, SubtitleLineInfo, TrackInfo};
use super::super::{background_io, matroska};
use super::{extraction::resolve_ffmpeg_path, subtitle_io, track_snapshot};
use crate::mpv_manager::MpvManager;
use std::path::Path;
use std::sync::OnceLock;

static SUBTITLE_ANALYSIS_GENERATION: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
static SUBTITLE_ANALYSIS_LOCK: OnceLock<std::sync::Arc<tokio::sync::Mutex<()>>> = OnceLock::new();

// ─── Interactive Subtitle Search (Searchable Subtitles) ───
/// Chooses the optimal sequence of `(output_codec, muxer_format, parse_as_ass)` pairs
/// for extracting an embedded subtitle track via FFmpeg based on its codec.
fn subtitle_extraction_strategies(
    codec: &str,
    is_mkv_family: bool,
) -> Vec<(&'static str, &'static str, bool)> {
    let c = codec.to_ascii_lowercase();
    if c.contains("ass") || c.contains("ssa") {
        // Native ASS/SSA: fast copy with styles first, then rebuild.
        return vec![
            ("copy", "ass", true),
            ("ass", "ass", true),
            ("srt", "srt", false),
        ];
    }
    if c.contains("srt") || c.contains("subrip") {
        // Native SRT: copy first, then rebuild.
        return vec![
            ("copy", "srt", false),
            ("srt", "srt", false),
            ("ass", "ass", true),
        ];
    }
    if c.contains("webvtt") || c.contains("vtt") {
        // WebVTT (WebM / HLS / MP4): copy preserves <v Speaker> and tags, then SRT/ASS.
        return vec![
            ("copy", "webvtt", false),
            ("srt", "srt", false),
            ("ass", "ass", true),
        ];
    }
    if c.contains("mov_text")
        || c.contains("tx3g")
        || c.contains("ttml")
        || c.contains("sami")
        || c.contains("realtext")
        || c.contains("jacosub")
        || c.contains("subviewer")
    {
        // Container and rich text codecs (MP4/MOV/3GP, etc.): -c:s copy is incompatible
        // with ASS/SRT muxers, so transcode directly (ASS first to preserve tags).
        return vec![("ass", "ass", true), ("srt", "srt", false)];
    }
    if !c.is_empty() {
        // Other text/broadcast codecs (eia_608, dvb_teletext, microdvd, mpl2, text, arib, etc.):
        // direct conversion to SRT, then fallback to ASS.
        return vec![("srt", "srt", false), ("ass", "ass", true)];
    }
    if is_mkv_family {
        vec![
            ("copy", "ass", true),
            ("copy", "srt", false),
            ("ass", "ass", true),
            ("srt", "srt", false),
        ]
    } else {
        vec![
            ("srt", "srt", false),
            ("ass", "ass", true),
            ("copy", "srt", false),
        ]
    }
}

/// Launches bundled FFmpeg to extract or transcode subtitles to stdout.
async fn run_ffmpeg_subtitle_extract<F>(
    ffmpeg_path: &Path,
    input_path: &str,
    map_spec: Option<&str>,
    codec_opt: &str,
    fmt_opt: &str,
    parse_as_ass: bool,
    cancelled: &F,
    analysis_guard: std::sync::Arc<tokio::sync::OwnedMutexGuard<()>>,
) -> Result<Vec<SubtitleLineInfo>, String>
where
    F: Fn() -> bool,
{
    let mut cmd = tokio::process::Command::new(ffmpeg_path);
    cmd.args(["-y", "-loglevel", "error", "-i", input_path]);
    if let Some(spec) = map_spec {
        cmd.args(["-map", spec]);
    }
    cmd.args(["-vn", "-an", "-dn", "-c:s", codec_opt, "-f", fmt_opt, "-"]);
    cmd.kill_on_drop(true);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = subtitle_io::output(
        &mut cmd,
        MAX_SUBTITLE_STDOUT_BYTES,
        std::time::Duration::from_secs(45),
        cancelled,
        analysis_guard,
    )
    .await?;

    if output.status.success() && !output.stdout.is_empty() {
        if output.stdout.len() > MAX_SUBTITLE_STDOUT_BYTES {
            eprintln!(
                "[L-MPV] Поток субтитров превышает лимит {} байт для формата {}",
                MAX_SUBTITLE_STDOUT_BYTES, fmt_opt
            );
            crate::logging::log_warn(
                "tracks",
                &format!(
                    "Поток субтитров превышает лимит {MAX_SUBTITLE_STDOUT_BYTES} байт для формата {fmt_opt}, дорожка пропущена"
                ),
            );
            return Ok(Vec::new());
        }
        let text = decode_subtitle_bytes(&output.stdout);
        let parsed = if parse_as_ass {
            parse_ass(&text)
        } else {
            parse_srt_or_vtt(&text)
        };
        return Ok(parsed);
    }

    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        if !err_msg.trim().is_empty() {
            eprintln!(
                "[L-MPV] FFmpeg вернул ошибку при извлечении субтитров ({} -c:s {}, map {:?}): {}",
                fmt_opt,
                codec_opt,
                map_spec,
                err_msg.trim()
            );
            crate::logging::log_warn(
                "tracks",
                &format!(
                    "FFmpeg вернул ошибку при извлечении субтитров ({fmt_opt} -c:s {codec_opt}): {}",
                    err_msg.trim()
                ),
            );
        } else {
            crate::logging::log_warn_throttled(
                "tracks",
                &format!(
                    "FFmpeg subtitle extract exited {:?} with empty stderr ({fmt_opt} -c:s {codec_opt})",
                    output.status.code(),
                ),
                300,
            );
        }
    }
    Ok(Vec::new())
}

// Parsing, decoding, and cleanup live in `commands::subtitles`
// so the exact same logic serves both FFmpeg extraction
// and reading `sub-lines` from mpv memory without copy drift.

/// Full analysis and extraction of all subtitle cues for the given track via bundled FFmpeg.
///
/// Finds the target track by `track_id` (or uses the active one),
/// and if the track is embedded in a video file (MKV, MP4, etc.), spawns an optimized
/// FFmpeg process converting to SRT directly to stdout without disk writes.
/// For external tracks, parses the file directly from disk instantaneously.
pub(super) async fn analyze(
    mpv: &MpvManager,
    track_id: Option<i64>,
) -> Result<Vec<SubtitleLineInfo>, String> {
    let generation =
        SUBTITLE_ANALYSIS_GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    // Only one resource budget is live at a time. A replacement request cancels
    // FFmpeg cooperatively; superseded queued requests never start extraction.
    let _analysis = std::sync::Arc::new(
        SUBTITLE_ANALYSIS_LOCK
            .get_or_init(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
            .lock_owned()
            .await,
    );
    if SUBTITLE_ANALYSIS_GENERATION.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Err("Subtitle extraction cancelled".into());
    }
    // 1. Get media file path
    let video_path_str = mpv.get_property_string("path").unwrap_or_default();

    let cancelled = || {
        SUBTITLE_ANALYSIS_GENERATION.load(std::sync::atomic::Ordering::SeqCst) != generation
            || !background_io::same_path(
                &mpv.get_property_string("path").unwrap_or_default(),
                &video_path_str,
            )
    };
    // 2. Get list of all tracks
    let all_tracks = track_snapshot(mpv)?;
    let sub_tracks: Vec<TrackInfo> = all_tracks
        .into_iter()
        .filter(|t| t.track_type == "sub")
        .collect();
    if sub_tracks.is_empty() {
        return Ok(Vec::new());
    }

    // 3. Determine target track
    let target_track = if let Some(tid) = track_id {
        sub_tracks.iter().find(|t| t.id == tid).cloned()
    } else {
        sub_tracks
            .iter()
            .find(|t| t.selected)
            .cloned()
            .or_else(|| sub_tracks.first().cloned())
    };

    let target = match target_track {
        Some(t) => t,
        None => return Ok(Vec::new()),
    };

    // Disk cache of parsed subtitles (LRU up to 20 files)
    let cache_dir_opt = get_data_dir()
        .ok()
        .map(|d| d.join("cache").join("subtitles"));
    let target_file_path = if target.external && !target.external_filename.is_empty() {
        resolve_external_subtitle_path(&target.external_filename, &video_path_str)
            .unwrap_or_else(|| std::path::PathBuf::from(&target.external_filename))
    } else {
        std::path::PathBuf::from(&video_path_str)
    };

    let cache_key_opt = if target_file_path.is_file() {
        if let Ok(meta) = std::fs::metadata(&target_file_path) {
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(generate_subtitles_cache_key(
                &target_file_path.to_string_lossy(),
                size,
                mtime,
                target.id,
            ))
        } else {
            None
        }
    } else {
        None
    };

    if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
        if let Some(cached_lines) = read_subtitles_cache(cache_dir, key) {
            // Guard against corrupted cache: if file is longer than 2 minutes, but cache has <= 10 cues,
            // treat cache as an incomplete playhead fragment and re-scan.
            let duration = mpv.get_property_double("duration").unwrap_or(0.0);
            if duration <= 120.0 || cached_lines.len() > 10 {
                return Ok(cached_lines);
            }
        }
    }

    // 4. If track is external — read file directly from disk.
    // Path from mpv may be relative: look alongside the video file.
    // Decode with encoding detection (UTF-8/UTF-16/windows-1251).
    if target.external {
        if target.external_filename.is_empty() {
            return Err("Файл внешних субтитров не указан".to_string());
        }
        let ext_path_opt =
            resolve_external_subtitle_path(&target.external_filename, &video_path_str);
        // External track file disappeared from disk: cannot continue —
        // FFmpeg by index would pull cues from an unrelated embedded track.
        if ext_path_opt.is_none() {
            return Err(format!(
                "Файл внешних субтитров не найден: {}",
                target.external_filename
            ));
        }
        if let Some(ext_path) = ext_path_opt {
            let bytes = subtitle_io::read_file(&ext_path, MAX_SUBTITLE_STDOUT_BYTES).await?;
            if cancelled() {
                return Err("Subtitle extraction cancelled".into());
            }
            let ext = ext_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if is_bitmap_subtitle(&target.codec, &ext) {
                return Err("Графические субтитры (PGS/VobSub/SUP): \
                     в них нет текстового слоя, распознавание \
                     (OCR) не поддерживается"
                    .to_string());
            }
            let content = decode_subtitle_bytes(&bytes);
            let mut parsed = if ext == "ass" || ext == "ssa" {
                parse_ass(&content)
            } else {
                parse_srt_or_vtt(&content)
            };
            // If extension is not ASS, but content has ASS/SSA markup — try parsing as ASS.
            if parsed.is_empty()
                && ext != "ass"
                && ext != "ssa"
                && (content.contains("[Script Info]") || content.contains("Dialogue:"))
            {
                parsed = parse_ass(&content);
            }
            // If external file is in a rare text format (.sub MicroDVD, .smi SAMI, .sbv, .stl, .rt, etc.),
            // convert it to standard SRT via bundled FFmpeg.
            if parsed.is_empty() {
                if let Ok(ffmpeg_path) = resolve_ffmpeg_path() {
                    let ext_str = ext_path.to_string_lossy().into_owned();
                    match run_ffmpeg_subtitle_extract(
                        &ffmpeg_path,
                        &ext_str,
                        None,
                        "srt",
                        "srt",
                        false,
                        &cancelled,
                        _analysis.clone(),
                    )
                    .await
                    {
                        Ok(converted) if !converted.is_empty() => parsed = converted,
                        Err(err)
                            if err == "Subtitle extraction cancelled"
                                || err == "Subtitle stream limit exceeded" =>
                        {
                            return Err(err);
                        }
                        Ok(_) => {}
                        Err(err) => {
                            crate::logging::log_warn_throttled(
                                "tracks",
                                &format!("rare subtitle format {ext_str} ffmpeg conversion failed: {err}"),
                                300,
                            );
                        }
                    }
                }
            }
            if !parsed.is_empty() {
                if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
                    write_subtitles_cache(cache_dir, key, &parsed);
                }
            }
            return Ok(parsed);
        }
    }

    // Image-based embedded tracks cannot be converted to text by FFmpeg —
    // skip heavy calls and go straight to the fallback source.
    let embedded_bitmap = !target.external && is_bitmap_subtitle(&target.codec, "");

    let vpath = std::path::Path::new(&video_path_str);

    // 5. Primary and ultra-fast source for MKV / WebM / MKA / MK3D:
    // direct lightweight Rust Matroska container parser (similar to Aegisub's algorithm).
    // Scans cluster headers and seeks past video frames,
    // extracting full subtitle text in ~50-150 ms even from 40-80 GB files.
    let lower_path = video_path_str.to_lowercase();
    let is_matroska_file = lower_path.ends_with(".mkv")
        || lower_path.ends_with(".webm")
        || lower_path.ends_with(".mka")
        || lower_path.ends_with(".mk3d");

    if !target.external && !embedded_bitmap && is_matroska_file && vpath.exists() && vpath.is_file()
    {
        let embedded_subs: Vec<&TrackInfo> = sub_tracks.iter().filter(|t| !t.external).collect();
        let embedded_sub_index = embedded_subs
            .iter()
            .position(|t| t.id == target.id)
            .unwrap_or(0);

        // Parsing runs in the blocking thread pool so disk I/O
        // does not occupy async runtime worker threads.
        let mkv_path = vpath.to_path_buf();
        let mkv_title = target.title.clone();
        let mkv_lang = target.lang.clone();
        let analysis = _analysis.clone();
        let mkv_result = tauri::async_runtime::spawn_blocking(move || {
            // A dropped IPC future must not admit another resource budget
            // while this non-abortable blocking parser is still running.
            let _analysis = analysis;
            let query = matroska::MatroskaTrackQuery {
                embedded_index: embedded_sub_index,
                title: &mkv_title,
                lang: &mkv_lang,
            };
            matroska::extract_matroska_subtitles(&mkv_path, &query)
        })
        .await
        .unwrap_or_else(|e| {
            Err(format!(
                "Задача разбора Matroska аварийно завершилась: {}",
                e
            ))
        });
        if cancelled() {
            return Err("Subtitle extraction cancelled".into());
        }

        match mkv_result {
            Ok(lines) => {
                if !lines.is_empty() {
                    if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
                        write_subtitles_cache(cache_dir, key, &lines);
                    }
                    return Ok(lines);
                }
            }
            Err(err) => {
                eprintln!(
                    "[L-MPV MatroskaParser] Ошибка прямого извлечения MKV (fallback на FFmpeg): {}",
                    err
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Ошибка прямого извлечения MKV, fallback на FFmpeg: {err}"),
                );
            }
        }
    }

    // 6. Universal FFmpeg source for all containers (MP4/MOV/M4V/AVI/TS/WMV/OGM/FLV, etc.)
    // or as fallback for non-standard MKV/WebM.
    if !target.external && !embedded_bitmap && vpath.exists() && vpath.is_file() {
        let ffmpeg_path = resolve_ffmpeg_path()?;

        // Index among embedded video file subtitles for the FFmpeg specifier
        let embedded_subs: Vec<&TrackInfo> = sub_tracks.iter().filter(|t| !t.external).collect();
        let embedded_sub_index = embedded_subs
            .iter()
            .position(|t| t.id == target.id)
            .unwrap_or(0);

        // Deduplicated list of specifiers:
        // 0:s:{embedded_sub_index} and exact 0:{ff_index} (when ff_index >= 0).
        let primary_spec = format!("0:s:{}", embedded_sub_index);
        let mut stream_specifiers = vec![primary_spec.clone()];
        if target.ff_index >= 0 {
            let exact_spec = format!("0:{}", target.ff_index);
            if exact_spec != primary_spec {
                stream_specifiers.push(exact_spec);
            }
        }

        let strategies = subtitle_extraction_strategies(&target.codec, is_matroska_file);
        for target_spec in &stream_specifiers {
            for &(codec_opt, fmt_opt, parse_as_ass) in &strategies {
                match run_ffmpeg_subtitle_extract(
                    &ffmpeg_path,
                    &video_path_str,
                    Some(target_spec),
                    codec_opt,
                    fmt_opt,
                    parse_as_ass,
                    &cancelled,
                    _analysis.clone(),
                )
                .await
                {
                    Ok(lines) if !lines.is_empty() => {
                        if let (Some(ref cache_dir), Some(ref key)) =
                            (&cache_dir_opt, &cache_key_opt)
                        {
                            write_subtitles_cache(cache_dir, key, &lines);
                        }
                        return Ok(lines);
                    }
                    Ok(_) => {}
                    Err(error)
                        if error == "Subtitle extraction cancelled"
                            || error == "Subtitle stream limit exceeded" =>
                    {
                        return Err(error);
                    }
                    Err(error) => {
                        // Keep trying strategies and specifiers; do not retry when limits are exceeded.
                        eprintln!(
                            "[L-MPV] Subtitle extraction ({fmt_opt} -c:s {codec_opt}, {target_spec}): {error}"
                        );
                        crate::logging::log_warn(
                            "tracks",
                            &format!("Subtitle extraction ({fmt_opt} -c:s {codec_opt}): {error}"),
                        );
                    }
                }
            }
        }
    }

    // 7. Fallback source: reading `sub-lines` from mpv memory (for streaming or network URLs).
    // Do not save this fragment to disk cache, since `sub-lines` contains
    // only cues around the current playback position.
    if let Ok(lines) = mpv.get_sub_lines("sub-lines") {
        if !lines.is_empty() {
            return Ok(lines);
        }
    }
    if let Ok(lines) = mpv.get_sub_lines("secondary-sub-lines") {
        if !lines.is_empty() {
            return Ok(lines);
        }
    }

    if is_bitmap_subtitle(&target.codec, "") {
        return Err("Графические субтитры (PGS/VobSub/SUP): \
             в них нет текстового слоя, распознавание \
             (OCR) не поддерживается"
            .to_string());
    }

    crate::logging::log_warn(
        "tracks",
        &format!(
            "subtitle analysis yielded no cues (track id={} codec={} external={})",
            target.id, target.codec, target.external
        ),
    );
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::subtitle_extraction_strategies;

    #[test]
    fn subtitle_strategies_cover_mp4_webm_ass_and_broadcast_codecs() {
        let mp4 = subtitle_extraction_strategies("mov_text", false);
        assert!(!mp4.iter().any(|&(c, _, _)| c == "copy"));
        assert_eq!(mp4[0], ("ass", "ass", true));
        assert_eq!(mp4[1], ("srt", "srt", false));

        let vtt = subtitle_extraction_strategies("webvtt", false);
        assert_eq!(vtt[0], ("copy", "webvtt", false));
        assert!(vtt.contains(&("srt", "srt", false)));

        let ass = subtitle_extraction_strategies("ass", true);
        assert_eq!(ass[0], ("copy", "ass", true));
        assert!(ass.contains(&("ass", "ass", true)));

        let srt = subtitle_extraction_strategies("subrip", true);
        assert_eq!(srt[0], ("copy", "srt", false));

        let cc = subtitle_extraction_strategies("eia_608", false);
        assert!(!cc.iter().any(|&(c, _, _)| c == "copy"));
        assert_eq!(cc[0], ("srt", "srt", false));
    }
}
