//! Collection, aggregation, and atomic persistence of local L-MPV player analytics.
//!
//! Operates without blocking the playback hot path:
//! the accumulator stays in memory and flushes to disk (`config/analytics.json`)
//! asynchronously every 30 seconds and synchronously on player exit.

use super::types::{
    AnalyticsBreakdownRow, AnalyticsStore, AnalyticsSummary, DailyActivityPoint, DailyAnalytics,
    MediaConsumptionItem,
};
use crate::commands::types::{get_config_dir, PlaybackState};
use crate::logging::{civil_from_days, current_local_date_parts, days_from_civil};
use crate::mpv_manager::MpvManager;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const ANALYTICS_FILE_NAME: &str = "analytics.json";
const AUTO_FLUSH_INTERVAL_SECS: u64 = 30;
const MAX_DAILY_ENTRIES: usize = 365;
const MAX_MEDIA_ITEMS: usize = 200;
const MAX_DELTA_TICK_SECS: f64 = 2.0;
const HWDEC_PROBE_INTERVAL_SECS: u64 = 8;
const COMPLETION_THRESHOLD_RATIO: f64 = 0.80;

#[derive(Debug, Default)]
struct SessionTracker {
    current_path: String,
    current_key: String,
    container: String,
    resolution: &'static str,
    video_codec: String,
    audio_codec: String,
    last_aid: String,
    last_sid: String,
    audio_lang: String,
    sub_lang: String,
    hwdec_active: bool,
    counted_completed: bool,
    metadata_sampled: bool,
    last_dropped: i64,
    last_hwdec_check: Option<Instant>,
    last_tick: Option<Instant>,
}

struct AnalyticsState {
    store: AnalyticsStore,
    session: SessionTracker,
    dirty: bool,
    last_flush: Instant,
    flush_in_flight: bool,
}

struct AnalyticsInner {
    state: AnalyticsState,
    cached_date_ymd: (i64, u32, u32),
    cached_date_key: String,
}

#[derive(Debug, Clone, Copy, Default)]
struct MetadataProbePlan {
    need_hwdec: bool,
    need_codecs: bool,
    need_track_langs: bool,
    refresh_audio_codec: bool,
}

struct ProbedMetadata {
    hwdec_active: Option<bool>,
    codecs: Option<(String, String, &'static str)>,
    track_langs: Option<(String, String, String, String, Option<String>)>,
}

/// RAII guard that clears the background write flag even if the thread panics.
struct FlushFlightGuard;

impl Drop for FlushFlightGuard {
    fn drop(&mut self) {
        if let Some(mutex) = MANAGER.get() {
            let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
            guard.state.flush_in_flight = false;
        }
    }
}

static ANALYTICS_ENABLED: AtomicBool = AtomicBool::new(true);
static LIQUID_GLASS_ACTIVE: AtomicBool = AtomicBool::new(false);
static LAST_UPSCALE_ACTIVE: AtomicBool = AtomicBool::new(false);
static CACHED_UPSCALE_BACKEND: AtomicU8 = AtomicU8::new(0);
static LAST_UPSCALE_QUERY_SECS: AtomicU64 = AtomicU64::new(0);
static FILE_IO_LOCK: Mutex<()> = Mutex::new(());
static MANAGER: OnceLock<Mutex<AnalyticsInner>> = OnceLock::new();

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn analytics_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(ANALYTICS_FILE_NAME)
}

/// Normalizes duplicate or legacy verbose video codec names into canonical keys.
fn normalize_video_codec_map(map: &mut BTreeMap<String, f64>) -> bool {
    let mut normalized: BTreeMap<String, f64> = BTreeMap::new();
    let mut changed = false;
    for (raw_key, &sec) in map.iter() {
        if sec <= 0.0 {
            changed = true;
            continue;
        }
        let canonical = crate::commands::normalize_video_codec(raw_key);
        let target_key = if canonical.is_empty() {
            raw_key.trim().to_string()
        } else {
            canonical
        };
        if target_key != *raw_key {
            changed = true;
        }
        add_map_f64(&mut normalized, &target_key, sec);
    }
    if changed {
        *map = normalized;
    }
    changed
}

fn load_store_from_dir(config_dir: &Path) -> (AnalyticsStore, bool) {
    let path = analytics_file_path(config_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return (AnalyticsStore::default(), false);
    };
    let mut parsed = serde_json::from_str::<AnalyticsStore>(&raw).unwrap_or_default();
    if parsed.hourly_activity.len() != 24 {
        parsed.hourly_activity.resize(24, 0.0);
    }
    let normalized = normalize_video_codec_map(&mut parsed.by_video_codec);
    (parsed, normalized)
}

fn write_store_to_dir(config_dir: &Path, store: &AnalyticsStore) -> Result<(), String> {
    let _io_guard = FILE_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write_store_to_dir_locked(config_dir, store)
}

/// Writes an analytics snapshot to disk (must be called under `FILE_IO_LOCK`).
fn write_store_to_dir_locked(config_dir: &Path, store: &AnalyticsStore) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Не удалось создать папку config: {e}"))?;
    let target = analytics_file_path(config_dir);
    let tmp = config_dir.join("analytics.json.tmp");
    let json =
        serde_json::to_string_pretty(store).map_err(|e| format!("Ошибка сериализации: {e}"))?;
    fs::write(&tmp, json.as_bytes()).map_err(|e| format!("Ошибка записи временной аналитики: {e}"))?;
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_file(&tmp);
        fs::write(&target, json.as_bytes())
            .map_err(|e| format!("Ошибка записи аналитики: {e}"))?;
    }
    Ok(())
}

fn ensure_manager() -> &'static Mutex<AnalyticsInner> {
    MANAGER.get_or_init(|| {
        let (store, migrated) = get_config_dir()
            .map(|dir| load_store_from_dir(&dir))
            .unwrap_or_else(|_| (AnalyticsStore::default(), false));
        ANALYTICS_ENABLED.store(store.enabled, Ordering::Relaxed);
        let (y, m, d, _) = current_local_date_parts();
        Mutex::new(AnalyticsInner {
            state: AnalyticsState {
                store,
                session: SessionTracker::default(),
                dirty: migrated,
                last_flush: Instant::now(),
                flush_in_flight: false,
            },
            cached_date_ymd: (y, m, d),
            cached_date_key: format_date_ymd(y, m, d),
        })
    })
}

fn with_manager<F, R>(f: F) -> R
where
    F: FnOnce(&mut AnalyticsInner) -> R,
{
    let mutex = ensure_manager();
    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

/// Non-blocking access to the manager for the playback tick hot path.
fn try_with_initialized_manager<F, R>(f: F) -> Option<R>
where
    F: FnOnce(&mut AnalyticsInner) -> R,
{
    let mutex = MANAGER.get()?;
    let mut guard = mutex.try_lock().ok()?;
    Some(f(&mut guard))
}

/// Normalizes a path into a canonical key for duplicate-free grouping.
fn normalize_media_key(path: &str) -> String {
    path.trim().replace('\\', "/").to_ascii_lowercase()
}

/// Extracts filename without directory and uppercase container extension.
fn extract_title_and_container(path: &str) -> (String, String) {
    let p = Path::new(path);
    let title = p
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
        .to_string();
    let container = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "MEDIA".to_string());
    (title, container)
}

/// Classifies video stream resolution into a standard chart category.
pub fn classify_resolution(width: i64, height: i64, has_video: bool) -> &'static str {
    if !has_video {
        return "Audio";
    }
    let max_dim = width.max(height);
    let min_dim = width.min(height);
    if max_dim >= 3800 || min_dim >= 2100 {
        "4K UHD"
    } else if max_dim >= 2500 || min_dim >= 1400 {
        "1440p QHD"
    } else if max_dim >= 1900 || min_dim >= 1000 {
        "1080p FHD"
    } else if max_dim >= 1200 || min_dim >= 700 {
        "720p HD"
    } else if max_dim > 0 {
        "SD"
    } else {
        "Unknown"
    }
}

fn normalize_audio_codec_short(raw: &str) -> String {
    let short = raw
        .split(" - ")
        .next()
        .unwrap_or("")
        .split(['[', '('])
        .next()
        .unwrap_or("")
        .trim();
    if short.is_empty() {
        String::new()
    } else {
        short.to_ascii_uppercase()
    }
}

#[inline]
fn add_map_f64(map: &mut BTreeMap<String, f64>, key: &str, delta: f64) {
    if key.is_empty() || delta <= 0.0 {
        return;
    }
    if let Some(existing) = map.get_mut(key) {
        *existing += delta;
    } else {
        map.insert(key.to_string(), delta);
    }
}

#[inline]
fn update_daily_counters(day: &mut DailyAnalytics, is_video: bool, is_upscale: bool, dt: f64) {
    if is_video {
        day.video_sec += dt;
    } else {
        day.audio_sec += dt;
    }
    if is_upscale {
        day.upscale_sec += dt;
    }
}

#[inline]
fn resolve_upscale_backend(upscale_active: bool, is_playing: bool, now_unix: u64) -> Option<&'static str> {
    if !upscale_active {
        LAST_UPSCALE_ACTIVE.store(false, Ordering::Relaxed);
        return None;
    }
    let became_active = !LAST_UPSCALE_ACTIVE.swap(true, Ordering::Relaxed);
    let last_q = LAST_UPSCALE_QUERY_SECS.load(Ordering::Relaxed);
    if became_active || (is_playing && now_unix.saturating_sub(last_q) >= HWDEC_PROBE_INTERVAL_SECS) {
        let code = match crate::upscale::controller::get_active_backend_name().as_deref() {
            Some(s) if s.eq_ignore_ascii_case("tensorrt") => 2,
            Some(s) if s.eq_ignore_ascii_case("directml") => 1,
            _ => 0,
        };
        CACHED_UPSCALE_BACKEND.store(code, Ordering::Relaxed);
        LAST_UPSCALE_QUERY_SECS.store(now_unix, Ordering::Relaxed);
    }
    let label = match CACHED_UPSCALE_BACKEND.load(Ordering::Relaxed) {
        2 => "TensorRT",
        1 => "DirectML",
        _ => "AI Upscale",
    };
    Some(label)
}

fn prune_store_limits(store: &mut AnalyticsStore) {
    while store.daily.len() > MAX_DAILY_ENTRIES {
        if let Some(oldest) = store.daily.keys().next().cloned() {
            store.daily.remove(&oldest);
        } else {
            break;
        }
    }
    if store.media_items.len() > MAX_MEDIA_ITEMS {
        let mut keys_by_score: Vec<(String, u64, f64)> = store
            .media_items
            .iter()
            .map(|(k, v)| (k.clone(), v.last_played_at, v.watch_sec))
            .collect();
        keys_by_score.sort_by(|a, b| a.2.total_cmp(&b.2).then_with(|| a.1.cmp(&b.1)));
        let remove_count = store.media_items.len() - MAX_MEDIA_ITEMS;
        for (key, _, _) in keys_by_score.into_iter().take(remove_count) {
            store.media_items.remove(&key);
        }
    }
}

fn touch_timestamps(store: &mut AnalyticsStore, now_unix: u64) {
    if store.first_recorded_at.is_none() {
        store.first_recorded_at = Some(now_unix);
    }
    store.last_updated_at = Some(now_unix);
}

fn format_date_ymd(y: i64, m: u32, d: u32) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

/// Builds a contiguous list of `days` dates ending on today's local date.
fn build_recent_date_keys(days: usize) -> Vec<String> {
    let (y, m, d, _) = current_local_date_parts();
    let today_days = days_from_civil(y, m, d);
    let start_day = today_days - (days.saturating_sub(1) as i64);
    (start_day..=today_days)
        .map(|day_idx| {
            let (yy, mm, dd) = civil_from_days(day_idx);
            format_date_ymd(yy, mm, dd)
        })
        .collect()
}

#[inline]
fn resolve_cached_date<'a>(
    cached_ymd: &mut (i64, u32, u32),
    cached_key: &'a mut String,
    ymd: (i64, u32, u32),
) -> &'a str {
    if *cached_ymd != ymd || cached_key.is_empty() {
        *cached_ymd = ymd;
        *cached_key = format_date_ymd(ymd.0, ymd.1, ymd.2);
    }
    cached_key.as_str()
}

fn spawn_background_flush() {
    let spawned = std::thread::Builder::new()
        .name("lmpv-analytics-flush".to_string())
        .spawn(|| {
            let _guard = FlushFlightGuard;
            let snapshot = with_manager(|inner| {
                if !inner.state.dirty {
                    return None;
                }
                inner.state.dirty = false;
                inner.state.last_flush = Instant::now();
                Some(inner.state.store.clone())
            });
            if let Some(store) = snapshot {
                if let Ok(dir) = get_config_dir() {
                    if let Err(err) = write_store_to_dir(&dir, &store) {
                        crate::logging::log_warn("analytics", &err);
                    }
                }
            }
        });
    if spawned.is_err() {
        if let Some(mutex) = MANAGER.get() {
            let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
            guard.state.flush_in_flight = false;
        }
    }
}

/// Synchronously flushes accumulated analytics to `config/analytics.json` on exit.
pub fn flush_to_disk() {
    // Wait for any in-flight background write so exit doesn't cut it short mid-way.
    let _io_guard = FILE_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mutex) = MANAGER.get() else {
        return;
    };
    let snapshot = {
        let mut inner = mutex.lock().unwrap_or_else(|e| e.into_inner());
        if !inner.state.dirty {
            None
        } else {
            inner.state.dirty = false;
            inner.state.last_flush = Instant::now();
            Some(inner.state.store.clone())
        }
    };
    if let Some(store) = snapshot {
        if let Ok(dir) = get_config_dir() {
            if let Err(err) = write_store_to_dir_locked(&dir, &store) {
                crate::logging::log_warn("analytics", &err);
            }
        }
    }
}

/// Asynchronously initializes storage and records launch without delaying player startup.
pub fn on_app_launch(liquid_glass: bool) {
    LIQUID_GLASS_ACTIVE.store(liquid_glass, Ordering::Relaxed);
    let spawn_res = std::thread::Builder::new()
        .name("lmpv-analytics-init".to_string())
        .spawn(|| {
            record_app_launch_sync();
        });
    if spawn_res.is_err() {
        record_app_launch_sync();
    }
}

fn record_app_launch_sync() {
    let (y, m, d, _) = current_local_date_parts();
    let now_unix = unix_now_secs();
    with_manager(|inner| {
        if !inner.state.store.enabled {
            return;
        }
        let date_key =
            resolve_cached_date(&mut inner.cached_date_ymd, &mut inner.cached_date_key, (y, m, d));
        inner.state.store.launches = inner.state.store.launches.saturating_add(1);
        if let Some(day) = inner.state.store.daily.get_mut(date_key) {
            day.launches = day.launches.saturating_add(1);
        } else {
            inner.state.store.daily.insert(
                date_key.to_string(),
                DailyAnalytics {
                    launches: 1,
                    ..DailyAnalytics::default()
                },
            );
        }
        touch_timestamps(&mut inner.state.store, now_unix);
        prune_store_limits(&mut inner.state.store);
        inner.state.dirty = true;
    });
}

/// Updates the active `Liquid Glass` theme flag for mode-time tracking.
pub fn set_liquid_glass_active(active: bool) {
    LIQUID_GLASS_ACTIVE.store(active, Ordering::Relaxed);
}

/// Normalizes a track language code (ISO 639-1/2/BCP-47) into a unified 3-letter key.
pub fn normalize_language_code(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "und" || trimmed == "unknown" || trimmed == "none" {
        return "UND".to_string();
    }
    let primary = trimmed.split(['-', '_', ' ', '/']).next().unwrap_or("");
    match primary {
        "" | "und" => "UND".to_string(),
        "ja" | "jpn" | "jp" => "JPN".to_string(),
        "ru" | "rus" => "RUS".to_string(),
        "en" | "eng" => "ENG".to_string(),
        "uk" | "ukr" => "UKR".to_string(),
        "de" | "deu" | "ger" => "DEU".to_string(),
        "fr" | "fra" | "fre" => "FRA".to_string(),
        "ko" | "kor" => "KOR".to_string(),
        "zh" | "zho" | "chi" => "CHI".to_string(),
        "es" | "spa" => "SPA".to_string(),
        "it" | "ita" => "ITA".to_string(),
        "pt" | "por" => "POR".to_string(),
        "pl" | "pol" => "POL".to_string(),
        "tr" | "tur" => "TUR".to_string(),
        "ar" | "ara" => "ARA".to_string(),
        "kk" | "kaz" => "KAZ".to_string(),
        "be" | "bel" => "BEL".to_string(),
        other => other.chars().take(6).collect::<String>().to_ascii_uppercase(),
    }
}

/// Schedules polling of infrequent mpv FFI properties without holding the analytics mutex.
fn plan_metadata_probe(snapshot: &PlaybackState, session: &SessionTracker) -> MetadataProbePlan {
    let trimmed = snapshot.path.trim();
    if trimmed.is_empty() || session.current_path != trimmed {
        return MetadataProbePlan::default();
    }
    let now = Instant::now();
    let is_active = !snapshot.paused && !snapshot.eof_reached;
    let need_hwdec = if !session.metadata_sampled && session.last_hwdec_check.is_none() {
        snapshot.has_video
    } else if is_active && snapshot.has_video {
        session
            .last_hwdec_check
            .is_none_or(|prev| now.duration_since(prev).as_secs() >= HWDEC_PROBE_INTERVAL_SECS)
    } else {
        false
    };
    let need_codecs = !session.metadata_sampled
        && (snapshot.video_ready || (!snapshot.has_video && snapshot.duration > 0.0));

    let tracks_ready = snapshot.track_count > 0 || snapshot.video_ready || snapshot.duration > 0.0;
    let aid_changed = session.last_aid != snapshot.current_aid;
    let sid_changed = session.last_sid != snapshot.current_sid;
    let need_track_langs = tracks_ready && (aid_changed || sid_changed);
    let refresh_audio_codec = session.metadata_sampled && tracks_ready && aid_changed;

    MetadataProbePlan {
        need_hwdec,
        need_codecs,
        need_track_langs,
        refresh_audio_codec,
    }
}

/// Reads infrequent mpv properties (codecs, languages, and `hwdec-current`) outside `MANAGER` lock.
fn probe_mpv_metadata(
    mpv: &MpvManager,
    snapshot: &PlaybackState,
    plan: MetadataProbePlan,
) -> ProbedMetadata {
    let hwdec_active = if plan.need_hwdec {
        let hw = mpv
            .get_property_string("hwdec-current")
            .unwrap_or_else(|_| "no".to_string());
        Some(snapshot.has_video && !hw.trim().is_empty() && hw.trim() != "no")
    } else {
        None
    };

    let codecs = if plan.need_codecs {
        let (video_codec, resolution) = if snapshot.has_video {
            let raw_vc = mpv.get_property_string("video-codec").unwrap_or_default();
            (
                crate::commands::normalize_video_codec(&raw_vc),
                classify_resolution(snapshot.video_width, snapshot.video_height, true),
            )
        } else {
            (String::new(), "Audio")
        };
        let (raw_ac, _) = mpv.get_active_audio_info();
        Some((video_codec, normalize_audio_codec_short(&raw_ac), resolution))
    } else {
        None
    };

    let track_langs = if plan.need_track_langs {
        let (raw_al, raw_sl) = mpv.get_active_track_languages();
        let aid = snapshot.current_aid.trim();
        let sid = snapshot.current_sid.trim();
        let audio_lang = if !aid.is_empty() && aid != "no" {
            normalize_language_code(&raw_al)
        } else {
            String::new()
        };
        let sub_lang = if !sid.is_empty() && sid != "no" {
            normalize_language_code(&raw_sl)
        } else {
            String::new()
        };
        let updated_ac = if plan.refresh_audio_codec && !aid.is_empty() && aid != "no" {
            let (raw_ac, _) = mpv.get_active_audio_info();
            Some(normalize_audio_codec_short(&raw_ac))
        } else {
            None
        };
        Some((
            snapshot.current_aid.clone(),
            snapshot.current_sid.clone(),
            audio_lang,
            sub_lang,
            updated_ac,
        ))
    } else {
        None
    };

    ProbedMetadata {
        hwdec_active,
        codecs,
        track_langs,
    }
}

fn apply_probed_metadata(
    session: &mut SessionTracker,
    expected_path: &str,
    probed: ProbedMetadata,
    now_instant: Instant,
) {
    if session.current_path != expected_path {
        return;
    }
    if let Some(hwdec) = probed.hwdec_active {
        session.hwdec_active = hwdec;
        session.last_hwdec_check = Some(now_instant);
    }
    if let Some((video_codec, audio_codec, resolution)) = probed.codecs {
        session.video_codec = video_codec;
        session.audio_codec = audio_codec;
        session.resolution = resolution;
        session.metadata_sampled = true;
    }
    if let Some((aid, sid, audio_lang, sub_lang, updated_ac)) = probed.track_langs {
        session.last_aid = aid;
        session.last_sid = sid;
        session.audio_lang = audio_lang;
        session.sub_lang = sub_lang;
        if let Some(ac) = updated_ac {
            session.audio_codec = ac;
        }
    }
}

/// Registers opening a new file in the analytics session.
fn record_file_open(
    state: &mut AnalyticsState,
    trimmed_path: &str,
    snapshot: &PlaybackState,
    date_key: &str,
    now_instant: Instant,
    now_unix: u64,
) {
    let (title, container) = extract_title_and_container(trimmed_path);
    let key = normalize_media_key(trimmed_path);
    let res_label = classify_resolution(
        snapshot.video_width,
        snapshot.video_height,
        snapshot.has_video,
    );
    state.session = SessionTracker {
        current_path: trimmed_path.to_string(),
        current_key: key.clone(),
        container: container.clone(),
        resolution: res_label,
        last_dropped: snapshot.dropped_frames.max(0),
        last_tick: Some(now_instant),
        ..SessionTracker::default()
    };

    state.store.files_opened = state.store.files_opened.saturating_add(1);
    if let Some(cnt) = state.store.by_container.get_mut(&container) {
        *cnt += 1;
    } else {
        state.store.by_container.insert(container.clone(), 1);
    }
    if let Some(day) = state.store.daily.get_mut(date_key) {
        day.files_opened = day.files_opened.saturating_add(1);
    } else {
        state.store.daily.insert(
            date_key.to_string(),
            DailyAnalytics {
                files_opened: 1,
                ..DailyAnalytics::default()
            },
        );
    }

    if let Some(item) = state.store.media_items.get_mut(&key) {
        item.plays = item.plays.saturating_add(1);
        item.last_played_at = now_unix;
    } else {
        state.store.media_items.insert(
            key.clone(),
            MediaConsumptionItem {
                key,
                title,
                format: container,
                resolution: res_label.to_string(),
                plays: 1,
                watch_sec: 0.0,
                used_upscale: false,
                last_played_at: now_unix,
            },
        );
    }
    touch_timestamps(&mut state.store, now_unix);
    prune_store_limits(&mut state.store);
    state.dirty = true;
}

/// Applies a single playback state tick to the analytics store (extracted for testability).
#[allow(clippy::too_many_arguments)]
fn apply_tick_to_inner(
    state: &mut AnalyticsState,
    snapshot: &PlaybackState,
    upscale_backend: Option<&str>,
    liquid_glass: bool,
    date_key: &str,
    hour_idx: usize,
    now_instant: Instant,
    now_unix: u64,
) {
    if !state.store.enabled {
        state.session.last_tick = None;
        return;
    }

    let trimmed_path = snapshot.path.trim();
    if trimmed_path.is_empty() {
        state.session.current_path.clear();
        state.session.last_tick = None;
        return;
    }

    if state.session.current_path != trimmed_path {
        record_file_open(state, trimmed_path, snapshot, date_key, now_instant, now_unix);
        return;
    }

    let dt = state
        .session
        .last_tick
        .map(|prev| now_instant.duration_since(prev).as_secs_f64())
        .unwrap_or(0.0)
        .clamp(0.0, MAX_DELTA_TICK_SECS);
    state.session.last_tick = Some(now_instant);

    if snapshot.dropped_frames > state.session.last_dropped {
        let delta_drops = (snapshot.dropped_frames - state.session.last_dropped) as u64;
        state.store.total_dropped_frames =
            state.store.total_dropped_frames.saturating_add(delta_drops);
        state.dirty = true;
    }
    state.session.last_dropped = snapshot.dropped_frames.max(0);

    if !state.session.counted_completed
        && snapshot.duration > 10.0
        && (snapshot.eof_reached
            || (snapshot.position / snapshot.duration) >= COMPLETION_THRESHOLD_RATIO)
    {
        state.session.counted_completed = true;
        state.store.files_completed = state.store.files_completed.saturating_add(1);
        state.dirty = true;
    }

    if snapshot.paused || snapshot.eof_reached || dt <= 0.001 {
        return;
    }

    let is_video = snapshot.has_video;
    if is_video {
        state.store.total_watch_sec += dt;
        if state.session.hwdec_active {
            state.store.hwdec_sec += dt;
        } else {
            state.store.swdec_sec += dt;
        }
        let res_label = classify_resolution(snapshot.video_width, snapshot.video_height, true);
        state.session.resolution = res_label;
        add_map_f64(&mut state.store.by_resolution, res_label, dt);
        add_map_f64(&mut state.store.by_video_codec, &state.session.video_codec, dt);
    } else {
        state.store.total_listen_sec += dt;
        state.session.resolution = "Audio";
        add_map_f64(&mut state.store.by_resolution, "Audio", dt);
    }

    add_map_f64(&mut state.store.by_audio_codec, &state.session.audio_codec, dt);
    add_map_f64(&mut state.store.by_container_sec, &state.session.container, dt);

    let aid_trimmed = snapshot.current_aid.trim();
    if !aid_trimmed.is_empty() && aid_trimmed != "no" && !state.session.audio_lang.is_empty() {
        add_map_f64(&mut state.store.by_audio_language, &state.session.audio_lang, dt);
    }

    let sid_trimmed = snapshot.current_sid.trim();
    if !sid_trimmed.is_empty() && sid_trimmed != "no" {
        state.store.subtitles_watch_sec += dt;
        if !state.session.sub_lang.is_empty() {
            add_map_f64(&mut state.store.by_subtitle_language, &state.session.sub_lang, dt);
        }
    }
    if liquid_glass {
        state.store.liquid_glass_sec += dt;
    }
    if let Some(backend) = upscale_backend {
        state.store.upscale_watch_sec += dt;
        add_map_f64(&mut state.store.upscale_by_backend, backend, dt);
    }

    let speed = if snapshot.speed.is_finite() && snapshot.speed > 0.0 {
        snapshot.speed
    } else {
        1.0
    };
    state.store.speed_weighted_sum += dt * speed;
    state.store.speed_sample_sec += dt;

    if let Some(slot) = state.store.hourly_activity.get_mut(hour_idx) {
        *slot += dt;
    }

    if let Some(day) = state.store.daily.get_mut(date_key) {
        update_daily_counters(day, is_video, upscale_backend.is_some(), dt);
    } else {
        let mut day = DailyAnalytics::default();
        update_daily_counters(&mut day, is_video, upscale_backend.is_some(), dt);
        state.store.daily.insert(date_key.to_string(), day);
    }

    if let Some(item) = state.store.media_items.get_mut(&state.session.current_key) {
        item.watch_sec += dt;
        item.last_played_at = now_unix;
        if !state.session.resolution.is_empty()
            && state.session.resolution != "Unknown"
            && item.resolution != state.session.resolution
        {
            item.resolution = state.session.resolution.to_string();
        }
        if upscale_backend.is_some() {
            item.used_upscale = true;
        }
    }

    touch_timestamps(&mut state.store, now_unix);
    state.dirty = true;
}

/// Observes a playback tick without blocking video smoothness or upscaling.
pub fn observe_playback_tick(mpv: &MpvManager, snapshot: &PlaybackState) {
    if !ANALYTICS_ENABLED.load(Ordering::Relaxed) {
        return;
    }

    let is_playing = !snapshot.paused && !snapshot.eof_reached;
    let now_instant = Instant::now();
    let now_unix = unix_now_secs();
    let upscale_backend = resolve_upscale_backend(mpv.is_ai_upscale_active(), is_playing, now_unix);
    let (y, m, d, hour_idx) = current_local_date_parts();
    let liquid_glass = LIQUID_GLASS_ACTIVE.load(Ordering::Relaxed);

    let Some((probe_plan, should_flush)) = try_with_initialized_manager(|inner| {
        let date_key =
            resolve_cached_date(&mut inner.cached_date_ymd, &mut inner.cached_date_key, (y, m, d));
        apply_tick_to_inner(
            &mut inner.state,
            snapshot,
            upscale_backend,
            liquid_glass,
            date_key,
            hour_idx,
            now_instant,
            now_unix,
        );
        let plan = plan_metadata_probe(snapshot, &inner.state.session);
        let flush = inner.state.dirty
            && !inner.state.flush_in_flight
            && inner.state.last_flush.elapsed().as_secs() >= AUTO_FLUSH_INTERVAL_SECS;
        if flush {
            inner.state.flush_in_flight = true;
        }
        (plan, flush)
    }) else {
        return;
    };

    if probe_plan.need_hwdec || probe_plan.need_codecs || probe_plan.need_track_langs {
        let probed = probe_mpv_metadata(mpv, snapshot, probe_plan);
        let trimmed = snapshot.path.trim();
        let probe_now = Instant::now();
        try_with_initialized_manager(|inner| {
            apply_probed_metadata(&mut inner.state.session, trimmed, probed, probe_now);
        });
    }

    if should_flush {
        spawn_background_flush();
    }
}

fn build_breakdown_by_time(map: &BTreeMap<String, f64>, limit: usize) -> Vec<AnalyticsBreakdownRow> {
    let total: f64 = map.values().sum();
    let mut rows: Vec<AnalyticsBreakdownRow> = map
        .iter()
        .filter(|(_, &sec)| sec > 0.0)
        .map(|(key, &seconds)| AnalyticsBreakdownRow {
            key: key.clone(),
            seconds,
            count: 0,
            share_pct: if total > 0.0 { (seconds / total) * 100.0 } else { 0.0 },
        })
        .collect();
    rows.sort_by(|a, b| b.seconds.total_cmp(&a.seconds));
    rows.truncate(limit);
    rows
}

fn build_container_breakdown(
    counts: &BTreeMap<String, u64>,
    secs: &BTreeMap<String, f64>,
    limit: usize,
) -> Vec<AnalyticsBreakdownRow> {
    let total_sec: f64 = secs.values().sum();
    let total_cnt: u64 = counts.values().sum();
    let mut rows: Vec<AnalyticsBreakdownRow> = counts
        .iter()
        .map(|(key, &count)| {
            let seconds = secs.get(key).copied().unwrap_or(0.0);
            let share_pct = if total_sec > 0.0 {
                (seconds / total_sec) * 100.0
            } else if total_cnt > 0 {
                (count as f64 / total_cnt as f64) * 100.0
            } else {
                0.0
            };
            AnalyticsBreakdownRow {
                key: key.clone(),
                seconds,
                count,
                share_pct,
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        b.seconds
            .total_cmp(&a.seconds)
            .then_with(|| b.count.cmp(&a.count))
    });
    rows.truncate(limit);
    rows
}

/// Builds a summary from a store reference without cloning the full history.
fn build_summary_from_store(store: &AnalyticsStore, date_keys: Vec<String>) -> AnalyticsSummary {
    let total_playback_sec = store.total_watch_sec + store.total_listen_sec;
    let completion_rate_pct = if store.files_opened > 0 {
        ((store.files_completed as f64 / store.files_opened as f64) * 100.0).min(100.0)
    } else {
        0.0
    };
    let upscale_share_pct = if store.total_watch_sec > 0.0 {
        ((store.upscale_watch_sec / store.total_watch_sec) * 100.0).min(100.0)
    } else {
        0.0
    };
    let dec_total = store.hwdec_sec + store.swdec_sec;
    let hwdec_share_pct = if dec_total > 0.0 {
        (store.hwdec_sec / dec_total) * 100.0
    } else {
        0.0
    };
    let average_speed = if store.speed_sample_sec > 0.0 {
        store.speed_weighted_sum / store.speed_sample_sec
    } else {
        1.0
    };

    let daily_series = date_keys
        .into_iter()
        .map(|date| {
            let entry = store.daily.get(&date);
            DailyActivityPoint {
                date,
                video_sec: entry.map_or(0.0, |e| e.video_sec),
                audio_sec: entry.map_or(0.0, |e| e.audio_sec),
                upscale_sec: entry.map_or(0.0, |e| e.upscale_sec),
                files_opened: entry.map_or(0, |e| e.files_opened),
                launches: entry.map_or(0, |e| e.launches),
            }
        })
        .collect();

    let mut top_refs: Vec<&MediaConsumptionItem> = store.media_items.values().collect();
    top_refs.sort_by(|a, b| {
        b.watch_sec
            .total_cmp(&a.watch_sec)
            .then_with(|| b.plays.cmp(&a.plays))
            .then_with(|| b.last_played_at.cmp(&a.last_played_at))
    });
    let top_media = top_refs.into_iter().cloned().collect();
    let lmpv_theme_sec = (total_playback_sec - store.liquid_glass_sec).max(0.0);

    AnalyticsSummary {
        enabled: store.enabled,
        first_recorded_at: store.first_recorded_at,
        last_updated_at: store.last_updated_at,
        launches: store.launches,
        total_playback_sec,
        total_watch_sec: store.total_watch_sec,
        total_listen_sec: store.total_listen_sec,
        files_opened: store.files_opened,
        files_completed: store.files_completed,
        completion_rate_pct,
        upscale_watch_sec: store.upscale_watch_sec,
        upscale_share_pct,
        hwdec_sec: store.hwdec_sec,
        swdec_sec: store.swdec_sec,
        hwdec_share_pct,
        subtitles_watch_sec: store.subtitles_watch_sec,
        liquid_glass_sec: store.liquid_glass_sec,
        lmpv_theme_sec,
        total_dropped_frames: store.total_dropped_frames,
        average_speed,
        daily_series,
        hourly_activity: store.hourly_activity.clone(),
        resolutions: build_breakdown_by_time(&store.by_resolution, 6),
        video_codecs: build_breakdown_by_time(&store.by_video_codec, 6),
        audio_codecs: build_breakdown_by_time(&store.by_audio_codec, 6),
        audio_languages: build_breakdown_by_time(&store.by_audio_language, 6),
        subtitle_languages: build_breakdown_by_time(&store.by_subtitle_language, 6),
        containers: build_container_breakdown(&store.by_container, &store.by_container_sec, 8),
        upscale_backends: build_breakdown_by_time(&store.upscale_by_backend, 4),
        top_media,
    }
}

/// Builds an aggregated analytics summary for the "System" tab.
pub fn get_summary(days: usize) -> AnalyticsSummary {
    let clamped_days = days.clamp(7, 90);
    let date_keys = build_recent_date_keys(clamped_days);
    with_manager(|inner| build_summary_from_store(&inner.state.store, date_keys))
}

/// Enables or disables analytics collection and persists the flag immediately.
pub fn set_enabled(enabled: bool) -> Result<(), String> {
    ANALYTICS_ENABLED.store(enabled, Ordering::Relaxed);
    let snapshot = with_manager(|inner| {
        inner.state.store.enabled = enabled;
        inner.state.dirty = false;
        inner.state.last_flush = Instant::now();
        inner.state.store.clone()
    });
    if let Ok(dir) = get_config_dir() {
        write_store_to_dir(&dir, &snapshot)?;
    }
    Ok(())
}

/// Resets all accumulated statistics while preserving the `enabled` flag.
pub fn reset_all() -> Result<(), String> {
    let snapshot = with_manager(|inner| {
        let enabled = inner.state.store.enabled;
        inner.state.store = AnalyticsStore {
            enabled,
            ..AnalyticsStore::default()
        };
        inner.state.session = SessionTracker::default();
        inner.state.dirty = false;
        inner.state.last_flush = Instant::now();
        inner.state.store.clone()
    });
    if let Ok(dir) = get_config_dir() {
        write_store_to_dir(&dir, &snapshot)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn sample_state_container() -> AnalyticsState {
        AnalyticsState {
            store: AnalyticsStore::default(),
            session: SessionTracker::default(),
            dirty: false,
            last_flush: Instant::now(),
            flush_in_flight: false,
        }
    }

    fn sample_playback_state(path: &str, paused: bool, pos: f64, dur: f64) -> PlaybackState {
        PlaybackState {
            position: pos,
            duration: dur,
            frame: 120,
            paused,
            speed: 1.5,
            volume: 80.0,
            audio_bitrate: 192_000.0,
            video_bitrate: 5_000_000.0,
            dropped_frames: 2,
            stream_pos: 1024.0,
            path: path.to_string(),
            video_width: 1920,
            video_height: 1080,
            source_video_width: 1920,
            source_video_height: 1080,
            video_track: Some(true),
            has_video: true,
            video_ready: true,
            current_aid: "1".to_string(),
            current_sid: "1".to_string(),
            current_vid: "1".to_string(),
            track_count: 3,
            eof_reached: false,
        }
    }

    #[test]
    fn resolution_classification_covers_all_tiers() {
        assert_eq!(classify_resolution(3840, 2160, true), "4K UHD");
        assert_eq!(classify_resolution(2560, 1440, true), "1440p QHD");
        assert_eq!(classify_resolution(1920, 1080, true), "1080p FHD");
        assert_eq!(classify_resolution(1280, 720, true), "720p HD");
        assert_eq!(classify_resolution(640, 480, true), "SD");
        assert_eq!(classify_resolution(0, 0, false), "Audio");
    }

    #[test]
    fn tick_accumulates_video_upscale_drops_and_completion() {
        let mut state = sample_state_container();
        let t0 = Instant::now();
        let snap1 = sample_playback_state(r"D:\Anime\Episode01.mkv", false, 10.0, 100.0);
        apply_tick_to_inner(&mut state, &snap1, Some("TensorRT"), true, "2026-12-03", 21, t0, 1_000);
        assert_eq!(state.store.files_opened, 1);
        assert_eq!(state.store.by_container.get("MKV"), Some(&1));

        state.session.video_codec = "H265/HEVC".to_string();
        state.session.hwdec_active = true;

        let mut snap2 = sample_playback_state(r"D:\Anime\Episode01.mkv", false, 81.0, 100.0);
        snap2.dropped_frames = 5;
        apply_tick_to_inner(
            &mut state,
            &snap2,
            Some("TensorRT"),
            true,
            "2026-12-03",
            21,
            t0 + Duration::from_secs(1),
            1_001,
        );

        assert!((state.store.total_watch_sec - 1.0).abs() < 1e-6);
        assert!((state.store.upscale_watch_sec - 1.0).abs() < 1e-6);
        assert!((state.store.hwdec_sec - 1.0).abs() < 1e-6);
        assert!((state.store.subtitles_watch_sec - 1.0).abs() < 1e-6);
        assert!((state.store.liquid_glass_sec - 1.0).abs() < 1e-6);
        assert_eq!(state.store.total_dropped_frames, 3);
        assert_eq!(state.store.files_completed, 1);
        assert_eq!(state.store.by_video_codec.get("H265/HEVC"), Some(&1.0));
    }

    #[test]
    fn paused_and_disabled_ticks_do_not_add_playback_time() {
        let mut state = sample_state_container();
        let t0 = Instant::now();
        let open = sample_playback_state(r"D:\Music\Track.flac", false, 0.0, 200.0);
        apply_tick_to_inner(&mut state, &open, None, false, "2026-12-03", 10, t0, 1_000);

        let paused = sample_playback_state(r"D:\Music\Track.flac", true, 5.0, 200.0);
        apply_tick_to_inner(
            &mut state,
            &paused,
            None,
            false,
            "2026-12-03",
            10,
            t0 + Duration::from_secs(2),
            1_002,
        );
        assert!((state.store.total_watch_sec).abs() < 1e-9);
        assert!((state.store.total_listen_sec).abs() < 1e-9);

        state.store.enabled = false;
        let playing = sample_playback_state(r"D:\Music\Track.flac", false, 15.0, 200.0);
        apply_tick_to_inner(
            &mut state,
            &playing,
            None,
            false,
            "2026-12-03",
            10,
            t0 + Duration::from_secs(3),
            1_003,
        );
        assert!((state.store.total_listen_sec).abs() < 1e-9);
    }

    #[test]
    fn audio_track_accumulates_listen_sec_and_cached_date_updates_cleanly() {
        let mut state = sample_state_container();
        let mut audio = sample_playback_state(r"D:\Music\Lossless.flac", false, 10.0, 240.0);
        audio.has_video = false;
        audio.video_width = 0;
        audio.video_height = 0;
        audio.current_sid = "no".to_string();

        let t0 = Instant::now();
        apply_tick_to_inner(&mut state, &audio, None, false, "2026-12-03", 8, t0, 1_000);
        apply_tick_to_inner(
            &mut state,
            &audio,
            None,
            false,
            "2026-12-03",
            8,
            t0 + Duration::from_secs(2),
            1_002,
        );
        assert!((state.store.total_listen_sec - 2.0).abs() < 1e-6);
        assert!((state.store.total_watch_sec).abs() < 1e-9);
        assert_eq!(state.store.by_resolution.get("Audio"), Some(&2.0));

        let mut ymd = (2026, 12, 3);
        let mut cached = "2026-12-03".to_string();
        assert_eq!(resolve_cached_date(&mut ymd, &mut cached, (2026, 12, 3)), "2026-12-03");
        assert_eq!(resolve_cached_date(&mut ymd, &mut cached, (2026, 12, 4)), "2026-12-04");
    }

    #[test]
    fn recent_date_keys_builds_contiguous_range() {
        let keys = build_recent_date_keys(14);
        assert_eq!(keys.len(), 14);
        for pair in keys.windows(2) {
            assert!(pair[0] < pair[1]);
        }
    }

    #[test]
    fn normalize_video_codec_map_merges_legacy_and_canonical_duplicates() {
        let mut map = BTreeMap::new();
        map.insert("H.264 / AVC / MPEG-4 AVC / MPEG-4 PART 10".to_string(), 60.0);
        map.insert("H264/AVC".to_string(), 14.0);
        map.insert("HEVC".to_string(), 24.0);

        assert!(normalize_video_codec_map(&mut map));
        assert_eq!(map.len(), 2);
        assert_eq!(map.get("H264/AVC"), Some(&74.0));
        assert_eq!(map.get("H265/HEVC"), Some(&24.0));
    }

    #[test]
    fn language_normalization_and_accumulation_works() {
        assert_eq!(normalize_language_code("ja"), "JPN");
        assert_eq!(normalize_language_code("jpn"), "JPN");
        assert_eq!(normalize_language_code("ru-RU"), "RUS");
        assert_eq!(normalize_language_code("en-US"), "ENG");
        assert_eq!(normalize_language_code(""), "UND");

        let mut state = sample_state_container();
        let t0 = Instant::now();
        let snap1 = sample_playback_state(r"D:\Anime\Ep01.mkv", false, 10.0, 100.0);
        apply_tick_to_inner(&mut state, &snap1, None, false, "2026-12-03", 20, t0, 1_000);
        state.session.audio_lang = "JPN".to_string();
        state.session.sub_lang = "RUS".to_string();

        let snap2 = sample_playback_state(r"D:\Anime\Ep01.mkv", false, 12.0, 100.0);
        apply_tick_to_inner(
            &mut state,
            &snap2,
            None,
            false,
            "2026-12-03",
            20,
            t0 + Duration::from_secs(2),
            1_002,
        );
        assert_eq!(state.store.by_audio_language.get("JPN"), Some(&2.0));
        assert_eq!(state.store.by_subtitle_language.get("RUS"), Some(&2.0));

        let mut snap3 = sample_playback_state(r"D:\Anime\Ep01.mkv", false, 14.0, 100.0);
        snap3.current_sid = "no".to_string();
        apply_tick_to_inner(
            &mut state,
            &snap3,
            None,
            false,
            "2026-12-03",
            20,
            t0 + Duration::from_secs(4),
            1_004,
        );
        assert_eq!(state.store.by_audio_language.get("JPN"), Some(&4.0));
        assert_eq!(state.store.by_subtitle_language.get("RUS"), Some(&2.0));
    }
}
