use crate::commands::{get_app_dir, types::escape_mpv_path, PlayerState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::State;

const SCRIPT: &str = "lmpv_liquid_glass";
const READY: &str = "user-data/lmpv-liquid-glass-ready";
const STATE_JSON: &str = "user-data/lmpv-liquid-glass-state";
const HASH_FILE: &str = ".assets-hash";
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

/// Monotonic configuration sequence counter tying Lua state confirmation to a specific command.
static NEXT_CONFIG_SEQ: AtomicU64 = AtomicU64::new(1);

/// Signals the Liquid Glass module that files in `data/cache/liquid_glass` may have been deleted.
pub fn mark_assets_stale() {
    NEEDS_ASSETS_VERIFY.store(true, Ordering::Release);
}

/// Saved baseline values for mpv playback properties overridden by Liquid Glass display sync.
#[derive(Clone, Debug)]
struct DisplaySyncBaseline {
    interpolation: String,
    video_sync: String,
    blend_subtitles: String,
}

impl Default for DisplaySyncBaseline {
    fn default() -> Self {
        Self {
            interpolation: "no".to_string(),
            video_sync: "audio".to_string(),
            blend_subtitles: "no".to_string(),
        }
    }
}

/// Structured Lua state snapshot parsed from `user-data/lmpv-liquid-glass-state`.
#[derive(Clone, Debug, Default)]
struct LuaGlassSnapshot {
    seq: u64,
    vo_supported: bool,
    shader_loaded: bool,
    shader_active: bool,
    warming: bool,
    video_bounds: Option<[f64; 4]>,
    reason: String,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLuaGlassSnapshot {
    #[serde(default)]
    seq: u64,
    #[serde(default)]
    vo_supported: bool,
    #[serde(default)]
    shader_loaded: bool,
    #[serde(default)]
    shader_active: bool,
    #[serde(default)]
    warming: bool,
    #[serde(default)]
    video_bounds: Option<[f64; 4]>,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    error: Option<String>,
}

/// State of the embedded Liquid Glass Lua module and GLSL shader.
pub struct LiquidGlassState {
    ready: bool,
    display_sync_active: Option<bool>,
    baseline: DisplaySyncBaseline,
    baseline_captured: bool,
}

/// Minimal property read/write abstraction over mpv so transactional updates and rollback
/// can be verified deterministically in unit tests without a live libmpv handle.
trait MpvPropertyAccess {
    fn read_prop(&self, key: &str) -> Result<String, String>;
    fn write_prop(&self, key: &str, value: &str) -> Result<(), String>;
}

struct PlayerMpvAccess<'src>(&'src PlayerState);

impl MpvPropertyAccess for PlayerMpvAccess<'_> {
    fn read_prop(&self, key: &str) -> Result<String, String> {
        self.0
            .mpv
            .get_property_string(key)
            .map(|v| v.trim().trim_matches('"').to_string())
    }

    fn write_prop(&self, key: &str, value: &str) -> Result<(), String> {
        self.0.mpv.set_property_string(key, value)
    }
}

#[derive(Debug)]
struct DisplaySyncFailure {
    failed_key: &'static str,
    failed_value: String,
    error: String,
    rollback_errors: Vec<String>,
}

fn sanitize_bounds_array(bounds: [f64; 4]) -> Option<[f64; 4]> {
    let [left, top, right, bottom] = bounds;
    if !(left.is_finite() && top.is_finite() && right.is_finite() && bottom.is_finite()) {
        return None;
    }
    let bounds = [
        left.clamp(0.0, 1.0),
        top.clamp(0.0, 1.0),
        right.clamp(0.0, 1.0),
        bottom.clamp(0.0, 1.0),
    ];
    (bounds[2] > bounds[0] && bounds[3] > bounds[1]).then_some(bounds)
}

/// Parses the JSON state published by `glass.lua` in `user-data/lmpv-liquid-glass-state`.
fn parse_state_snapshot(raw: &str) -> Option<LuaGlassSnapshot> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let json_text = if trimmed.starts_with('"') {
        serde_json::from_str::<String>(trimmed).ok()?
    } else {
        trimmed.to_string()
    };
    let parsed: RawLuaGlassSnapshot = serde_json::from_str(&json_text).ok()?;
    let valid_bounds = parsed.video_bounds.and_then(sanitize_bounds_array);
    let effective_active = parsed.shader_active && parsed.vo_supported && parsed.shader_loaded && valid_bounds.is_some();
    Some(LuaGlassSnapshot {
        seq: parsed.seq,
        vo_supported: parsed.vo_supported,
        shader_loaded: parsed.shader_loaded,
        shader_active: effective_active,
        warming: parsed.warming,
        video_bounds: if effective_active { valid_bounds } else { None },
        reason: if parsed.reason.is_empty() {
            if effective_active {
                "active".to_string()
            } else {
                "inactive".to_string()
            }
        } else {
            parsed.reason
        },
        error: parsed.error.filter(|s| !s.trim().is_empty()),
    })
}

/// Applies the Liquid Glass display-sync property set atomically, rolling back already-mutated
/// properties if a later `set_property_string` call fails.
fn apply_display_sync_transaction<P: MpvPropertyAccess>(
    mpv: &P,
    enable: bool,
    baseline: &mut DisplaySyncBaseline,
    baseline_captured: &mut bool,
) -> Result<(), DisplaySyncFailure> {
    let prev_interp = mpv
        .read_prop("interpolation")
        .unwrap_or_else(|_| baseline.interpolation.clone());
    let prev_vsync = mpv
        .read_prop("video-sync")
        .unwrap_or_else(|_| baseline.video_sync.clone());
    let prev_blend = mpv
        .read_prop("blend-subtitles")
        .unwrap_or_else(|_| baseline.blend_subtitles.clone());

    if enable && !*baseline_captured {
        // Capture pre-glass baseline only when not already in display-resample mode
        if prev_vsync != "display-resample" || prev_blend != "yes" {
            baseline.interpolation = prev_interp.clone();
            baseline.video_sync = prev_vsync.clone();
            baseline.blend_subtitles = prev_blend.clone();
        }
        *baseline_captured = true;
    }

    let targets: [(&'static str, String, String); 3] = if enable {
        [
            ("interpolation", "no".to_string(), prev_interp),
            ("video-sync", "display-resample".to_string(), prev_vsync),
            ("blend-subtitles", "yes".to_string(), prev_blend),
        ]
    } else {
        [
            ("interpolation", baseline.interpolation.clone(), prev_interp),
            ("video-sync", baseline.video_sync.clone(), prev_vsync),
            ("blend-subtitles", baseline.blend_subtitles.clone(), prev_blend),
        ]
    };

    let mut applied: Vec<(&'static str, String)> = Vec::with_capacity(3);
    for (key, target_val, prev_val) in targets {
        if prev_val == target_val {
            continue;
        }
        if let Err(err) = mpv.write_prop(key, &target_val) {
            let mut rollback_errors = Vec::new();
            for (rb_key, rb_val) in applied.into_iter().rev() {
                if let Err(rb_err) = mpv.write_prop(rb_key, &rb_val) {
                    rollback_errors.push(format!("{rb_key}={rb_val}: {rb_err}"));
                }
            }
            return Err(DisplaySyncFailure {
                failed_key: key,
                failed_value: target_val,
                error: err,
                rollback_errors,
            });
        }
        applied.push((key, prev_val));
    }

    if !enable {
        *baseline_captured = false;
    }
    Ok(())
}

fn check_actual_display_sync<P: MpvPropertyAccess>(mpv: &P, expected_enabled: bool) -> Option<bool> {
    let vsync = mpv.read_prop("video-sync").ok()?;
    let blend = mpv.read_prop("blend-subtitles").ok()?;
    let interp = mpv.read_prop("interpolation").ok()?;
    let is_glass_mode = vsync == "display-resample" && blend == "yes" && interp == "no";
    let is_audio_mode = vsync == "audio" && blend == "no";
    if expected_enabled && is_glass_mode {
        Some(true)
    } else if !expected_enabled && is_audio_mode {
        Some(false)
    } else {
        None
    }
}

/// Storage for Liquid Glass state in Tauri managed state.
#[derive(Default)]
pub struct LiquidGlass {
    state: Mutex<Option<LiquidGlassState>>,
    configure_lock: tokio::sync::Mutex<()>,
}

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

fn read_lua_snapshot(player: &PlayerState) -> LuaGlassSnapshot {
    player
        .mpv
        .get_property_string(STATE_JSON)
        .ok()
        .and_then(|raw| parse_state_snapshot(&raw))
        .unwrap_or_default()
}

fn matches_request(snapshot: &LuaGlassSnapshot, request_seq: u64) -> bool {
    snapshot.seq == request_seq && snapshot.reason != "shader-options-pending"
}

async fn await_lua_snapshot(
    request_seq: u64,
    mut read_snapshot: impl FnMut() -> LuaGlassSnapshot,
) -> LuaGlassSnapshot {
    let mut snapshot = read_snapshot();
    for _ in 0..12 {
        if matches_request(&snapshot, request_seq) {
            return snapshot;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
        snapshot = read_snapshot();
    }
    if matches_request(&snapshot, request_seq) {
        return snapshot;
    }
    // An unacknowledged request has no usable bounds, even if Lua is still
    // reporting a successful configuration from the preceding video.
    LuaGlassSnapshot {
        warming: true,
        reason: "configuration-pending".to_string(),
        ..LuaGlassSnapshot::default()
    }
}

fn reconcile_display_sync(
    player: &PlayerState,
    glass: &LiquidGlass,
    target_enabled: bool,
) {
    let (needs_apply, mut baseline, mut baseline_captured) = {
        let Ok(guard) = glass.state.lock() else {
            return;
        };
        let Some(state) = guard.as_ref() else {
            return;
        };
        if state.display_sync_active == Some(target_enabled) {
            return;
        }
        (true, state.baseline.clone(), state.baseline_captured)
    };
    if !needs_apply {
        return;
    }

    let access = PlayerMpvAccess(player);
    match apply_display_sync_transaction(&access, target_enabled, &mut baseline, &mut baseline_captured) {
        Ok(()) => {
            if let Ok(mut guard) = glass.state.lock() {
                if let Some(state) = guard.as_mut() {
                    state.display_sync_active = Some(target_enabled);
                    state.baseline = baseline;
                    state.baseline_captured = baseline_captured;
                }
            }
        }
        Err(failure) => {
            crate::logging::log_warn_throttled(
                "liquid-glass",
                &format!(
                    "display sync switch failed ({}={}): {}",
                    failure.failed_key, failure.failed_value, failure.error
                ),
                300,
            );
            if !failure.rollback_errors.is_empty() {
                crate::logging::log_error(
                    "liquid-glass",
                    &format!(
                        "display sync rollback failed after {} error: {}",
                        failure.failed_key,
                        failure.rollback_errors.join("; ")
                    ),
                );
            }
            if let Ok(mut guard) = glass.state.lock() {
                if let Some(state) = guard.as_mut() {
                    // Mark dirty so the next sync reconciles rather than caching a false success flag.
                    state.display_sync_active = None;
                }
            }
        }
    }
}

/// Preloads the Lua controller and registers the Liquid Glass shader on player startup
/// so opening a video avoids copying and cold-init overhead.
pub fn prewarm_liquid_glass(
    player: &PlayerState,
    glass: &LiquidGlass,
    use_display_sync: bool,
) {
    let Ok(mut guard) = glass.state.lock() else {
        eprintln!("[LiquidGlass] Failed to lock state for prewarm");
        return;
    };
    if guard.is_some() {
        return;
    }
    match install(player) {
        Ok(_) => {
            let ready = player.mpv.get_property_string(READY).is_ok();
            let access = PlayerMpvAccess(player);
            let verified_sync = check_actual_display_sync(&access, use_display_sync);
            *guard = Some(LiquidGlassState {
                ready,
                display_sync_active: verified_sync,
                baseline: DisplaySyncBaseline::default(),
                baseline_captured: verified_sync == Some(true),
            });
            println!("[LiquidGlass] Asset cache verified and Lua controller preloaded");
        }
        Err(error) => {
            eprintln!("[LiquidGlass] Failed to prewarm Liquid Glass cache: {error}");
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
    let _configure = glass.configure_lock.lock().await;
    let is_active_request = options
        .as_ref()
        .and_then(|v| v.get("active"))
        .and_then(Value::as_bool)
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
        let mut guard = glass.state.lock().map_err(|error| error.to_string())?;
        if guard.is_none() {
            if !is_active_request {
                return Ok(json!({
                    "ready": true,
                    "supported": false,
                    "voSupported": false,
                    "shaderLoaded": false,
                    "shaderActive": false,
                    "warming": false,
                    "videoBounds": Value::Null,
                }));
            }
            install(&player)?;
            let ready = player.mpv.get_property_string(READY).is_ok();
            *guard = Some(LiquidGlassState {
                ready,
                display_sync_active: None,
                baseline: DisplaySyncBaseline::default(),
                baseline_captured: false,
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
                tokio::time::sleep(Duration::from_millis(4)).await;
                if player.mpv.get_property_string(READY).is_ok() {
                    ready_now = true;
                    break;
                }
            }
        }
        if !ready_now {
            return Ok(json!({
                "ready": false,
                "supported": false,
                "voSupported": false,
                "shaderLoaded": false,
                "shaderActive": false,
                "warming": true,
                "videoBounds": Value::Null,
            }));
        }
        if let Ok(mut guard) = glass.state.lock() {
            if let Some(state) = guard.as_mut() {
                state.ready = true;
            }
        }
    }

    let request_seq = NEXT_CONFIG_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut payload = options.unwrap_or_else(|| json!({}));
    let media_epoch = payload.get("mediaEpoch").and_then(Value::as_u64).unwrap_or(0);

    if let Some(obj) = payload.as_object_mut() {
        obj.insert("seq".to_string(), json!(request_seq));
    }

    let json_payload = payload.to_string();
    if json_payload.len() > 24576 {
        return Err("Invalid Liquid Glass configuration payload size".into());
    }
    let argument = serde_json::to_string(&json_payload).map_err(|error| error.to_string())?;
    player
        .mpv
        .command(&format!("script-message-to {SCRIPT} config {argument}"))?;

    if !is_active_request {
        reconcile_display_sync(&player, &glass, false);
        return Ok(json!({
            "ready": true,
            "supported": false,
            "voSupported": false,
            "shaderLoaded": false,
            "shaderActive": false,
            "warming": false,
            "videoBounds": Value::Null,
            "seq": request_seq,
            "mediaEpoch": media_epoch,
            "reason": "disabled",
        }));
    }

    let snapshot = await_lua_snapshot(request_seq, || read_lua_snapshot(&player)).await;
    if let Some(ref err_msg) = snapshot.error {
        crate::logging::log_warn_throttled(
            "liquid-glass",
            &format!("shader state error ({}): {err_msg}", snapshot.reason),
            300,
        );
    }

    // Coordinate mpv playback properties with confirmed Glass support without thrashing mid-warmup:
    // - active shader -> display-resample + blend-subtitles=yes
    // - definitively unsupported (audio-only, rotated, non-gpu-next, shader error) -> restore audio sync
    // - warming -> hold current mode until vo/video-out-params finish initializing
    if snapshot.shader_active {
        reconcile_display_sync(&player, &glass, true);
    } else if !snapshot.warming {
        reconcile_display_sync(&player, &glass, false);
    }

    Ok(json!({
        "ready": true,
        "supported": snapshot.shader_active,
        "voSupported": snapshot.vo_supported,
        "shaderLoaded": snapshot.shader_loaded,
        "shaderActive": snapshot.shader_active,
        "warming": snapshot.warming,
        "videoBounds": snapshot.video_bounds,
        "seq": snapshot.seq,
        "mediaEpoch": media_epoch,
        "reason": snapshot.reason,
        "error": snapshot.error,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    struct MockMpv {
        props: RefCell<HashMap<String, String>>,
        fail_on_write: HashMap<(String, String), String>,
    }

    impl MockMpv {
        fn new() -> Self {
            let mut props = HashMap::new();
            props.insert("interpolation".to_string(), "no".to_string());
            props.insert("video-sync".to_string(), "audio".to_string());
            props.insert("blend-subtitles".to_string(), "no".to_string());
            Self {
                props: RefCell::new(props),
                fail_on_write: HashMap::new(),
            }
        }

        fn prop(&self, key: &str) -> String {
            self.props.borrow().get(key).cloned().unwrap_or_default()
        }
    }

    impl MpvPropertyAccess for MockMpv {
        fn read_prop(&self, key: &str) -> Result<String, String> {
            self.props
                .borrow()
                .get(key)
                .cloned()
                .ok_or_else(|| format!("missing {key}"))
        }

        fn write_prop(&self, key: &str, value: &str) -> Result<(), String> {
            if let Some(err) = self.fail_on_write.get(&(key.to_string(), value.to_string())) {
                return Err(err.clone());
            }
            self.props
                .borrow_mut()
                .insert(key.to_string(), value.to_string());
            Ok(())
        }
    }

    #[test]
    fn portable_assets_cache_writes_and_validates_hash() {
        let dir = std::env::temp_dir().join(format!("lmpv-glass-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        ensure_assets_cached_in(&dir).expect("initial Liquid Glass cache write");
        assert!(dir.join(HASH_FILE).is_file());
        for (name, contents) in ASSETS {
            let saved = fs::read_to_string(dir.join(name)).expect("cached asset file must exist");
            assert_eq!(saved, *contents);
        }

        ensure_assets_cached_in(&dir).expect("idempotent Liquid Glass cache validation");

        fs::remove_file(dir.join("glass.lua")).expect("remove test asset");
        ensure_assets_cached_in(&dir).expect("self-heal missing Liquid Glass cache asset");
        assert!(dir.join("glass.lua").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clamps_and_validates_video_bounds() {
        assert_eq!(
            sanitize_bounds_array([0.0, 0.125, 1.0, 0.875]),
            Some([0.0, 0.125, 1.0, 0.875])
        );
        assert_eq!(
            sanitize_bounds_array([-0.1, 0.0, 1.2, 1.0]),
            Some([0.0, 0.0, 1.0, 1.0])
        );
        assert_eq!(sanitize_bounds_array([0.5, 0.5, 0.5, 1.0]), None);
        assert_eq!(sanitize_bounds_array([1.2, 0.0, 1.8, 1.0]), None);
        assert_eq!(sanitize_bounds_array([f64::NAN, 0.0, 1.0, 1.0]), None);
    }

    #[test]
    fn waits_for_current_ack_and_discards_stale_bounds_on_timeout() {
        let stale = LuaGlassSnapshot {
            seq: 7,
            shader_active: true,
            video_bounds: Some([0.0, 0.125, 1.0, 0.875]),
            ..LuaGlassSnapshot::default()
        };
        let pending = LuaGlassSnapshot {
            seq: 8,
            reason: "shader-options-pending".into(),
            ..LuaGlassSnapshot::default()
        };
        let confirmed = LuaGlassSnapshot {
            seq: 8,
            shader_active: true,
            video_bounds: Some([0.0, 0.0, 1.0, 1.0]),
            ..LuaGlassSnapshot::default()
        };
        tauri::async_runtime::block_on(async {
            let mut replies = [stale.clone(), pending, confirmed].into_iter();
            let current = await_lua_snapshot(8, || replies.next().unwrap()).await;
            assert!(current.shader_active);
            assert_eq!(current.video_bounds, Some([0.0, 0.0, 1.0, 1.0]));

            let timed_out = await_lua_snapshot(8, || stale.clone()).await;
            assert!(timed_out.warming);
            assert!(!timed_out.shader_active);
            assert_eq!(timed_out.video_bounds, None);
        });
    }

    #[test]
    fn parses_lua_state_snapshot_and_requires_valid_bounds_for_active_shader() {
        let active = parse_state_snapshot(
            r#"{"seq":7,"voSupported":true,"shaderLoaded":true,"shaderActive":true,"warming":false,"videoBounds":[0.0,0.1,1.0,0.9],"reason":"active"}"#,
        )
        .expect("Valid active snapshot");
        assert_eq!(active.seq, 7);
        assert!(active.shader_active);
        assert_eq!(active.video_bounds, Some([0.0, 0.1, 1.0, 0.9]));

        // Even if Lua reported shaderActive=true without valid bounds, Rust must downgrade it to false.
        let missing_bounds = parse_state_snapshot(
            r#"{"seq":8,"voSupported":true,"shaderLoaded":true,"shaderActive":true,"warming":false,"videoBounds":null,"reason":"dimensions-warming"}"#,
        )
        .expect("Snapshot without bounds");
        assert!(!missing_bounds.shader_active);
        assert_eq!(missing_bounds.video_bounds, None);
    }

    #[test]
    fn display_sync_transaction_rolls_back_on_partial_failure_and_restores_on_disable() {
        let mut mock = MockMpv::new();
        mock.props
            .borrow_mut()
            .insert("interpolation".to_string(), "yes".to_string());
        mock.fail_on_write.insert(
            ("blend-subtitles".to_string(), "yes".to_string()),
            "property unavailable".to_string(),
        );

        let mut baseline = DisplaySyncBaseline::default();
        let mut captured = false;

        let err = apply_display_sync_transaction(&mock, true, &mut baseline, &mut captured)
            .expect_err("Partial failure on 3rd property must fail");
        assert_eq!(err.failed_key, "blend-subtitles");
        assert!(err.rollback_errors.is_empty());
        // Already-mutated `interpolation` and `video-sync` must be rolled back!
        assert_eq!(mock.prop("interpolation"), "yes");
        assert_eq!(mock.prop("video-sync"), "audio");
        assert_eq!(mock.prop("blend-subtitles"), "no");

        // Once the fault clears, enabling succeeds and disabling restores original baseline.
        mock.fail_on_write.clear();
        apply_display_sync_transaction(&mock, true, &mut baseline, &mut captured)
            .expect("Full enable succeeds");
        assert_eq!(mock.prop("interpolation"), "no");
        assert_eq!(mock.prop("video-sync"), "display-resample");
        assert_eq!(mock.prop("blend-subtitles"), "yes");

        apply_display_sync_transaction(&mock, false, &mut baseline, &mut captured)
            .expect("Disable restores baseline");
        assert_eq!(mock.prop("interpolation"), "yes");
        assert_eq!(mock.prop("video-sync"), "audio");
        assert_eq!(mock.prop("blend-subtitles"), "no");
    }
}
