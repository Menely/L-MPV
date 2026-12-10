use crate::commands::{get_app_dir, types::escape_mpv_path, PlayerState};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Instant,
};
use tauri::State;

const SCRIPT: &str = "lmpv_liquid_glass";
const READY: &str = "user-data/lmpv-liquid-glass-ready";
const SUPPORTED: &str = "user-data/lmpv-liquid-glass-supported";
const VIDEO_BOUNDS: &str = "user-data/lmpv-liquid-glass-video-bounds";
const HASH_FILE: &str = ".assets-hash";
const SUPPORTED_REFRESH_MS: u128 = 80;
const ASSETS: &[(&str, &str)] = &[
    (
        "lmpv_liquid_glass.lua",
        include_str!("liquid_glass/lmpv_liquid_glass.lua"),
    ),
    ("glass.lua", include_str!("liquid_glass/glass.lua")),
    (
        "floating_glass.glsl",
        include_str!("liquid_glass/floating_glass.glsl"),
    ),
];

/// Flag to re-verify Liquid Glass cache after manual cache clearing by the user.
static NEEDS_ASSETS_VERIFY: AtomicBool = AtomicBool::new(false);

/// Signals the Liquid Glass module that files in `data/cache/liquid_glass` may have been deleted.
pub fn mark_assets_stale() {
    NEEDS_ASSETS_VERIFY.store(true, Ordering::Release);
}

/// State of the embedded Liquid Glass Lua module and GLSL shader.
pub struct LiquidGlassState {
    ready: bool,
    supported: bool,
    video_bounds: Option<[f64; 4]>,
    last_viewport: (u64, u64),
    last_supported_check: Option<Instant>,
    display_sync_active: Option<bool>,
}

/// Parses active video frame bounds string `left,top,right,bottom` from the mpv Lua module.
fn parse_video_bounds(raw: &str) -> Option<[f64; 4]> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.split(',').filter_map(|p| p.trim().parse::<f64>().ok());
    let left = parts.next()?;
    let top = parts.next()?;
    let right = parts.next()?;
    let bottom = parts.next()?;
    if !(left.is_finite() && top.is_finite() && right.is_finite() && bottom.is_finite()) {
        return None;
    }
    if right <= left || bottom <= top {
        return None;
    }
    Some([
        left.clamp(0.0, 1.0),
        top.clamp(0.0, 1.0),
        right.clamp(0.0, 1.0),
        bottom.clamp(0.0, 1.0),
    ])
}

/// Storage for Liquid Glass state in Tauri managed state.
#[derive(Default)]
pub struct LiquidGlass(Mutex<Option<LiquidGlassState>>);

/// Computes combined BLAKE3 hash of all embedded Liquid Glass files for cache validation.
fn compute_assets_hash() -> String {
    let mut hasher = blake3::Hasher::new();
    for (name, contents) in ASSETS {
        hasher.update(name.as_bytes());
        hasher.update(&[0]);
        hasher.update(contents.as_bytes());
        hasher.update(&[0]);
    }
    hasher.finalize().to_hex().to_string()
}

/// Returns the path to the persistent portable Liquid Glass asset cache inside `data/cache/liquid_glass`.
fn portable_cache_dir() -> Result<PathBuf, String> {
    Ok(get_app_dir()?.join("data").join("cache").join("liquid_glass"))
}

/// Verifies freshness of the Liquid Glass cache in the target directory and writes only missing
/// or modified files. A stable path allows `libplacebo` to reuse compiled shaders from `data/cache/shaders`.
fn ensure_assets_cached_in(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;

    let expected_hash = compute_assets_hash();
    let hash_path = directory.join(HASH_FILE);
    let saved_hash = fs::read_to_string(&hash_path).unwrap_or_default();
    let all_present = ASSETS.iter().all(|(name, contents)| {
        let path = directory.join(name);
        fs::metadata(&path)
            .map(|meta| meta.is_file() && meta.len() == contents.len() as u64)
            .unwrap_or(false)
    });

    if all_present && saved_hash.trim() == expected_hash {
        NEEDS_ASSETS_VERIFY.store(false, Ordering::Release);
        return Ok(());
    }

    // Remove hash marker before overwriting so an incomplete cache isn't treated as valid after a crash.
    let _ = fs::remove_file(&hash_path);
    for (name, contents) in ASSETS {
        let target = directory.join(name);
        let temp = directory.join(format!("{name}.tmp"));
        if let Err(error) = fs::write(&temp, contents) {
            let _ = fs::remove_file(&temp);
            return Err(error.to_string());
        }
        if let Err(error) = fs::rename(&temp, &target) {
            let _ = fs::remove_file(&temp);
            return Err(error.to_string());
        }
    }
    fs::write(&hash_path, expected_hash.as_bytes()).map_err(|error| error.to_string())?;
    NEEDS_ASSETS_VERIFY.store(false, Ordering::Release);
    Ok(())
}

fn ensure_assets_cached() -> Result<PathBuf, String> {
    let directory = portable_cache_dir()?;
    ensure_assets_cached_in(&directory)?;
    Ok(directory)
}

fn install(player: &PlayerState) -> Result<PathBuf, String> {
    let directory = ensure_assets_cached()?;
    let path = directory.join(format!("{SCRIPT}.lua"));
    player.mpv.command(&format!(
        "load-script \"{}\"",
        escape_mpv_path(&path.to_string_lossy())
    ))?;
    Ok(directory)
}

/// Preloads the Lua controller and registers the Liquid Glass shader on player startup
/// so opening a video avoids copying and cold-init overhead.
pub fn prewarm_liquid_glass(
    player: &PlayerState,
    glass: &LiquidGlass,
    use_display_sync: bool,
) {
    let Ok(mut guard) = glass.0.lock() else {
        eprintln!("[LiquidGlass] Не удалось заблокировать состояние для предзагрузки");
        return;
    };
    if guard.is_some() {
        return;
    }
    match install(player) {
        Ok(_) => {
            let ready = player.mpv.get_property_string(READY).is_ok();
            *guard = Some(LiquidGlassState {
                ready,
                supported: false,
                video_bounds: None,
                last_viewport: (0, 0),
                last_supported_check: None,
                display_sync_active: Some(use_display_sync),
            });
            println!("[LiquidGlass] Кэш проверен и скрипт предзагружен");
        }
        Err(error) => {
            eprintln!("[LiquidGlass] Ошибка предзагрузки кэша Liquid Glass: {error}");
        }
    }
}

/// Sends glass surface geometry and blur parameters to the mpv Lua script.
#[tauri::command]
pub async fn configure_liquid_glass(
    player: State<'_, PlayerState>,
    glass: State<'_, LiquidGlass>,
    options: Option<Value>,
) -> Result<Value, String> {
    let is_active_request = options
        .as_ref()
        .and_then(|v| v.get("active"))
        .and_then(|v| v.as_bool())
        == Some(true);

    if is_active_request && NEEDS_ASSETS_VERIFY.load(Ordering::Acquire) {
        if let Err(e) = ensure_assets_cached() {
            crate::logging::log_warn(
                "liquid-glass",
                &format!("shader asset cache verification failed: {e}"),
            );
        }
    }

    let is_ready = {
        let mut guard = glass.0.lock().map_err(|error| error.to_string())?;
        if guard.is_none() {
            if !is_active_request {
                return Ok(json!({ "ready": true, "supported": false }));
            }
            install(&player)?;
            let ready = player.mpv.get_property_string(READY).is_ok();
            *guard = Some(LiquidGlassState {
                ready,
                supported: false,
                video_bounds: None,
                last_viewport: (0, 0),
                last_supported_check: None,
                display_sync_active: None,
            });
        }
        guard.as_ref().map(|s| s.ready).unwrap_or(false)
    };

    // The load-script command returns before Lua handlers are registered,
    // so on initial init wait for Lua script readiness within this same call
    // to avoid losing the first geometry packet when opening a video.
    if !is_ready {
        let mut ready_now = player.mpv.get_property_string(READY).is_ok();
        if !ready_now {
            for _ in 0..20 {
                tokio::time::sleep(std::time::Duration::from_millis(4)).await;
                if player.mpv.get_property_string(READY).is_ok() {
                    ready_now = true;
                    break;
                }
            }
        }
        if !ready_now {
            return Ok(json!({ "ready": false, "supported": false }));
        }
        if let Ok(mut guard) = glass.0.lock() {
            if let Some(state) = guard.as_mut() {
                state.ready = true;
            }
        }
    }

    let payload = options.unwrap_or(Value::Null);
    let wants_display_sync = payload.get("active").and_then(|v| v.as_bool()) == Some(true);
    let should_update_display_sync = {
        let guard = glass.0.lock().map_err(|error| error.to_string())?;
        guard
            .as_ref()
            .and_then(|s| s.display_sync_active)
            != Some(wants_display_sync)
    };
    if should_update_display_sync {
        let pairs = if wants_display_sync {
            [("interpolation", "no"), ("video-sync", "display-resample"), ("blend-subtitles", "yes")].as_slice()
        } else {
            [("video-sync", "audio"), ("blend-subtitles", "no")].as_slice()
        };
        for (key, value) in pairs {
            if let Err(e) = player.mpv.set_property_string(key, value) {
                crate::logging::log_warn_throttled(
                    "liquid-glass",
                    &format!("display sync switch failed ({key}={value}): {e}"),
                    300,
                );
                break;
            }
        }
        if let Ok(mut guard) = glass.0.lock() {
            if let Some(state) = guard.as_mut() {
                state.display_sync_active = Some(wants_display_sync);
            }
        }
    }

    let json = payload.to_string();
    if json.len() > 24576 {
        return Err("Некорректные параметры Liquid Glass".into());
    }
    let argument = serde_json::to_string(&json).map_err(|error| error.to_string())?;
    player
        .mpv
        .command(&format!("script-message-to {SCRIPT} config {argument}"))?;

    let viewport_w = payload.get("viewportW").and_then(|v| v.as_u64()).unwrap_or(0);
    let viewport_h = payload.get("viewportH").and_then(|v| v.as_u64()).unwrap_or(0);
    let force_bounds = payload.get("forceBounds").and_then(|v| v.as_bool()) == Some(true);

    // Minimize synchronous mpv property reads during rapid preview card movement:
    // while shader hasn't confirmed support yet (at video start), check every time;
    // on window resize or explicit request, update immediately;
    // otherwise re-check at most once per SUPPORTED_REFRESH_MS (80 ms).
    let should_refresh_supported = {
        let guard = glass.0.lock().map_err(|error| error.to_string())?;
        guard
            .as_ref()
            .map(|s| {
                !s.supported
                    || force_bounds
                    || s.last_viewport != (viewport_w, viewport_h)
                    || s.last_supported_check
                        .map(|t| t.elapsed().as_millis() >= SUPPORTED_REFRESH_MS)
                        .unwrap_or(true)
            })
            .unwrap_or(true)
    };

    let (supported, video_bounds) = if should_refresh_supported {
        let mut fresh = match player.mpv.get_property_bool(SUPPORTED) {
            Ok(v) => v,
            Err(e) => {
                crate::logging::log_warn_throttled(
                    "liquid-glass",
                    &format!("support flag read failed: {e}"),
                    300,
                );
                false
            }
        };
        if !fresh && is_active_request {
            tokio::time::sleep(std::time::Duration::from_millis(4)).await;
            fresh = player
                .mpv
                .get_property_bool(SUPPORTED)
                .unwrap_or(false);
        }
        let fresh_bounds = if fresh {
            match player.mpv.get_property_string(VIDEO_BOUNDS) {
                Ok(raw) => match parse_video_bounds(&raw) {
                    Some(b) => Some(b),
                    None => {
                        crate::logging::log_warn_throttled(
                            "liquid-glass",
                            &format!("unparsable video bounds: {raw}"),
                            300,
                        );
                        None
                    }
                },
                Err(e) => {
                    crate::logging::log_warn_throttled(
                        "liquid-glass",
                        &format!("video bounds read failed: {e}"),
                        300,
                    );
                    None
                }
            }
        } else {
            None
        };
        if is_active_request && !fresh {
            crate::logging::log_warn_throttled(
                "liquid-glass",
                "glass requested but vo reports no support (audio-only, rotated video, or non-gpu-next renderer?)",
                300,
            );
        }
        if let Ok(mut guard) = glass.0.lock() {
            if let Some(state) = guard.as_mut() {
                state.supported = fresh;
                state.video_bounds = fresh_bounds;
                state.last_viewport = (viewport_w, viewport_h);
                state.last_supported_check = Some(Instant::now());
            }
        }
        (fresh, fresh_bounds)
    } else {
        glass
            .0
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| (s.supported, s.video_bounds)))
            .unwrap_or((false, None))
    };

    Ok(json!({
        "ready": true,
        "supported": supported,
        "videoBounds": video_bounds
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_assets_cache_writes_and_validates_hash() {
        let dir = std::env::temp_dir().join(format!("lmpv-glass-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        ensure_assets_cached_in(&dir).expect("Первичная запись кэша Liquid Glass");
        assert!(dir.join(HASH_FILE).is_file());
        for (name, contents) in ASSETS {
            let saved = fs::read_to_string(dir.join(name)).expect("Файл ассета должен существовать");
            assert_eq!(saved, *contents);
        }

        // Subsequent call with unchanged hash and intact files must succeed without rewriting.
        ensure_assets_cached_in(&dir).expect("Повторная валидация кэша Liquid Glass");

        // When one of the files is corrupted, the cache must self-heal.
        fs::remove_file(dir.join("glass.lua")).unwrap();
        ensure_assets_cached_in(&dir).expect("Восстановление удалённого файла кэша Liquid Glass");
        assert!(dir.join("glass.lua").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_valid_video_bounds_and_rejects_invalid() {
        assert_eq!(
            parse_video_bounds("\"0.00000,0.12500,1.00000,0.87500\""),
            Some([0.0, 0.125, 1.0, 0.875])
        );
        assert_eq!(
            parse_video_bounds("-0.1, 0.0, 1.2, 1.0"),
            Some([0.0, 0.0, 1.0, 1.0])
        );
        assert_eq!(parse_video_bounds(""), None);
        assert_eq!(parse_video_bounds("0.5,0.5,0.5,1.0"), None);
        assert_eq!(parse_video_bounds("abc,0.1,0.9,1.0"), None);
    }
}
