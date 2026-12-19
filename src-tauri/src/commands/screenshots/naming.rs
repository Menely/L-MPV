//! Pure naming, path normalization, title extraction, legacy player-pattern
//! recognition, and race-safe screenshot path allocation.

use super::shell::{resolve_screenshots_root_from_mpv, strip_windows_verbatim};
use super::types::ResolvedScreenshotTarget;
use crate::commands::types::PlayerState;
use crate::mpv_manager::MpvManager;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const RESERVED_TARGET_TTL: Duration = Duration::from_secs(15);

static RESERVED_TARGET_INDICES: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();

pub(crate) fn is_supported_image(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif" | "gif" | "tif" | "tiff"
    )
}

pub(crate) fn normalize_rel_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.replace('\\', "/");
    let trimmed = cleaned.trim().trim_matches('/');
    if trimmed.is_empty() {
        return Ok(PathBuf::new());
    }
    let mut out = PathBuf::new();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Недопустимый относительный путь".into());
            }
        }
    }
    Ok(out)
}

pub(crate) fn to_slash_string(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn rel_lookup_key(rel: &str) -> String {
    #[cfg(windows)]
    {
        rel.replace('\\', "/").trim_matches('/').to_lowercase()
    }
    #[cfg(not(windows))]
    {
        rel.replace('\\', "/").trim_matches('/').to_string()
    }
}

/// Identifies files originally created by L-MPV prior to manifest tracking:
/// - legacy mpv shots (`mpv-shot0001.png` / `.jpg`, etc.)
/// - legacy `screenshot-template=%F-%#04n` or title-subfolder shots (`<stem>-0001.png`)
pub(crate) fn looks_like_player_screenshot(rel_path: &str, in_default_root: bool) -> bool {
    let normalized = rel_path.replace('\\', "/");
    let file_name = normalized
        .rsplit('/')
        .next()
        .unwrap_or(normalized.as_str());
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    let ext_lower = ext.to_ascii_lowercase();
    if !matches!(
        ext_lower.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif" | "gif" | "tif" | "tiff"
    ) {
        return false;
    }

    if let Some(rest) = stem
        .strip_prefix("mpv-shot")
        .or_else(|| stem.strip_prefix("MPV-SHOT"))
    {
        if rest.len() >= 4 && rest.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }

    if ext_lower != "png" {
        return false;
    }
    let Some((prefix, digits)) = stem.rsplit_once('-') else {
        return false;
    };
    if prefix.trim().is_empty()
        || digits.len() < 4
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return false;
    }

    let in_subfolder = normalized.contains('/');
    // Inside custom roots like Desktop, require either a subfolder or leading-zero counter (`-0001..`)
    // at depth 0 to avoid matching unrelated files such as `Wallpaper-2026.png`.
    in_subfolder || in_default_root || digits.starts_with('0')
}

fn is_windows_reserved_name(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim()
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn trim_segment_edges(s: &str) -> String {
    s.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '.' | '-' | '–' | '—' | '_' | ',')
    })
    .to_string()
}

fn sanitize_path_segment(raw: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_control()
            || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut trimmed = trim_segment_edges(&collapsed);

    if trimmed.chars().count() > max_chars {
        let truncated: String = trimmed.chars().take(max_chars).collect();
        trimmed = trim_segment_edges(&truncated);
    }

    if trimmed.is_empty() || is_windows_reserved_name(&trimmed) {
        return String::new();
    }
    trimmed
}

fn is_paren_tech_or_year(paren_buf: &str) -> (bool, bool) {
    let lower = paren_buf.to_ascii_lowercase();
    let is_year_only = paren_buf.len() == 4
        && paren_buf.chars().all(|c| c.is_ascii_digit())
        && (1900..=2100).contains(&paren_buf.parse::<u32>().unwrap_or(0));
    let is_tech_tag = lower.contains("1080")
        || lower.contains("2160")
        || lower.contains("720")
        || lower.contains("480")
        || lower.contains("x264")
        || lower.contains("x265")
        || lower.contains("hevc")
        || lower.contains("bdrip")
        || lower.contains("bluray")
        || lower.contains("web")
        || lower.contains("hdr")
        || lower.contains("flac")
        || lower.contains("aac")
        || lower.contains("10bit")
        || lower.contains("8bit");
    (is_year_only, is_tech_tag)
}

fn strip_brackets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut square_depth: usize = 0;
    let mut paren_buf = String::new();
    let mut in_paren = false;

    for ch in input.chars() {
        match ch {
            '[' => square_depth += 1,
            ']' => {
                if square_depth > 0 {
                    square_depth -= 1;
                    out.push(' ');
                }
            }
            '(' if square_depth == 0 && !in_paren => {
                in_paren = true;
                paren_buf.clear();
            }
            ')' if in_paren => {
                in_paren = false;
                let (is_year_only, is_tech_tag) = is_paren_tech_or_year(&paren_buf);
                if is_year_only || !is_tech_tag {
                    out.push('(');
                    out.push_str(&paren_buf);
                    out.push(')');
                } else {
                    out.push(' ');
                }
            }
            _ => {
                if square_depth > 0 {
                    continue;
                } else if in_paren {
                    paren_buf.push(ch);
                } else {
                    out.push(ch);
                }
            }
        }
    }
    if in_paren && !paren_buf.is_empty() {
        out.push('(');
        out.push_str(&paren_buf);
    }
    out
}

fn is_season_or_episode_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    if bytes.first() == Some(&b's') && (2..=8).contains(&bytes.len()) {
        let rest = &bytes[1..];
        let season_digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
        if (1..=2).contains(&season_digits) {
            let after_s = &rest[season_digits..];
            if after_s.is_empty() {
                return true;
            }
            if after_s.first() == Some(&b'e') {
                let ep_digits = after_s[1..].iter().take_while(|b| b.is_ascii_digit()).count();
                if (1..=4).contains(&ep_digits) {
                    return true;
                }
            }
        }
    }
    if let Some((left, right)) = lower.split_once('x') {
        if !left.is_empty()
            && left.len() <= 2
            && left.chars().all(|c| c.is_ascii_digit())
            && !right.is_empty()
            && right.len() <= 3
            && right.chars().all(|c| c.is_ascii_digit())
        {
            return true;
        }
    }
    if let Some(num) = lower.strip_prefix("ep") {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    if let Some(num) = lower.strip_prefix('e') {
        if (2..=4).contains(&num.len()) && num.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    matches!(
        lower.as_str(),
        "episode" | "ep" | "season" | "ova" | "oad" | "sp" | "special" | "серия" | "сезон"
    )
}

fn is_release_tag_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "2160p"
            | "1440p"
            | "1080p"
            | "720p"
            | "576p"
            | "480p"
            | "4k"
            | "uhd"
            | "hdr"
            | "hdr10"
            | "hdr10+"
            | "dv"
            | "dovi"
            | "sdr"
            | "bluray"
            | "blu-ray"
            | "bdrip"
            | "bdremux"
            | "brrip"
            | "web-dl"
            | "webdl"
            | "webrip"
            | "hdtv"
            | "remux"
            | "x264"
            | "x265"
            | "h264"
            | "h265"
            | "h.264"
            | "h.265"
            | "hevc"
            | "av1"
            | "10bit"
            | "8bit"
            | "flac"
            | "aac"
            | "ac3"
            | "eac3"
            | "dts"
            | "truehd"
            | "atmos"
    )
}

fn clean_title_candidate(raw: &str) -> String {
    let unbracketed = strip_brackets(raw);
    let mut normalized = unbracketed.replace('_', " ");
    if !normalized.contains(' ') && normalized.matches('.').count() >= 2 {
        normalized = normalized.replace('.', " ");
    }

    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let mut kept: Vec<&str> = Vec::with_capacity(tokens.len());

    for (idx, token) in tokens.iter().enumerate() {
        let trimmed = token.trim_matches(|c: char| matches!(c, ',' | ';'));
        if idx > 0 {
            if is_season_or_episode_token(trimmed) || is_release_tag_token(trimmed) {
                break;
            }
            if matches!(tokens[idx - 1], "-" | "–" | "—") {
                let ep_core = trimmed.split('v').next().unwrap_or(trimmed);
                let is_ep_num = !ep_core.is_empty()
                    && ep_core.len() <= 4
                    && ep_core.chars().all(|c| c.is_ascii_digit() || c == '.');
                if is_ep_num {
                    kept.pop();
                    break;
                }
            }
        }
        kept.push(trimmed);
    }

    sanitize_path_segment(&kept.join(" "), 80)
}

/// Derives a safe subfolder name representing the media title for auto-organizing screenshots.
pub fn derive_title_folder_name(media_stem: &str, media_title: &str) -> String {
    for candidate in [clean_title_candidate(media_stem), sanitize_path_segment(media_stem, 80)] {
        if !candidate.is_empty() {
            return candidate;
        }
    }
    for candidate in [clean_title_candidate(media_title), sanitize_path_segment(media_title, 80)] {
        if !candidate.is_empty() {
            return candidate;
        }
    }
    "Unsorted".to_string()
}

fn reservation_key(dir: &Path, base_stem: &str) -> String {
    #[cfg(windows)]
    let dir_str = strip_windows_verbatim(dir).to_lowercase();
    #[cfg(not(windows))]
    let dir_str = dir.to_string_lossy().into_owned();
    format!("{dir_str}\0{}", base_stem.to_ascii_lowercase())
}

/// Picks the next unused `{stem}-NNNN.png` path while reserving the chosen index
/// briefly in memory so rapid consecutive captures never overwrite pending mpv writes.
pub(crate) fn next_free_screenshot_path(dir: &Path, stem: &str) -> PathBuf {
    let safe_stem = sanitize_path_segment(stem, 96);
    let base_stem = if safe_stem.is_empty() {
        "frame".to_string()
    } else {
        safe_stem
    };
    let prefix_lower = format!("{}-", base_stem.to_ascii_lowercase());
    let mut max_index: u32 = 0;
    let mut existing_indices: std::collections::HashSet<u32> = std::collections::HashSet::new();

    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            #[cfg(windows)]
            let matched = name
                .to_ascii_lowercase()
                .strip_prefix(&prefix_lower)
                .and_then(|rest| rest.strip_suffix(".png"))
                .and_then(|num_str| num_str.parse::<u32>().ok());
            #[cfg(not(windows))]
            let matched = name
                .strip_prefix(&format!("{base_stem}-"))
                .and_then(|rest| rest.strip_suffix(".png"))
                .and_then(|num_str| num_str.parse::<u32>().ok());

            if let Some(idx) = matched {
                existing_indices.insert(idx);
                max_index = max_index.max(idx);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = prefix_lower;

    let key = reservation_key(dir, &base_stem);
    let lock = RESERVED_TARGET_INDICES.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();

    if let Ok(mut guard) = lock.lock() {
        guard.retain(|_, (_, ts)| now.duration_since(*ts) <= RESERVED_TARGET_TTL);
        if let Some((reserved_idx, _)) = guard.get(&key) {
            max_index = max_index.max(*reserved_idx);
        }

        let mut next_idx = max_index.saturating_add(1).max(1);
        loop {
            if !existing_indices.contains(&next_idx) {
                let candidate = dir.join(format!("{base_stem}-{next_idx:04}.png"));
                if !candidate.exists() {
                    guard.insert(key, (next_idx, now));
                    return candidate;
                }
            }
            next_idx = next_idx.saturating_add(1);
        }
    }

    let mut next_idx = max_index.saturating_add(1).max(1);
    loop {
        if !existing_indices.contains(&next_idx) {
            let candidate = dir.join(format!("{base_stem}-{next_idx:04}.png"));
            if !candidate.exists() {
                return candidate;
            }
        }
        next_idx = next_idx.saturating_add(1);
    }
}

/// Resolves `<screenshots_root>/<Title>/<stem>-NNNN.png` from an `MpvManager` reference.
pub fn resolve_title_screenshot_target_for_mpv(
    mpv: &MpvManager,
) -> Result<ResolvedScreenshotTarget, String> {
    let root = resolve_screenshots_root_from_mpv(mpv)?;
    let stem = mpv.get_property_string("filename/no-ext").unwrap_or_default();
    let media_title = mpv.get_property_string("media-title").unwrap_or_default();
    let folder_name = derive_title_folder_name(&stem, &media_title);
    let target_dir = root.join(&folder_name);
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Не удалось создать подпапку для скриншотов: {e}"))?;

    let file_stem = if stem.trim().is_empty() {
        media_title.as_str()
    } else {
        stem.as_str()
    };
    let path = next_free_screenshot_path(&target_dir, file_stem);
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .ok_or_else(|| "Некорректное имя файла скриншота".to_string())?;
    let file_rel_path = format!("{folder_name}/{file_name}");
    let abs_path = {
        #[cfg(windows)]
        {
            PathBuf::from(strip_windows_verbatim(&path))
        }
        #[cfg(not(windows))]
        {
            path
        }
    };
    Ok(ResolvedScreenshotTarget {
        root,
        folder_rel_path: folder_name,
        file_rel_path,
        abs_path,
    })
}

/// Resolves `<screenshots_root>/<Title>/<stem>-NNNN.png`, creating the title subfolder if needed.
#[allow(dead_code)]
pub fn resolve_title_screenshot_target(
    state: &PlayerState,
) -> Result<ResolvedScreenshotTarget, String> {
    resolve_title_screenshot_target_for_mpv(&state.mpv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_clean_title_folders_for_episodes_and_movies() {
        assert_eq!(
            derive_title_folder_name("[SubsPlease] Sousou no Frieren - 14 (1080p) [1234ABCD]", ""),
            "Sousou no Frieren"
        );
        assert_eq!(
            derive_title_folder_name("Arcane.S02E09.1080p.WEB-DL.x265", ""),
            "Arcane"
        );
        assert_eq!(
            derive_title_folder_name("Suzume.no.Tojimari.2022.2160p.UHD.BluRay", ""),
            "Suzume no Tojimari 2022"
        );
        assert_eq!(
            derive_title_folder_name("Evangelion 3.0+1.0 (2021) [BDRip 1080p]", ""),
            "Evangelion 3.0+1.0 (2021)"
        );
        assert_eq!(
            derive_title_folder_name("Атака титанов - 05 [1080p]", ""),
            "Атака титанов"
        );
        assert_eq!(
            derive_title_folder_name(
                "[Erai-raws] Ao no Hako Season 2 - 01 [1080p NF WEB-DL AVC EAC3][MultiSub][54AB16DB]",
                ""
            ),
            "Ao no Hako"
        );
        assert_eq!(
            derive_title_folder_name("Black Clover - s2 - [03]", ""),
            "Black Clover"
        );
        assert_eq!(
            derive_title_folder_name(
                "Romelia War Chronicle - s1 - [01] [Flowers Media] 4K",
                ""
            ),
            "Romelia War Chronicle"
        );
        assert_eq!(derive_title_folder_name("CON", ""), "Unsorted");
        assert_eq!(
            derive_title_folder_name("", "Fallback:Title*Demo?"),
            "Fallback Title Demo"
        );
    }

    #[test]
    fn increments_and_reserves_free_screenshot_indices_without_overwrite() {
        let dir = std::env::temp_dir().join(format!("lmpv-shot-idx-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Demo-0001.png"), b"a").unwrap();
        fs::write(dir.join("Demo-0003.png"), b"b").unwrap();

        let first = next_free_screenshot_path(&dir, "Demo");
        assert_eq!(first.file_name().unwrap().to_string_lossy(), "Demo-0004.png");
        // Even before Demo-0004.png exists on disk, a rapid follow-up call gets 0005.
        let second = next_free_screenshot_path(&dir, "Demo");
        assert_eq!(second.file_name().unwrap().to_string_lossy(), "Demo-0005.png");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recognizes_only_player_created_screenshot_patterns() {
        assert!(looks_like_player_screenshot("mpv-shot0001.png", false));
        assert!(looks_like_player_screenshot("mpv-shot0012.jpg", false));
        assert!(looks_like_player_screenshot(
            "Ao no Hako/[Erai-raws] Ao no Hako - 01-0001.png",
            false
        ));
        assert!(looks_like_player_screenshot("Frieren-0003.png", false));
        assert!(!looks_like_player_screenshot("l-mpv-wallpaper-2k-violet.png", true));
        assert!(!looks_like_player_screenshot("Games/screenshot.png", false));
        assert!(!looks_like_player_screenshot("Desktop/photo-0001.jpg", false));
        assert!(!looks_like_player_screenshot("Wallpaper-2026.png", false));
        assert!(!looks_like_player_screenshot("Demo-001.png", true));
    }
}
