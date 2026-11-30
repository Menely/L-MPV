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

#[cfg_attr(target_os = "linux", allow(dead_code))]
const SCRIPT: &str = "lmpv_liquid_glass";
#[cfg_attr(target_os = "linux", allow(dead_code))]
const READY: &str = "user-data/lmpv-liquid-glass-ready";
#[cfg_attr(target_os = "linux", allow(dead_code))]
const SUPPORTED: &str = "user-data/lmpv-liquid-glass-supported";
#[cfg_attr(target_os = "linux", allow(dead_code))]
const VIDEO_BOUNDS: &str = "user-data/lmpv-liquid-glass-video-bounds";
const HASH_FILE: &str = ".assets-hash";
#[cfg_attr(target_os = "linux", allow(dead_code))]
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

/// Флаг повторной проверки кэша Liquid Glass после ручной очистки кэша пользователем.
static NEEDS_ASSETS_VERIFY: AtomicBool = AtomicBool::new(false);

/// Сигнализирует модулю Liquid Glass о том, что файлы в `data/cache/liquid_glass` могли быть удалены.
pub fn mark_assets_stale() {
    NEEDS_ASSETS_VERIFY.store(true, Ordering::Release);
}

/// Состояние встроенного Lua-модуля и GLSL-шейдера Liquid Glass.
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub struct LiquidGlassState {
    ready: bool,
    supported: bool,
    video_bounds: Option<[f64; 4]>,
    last_viewport: (u64, u64),
    last_supported_check: Option<Instant>,
    display_sync_active: Option<bool>,
}

/// Разбирает строку границ активного видеокадра `left,top,right,bottom` из Lua-модуля mpv.
#[cfg_attr(target_os = "linux", allow(dead_code))]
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

/// Хранилище состояния Liquid Glass в managed state Tauri.
#[derive(Default)]
pub struct LiquidGlass(Mutex<Option<LiquidGlassState>>);

/// Вычисляет суммарный BLAKE3-хэш всех встроенных файлов Liquid Glass для валидации кэша.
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

/// Возвращает путь к постоянному портативному кэшу ассетов Liquid Glass внутри `data/cache/liquid_glass`.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn portable_cache_dir() -> Result<PathBuf, String> {
    Ok(get_app_dir()?.join("data").join("cache").join("liquid_glass"))
}

/// Проверяет актуальность кэша Liquid Glass в заданном каталоге и записывает только отсутствующие
/// или изменившиеся файлы. Стабильный путь позволяет `libplacebo` повторно использовать
/// скомпилированный кэш шейдеров из `data/cache/shaders`.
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

    // Удаляем маркер хэша до перезаписи, чтобы неполный кэш не считался валидным после сбоя.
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

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn ensure_assets_cached() -> Result<PathBuf, String> {
    let directory = portable_cache_dir()?;
    ensure_assets_cached_in(&directory)?;
    Ok(directory)
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn install(player: &PlayerState) -> Result<PathBuf, String> {
    let directory = ensure_assets_cached()?;
    let path = directory.join(format!("{SCRIPT}.lua"));
    player.mpv.command(&format!(
        "load-script \"{}\"",
        escape_mpv_path(&path.to_string_lossy())
    ))?;
    Ok(directory)
}

#[cfg(target_os = "linux")]
fn configure_linux_glass(
    player: &PlayerState,
    payload: &Value,
    is_active_request: bool,
) -> Value {
    use crate::linux_video::glass_gl::{
        current_video_metrics, update_glass_uniforms, LinuxGlassUniforms, MAX_SLOTS,
    };

    let _ = player;
    if !crate::linux_video::is_glass_pipeline_ready() {
        let _ = update_glass_uniforms(LinuxGlassUniforms::default());
        return json!({ "ready": true, "supported": false, "videoBounds": Value::Null });
    }

    let force_bounds = payload.get("forceBounds").and_then(|v| v.as_bool()) == Some(true);
    let metrics = current_video_metrics();
    if (!metrics.valid && is_active_request) || force_bounds {
        crate::linux_video::notify_video_layout_changed();
    }

    let supported = metrics.valid && metrics.rotate_ok && metrics.w > 0.0 && metrics.h > 0.0;
    if !supported {
        if update_glass_uniforms(LinuxGlassUniforms::default()) {
            crate::linux_video::request_redraw();
        }
        return json!({ "ready": true, "supported": false, "videoBounds": Value::Null });
    }

    // OpenGL-шейдер на Linux обрабатывает всё окно GtkGLArea целиком (включая чёрные полосы
    // и аппаратный Ambient/AmbiLight), поэтому возвращаем [0,0,1,1] без CSS-швов data-lg-bar.
    let full_bounds = [0.0f32, 0.0, 1.0, 1.0];

    if !is_active_request {
        if update_glass_uniforms(LinuxGlassUniforms::default()) {
            crate::linux_video::request_redraw();
        }
        return json!({ "ready": true, "supported": true, "videoBounds": full_bounds });
    }

    let big_w = metrics.w;
    let big_h = metrics.h;
    let vw_css = payload
        .get("viewportW")
        .and_then(|v| v.as_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(big_w);
    let vh_css = payload
        .get("viewportH")
        .and_then(|v| v.as_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(big_h);
    let raw_sx = big_w / vw_css;
    let raw_sy = big_h / vh_css;
    let base_dpr = payload
        .get("dpr")
        .and_then(|v| v.as_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(raw_sy);
    let in_sync =
        ((raw_sx - base_dpr).abs() / base_dpr < 0.04) && ((raw_sy - base_dpr).abs() / base_dpr < 0.04);
    let sy = if in_sync { raw_sy } else { base_dpr };

    let blur = (payload.get("blur").and_then(|v| v.as_f64()).unwrap_or(90.0).clamp(0.0, 100.0) / 100.0) as f32;
    let ref_deg = payload.get("refraction").and_then(|v| v.as_f64()).unwrap_or(5.0).clamp(0.0, 10.0);
    let ref_scale = if ref_deg <= 5.0 { ref_deg * 0.2 } else { 1.0 + (ref_deg - 5.0) * 0.24 } as f32;
    let disp_deg = payload.get("dispersion").and_then(|v| v.as_f64()).unwrap_or(5.0).clamp(0.0, 10.0);
    let disp_scale = if disp_deg <= 5.0 { disp_deg * 0.2 } else { 1.0 + (disp_deg - 5.0) * 0.24 } as f32;

    let mut uniforms = LinuxGlassUniforms {
        active: false,
        blur,
        refraction: ref_scale,
        dispersion: disp_scale,
        unit: (sy / big_h) as f32,
        top_y: 0.0,
        top_h: 0.0,
        top_a: 0.0,
        tint: [0.0; 4],
        slot_count: 0,
        slot_rect: [[0.0; 4]; MAX_SLOTS],
        slot_meta: [[0.0; 4]; MAX_SLOTS],
    };

    let mut overlaps = false;
    if let Some(surfaces) = payload.get("surfaces").and_then(|v| v.as_array()) {
        for rect in surfaces.iter().take(MAX_SLOTS) {
            let rx = rect.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let ry = rect.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let rw = rect.get("w").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let rh = rect.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if rw <= 0.0 || rh <= 0.0 {
                continue;
            }
            let (sx, sy_px, sw, mut sh);
            if in_sync {
                sx = rx * big_w;
                sy_px = ry * big_h;
                sw = rw * big_w;
                sh = rh * big_h;
            } else {
                let w_px = (rw * vw_css) * sy;
                let h_px = (rh * vh_css) * sy;
                sh = h_px;
                if ry + rh > 0.65 {
                    let bottom_margin = (1.0 - (ry + rh)) * vh_css * sy;
                    sy_px = big_h - bottom_margin - sh;
                } else if ry < 0.35 {
                    sy_px = (ry * vh_css) * sy;
                } else {
                    sy_px = (big_h - sh) * 0.5;
                }
                if rw > 0.82 {
                    let left_margin = (rx * vw_css) * sy;
                    let right_margin = (1.0 - (rx + rw)) * vw_css * sy;
                    sx = left_margin;
                    sw = (big_w - left_margin - right_margin).max(1.0);
                } else if rx + rw > 0.85 && rx > 0.40 {
                    sw = w_px;
                    let right_margin = (1.0 - (rx + rw)) * vw_css * sy;
                    sx = big_w - right_margin - sw;
                } else if ((rx + rw * 0.5) - 0.5).abs() < 0.08 {
                    sw = w_px;
                    sx = (big_w - sw) * 0.5;
                } else {
                    sw = w_px;
                    sx = (rx * vw_css) * sy;
                }
            }
            let sr = rect.get("r").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0) * sy;
            let docked_bottom = rect.get("dockedBottom").and_then(|v| v.as_bool()).unwrap_or(false);
            if docked_bottom && sr > 0.0 {
                sh += sr;
            }
            let nx = sx / big_w;
            let ny = sy_px / big_h;
            let nw = sw / big_w;
            let nh = sh / big_h;
            let nr = sr / big_h;
            let na = rect.get("a").and_then(|v| v.as_f64()).unwrap_or(1.0).clamp(0.0, 1.0);
            let nf = rect.get("f").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 2.0);
            if na > 0.005 && nx < 1.0 && ny < 1.0 && nx + nw > 0.0 && ny + nh > 0.0 {
                overlaps = true;
                let idx = uniforms.slot_count;
                uniforms.slot_rect[idx] = [nx as f32, ny as f32, nw as f32, nh as f32];
                uniforms.slot_meta[idx] = [nr as f32, na as f32, nf as f32, 0.0];
                uniforms.slot_count += 1;
            }
        }
    }

    if let Some(top_blur) = payload.get("topBlur").and_then(|v| v.as_object()) {
        let th = top_blur.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if th > 0.0 {
            let ty = top_blur.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let ta = top_blur.get("a").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0);
            let ty_px = if in_sync { ty * big_h } else { ty * vh_css * sy };
            let th_px = if in_sync { th * big_h } else { th * vh_css * sy };
            let ny_t = ty_px / big_h;
            let nh_t = th_px / big_h;
            if ta > 0.005 && ny_t < 1.0 && ny_t + nh_t > 0.0 {
                overlaps = true;
                uniforms.top_y = ny_t as f32;
                uniforms.top_h = nh_t as f32;
                uniforms.top_a = ta as f32;
            }
        }
    }

    if let Some(tint) = payload.get("tint").and_then(|v| v.as_object()) {
        uniforms.tint = [
            tint.get("r").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0) as f32,
            tint.get("g").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0) as f32,
            tint.get("b").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0) as f32,
            tint.get("a").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0) as f32,
        ];
    }

    uniforms.active = overlaps;
    if update_glass_uniforms(uniforms) {
        crate::linux_video::request_redraw();
    }

    json!({
        "ready": true,
        "supported": true,
        "videoBounds": full_bounds
    })
}

/// Предзагружает Lua-контроллер и регистрирует шейдер Liquid Glass при старте плеера,
/// чтобы при открытии видео не тратить время на копирование и холодную инициализацию.
pub fn prewarm_liquid_glass(
    player: &PlayerState,
    glass: &LiquidGlass,
    use_display_sync: bool,
) {
    #[cfg(target_os = "linux")]
    {
        let _ = (player, use_display_sync);
        if let Ok(mut guard) = glass.0.lock() {
            if guard.is_none() {
                *guard = Some(LiquidGlassState {
                    ready: true,
                    supported: false,
                    video_bounds: None,
                    last_viewport: (0, 0),
                    last_supported_check: None,
                    display_sync_active: Some(use_display_sync),
                });
            }
        }
        return;
    }
    #[cfg(not(target_os = "linux"))]
    {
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
}

/// Передаёт геометрию стеклянных поверхностей и параметры размытия в Lua-скрипт mpv.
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

    #[cfg(target_os = "linux")]
    {
        let _ = glass;
        let payload = options.unwrap_or(Value::Null);
        return Ok(configure_linux_glass(&player, &payload, is_active_request));
    }

    #[cfg(not(target_os = "linux"))]
    {

    if is_active_request && NEEDS_ASSETS_VERIFY.load(Ordering::Acquire) {
        let _ = ensure_assets_cached();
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

    // Команда load-script возвращается до регистрации обработчиков Lua,
    // поэтому при первой инициализации ожидаем готовности Lua-скрипта в рамках этого же вызова,
    // чтобы не терять первый пакет геометрии при открытии видео.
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
        if wants_display_sync {
            let _ = player.mpv.set_property_string("interpolation", "no");
            let _ = player.mpv.set_property_string("video-sync", "display-resample");
            let _ = player.mpv.set_property_string("blend-subtitles", "yes");
        } else {
            let _ = player.mpv.set_property_string("video-sync", "audio");
            let _ = player.mpv.set_property_string("blend-subtitles", "no");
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

    // Минимизируем синхронные чтения свойств mpv при быстром движении карточки превью:
    // пока шейдер ещё не подтвердил поддержку (при старте видео), проверяем каждый раз;
    // при изменении размера окна или принудительном запросе обновляем сразу;
    // в остальное время перепроверяем не чаще раза в SUPPORTED_REFRESH_MS (80 мс).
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
        let mut fresh = player
            .mpv
            .get_property_bool(SUPPORTED)
            .unwrap_or(false);
        if !fresh && is_active_request {
            tokio::time::sleep(std::time::Duration::from_millis(4)).await;
            fresh = player
                .mpv
                .get_property_bool(SUPPORTED)
                .unwrap_or(false);
        }
        let fresh_bounds = if fresh {
            player
                .mpv
                .get_property_string(VIDEO_BOUNDS)
                .ok()
                .and_then(|raw| parse_video_bounds(&raw))
        } else {
            None
        };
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

        // Повторный вызов при неизменённом хэше и наличии файлов должен сразу проходить без перезаписи.
        ensure_assets_cached_in(&dir).expect("Повторная валидация кэша Liquid Glass");

        // При повреждении одного из файлов кэш обязан восстановиться.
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
