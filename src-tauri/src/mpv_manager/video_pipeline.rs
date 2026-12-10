//! Video pipeline configuration: HDR, dithering, debanding, latency,
//! deinterlacing, hardware decoding, demuxer cache, and AI upscaling.

use super::*;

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

    /// Dynamically sets the HDR tone-mapping algorithm.
    ///
    /// Valid values: `"auto"`, `"bt.2446a"`, `"spline"`, `"bt.2390"`.
    pub fn set_hdr_tone_mapping(
        &self,
        algorithm: &str,
    ) -> Result<(), String> {
        self.set_property_string("tone-mapping", algorithm)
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

        let norm_conf = conf_path.replace('\\', "/");
        let norm_models_dir = models_dir.replace('\\', "/");

        // Paths to aji.dll, trtexec.exe, and the stats file (required filter parameters).
        // Without trtexec=, the aji_trt filter cannot automatically build .engine on first
        // playback, leading to a silent failure on RTX 20xx/30xx/40xx.
        let inf_dir = get_inference_dir();
        let norm_inf = inf_dir.to_string_lossy().replace('\\', "/");
        let aji_lib = format!("{}/aji.dll", norm_inf);
        let trtexec = format!("{}/trtexec.exe", norm_inf);
        // RIFE models directory next to the ONNX models directory (../rife/ relative to onnx/)
        let rife_dir = std::path::Path::new(models_dir)
            .parent()
            .map(|p| p.join("rife").to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| format!("{}/rife", norm_models_dir));
        // Inference current-state stats file in the logs/ directory
        let logs_dir = crate::upscale::config::get_logs_dir();
        let stats_path = logs_dir
            .join("current_vf_ai.log")
            .to_string_lossy()
            .replace('\\', "/");

        // Remove legacy currentanimejanai.log if left over in root/parent
        if let Some(parent) = inf_dir.parent() {
            let old_log = parent.join("currentanimejanai.log");
            if old_log.exists() {
                let _ = std::fs::remove_file(old_log);
            }
        }

        let vf_list = self.get_property_string("vf").unwrap_or_default();
        let aji_present = vf_list.contains("aji");

        // Recreate the filter only if it is not yet added or if the compute backend changed
        if !aji_present || backend_changed {
            if aji_present {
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
                eprintln!("[L-MPV][Upscale] Ошибка добавления фильтра animejanai: {}", e);
                return Err(format!("Не удалось добавить фильтр апскейлинга в mpv: {}", e));
            }
        }

        // Instant switch of the active slot in AnimeJaNai
        let cmd_slot = format!("vf-command aji slot {}", slot);
        if let Err(e) = self.command(&cmd_slot) {
            eprintln!("[L-MPV][Upscale] Ошибка переключения слота {}: {}", slot, e);
            return Err(format!("Не удалось переключить слот апскейлинга на {}: {}", slot, e));
        }
        self.ai_upscale_active.store(slot > 0, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    /// Sets hwdec depending on the selected backend
    pub fn set_hwdec_for_backend(&self, backend: &str) -> Result<(), String> {
        let hwdec = match backend {
            "TensorRT" => "nvdec",
            "DirectML" => "d3d11va",
            _ => "auto-safe",
        };
        self.set_property_string("hwdec", hwdec)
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
