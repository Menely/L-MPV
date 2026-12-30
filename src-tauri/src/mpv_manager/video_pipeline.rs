//! Video pipeline configuration: HDR, dithering, debanding, latency,
//! deinterlacing, hardware decoding, demuxer cache, and AI upscaling.

use super::*;
use crate::hdr_display::{
    detect_display_hdr_for_hwnd, resolve_hdr_config,
    sanitize_tone_mapping_setting, DisplayHdrStatus, HdrTargetMode,
};
use std::sync::atomic::Ordering;

/// Runtime HDR / Dolby Vision state tracked by `MpvManager`.
#[derive(Debug, Clone, Default)]
pub(super) struct HdrPipelineState {
    pub mode: HdrTargetMode,
    pub display: DisplayHdrStatus,
    pub tone_mapping_pref: Option<&'static str>,
    pub dv_safe_mode: bool,
}

/// State of the `@aji` AnimeJaNai video filter inside mpv's `vf` property.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AjiFilterState {
    Missing,
    Enabled,
    Disabled,
}

/// Strips Windows verbatim prefixes (`\\?\`, `//?/`, `\\?\UNC\`, `//?/UNC/`)
/// and converts path separators to forward slashes for mpv filter options.
fn normalize_mpv_filter_path(raw: &str) -> String {
    let slash = raw.replace('\\', "/");
    if let Some(rest) = slash
        .strip_prefix("//?/UNC/")
        .or_else(|| slash.strip_prefix("//?/unc/"))
    {
        format!("//{rest}")
    } else if let Some(rest) = slash.strip_prefix("//?/") {
        rest.to_string()
    } else {
        slash
    }
}

/// Parses a single non-JSON mpv filter entry (e.g. `@aji:animejanai=slot=1` or `!@aji:animejanai=...`).
fn match_legacy_aji_entry(entry: &str) -> Option<AjiFilterState> {
    let trimmed = entry.trim();
    let (disabled, body) = match trimmed.strip_prefix('!') {
        Some(rest) => (true, rest.trim_start()),
        None => (false, trimmed),
    };
    let is_aji = body.starts_with("@aji:")
        || body == "@aji"
        || body.starts_with("animejanai=")
        || body.starts_with("animejanai:")
        || body == "animejanai";
    if is_aji {
        Some(if disabled {
            AjiFilterState::Disabled
        } else {
            AjiFilterState::Enabled
        })
    } else {
        None
    }
}

/// Parses mpv's `vf` property value (JSON array or legacy string) to detect
/// whether `@aji` is missing, active, or auto-disabled after a runtime failure.
pub(super) fn parse_aji_filter_state(vf_raw: &str) -> AjiFilterState {
    let trimmed = vf_raw.trim();
    if trimmed.is_empty() || trimmed == "[]" {
        return AjiFilterState::Missing;
    }

    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(items) = value.as_array() {
            for item in items {
                let label = item.get("label").and_then(|v| v.as_str()).unwrap_or("");
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if label == "aji" || name == "animejanai" {
                    let enabled = item.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                    return if enabled {
                        AjiFilterState::Enabled
                    } else {
                        AjiFilterState::Disabled
                    };
                }
            }
            return AjiFilterState::Missing;
        }
    }

    // Split legacy comma-separated filters while ignoring commas inside quotes.
    let mut in_quotes = false;
    let mut start = 0;
    for (idx, ch) in trimmed.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ',' if !in_quotes => {
                if let Some(state) = match_legacy_aji_entry(&trimmed[start..idx]) {
                    return state;
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    if let Some(state) = match_legacy_aji_entry(&trimmed[start..]) {
        return state;
    }
    AjiFilterState::Missing
}

impl MpvManager {
    pub(super) unsafe fn set_option(api: &MpvApi, handle: *mut MpvHandle, name: &str, value: &str) {
        if let (Ok(c_name), Ok(c_value)) = (CString::new(name), CString::new(value)) {
            (api.set_option_string)(handle, c_name.as_ptr(), c_value.as_ptr());
        }
    }

    /// Helper: returns debanding parameters for a preset name.
    ///
    /// Presets: `"light"` — subtle (for scenes with mild banding),
    /// `"balanced"` — balanced (opt-in default),
    /// `"strong"` — maximum (only for heavy banding, may lose fine detail).
    pub(super) fn deband_preset_values(preset: &str) -> (u8, u16, u8, u16) {
        // Returns (iterations, threshold, range, grain)
        match preset {
            "light" => (1, 32, 12, 16),
            "strong" => (2, 64, 16, 32),
            _ => (1, 48, 16, 32), // "balanced" — default
        }
    }

    /// Initializes the cached HDR pipeline state after `mpv_initialize`.
    pub(super) fn init_hdr_pipeline_state(
        &self,
        mode: HdrTargetMode,
        display: DisplayHdrStatus,
        tone_mapping_pref: Option<&str>,
    ) {
        let mut guard = self
            .hdr_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.mode = mode;
        guard.display = display;
        guard.tone_mapping_pref = tone_mapping_pref.and_then(|curve| sanitize_tone_mapping_setting(curve).ok());
    }

    /// Records the main player window HWND and reconciles HDR passthrough / SDR
    /// tone-mapping against the exact monitor where the window is positioned.
    pub fn bind_window_hwnd_and_sync_hdr(&self, hwnd: isize) {
        self.window_hwnd.store(hwnd, Ordering::Release);
        let _ = self.sync_display_hdr();
    }

    pub fn sync_display_hdr(&self) -> Option<DisplayHdrStatus> {
        let hwnd = self.window_hwnd.load(Ordering::Acquire);
        // Keep the applied configuration during an unsuccessful probe. A successful
        // SDR detection is distinct from a missing result, including after a move.
        let detected = detect_display_hdr_for_hwnd((hwnd != 0).then_some(hwnd));
        self.update_display_hdr(detected)
    }

    pub(super) fn update_display_hdr(&self, detected: Option<DisplayHdrStatus>) -> Option<DisplayHdrStatus> {
        let detected = detected?;
        let mut state = self.hdr_state.lock().unwrap_or_else(|e| e.into_inner());
        if state.display == detected {
            return None;
        }
        let previous = resolve_hdr_config(state.mode, state.display, state.tone_mapping_pref);
        let next = resolve_hdr_config(state.mode, detected, state.tone_mapping_pref);
        if let Err(error) = self.apply_resolved_hdr_config(previous, next) {
            crate::logging::log_warn_throttled("hdr", &error, 10);
            return None;
        }
        state.display = detected;
        Some(detected)
    }

    pub fn current_display_hdr_status(&self) -> DisplayHdrStatus {
        self.hdr_state.lock().unwrap_or_else(|e| e.into_inner()).display
    }

    pub(crate) fn hdr_preferences(&self) -> (HdrTargetMode, &'static str) {
        let state = self.hdr_state.lock().unwrap_or_else(|e| e.into_inner());
        (state.mode, state.tone_mapping_pref.unwrap_or("auto"))
    }

    pub fn is_dolby_vision_safe_mode(&self) -> bool {
        self.hdr_state.lock().unwrap_or_else(|e| e.into_inner()).dv_safe_mode
    }

    fn apply_resolved_hdr_config(
        &self,
        previous: crate::hdr_display::ResolvedHdrConfig,
        next: crate::hdr_display::ResolvedHdrConfig,
    ) -> Result<(), String> {
        let previous = previous.properties();
        let next = next.properties();
        if previous == next {
            return Ok(());
        }
        self.with_handle(|handle| {
            for (index, ((property, value), (_, old))) in next.iter().zip(previous.iter()).enumerate() {
                if value == old {
                    continue;
                }
                // SAFETY: all names and values are static C strings and the handle is locked.
                let rc = unsafe { (self.api.set_property_string)(handle, property.as_ptr(), value.as_ptr()) };
                if rc < 0 {
                    for ((property, old), (_, attempted)) in previous.iter().zip(next.iter()).take(index).rev() {
                        if old != attempted {
                            let rollback = unsafe { (self.api.set_property_string)(handle, property.as_ptr(), old.as_ptr()) };
                            if rollback < 0 {
                                crate::logging::log_warn("hdr", &format!("Failed to roll back {property:?}: {rollback}"));
                            }
                        }
                    }
                    return Err(format!("Failed to set {property:?}: {rc}"));
                }
            }
            Ok(())
        })
    }

    pub fn set_hdr_target_mode(&self, mode: HdrTargetMode) -> Result<DisplayHdrStatus, String> {
        let mut state = self.hdr_state.lock().unwrap_or_else(|e| e.into_inner());
        let previous = resolve_hdr_config(state.mode, state.display, state.tone_mapping_pref);
        let next = resolve_hdr_config(mode, state.display, state.tone_mapping_pref);
        self.apply_resolved_hdr_config(previous, next)?;
        state.mode = mode;
        Ok(state.display)
    }

    pub fn set_hdr_tone_mapping(&self, algorithm: &str) -> Result<(), String> {
        let canonical = sanitize_tone_mapping_setting(algorithm)?;
        let mut state = self.hdr_state.lock().unwrap_or_else(|e| e.into_inner());
        let previous = resolve_hdr_config(state.mode, state.display, state.tone_mapping_pref);
        let next = resolve_hdr_config(state.mode, state.display, Some(canonical));
        self.apply_resolved_hdr_config(previous, next)?;
        state.tone_mapping_pref = Some(canonical);
        Ok(())
    }

    /// Disables the optional enhancement layer while preserving base-frame Dolby Vision reshaping.
    /// Stripping RPU globally would corrupt streams without a compatible base layer.
    pub fn set_dolby_vision_safe_mode(&self, enabled: bool) -> Result<(), String> {
        let mut state = self.hdr_state.lock().unwrap_or_else(|e| e.into_inner());
        if state.dv_safe_mode == enabled {
            return Ok(());
        }
        if enabled {
            self.command("vf pre @dvsafe:format=enhancement-layer=no")?;
        } else {
            self.command("vf remove @dvsafe")?;
        }
        state.dv_safe_mode = enabled;
        Ok(())
    }

    /// Dynamically sets HDR contrast recovery strength.
    ///
    /// Range `0.0..2.0`: `0.0` — off, `1.0` — 100% strength.
    pub fn set_hdr_contrast_recovery(
        &self,
        strength: f64,
    ) -> Result<(), String> {
        self.set_property_double("hdr-contrast-recovery", strength)
    }

    /// Dynamically sets dithering bit depth.
    ///
    /// Valid values: `"auto"`, `"8"`, `"10"`, `"0"` (off).
    pub fn set_dither_depth(
        &self,
        depth: &str,
    ) -> Result<(), String> {
        self.set_property_string("dither-depth", depth)
    }

    /// Dynamically enables or disables the debanding GPU shader.
    ///
    /// Deband in `vo=gpu-next` is applied **after** scaling —
    /// see §2.3 of the plan; recommended only for 8-bit SDR panels.
    pub fn set_deband_enabled(
        &self,
        enabled: bool,
    ) -> Result<(), String> {
        self.set_property_string("deband", if enabled { "yes" } else { "no" })
    }

    /// Dynamically applies a debanding parameter preset.
    ///
    /// Presets: `"light"`, `"balanced"`, `"strong"`.
    pub fn set_deband_preset(
        &self,
        preset: &str,
    ) -> Result<(), String> {
        let (iterations, threshold, range, grain) =
            Self::deband_preset_values(preset);
        self.set_property_string(
            "deband-iterations",
            &iterations.to_string(),
        )?;
        self.set_property_string(
            "deband-threshold",
            &threshold.to_string(),
        )?;
        self.set_property_string(
            "deband-range",
            &range.to_string(),
        )?;
        self.set_property_string(
            "deband-grain",
            &grain.to_string(),
        )
    }

    /// Dynamically toggles the audio device wake-delay workaround pair.
    ///
    /// Enables or disables `audio-stream-silence` and `audio-wait-open`.
    pub fn set_audio_latency_fix(
        &self,
        enabled: bool,
    ) -> Result<(), String> {
        let silence = if enabled { "yes" } else { "no" };
        let wait_open = if enabled { "0.25" } else { "0" };
        let _ = self.set_property_string("audio-stream-silence", silence);
        let _ = self.set_property_string("audio-wait-open", wait_open);
        Ok(())
    }

    /// Dynamically applies the deinterlacing mode.
    ///
    /// Valid values: `"no"`, `"auto"`, `"yadif"`, `"yadif2x"`.
    /// In the bundled `libmpv-2.dll`, the `deinterlace` property accepts only `"no" | "auto" | "yes"`,
    /// so `"yadif"` and `"yadif2x"` are managed via the named `@deint` video filter
    /// (`lavfi=[yadif=mode=send_frame...]` and `lavfi=[yadif=mode=send_field...]`).
    pub fn set_deinterlace_mode(
        &self,
        mode: &str,
    ) -> Result<(), String> {
        match mode {
            "no" | "auto" => {
                let _ = self.command("vf remove @deint");
                self.set_property_string("deinterlace", mode)
            }
            "yadif" => {
                self.set_property_string("deinterlace", "no")?;
                let _ = self.command("vf remove @deint");
                self.command(
                    "vf add @deint:lavfi=[yadif=mode=send_frame:parity=auto:deint=all]",
                )
            }
            "yadif2x" => {
                self.set_property_string("deinterlace", "no")?;
                let _ = self.command("vf remove @deint");
                self.command(
                    "vf add @deint:lavfi=[yadif=mode=send_field:parity=auto:deint=all]",
                )
            }
            _ => Err(format!("Неизвестный режим деинтерлейсинга: {mode}")),
        }
    }

    /// Dynamically applies the hardware decoding mode.
    ///
    /// Valid values: `"auto-safe"`, `"auto-copy"`, `"no"`.
    /// `auto-copy` expands the list of hardware decoders at the cost of
    /// an intermediate frame copy into system memory.
    pub fn set_hwdec_mode(
        &self,
        mode: &str,
    ) -> Result<(), String> {
        if !matches!(mode, "auto-safe" | "auto-copy" | "no") {
            return Err(format!("Неизвестный режим декодирования: {mode}"));
        }
        self.set_property_string("hwdec", mode)
    }

    /// Dynamically applies the demuxer buffer size (in megabytes).
    ///
    /// Affects resilience on network streams: a larger buffer survives
    /// brief network dropouts at the cost of seek/input latency.
    pub fn set_demuxer_cache_mb(
        &self,
        mb: u32,
    ) -> Result<(), String> {
        if !(16..=4096).contains(&mb) {
            return Err(format!("Недопустимый размер буфера: {mb} МБ"));
        }
        self.set_property_string("demuxer-max-bytes", &format!("{mb}MiB"))
    }

    /// Returns whether the `@aji` filter is currently missing, enabled, or disabled in mpv.
    pub fn aji_filter_state(&self) -> AjiFilterState {
        let vf_list = self.get_property_string("vf").unwrap_or_default();
        parse_aji_filter_state(&vf_list)
    }

    /// Activates the AnimeJaNai AI upscaling filter in mpv or switches the inference slot
    pub fn enable_ai_upscale(
        &self,
        conf_path: &str,
        models_dir: &str,
        slot: u32,
        backend_changed: bool,
    ) -> Result<(), String> {
        crate::upscale::compatibility::mark_runtime_used();
        use crate::upscale::config::get_inference_dir;

        let norm_conf = normalize_mpv_filter_path(conf_path);
        let norm_models_dir = normalize_mpv_filter_path(models_dir);

        // Paths to aji.dll, trtexec.exe, and the stats file (required filter parameters).
        // Without trtexec=, the aji_trt filter cannot automatically build .engine on first
        // playback, leading to a silent failure on RTX 20xx/30xx/40xx.
        let inf_dir = get_inference_dir();
        let norm_inf = normalize_mpv_filter_path(&inf_dir.to_string_lossy());
        let aji_lib = format!("{}/aji.dll", norm_inf);
        let trtexec = format!("{}/trtexec.exe", norm_inf);
        // RIFE models directory next to the ONNX models directory (../rife/ relative to onnx/)
        let rife_dir = std::path::Path::new(&norm_models_dir)
            .parent()
            .map(|p| normalize_mpv_filter_path(&p.join("rife").to_string_lossy()))
            .unwrap_or_else(|| format!("{}/rife", norm_models_dir));
        // Inference current-state stats file in the logs/ directory
        let logs_dir = crate::upscale::config::get_logs_dir();
        let stats_path = normalize_mpv_filter_path(&logs_dir.join("current_vf_ai.log").to_string_lossy());

        // Remove legacy currentanimejanai.log if left over in root/parent
        if let Some(parent) = inf_dir.parent() {
            let old_log = parent.join("currentanimejanai.log");
            if old_log.exists() {
                let _ = std::fs::remove_file(old_log);
            }
        }

        let aji_state = self.aji_filter_state();
        let needs_create = aji_state != AjiFilterState::Enabled || backend_changed;

        // Recreate the filter if missing, auto-disabled by mpv after a failure,
        // or if the compute backend / model order changed.
        if needs_create {
            if aji_state != AjiFilterState::Missing {
                let _ = self.command("vf remove @aji");
            }
            // Full set of animejanai filter parameters.
            // IMPORTANT: The entire filter argument must be wrapped in double quotes ("..."),
            // and internal paths escaped (\"), so the MPV command parser does not split the string on spaces in paths (e.g. "Program Files").
            let cmd_add = format!(
                r#"vf add "@aji:animejanai=lib=\"{}\":conf=\"{}\":model-dir=\"{}\":rife-model-dir=\"{}\":trtexec=\"{}\":stats=\"{}\":slot={}""#,
                aji_lib, norm_conf, norm_models_dir, rife_dir, trtexec, stats_path, slot
            );
            // Do NOT swallow the error: otherwise OSD shows "Enabled", the filter is not inserted in mpv,
            // and diagnostics become impossible (symptom: empty logs, no picture).
            if let Err(e) = self.command(&cmd_add) {
                crate::logging::log_error(
                    "upscale",
                    &format!("Failed to add animejanai filter: {e}"),
                );
                return Err(format!("Failed to add upscaling filter to mpv: {e}"));
            }
        } else {
            // Instant switch of the active slot in the already-active AnimeJaNai filter.
            let cmd_slot = format!("vf-command aji slot {}", slot);
            if let Err(e) = self.command(&cmd_slot) {
                crate::logging::log_error(
                    "upscale",
                    &format!("Failed to switch upscaling slot to {slot}: {e}"),
                );
                return Err(format!("Failed to switch upscaling slot to {slot}: {e}"));
            }
        }
        self.ai_upscale_active.store(slot > 0, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    /// Sets hwdec depending on the selected backend and, when switching to TensorRT
    /// while a file is loaded with an incompatible hardware format (e.g. `d3d11va`),
    /// triggers a decoder reload before `@aji` is inserted.
    pub fn set_hwdec_for_backend(&self, backend: &str) -> Result<(), String> {
        let is_tensorrt = backend.eq_ignore_ascii_case("TensorRT");
        let target_hwdec = if is_tensorrt {
            "nvdec"
        } else if backend.eq_ignore_ascii_case("DirectML") {
            "d3d11va"
        } else {
            "auto-safe"
        };
        let prev_current = self.get_property_string("hwdec-current").unwrap_or_default();
        self.set_property_string("hwdec", target_hwdec)?;

        if is_tensorrt
            && prev_current != "nvdec"
            && prev_current != "cuda"
            && !prev_current.is_empty()
            && prev_current != "no"
            && !self.get_property_bool("idle-active").unwrap_or(true)
        {
            let paused = self.get_property_bool("pause").unwrap_or(false);
            let eof = self.get_property_bool("eof-reached").unwrap_or(false);
            let duration = self.get_property_double("duration").unwrap_or(0.0);
            if paused && !eof && duration > 0.0 {
                let _ = self.command("seek 0 relative exact");
            }
            let mut settled = false;
            for _ in 0..6 {
                std::thread::sleep(std::time::Duration::from_millis(30));
                let now = self.get_property_string("hwdec-current").unwrap_or_default();
                if now == "nvdec" || now == "cuda" || now == "no" {
                    settled = true;
                    break;
                }
            }
            if !settled {
                let current = self.get_property_string("hwdec-current").unwrap_or_default();
                crate::logging::log_warn(
                    "upscale/hwdec",
                    &format!(
                        "hwdec switch to 'nvdec' did not settle within 180ms (prev='{prev_current}', current='{current}')"
                    ),
                );
            }
        }
        Ok(())
    }

    /// Completely disables the AI upscaling filter in mpv, clearing the video chain
    pub fn disable_ai_upscale(&self) -> Result<(), String> {
        self.ai_upscale_active.store(false, std::sync::atomic::Ordering::Relaxed);
        let _ = self.command("vf-command aji slot 0");
        let _ = self.command("vf remove @aji");
        let _ = self.set_property_string("hwdec", "auto-safe");
        Ok(())
    }

    /// Returns whether the AI upscaling filter is currently active.
    pub fn is_ai_upscale_active(&self) -> bool {
        self.ai_upscale_active.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Switches the active inference slot in the AnimeJaNai filter on the fly
    #[allow(dead_code)]
    pub fn set_ai_upscale_slot(&self, slot: u32) -> Result<(), String> {
        let cmd = format!("vf-command aji slot {}", slot);
        self.command(&cmd)
    }
}

#[cfg(test)]
mod tests {
    use super::{normalize_mpv_filter_path, parse_aji_filter_state, AjiFilterState};

    #[test]
    fn normalize_mpv_filter_path_strips_verbatim_prefixes() {
        assert_eq!(
            normalize_mpv_filter_path(r"\\?\C:\Users\demo\AppData\Local\L-MPV\config\upscale.conf"),
            "C:/Users/demo/AppData/Local/L-MPV/config/upscale.conf"
        );
        assert_eq!(
            normalize_mpv_filter_path("//?/C:/Users/demo/config/upscale.conf"),
            "C:/Users/demo/config/upscale.conf"
        );
        assert_eq!(
            normalize_mpv_filter_path(r"\\?\UNC\server\share\L-MPV\config\upscale.conf"),
            "//server/share/L-MPV/config/upscale.conf"
        );
        assert_eq!(
            normalize_mpv_filter_path(r"D:\Apps\L-MPV\models\onnx"),
            "D:/Apps/L-MPV/models/onnx"
        );
    }

    #[test]
    fn parse_aji_filter_state_detects_missing_enabled_and_disabled() {
        assert_eq!(parse_aji_filter_state(""), AjiFilterState::Missing);
        assert_eq!(parse_aji_filter_state("[]"), AjiFilterState::Missing);
        assert_eq!(
            parse_aji_filter_state(r#"[{"name":"animejanai","label":"aji","enabled":true}]"#),
            AjiFilterState::Enabled
        );
        assert_eq!(
            parse_aji_filter_state(r#"[{"name":"animejanai","label":"aji","enabled":false}]"#),
            AjiFilterState::Disabled
        );
        assert_eq!(
            parse_aji_filter_state(r#"[{"name":"lavfi","label":"deint","enabled":true}]"#),
            AjiFilterState::Missing
        );
        assert_eq!(parse_aji_filter_state("!@aji:animejanai=slot=1"), AjiFilterState::Disabled);
        assert_eq!(parse_aji_filter_state("@aji:animejanai=slot=1"), AjiFilterState::Enabled);
        assert_eq!(
            parse_aji_filter_state(r#"@deint:lavfi=[yadif=mode=send_frame],@aji:animejanai=lib="C:/aji_dir/aji.dll""#),
            AjiFilterState::Enabled
        );
        assert_eq!(
            parse_aji_filter_state(r#"@other:lavfi=[movie="C:/test,aji_backup/foo.mkv"]"#),
            AjiFilterState::Missing
        );
        assert_eq!(
            parse_aji_filter_state(r#"@other:lavfi=[movie="C:/a,@aji:fake.mkv"]"#),
            AjiFilterState::Missing
        );
    }
}
