//! Controller for interacting with the libmpv media engine and OSD during upscaling.

use super::config::{
    ensure_inference_environment, get_inference_dir, get_models_dir, write_upscale_conf_locked,
};
use super::types::UpscaleSettings;
use crate::mpv_manager::MpvManager;
use std::process::Command;
use std::sync::Mutex;

#[derive(Clone)]
pub(super) struct AppliedState {
    pub(super) backend: String,
    pub(super) slot: u32,
    pub(super) filename: Option<String>,
    model_order: Vec<String>,
}
static LAST_APPLIED: Mutex<Option<AppliedState>> = Mutex::new(None);

pub(super) fn get_last_applied_state() -> Option<AppliedState> {
    LAST_APPLIED.lock().ok().and_then(|state| state.clone())
}

/// Returns the name of the last active AI upscaling compute backend (`TensorRT` / `DirectML`).
pub fn get_active_backend_name() -> Option<String> {
    get_last_applied_state().map(|state| state.backend)
}

pub(super) fn remember_applied(backend: &str, slot: u32) {
    let models = super::config::scan_onnx_models_internal();
    let filename = models.iter().find(|model| model.slot == slot).map(|model| model.filename.clone());
    let model_order = models.into_iter().map(|model| model.filename).collect();
    if let Ok(mut guard) = LAST_APPLIED.lock() {
        *guard = Some(AppliedState { backend: backend.to_owned(), slot, filename, model_order });
    }
}

pub(super) fn clear_applied_state() {
    if let Ok(mut guard) = LAST_APPLIED.lock() {
        *guard = None;
    }
}

fn resolve_requested_slot(
    models: &[super::types::ModelFileItem], slot: u32, selected_model: &str,
) -> Result<u32, String> {
    if (1..=9).contains(&slot) || slot >= 2000 {
        if !selected_model.is_empty() {
            return super::config::resolve_model_slot(models, Some(selected_model), slot);
        }
        if slot >= 2000 { return Ok(1001); }
    }
    // Builtin profiles must not be replaced by an old selected-model filename.
    Ok(slot)
}

fn configuration_changed(previous: Option<&AppliedState>, backend: &str, models: &[super::types::ModelFileItem]) -> bool {
    previous.is_none_or(|previous| previous.backend != backend
        || !previous.model_order.iter().map(String::as_str).eq(models.iter().map(|model| model.filename.as_str())))
}

/// Prepares upscaling activation: verifies runtime and model cache compatibility for the slot.
pub fn prepare_activation(backend: &str, slot: u32) -> Result<(), String> {
    let root = super::config::get_app_root_dir();
    let gpu = super::hardware::detect_system_gpu();
    if backend.eq_ignore_ascii_case("TensorRT") {
        let models = super::config::scan_onnx_models_internal();
        super::compatibility::prepare_activation_with_models(&root, backend, slot, &models, &gpu)
    } else {
        super::compatibility::prepare_activation_with_models(&root, backend, slot, &[], &gpu)
    }
}

/// Forces mpv to redraw and display the upscaled frame
/// when playback of the active file is paused.
pub fn force_frame_refresh(mpv: &MpvManager) {
    if let Ok(paused) = mpv.get_property_bool("pause") {
        let eof = mpv.get_property_bool("eof-reached").unwrap_or(false);
        let duration = mpv.get_property_double("duration").unwrap_or(0.0);
        if paused && !eof && duration > 0.0 {
            // Gentle redraw of the current frame without shifting position or jittering back and forth
            let _ = mpv.command("seek 0 relative exact");
        }
    }
}

/// Checks whether mpv auto-disabled `@aji` right after creation/slot activation.
pub(super) fn verify_aji_filter_alive(
    mpv: &MpvManager,
    freshly_created: bool,
    backend: &str,
    slot: u32,
    model_name: Option<&str>,
) -> Result<(), String> {
    let media_active = !mpv.get_property_bool("idle-active").unwrap_or(true)
        && !mpv.get_property_bool("eof-reached").unwrap_or(false);
    // In real TensorRT logs, engine deserialization + first-frame failure took ~148 ms.
    let attempts = if freshly_created && media_active { 12 } else { 1 };
    for attempt in 0..attempts {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let filter_disabled = mpv.aji_filter_state() == crate::mpv_manager::AjiFilterState::Disabled;
        let monitor_failed = super::runtime_state::is_failed();
        if filter_disabled || monitor_failed {
            let _ = mpv.disable_ai_upscale();
            clear_applied_state();
            let reason = super::runtime_state::current_failure_reason()
                .unwrap_or(super::runtime_state::UpscaleFailureReason::FilterDisabledByMpv);
            if !monitor_failed {
                super::runtime_state::record_controller_failure(
                    reason,
                    "Filter @aji was disabled by mpv during startup",
                    Some(backend),
                    Some(slot),
                    model_name.map(str::to_owned),
                );
            }
            return Err(format!("UPSCALE_FILTER_FAILED:{}", reason.as_code()));
        }
    }
    Ok(())
}

fn model_name_for_slot(slot: u32) -> Option<String> {
    super::config::scan_onnx_models_internal()
        .into_iter()
        .find(|model| model.slot == slot)
        .map(|model| model.filename)
}

fn log_and_record_preflight_error(
    mpv: &MpvManager,
    err: &str,
    backend: &str,
    slot: u32,
    model_name: Option<&str>,
) {
    if err.contains("UPSCALE_BUSY") {
        crate::logging::log_warn("upscale", &format!("Upscale request rejected while busy: {err}"));
        return;
    }
    let reason = super::runtime_state::classify_controller_error(err);
    // Keep the healthy active banner intact when a rejected preflight leaves the old filter running.
    if mpv.aji_filter_state() == crate::mpv_manager::AjiFilterState::Enabled {
        crate::logging::log_warn(
            "upscale",
            &format!("[{}] Preflight rejected ({backend}, slot={slot}): {err}", reason.as_code()),
        );
    } else {
        super::runtime_state::record_controller_failure(
            reason,
            err,
            Some(backend),
            Some(slot),
            model_name.map(str::to_owned),
        );
    }
}

/// Shared activation path used by settings apply, hotkeys, and post-compile restore.
pub(super) fn activate_ai_upscale(
    mpv: &MpvManager,
    backend: &str,
    slot: u32,
    conf_path: &std::path::Path,
    force_recreate: bool,
    model_name: Option<String>,
) -> Result<(), String> {
    ensure_inference_environment();
    let models_dir = get_models_dir();
    let prev_filter_state = mpv.aji_filter_state();
    let media_active = !mpv.get_property_bool("idle-active").unwrap_or(true)
        && !mpv.get_property_bool("eof-reached").unwrap_or(false);
    let model_name = model_name.or_else(|| model_name_for_slot(slot));
    let freshly_created =
        prev_filter_state != crate::mpv_manager::AjiFilterState::Enabled || force_recreate;
    let same_active_filter = !force_recreate
        && prev_filter_state == crate::mpv_manager::AjiFilterState::Enabled
        && get_last_applied_state().is_some_and(|prev| prev.backend == backend && prev.slot == slot);

    crate::logging::log_info(
        "upscale",
        &format!(
            "Activating upscaling: backend={backend}, slot={slot}, model={}, recreate={force_recreate}, media_active={media_active}",
            model_name.as_deref().unwrap_or("<builtin>"),
        ),
    );
    if !same_active_filter {
        super::runtime_state::begin_activation(backend, slot, model_name.clone(), media_active);
    }

    if let Err(e) = mpv.set_hwdec_for_backend(backend) {
        crate::logging::log_warn(
            "upscale",
            &format!("Failed to set hwdec for {backend}: {e}"),
        );
    }
    if let Err(e) = mpv.enable_ai_upscale(
        &conf_path.to_string_lossy(),
        &models_dir.to_string_lossy(),
        slot,
        force_recreate,
    ) {
        let msg = format!("Failed to enable upscaling: {e}");
        super::runtime_state::record_controller_failure(
            super::runtime_state::UpscaleFailureReason::FilterAddFailed,
            &msg,
            Some(backend),
            Some(slot),
            model_name,
        );
        return Err(msg);
    }
    force_frame_refresh(mpv);
    verify_aji_filter_alive(mpv, freshly_created, backend, slot, model_name.as_deref())?;
    remember_applied(backend, slot);
    Ok(())
}

/// Applies upscaling settings to the active mpv instance
pub fn apply_upscale_settings_impl(
    mpv: &MpvManager,
    settings: UpscaleSettings,
) -> Result<(), String> {
    let operation = super::operation::try_acquire(&super::config::get_app_root_dir())?;
    let models = super::config::scan_onnx_models_internal();
    let active_slot = if settings.mode == "ai" {
        resolve_requested_slot(&models, settings.active_slot, &settings.selected_model)
            .inspect_err(|err| {
                log_and_record_preflight_error(
                    mpv,
                    err,
                    &settings.backend,
                    settings.active_slot,
                    (!settings.selected_model.is_empty()).then_some(settings.selected_model.as_str()),
                );
            })?
    } else {
        settings.active_slot
    };
    let backend_changed = configuration_changed(get_last_applied_state().as_ref(), &settings.backend, &models);
    let selected_name = (!settings.selected_model.is_empty())
        .then_some(settings.selected_model.as_str());

    if settings.mode == "ai" {
        if let Err(err) = prepare_activation(&settings.backend, active_slot) {
            log_and_record_preflight_error(mpv, &err, &settings.backend, active_slot, selected_name);
            return Err(err);
        }
        // Check whether the required libraries for the selected engine are installed
        let status = super::config::check_upscale_status_internal();
        let is_installed = if settings.backend.eq_ignore_ascii_case("TensorRT") {
            status.tensorrt_present && status.aji_present
        } else {
            status.directml_present && status.aji_present
        };

        if !is_installed {
            // If the engine is not installed — disable the AI filter without breaking the output chain
            let _ = mpv.disable_ai_upscale();
            clear_applied_state();
            let err = format!("UPSCALE_RUNTIME_UPDATE:{}", settings.backend);
            super::runtime_state::record_controller_failure(
                super::runtime_state::UpscaleFailureReason::RuntimeMissing,
                &format!("Inference engine {} is not installed", settings.backend),
                Some(&settings.backend),
                Some(active_slot),
                selected_name.map(str::to_owned),
            );
            return Err(err);
        }

        let conf_path = write_upscale_conf_locked(&operation, &settings.backend, active_slot)
            .inspect_err(|err| {
                super::runtime_state::record_controller_failure(
                    super::runtime_state::UpscaleFailureReason::Unknown,
                    &format!("Failed to write upscale.conf: {err}"),
                    Some(&settings.backend),
                    Some(active_slot),
                    selected_name.map(str::to_owned),
                );
            })?;
        let active_model_name = models
            .iter()
            .find(|model| model.slot == active_slot)
            .map(|model| model.filename.clone());
        activate_ai_upscale(
            mpv,
            &settings.backend,
            active_slot,
            &conf_path,
            backend_changed,
            active_model_name,
        )?;
    } else {
        mpv.disable_ai_upscale()?;
        super::runtime_state::mark_off(true);
        remember_applied(&settings.backend, active_slot);
    }

    Ok(())
}

/// Switches neural network presets on the fly via Shift+1..4 hotkeys
pub fn switch_upscale_network_hotkey_impl(
    mpv: &MpvManager,
    slot: u32,
    backend: Option<String>,
) -> Result<(), String> {
    let operation = super::operation::try_acquire(&super::config::get_app_root_dir())?;
    let chosen_backend = backend.unwrap_or_else(|| {
        get_last_applied_state().map(|state| state.backend)
            .unwrap_or_else(|| "DirectML".to_string())
    });
    let models = super::config::scan_onnx_models_internal();
    let backend_changed = configuration_changed(get_last_applied_state().as_ref(), &chosen_backend, &models);

    if slot == 0 {
        mpv.disable_ai_upscale()?;
        super::runtime_state::mark_off(false);
        remember_applied(&chosen_backend, 0);
        force_frame_refresh(mpv);
    } else {
        let model_name = models
            .iter()
            .find(|model| model.slot == slot)
            .map(|model| model.filename.clone());
        if let Err(err) = prepare_activation(&chosen_backend, slot) {
            log_and_record_preflight_error(mpv, &err, &chosen_backend, slot, model_name.as_deref());
            return Err(err);
        }
        // Check whether the required libraries for the selected engine are installed
        let status = super::config::check_upscale_status_internal();
        let is_installed = if chosen_backend.eq_ignore_ascii_case("TensorRT") {
            status.tensorrt_present && status.aji_present
        } else {
            status.directml_present && status.aji_present
        };

        if !is_installed {
            let _ = mpv.disable_ai_upscale();
            clear_applied_state();
            super::runtime_state::record_controller_failure(
                super::runtime_state::UpscaleFailureReason::RuntimeMissing,
                &format!("Engine {} is not installed yet", chosen_backend),
                Some(&chosen_backend),
                Some(slot),
                model_name,
            );
            return Err(format!("Engine {} is not installed yet.", chosen_backend));
        }

        let conf_path = write_upscale_conf_locked(&operation, &chosen_backend, slot)
            .inspect_err(|err| {
                super::runtime_state::record_controller_failure(
                    super::runtime_state::UpscaleFailureReason::Unknown,
                    &format!("Failed to write upscale.conf: {err}"),
                    Some(&chosen_backend),
                    Some(slot),
                    model_name.clone(),
                );
            })?;
        activate_ai_upscale(
            mpv,
            &chosen_backend,
            slot,
            &conf_path,
            backend_changed,
            model_name,
        )?;
    }

    Ok(())
}

/// Opens the models folder in Windows Explorer
pub fn open_models_folder_impl() -> Result<(), String> {
    let dir = get_models_dir();
    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("Не удалось открыть Проводник: {}", e))?;
    Ok(())
}

/// Opens the inference libraries directory in Windows Explorer
pub fn open_inference_folder_impl() -> Result<(), String> {
    let dir = get_inference_dir();
    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("Не удалось открыть Проводник: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod identity_tests {
    use super::*;
    fn model(name: &str, slot: u32) -> super::super::types::ModelFileItem {
        super::super::types::ModelFileItem { filename: name.into(), slot, display_name: name.into(), size_bytes: 1,
            full_path: name.into(), has_engine_1080p: true, engine_outdated: false }
    }
    #[test]
    fn named_selection_follows_reorder_and_rejects_missing_custom_identity() {
        let models = vec![model("b.onnx", 1), model("a.onnx", 2)];
        assert_eq!(resolve_requested_slot(&models, 1, "a.onnx").unwrap(), 2);
        assert_eq!(resolve_requested_slot(&models, 2, "B.ONNX").unwrap(), 1);
        assert_eq!(resolve_requested_slot(&models, 4567, "a.onnx").unwrap(), 2);
        assert!(resolve_requested_slot(&models, 1, "gone.onnx").is_err());
        assert!(resolve_requested_slot(&models, 4567, "gone.onnx").is_err());
        assert_eq!(resolve_requested_slot(&models, 4567, "").unwrap(), 1001);
        assert_eq!(resolve_requested_slot(&models, 1001, "a.onnx").unwrap(), 1001);
        assert_eq!(resolve_requested_slot(&models, 1002, "gone.onnx").unwrap(), 1002);
        assert_eq!(resolve_requested_slot(&models, 1, "").unwrap(), 1);
    }
    #[test]
    fn changed_model_mapping_reloads_same_backend_native_configuration() {
        let previous = AppliedState { backend: "TensorRT".into(), slot: 1, filename: Some("a.onnx".into()),
            model_order: vec!["a.onnx".into(), "b.onnx".into()] };
        assert!(!configuration_changed(Some(&previous), "TensorRT", &[model("a.onnx", 1), model("b.onnx", 2)]));
        assert!(configuration_changed(Some(&previous), "TensorRT", &[model("b.onnx", 1), model("a.onnx", 2)]));
        assert!(configuration_changed(Some(&previous), "DirectML", &[model("a.onnx", 1), model("b.onnx", 2)]));
    }
}
